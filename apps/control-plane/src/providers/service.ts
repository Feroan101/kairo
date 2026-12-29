import type { HarnessProviderCredential } from "@kairo/contracts";
import { and, count, eq, ne, notInArray, sql } from "drizzle-orm";
import type { AgentConfiguration } from "../db/agent-configuration.ts";
import type { Database } from "../db/client.ts";
import {
  type providerConnectionStatus,
  providerConnections,
  providerModels,
  type providerValidationStatus,
} from "../db/schema.ts";
import { conflict, HttpError, notFound } from "../errors.ts";
import { recordAuditEvent } from "../identity/service.ts";
import {
  type DiscoveredModel,
  discoverModels,
  type ProviderDiscoveryResult,
  type ProviderFetch,
  type ProviderResultCode,
  type ProviderValidationResult,
  validateConnection,
} from "./adapters.ts";
import { assertProviderManagementAccess, assertProviderReadAccess } from "./authorization.ts";
import {
  assertProviderBaseUrlAllowed,
  isTrustedProviderEndpoint,
  normalizeProviderBaseUrl,
  requiresCredential,
  supportsDiscovery,
  validateCredentialForProvider,
} from "./catalog.ts";
import {
  decryptCredential,
  encryptCredential,
  requireProviderEncryptionKey,
} from "./credentials.ts";
import {
  normalizeProviderSettings,
  type ProviderConnectionSettings,
  type ProviderType,
} from "./settings.ts";

type ConnectionStatus = (typeof providerConnectionStatus.enumValues)[number];
type ValidationStatus = (typeof providerValidationStatus.enumValues)[number];
type ProviderRow = typeof providerConnections.$inferSelect;
type ProviderModelRow = typeof providerModels.$inferSelect;

export interface ProviderRuntime {
  encryptionKey: Buffer | undefined;
  trustedBaseUrls: ReadonlySet<string>;
  fetchImpl?: ProviderFetch;
}

export interface ProviderSummary {
  id: string;
  organizationId: string;
  type: ProviderType;
  name: string;
  status: ConnectionStatus;
  baseUrlConfigured: boolean;
  hasCredential: boolean;
  settings: ProviderConnectionSettings;
  validationStatus: ValidationStatus;
  validationCode: string | null;
  discoveredModelCount: number;
  lastValidatedAt: string | null;
  credentialUpdatedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderModelSummary {
  id: string;
  providerConnectionId: string;
  modelId: string;
  displayName: string;
  capabilities: ProviderModelRow["capabilities"];
  available: boolean;
  discoveredAt: string;
  lastSeenAt: string;
}

export interface ProviderValidationResponse {
  ok: boolean;
  code: ProviderResultCode;
  message: string;
  checkedAt: string;
  status: "valid" | "invalid";
}

export interface ProviderDiscoveryResponse extends ProviderValidationResponse {
  models: ProviderModelSummary[];
}

function validationError(message: string): HttpError {
  return new HttpError(400, "VALIDATION_ERROR", message);
}

function validationStatus(result: ProviderValidationResult): ValidationStatus {
  return result.ok ? "valid" : "invalid";
}

async function getProviderRow(
  database: Database,
  organizationId: string,
  providerId: string,
): Promise<ProviderRow | undefined> {
  const [row] = await database.db
    .select()
    .from(providerConnections)
    .where(
      and(
        eq(providerConnections.id, providerId),
        eq(providerConnections.organizationId, organizationId),
      ),
    )
    .limit(1);
  return row;
}

async function requireProviderRow(
  database: Database,
  organizationId: string,
  providerId: string,
): Promise<ProviderRow> {
  const row = await getProviderRow(database, organizationId, providerId);
  if (!row) {
    throw notFound("Provider connection not found");
  }
  return row;
}

async function countModels(database: Database, providerId: string): Promise<number> {
  const [result] = await database.db
    .select({ value: count() })
    .from(providerModels)
    .where(
      and(eq(providerModels.providerConnectionId, providerId), eq(providerModels.available, true)),
    );
  return result?.value ?? 0;
}

function summarizeModel(row: ProviderModelRow): ProviderModelSummary {
  return {
    id: row.id,
    providerConnectionId: row.providerConnectionId,
    modelId: row.modelId,
    displayName: row.displayName,
    capabilities: row.capabilities,
    available: row.available,
    discoveredAt: row.discoveredAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
  };
}

async function summarizeProvider(database: Database, row: ProviderRow): Promise<ProviderSummary> {
  return {
    id: row.id,
    organizationId: row.organizationId,
    type: row.type,
    name: row.name,
    status: row.status,
    baseUrlConfigured: row.baseUrl !== null,
    hasCredential: row.credentialCiphertext !== null,
    settings: row.settings,
    validationStatus: row.validationStatus,
    validationCode: row.validationCode,
    discoveredModelCount: await countModels(database, row.id),
    lastValidatedAt: row.lastValidatedAt?.toISOString() ?? null,
    credentialUpdatedAt: row.credentialUpdatedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function requestedCredential(row: ProviderRow, runtime: ProviderRuntime): string | undefined {
  if (!isTrustedProviderEndpoint(row.type, row.baseUrl, runtime.trustedBaseUrls)) {
    throw new HttpError(500, "UNTRUSTED_PROVIDER_ENDPOINT", "Provider endpoint is not trusted");
  }
  if (!requiresCredential(row.type)) {
    return undefined;
  }
  if (!row.credentialCiphertext) {
    throw validationError("Provider credential is not configured");
  }
  return decryptCredential(
    requireProviderEncryptionKey(runtime.encryptionKey),
    row.credentialCiphertext,
    row.organizationId,
  );
}

function providerRequest(row: ProviderRow, credential: string | undefined) {
  return {
    provider: row.type,
    configuredBaseUrl: row.baseUrl,
    credential,
    settings: row.settings,
  };
}

export interface CreateProviderInput {
  organizationId: string;
  actorUserId: string;
  name: string;
  type: ProviderType;
  credential?: string;
  baseUrl?: string;
  settings?: unknown;
}

export async function createProviderConnection(
  database: Database,
  runtime: ProviderRuntime,
  input: CreateProviderInput,
): Promise<ProviderSummary> {
  await assertProviderManagementAccess(database, input.actorUserId, input.organizationId);

  const name = input.name.trim();
  if (!name) {
    throw validationError("Provider connection name is required");
  }

  const [existing] = await database.db
    .select({ id: providerConnections.id })
    .from(providerConnections)
    .where(
      and(
        eq(providerConnections.organizationId, input.organizationId),
        eq(providerConnections.name, name),
      ),
    )
    .limit(1);
  if (existing) {
    throw conflict("A provider connection with this name already exists");
  }

  const credential = validateCredentialForProvider(input.type, input.credential);
  const baseUrl = normalizeProviderBaseUrl(input.baseUrl);
  if (input.type === "ollama" && !baseUrl) {
    throw validationError(`${input.type} requires a base URL`);
  }
  assertProviderBaseUrlAllowed(input.type, baseUrl, runtime.trustedBaseUrls);
  const settings = normalizeProviderSettings(input.type, input.settings);
  const encryptionKey = credential
    ? requireProviderEncryptionKey(runtime.encryptionKey)
    : undefined;
  const credentialCiphertext = credential
    ? encryptCredential(encryptionKey as Buffer, credential, input.organizationId)
    : null;

  const [row] = await database.db
    .insert(providerConnections)
    .values({
      organizationId: input.organizationId,
      type: input.type,
      name,
      status: "active",
      baseUrl,
      credentialCiphertext,
      settings,
      createdByUserId: input.actorUserId,
      updatedByUserId: input.actorUserId,
    })
    .returning();
  if (!row) {
    throw new Error("Failed to create provider connection");
  }

  await recordAuditEvent(database, {
    action: "provider.connection_created",
    actorUserId: input.actorUserId,
    organizationId: input.organizationId,
    targetType: "provider_connection",
    targetId: row.id,
  });

  return summarizeProvider(database, row);
}

export async function listProviderConnections(
  database: Database,
  userId: string,
  organizationId: string,
): Promise<ProviderSummary[]> {
  await assertProviderReadAccess(database, userId, organizationId);
  const rows = await database.db
    .select()
    .from(providerConnections)
    .where(eq(providerConnections.organizationId, organizationId))
    .orderBy(providerConnections.name);
  const summaries: ProviderSummary[] = [];
  for (const row of rows) {
    summaries.push(await summarizeProvider(database, row));
  }
  return summaries;
}

export async function getProviderConnection(
  database: Database,
  userId: string,
  organizationId: string,
  providerId: string,
): Promise<ProviderSummary> {
  await assertProviderReadAccess(database, userId, organizationId);
  const row = await requireProviderRow(database, organizationId, providerId);
  return summarizeProvider(database, row);
}

export interface UpdateProviderInput {
  organizationId: string;
  providerId: string;
  actorUserId: string;
  name?: string;
  status?: ConnectionStatus;
  baseUrl?: string;
  settings?: unknown;
}

export async function updateProviderConnection(
  database: Database,
  runtime: ProviderRuntime,
  input: UpdateProviderInput,
): Promise<ProviderSummary> {
  await assertProviderManagementAccess(database, input.actorUserId, input.organizationId);
  const row = await requireProviderRow(database, input.organizationId, input.providerId);

  if (
    input.name === undefined &&
    input.status === undefined &&
    input.baseUrl === undefined &&
    input.settings === undefined
  ) {
    throw validationError("At least one provider field must be provided");
  }

  const values: Partial<typeof providerConnections.$inferInsert> = {
    updatedByUserId: input.actorUserId,
  };
  let invalidateDiscovery = false;

  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name) {
      throw validationError("Provider connection name is required");
    }
    const [duplicate] = await database.db
      .select({ id: providerConnections.id })
      .from(providerConnections)
      .where(
        and(
          eq(providerConnections.organizationId, input.organizationId),
          eq(providerConnections.name, name),
          ne(providerConnections.id, input.providerId),
        ),
      )
      .limit(1);
    if (duplicate) {
      throw conflict("A provider connection with this name already exists");
    }
    values.name = name;
  }
  if (input.status !== undefined) {
    values.status = input.status;
  }
  if (input.baseUrl !== undefined) {
    const baseUrl = normalizeProviderBaseUrl(input.baseUrl);
    if (row.type === "ollama" && !baseUrl) {
      throw validationError(`${row.type} requires a base URL`);
    }
    assertProviderBaseUrlAllowed(row.type, baseUrl, runtime.trustedBaseUrls);
    invalidateDiscovery = invalidateDiscovery || baseUrl !== row.baseUrl;
    values.baseUrl = baseUrl;
  }
  if (input.settings !== undefined) {
    values.settings = normalizeProviderSettings(row.type, input.settings);
    invalidateDiscovery = true;
  }
  if (invalidateDiscovery) {
    values.validationStatus = "unknown";
    values.validationCode = null;
    values.lastValidatedAt = null;
  }

  const updated = await database.db.transaction(async (tx) => {
    const [result] = await tx
      .update(providerConnections)
      .set(values)
      .where(eq(providerConnections.id, row.id))
      .returning();
    if (!result) {
      return undefined;
    }
    if (invalidateDiscovery) {
      await tx
        .update(providerModels)
        .set({ available: false })
        .where(eq(providerModels.providerConnectionId, row.id));
    }
    return result;
  });
  if (!updated) {
    throw notFound("Provider connection not found");
  }

  await recordAuditEvent(database, {
    action: "provider.connection_updated",
    actorUserId: input.actorUserId,
    organizationId: input.organizationId,
    targetType: "provider_connection",
    targetId: row.id,
  });

  return summarizeProvider(database, updated);
}

export async function rotateProviderCredential(
  database: Database,
  runtime: ProviderRuntime,
  input: {
    organizationId: string;
    providerId: string;
    actorUserId: string;
    credential: string;
  },
): Promise<ProviderSummary> {
  await assertProviderManagementAccess(database, input.actorUserId, input.organizationId);
  const row = await requireProviderRow(database, input.organizationId, input.providerId);
  const credential = validateCredentialForProvider(
    row.type,
    input.credential,
    row.credentialCiphertext,
  );
  if (!credential) {
    throw validationError("Credential must not be empty");
  }

  const ciphertext = encryptCredential(
    requireProviderEncryptionKey(runtime.encryptionKey),
    credential,
    input.organizationId,
  );
  const updated = await database.db.transaction(async (tx) => {
    const [result] = await tx
      .update(providerConnections)
      .set({
        credentialCiphertext: ciphertext,
        credentialUpdatedAt: new Date(),
        validationStatus: "unknown",
        validationCode: null,
        lastValidatedAt: null,
        updatedByUserId: input.actorUserId,
      })
      .where(eq(providerConnections.id, row.id))
      .returning();
    if (!result) {
      return undefined;
    }
    await tx
      .update(providerModels)
      .set({ available: false })
      .where(eq(providerModels.providerConnectionId, row.id));
    return result;
  });
  if (!updated) {
    throw notFound("Provider connection not found");
  }

  await recordAuditEvent(database, {
    action: "provider.credential_rotated",
    actorUserId: input.actorUserId,
    organizationId: input.organizationId,
    targetType: "provider_connection",
    targetId: row.id,
  });

  return summarizeProvider(database, updated);
}

export async function validateProviderConnection(
  database: Database,
  runtime: ProviderRuntime,
  input: {
    organizationId: string;
    providerId: string;
    actorUserId: string;
  },
): Promise<ProviderValidationResponse> {
  await assertProviderManagementAccess(database, input.actorUserId, input.organizationId);
  const row = await requireProviderRow(database, input.organizationId, input.providerId);
  const checkedAt = new Date();
  const result = await validateConnection(
    providerRequest(row, requestedCredential(row, runtime)),
    runtime.fetchImpl,
  );

  await database.db
    .update(providerConnections)
    .set({
      validationStatus: validationStatus(result),
      validationCode: result.ok ? null : result.code,
      lastValidatedAt: checkedAt,
      updatedByUserId: input.actorUserId,
    })
    .where(eq(providerConnections.id, row.id));

  await recordAuditEvent(database, {
    action: "provider.connection_validated",
    actorUserId: input.actorUserId,
    organizationId: input.organizationId,
    targetType: "provider_connection",
    targetId: row.id,
  });

  return {
    ok: result.ok,
    code: result.code,
    message: result.message,
    checkedAt: checkedAt.toISOString(),
    status: result.ok ? "valid" : "invalid",
  };
}

export async function discoverProviderModels(
  database: Database,
  runtime: ProviderRuntime,
  input: {
    organizationId: string;
    providerId: string;
    actorUserId: string;
  },
): Promise<ProviderDiscoveryResponse> {
  await assertProviderManagementAccess(database, input.actorUserId, input.organizationId);
  const row = await requireProviderRow(database, input.organizationId, input.providerId);
  const checkedAt = new Date();

  let result: ProviderDiscoveryResult;
  if (!supportsDiscovery(row.type)) {
    result = {
      ok: false,
      code: "DISCOVERY_UNSUPPORTED",
      message: "This provider does not expose model discovery.",
      models: [],
    };
  } else {
    result = await discoverModels(
      providerRequest(row, requestedCredential(row, runtime)),
      runtime.fetchImpl,
    );
  }

  await database.db.transaction(async (tx) => {
    if (result.ok) {
      const models: DiscoveredModel[] = result.models;
      if (models.length > 0) {
        await tx
          .insert(providerModels)
          .values(
            models.map((model) => ({
              organizationId: input.organizationId,
              providerConnectionId: row.id,
              providerType: row.type,
              modelId: model.modelId,
              displayName: model.displayName,
              capabilities: model.capabilities,
              lastSeenAt: checkedAt,
            })),
          )
          .onConflictDoUpdate({
            target: [providerModels.providerConnectionId, providerModels.modelId],
            set: {
              displayName: sql`excluded.display_name`,
              capabilities: sql`excluded.capabilities`,
              lastSeenAt: checkedAt,
              available: true,
            },
          });
      }

      const seenIds = models.map((model) => model.modelId);
      const staleCondition = seenIds.length
        ? and(
            eq(providerModels.providerConnectionId, row.id),
            notInArray(providerModels.modelId, seenIds),
          )
        : eq(providerModels.providerConnectionId, row.id);
      await tx.update(providerModels).set({ available: false }).where(staleCondition);
    }

    await tx
      .update(providerConnections)
      .set({
        validationStatus: validationStatus(result),
        validationCode: result.ok ? null : result.code,
        lastValidatedAt: checkedAt,
        updatedByUserId: input.actorUserId,
      })
      .where(eq(providerConnections.id, row.id));
  });

  await recordAuditEvent(database, {
    action: "provider.models_discovered",
    actorUserId: input.actorUserId,
    organizationId: input.organizationId,
    targetType: "provider_connection",
    targetId: row.id,
  });

  const models = result.ok ? await listAvailableModels(database, row.id) : [];
  return {
    ok: result.ok,
    code: result.code,
    message: result.message,
    checkedAt: checkedAt.toISOString(),
    status: result.ok ? "valid" : "invalid",
    models,
  };
}

async function listAvailableModels(
  database: Database,
  providerId: string,
): Promise<ProviderModelSummary[]> {
  const rows = await database.db
    .select()
    .from(providerModels)
    .where(
      and(eq(providerModels.providerConnectionId, providerId), eq(providerModels.available, true)),
    )
    .orderBy(providerModels.displayName, providerModels.modelId);
  return rows.map(summarizeModel);
}

export async function listProviderModels(
  database: Database,
  userId: string,
  organizationId: string,
  providerId: string,
): Promise<{
  organizationId: string;
  providerConnectionId: string;
  discoverySupported: boolean;
  models: ProviderModelSummary[];
}> {
  await assertProviderReadAccess(database, userId, organizationId);
  const row = await requireProviderRow(database, organizationId, providerId);
  return {
    organizationId,
    providerConnectionId: row.id,
    discoverySupported: supportsDiscovery(row.type),
    models: await listAvailableModels(database, row.id),
  };
}

export async function assertAgentModelSelection(
  database: Database,
  organizationId: string,
  configuration: AgentConfiguration,
): Promise<void> {
  const providerConnectionId = configuration.providerConnectionId;
  if (!providerConnectionId) {
    return;
  }

  const [connection] = await database.db
    .select()
    .from(providerConnections)
    .where(
      and(
        eq(providerConnections.id, providerConnectionId),
        eq(providerConnections.organizationId, organizationId),
      ),
    )
    .limit(1);
  if (connection?.status !== "active") {
    throw validationError("Selected provider connection is unavailable");
  }
  if (connection.type !== configuration.modelProvider) {
    throw validationError("Selected provider connection does not match the model provider");
  }

  const [model] = await database.db
    .select()
    .from(providerModels)
    .where(
      and(
        eq(providerModels.providerConnectionId, providerConnectionId),
        eq(providerModels.modelId, configuration.model ?? ""),
        eq(providerModels.available, true),
      ),
    )
    .limit(1);
  if (!model) {
    throw validationError("Selected model is not available for this provider connection");
  }
  if (
    configuration.modelSettings?.streamResponses === true &&
    model.capabilities?.streaming !== true
  ) {
    throw validationError("Selected model does not support streaming responses");
  }
  if (
    configuration.tools?.some((tool) => tool.allowed) === true &&
    model.capabilities?.toolCalls !== true
  ) {
    throw validationError("Selected model does not support tool calls");
  }
}

export async function resolveExecutionProvider(
  database: Database,
  runtime: ProviderRuntime,
  input: { organizationId: string; configuration: AgentConfiguration },
): Promise<HarnessProviderCredential | undefined> {
  const providerConnectionId = input.configuration.providerConnectionId;
  if (!providerConnectionId) {
    return undefined;
  }

  const row = await getProviderRow(database, input.organizationId, providerConnectionId);
  if (row?.status !== "active") {
    throw validationError("Selected provider connection is unavailable");
  }
  if (row.type !== input.configuration.modelProvider) {
    throw validationError("Selected provider connection does not match the model provider");
  }

  return {
    provider: row.type,
    providerConnectionId: row.id,
    ...(row.baseUrl ? { baseUrl: row.baseUrl } : {}),
    ...(requiresCredential(row.type) ? { apiKey: requestedCredential(row, runtime) } : {}),
  };
}
