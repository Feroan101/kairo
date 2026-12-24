# Kairo Worker

The worker is a separate Node.js process that connects outbound to the control plane, claims durable jobs, and executes each job in an isolated, resource-limited container.

The worker passes each assignment's normalized execution settings to the Python harness through a versioned input file inside the workspace. It tails the harness event file and forwards validated event envelopes to the control plane, then reports the terminal harness result when the container exits.

## Running

The worker requires a registered worker token from the control plane. Tokens are returned once by `POST /v1/organizations/:organizationId/workers` and are never stored in plaintext by the control plane.

```sh
KAIRO_WORKER_TOKEN=<worker-token> pnpm --filter @kairo/worker start
```

The worker connects to `KAIRO_CONTROL_PLANE_URL` (default `ws://127.0.0.1:3000/v1/workers/connect`) with `Authorization: Bearer <token>`. It does not need inbound network access.

For Podman, enable the Docker-compatible API socket and point the worker at it:

```sh
systemctl --user start podman.socket
export KAIRO_RUNTIME_SOCKET=/run/user/$(id -u)/podman/podman.sock
```

Docker Engine uses `/var/run/docker.sock` by default. Remote Docker API connections can be configured with `DOCKER_HOST` (`unix://`, `http://`, `https://`, or `tcp://`).

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `KAIRO_WORKER_TOKEN` | required | Worker bearer token. |
| `KAIRO_CONTROL_PLANE_URL` | `ws://127.0.0.1:3000/v1/workers/connect` | Control-plane WebSocket URL. |
| `KAIRO_RUNTIME_SOCKET` | unset | Absolute Docker-compatible Unix socket path. Takes precedence over `DOCKER_HOST`. |
| `DOCKER_HOST` | `/var/run/docker.sock` | Docker-compatible API endpoint. |
| `KAIRO_RUNTIME_IMAGE` | `kairo-harness:local` | Execution image. Must be allowed by `KAIRO_ALLOWED_RUNTIME_IMAGES`. |
| `KAIRO_ALLOWED_RUNTIME_IMAGES` | configured image plus `kairo-harness-coding:local` | Comma-separated allowlist for compatible execution images. |
| `KAIRO_CONTAINER_COMMAND` | `["python","-m","kairo_harness"]` | JSON array command. The worker appends `--input`, `--events-file`, `--result-file`, and `--stream` flags. |
| `KAIRO_CONTAINER_ENV` | `{}` | JSON object of extra non-secret environment variables injected into execution containers. Provider credentials (when enabled) override conflicting keys. |
| `KAIRO_ALLOW_CONTAINER_CREDENTIALS` | `false` | Opts the worker into receiving provider credentials over its authenticated control-plane connection. Credentials are injected as environment variables and never logged. |
| `KAIRO_CONTAINER_USER` | current non-root uid:gid, or `10001:10001` when root | Numeric non-root `uid:gid`; root is rejected. |
| `KAIRO_WORKSPACE_ROOT` | `<tmpdir>/kairo-worker/workspaces` | Absolute managed workspace root. |
| `KAIRO_CONTAINER_CPU_CORES` | `1` | CPU limit, `0.1` to `64`. |
| `KAIRO_CONTAINER_MEMORY_BYTES` | `1073741824` | Memory limit, 16 MiB to 1 TiB. |
| `KAIRO_CONTAINER_PIDS_LIMIT` | `256` | Process limit, `16` to `1000000`. |
| `KAIRO_CONTAINER_TIMEOUT_SECONDS` | `3600` | Maximum execution duration, 1 second to 7 days. |
| `KAIRO_CONTAINER_STOP_GRACE_SECONDS` | `10` | Grace period before forced removal. |
| `KAIRO_CONTAINER_POLL_INTERVAL_MS` | `1000` | Container state poll interval. |
| `KAIRO_CONTAINER_OUTPUT_TAIL_BYTES` | `16384` | Captured stdout/stderr limit, 1 KiB to 1 MiB. |
| `KAIRO_CONTAINER_NETWORK` | `none` | Only `none` is supported in this milestone. |
| `KAIRO_WORKER_MAX_CONCURRENT_EXECUTIONS` | `4` | Local capacity advertised to the control plane and enforced for claims. |
| `KAIRO_LEASE_RENEW_INTERVAL_MS` | `15000` | Lease renewal interval. |
| `KAIRO_WORKER_RECONCILE_DELAY_MS` | `30000` | Delay after registration before orphan reconciliation, allowing assignments to be restored first. |
| `KAIRO_WORKER_LABELS` | `{}` | JSON object of worker labels used for job capability matching. |
| `KAIRO_LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace`, or `silent`. |

The worker refuses root users, privileged mode, non-`none` network policies, invalid resource limits, non-absolute workspace paths, and workspace paths outside the managed root.

## Container policy

Each execution container is created with:

- A bind mount from a per-job workspace directory to `/workspace`.
- The configured numeric non-root user and working directory `/workspace`.
- `CapDrop: ["ALL"]`, no added capabilities, and `no-new-privileges`.
- A read-only root filesystem and a size-limited `noexec,nosuid,nodev` tmpfs at `/tmp`.
- `NetworkMode: "none"`, no privileged mode, and no host runtime socket mounted into the container. Cloud model providers remain unreachable unless a future network policy explicitly permits them.
- CPU, memory, swap, PID, and execution-time limits.
- JSON-file log rotation and bounded worker-side log capture.

Containers are labeled with the job, execution, organization, agent, worker, attempt, and management schema version. The worker uses those labels to adopt containers after reconnection and to remove containers that are no longer assigned to it. An execution attempt mismatch replaces the stale container and workspace.

Harness input is written to `/workspace/.kairo/execution.json`; events are appended to `/workspace/.kairo/events.jsonl`; the terminal result is written to `/workspace/.kairo/result.json`. The worker drains events before removing the container so the final events and result are not lost. Read events remain queued until the control plane acknowledges their persistence; unacknowledged events are resent with their original event IDs after a reconnect.

On cancel, timeout, shutdown, natural exit, and orphan reconciliation, the worker stops and removes the container and cleans up its workspace. If a container cannot be removed, the workspace is retained rather than deleting data that may still be mounted.

## Protocol behavior

The worker uses the shared worker protocol from `@kairo/contracts`. It validates every control-plane message and closes the connection with `4400` on malformed input. Job messages include job and lease identifiers, and `worker.error` messages include job/lease context when the control plane rejects a specific job operation.

The worker acknowledges claimed jobs, renews leases, reports running/completed/failed/cancelled status, and stops a local container when its lease is lost. Cancellation that arrives during container launch is deferred until the container is ready, then applied before the job is reported cancelled. Reconnect adopts running containers, while a delay before orphan reconciliation gives the control plane time to restore active assignments.

## Tests

```sh
pnpm --filter @kairo/worker test
pnpm --filter @kairo/worker typecheck
```

The default suite uses an in-memory fake runtime and skips the Docker integration tests. To run the real Docker-compatible runtime tests:

```sh
systemctl --user start podman.socket
KAIRO_TEST_RUNTIME_SOCKET=/run/user/$(id -u)/podman/podman.sock \
KAIRO_TEST_RUNTIME_IMAGE=docker.io/library/python:3.13.13-slim-bookworm \
pnpm --filter @kairo/worker test
```

The integration suite verifies container creation, non-root execution, read-only root filesystem, capability and privilege restrictions, resource settings, output capture, exit status, and removal.

## Current limitations

- Only the `none` network policy is implemented, so external model providers are not reachable from execution containers yet.
- Provider credentials are only delivered to workers that explicitly opt in with `KAIRO_ALLOW_CONTAINER_CREDENTIALS=true`.
- Workspace disk usage is not quota-enforced by the container runtime. CPU, memory, PID, temporary filesystem, and duration limits are enforced.
- Each worker should use its own `KAIRO_WORKSPACE_ROOT` when multiple workers share a host, because orphan cleanup owns the managed root.
- The worker treats the Docker-compatible runtime and the control plane as trusted infrastructure. It never accepts container configuration directly from an agent.

## Source layout

- `src/config.ts` — environment validation and limits.
- `src/runtime/` — runtime interface, Docker Engine API backend, security/resource validation.
- `src/workspace.ts` — managed workspace creation, containment checks, and cleanup.
- `src/harness.ts` — versioned harness input, event tailing, provider environment mapping, and result parsing.
- `src/container-manager.ts` — container lifecycle, adoption, monitoring, timeout, event forwarding, and orphan cleanup.
- `src/transport.ts` — authenticated WebSocket transport with reconnect.
- `src/agent.ts` — worker registration, heartbeats, claims, leases, cancellation, and status reporting.
- `src/main.ts` — process entrypoint and signal handling.
