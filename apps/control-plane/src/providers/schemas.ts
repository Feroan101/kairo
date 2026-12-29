import { Type } from "@sinclair/typebox";
import { OrganizationIdParamsSchema } from "../identity/schemas.ts";
import { PROVIDER_RESULT_CODES } from "./adapters.ts";
import {
  ModelCapabilitiesSchema,
  PROVIDER_TYPES,
  ProviderConnectionSettingsSchema,
} from "./settings.ts";

const UUID_PATTERN =
  "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";

export const ProviderConnectionParamsSchema = Type.Object(
  {
    ...OrganizationIdParamsSchema.properties,
    providerId: Type.String({ pattern: UUID_PATTERN }),
  },
  { additionalProperties: false },
);

export const CreateProviderConnectionBodySchema = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 120 }),
    type: Type.Union(PROVIDER_TYPES.map((value) => Type.Literal(value))),
    credential: Type.Optional(Type.String({ minLength: 1, maxLength: 4096 })),
    baseUrl: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
    settings: Type.Optional(ProviderConnectionSettingsSchema),
  },
  { additionalProperties: false, description: "New provider connection." },
);

export const UpdateProviderConnectionBodySchema = Type.Object(
  {
    name: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
    status: Type.Optional(Type.Union([Type.Literal("active"), Type.Literal("disabled")])),
    baseUrl: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
    settings: Type.Optional(ProviderConnectionSettingsSchema),
  },
  { additionalProperties: false, description: "Provider connection updates." },
);

export const RotateProviderCredentialBodySchema = Type.Object(
  {
    credential: Type.String({ minLength: 1, maxLength: 4096 }),
  },
  { additionalProperties: false, description: "New provider credential." },
);

export const ProviderConnectionSchema = Type.Object(
  {
    id: Type.String({ format: "uuid" }),
    organizationId: Type.String({ format: "uuid" }),
    type: Type.Union(PROVIDER_TYPES.map((value) => Type.Literal(value))),
    name: Type.String(),
    status: Type.Union([Type.Literal("active"), Type.Literal("disabled")]),
    baseUrlConfigured: Type.Boolean(),
    hasCredential: Type.Boolean(),
    settings: ProviderConnectionSettingsSchema,
    validationStatus: Type.Union([
      Type.Literal("unknown"),
      Type.Literal("valid"),
      Type.Literal("invalid"),
    ]),
    validationCode: Type.Union([Type.String(), Type.Null()]),
    discoveredModelCount: Type.Integer({ minimum: 0 }),
    lastValidatedAt: Type.Union([Type.String(), Type.Null()]),
    credentialUpdatedAt: Type.Union([Type.String(), Type.Null()]),
    createdAt: Type.String(),
    updatedAt: Type.String(),
  },
  { additionalProperties: false, description: "Provider connection without secrets." },
);

export const ProviderConnectionListResponseSchema = Type.Object(
  {
    connections: Type.Array(ProviderConnectionSchema),
  },
  { additionalProperties: false, description: "Provider connections in the organization." },
);

export const ProviderModelSchema = Type.Object(
  {
    id: Type.String({ format: "uuid" }),
    providerConnectionId: Type.String({ format: "uuid" }),
    modelId: Type.String(),
    displayName: Type.String(),
    capabilities: ModelCapabilitiesSchema,
    available: Type.Boolean(),
    discoveredAt: Type.String(),
    lastSeenAt: Type.String(),
  },
  { additionalProperties: false, description: "Model discovered for a provider connection." },
);

export const ProviderModelListResponseSchema = Type.Object(
  {
    organizationId: Type.String({ format: "uuid" }),
    providerConnectionId: Type.String({ format: "uuid" }),
    discoverySupported: Type.Boolean(),
    models: Type.Array(ProviderModelSchema),
  },
  { additionalProperties: false, description: "Models discovered for a provider connection." },
);

const ProviderResultCodeSchema = Type.Union(
  PROVIDER_RESULT_CODES.map((value) => Type.Literal(value)),
);

export const ProviderValidationResponseSchema = Type.Object(
  {
    ok: Type.Boolean(),
    code: ProviderResultCodeSchema,
    message: Type.String(),
    checkedAt: Type.String(),
    status: Type.Union([Type.Literal("valid"), Type.Literal("invalid")]),
  },
  { additionalProperties: false, description: "Provider connection validation result." },
);

export const ProviderDiscoveryResponseSchema = Type.Object(
  {
    ok: Type.Boolean(),
    code: ProviderResultCodeSchema,
    message: Type.String(),
    checkedAt: Type.String(),
    status: Type.Union([Type.Literal("valid"), Type.Literal("invalid")]),
    models: Type.Array(ProviderModelSchema),
  },
  { additionalProperties: false, description: "Provider model discovery result." },
);
