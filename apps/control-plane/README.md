# Kairo Control Plane

The control plane owns Kairo's PostgreSQL schema, migrations, typed database access, and REST API. It does not apply migrations during application startup.

## HTTP API

Start the API with `pnpm start` from this directory after applying migrations. `HOST` (default `127.0.0.1`), `PORT` (default `3000`), `SESSION_TTL_SECONDS` (default `604800`), `LOG_LEVEL` (default `info`), `PROVIDER_ENCRYPTION_KEY` (base64-encoded 32-byte key, required for credential-backed providers), and `PROVIDER_BASE_URL_ALLOWLIST` (comma-separated trusted custom endpoints) configure the server.

Identity and access routes:

| Method | Path | Access |
| --- | --- | --- |
| `POST` | `/v1/auth/register` | public |
| `POST` | `/v1/auth/login` | public |
| `GET` | `/v1/auth/me` | authenticated |
| `GET` | `/v1/auth/sessions` | authenticated |
| `DELETE` | `/v1/auth/sessions/:sessionId` | authenticated, own sessions |
| `POST` | `/v1/auth/logout` | authenticated |
| `POST` | `/v1/organizations` | authenticated |
| `GET` | `/v1/organizations` | authenticated, member-scoped |
| `GET` | `/v1/organizations/:organizationId` | organization member |
| `GET` | `/v1/organizations/:organizationId/members` | organization member |
| `POST` | `/v1/organizations/:organizationId/members` | organization admin |
| `PATCH` / `DELETE` | `/v1/organizations/:organizationId/members/:userId` | organization admin |

Agent management routes:

| Method | Path | Access |
| --- | --- | --- |
| `POST` | `/v1/organizations/:organizationId/agents` | organization member |
| `GET` | `/v1/organizations/:organizationId/agents` | organization member |
| `GET` | `/v1/organizations/:organizationId/agents/:agentId` | organization member |
| `PATCH` | `/v1/organizations/:organizationId/agents/:agentId` | agent creator or organization admin |
| `PATCH` | `/v1/organizations/:organizationId/agents/:agentId/status` | agent creator or organization admin |
| `DELETE` | `/v1/organizations/:organizationId/agents/:agentId` | agent creator or organization admin |

Execution management routes:

| Method | Path | Access |
| --- | --- | --- |
| `POST` | `/v1/organizations/:organizationId/executions` | organization member |
| `GET` | `/v1/organizations/:organizationId/executions` | organization member |
| `GET` | `/v1/organizations/:organizationId/executions/:executionId` | organization member |
| `POST` | `/v1/organizations/:organizationId/executions/:executionId/cancel` | execution requester or organization admin |

Job coordination routes:

| Method | Path | Access |
| --- | --- | --- |
| `GET` | `/v1/organizations/:organizationId/jobs` | organization member |
| `GET` | `/v1/organizations/:organizationId/jobs/:jobId` | organization member |

Provider management routes:

| Method | Path | Access |
| --- | --- | --- |
| `POST` | `/v1/organizations/:organizationId/providers` | organization admin |
| `GET` | `/v1/organizations/:organizationId/providers` | organization member |
| `GET` | `/v1/organizations/:organizationId/providers/:providerId` | organization member |
| `PATCH` | `/v1/organizations/:organizationId/providers/:providerId` | organization admin |
| `PATCH` | `/v1/organizations/:organizationId/providers/:providerId/credential` | organization admin |
| `POST` | `/v1/organizations/:organizationId/providers/:providerId/validate` | organization admin |
| `POST` | `/v1/organizations/:organizationId/providers/:providerId/discover` | organization admin |
| `GET` | `/v1/organizations/:organizationId/providers/:providerId/models` | organization member |

Worker management routes:

| Method | Path | Access |
| --- | --- | --- |
| `POST` | `/v1/organizations/:organizationId/workers` | organization admin |
| `GET` | `/v1/organizations/:organizationId/workers` | organization member |
| `GET` | `/v1/organizations/:organizationId/workers/:workerId` | organization member |
| `PATCH` | `/v1/organizations/:organizationId/workers/:workerId` | organization admin |
| `POST` | `/v1/organizations/:organizationId/workers/:workerId/credential` | organization admin |

Authenticated routes use `Authorization: Bearer <token>`.
 Passwords are hashed with scrypt, session tokens are stored only as SHA-256 hashes, and authorization failures are denied by default. The last owner of an organization cannot be demoted or removed. `GET /health` and `GET /openapi.json` are public.

## Worker registration

Workers are organization-scoped identities. Registering a worker through `POST /v1/organizations/:organizationId/workers` returns a 32-byte bearer token exactly once; only its SHA-256 hash is stored. Tokens can be rotated, and workers can be disabled or re-enabled by organization administrators. Disabling a worker closes its active connection, and rotating a credential closes the connection authenticated with the old token.

Workers connect outbound to `GET /v1/workers/connect` with `Authorization: Bearer <worker-token>` and do not need inbound network access. The control plane validates the credential before upgrading the request, rejects disabled workers, and enforces one active connection per worker by replacing and closing the previous connection. The WebSocket accepts at most 64 KiB per message.

The protocol uses the shared message envelope fields `messageId`, `type`, `schemaVersion`, `createdAt`, and `payload`. After connecting, the control plane sends `worker.registered` with the connection identifier, worker identity, heartbeat interval, timeout, and server time. The worker sends `worker.heartbeat` messages containing its health (`healthy` or `degraded`), active execution count, and optional capabilities (runtime, versions, CPU, memory, concurrency limit, and labels). The control plane acknowledges each heartbeat with `worker.heartbeat.ack` and updates the worker's status, health, capabilities, active execution count, and last heartbeat time. Malformed or unsupported messages produce `worker.error` and close the connection with code `4400`.

Connection identifiers are persisted on the worker row. Connection, heartbeat, and disconnect updates are conditional on the current connection identifier so a late close from a replaced connection cannot take a live worker offline. A sweeper performs stale detection in PostgreSQL and marks workers `offline` when their heartbeat exceeds the configured timeout or their online row has no connection identifier; the same reconciliation runs at control-plane startup. WebSocket close codes distinguish invalid messages (`4400`), rotated credentials (`4401`), unavailable or disabled workers (`4403`), heartbeat timeouts (`4408`), replaced connections (`4409`), and server shutdown (`1001`). Worker connection, disconnection, heartbeat timeout, connection replacement, registration, credential rotation, and enablement changes are recorded as audit events. Denied authentication audit events are throttled by source address and denial reason. Plaintext worker tokens are never stored or logged.

Disabling or rotating a worker clears its persisted connection identifier, so any control-plane instance rejects the old connection on its next heartbeat. Only the instance holding the socket closes it immediately; fully live multi-instance socket termination would require a shared coordination signal, which is intentionally not part of this milestone.

## Job coordination

Each execution creates one durable job in PostgreSQL. Jobs move through `queued`, `claimed`, `accepted`, `running`, `completed`, `failed`, or `cancelled`; transitions are validated in `src/jobs/lifecycle.ts`. A job records the execution, agent, required capabilities, assigned worker, lease identifier and expiry, attempt count, lifecycle timestamps, cancellation metadata, and failure code. A unique execution identifier prevents duplicate jobs for one execution.

Workers receive `worker.job.available` notifications for queued jobs in their organization. A worker claims work with `worker.job.claim` and receives `worker.job.claimed` containing the task, attempt limits, required capabilities, and lease. Claims lock the worker row and select an eligible job with `FOR UPDATE SKIP LOCKED`, so concurrent workers cannot claim the same job. Eligibility checks organization scope, online connection, worker capabilities, required runtime and labels, and `maxConcurrentExecutions`.

Active jobs have time-limited leases. Workers renew with `worker.job.renew`, acknowledge progress with `worker.job.accepted`, `worker.job.running`, `worker.job.completed`, `worker.job.failed`, or `worker.job.cancelled`, and receive `worker.job.renewed`, `worker.job.updated`, or `worker.error`. Only the owning worker and current connection identifier can renew or update a lease. Expired leases are reconciled by the stale-state sweeper: jobs are retried while attempts remain, failed with `LEASE_EXPIRED` when attempts are exhausted, or cancelled when cancellation was requested. Failed jobs marked `retryable` by the worker are requeued until `maxAttempts` is reached.

When a worker connects or reconnects, active assignments, queued-work notifications, and any pending cancellation requests are restored from PostgreSQL. Dispatch notifications are delivered to workers connected to that control-plane instance; durable jobs remain claimable after reconnection. Cancellation marks a queued job terminal immediately; for an active job the control plane records the request and sends `worker.job.cancel` to the assigned connection. WebSocket delivery is not durable job state. Audit events record job creation, claims, lease renewals, status transitions, retries, expirations, and cancellations.

## Database foundation

The database layer lives in `src/db`:

- `schema.ts` — Drizzle tables, enums, indexes, and constraints for users, sessions, audit events, organizations, memberships, agents, executions, jobs, workers, provider connections, and discovered provider models.
- `config.ts` — database environment variable validation using TypeBox.
- `client.ts` — reusable, closable Drizzle/postgres.js connection factory and connection check.

The HTTP layer lives in `src/app.ts`, `src/server.ts`, `src/errors.ts`, `src/identity/`, `src/agents/`, `src/executions/`, `src/jobs/`, and `src/providers/`. Fastify plugins, TypeBox schemas, and generated OpenAPI keep request validation, error responses, and organization boundaries in one module.

Agent configurations store provider and model identifiers, an optional organization-scoped provider connection identifier, harness version, model settings, tool permissions, granted permissions, execution policies, and memory scope. Credentials are never part of agent configuration; secret-shaped keys are rejected by API validation and the PostgreSQL configuration constraint. `DELETE` archives an agent instead of removing its durable identity.

Provider connections store organization-scoped configuration for Claude (`anthropic`), Gemini, Ollama, and OpenAI. Credentials are encrypted with AES-256-GCM using `PROVIDER_ENCRYPTION_KEY`, which is kept in deployment configuration rather than PostgreSQL. Connection responses never include credentials or ciphertext; rotation and endpoint/settings changes clear validation state, invalidate discovered models, and record audit events. All providers use their default endpoints unless a custom endpoint is listed in `PROVIDER_BASE_URL_ALLOWLIST`; credential-backed providers never send credentials to an untrusted endpoint, redirects are rejected, and Ollama endpoints never receive credentials. Connectivity validation and model discovery use minimal provider HTTP endpoints, cap response size, apply a per-user/per-organization rate limit to provider mutations and outbound requests, and return fixed, redacted error codes. Discovered models are cached with the same default capabilities used by the native harness adapters (streaming and tool calls enabled, structured output disabled), and agent model selection is validated against the active connection, discovered model, and required capabilities.

Executions reference an agent and store only the task, requester, correlation identifier, lifecycle timestamps, failure code, and cancellation metadata. Status transitions are validated in `src/executions/lifecycle.ts` and recorded as audit events. Execution creation transactionally creates the corresponding durable job. Job claims, running reports, completions, failures, and cancellations synchronize the execution status. When a running job loses its lease, the execution enters `recovering` before the job is retried; if cancellation was requested, the execution is cancelled. Cancellation requests for queued work terminate the execution immediately, while active work receives a cancellation request that is delivered to the assigned worker.

`DATABASE_SCHEMA` is optional. When set, the connection uses it as the first entry in PostgreSQL's `search_path`.

## Local PostgreSQL

The root Compose file provides PostgreSQL 17 with settings matching the root `.env.example`. Start it with `pnpm run dev:up` from the repository root. To use an existing PostgreSQL 14+ instance instead, create the role and database yourself:

```sql
create role kairo login password 'change-me' createdb;
create database kairo owner kairo;
```

Copy the root `.env.example` to `.env` and set `DATABASE_URL` to that database. Tests require `TEST_DATABASE_URL`; the test role needs `CREATEDB` because each test file creates and drops a disposable database.

## Migration workflow

Run these from `apps/control-plane`:

```sh
pnpm db:generate
pnpm db:migrate
pnpm db:check
pnpm db:studio
```

`db:generate` creates versioned SQL migrations in `drizzle/`, which are committed to the repository. `db:migrate` applies them through the shared connection module and produces a redacted connection-failure message when PostgreSQL is unavailable. `db:check` validates migration consistency where Drizzle Kit supports it. `db:studio` opens Drizzle Studio for local inspection.

## Tests

```sh
TEST_DATABASE_URL=postgresql://kairo:change-me@localhost:5432/kairo pnpm test
```

The integration tests use real PostgreSQL. They verify connectivity, migration-created tables, foreign keys, membership uniqueness, agent/organization relationships, safe deletion behavior, basic CRUD, authentication, session revocation, organization isolation, role enforcement, audit recording, durable job creation, concurrent claims, capability and capacity eligibility, lease renewal and expiry, retries, cancellation, reconnect recovery, and job WebSocket coordination. `test/identity-units.test.ts` covers password hashing, token generation, role ranking, and server configuration without a database. No SQLite substitute is used.
