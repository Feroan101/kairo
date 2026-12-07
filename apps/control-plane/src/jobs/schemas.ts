import { Type } from "@sinclair/typebox";
import { JobRequirementsSchema } from "./requirements.ts";

const UUID_PATTERN =
  "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";

const UuidSchema = Type.String({ pattern: UUID_PATTERN });
const NullableUuidSchema = Type.Union([UuidSchema, Type.Null()]);
const NullableStringSchema = Type.Union([Type.String(), Type.Null()]);

export const JobStatusSchema = Type.Union([
  Type.Literal("queued"),
  Type.Literal("claimed"),
  Type.Literal("accepted"),
  Type.Literal("running"),
  Type.Literal("completed"),
  Type.Literal("failed"),
  Type.Literal("cancelled"),
]);

export const JobSchema = Type.Object(
  {
    id: UuidSchema,
    organizationId: UuidSchema,
    executionId: UuidSchema,
    agentId: UuidSchema,
    status: JobStatusSchema,
    requiredCapabilities: JobRequirementsSchema,
    workerId: NullableUuidSchema,
    leaseId: NullableUuidSchema,
    attempt: Type.Integer({ minimum: 0 }),
    maxAttempts: Type.Integer({ minimum: 1 }),
    leaseExpiresAt: NullableStringSchema,
    lastLeaseRenewedAt: NullableStringSchema,
    claimedAt: NullableStringSchema,
    acceptedAt: NullableStringSchema,
    startedAt: NullableStringSchema,
    finishedAt: NullableStringSchema,
    cancellationRequestedAt: NullableStringSchema,
    cancellationReason: NullableStringSchema,
    failureCode: NullableStringSchema,
    createdAt: Type.String(),
    updatedAt: Type.String(),
  },
  { additionalProperties: false, description: "Durable execution job and worker assignment." },
);

export const JobListResponseSchema = Type.Object(
  { jobs: Type.Array(JobSchema) },
  { additionalProperties: false, description: "Jobs in the organization." },
);

export const JobParamsSchema = Type.Object(
  { organizationId: UuidSchema, jobId: UuidSchema },
  { additionalProperties: false },
);
