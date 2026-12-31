from __future__ import annotations

import json
from pathlib import Path

import pytest

from kairo_harness import cli


def execution_input() -> dict[str, object]:
    return {
        "schemaVersion": "1.0.0",
        "jobId": "11111111-1111-4111-8111-111111111111",
        "organizationId": "33333333-3333-4333-8333-333333333333",
        "executionId": "22222222-2222-4222-8222-222222222222",
        "agentId": "44444444-4444-4444-8444-444444444444",
        "attempt": 1,
        "correlationId": None,
        "task": "Say hello",
        "execution": {
            "systemInstructions": None,
            "model": {
                "provider": "mock",
                "model": "mock-model",
                "timeoutSeconds": 30,
                "streamResponses": False,
            },
            "grantedPermissions": [],
            "policy": {
                "maxIterations": 8,
                "maxModelRequests": 8,
                "maxToolCalls": 0,
                "timeoutSeconds": 120,
            },
        },
    }


def test_build_config_from_input_maps_tool_permissions(tmp_path: Path) -> None:
    payload = execution_input()
    spec = payload["execution"]
    assert isinstance(spec, dict)
    spec["tools"] = [
        {"name": "run_command", "allowed": True, "permissions": ["command.execute"]},
        {"name": "filesystem.read", "allowed": False, "permissions": []},
    ]
    spec["grantedPermissions"] = ["command.execute"]
    input_file = tmp_path / "execution.json"
    input_file.write_text(json.dumps(payload), encoding="utf-8")

    config = cli.build_config_from_input(input_file)

    assert config.granted_permissions == frozenset({"command.execute"})
    assert [(tool.name, tool.allowed) for tool in config.tools] == [
        ("run_command", True),
        ("filesystem.read", False),
    ]
    assert config.tools[0].required_permissions == frozenset({"command.execute"})


def test_cli_runs_from_versioned_input_and_writes_result(tmp_path: Path) -> None:
    input_file = tmp_path / "execution.json"
    events_file = tmp_path / "events.jsonl"
    result_file = tmp_path / "result.json"
    input_file.write_text(json.dumps(execution_input()), encoding="utf-8")

    exit_code = cli.main(
        [
            "--input",
            str(input_file),
            "--events-file",
            str(events_file),
            "--result-file",
            str(result_file),
            "--mock-response",
            "hello from mock",
        ]
    )

    assert exit_code == 0
    result = json.loads(result_file.read_text(encoding="utf-8"))
    assert result["status"] == "completed"
    assert result["executionId"] == "22222222-2222-4222-8222-222222222222"
    assert result["output"] == "hello from mock"

    events = [
        json.loads(line) for line in events_file.read_text(encoding="utf-8").splitlines() if line
    ]
    assert events
    assert events[0]["type"] == "execution.started"
    assert events[-1]["type"] == "execution.completed"
    assert all(event["schemaVersion"] == "1.0.0" for event in events)
    assert events_file.stat().st_mode & 0o777 == 0o600
    assert result_file.stat().st_mode & 0o777 == 0o600


def test_cli_never_writes_event_envelopes_to_stdout(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    input_file = tmp_path / "execution.json"
    events_file = tmp_path / "events.jsonl"
    result_file = tmp_path / "result.json"
    input_file.write_text(json.dumps(execution_input()), encoding="utf-8")

    exit_code = cli.main(
        [
            "--input",
            str(input_file),
            "--events-file",
            str(events_file),
            "--result-file",
            str(result_file),
            "--mock-response",
            "stdout stays clean",
        ]
    )
    captured = capsys.readouterr()

    assert exit_code == 0
    assert "kairo-harness:" not in captured.out
    assert "eventId" not in captured.out
    assert "stdout stays clean" in captured.out
    assert events_file.stat().st_mode & 0o777 == 0o600
    assert result_file.stat().st_mode & 0o777 == 0o600


def test_cli_event_sink_refuses_symlink_targets(tmp_path: Path) -> None:
    target = tmp_path / "outside.log"
    target.write_text("untouched", encoding="utf-8")
    link = tmp_path / "events.jsonl"
    link.symlink_to(target)

    with pytest.raises(OSError):
        cli.JsonLinesEventSink(link)

    assert target.read_text(encoding="utf-8") == "untouched"


def test_cli_writes_a_failure_result_when_configuration_is_invalid(tmp_path: Path) -> None:
    input_file = tmp_path / "execution.json"
    result_file = tmp_path / "result.json"
    payload = execution_input()
    payload["execution"]["model"]["provider"] = "openai"  # type: ignore[index]
    payload["execution"]["model"]["model"] = "not-configured"  # type: ignore[index]
    input_file.write_text(json.dumps(payload), encoding="utf-8")

    exit_code = cli.main(["--input", str(input_file), "--result-file", str(result_file)])

    assert exit_code == 2
    result = json.loads(result_file.read_text(encoding="utf-8"))
    assert result["status"] == "failed"
    assert result["error"]["code"]
    assert result_file.stat().st_mode & 0o777 == 0o600
