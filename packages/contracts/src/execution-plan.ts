import { type Static, Type } from "@sinclair/typebox";

export const EXECUTION_PLAN_SCHEMA_VERSION = "1.0.0";

export const ExecutionTaskKindSchema = Type.Union([
  Type.Literal("research"),
  Type.Literal("coding"),
  Type.Literal("writing"),
  Type.Literal("creative"),
  Type.Literal("general"),
]);

export type ExecutionTaskKind = Static<typeof ExecutionTaskKindSchema>;

export const ExecutionComplexitySchema = Type.Union([
  Type.Literal("simple"),
  Type.Literal("moderate"),
  Type.Literal("complex"),
]);

export type ExecutionComplexity = Static<typeof ExecutionComplexitySchema>;

export const ExecutionModelSelectionSchema = Type.Object(
  {
    provider: Type.String({ minLength: 1, maxLength: 64 }),
    model: Type.String({ minLength: 1, maxLength: 200 }),
    providerConnectionId: Type.Union([Type.String(), Type.Null()]),
    score: Type.Number(),
    reason: Type.String({ maxLength: 500 }),
  },
  { additionalProperties: false },
);

export type ExecutionModelSelection = Static<typeof ExecutionModelSelectionSchema>;

export const ExecutionPlanSchema = Type.Object(
  {
    schemaVersion: Type.Literal(EXECUTION_PLAN_SCHEMA_VERSION),
    mode: Type.Union([Type.Literal("automatic"), Type.Literal("manual")]),
    taskKind: ExecutionTaskKindSchema,
    complexity: ExecutionComplexitySchema,
    requiresTools: Type.Boolean(),
    estimatedContextTokens: Type.Integer({ minimum: 0, maximum: 1000000 }),
    selectedAgentId: Type.Union([Type.String(), Type.Null()]),
    primary: ExecutionModelSelectionSchema,
    fallbacks: Type.Array(ExecutionModelSelectionSchema, { maxItems: 8 }),
    reason: Type.String({ maxLength: 500 }),
    warnings: Type.Array(Type.String({ maxLength: 500 }), { maxItems: 32 }),
    createdAt: Type.String(),
  },
  { additionalProperties: false, description: "Durable routing decision for one execution." },
);

export type ExecutionPlan = Static<typeof ExecutionPlanSchema>;
