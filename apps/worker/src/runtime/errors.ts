export type RuntimeErrorCode =
  | "INVALID_CONTAINER_SPEC"
  | "INVALID_WORKSPACE"
  | "WORKSPACE_PERMISSION_FAILED"
  | "RUNTIME_UNAVAILABLE"
  | "CONTAINER_NOT_FOUND"
  | "CONTAINER_CONFLICT"
  | "CONTAINER_LOST"
  | "CONTAINER_OPERATION_FAILED"
  | "HARNESS_CHANNEL_UNTRUSTED"
  | "HARNESS_COMMAND_INVALID"
  | "HARNESS_CONFIGURATION_ERROR"
  | "HARNESS_PROVIDER_NOT_CONFIGURED";

export class RuntimeError extends Error {
  readonly code: RuntimeErrorCode;
  readonly retryable: boolean;

  constructor(
    code: RuntimeErrorCode,
    message: string,
    options: { retryable?: boolean; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "RuntimeError";
    this.code = code;
    this.retryable = options.retryable ?? false;
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
