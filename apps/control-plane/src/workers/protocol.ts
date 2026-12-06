import { type Static, Type } from "@sinclair/typebox";

export const WORKER_SCHEMA_VERSION = "1.0.0";
export const WORKER_HEARTBEAT_INTERVAL_SECONDS = 15;
export const WORKER_HEARTBEAT_TIMEOUT_SECONDS = 45;
export const WORKER_STALE_CHECK_INTERVAL_MS = 5_000;

const UUID_PATTERN =
  "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
const TIMESTAMP_PATTERN =
  "^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\\.[0-9]{1,9})?Z$";

export const WorkerHealthReportedSchema = Type.Union([
  Type.Literal("healthy"),
  Type.Literal("degraded"),
]);

export type WorkerHealthReported = Static<typeof WorkerHealthReportedSchema>;

export const WorkerCapabilitiesSchema = Type.Object(
  {
    runtime: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
    runtimeVersion: Type.Optional(Type.String({ maxLength: 100 })),
    os: Type.Optional(Type.String({ maxLength: 100 })),
    architecture: Type.Optional(Type.String({ maxLength: 100 })),
    cpuCount: Type.Optional(Type.Integer({ minimum: 1, maximum: 4096 })),
    memoryBytes: Type.Optional(Type.Integer({ minimum: 0, maximum: 1_099_511_627_776 })),
    maxConcurrentExecutions: Type.Optional(Type.Integer({ minimum: 1, maximum: 10_000 })),
    labels: Type.Optional(
      Type.Record(
        Type.String({ pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$" }),
        Type.String({ maxLength: 256 }),
      ),
    ),
  },
  { additionalProperties: false, description: "Worker runtime capabilities." },
);

export type WorkerCapabilities = Static<typeof WorkerCapabilitiesSchema>;

export const WorkerHeartbeatPayloadSchema = Type.Object(
  {
    status: WorkerHealthReportedSchema,
    activeExecutions: Type.Integer({ minimum: 0, maximum: 100_000 }),
    capabilities: Type.Optional(WorkerCapabilitiesSchema),
  },
  { additionalProperties: false, description: "Worker heartbeat payload." },
);

export const WorkerHeartbeatMessageSchema = Type.Object(
  {
    messageId: Type.String({ pattern: UUID_PATTERN }),
    type: Type.Literal("worker.heartbeat"),
    schemaVersion: Type.Literal(WORKER_SCHEMA_VERSION),
    createdAt: Type.String({ pattern: TIMESTAMP_PATTERN }),
    payload: WorkerHeartbeatPayloadSchema,
  },
  { additionalProperties: false, description: "Worker heartbeat message envelope." },
);

export type WorkerHeartbeatMessage = Static<typeof WorkerHeartbeatMessageSchema>;

export interface WorkerRegisteredMessage {
  messageId: string;
  type: "worker.registered";
  schemaVersion: typeof WORKER_SCHEMA_VERSION;
  createdAt: string;
  payload: {
    connectionId: string;
    workerId: string;
    organizationId: string;
    heartbeatIntervalSeconds: number;
    heartbeatTimeoutSeconds: number;
    serverTime: string;
  };
}

export interface WorkerHeartbeatAckMessage {
  messageId: string;
  type: "worker.heartbeat.ack";
  schemaVersion: typeof WORKER_SCHEMA_VERSION;
  createdAt: string;
  payload: {
    workerId: string;
    serverTime: string;
    heartbeatTimeoutSeconds: number;
  };
}

export interface WorkerErrorMessage {
  messageId: string;
  type: "worker.error";
  schemaVersion: typeof WORKER_SCHEMA_VERSION;
  createdAt: string;
  payload: {
    code: string;
    message: string;
  };
}

export type WorkerServerMessage =
  | WorkerRegisteredMessage
  | WorkerHeartbeatAckMessage
  | WorkerErrorMessage;

export const WORKER_CLOSE_CODES = {
  invalidMessage: 4400,
  credentialRotated: 4401,
  unavailable: 4403,
  heartbeatTimeout: 4408,
  replaced: 4409,
  internalError: 1011,
  shutdown: 1001,
} as const;

export const WORKER_MESSAGE_TYPES = {
  heartbeat: "worker.heartbeat",
  registered: "worker.registered",
  heartbeatAck: "worker.heartbeat.ack",
  error: "worker.error",
} as const;
