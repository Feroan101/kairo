<p align="center">
  <img src="assets/kairo-banner.png" alt="Kairo" width="100%">
</p>

<p align="center">
  <a href="https://github.com/Feroan101/kairo/actions/workflows/ci.yml"><img src="https://github.com/Feroan101/kairo/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="Apache 2.0 license"></a>
</p>

# Kairo

**An open-source, cloud-native AI harness and execution platform.**

Kairo is the layer between a model and the work an agent performs. It provides a native ReAct harness, isolated execution containers, durable jobs and leases, organization-scoped APIs, and a common interface for hosted and locally served models. Execution containers run in bounded workspaces with explicit tools, permissions, and execution limits instead of operating as unrestricted scripts around a chat completion.

Kairo is not a wrapper around an external agent framework. Its execution loop, tool boundary, provider interface, execution state, and worker infrastructure are part of the platform.

## Why Kairo

A model API gives you reasoning. It does not give you durable execution state, isolated workspaces, scoped credentials, tool authorization, worker scheduling, or an inspectable record of what happened.

Kairo treats those as platform responsibilities:

- **The control plane** owns identity, organizations, agent configuration, provider connections, execution state, and durable job records.
- **The worker** claims assigned jobs, maintains leases, and manages isolated container lifecycles.
- **The native harness** owns the ReAct loop, context, tool invocation, checkpoints, and structured events.
- **Provider adapters** translate between Kairo's model interface and OpenAI, Anthropic, Gemini, and Ollama.
- **Shared contracts** keep the TypeScript services and Python harness aligned at runtime.

The baseline is deliberately small: PostgreSQL for durable state, authenticated WebSockets for worker dispatch, and a Docker-compatible runtime for execution. Jobs and leases remain authoritative in PostgreSQL; WebSocket delivery is not treated as durable state.

## Architecture

```mermaid
flowchart TB
    CLIENT["API clients"]

    subgraph CP["Control plane"]
        API["Fastify REST API"]
        IAM["Identity and access"]
        AGENTS["Agent management"]
        EXEC["Execution and job state"]
        PROVIDERS["Provider connections"]
        GATEWAY["Worker gateway"]
    end

    DB[("PostgreSQL")]
    CLOUD["OpenAI / Anthropic / Gemini"]
    OLLAMA["Ollama"]

    subgraph RUN["Execution infrastructure"]
        WORKER["Worker"]
        RUNTIME["Docker-compatible runtime"]
        CONTAINER["Isolated execution container<br/>per-job workspace at /workspace"]
    end

    HARNESS["Python harness<br/>ReAct loop, tools, events"]

    CLIENT --> API
    API --> IAM
    API --> AGENTS
    API --> EXEC
    API --> PROVIDERS
    IAM --> DB
    AGENTS --> DB
    EXEC --> DB
    PROVIDERS --> DB
    GATEWAY --> EXEC
    WORKER <-->|"outbound authenticated WebSocket"| GATEWAY
    WORKER --> RUNTIME
    RUNTIME --> CONTAINER
    CONTAINER -.->|"harness image or standalone CLI"| HARNESS
    HARNESS --> CLOUD
    HARNESS --> OLLAMA
```

The control plane is a modular Fastify application. It owns the PostgreSQL schema, migrations, authentication, organization membership, agent configuration, execution records, provider connections, worker registration, and job coordination. An execution and its corresponding job are created in the same transaction.

Workers connect outbound to the control plane, so they do not need inbound network access. They claim eligible jobs, acknowledge progress, renew leases, report terminal state, and clean up their containers and temporary workspaces. The worker owns the container lifecycle; the Python harness is packaged separately and can be exercised through its standalone CLI or the base runtime image.

In a managed execution, the harness does not get to expand its own authority. Tool permissions and execution limits are assembled from agent configuration, while the harness validates each tool call against its immutable registry snapshot and granted permissions before invoking a handler.

## Execution model

An **agent** is durable configuration. An **execution** is one run of that agent. Separating them allows an agent to accumulate identity, configuration, and history without keeping a harness process alive.

Execution records move through `queued`, `starting`, `running`, `recovering`, `completed`, `failed`, and `cancelled`. Durable jobs use `queued`, `claimed`, `accepted`, `running`, `completed`, `failed`, and `cancelled`. A worker claim is protected by a lease; the control plane's stale-state sweeper retries work while attempts remain, fails it when attempts are exhausted, or cancels it when cancellation was requested.

Creating an execution queues a job for the selected agent. A connected worker in the same organization can claim it, then receives job requirements, attempt limits, and lease information. Workers renew leases while the container runs. Cancellation of queued work is immediate; cancellation of active work is delivered to the assigned worker connection.

The harness records logical checkpoints at execution start, before model requests, after model responses, after tool results, and before completion. A checkpoint records whether the execution is at a safe boundary and whether an interrupted operation can resume or needs reconciliation. It does not assume that an in-progress external side effect is replayable.

Execution containers are restricted by default:

- Numeric non-root user, all Linux capabilities dropped, and `no-new-privileges`.
- Read-only root filesystem and a size-limited `noexec,nosuid,nodev` temporary filesystem.
- No network access (`none`) and no host container-runtime socket.
- CPU, memory, swap, PID, and execution-duration limits.
- One per-job workspace mounted at `/workspace`.

Structured execution events cover lifecycle transitions, model requests, tool activity, checkpoints, and terminal outcomes. Events use versioned envelopes and are redacted before emission; secret-shaped fields, bearer tokens, prompts, messages, and task text are not written as ordinary event payloads. Hidden model reasoning is never treated as execution history.

## Agents, tools, and memory

### Agent configuration

An agent stores its model provider, model, harness version, optional provider connection, system instructions, model settings, tool permissions, granted permissions, execution policy, and memory scope. Execution policies bound iterations, model requests, tool calls, and wall-clock time.

Provider credentials are never part of an agent's configuration. Secret-shaped keys are rejected by API validation, and provider connections are organization-scoped, encrypted with AES-256-GCM using a deployment key, and returned without secrets or ciphertext.

### The ReAct loop

The native harness follows a ReAct-style cycle:

1. Build the model context from the task, system instructions, conversation state, and authorized tool definitions.
2. Ask the selected provider for the next decision.
3. If the model returns a final answer, finish. If it requests tools, validate permissions and arguments, execute the authorized calls, and convert results into structured observations.
4. Update the context and continue until the task completes, an execution limit is reached, cancellation occurs, or a failure is terminal.

The model may request actions, but it does not control permissions, checkpointing, tool execution, or platform lifecycle transitions. Plain model text is treated as a final answer; tool use must arrive as native provider tool calls or Kairo's strictly validated JSON action format.

### Tools and permissions

Tools are registered through `ToolRegistry` with a unique name, description, JSON Schema input definition, handler, `allowed` flag, required permissions, and timeout. A run receives an immutable registry snapshot and an immutable set of granted permissions, so later registry changes cannot expand access mid-execution.

Before a handler runs, the harness rejects unknown tools, disallowed tools, missing permissions, and arguments that do not match the declared schema. Handler failures, invalid results, and timeouts become structured `ToolResult` errors that the ReAct loop can observe. Tool activity is emitted through the same versioned event system.

### Memory scope

Kairo separates private agent memory from shared team memory. Private memory belongs to one agent and is not automatically available to other agents. Shared memory is scoped to a team or workflow and permission-controlled.

The control plane records an agent memory scope of `private` or `organization`. The harness exposes separate `AgentMemory` and `TeamMemory` interfaces for retrieval and updates, with Pydantic models that validate ownership and scope. The storage design places structured memory records in PostgreSQL and larger documents and artifacts in S3-compatible object storage, referenced by metadata rather than embedded in structured records.

## Model providers

The provider interface normalizes requests, responses, streaming, native tool calls, tool results, token usage, finish reasons, model discovery, capabilities, and retry-classified errors. Provider-specific behavior stays in the adapter.

Kairo includes adapters for:

- **Anthropic** and **OpenAI** through their official SDKs.
- **Google Gemini** through the official Google Gen AI SDK.
- **Ollama** through a direct HTTP adapter for locally served models.

`ProviderSettings.from_env()` enables only providers whose credentials or endpoints are present. Using a hosted provider requires its API key; the mock provider and a local Ollama server do not require a cloud credential. API keys stay in the environment for the standalone harness and in encrypted provider connections for the control plane. Capability checks happen before a model request, so unsupported streaming or tool use fails explicitly instead of surfacing as a provider-specific error.

For distributed deployments, an Ollama endpoint must be reachable from the process or container that makes the request. `localhost` inside an execution container refers to that container, not automatically to the user's machine or the control-plane host.

## API

The control plane exposes REST routes for identity, organizations, agents, executions, jobs, providers, and workers. `/openapi.json` serves the generated OpenAPI 3.1 document, and `/health` checks the database connection. Authenticated routes use `Authorization: Bearer <token>`.

| Method and path | Purpose |
| --- | --- |
| `POST /v1/auth/register`, `POST /v1/auth/login` | Create an account and obtain a session token. |
| `POST /v1/organizations` | Create an organization; the creator becomes its owner. |
| `POST /v1/organizations/:organizationId/agents` | Create an agent with model, tool, policy, and memory configuration. |
| `POST /v1/organizations/:organizationId/providers` | Register an organization-scoped Claude, Gemini, OpenAI, or Ollama connection. |
| `POST /v1/organizations/:organizationId/executions` | Queue an execution for an agent. |
| `GET /v1/organizations/:organizationId/executions/:executionId` | Read execution status and lifecycle metadata. |
| `POST /v1/organizations/:organizationId/executions/:executionId/cancel` | Request cancellation of queued or active work. |
| `GET /v1/organizations/:organizationId/jobs/:jobId` | Inspect the durable job backing an execution. |
| `POST /v1/organizations/:organizationId/workers` | Register a worker and receive its one-time bearer token. |
| `GET /openapi.json`, `GET /health` | Read the API contract or check service health. |

The following workflow creates an organization, an agent, and an execution. It uses `jq` only to extract identifiers; the API responses can also be read manually.

```sh
BASE=http://127.0.0.1:3000
PASSWORD='replace-with-a-long-password'

curl -sS -X POST "$BASE/v1/auth/register" \
  -H 'content-type: application/json' \
  -d "{\"email\":\"dev@example.com\",\"password\":\"$PASSWORD\",\"displayName\":\"Dev\"}"

TOKEN=$(curl -sS -X POST "$BASE/v1/auth/login" \
  -H 'content-type: application/json' \
  -d "{\"email\":\"dev@example.com\",\"password\":\"$PASSWORD\"}" | jq -r .token)

ORG_ID=$(curl -sS -X POST "$BASE/v1/organizations" \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"name":"Local Lab"}' | jq -r .id)

AGENT_ID=$(curl -sS -X POST "$BASE/v1/organizations/$ORG_ID/agents" \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{
    "name": "repo-maintainer",
    "description": "Inspects a workspace and returns a focused change plan.",
    "configuration": {
      "modelProvider": "ollama",
      "model": "gemma3:270m",
      "harnessVersion": "0.0.0",
      "systemInstructions": "Inspect the workspace and report what you verified.",
      "modelSettings": {
        "temperature": 0.2,
        "maxTokens": 2048,
        "streamResponses": true
      },
      "executionPolicy": {
        "maxIterations": 8,
        "maxModelRequests": 8,
        "maxToolCalls": 16,
        "timeoutSeconds": 900
      },
      "memoryScope": "private"
    }
  }' | jq -r .id)

EXECUTION_ID=$(curl -sS -X POST "$BASE/v1/organizations/$ORG_ID/executions" \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d "{\"agentId\":\"$AGENT_ID\",\"task\":\"Inspect the repository layout and propose the smallest change that adds a health check.\"}" \
  | jq -r .id)

curl -sS "$BASE/v1/organizations/$ORG_ID/executions/$EXECUTION_ID" \
  -H "authorization: Bearer $TOKEN"
```

If the agent references a provider connection, the selected model must already be available for that connection and satisfy the requested streaming and tool-calling capabilities.

## Repository layout

```text
kairo/
├── apps/
│   ├── control-plane/    Fastify API, PostgreSQL schema, jobs, providers, workers
│   ├── worker/           job claims, leases, Docker runtime, workspace lifecycle
│   └── web/              React and Vite web client
├── packages/
│   └── contracts/        JSON Schema v1 contracts and shared fixtures
├── harness/
│   └── kairo_harness/    ReAct harness, provider adapters, tools, memory, CLI
├── runtime/
│   └── base/             non-root harness image
├── docs/                 authoritative project documentation
└── docker-compose.yml    local PostgreSQL 17 development service
```

## Technology

| Layer | Technology | Responsibility |
| --- | --- | --- |
| Web client | React, TypeScript, Vite | Browser interface workspace. |
| Control plane | Node.js, Fastify, TypeBox, Drizzle ORM | REST API, authorization, persistence, and job coordination. |
| Database | PostgreSQL | Durable platform state, execution records, jobs, leases, and audit data. |
| Worker | Node.js, TypeScript, Docker Engine API | Outbound job execution, container lifecycle, leases, and cleanup. |
| Native harness | Python, asyncio, Pydantic v2, HTTPX | ReAct execution, tools, context, checkpoints, and events. |
| Model access | OpenAI, Anthropic, Google Gen AI SDKs; Ollama HTTP | Provider-specific translation behind one interface. |
| Contracts | JSON Schema 2020-12, OpenAPI 3.1 | Versioned envelopes and shared validation fixtures across TypeScript and Python. |
| Runtime | Docker-compatible containers | Isolated, non-root execution with workspace-scoped mounts and resource limits. |
| Quality | Vitest, pytest, Biome, Ruff | Unit and integration tests, formatting, linting, and type checking. |

## Getting started

### Prerequisites

- Docker Engine with the Compose v2 plugin, or a compatible Compose provider.
- Node.js 24.19.0, pinned in `.node-version`, with Corepack.
- Python 3.13.13, pinned in `.python-version`.
- uv `>=0.11.11,<0.12`.
- PostgreSQL 17 through Compose, or a compatible PostgreSQL 14+ instance.

### Setup

```sh
cp .env.example .env
corepack enable
pnpm install
pnpm run python:sync
```

Edit `.env` before starting services. `DATABASE_URL` is used by the control plane and `TEST_DATABASE_URL` by database-backed tests. If you will create organization provider connections, generate a deployment key for credential encryption:

```sh
openssl rand -base64 32
```

Set the result as `PROVIDER_ENCRYPTION_KEY`. Custom provider endpoints must also be included in `PROVIDER_BASE_URL_ALLOWLIST`. Never commit `.env` or real credentials.

### Database and control plane

```sh
pnpm run dev:up
pnpm run dev:health
pnpm run db:migrate
pnpm --filter @kairo/control-plane start
```

`dev:up` starts PostgreSQL with a persistent named volume. Migrations are not applied during application startup, so `db:migrate` is a separate step. The API binds to `127.0.0.1:3000` by default.

### Worker

Register a worker through `POST /v1/organizations/:organizationId/workers` and keep the one-time token from the response. Then connect the worker:

```sh
KAIRO_WORKER_TOKEN=<worker-token> pnpm --filter @kairo/worker start
```

The worker connects to `ws://127.0.0.1:3000/v1/workers/connect` by default. For a rootless Podman socket, set `KAIRO_RUNTIME_SOCKET` as described in `apps/worker/README.md`.

### Standalone harness

The Python harness runs without the control plane or a worker. The mock provider requires no credentials or network access:

```sh
uv run --project harness/kairo_harness python -m kairo_harness \
  --provider mock \
  --task "Confirm that the harness is running."
```

To use a local Ollama server:

```sh
KAIRO_OLLAMA_BASE_URL=http://127.0.0.1:11434 \
uv run --project harness/kairo_harness python -m kairo_harness \
  --provider ollama \
  --model gemma3:270m \
  --task "Summarize what you can do." \
  --events
```

The base image provides the same entrypoint with a non-root runtime:

```sh
docker build -f runtime/base/Dockerfile -t kairo-harness:local .

docker run --rm kairo-harness:local \
  --provider mock --task "Confirm that the harness is running."
```

### Verification

```sh
pnpm run workspaces
pnpm run verify
```

`verify` runs Biome checks, TypeScript type checking, all Vitest tests, Ruff formatting and lint checks, and the pytest suite. The control-plane database tests require `TEST_DATABASE_URL` and a PostgreSQL role with `CREATEDB`; they create and drop disposable databases.

## Documentation

Start with the project and architecture documents:

- [`docs/PROJECT.md`](docs/PROJECT.md) — project identity, direction, and non-goals.
- [`docs/PRODUCT.md`](docs/PRODUCT.md) — product scope, capabilities, and intended users.
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — component boundaries, execution model, storage, and security architecture.
- [`docs/SECURITY.md`](docs/SECURITY.md) — threat model and mandatory safeguards.
- [`docs/ROADMAP.md`](docs/ROADMAP.md) — implementation sequence and milestone boundaries.
- [`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md) — functional and non-functional requirements.
- [`docs/TECH_STACK.md`](docs/TECH_STACK.md) — technology decisions and explicit exclusions.

Operational references:

- [`apps/control-plane/README.md`](apps/control-plane/README.md) — full route list, worker protocol, job coordination, and migrations.
- [`apps/worker/README.md`](apps/worker/README.md) — worker configuration, container policy, tests, and limitations.
- [`packages/contracts/README.md`](packages/contracts/README.md) — contract versioning and cross-language validation.
- [`AGENTS.md`](AGENTS.md) — engineering instructions for contributors.

## Contributing

Kairo is licensed under the [Apache License 2.0](LICENSE). Contributions should follow [`AGENTS.md`](AGENTS.md), stay within the relevant component boundary, and include tests for changed behavior.

Before opening a pull request, run the same checks as the [CI workflow](.github/workflows/ci.yml):

```sh
pnpm install --frozen-lockfile
uv sync --locked --project harness/kairo_harness
pnpm --filter @kairo/control-plane db:check
pnpm --filter @kairo/control-plane db:migrate
pnpm run verify
```

Database-backed checks require a running PostgreSQL instance, `DATABASE_URL`, and `TEST_DATABASE_URL`. Do not commit local databases, `.env` files, generated secrets, or temporary execution artifacts.
