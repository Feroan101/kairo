from __future__ import annotations

import json
from pathlib import Path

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
