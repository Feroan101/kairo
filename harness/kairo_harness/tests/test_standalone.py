import argparse
import asyncio
import json
import os
from pathlib import Path
from uuid import uuid4

import pytest
from kairo_harness.cli import build_harness
from kairo_harness.cli import main as cli_main
from kairo_harness.config import ExecutionConfig, ModelConfig
from kairo_harness.domain import ToolSpec
from kairo_harness.errors import ProviderError
from kairo_harness.events import EventSink, EventType
from kairo_harness.providers.mock import MockProvider
from kairo_harness.providers.openai import OpenAIProvider
from kairo_harness.providers.registry import ProviderRegistry
from kairo_harness.sandbox import SandboxedCommandRunner, sandboxed_command_tool
from kairo_harness.standalone import StandaloneHarness, StandaloneRunResult
from kairo_harness.state import ExecutionStatus, TerminalReason
from kairo_harness.tools import Tool, ToolRegistry
from support import make_config, response, tool_call


class RecordingSink(EventSink):
    def __init__(self) -> None:
        self.events: list[object] = []

    async def emit(self, event: object) -> None:
        self.events.append(event)


class FailingSink(EventSink):
    async def emit(self, event: object) -> None:
        if getattr(event, "type", None) == EventType.EXECUTION_STARTED:
            raise RuntimeError("sink unavailable")


class SlowProvider(MockProvider):
    async def complete(self, request: object) -> object:
        await asyncio.sleep(10)
        return response("never")


class ClosableProvider(MockProvider):
    def __init__(self) -> None:
        super().__init__([response("done")])
        self.closed = False

    async def aclose(self) -> None:
        self.closed = True


def event_types(run: StandaloneRunResult) -> list[str]:
    return [event.type for event in run.events]


def test_standalone_invocation_returns_result_and_events() -> None:
    provider = MockProvider([response("done")])
    harness = StandaloneHarness(provider=provider)

    run = asyncio.run(harness.run(make_config()))

    assert isinstance(run, StandaloneRunResult)
    assert run.status == ExecutionStatus.COMPLETED
    assert run.output == "done"
    assert run.usage.total_tokens == 5
    assert EventType.EXECUTION_STARTED in event_types(run)
    assert EventType.MODEL_RESPONDED in event_types(run)
    assert EventType.EXECUTION_COMPLETED in event_types(run)


def test_standalone_failure_preserves_error_and_usage() -> None:
    provider = MockProvider([ProviderError("provider unavailable", code="provider.connection")])
    harness = StandaloneHarness(provider=provider)

    run = asyncio.run(harness.run(make_config()))

    assert run.status == ExecutionStatus.FAILED
    assert run.error is not None
    assert run.error.code == "provider.connection"
    assert run.result.state.terminal_reason == TerminalReason.MODEL_ERROR
    assert EventType.EXECUTION_FAILED in event_types(run)


def test_standalone_timeout_is_a_failed_result() -> None:
    config = make_config()
    config.model.timeout_seconds = 0.01
    harness = StandaloneHarness(provider=SlowProvider())

    run = asyncio.run(harness.run(config))

    assert run.status == ExecutionStatus.FAILED
    assert run.result.state.terminal_reason == TerminalReason.TIMEOUT
    assert run.error is not None
    assert run.error.code == "model.timeout"
    assert EventType.EXECUTION_TIMED_OUT in event_types(run)


def test_standalone_shutdown_returns_cancelled_result() -> None:
    harness = StandaloneHarness(provider=SlowProvider())

    async def scenario() -> StandaloneRunResult:
        task = asyncio.create_task(harness.run(make_config()))
        await asyncio.sleep(0.01)
        await harness.shutdown()
        return await task

    run = asyncio.run(scenario())

    assert run.status == ExecutionStatus.CANCELLED
    assert run.result.state.terminal_reason == TerminalReason.CANCELLED
    assert EventType.EXECUTION_SHUTDOWN in event_types(run)
    assert EventType.EXECUTION_CANCELLED in event_types(run)


def test_standalone_delivers_events_to_caller_sink() -> None:
    sink = RecordingSink()
    harness = StandaloneHarness(provider=MockProvider([response("done")]), event_sink=sink)

    run = asyncio.run(harness.run(make_config()))

    assert [getattr(event, "type", None) for event in sink.events] == event_types(run)


def test_standalone_event_sink_failure_is_not_silently_ignored() -> None:
    harness = StandaloneHarness(provider=MockProvider([response("done")]), event_sink=FailingSink())

    run = asyncio.run(harness.run(make_config()))

    assert run.status == ExecutionStatus.FAILED
    assert run.result.state.terminal_reason == TerminalReason.INTERNAL_ERROR
    assert EventType.EXECUTION_STARTED in event_types(run)
    assert EventType.EXECUTION_FAILED in event_types(run)


def test_standalone_provider_configuration_uses_environment() -> None:
    ollama = StandaloneHarness.from_env({"KAIRO_OLLAMA_BASE_URL": "http://127.0.0.1:11434"})
    empty = StandaloneHarness.from_env({})

    assert ollama.configured_provider_names == ("ollama",)
    assert empty.configured_provider_names == ()
    assert StandaloneHarness(provider=MockProvider()).configured_provider_names == ("mock",)

    asyncio.run(ollama.aclose())


def test_standalone_closes_owned_provider_registry() -> None:
    provider = ClosableProvider()
    registry = ProviderRegistry({"mock": provider})

    async def scenario() -> StandaloneRunResult:
        async with StandaloneHarness.from_registry(registry, close_registry=True) as harness:
            return await harness.run(make_config())

    run = asyncio.run(scenario())

    assert run.status == ExecutionStatus.COMPLETED
    assert provider.closed is True


def test_cli_runs_mock_provider_and_prints_events(capsys: pytest.CaptureFixture[str]) -> None:
    exit_code = cli_main(
        [
            "--provider",
            "mock",
            "--task",
            "Say hello",
            "--mock-response",
            "hello",
            "--events",
        ]
    )

    output = capsys.readouterr().out
    assert exit_code == 0
    assert "status=completed" in output
    assert "output=hello" in output
    assert (
        json.loads(next(line for line in output.splitlines() if line.startswith("{")))["type"]
        == EventType.EXECUTION_STARTED
    )


def test_container_definition_is_minimal_and_non_root() -> None:
    dockerfile = Path(__file__).resolve().parents[3] / "runtime" / "base" / "Dockerfile"
    content = dockerfile.read_text(encoding="utf-8")

    assert "USER kairo" in content
    assert 'CMD ["python", "-m", "kairo_harness"' in content
    assert "--no-dev" in content
    assert "packages/contracts/schemas" in content


def test_standalone_config_accepts_explicit_execution_identity() -> None:
    config = make_config()
    assert isinstance(config, ExecutionConfig)
    assert config.correlation_id == config.execution_id


def test_connection_scoped_provider_settings_do_not_reuse_primary_key() -> None:
    fallback_id = uuid4()
    env = {
        "OPENAI_API_KEY": "sk-primary",
        "KAIRO_OPENAI_BASE_URL": "https://primary.example.com",
        f"KAIRO_PROVIDER_{fallback_id.hex.upper()}_API_KEY": "sk-fallback",
        f"KAIRO_PROVIDER_{fallback_id.hex.upper()}_BASE_URL": "https://fallback.example.com",
    }
    registry = ProviderRegistry.from_connection("openai", fallback_id, env)
    assert registry is not None
    provider = registry.get("openai")
    assert provider.config.api_key(env) == "sk-fallback"
    assert str(provider.config.base_url) == "https://fallback.example.com/"

    no_key_env = {
        "OPENAI_API_KEY": "sk-primary",
        f"KAIRO_PROVIDER_{fallback_id.hex.upper()}_BASE_URL": "https://fallback.example.com",
    }
    no_key_registry = ProviderRegistry.from_connection("openai", fallback_id, no_key_env)
    assert no_key_registry is None


def test_connection_scoped_provider_omits_unscoped_base_url_and_other_providers() -> None:
    fallback_id = uuid4()
    env = {
        "OPENAI_API_KEY": "sk-primary",
        "KAIRO_OPENAI_BASE_URL": "https://primary.example.com",
        "ANTHROPIC_API_KEY": "sk-ant",
        f"KAIRO_PROVIDER_{fallback_id.hex.upper()}_API_KEY": "sk-fallback",
    }
    registry = ProviderRegistry.from_connection("openai", fallback_id, env)
    assert registry is not None
    assert set(registry.names) == {"openai"}
    provider = registry.get("openai")
    assert provider.config.api_key(env) == "sk-fallback"
    assert provider.config.base_url is None
    asyncio.run(registry.aclose())


def test_primary_model_uses_connection_scoped_provider(monkeypatch: pytest.MonkeyPatch) -> None:
    primary_id = uuid4()
    hex_id = primary_id.hex.upper()
    monkeypatch.setenv("OPENAI_API_KEY", "sk-generic")
    monkeypatch.setenv(f"KAIRO_PROVIDER_{hex_id}_API_KEY", "sk-scoped-primary")
    monkeypatch.setenv(f"KAIRO_PROVIDER_{hex_id}_BASE_URL", "https://scoped.example.com/v1")
    harness = StandaloneHarness(provider=MockProvider([response("done")]))
    config = make_config(provider="openai", model="gpt-4o-mini").model_copy(
        update={
            "model": ModelConfig(
                provider="openai",
                model="gpt-4o-mini",
                provider_connection_id=primary_id,
                stream_responses=False,
            )
        }
    )
    selected = harness._select_provider(config, ToolRegistry().snapshot())
    assert isinstance(selected, OpenAIProvider)
    assert selected.config.api_key(os.environ) == "sk-scoped-primary"
    assert str(selected.config.base_url) == "https://scoped.example.com/v1"
    asyncio.run(harness.aclose())


def test_build_harness_registers_provided_tools() -> None:
    tool = sandboxed_command_tool(SandboxedCommandRunner("/tmp/nonexistent-kairo.sock"))
    harness = build_harness(
        argparse.Namespace(provider="mock", mock_response="done"),
        tools=[tool],
    )
    assert harness._tools == (tool,)


def make_native_tools() -> tuple[list[Tool], list[list[str]]]:
    invocations: list[list[str]] = []

    def run_handler(arguments: dict[str, object]) -> str:
        invocations.append(list(arguments["argv"]))
        return json.dumps({"exitCode": 0})

    run_tool = Tool(
        ToolSpec(
            name="run_command",
            description="Run a command",
            input_schema={
                "type": "object",
                "additionalProperties": False,
                "required": ["argv"],
                "properties": {"argv": {"type": "array", "items": {"type": "string"}}},
            },
            allowed=True,
            required_permissions=frozenset({"command.execute"}),
        ),
        run_handler,
    )
    echo_tool = Tool(
        ToolSpec(
            name="echo",
            description="Echo",
            input_schema={"type": "object"},
            allowed=True,
        ),
        lambda args: args,
    )
    return [run_tool, echo_tool], invocations


def test_standalone_exposes_only_configured_tools_with_granted_permissions() -> None:
    tools, invocations = make_native_tools()
    provider = MockProvider(
        [
            response("", [tool_call("c1", "run_command", argv=["echo", "hi"])]),
            response("done"),
        ]
    )
    harness = StandaloneHarness(provider=provider, tools=tools)
    config = make_config(
        tools=[
            ToolSpec(
                name="run_command",
                description="Run",
                input_schema={"type": "object"},
                allowed=True,
                required_permissions=frozenset({"command.execute"}),
            )
        ],
        granted_permissions=frozenset({"command.execute"}),
    )

    run = asyncio.run(harness.run(config))

    assert run.status == ExecutionStatus.COMPLETED
    assert [spec.name for spec in provider.requests[0].tools] == ["run_command"]
    assert invocations == [["echo", "hi"]]
    assert EventType.TOOL_COMPLETED in [event.type for event in run.events]


@pytest.mark.parametrize(
    ("allowed", "granted", "error_code"),
    [
        (False, frozenset({"command.execute"}), "tool.forbidden"),
        (True, frozenset(), "tool.permission_denied"),
    ],
)
def test_standalone_denies_tools_not_allowed_or_not_granted(
    allowed: bool, granted: frozenset[str], error_code: str
) -> None:
    tools, invocations = make_native_tools()
    provider = MockProvider(
        [
            response("", [tool_call("c1", "run_command", argv=["echo", "hi"])]),
            response("recovered"),
        ]
    )
    harness = StandaloneHarness(provider=provider, tools=tools)
    config = make_config(
        tools=[
            ToolSpec(
                name="run_command",
                description="Run",
                input_schema={"type": "object"},
                allowed=allowed,
                required_permissions=frozenset({"command.execute"}),
            )
        ],
        granted_permissions=granted,
    )

    run = asyncio.run(harness.run(config))

    assert run.status == ExecutionStatus.FAILED
    assert run.error is not None
    assert run.error.code == error_code
    assert provider.requests[0].tools == []
    assert invocations == []
    event_types = [event.type for event in run.events]
    assert EventType.TOOL_STARTED not in event_types
    assert EventType.EXECUTION_FAILED in event_types
