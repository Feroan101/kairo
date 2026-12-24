import { ExecutionPlanSchema } from "@kairo/contracts";
import { Type } from "@sinclair/typebox";
import { ErrorResponseSchema } from "../identity/schemas.ts";
import { JobRequirementsSchema } from "../jobs/requirements.ts";

const UUID_PATTERN =
  "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";

const UuidSchema = Type.String({ pattern: UUID_PATTERN });
const NullableUuidSchema = Type.Union([UuidSchema, Type.Null()]);
const NullableStringSchema = Type.Union([Type.String(), Type.Null()]);

export const ExecutionStatusSchema = Type.Union([
  Type.Literal("queued"),
  Type.Literal("analysing"),
  Type.Literal("routing"),
  Type.Literal("starting"),
  Type.Literal("running"),
  Type.Literal("waiting_for_tool"),
  Type.Literal("waiting_for_user"),
  Type.Literal("cancelling"),
  Type.Literal("recovering"),
  Type.Literal("completed"),
  Type.Literal("failed"),
  Type.Literal("cancelled"),
]);

export const ExecutionParamsSchema = Type.Object(
  { organizationId: UuidSchema, executionId: UuidSchema },
  { additionalProperties: false },
);

export const ManualExecutionSelectionSchema = Type.Object(
  {
    agentId: Type.Optional(UuidSchema),
    provider: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
    model: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
    providerConnectionId: Type.Optional(UuidSchema),
  },
  { additionalProperties: false },
);

export const CreateExecutionBodySchema = Type.Object(
  {
    agentId: Type.Optional(UuidSchema),
    task: Type.String({ minLength: 1, maxLength: 10000 }),
    manual: Type.Optional(ManualExecutionSelectionSchema),
    correlationId: Type.Optional(UuidSchema),
    requiredCapabilities: Type.Optional(JobRequirementsSchema),
  },
  {
    additionalProperties: false,
    description: "New task execution request with optional advanced selection override.",
  },
);

export const CancelExecutionBodySchema = Type.Object(
  { reason: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })) },
  { additionalProperties: false, description: "Optional execution cancellation details." },
);

export const InterruptExecutionBodySchema = Type.Object(
  {
    scope: Type.Literal("generation"),
    reason: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
  },
  {
    additionalProperties: false,
    description: "Interrupt the active generation without cancelling the whole execution.",
  },
);

export const ExecutionSchema = Type.Object(
  {
    id: UuidSchema,
    organizationId: UuidSchema,
    agentId: UuidSchema,
    requestedByUserId: NullableUuidSchema,
    status: ExecutionStatusSchema,
    task: Type.String(),
    correlationId: NullableUuidSchema,
    executionPlan: Type.Union([ExecutionPlanSchema, Type.Null()]),
    startedAt: NullableStringSchema,
    finishedAt: NullableStringSchema,
    cancellationRequestedAt: NullableStringSchema,
    cancellationReason: NullableStringSchema,
    failureCode: NullableStringSchema,
    createdAt: Type.String(),
    updatedAt: Type.String(),
  },
  { additionalProperties: false, description: "Execution record and lifecycle state." },
);

export const ExecutionListResponseSchema = Type.Object(
  { executions: Type.Array(ExecutionSchema) },
  { additionalProperties: false, description: "Executions in the organization." },
);

export const ExecutionErrorResponseSchema = ErrorResponseSchema;

export const ExecutionEventSchema = Type.Object(
  {
    eventId: UuidSchema,
    type: Type.String({ minLength: 1, maxLength: 100 }),
    schemaVersion: Type.String({ minLength: 1, maxLength: 20 }),
    occurredAt: Type.String(),
    correlationId: NullableUuidSchema,
    causationId: NullableUuidSchema,
    source: Type.Object(
      {
        component: Type.String({ minLength: 1 }),
        instanceId: NullableStringSchema,
      },
      { additionalProperties: false },
    ),
    payload: Type.Record(Type.String(), Type.Unknown()),
    receivedAt: Type.String(),
  },
  { additionalProperties: false, description: "Structured execution event." },
);

export const ExecutionEventListResponseSchema = Type.Object(
  { events: Type.Array(ExecutionEventSchema) },
  { additionalProperties: false, description: "Execution events in occurrence order." },
);
