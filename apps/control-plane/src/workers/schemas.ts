import { WorkerCapabilitiesSchema } from "@kairo/contracts";
import { Type } from "@sinclair/typebox";

const UUID_PATTERN =
  "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
const WORKER_STATUSES = ["pending", "online", "offline", "disabled"] as const;
const WORKER_HEALTHS = ["unknown", "healthy", "degraded"] as const;

const TimestampOrNullSchema = Type.Union([Type.String(), Type.Null()]);

export const WorkerStatusSchema = Type.Union(WORKER_STATUSES.map((status) => Type.Literal(status)));

export const WorkerHealthSchema = Type.Union(WORKER_HEALTHS.map((health) => Type.Literal(health)));

export const WorkerSchema = Type.Object(
  {
    id: Type.String(),
    organizationId: Type.String(),
    name: Type.String(),
    status: WorkerStatusSchema,
    health: WorkerHealthSchema,
    capabilities: WorkerCapabilitiesSchema,
    activeExecutions: Type.Integer({ minimum: 0 }),
    lastHeartbeatAt: TimestampOrNullSchema,
    connectedAt: TimestampOrNullSchema,
    disconnectedAt: TimestampOrNullSchema,
    createdAt: Type.String(),
    updatedAt: Type.String(),
  },
  { additionalProperties: false, description: "Registered worker." },
);

export const WorkerListResponseSchema = Type.Object(
  { workers: Type.Array(WorkerSchema) },
  { additionalProperties: false, description: "Workers in the organization." },
);

export const WorkerParamsSchema = Type.Object(
  {
    organizationId: Type.String({ pattern: UUID_PATTERN }),
    workerId: Type.String({ pattern: UUID_PATTERN }),
  },
  { additionalProperties: false },
);

export const CreateWorkerBodySchema = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 200 }),
    capabilities: Type.Optional(WorkerCapabilitiesSchema),
  },
  { additionalProperties: false, description: "New worker registration." },
);

export const UpdateWorkerBodySchema = Type.Object(
  {
    enabled: Type.Boolean(),
  },
  { additionalProperties: false, minProperties: 1, description: "Worker administrative state." },
);

export const WorkerCredentialResponseSchema = Type.Object(
  {
    worker: WorkerSchema,
    token: Type.String({ minLength: 43, maxLength: 43 }),
  },
  {
    additionalProperties: false,
    description: "Worker and its one-time credential. The token is not retrievable later.",
  },
);
