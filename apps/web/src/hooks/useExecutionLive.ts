import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { API_BASE } from "../api/client";
import { isDemoMode } from "../api/demo";
import type { Execution, ExecutionEvent } from "../api/types";
import {
  buildExecutionLiveUrl,
  EXECUTION_LIVE_SUBPROTOCOL,
  type ExecutionLiveStatus,
  mergeExecutionEvents,
  parseExecutionLiveMessage,
  reconnectDelayMs,
} from "../lib/execution-live";

export interface UseExecutionLiveOptions {
  orgId: string;
  executionId: string;
  token: string | null;
}

export function useExecutionLive({ orgId, executionId, token }: UseExecutionLiveOptions): {
  status: ExecutionLiveStatus;
} {
  const qc = useQueryClient();
  const [status, setStatus] = useState<ExecutionLiveStatus>("idle");
  const enabled = !isDemoMode() && Boolean(orgId && executionId && token);

  useEffect(() => {
    if (!enabled || !token) {
      setStatus("idle");
      return;
    }

    let disposed = false;
    let socket: WebSocket | null = null;
    let attempt = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let pingTimer: ReturnType<typeof setInterval> | undefined;
    let pongTimer: ReturnType<typeof setTimeout> | undefined;
    let stableTimer: ReturnType<typeof setTimeout> | undefined;

    const clearTimers = () => {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pingTimer) clearInterval(pingTimer);
      if (pongTimer) clearTimeout(pongTimer);
      if (stableTimer) clearTimeout(stableTimer);
      reconnectTimer = undefined;
      pingTimer = undefined;
      pongTimer = undefined;
      stableTimer = undefined;
    };

    const writeExecution = (next: Execution) => {
      qc.setQueryData<Execution>(["execution", orgId, executionId], next);
      qc.setQueryData<{ executions: Execution[] } | undefined>(["executions", orgId], (old) =>
        old
          ? {
              executions: old.executions.map((item) =>
                item.id === next.id ? { ...item, ...next } : item,
              ),
            }
          : old,
      );
    };

    const writeEvents = (incoming: readonly ExecutionEvent[]) => {
      qc.setQueryData<{ events: ExecutionEvent[] } | undefined>(
        ["execution-events", orgId, executionId],
        (old) => ({
          events: mergeExecutionEvents(old?.events ?? [], incoming),
        }),
      );
    };

    const connect = () => {
      if (disposed) return;
      setStatus(attempt === 0 ? "connecting" : "reconnecting");

      let current: WebSocket;
      try {
        current = new WebSocket(buildExecutionLiveUrl(API_BASE, orgId, executionId), [
          EXECUTION_LIVE_SUBPROTOCOL,
          token,
        ]);
      } catch {
        reconnectTimer = setTimeout(connect, reconnectDelayMs(attempt++));
        return;
      }
      socket = current;

      const markStable = () => {
        if (!disposed) attempt = 0;
      };

      current.onopen = () => {
        if (disposed) return;
        setStatus("live");
        stableTimer = setTimeout(markStable, 5000);
        void qc.invalidateQueries({ queryKey: ["execution", orgId, executionId] });
        void qc.invalidateQueries({ queryKey: ["execution-events", orgId, executionId] });

        pingTimer = setInterval(() => {
          if (current.readyState !== WebSocket.OPEN) return;
          current.send(JSON.stringify({ type: "ping" }));
          if (pongTimer) clearTimeout(pongTimer);
          pongTimer = setTimeout(() => {
            current.close();
          }, 10_000);
        }, 20_000);
      };

      current.onmessage = (event) => {
        if (disposed) return;
        const message = parseExecutionLiveMessage(event.data);
        if (!message) return;
        if (stableTimer) {
          clearTimeout(stableTimer);
          stableTimer = undefined;
        }
        attempt = 0;
        setStatus("live");

        if (message.type === "snapshot") {
          writeExecution(message.execution);
          writeEvents(message.events);
          return;
        }
        if (message.type === "event") {
          writeEvents([message.event]);
          return;
        }
        if (message.type === "execution") {
          writeExecution(message.execution);
          return;
        }
        if (pongTimer) {
          clearTimeout(pongTimer);
          pongTimer = undefined;
        }
      };

      current.onclose = () => {
        if (disposed) return;
        if (pingTimer) clearInterval(pingTimer);
        if (pongTimer) clearTimeout(pongTimer);
        if (stableTimer) clearTimeout(stableTimer);
        pingTimer = undefined;
        pongTimer = undefined;
        stableTimer = undefined;
        setStatus("reconnecting");
        reconnectTimer = setTimeout(connect, reconnectDelayMs(attempt++));
      };

      current.onerror = () => {
        if (current.readyState !== WebSocket.CLOSED) current.close();
      };
    };

    connect();

    return () => {
      disposed = true;
      clearTimers();
      if (socket) {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onclose = null;
        socket.onerror = null;
        if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
          socket.close(1000, "Leaving execution view");
        }
      }
      socket = null;
    };
  }, [enabled, executionId, orgId, qc, token]);

  return { status };
}
