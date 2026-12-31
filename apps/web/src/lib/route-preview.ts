import type { TaskRouteResult } from "../api/types";

export const ROUTE_PREVIEW_MIN_LENGTH = 3;

export interface DispatchPreviewEligibilityInput {
  token: string | null;
  orgId: string;
  debouncedTask: string;
  override: string | null;
}

export function isDispatchPreviewEligible({
  token,
  orgId,
  debouncedTask,
  override,
}: DispatchPreviewEligibilityInput): boolean {
  return (
    Boolean(token && orgId && debouncedTask.length >= ROUTE_PREVIEW_MIN_LENGTH) &&
    override !== "loading"
  );
}

export interface DispatchTraceQuerySnapshot {
  data: TaskRouteResult | undefined;
  isPending: boolean;
  isFetching: boolean;
  isError: boolean;
}

export interface BuildDispatchTracePropsInput {
  previewEnabled: boolean;
  query: DispatchTraceQuerySnapshot;
  override: string | null;
  task: string;
  onRetry: () => void;
}

export function buildDispatchTraceProps({
  previewEnabled,
  query,
  override,
  task,
  onRetry,
}: BuildDispatchTracePropsInput) {
  return {
    route: override === "empty" || !previewEnabled ? undefined : query.data,
    loading: override === "loading" || (previewEnabled && (query.isPending || query.isFetching)),
    error:
      override === "error"
        ? "Preview unavailable"
        : query.isError && previewEnabled
          ? "Preview failed"
          : null,
    taskText: override === "empty" ? "" : task,
    onRetry,
  };
}

export type RoutingTraceViewState =
  | { status: "error"; error: string; route?: undefined }
  | { status: "loading"; error: null; route?: undefined }
  | { status: "empty"; error: null; route?: undefined }
  | { status: "too-short"; error: null; route?: undefined }
  | { status: "ready"; route: TaskRouteResult; error: null };

export interface ResolveRoutingTraceStateInput {
  route?: TaskRouteResult;
  loading?: boolean;
  error?: string | null;
  taskText?: string;
}

export function resolveRoutingTraceState({
  route,
  loading,
  error,
  taskText,
}: ResolveRoutingTraceStateInput): RoutingTraceViewState {
  if (error) {
    return { status: "error", error, route: undefined };
  }
  if (loading) {
    return { status: "loading", error: null, route: undefined };
  }
  if (taskText !== undefined) {
    const trimmedLength = taskText.trim().length;
    if (trimmedLength === 0) {
      return { status: "empty", error: null, route: undefined };
    }
    if (trimmedLength < ROUTE_PREVIEW_MIN_LENGTH) {
      return { status: "too-short", error: null, route: undefined };
    }
  }
  if (route) {
    return { status: "ready", route, error: null };
  }
  return { status: "loading", error: null, route: undefined };
}
