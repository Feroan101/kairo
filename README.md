<div align="center">

# Kairo

**Open-source, self-hostable infrastructure for running AI agents.**

[![CI](https://github.com/Feroan101/kairo/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Feroan101/kairo/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/Feroan101/kairo?style=flat-square)](LICENSE)
[![Status](https://img.shields.io/badge/status-early%20development-orange?style=flat-square)](docs/ROADMAP.md)
[![GitHub stars](https://img.shields.io/github/stars/Feroan101/kairo?style=flat-square)](https://github.com/Feroan101/kairo/stargazers)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)](docs/TECH_STACK.md)
[![Python](https://img.shields.io/badge/Python-3776AB?style=flat-square&logo=python&logoColor=white)](docs/TECH_STACK.md)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?style=flat-square&logo=postgresql&logoColor=white)](docs/TECH_STACK.md)
[![Docker](https://img.shields.io/badge/Docker-2496ED?style=flat-square&logo=docker&logoColor=white)](docs/TECH_STACK.md)

</div>

Kairo is an open-source, cloud-native AI harness. It provides the infrastructure to host and run AI agents: a native execution engine, a control plane for agents and workloads, execution workers, and isolated container environments. Agents can use cloud model providers or locally served models through Ollama.

Running an agent reliably requires more than a model request. Kairo treats execution isolation, tool permissions, durable job coordination, credential handling, and execution visibility as platform responsibilities.

> **Project status:** Early development. The native harness, control-plane API, worker job coordination, and isolated container runtime are implemented. The web application is a scaffold; workspace integration, platform-wide observability and recovery, multi-agent coordination, durable memory, and production hardening are planned. See the [roadmap](docs/ROADMAP.md).

## Contents

- [Overview](#overview)
- [Project status](#project-status)
- [Architecture](#architecture)
- [Capabilities](#capabilities)
- [Repository layout](#repository-layout)
- [Technology stack](#technology-stack)
- [Getting started](#getting-started)
- [Development](#development)
- [Documentation](#documentation)
- [Contributing](#contributing)
- [Security](#security)
- [License](#license)

## Overview

Kairo separates agent execution, durable platform state, and infrastructure so that models, runtimes, and deployments remain replaceable.

| Component | Responsibility |
| --- | --- |
| **Native harness** | Owns the ReAct execution loop, context, tool invocation, provider interface, checkpoints, and structured events. Runs standalone today. |
| **Control plane** | Owns authentication, organizations, agents, executions, provider connections, worker registration, durable jobs, leases, and the REST API. |
| **Execution worker** | Connects outbound to the control plane, claims durable jobs, provisions isolated containers, and reports status, cancellation, and lease state. |
| **Runtime** | Executes workloads in Docker-compatible containers with explicit CPU, memory, process, filesystem, and network restrictions. |
| **Storage** | PostgreSQL is authoritative for structured platform state. S3-compatible object storage is the architectural target for larger artifacts. |
| **Web application** | A React scaffold; the REST API and generated OpenAPI document are the working interface today. |

The harness is independently runnable and is packaged in a non-root base image. The worker already launches isolated execution containers, but starting the harness inside those containers is the remaining integration in milestone 6.4.

## Project status

Kairo is under active development. The following reflects the repository today, not the full long-term product.

| Capability | State |
| --- | --- |
| Native ReAct harness and tool registry | Implemented |
| Anthropic, Gemini, OpenAI, and Ollama provider adapters | Implemented |
| Users, sessions, organizations, roles, agents, executions, provider connections | Implemented |
| Worker registration, durable jobs, leases, cancellation, reconnection | Implemented |
| Isolated Docker-compatible container execution | Implemented |
| Harness launch and event forwarding inside worker containers | Planned — milestone 6.4 |
| Workspaces and GitHub integration | Planned |
| Durable private and team memory | Interfaces defined; storage and retrieval planned |
| Execution events, worker/job status, and audit records | Implemented |
| Safe-boundary checkpoint model | Implemented; durable storage and recovery planned |
| OpenTelemetry tracing, execution timelines, and platform-wide observability | Planned |
| S3-compatible object storage | Not implemented; architectural target |
| Multi-agent coordination and production hardening | Planned |
| Web interface | Scaffold |

See the [roadmap](docs/ROADMAP.md) for milestone definitions and exit criteria.

## Architecture

The control plane owns the durable state of the platform. Workers do not expose inbound endpoints; they connect to the control plane over authenticated outbound WebSockets, claim jobs backed by PostgreSQL records and leases, and execute assigned workloads in isolated containers. WebSocket delivery is not treated as job state.

```mermaid
flowchart TB
    Client["API clients"] -->|"REST / OpenAPI"| CP["Control plane<br/>Fastify + TypeScript"]
    CP <--> DB[("PostgreSQL")]
    Worker["Execution worker<br/>TypeScript"] -->|"outbound WebSocket<br/>jobs, leases, heartbeats"| CP
    Worker -->|"Docker Engine API"| Runtime["Docker-compatible runtime"]
    Runtime --> Container["Isolated execution container<br/>non-root, no network, resource limits"]

    Harness["Native harness<br/>Python + asyncio"] --> Tools["Tool registry<br/>JSON Schema + permissions"]
    Harness --> Adapters["Provider adapters"]
    Adapters --> Providers["Anthropic · Gemini · OpenAI · Ollama"]

    Container -.->|"harness launch planned<br/>milestone 6.4"| Harness
```

Solid paths are implemented. The dashed path marks the remaining worker-to-harness integration.

Execution containers run as a numeric non-root user with all capabilities dropped, `no-new-privileges`, a read-only root filesystem, a size-limited `/tmp`, no network access, and CPU, memory, PID, and duration limits. The only host filesystem mount is the per-job workspace at `/workspace`.

## Capabilities

### Native agent execution

Kairo implements its own ReAct-style loop instead of delegating execution to an external agent framework. The harness builds context, requests a model decision, validates and executes authorized actions, observes results, and continues until the task completes, fails, or is cancelled.

Model tool decisions use native provider tool calls or the validated JSON action format `{"type":"tool_call","tool_calls":[...]}`. Plain text is treated as a final answer and is never executed. Streaming is available as an opt-in execution path for providers that support it.

### Tools and permissions

Tools are registered with a unique name, JSON Schema input definition, handler, and required permissions. A runner receives an immutable registry snapshot and execution permission set, so later changes cannot expand access. Authorization and schema validation happen before invocation, and timeouts or handler failures become structured tool results.

### Model providers

All providers implement the Kairo provider interface. Adapters normalize requests, streaming responses, native tool calls, usage, finish reasons, model discovery, and retry-classified errors. Capability validation happens before a request, so unsupported streaming or tool use fails explicitly.

| Provider | Type | Integration |
| --- | --- | --- |
| Anthropic Claude | Cloud | Official SDK adapter |
| Google Gemini | Cloud | Official SDK adapter |
| OpenAI | Cloud | Official SDK adapter |
| Ollama | Local | Direct HTTP adapter |

The control plane stores provider connections per organization. Credentials are encrypted with a deployment-configured key, never returned by the API, and never stored in agent configuration. Provider access is direct through the adapters; an optional model gateway is an architectural extension, not a current component.

### Durable execution coordination

Each execution creates a durable PostgreSQL job. Workers claim eligible work, receive leases, renew them while running, and report completion, failure, or cancellation. Expired leases are reconciled: jobs are retried while attempts remain, failed when attempts are exhausted, or cancelled when cancellation was requested. When a worker reconnects, the control plane restores assignments and pending cancellation requests from durable state.

### Memory

The harness defines separate interfaces for private agent memory and shared team memory, with validated record models, ownership rules, and scope restrictions. Agent configuration includes a memory scope. Durable memory storage, retrieval, and retention policies are not implemented yet.

### Events and observability

The harness emits structured, versioned event envelopes with correlation identifiers and redaction. The worker reports job status and health through the shared versioned worker protocol. The control plane records execution and job state and emits audit events for worker and lifecycle changes. OpenTelemetry instrumentation, execution timelines, and cross-service tracing are part of the planned observability milestone.

## Repository layout

| Path | Contents |
| --- | --- |
| `apps/control-plane` | Fastify REST API, authentication, organizations, agents, executions, providers, workers, jobs, and PostgreSQL schema/migrations |
| `apps/worker` | Outbound worker, job lifecycle, Docker runtime abstraction, workspace and container management |
| `apps/web` | React frontend scaffold |
| `packages/contracts` | Versioned JSON Schema contracts, fixtures, TypeScript validators, and worker protocol definitions |
| `packages/config` | Shared TypeScript configuration |
| `packages/sdk` | Public TypeScript client scaffold |
| `harness/kairo_harness` | Native Python harness, provider adapters, tools, CLI, and tests |
| `runtime/base` | Non-root base harness image |
| `runtime/environments` | Planned specialized workload images |
| `deploy/compose`, `deploy/config` | Deployment placeholders |
| `docs` | Authoritative project, product, architecture, security, requirements, stack, and roadmap documents |
| `tests/integration`, `tests/e2e` | Integration and browser end-to-end test placeholders |
| `docker-compose.yml` | Local PostgreSQL service |

## Technology stack

| Layer | Technologies |
| --- | --- |
| Control plane | Node.js, TypeScript, Fastify, TypeBox, Drizzle ORM, PostgreSQL |
| Worker | Node.js, TypeScript, Docker Engine API, WebSocket |
| Native harness | Python 3.13, asyncio, Pydantic v2, HTTPX, official provider SDKs |
| Frontend (scaffold) | React, TypeScript, Vite, Tailwind CSS, shadcn/ui, React Router, TanStack Query, Zustand, Zod, Recharts |
| Contracts | JSON Schema Draft 2020-12, OpenAPI, TypeScript, Pydantic |
| Observability | Structured events, Pino; OpenTelemetry planned |
| Testing and quality | Vitest, pytest, Playwright, Biome, Ruff |
| Delivery | Docker Compose, GitHub Actions, container images built with Dockerfiles and BuildKit |

The detailed rationale and explicit exclusions are in [docs/TECH_STACK.md](docs/TECH_STACK.md).

## Getting started

### Prerequisites

| Requirement | Version or note |
| --- | --- |
| Docker Engine | With the Compose v2 plugin, or a compatible Compose provider |
| Node.js | `24.19.0`, pinned in `.node-version` |
| pnpm | `12.21.0`, provided through Corepack |
| Python | `3.13.13`, pinned in `.python-version` |
| uv | `>=0.11.11,<0.12`, pinned by the harness project |
| Container runtime | Docker-compatible runtime required to run the worker |

### Set up the repository

```sh
cp .env.example .env
corepack enable
pnpm install
pnpm run python:sync
pnpm run dev:up
pnpm run db:migrate
```

`.env.example` documents the database, control-plane, provider, worker, and container settings. `.env` is ignored by Git; never commit real credentials. Set `PROVIDER_ENCRYPTION_KEY` before creating credential-backed provider connections.

### Start the control plane

```sh
pnpm --filter @kairo/control-plane start
```

The API listens on `127.0.0.1:3000` by default. `GET /health` checks the database connection, and `GET /openapi.json` exposes the generated API contract. Users register at `POST /v1/auth/register`; protected routes use bearer tokens. See the [control-plane README](apps/control-plane/README.md) for the full route list and migration workflow.

### Start an execution worker

Register a worker through `POST /v1/organizations/:organizationId/workers`, then start it with the one-time token:

```sh
KAIRO_WORKER_TOKEN=<worker-token> pnpm --filter @kairo/worker start
```

Configuration, Podman socket setup, container policy, tests, and current limitations are documented in the [worker README](apps/worker/README.md).

### Run the native harness standalone

The harness can run without the control plane or worker using the deterministic mock provider:

```sh
uv run --project harness/kairo_harness python -m kairo_harness \
  --provider mock \
  --task "Confirm that the harness is running."
```

For a local model, use `--provider ollama --model <model>` and point `KAIRO_OLLAMA_BASE_URL` at a reachable Ollama endpoint. The base image can be built with:

```sh
docker build -f runtime/base/Dockerfile -t kairo-harness:local .
```

## Development

### Common commands

```sh
pnpm run check        # Biome formatting and lint checks
pnpm run typecheck    # TypeScript project type checks
pnpm run test         # Vitest workspace tests and pytest
pnpm run verify       # formatting/lint, type checks, Python checks, and tests
```

The control-plane Vitest suite requires a running PostgreSQL instance and `TEST_DATABASE_URL`. Integration tests create and drop disposable databases, so the test role needs `CREATEDB`.

Database commands:

```sh
pnpm run db:migrate
pnpm --filter @kairo/control-plane db:generate
pnpm --filter @kairo/control-plane db:check
```

Local infrastructure commands:

```sh
pnpm run dev:health
pnpm run dev:logs
pnpm run dev:down
```

`.github/workflows/ci.yml` runs the same verification on pushes and pull requests targeting `main`, using a disposable PostgreSQL 17 service container.

## Documentation

| Document | Covers |
| --- | --- |
| [Project](docs/PROJECT.md) | Project identity, direction, scope, and non-goals |
| [Product](docs/PRODUCT.md) | Product scope, capabilities, users, and design principles |
| [Architecture](docs/ARCHITECTURE.md) | System boundaries, components, execution model, storage, security, and deployment |
| [Requirements](docs/REQUIREMENTS.md) | Functional and non-functional requirements |
| [Security](docs/SECURITY.md) | Threat model, authorization, isolation, credentials, and audit requirements |
| [Technology stack](docs/TECH_STACK.md) | Technology decisions, rationale, and exclusions |
| [Roadmap](docs/ROADMAP.md) | Implementation phases, milestones, and exit criteria |
| [Repository conventions](AGENTS.md) | Instructions and engineering rules for coding agents working in this repository |
| [Control plane](apps/control-plane/README.md) | API routes, worker protocol, database schema, migrations, and tests |
| [Worker](apps/worker/README.md) | Worker configuration, container policy, protocol behavior, and limitations |
| [Contracts](packages/contracts/README.md) | Shared schema versioning, fixtures, and cross-language validation |

## Contributing

Contributions are welcome. Read [AGENTS.md](AGENTS.md), the [architecture](docs/ARCHITECTURE.md), and the [security model](docs/SECURITY.md) before making substantial changes.

Keep changes focused and consistent with existing component boundaries. Add or update tests for behavior changes, do not weaken security or validation checks, and run `pnpm run verify` before opening a pull request. Do not commit `.env` files, credentials, generated secrets, build output, or local databases.

## Security

Security is a platform responsibility in Kairo. Agents, tools, model providers, repository contents, and workloads are treated as potentially untrusted. Execution containers are restricted by default, credentials are scoped and redacted, and authorization is enforced at the component responsible for an action.

Read [docs/SECURITY.md](docs/SECURITY.md) before modifying security-sensitive code. Report vulnerabilities privately to the repository maintainers rather than opening a public issue, and never include credentials or other sensitive values in issues, logs, or test fixtures.

## License

Kairo is licensed under the Apache License 2.0. See [LICENSE](LICENSE) for the full text.
