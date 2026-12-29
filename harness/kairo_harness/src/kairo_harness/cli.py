from __future__ import annotations

import argparse
import asyncio
import json
import os
import tempfile
import uuid
from collections.abc import Iterable, Sequence
from pathlib import Path
from typing import Any

from kairo_harness.config import ExecutionConfig, ModelConfig
from kairo_harness.domain import ModelResponse, ToolSpec, Usage
from kairo_harness.errors import HarnessError
from kairo_harness.events import EventSink
from kairo_harness.providers.mock import MockProvider
from kairo_harness.providers.registry import ProviderRegistry
from kairo_harness.providers.settings import ProviderSettings
from kairo_harness.sandbox import sandboxed_command_tools
from kairo_harness.standalone import StandaloneHarness, StandaloneRunResult
from kairo_harness.tools import Tool

PROVIDERS = ("mock", "gemini", "anthropic", "openai", "ollama")
DEFAULT_MODELS = {"mock": "mock-model", "ollama": "gemma3:270m"}
DEFAULT_TASK = "Reply with a short confirmation that the Kairo harness is running."
RESULT_STATUSES = frozenset({"completed", "failed", "cancelled"})


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="kairo-harness")
    parser.add_argument("--task", help="Task text; defaults to KAIRO_TASK")
    parser.add_argument("--provider", choices=PROVIDERS, default="mock")
    parser.add_argument("--model", help="Model identifier; defaults to KAIRO_MODEL")
    parser.add_argument("--agent-id", default="standalone-agent")
    parser.add_argument("--execution-id", help="Optional execution UUID")
    parser.add_argument("--permission", action="append", default=[])
    parser.add_argument("--max-iterations", type=int, default=8)
    parser.add_argument("--max-model-requests", type=int, default=8)
    parser.add_argument("--max-tool-calls", type=int, default=0)
    parser.add_argument("--timeout-seconds", type=float, default=120.0)
    parser.add_argument("--stream", action="store_true")
    parser.add_argument(
        "--events", action="store_true", help="Print structured events as JSON lines"
    )
    parser.add_argument("--mock-response", default="Kairo harness is ready.")
    parser.add_argument("--input", help="Versioned execution input file")
    parser.add_argument("--events-file", help="Append execution events to this JSON lines file")
    parser.add_argument(
        "--commands-file", help="Read durable execution commands from this JSON lines file"
    )
    parser.add_argument("--result-file", help="Write the terminal execution result here")
    parser.add_argument("--interrupt-grace-seconds", type=float, default=2.0)
    return parser


def build_config(parser: argparse.ArgumentParser, args: argparse.Namespace) -> ExecutionConfig:
    task = args.task or os.environ.get("KAIRO_TASK") or DEFAULT_TASK
    model = args.model or os.environ.get("KAIRO_MODEL") or DEFAULT_MODELS.get(args.provider)
    if not model:
        parser.error(f"--model is required for provider {args.provider}")

    execution_id = uuid.UUID(args.execution_id) if args.execution_id else uuid.uuid4()
    return ExecutionConfig(
        agent_id=args.agent_id,
        execution_id=execution_id,
        task=task,
        model=ModelConfig(
            provider=args.provider,
            model=model,
            stream_responses=args.stream,
        ),
        granted_permissions=frozenset(args.permission),
        max_iterations=args.max_iterations,
        max_model_requests=args.max_model_requests,
        max_tool_calls=args.max_tool_calls,
        timeout_seconds=args.timeout_seconds,
        generation_interrupt_grace_seconds=args.interrupt_grace_seconds,
    )


def build_config_from_input(path: Path) -> ExecutionConfig:
    raw = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        raise ValueError("execution input must be a JSON object")
    spec = raw.get("execution")
    if not isinstance(spec, dict):
        raise ValueError("execution input is missing execution settings")
    model = spec.get("model")
    policy = spec.get("policy")
    if not isinstance(model, dict) or not isinstance(policy, dict):
        raise ValueError("execution input is missing model or policy settings")

    correlation_id = raw.get("correlationId")
    fallback_models = []
    for item in spec.get("fallbackModels") or []:
        if not isinstance(item, dict):
            continue
        fallback_models.append(
            ModelConfig(
                provider=str(item["provider"]),
                model=str(item["model"]),
                provider_connection_id=(
                    uuid.UUID(str(item["providerConnectionId"]))
                    if item.get("providerConnectionId") is not None
                    else None
                ),
                temperature=item.get("temperature"),
                max_tokens=item.get("maxTokens"),
                timeout_seconds=float(item.get("timeoutSeconds", model["timeoutSeconds"])),
                stream_responses=bool(item.get("streamResponses", model["streamResponses"])),
            )
        )
    configured_tools: list[ToolSpec] = []
    for item in spec.get("tools") or []:
        if not isinstance(item, dict) or not item.get("name"):
            raise ValueError("execution tool entries must include a name")
        configured_tools.append(
            ToolSpec(
                name=str(item["name"]),
                description=f"Tool permission policy for {item['name']}",
                input_schema={"type": "object"},
                allowed=bool(item.get("allowed", False)),
                required_permissions=frozenset(str(p) for p in (item.get("permissions") or [])),
            )
        )
    raw_job_id = raw.get("jobId")
    raw_organization_id = raw.get("organizationId")
    config = ExecutionConfig(
        agent_id=str(raw["agentId"]),
        execution_id=uuid.UUID(str(raw["executionId"])),
        job_id=uuid.UUID(str(raw_job_id)) if raw_job_id is not None else None,
        organization_id=uuid.UUID(str(raw_organization_id))
        if raw_organization_id is not None
        else None,
        attempt=int(raw.get("attempt", 0)),
        task=str(raw["task"]),
        system_instructions=spec.get("systemInstructions"),
        model=ModelConfig(
            provider=str(model["provider"]),
            model=str(model["model"]),
            provider_connection_id=(
                uuid.UUID(str(model["providerConnectionId"]))
                if model.get("providerConnectionId") is not None
                else None
            ),
            temperature=model.get("temperature"),
            max_tokens=model.get("maxTokens"),
            timeout_seconds=float(model["timeoutSeconds"]),
            stream_responses=bool(model["streamResponses"]),
        ),
        fallback_models=fallback_models,
        tools=configured_tools,
        granted_permissions=frozenset(spec.get("grantedPermissions") or []),
        max_iterations=int(policy["maxIterations"]),
        max_model_requests=int(policy["maxModelRequests"]),
        max_tool_calls=int(policy["maxToolCalls"]),
        timeout_seconds=float(policy["timeoutSeconds"]),
        generation_interrupt_grace_seconds=float(
            policy.get("generationInterruptGraceSeconds", 2.0)
        ),
        correlation_id=uuid.UUID(str(correlation_id)) if correlation_id else None,
    )
    return config


class JsonLinesEventSink(EventSink):
    def __init__(self, path: Path | None = None) -> None:
        self._stream = None
        if path is not None:
            path.parent.mkdir(parents=True, exist_ok=True)
            fd = os.open(
                path,
                os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_CLOEXEC | os.O_NOFOLLOW,
                0o600,
            )
            try:
                os.fchmod(fd, 0o600)
                self._stream = os.fdopen(fd, "a", encoding="utf-8")
            except BaseException:
                os.close(fd)
                raise

    async def emit(self, event: Any) -> None:
        if self._stream is None:
            return
        payload = event.model_dump(mode="json", exclude_none=True)
        line = json.dumps(payload, sort_keys=True)
        self._stream.write(line + "\n")
        self._stream.flush()

    async def aclose(self) -> None:
        if self._stream is not None:
            self._stream.close()


def build_harness(
    args: argparse.Namespace,
    *,
    provider_name: str | None = None,
    event_sink: EventSink | None = None,
    tools: Iterable[Tool] = (),
) -> StandaloneHarness:
    provider = provider_name or args.provider
    tool_list = list(tools)
    if provider == "mock":
        mock = MockProvider(
            [
                ModelResponse(
                    content=args.mock_response,
                    usage=Usage(input_tokens=0, output_tokens=0, total_tokens=0),
                )
            ]
        )
        return StandaloneHarness(provider=mock, tools=tool_list, event_sink=event_sink)

    settings = ProviderSettings.from_env()
    registry = ProviderRegistry.from_settings(settings)
    return StandaloneHarness.from_registry(
        registry, tools=tool_list, event_sink=event_sink, close_registry=True
    )


def print_run(run: StandaloneRunResult, *, print_events: bool) -> None:
    print(f"status={run.result.status.value}")
    if run.output is not None:
        print(f"output={run.output}")
    if run.error is not None:
        print(f"error={run.error.code}: {run.error.message}")
    usage = run.usage.model_dump(mode="json", exclude_none=True)
    if usage:
        print("usage=" + json.dumps(usage, sort_keys=True))
    if print_events:
        for event in run.events:
            print(json.dumps(event.model_dump(mode="json", exclude_none=True), sort_keys=True))


def result_payload(
    run: StandaloneRunResult,
    *,
    fallback_execution_id: uuid.UUID,
) -> dict[str, Any]:
    state = run.result.state
    status = run.result.status.value
    if status not in RESULT_STATUSES:
        status = "failed"
    error = run.result.error
    return {
        "schemaVersion": "1.0.0",
        "executionId": str(run.result.execution_id or fallback_execution_id),
        "status": status,
        "output": run.result.output,
        "error": (
            None
            if error is None
            else {
                "code": error.code,
                "message": error.message,
                "retryable": error.retryable,
            }
        ),
        "terminalReason": (
            state.terminal_reason.value if state.terminal_reason is not None else None
        ),
        "iterations": state.iteration,
        "modelRequests": state.model_requests,
        "toolCalls": state.tool_calls,
    }


def write_result(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary_name = tempfile.mkstemp(
        dir=path.parent,
        prefix=f".{path.name}.",
        suffix=".tmp",
    )
    temporary = Path(temporary_name)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            stream.write(json.dumps(payload, sort_keys=True) + "\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise


def failure_payload(
    execution_id: uuid.UUID, code: str, message: str, retryable: bool
) -> dict[str, Any]:
    return {
        "schemaVersion": "1.0.0",
        "executionId": str(execution_id),
        "status": "failed",
        "output": None,
        "error": {"code": code[:100], "message": message[:500], "retryable": retryable},
        "terminalReason": "internal_error",
        "iterations": 0,
        "modelRequests": 0,
        "toolCalls": 0,
    }


async def execute(
    harness: StandaloneHarness,
    config: ExecutionConfig,
    *,
    print_events: bool,
    sink: JsonLinesEventSink | None,
    result_file: Path | None,
    commands_file: Path | None,
) -> int:
    try:
        run = await harness.run(config, commands_file=str(commands_file) if commands_file else None)
    finally:
        await harness.aclose()
        if sink is not None:
            await sink.aclose()

    print_run(run, print_events=print_events)
    if result_file is not None:
        write_result(result_file, result_payload(run, fallback_execution_id=config.execution_id))
    return 0 if run.result.status.value == "completed" else 1


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    input_path = Path(args.input) if args.input else None
    events_file = Path(args.events_file) if args.events_file else None
    result_file = Path(args.result_file) if args.result_file else None
    commands_file = Path(args.commands_file) if args.commands_file else None

    if input_path is not None:
        config = build_config_from_input(input_path)
        sink = JsonLinesEventSink(events_file) if events_file is not None else None
        harness = build_harness(
            args,
            provider_name=config.model.provider,
            event_sink=sink,
            tools=sandboxed_command_tools(),
        )
        try:
            return asyncio.run(
                execute(
                    harness,
                    config,
                    print_events=args.events,
                    sink=sink,
                    result_file=result_file,
                    commands_file=commands_file,
                )
            )
        except HarnessError as error:
            print(f"error={error.code}: {error.message}")
            write_failure(result_file, config.execution_id, error)
            return 2
        except Exception as error:  # noqa: BLE001 - the CLI must always publish a result
            message = str(error) or type(error).__name__
            print(f"error=harness.error: {message}")
            write_failure(result_file, config.execution_id, error)
            return 2

    config = build_config(parser, args)
    sink = JsonLinesEventSink(events_file) if events_file is not None else None
    harness = build_harness(args, event_sink=sink, tools=sandboxed_command_tools())
    try:
        return asyncio.run(
            execute(
                harness,
                config,
                print_events=args.events,
                sink=sink,
                result_file=result_file,
                commands_file=commands_file,
            )
        )
    except HarnessError as error:
        print(f"error={error.code}: {error.message}")
        write_failure(result_file, config.execution_id, error)
        return 2
    except Exception as error:  # noqa: BLE001 - the CLI must always publish a result
        message = str(error) or type(error).__name__
        print(f"error=harness.error: {message}")
        write_failure(result_file, config.execution_id, error)
        return 2


def write_failure(result_file: Path | None, execution_id: uuid.UUID, error: Exception) -> None:
    if result_file is None:
        return
    if isinstance(error, HarnessError):
        payload = failure_payload(execution_id, error.code, error.message, error.retryable)
    else:
        payload = failure_payload(execution_id, "harness.error", str(error), False)
    write_result(result_file, payload)


if __name__ == "__main__":
    raise SystemExit(main())
