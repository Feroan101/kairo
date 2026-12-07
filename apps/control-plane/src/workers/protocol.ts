import { type Static, Type } from "@sinclair/typebox";
import type { JobRequirements } from "../jobs/requirements.ts";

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

const WorkerJobClaimPayloadSchema = Type.Object(
  {
    jobId: Type.Optional(Type.String({ pattern: UUID_PATTERN })),
  },
  { additionalProperties: false, description: "Optional specific job to claim." },
);

const WorkerJobLeasePayloadSchema = Type.Object(
  {
    jobId: Type.String({ pattern: UUID_PATTERN }),
    leaseId: Type.String({ pattern: UUID_PATTERN }),
  },
  { additionalProperties: false, description: "Job and lease ownership." },
);

const WorkerJobFailedPayloadSchema = Type.Object(
  {
    jobId: Type.String({ pattern: UUID_PATTERN }),
    leaseId: Type.String({ pattern: UUID_PATTERN }),
    failureCode: Type.String({ pattern: "^[A-Z][A-Z0-9_]{0,63}$" }),
    reason: Type.Optional(Type.String({ maxLength: 500 })),
    retryable: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false, description: "Job failure report." },
);

const WorkerJobCancelledPayloadSchema = Type.Object(
  {
    jobId: Type.String({ pattern: UUID_PATTERN }),
    leaseId: Type.String({ pattern: UUID_PATTERN }),
    reason: Type.Optional(Type.String({ maxLength: 500 })),
  },
  { additionalProperties: false, description: "Job cancellation report." },
);

function workerJobMessageSchema<TType extends string>(
  type: TType,
  payload: ReturnType<typeof Type.Object>,
) {
  return Type.Object(
    {
      messageId: Type.String({ pattern: UUID_PATTERN }),
      type: Type.Literal(type),
      schemaVersion: Type.Literal(WORKER_SCHEMA_VERSION),
      createdAt: Type.String({ pattern: TIMESTAMP_PATTERN }),
      payload,
    },
    { additionalProperties: false },
  );
}

export const WorkerJobClaimMessageSchema = workerJobMessageSchema(
  "worker.job.claim",
  WorkerJobClaimPayloadSchema,
);
export const WorkerJobRenewMessageSchema = workerJobMessageSchema(
  "worker.job.renew",
  WorkerJobLeasePayloadSchema,
);
export const WorkerJobAcceptedMessageSchema = workerJobMessageSchema(
  "worker.job.accepted",
  WorkerJobLeasePayloadSchema,
);
export const WorkerJobRunningMessageSchema = workerJobMessageSchema(
  "worker.job.running",
  WorkerJobLeasePayloadSchema,
);
export const WorkerJobCompletedMessageSchema = workerJobMessageSchema(
  "worker.job.completed",
  WorkerJobLeasePayloadSchema,
);
export const WorkerJobFailedMessageSchema = workerJobMessageSchema(
  "worker.job.failed",
  WorkerJobFailedPayloadSchema,
);
export const WorkerJobCancelledMessageSchema = workerJobMessageSchema(
  "worker.job.cancelled",
  WorkerJobCancelledPayloadSchema,
);

export type WorkerJobClaimMessage = Static<typeof WorkerJobClaimMessageSchema>;
export type WorkerJobRenewMessage = Static<typeof WorkerJobRenewMessageSchema>;
export type WorkerJobAcceptedMessage = Static<typeof WorkerJobAcceptedMessageSchema>;
export type WorkerJobRunningMessage = Static<typeof WorkerJobRunningMessageSchema>;
export type WorkerJobCompletedMessage = Static<typeof WorkerJobCompletedMessageSchema>;
export type WorkerJobFailedMessage = Static<typeof WorkerJobFailedMessageSchema>;
export type WorkerJobCancelledMessage = Static<typeof WorkerJobCancelledMessageSchema>;

export type WorkerInboundMessage =
  | WorkerHeartbeatMessage
  | WorkerJobClaimMessage
  | WorkerJobRenewMessage
  | WorkerJobAcceptedMessage
  | WorkerJobRunningMessage
  | WorkerJobCompletedMessage
  | WorkerJobFailedMessage
  | WorkerJobCancelledMessage;

export interface WorkerJobAssignment {
  jobId: string;
  organizationId: string;
  executionId: string;
  agentId: string;
  task: string;
  correlationId: string | null;
  status: string;
  leaseId: string;
  leaseExpiresAt: string;
  attempt: number;
  maxAttempts: number;
  requiredCapabilities: JobRequirements;
  cancellationRequestedAt: string | null;
  cancellationReason: string | null;
}

export interface WorkerJobAvailableMessage {
  messageId: string;
  type: "worker.job.available";
  schemaVersion: typeof WORKER_SCHEMA_VERSION;
  createdAt: string;
  payload: {
    jobId: string;
    organizationId: string;
    executionId: string;
    agentId: string;
    requiredCapabilities: JobRequirements;
    createdAt: string;
  };
}

export interface WorkerJobAssignedMessage {
  messageId: string;
  type: "worker.job.assigned";
  schemaVersion: typeof WORKER_SCHEMA_VERSION;
  createdAt: string;
  payload: WorkerJobAssignment;
}

export interface WorkerJobClaimedMessage {
  messageId: string;
  type: "worker.job.claimed";
  schemaVersion: typeof WORKER_SCHEMA_VERSION;
  createdAt: string;
  payload: WorkerJobAssignment;
}

export interface WorkerJobRenewedMessage {
  messageId: string;
  type: "worker.job.renewed";
  schemaVersion: typeof WORKER_SCHEMA_VERSION;
  createdAt: string;
  payload: {
    jobId: string;
    leaseId: string;
    leaseExpiresAt: string;
    serverTime: string;
  };
}

export interface WorkerJobUpdatedMessage {
  messageId: string;
  type: "worker.job.updated";
  schemaVersion: typeof WORKER_SCHEMA_VERSION;
  createdAt: string;
  payload: {
    jobId: string;
    status: string;
    leaseId: string;
    attempt: number;
    updatedAt: string;
    finishedAt: string | null;
    failureCode: string | null;
    cancellationRequestedAt: string | null;
  };
}

export interface WorkerJobCancelMessage {
  messageId: string;
  type: "worker.job.cancel";
  schemaVersion: typeof WORKER_SCHEMA_VERSION;
  createdAt: string;
  payload: {
    jobId: string;
    leaseId: string;
    reason: string | null;
    requestedAt: string;
  };
}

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
  | WorkerErrorMessage
  | WorkerJobAvailableMessage
  | WorkerJobAssignedMessage
  | WorkerJobClaimedMessage
  | WorkerJobRenewedMessage
  | WorkerJobUpdatedMessage
  | WorkerJobCancelMessage;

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
  jobClaim: "worker.job.claim",
  jobRenew: "worker.job.renew",
  jobAccepted: "worker.job.accepted",
  jobRunning: "worker.job.running",
  jobCompleted: "worker.job.completed",
  jobFailed: "worker.job.failed",
  jobCancelled: "worker.job.cancelled",
  jobAvailable: "worker.job.available",
  jobAssigned: "worker.job.assigned",
  jobClaimed: "worker.job.claimed",
  jobRenewed: "worker.job.renewed",
  jobUpdated: "worker.job.updated",
  jobCancel: "worker.job.cancel",
} as const;
