import type { ExecutionPlan, HarnessExecutionSpec, WorkerCapabilities } from "@kairo/contracts";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { JobRequirements } from "../jobs/requirements.ts";
import {
  DEFAULT_MODEL_CAPABILITIES,
  type ModelCapabilities,
  PROVIDER_TYPES,
  type ProviderConnectionSettings,
} from "../providers/settings.ts";
import type { AgentConfiguration } from "./agent-configuration.ts";

export const organizationRole = pgEnum("organization_role", ["owner", "admin", "member"]);
export const agentStatus = pgEnum("agent_status", ["active", "paused", "archived"]);
export const executionStatus = pgEnum("execution_status", [
  "queued",
  "analysing",
  "routing",
  "starting",
  "running",
  "waiting_for_tool",
  "waiting_for_user",
  "cancelling",
  "recovering",
  "completed",
  "failed",
  "cancelled",
]);
export const jobStatus = pgEnum("job_status", [
  "queued",
  "claimed",
  "accepted",
  "running",
  "completed",
  "failed",
  "cancelled",
]);
export const providerConnectionType = pgEnum("provider_connection_type", [...PROVIDER_TYPES]);
export const providerConnectionStatus = pgEnum("provider_connection_status", [
  "active",
  "disabled",
]);
export const providerValidationStatus = pgEnum("provider_validation_status", [
  "unknown",
  "valid",
  "invalid",
]);
export const workerStatus = pgEnum("worker_status", ["pending", "online", "offline", "disabled"]);
export const workerHealth = pgEnum("worker_health", ["unknown", "healthy", "degraded"]);

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    email: text("email").notNull(),
    displayName: text("display_name"),
    passwordHash: text("password_hash"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("users_email_unique").on(table.email),
    check("users_email_not_empty", sql`length(btrim(${table.email})) > 0`),
  ],
);

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("sessions_token_hash_unique").on(table.tokenHash),
    index("sessions_user_idx").on(table.userId),
    index("sessions_expires_at_idx").on(table.expiresAt),
    check("sessions_token_hash_format", sql`${table.tokenHash} ~ '^[a-f0-9]{64}$'`),
    check("sessions_expires_after_created", sql`${table.expiresAt} > ${table.createdAt}`),
  ],
);

export const organizations = pgTable(
  "organizations",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("organizations_name_idx").on(table.name),
    check("organizations_name_not_empty", sql`length(btrim(${table.name})) > 0`),
  ],
);

export const auditEvents = pgTable(
  "audit_events",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    action: text("action").notNull(),
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    organizationId: uuid("organization_id").references(() => organizations.id, {
      onDelete: "set null",
    }),
    targetType: text("target_type"),
    targetId: text("target_id"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("audit_events_action_idx").on(table.action),
    index("audit_events_actor_idx").on(table.actorUserId),
    index("audit_events_organization_idx").on(table.organizationId),
    check("audit_events_action_not_empty", sql`length(btrim(${table.action})) > 0`),
  ],
);

export const organizationMemberships = pgTable(
  "organization_memberships",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    role: organizationRole("role").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("organization_memberships_user_org_unique").on(table.userId, table.organizationId),
    index("organization_memberships_org_idx").on(table.organizationId),
  ],
);

export const agents = pgTable(
  "agents",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    description: text("description"),
    status: agentStatus("status").notNull().default("active"),
    configuration: jsonb("configuration").$type<AgentConfiguration>().notNull().default({}),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("agents_organization_status_idx").on(table.organizationId, table.status),
    index("agents_creator_idx").on(table.createdByUserId),
    check("agents_name_not_empty", sql`length(btrim(${table.name})) > 0`),
    check(
      "agents_configuration_no_secrets",
      sql`not (${table.configuration} ?| array['apiKey', 'api_key', 'credentials', 'credential', 'secret', 'password', 'accessToken', 'access_token', 'refreshToken', 'refresh_token'])`,
    ),
  ],
);

export const executions = pgTable(
  "executions",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "restrict" }),
    requestedByUserId: uuid("requested_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    status: executionStatus("status").notNull().default("queued"),
    task: text("task").notNull(),
    correlationId: uuid("correlation_id"),
    harnessSpec: jsonb("harness_spec").$type<HarnessExecutionSpec>(),
    executionPlan: jsonb("execution_plan").$type<ExecutionPlan>(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    cancellationRequestedAt: timestamp("cancellation_requested_at", { withTimezone: true }),
    cancellationReason: text("cancellation_reason"),
    failureCode: text("failure_code"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("executions_organization_created_idx").on(table.organizationId, table.createdAt),
    index("executions_agent_idx").on(table.agentId),
    index("executions_status_idx").on(table.status),
    index("executions_requester_idx").on(table.requestedByUserId),
    index("executions_correlation_idx").on(table.correlationId),
    check("executions_task_not_empty", sql`length(btrim(${table.task})) > 0`),
    check(
      "executions_failure_code_format",
      sql`${table.failureCode} is null or ${table.failureCode} ~ '^[A-Z][A-Z0-9_]{0,63}$'`,
    ),
    check(
      "executions_cancellation_reason_not_empty",
      sql`${table.cancellationReason} is null or length(btrim(${table.cancellationReason})) > 0`,
    ),
    check(
      "executions_started_after_created",
      sql`${table.startedAt} is null or ${table.startedAt} >= ${table.createdAt}`,
    ),
    check(
      "executions_finished_after_created",
      sql`${table.finishedAt} is null or ${table.finishedAt} >= ${table.createdAt}`,
    ),
  ],
);

export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    executionId: uuid("execution_id")
      .notNull()
      .references(() => executions.id, { onDelete: "restrict" }),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "restrict" }),
    status: jobStatus("status").notNull().default("queued"),
    requiredCapabilities: jsonb("required_capabilities")
      .$type<JobRequirements>()
      .notNull()
      .default({}),
    workerId: uuid("worker_id").references(() => workers.id, { onDelete: "restrict" }),
    leaseId: uuid("lease_id"),
    attempt: integer("attempt").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    lastLeaseRenewedAt: timestamp("last_lease_renewed_at", { withTimezone: true }),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    cancellationRequestedAt: timestamp("cancellation_requested_at", { withTimezone: true }),
    cancellationReason: text("cancellation_reason"),
    generationInterruptRequestedAt: timestamp("generation_interrupt_requested_at", {
      withTimezone: true,
    }),
    generationInterruptReason: text("generation_interrupt_reason"),
    failureCode: text("failure_code"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("jobs_execution_unique").on(table.executionId),
    index("jobs_organization_status_created_idx").on(
      table.organizationId,
      table.status,
      table.createdAt,
    ),
    index("jobs_worker_status_idx").on(table.workerId, table.status),
    index("jobs_lease_expires_at_idx").on(table.leaseExpiresAt),
    check("jobs_attempt_non_negative", sql`${table.attempt} >= 0`),
    check("jobs_max_attempts_positive", sql`${table.maxAttempts} > 0`),
    check("jobs_attempt_within_limit", sql`${table.attempt} <= ${table.maxAttempts}`),
    check(
      "jobs_failure_code_format",
      sql`${table.failureCode} is null or ${table.failureCode} ~ '^[A-Z][A-Z0-9_]{0,63}$'`,
    ),
    check(
      "jobs_cancellation_reason_not_empty",
      sql`${table.cancellationReason} is null or length(btrim(${table.cancellationReason})) > 0`,
    ),
    check(
      "jobs_generation_interrupt_reason_not_empty",
      sql`${table.generationInterruptReason} is null or length(btrim(${table.generationInterruptReason})) > 0`,
    ),
    check(
      "jobs_active_lease_present",
      sql`${table.status} not in ('claimed', 'accepted', 'running') or (${table.workerId} is not null and ${table.leaseId} is not null and ${table.leaseExpiresAt} is not null)`,
    ),
    check(
      "jobs_queued_has_no_lease",
      sql`${table.status} <> 'queued' or (${table.workerId} is null and ${table.leaseId} is null and ${table.leaseExpiresAt} is null)`,
    ),
    check(
      "jobs_lease_expiry_after_claim",
      sql`${table.leaseExpiresAt} is null or ${table.claimedAt} is null or ${table.leaseExpiresAt} >= ${table.claimedAt}`,
    ),
    check(
      "jobs_requirements_no_secrets",
      sql`not (${table.requiredCapabilities} ?| array['apiKey', 'api_key', 'credentials', 'credential', 'secret', 'password', 'accessToken', 'access_token', 'refreshToken', 'refresh_token', 'authorization', 'token'])`,
    ),
  ],
);

export const executionEvents = pgTable(
  "execution_events",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    executionId: uuid("execution_id")
      .notNull()
      .references(() => executions.id, { onDelete: "restrict" }),
    jobId: uuid("job_id")
      .notNull()
      .references(() => jobs.id, { onDelete: "restrict" }),
    workerId: uuid("worker_id")
      .notNull()
      .references(() => workers.id, { onDelete: "restrict" }),
    eventId: uuid("event_id").notNull(),
    type: text("type").notNull(),
    schemaVersion: text("schema_version").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    correlationId: uuid("correlation_id"),
    causationId: uuid("causation_id"),
    sourceComponent: text("source_component").notNull(),
    sourceInstanceId: text("source_instance_id"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("execution_events_execution_event_unique").on(table.executionId, table.eventId),
    index("execution_events_execution_occurred_idx").on(table.executionId, table.occurredAt),
    index("execution_events_job_idx").on(table.jobId),
    check("execution_events_type_format", sql`${table.type} ~ '^[a-z][a-z0-9]*(\\.[a-z0-9]+)+$'`),
    check("execution_events_schema_version_not_empty", sql`length(${table.schemaVersion}) > 0`),
    check("execution_events_source_not_empty", sql`length(${table.sourceComponent}) > 0`),
  ],
);

export const workers = pgTable(
  "workers",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    connectionId: uuid("connection_id"),
    status: workerStatus("status").notNull().default("pending"),
    health: workerHealth("health").notNull().default("unknown"),
    capabilities: jsonb("capabilities").$type<WorkerCapabilities>().notNull().default({}),
    activeExecutions: integer("active_executions").notNull().default(0),
    lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true }),
    connectedAt: timestamp("connected_at", { withTimezone: true }),
    disconnectedAt: timestamp("disconnected_at", { withTimezone: true }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("workers_organization_name_unique").on(table.organizationId, table.name),
    uniqueIndex("workers_token_hash_unique").on(table.tokenHash),
    index("workers_organization_status_idx").on(table.organizationId, table.status),
    check("workers_name_not_empty", sql`length(btrim(${table.name})) > 0`),
    check("workers_token_hash_format", sql`${table.tokenHash} ~ '^[a-f0-9]{64}$'`),
    check("workers_active_executions_non_negative", sql`${table.activeExecutions} >= 0`),
    check(
      "workers_capabilities_no_secrets",
      sql`not (${table.capabilities} ?| array['apiKey', 'api_key', 'credentials', 'credential', 'secret', 'password', 'accessToken', 'access_token', 'refreshToken', 'refresh_token', 'authorization', 'token'])`,
    ),
    check(
      "workers_disconnected_after_connected",
      sql`${table.disconnectedAt} is null or ${table.connectedAt} is null or ${table.disconnectedAt} >= ${table.connectedAt}`,
    ),
  ],
);

export const providerConnections = pgTable(
  "provider_connections",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    type: providerConnectionType("type").notNull(),
    name: text("name").notNull(),
    status: providerConnectionStatus("status").notNull().default("active"),
    baseUrl: text("base_url"),
    credentialCiphertext: text("credential_ciphertext"),
    settings: jsonb("settings").$type<ProviderConnectionSettings>().notNull().default({}),
    validationStatus: providerValidationStatus("validation_status").notNull().default("unknown"),
    validationCode: text("validation_code"),
    lastValidatedAt: timestamp("last_validated_at", { withTimezone: true }),
    credentialUpdatedAt: timestamp("credential_updated_at", { withTimezone: true }),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    updatedByUserId: uuid("updated_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("provider_connections_organization_name_unique").on(
      table.organizationId,
      table.name,
    ),
    index("provider_connections_organization_type_idx").on(table.organizationId, table.type),
    check("provider_connections_name_not_empty", sql`length(btrim(${table.name})) > 0`),
    check(
      "provider_connections_base_url_format",
      sql`${table.baseUrl} is null or ${table.baseUrl} ~ '^https?://'`,
    ),
    check(
      "provider_connections_credential_matches_type",
      sql`(${table.type} = 'ollama' and ${table.credentialCiphertext} is null) or (${table.type} <> 'ollama' and ${table.credentialCiphertext} is not null)`,
    ),
    check(
      "provider_connections_settings_no_secrets",
      sql`not (${table.settings} ?| array['apiKey', 'api_key', 'credentials', 'credential', 'secret', 'password', 'accessToken', 'access_token', 'refreshToken', 'refresh_token', 'authorization', 'token'])`,
    ),
    check(
      "provider_connections_validation_code_format",
      sql`${table.validationCode} is null or ${table.validationCode} ~ '^[A-Z][A-Z0-9_]{1,63}$'`,
    ),
  ],
);

export const providerModels = pgTable(
  "provider_models",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    providerConnectionId: uuid("provider_connection_id")
      .notNull()
      .references(() => providerConnections.id, { onDelete: "cascade" }),
    providerType: providerConnectionType("provider_type").notNull(),
    modelId: text("model_id").notNull(),
    displayName: text("display_name").notNull(),
    capabilities: jsonb("capabilities")
      .$type<ModelCapabilities>()
      .notNull()
      .default(DEFAULT_MODEL_CAPABILITIES),
    available: boolean("available").notNull().default(true),
    discoveredAt: timestamp("discovered_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("provider_models_connection_model_unique").on(
      table.providerConnectionId,
      table.modelId,
    ),
    index("provider_models_organization_type_idx").on(table.organizationId, table.providerType),
    index("provider_models_connection_available_idx").on(
      table.providerConnectionId,
      table.available,
    ),
    check("provider_models_model_id_not_empty", sql`length(btrim(${table.modelId})) > 0`),
    check("provider_models_display_name_not_empty", sql`length(btrim(${table.displayName})) > 0`),
    check(
      "provider_models_model_id_format",
      sql`${table.modelId} ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$'`,
    ),
  ],
);
