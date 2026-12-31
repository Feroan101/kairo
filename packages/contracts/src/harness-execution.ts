import { type Static, Type } from "@sinclair/typebox";

export const HARNESS_EXECUTION_SCHEMA_VERSION = "1.0.0";

const UUID_PATTERN =
  "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
const PROVIDER_PATTERN = "^[a-z][a-z0-9_.-]{0,63}$";
const MODEL_PATTERN = "^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$";
const PERMISSION_PATTERN = "^[a-z][a-z0-9_.:-]{0,127}$";
const TOOL_NAME_PATTERN = "^[A-Za-z][A-Za-z0-9_.-]{0,63}$";

export const HarnessModelSchema = Type.Object(
  {
    provider: Type.String({ minLength: 1, maxLength: 64, pattern: PROVIDER_PATTERN }),
    model: Type.String({ minLength: 1, maxLength: 200, pattern: MODEL_PATTERN }),
    providerConnectionId: Type.Optional(Type.String({ pattern: UUID_PATTERN })),
    temperature: Type.Optional(Type.Number({ minimum: 0, maximum: 2 })),
    maxTokens: Type.Optional(Type.Integer({ minimum: 1, maximum: 100000 })),
    timeoutSeconds: Type.Number({ minimum: 0.001, maximum: 300 }),
    streamResponses: Type.Boolean(),
  },
  { additionalProperties: false, description: "Model selection for a harness execution." },
);

export type HarnessModel = Static<typeof HarnessModelSchema>;

export const HarnessExecutionPolicySchema = Type.Object(
  {
    maxIterations: Type.Integer({ minimum: 1, maximum: 100 }),
    maxModelRequests: Type.Integer({ minimum: 1, maximum: 100 }),
    maxToolCalls: Type.Integer({ minimum: 0, maximum: 100 }),
    timeoutSeconds: Type.Number({ minimum: 1, maximum: 3600 }),
    generationInterruptGraceSeconds: Type.Optional(Type.Number({ minimum: 0, maximum: 10 })),
  },
  { additionalProperties: false, description: "Execution limits enforced by the harness." },
);

export type HarnessExecutionPolicy = Static<typeof HarnessExecutionPolicySchema>;

export const HarnessToolPermissionSchema = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 64, pattern: TOOL_NAME_PATTERN }),
    allowed: Type.Boolean(),
    permissions: Type.Array(
      Type.String({ minLength: 1, maxLength: 128, pattern: PERMISSION_PATTERN }),
      { maxItems: 128 },
    ),
  },
  { additionalProperties: false, description: "Per-tool permission policy for an execution." },
);

export type HarnessToolPermission = Static<typeof HarnessToolPermissionSchema>;

export const HarnessExecutionSpecSchema = Type.Object(
  {
    systemInstructions: Type.Union([Type.String({ maxLength: 8000 }), Type.Null()]),
    model: HarnessModelSchema,
    fallbackModels: Type.Optional(Type.Array(HarnessModelSchema, { maxItems: 8 })),
    tools: Type.Optional(Type.Array(HarnessToolPermissionSchema, { maxItems: 64 })),
    grantedPermissions: Type.Array(
      Type.String({ minLength: 1, maxLength: 128, pattern: PERMISSION_PATTERN }),
      { maxItems: 128 },
    ),
    policy: HarnessExecutionPolicySchema,
  },
  { additionalProperties: false, description: "Normalized agent execution settings." },
);

export type HarnessExecutionSpec = Static<typeof HarnessExecutionSpecSchema>;

export const HarnessExecutionInputSchema = Type.Object(
  {
    schemaVersion: Type.Literal(HARNESS_EXECUTION_SCHEMA_VERSION),
    jobId: Type.String({ pattern: UUID_PATTERN }),
    organizationId: Type.String({ pattern: UUID_PATTERN }),
    executionId: Type.String({ pattern: UUID_PATTERN }),
    agentId: Type.String({ pattern: UUID_PATTERN }),
    attempt: Type.Integer({ minimum: 0, maximum: 1_000_000 }),
    correlationId: Type.Union([Type.String({ pattern: UUID_PATTERN }), Type.Null()]),
    task: Type.String({ minLength: 1, maxLength: 1_000_000 }),
    execution: HarnessExecutionSpecSchema,
  },
  { additionalProperties: false, description: "Versioned input file consumed by the harness." },
);

export type HarnessExecutionInput = Static<typeof HarnessExecutionInputSchema>;

const TIMESTAMP_PATTERN =
  "^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\\.[0-9]{1,9})?Z$";

export const HarnessEventEnvelopeSchema = Type.Object(
  {
    eventId: Type.String({ pattern: UUID_PATTERN }),
    type: Type.String({ pattern: "^[a-z][a-z0-9]*(\\.[a-z0-9]+)+$", maxLength: 100 }),
    schemaVersion: Type.Literal(HARNESS_EXECUTION_SCHEMA_VERSION),
    occurredAt: Type.String({ pattern: TIMESTAMP_PATTERN }),
    correlationId: Type.Optional(Type.String({ pattern: UUID_PATTERN })),
    causationId: Type.Optional(Type.String({ pattern: UUID_PATTERN })),
    source: Type.Object(
      {
        component: Type.String({ minLength: 1, maxLength: 100 }),
        instanceId: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
      },
      { additionalProperties: false },
    ),
    payload: Type.Record(Type.String(), Type.Any()),
  },
  { additionalProperties: false, description: "Harness execution event envelope." },
);

export type HarnessEventEnvelope = Static<typeof HarnessEventEnvelopeSchema>;

export const HarnessProviderCredentialSchema = Type.Object(
  {
    provider: Type.Union([
      Type.Literal("anthropic"),
      Type.Literal("gemini"),
      Type.Literal("ollama"),
      Type.Literal("openai"),
    ]),
    providerConnectionId: Type.Optional(Type.String({ pattern: UUID_PATTERN })),
    apiKey: Type.Optional(Type.String({ minLength: 1, maxLength: 10_000 })),
    baseUrl: Type.Optional(Type.String({ minLength: 1, maxLength: 2_048 })),
  },
  {
    additionalProperties: false,
    description: "Short-lived provider settings delivered only to an opted-in worker.",
  },
);

export type HarnessProviderCredential = Static<typeof HarnessProviderCredentialSchema>;

export const HarnessGenerationInterruptCommandSchema = Type.Object(
  {
    schemaVersion: Type.Literal(HARNESS_EXECUTION_SCHEMA_VERSION),
    commandId: Type.String({ minLength: 1, maxLength: 200 }),
    type: Type.Literal("generation.interrupt"),
    jobId: Type.String({ pattern: UUID_PATTERN }),
    executionId: Type.String({ pattern: UUID_PATTERN }),
    requestedAt: Type.String({ pattern: TIMESTAMP_PATTERN }),
    reason: Type.Union([Type.String({ maxLength: 500 }), Type.Null()]),
  },
  { additionalProperties: false, description: "Durable control command consumed by the harness." },
);

export type HarnessGenerationInterruptCommand = Static<
  typeof HarnessGenerationInterruptCommandSchema
>;

export const HarnessGenerationResumeCommandSchema = Type.Object(
  {
    schemaVersion: Type.Literal(HARNESS_EXECUTION_SCHEMA_VERSION),
    commandId: Type.String({ minLength: 1, maxLength: 200 }),
    type: Type.Literal("generation.resume"),
    jobId: Type.String({ pattern: UUID_PATTERN }),
    executionId: Type.String({ pattern: UUID_PATTERN }),
    requestedAt: Type.String({ pattern: TIMESTAMP_PATTERN }),
  },
  { additionalProperties: false, description: "Durable resume command consumed by the harness." },
);

export type HarnessGenerationResumeCommand = Static<typeof HarnessGenerationResumeCommandSchema>;

export const HarnessCommandSchema = Type.Union([
  HarnessGenerationInterruptCommandSchema,
  HarnessGenerationResumeCommandSchema,
]);

export type HarnessCommand = Static<typeof HarnessCommandSchema>;

export const HarnessExecutionResultSchema = Type.Object(
  {
    schemaVersion: Type.Literal(HARNESS_EXECUTION_SCHEMA_VERSION),
    executionId: Type.String({ pattern: UUID_PATTERN }),
    status: Type.Union([
      Type.Literal("completed"),
      Type.Literal("failed"),
      Type.Literal("cancelled"),
    ]),
    output: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    error: Type.Optional(
      Type.Union([
        Type.Object(
          {
            code: Type.String({ minLength: 1, maxLength: 100 }),
            message: Type.String({ minLength: 1, maxLength: 4000 }),
            retryable: Type.Boolean(),
          },
          { additionalProperties: false },
        ),
        Type.Null(),
      ]),
    ),
    terminalReason: Type.Optional(Type.Union([Type.String({ maxLength: 100 }), Type.Null()])),
    iterations: Type.Optional(Type.Integer({ minimum: 0 })),
    modelRequests: Type.Optional(Type.Integer({ minimum: 0 })),
    toolCalls: Type.Optional(Type.Integer({ minimum: 0 })),
  },
  { additionalProperties: false, description: "Terminal result written by the harness CLI." },
);

export type HarnessExecutionResult = Static<typeof HarnessExecutionResultSchema>;
