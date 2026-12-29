# Kairo Worker

The worker is a separate Node.js process that connects outbound to the control plane, claims durable jobs, and executes each job in an isolated, resource-limited container.

The worker passes each assignment's normalized execution settings to the Python harness through a versioned input file on a dedicated read-only control mount (`/kairo-control`). The harness writes events and its terminal result to a separate writable output mount (`/kairo-output`); the worker tails and validates those files rather than parsing container stdout, and reports the terminal harness result when the container exits. Out-of-process tool commands run through a worker-owned execution broker on `/kairo-ipc/exec.sock` under a distinct non-root tool user.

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
| `KAIRO_CONTAINER_COMMAND` | `["python","-m","kairo_harness"]` | JSON array command. The worker appends `--input`, `--events-file`, `--commands-file`, `--result-file`, and `--interrupt-grace-seconds` flags, plus `--stream` when `streamResponses` is enabled. |
| `KAIRO_CONTAINER_ENV` | `{}` | JSON object of extra non-secret environment variables injected into execution containers. Provider credentials (when enabled) override conflicting keys. |
| `KAIRO_ALLOW_CONTAINER_CREDENTIALS` | `false` | Opts the worker into receiving provider credentials over its authenticated control-plane connection. Credentials are injected as environment variables for the harness process and never logged or passed to brokered commands. |
| `KAIRO_CONTAINER_USER` | current non-root uid:gid, or `10001:10001` when root | Numeric non-root `uid:gid` for the harness process (`H`); root is rejected. A non-root worker must set this to its own uid and primary gid. |
| `KAIRO_TOOL_USER` | `10001:<container gid>` (`10002` when container uid is `10001`) | Positive non-root `uid` for brokered tool processes (`T`). Must differ from the `KAIRO_CONTAINER_USER` uid; gid matches `KAIRO_CONTAINER_USER`. |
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

The worker refuses root users, tool users sharing the harness uid, non-matching container uids for non-root workers, privileged mode, non-`none` network policies, invalid resource limits, non-absolute workspace paths, and workspace paths outside the managed root.

## Container policy

Each execution container is created with:

- Bind mounts for the per-job workspace (`/workspace`), control channel (`/kairo-control`, read-only), harness output channel (`/kairo-output`, read-write), and broker IPC channel (`/kairo-ipc`, read-write).
- The configured numeric non-root user and working directory `/workspace`.
- `CapDrop: ["ALL"]`, no added capabilities, and `no-new-privileges`.
- A read-only root filesystem and a size-limited `noexec,nosuid,nodev` tmpfs at `/tmp`.
- `NetworkMode: "none"`, no privileged mode, and no host runtime socket mounted into the container. Cloud model providers remain unreachable unless a future network policy explicitly permits them.
- CPU, memory, swap, PID, and execution-time limits.
- JSON-file log rotation and bounded worker-side log capture.

Containers are labeled with the job, execution, organization, agent, worker, attempt, and management schema version. The worker uses those labels to adopt containers after reconnection and to remove containers that are no longer assigned to it. An execution attempt mismatch replaces the stale container and workspace.

### Harness channels and execution users

Harness state lives in three sibling directories next to the per-job workspace (`<workspace>.control`, `<workspace>.control-out`, `<workspace>.ipc`), never inside `/workspace`:

| Host directory | Container mount | Mode | Contents |
| --- | --- | --- | --- |
| `<workspace>.control` | `/kairo-control` (read-only) | `0o700` dir, `0o600` files owned by `H` | `execution.json` input, `commands.jsonl` worker commands |
| `<workspace>.control-out` | `/kairo-output` (read-write) | `0o700` dir, `0o600` files owned by `H` | `events.jsonl` harness events, `result.json` atomic terminal result |
| `<workspace>.ipc` | `/kairo-ipc` (read-write) | `0o700` dir owned by `H`; socket `0o600` owned by `H` | `exec.sock` broker socket (exported to harness as `KAIRO_EXEC_SOCKET`) |

The worker writes `execution.json` and appends generation-interrupt commands to `commands.jsonl` on the host side using `O_NOFOLLOW` and symlink/mode checks. The worker only reads events from `<workspace>.control-out/events.jsonl` and the terminal result from `result.json` (bounded to 4 MiB each, with `O_NOFOLLOW` and non-group/world-accessible mode checks), never from container stdout or log tails. Container stdout/stderr is captured only as a bounded diagnostic tail. Read events remain queued until the control plane acknowledges their persistence; unacknowledged events are resent with their original event IDs after a reconnect.

The harness (`H`) runs as `KAIRO_CONTAINER_USER`. The worker-owned broker accepts newline-delimited JSON requests on `exec.sock` (`schemaVersion: "1.0.0"`, `requestId`, `argv`, optional absolute `cwd` under `/workspace`, optional `timeoutSeconds` 1–600; max 64 connections and 16 concurrent execs by default) and runs them via the runtime `exec` API as `KAIRO_TOOL_USER` (`T`, a different non-root uid) inside a `timeout` wrapper with `cwd` confined to `/workspace`. Broker `exec` environments blank every inherited container environment key in `Config.Env` and populate only `PATH`, `HOME`, and allowlisted base keys (`PATH`, `HOME`, `LANG`, `LC_ALL`, `PYTHONUNBUFFERED`), so provider credentials and `KAIRO_EXEC_SOCKET` from `H` are never inherited by `T`.

### Trust boundary and TCB

- Same UID is not isolation: `KAIRO_TOOL_USER` must differ from `KAIRO_CONTAINER_USER`. As `T`, brokered commands cannot read or write `.control` or `.control-out`, cannot read `/proc` memory/environ/fds of `H`, cannot signal `H` or PID 1 (capabilities are dropped and `no-new-privileges` is set), and cannot connect to `exec.sock` (`0o600` in `H`-owned `0o700` directory).
- `/workspace` is mode `0o2770` with shared group `KAIRO_CONTAINER_USER` gid so both `H` and `T` can use it. `/workspace` is therefore group-writable between `H` and `T` and is **not** a trust boundary; files in `/workspace` must be treated as untrusted data.
- Event envelope schema validation and identity checks (`jobId`, `executionId`, `organizationId`, `attempt`) on events and results are defense-in-depth filters, not authentication: any process running as `H` (or able to write `H`'s files) can produce them. Provenance rests on keeping `H` separate from untrusted `T` code at the OS user level.
- Python tool handlers registered **in-process** in the harness run inside `H` and remain inside the harness trust boundary (they can read `H` environment variables and write `H` output files). Only commands executed out-of-process through the broker (for example via the Python `sandboxed_command_tool` / `run_command` tool, which calls `SandboxedCommandRunner` against `/kairo-ipc/exec.sock` and never falls back to local execution) run as `T` under the separate-UID boundary. `T` still shares the container kernel, user namespace, network policy, and `/workspace` mount with `H`; this is process-user isolation within one container, not a second VM or container.

The worker drains events before removing the container so the final events and result are not lost.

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

The integration suite verifies container creation, non-root execution, read-only root filesystem, capability and privilege restrictions, resource settings, output capture, exit status, and removal. `test/harness-boundary.integration.test.ts` additionally runs a real multi-UID boundary test (using a stdlib Python stand-in harness on slim images, or `kairo_harness` on images with dependencies installed) covering `T` denial against `.control`, `.control-out`, `exec.sock`, `H` signals and `/proc`, forged stdout rejection, broker env scrubbing and timeouts, generation interrupt command round-trips, and terminal result ingestion.

## Current limitations

- Only the `none` network policy is implemented, so external model providers are not reachable from execution containers yet.
- Provider credentials are only delivered to workers that explicitly opt in with `KAIRO_ALLOW_CONTAINER_CREDENTIALS=true`. When enabled, they live in `H`'s environment for provider calls; in-process tool handlers share `H` and can read them, so untrusted commands must run out-of-process via the broker.
- Workspace disk usage is not quota-enforced by the container runtime. CPU, memory, PID, temporary filesystem, and duration limits are enforced. Brokered `exec` processes inherit container resource limits via the container cgroup.
- Each worker should use its own `KAIRO_WORKSPACE_ROOT` when multiple workers share a host, because orphan cleanup owns the managed root.
- The worker treats the Docker-compatible runtime and the control plane as trusted infrastructure. It never accepts container configuration directly from an agent.

## Source layout

- `src/config.ts` — environment validation and limits (including `KAIRO_CONTAINER_USER` / `KAIRO_TOOL_USER`).
- `src/runtime/` — runtime interface, Docker Engine API backend (including `exec` environment blanking and `exec` user selection), security/resource validation.
- `src/workspace.ts` — managed workspace creation, permissions, channel/orphan cleanup, and containment checks.
- `src/harness.ts` — separated channel setup, versioned harness input, command appends, event tailing with identity checks, provider environment mapping, and result parsing.
- `src/tool-broker.ts` — Unix socket execution broker spawning inner commands as `KAIRO_TOOL_USER` with scrubbed environments and timeouts.
- `src/container-manager.ts` — container lifecycle, broker lifecycle, adoption, monitoring, timeout, event forwarding, and orphan cleanup.
- `src/transport.ts` — authenticated WebSocket transport with reconnect.
- `src/agent.ts` — worker registration, heartbeats, claims, leases, cancellation, and status reporting.
- `src/main.ts` — process entrypoint and signal handling.
