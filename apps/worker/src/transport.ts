import { WORKER_CLOSE_CODES, type WorkerInboundMessage } from "@kairo/contracts";
import WebSocket from "ws";

export interface TransportLogger {
  info(payload: Record<string, unknown>, message: string): void;
  warn(payload: Record<string, unknown>, message: string): void;
  error(payload: Record<string, unknown>, message: string): void;
}

export interface TransportCloseInfo {
  code: number;
  reason: string;
  willReconnect: boolean;
}

export interface ControlPlaneTransport {
  start(): void;
  send(message: WorkerInboundMessage): boolean;
  close(code?: number, reason?: string): void;
  stop(): Promise<void>;
  onMessage(handler: (text: string) => void): void;
  onClose(handler: (info: TransportCloseInfo) => void): void;
}

export interface WebSocketTransportOptions {
  url: string;
  token: string;
  logger: TransportLogger;
  reconnectMinMs?: number;
  reconnectMaxMs?: number;
}

const TERMINAL_CLOSE_CODES = new Set<number>([
  WORKER_CLOSE_CODES.invalidMessage,
  WORKER_CLOSE_CODES.credentialRotated,
  WORKER_CLOSE_CODES.unavailable,
  WORKER_CLOSE_CODES.replaced,
]);

export class WebSocketTransport implements ControlPlaneTransport {
  private socket: WebSocket | undefined;
  private messageHandler: ((text: string) => void) | undefined;
  private closeHandler: ((info: TransportCloseInfo) => void) | undefined;
  private running = false;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private reconnectDelayMs: number;
  private readonly reconnectMinMs: number;
  private readonly reconnectMaxMs: number;

  constructor(private readonly options: WebSocketTransportOptions) {
    this.reconnectMinMs = Math.max(100, options.reconnectMinMs ?? 1_000);
    this.reconnectMaxMs = Math.max(this.reconnectMinMs, options.reconnectMaxMs ?? 30_000);
    this.reconnectDelayMs = this.reconnectMinMs;
  }

  onMessage(handler: (text: string) => void): void {
    this.messageHandler = handler;
  }

  onClose(handler: (info: TransportCloseInfo) => void): void {
    this.closeHandler = handler;
  }

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.open();
  }

  send(message: WorkerInboundMessage): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      this.options.logger.warn(
        { type: message.type },
        "Dropping worker message because the control-plane connection is not open",
      );
      return false;
    }
    try {
      this.socket.send(JSON.stringify(message));
      return true;
    } catch (error) {
      this.options.logger.warn(
        { err: error, type: message.type },
        "Failed to send worker message over the control-plane connection",
      );
      return false;
    }
  }

  close(code = WORKER_CLOSE_CODES.shutdown, reason = "worker shutting down"): void {
    this.running = false;
    this.clearReconnect();
    const socket = this.socket;
    this.socket = undefined;
    if (socket) {
      socket.close(code, reason);
    }
  }

  async stop(): Promise<void> {
    const socket = this.socket;
    this.close();
    if (!socket || socket.readyState === WebSocket.CLOSED) {
      return;
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        socket.terminate();
        resolve();
      }, 5_000);
      timer.unref();
      socket.once("close", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private open(): void {
    if (!this.running || this.socket) {
      return;
    }
    const socket = new WebSocket(this.options.url, {
      headers: { Authorization: `Bearer ${this.options.token}` },
      maxPayload: 1_048_576,
      handshakeTimeout: 15_000,
    });
    this.socket = socket;

    socket.on("open", () => {
      if (!this.running) {
        socket.close(WORKER_CLOSE_CODES.shutdown, "worker shutting down");
        return;
      }
      this.reconnectDelayMs = this.reconnectMinMs;
      this.options.logger.info({}, "Connected to the control plane");
    });
    socket.on("message", (data) => {
      const text = typeof data === "string" ? data : data.toString();
      this.messageHandler?.(text);
    });
    socket.on("error", (error) => {
      this.options.logger.warn({ err: error }, "Control-plane WebSocket error");
    });
    socket.on("close", (code, reasonBuffer) => {
      if (this.socket === socket) {
        this.socket = undefined;
      }
      const reason = reasonBuffer.toString() || "connection closed";
      const terminal = TERMINAL_CLOSE_CODES.has(code);
      const willReconnect = this.running && !terminal;
      this.options.logger.warn({ code, reason, willReconnect }, "Control-plane WebSocket closed");
      this.closeHandler?.({ code, reason, willReconnect });
      if (willReconnect) {
        this.scheduleReconnect();
      } else if (terminal) {
        this.running = false;
        this.clearReconnect();
      }
    });
  }

  private scheduleReconnect(): void {
    if (!this.running || this.reconnectTimer) {
      return;
    }
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(this.reconnectMaxMs, Math.round(delay * 1.8));
    this.options.logger.info({ delayMs: delay }, "Scheduling control-plane reconnect");
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.open();
    }, delay);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
  }
}
