import { EventEmitter } from "node:events";
import type { ExecutionEventSummary } from "./events.ts";

export interface LiveExecutionEventNotification {
  organizationId: string;
  executionId: string;
  event: ExecutionEventSummary;
}

export interface LiveExecutionChangedNotification {
  organizationId: string;
  executionId: string;
}

const EVENT_CHANNEL = "execution.event";
const CHANGED_CHANNEL = "execution.changed";

const emitter = new EventEmitter();
emitter.setMaxListeners(0);

export function onLiveExecutionEvent(
  listener: (notification: LiveExecutionEventNotification) => void,
): () => void {
  emitter.on(EVENT_CHANNEL, listener);
  return () => emitter.off(EVENT_CHANNEL, listener);
}

export function onLiveExecutionChanged(
  listener: (notification: LiveExecutionChangedNotification) => void,
): () => void {
  emitter.on(CHANGED_CHANNEL, listener);
  return () => emitter.off(CHANGED_CHANNEL, listener);
}

export function publishLiveExecutionEvent(notification: LiveExecutionEventNotification): void {
  emitter.emit(EVENT_CHANNEL, notification);
}

export function publishLiveExecutionChanged(notification: LiveExecutionChangedNotification): void {
  emitter.emit(CHANGED_CHANNEL, notification);
}
