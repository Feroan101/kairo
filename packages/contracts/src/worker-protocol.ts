import { type Static, type TSchema, Type } from "@sinclair/typebox";
import {
  HarnessEventEnvelopeSchema,
  HarnessExecutionSpecSchema,
  HarnessProviderCredentialSchema,
} from "./harness-execution.js";
import { JobRequirementsSchema } from "./job-requirements.js";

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
    credentialInjection: Type.Optional(Type.Boolean()),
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

const WorkerExecutionEventPayloadSchema = Type.Object(
  {
    jobId: Type.String({ pattern: UUID_PATTERN }),
    leaseId: Type.String({ pattern: UUID_PATTERN }),
    event: HarnessEventEnvelopeSchema,
  },
  { additionalProperties: false, description: "Structured event emitted by the harness." },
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
export const WorkerExecutionEventMessageSchema = workerJobMessageSchema(
  "worker.execution.event",
  WorkerExecutionEventPayloadSchema,
);

export type WorkerJobClaimMessage = Static<typeof WorkerJobClaimMessageSchema>;
export type WorkerJobRenewMessage = Static<typeof WorkerJobRenewMessageSchema>;
export type WorkerJobAcceptedMessage = Static<typeof WorkerJobAcceptedMessageSchema>;
export type WorkerJobRunningMessage = Static<typeof WorkerJobRunningMessageSchema>;
export type WorkerJobCompletedMessage = Static<typeof WorkerJobCompletedMessageSchema>;
export type WorkerJobFailedMessage = Static<typeof WorkerJobFailedMessageSchema>;
export type WorkerJobCancelledMessage = Static<typeof WorkerJobCancelledMessageSchema>;
export type WorkerExecutionEventMessage = Static<typeof WorkerExecutionEventMessageSchema>;

export type WorkerInboundMessage =
  | WorkerHeartbeatMessage
  | WorkerJobClaimMessage
  | WorkerJobRenewMessage
  | WorkerJobAcceptedMessage
  | WorkerJobRunningMessage
  | WorkerJobCompletedMessage
  | WorkerJobFailedMessage
  | WorkerJobCancelledMessage
  | WorkerExecutionEventMessage;

const NullableStringSchema = Type.Union([Type.String(), Type.Null()]);
export const WorkerJobAssignmentSchema = Type.Object(
  {
    jobId: Type.String({ pattern: UUID_PATTERN }),
    organizationId: Type.String({ pattern: UUID_PATTERN }),
    executionId: Type.String({ pattern: UUID_PATTERN }),
    agentId: Type.String({ pattern: UUID_PATTERN }),
    task: Type.String({ maxLength: 1_000_000 }),
    correlationId: NullableStringSchema,
    status: Type.String({ minLength: 1, maxLength: 40 }),
    leaseId: Type.String({ pattern: UUID_PATTERN }),
    leaseExpiresAt: Type.String({ pattern: TIMESTAMP_PATTERN }),
    attempt: Type.Integer({ minimum: 0, maximum: 1_000_000 }),
    maxAttempts: Type.Integer({ minimum: 1, maximum: 1_000_000 }),
    requiredCapabilities: JobRequirementsSchema,
    cancellationRequestedAt: Type.Union([Type.String({ pattern: TIMESTAMP_PATTERN }), Type.Null()]),
    cancellationReason: NullableStringSchema,
    generationInterruptRequestedAt: Type.Union([
      Type.String({ pattern: TIMESTAMP_PATTERN }),
      Type.Null(),
    ]),
    generationInterruptReason: NullableStringSchema,
    execution: Type.Optional(HarnessExecutionSpecSchema),
    providerCredential: Type.Optional(Type.Union([HarnessProviderCredentialSchema, Type.Null()])),
    providerCredentials: Type.Optional(
      Type.Array(HarnessProviderCredentialSchema, { maxItems: 8 }),
    ),
  },
  { additionalProperties: false, description: "Active job assignment delivered to a worker." },
);

export type WorkerJobAssignment = Static<typeof WorkerJobAssignmentSchema>;

function serverMessageSchema<TType extends string, TPayload extends TSchema>(
  type: TType,
  payload: TPayload,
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

export const WorkerJobAvailableMessageSchema = serverMessageSchema(
  "worker.job.available",
  Type.Object(
    {
      jobId: Type.String({ pattern: UUID_PATTERN }),
      organizationId: Type.String({ pattern: UUID_PATTERN }),
      executionId: Type.String({ pattern: UUID_PATTERN }),
      agentId: Type.String({ pattern: UUID_PATTERN }),
      requiredCapabilities: JobRequirementsSchema,
      createdAt: Type.String({ pattern: TIMESTAMP_PATTERN }),
    },
    { additionalProperties: false },
  ),
);

export const WorkerJobAssignedMessageSchema = serverMessageSchema(
  "worker.job.assigned",
  WorkerJobAssignmentSchema,
);

export const WorkerJobClaimedMessageSchema = serverMessageSchema(
  "worker.job.claimed",
  WorkerJobAssignmentSchema,
);

export const WorkerJobRenewedMessageSchema = serverMessageSchema(
  "worker.job.renewed",
  Type.Object(
    {
      jobId: Type.String({ pattern: UUID_PATTERN }),
      leaseId: Type.String({ pattern: UUID_PATTERN }),
      leaseExpiresAt: Type.String({ pattern: TIMESTAMP_PATTERN }),
      serverTime: Type.String({ pattern: TIMESTAMP_PATTERN }),
    },
    { additionalProperties: false },
  ),
);

export const WorkerJobUpdatedMessageSchema = serverMessageSchema(
  "worker.job.updated",
  Type.Object(
    {
      jobId: Type.String({ pattern: UUID_PATTERN }),
      status: Type.String({ minLength: 1, maxLength: 40 }),
      leaseId: Type.Union([Type.String({ pattern: UUID_PATTERN }), Type.Null()]),
      attempt: Type.Integer({ minimum: 0, maximum: 1_000_000 }),
      updatedAt: Type.String({ pattern: TIMESTAMP_PATTERN }),
      finishedAt: Type.Union([Type.String({ pattern: TIMESTAMP_PATTERN }), Type.Null()]),
      failureCode: NullableStringSchema,
      cancellationRequestedAt: Type.Union([
        Type.String({ pattern: TIMESTAMP_PATTERN }),
        Type.Null(),
      ]),
      generationInterruptRequestedAt: Type.Union([
        Type.String({ pattern: TIMESTAMP_PATTERN }),
        Type.Null(),
      ]),
    },
    { additionalProperties: false },
  ),
);

export const WorkerJobCancelMessageSchema = serverMessageSchema(
  "worker.job.cancel",
  Type.Object(
    {
      jobId: Type.String({ pattern: UUID_PATTERN }),
      leaseId: Type.String({ pattern: UUID_PATTERN }),
      reason: NullableStringSchema,
      requestedAt: Type.String({ pattern: TIMESTAMP_PATTERN }),
    },
    { additionalProperties: false },
  ),
);

export const WorkerGenerationInterruptMessageSchema = serverMessageSchema(
  "worker.execution.generation_interrupt",
  Type.Object(
    {
      jobId: Type.String({ pattern: UUID_PATTERN }),
      leaseId: Type.String({ pattern: UUID_PATTERN }),
      reason: NullableStringSchema,
      requestedAt: Type.String({ pattern: TIMESTAMP_PATTERN }),
    },
    { additionalProperties: false },
  ),
);

export const WorkerRegisteredMessageSchema = serverMessageSchema(
  "worker.registered",
  Type.Object(
    {
      connectionId: Type.String({ pattern: UUID_PATTERN }),
      workerId: Type.String({ pattern: UUID_PATTERN }),
      organizationId: Type.String({ pattern: UUID_PATTERN }),
      heartbeatIntervalSeconds: Type.Integer({ minimum: 1, maximum: 3_600 }),
      heartbeatTimeoutSeconds: Type.Integer({ minimum: 1, maximum: 86_400 }),
      serverTime: Type.String({ pattern: TIMESTAMP_PATTERN }),
    },
    { additionalProperties: false },
  ),
);

export const WorkerHeartbeatAckMessageSchema = serverMessageSchema(
  "worker.heartbeat.ack",
  Type.Object(
    {
      workerId: Type.String({ pattern: UUID_PATTERN }),
      serverTime: Type.String({ pattern: TIMESTAMP_PATTERN }),
      heartbeatTimeoutSeconds: Type.Integer({ minimum: 1, maximum: 86_400 }),
    },
    { additionalProperties: false },
  ),
);

export const WorkerExecutionEventAckMessageSchema = serverMessageSchema(
  "worker.execution.event.ack",
  Type.Object(
    {
      jobId: Type.String({ pattern: UUID_PATTERN }),
      leaseId: Type.String({ pattern: UUID_PATTERN }),
      eventId: Type.String({ pattern: UUID_PATTERN }),
    },
    { additionalProperties: false },
  ),
);

export const WorkerErrorMessageSchema = serverMessageSchema(
  "worker.error",
  Type.Object(
    {
      code: Type.String({ pattern: "^[A-Z][A-Z0-9_]{0,63}$" }),
      message: Type.String({ maxLength: 1_000 }),
      jobId: Type.Optional(Type.String({ pattern: UUID_PATTERN })),
      leaseId: Type.Optional(Type.String({ pattern: UUID_PATTERN })),
    },
    { additionalProperties: false },
  ),
);

export const WorkerServerMessageSchema = Type.Union([
  WorkerRegisteredMessageSchema,
  WorkerHeartbeatAckMessageSchema,
  WorkerErrorMessageSchema,
  WorkerJobAvailableMessageSchema,
  WorkerJobAssignedMessageSchema,
  WorkerJobClaimedMessageSchema,
  WorkerJobRenewedMessageSchema,
  WorkerJobUpdatedMessageSchema,
  WorkerJobCancelMessageSchema,
  WorkerGenerationInterruptMessageSchema,
  WorkerExecutionEventAckMessageSchema,
]);

export type WorkerJobAvailableMessage = Static<typeof WorkerJobAvailableMessageSchema>;
export type WorkerJobAssignedMessage = Static<typeof WorkerJobAssignedMessageSchema>;
export type WorkerJobClaimedMessage = Static<typeof WorkerJobClaimedMessageSchema>;
export type WorkerJobRenewedMessage = Static<typeof WorkerJobRenewedMessageSchema>;
export type WorkerJobUpdatedMessage = Static<typeof WorkerJobUpdatedMessageSchema>;
export type WorkerJobCancelMessage = Static<typeof WorkerJobCancelMessageSchema>;
export type WorkerGenerationInterruptMessage = Static<
  typeof WorkerGenerationInterruptMessageSchema
>;
export type WorkerExecutionEventAckMessage = Static<typeof WorkerExecutionEventAckMessageSchema>;
export type WorkerRegisteredMessage = Static<typeof WorkerRegisteredMessageSchema>;
export type WorkerHeartbeatAckMessage = Static<typeof WorkerHeartbeatAckMessageSchema>;
export type WorkerErrorMessage = Static<typeof WorkerErrorMessageSchema>;

export type WorkerServerMessage = Static<typeof WorkerServerMessageSchema>;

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
  executionEvent: "worker.execution.event",
  executionEventAck: "worker.execution.event.ack",
  jobAvailable: "worker.job.available",
  jobAssigned: "worker.job.assigned",
  jobClaimed: "worker.job.claimed",
  jobRenewed: "worker.job.renewed",
  jobUpdated: "worker.job.updated",
  jobCancel: "worker.job.cancel",
  generationInterrupt: "worker.execution.generation_interrupt",
} as const;
