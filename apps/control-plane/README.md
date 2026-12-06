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

## Database foundation

The database layer lives in `src/db`:

- `schema.ts` — Drizzle tables, enums, indexes, and constraints for users, sessions, audit events, organizations, memberships, agents, executions, workers, provider connections, and discovered provider models.
- `config.ts` — database environment variable validation using TypeBox.
- `client.ts` — reusable, closable Drizzle/postgres.js connection factory and connection check.

The HTTP layer lives in `src/app.ts`, `src/server.ts`, `src/errors.ts`, `src/identity/`, `src/agents/`, `src/executions/`, and `src/providers/`. Fastify plugins, TypeBox schemas, and generated OpenAPI keep request validation, error responses, and organization boundaries in one module.

Agent configurations store provider and model identifiers, an optional organization-scoped provider connection identifier, harness version, model settings, tool permissions, granted permissions, execution policies, and memory scope. Credentials are never part of agent configuration; secret-shaped keys are rejected by API validation and the PostgreSQL configuration constraint. `DELETE` archives an agent instead of removing its durable identity.

Provider connections store organization-scoped configuration for Claude (`anthropic`), Gemini, Ollama, and OpenAI. Credentials are encrypted with AES-256-GCM using `PROVIDER_ENCRYPTION_KEY`, which is kept in deployment configuration rather than PostgreSQL. Connection responses never include credentials or ciphertext; rotation and endpoint/settings changes clear validation state, invalidate discovered models, and record audit events. All providers use their default endpoints unless a custom endpoint is listed in `PROVIDER_BASE_URL_ALLOWLIST`; credential-backed providers never send credentials to an untrusted endpoint, redirects are rejected, and Ollama endpoints never receive credentials. Connectivity validation and model discovery use minimal provider HTTP endpoints, cap response size, apply a per-user/per-organization rate limit to provider mutations and outbound requests, and return fixed, redacted error codes. Discovered models are cached with the same default capabilities used by the native harness adapters (streaming and tool calls enabled, structured output disabled), and agent model selection is validated against the active connection, discovered model, and required capabilities.

Executions reference an agent and store only the task, requester, correlation identifier, lifecycle timestamps, failure code, and cancellation metadata. Status transitions are validated in `src/executions/lifecycle.ts` and recorded as audit events; cancellation requests are recorded by the control plane and do not terminate runtime work until worker integration exists. The `recovering` state is represented for the documented recovery lifecycle but is not driven by this milestone.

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

The integration tests use real PostgreSQL. They verify connectivity, migration-created tables, foreign keys, membership uniqueness, agent/organization relationships, safe deletion behavior, basic CRUD, authentication, session revocation, organization isolation, role enforcement, and audit recording. `test/identity-units.test.ts` covers password hashing, token generation, role ranking, and server configuration without a database. No SQLite substitute is used.
