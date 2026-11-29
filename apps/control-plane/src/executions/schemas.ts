import { Type } from "@sinclair/typebox";
import { ErrorResponseSchema } from "../identity/schemas.ts";

const UUID_PATTERN =
  "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";

const UuidSchema = Type.String({ pattern: UUID_PATTERN });
const NullableUuidSchema = Type.Union([UuidSchema, Type.Null()]);
const NullableStringSchema = Type.Union([Type.String(), Type.Null()]);

export const ExecutionStatusSchema = Type.Union([
  Type.Literal("queued"),
  Type.Literal("starting"),
  Type.Literal("running"),
  Type.Literal("recovering"),
  Type.Literal("completed"),
  Type.Literal("failed"),
  Type.Literal("cancelled"),
]);

export const ExecutionParamsSchema = Type.Object(
  { organizationId: UuidSchema, executionId: UuidSchema },
  { additionalProperties: false },
);

export const CreateExecutionBodySchema = Type.Object(
  {
    agentId: UuidSchema,
    task: Type.String({ minLength: 1, maxLength: 10000 }),
    correlationId: Type.Optional(UuidSchema),
  },
  { additionalProperties: false },
);

export const CancelExecutionBodySchema = Type.Object(
  { reason: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })) },
  { additionalProperties: false },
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
    startedAt: NullableStringSchema,
    finishedAt: NullableStringSchema,
    cancellationRequestedAt: NullableStringSchema,
    cancellationReason: NullableStringSchema,
    failureCode: NullableStringSchema,
    createdAt: Type.String(),
    updatedAt: Type.String(),
  },
  { additionalProperties: false },
);

export const ExecutionListResponseSchema = Type.Object(
  { executions: Type.Array(ExecutionSchema) },
  { additionalProperties: false },
);

export const ExecutionErrorResponseSchema = ErrorResponseSchema;
