from __future__ import annotations

import asyncio
import json
import socket
import sys
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from kairo_harness.domain import ToolCallRequest
from kairo_harness.sandbox import (
    SandboxedCommandRunner,
    SandboxExecError,
    sandboxed_command_tool,
    sandboxed_command_tools,
)
from kairo_harness.tools import RegistryToolExecutor, ToolRegistry


class FakeBroker:
    def __init__(self, path: str, responder: Any) -> None:
        self.path = path
        self.responder = responder
        self.requests: list[dict[str, Any]] = []
        self.server: asyncio.AbstractServer | None = None

    async def __aenter__(self) -> FakeBroker:
        self.server = await asyncio.start_unix_server(self._serve, path=self.path)
        return self

    async def __aexit__(self, *args: Any) -> None:
        if self.server is not None:
            self.server.close()
            await self.server.wait_closed()

    async def _serve(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            line = await reader.readuntil(b"\n")
            request = json.loads(line.decode("utf-8"))
            self.requests.append(request)
            response = self.responder(request)
            if response is not None:
                writer.write((json.dumps(response) + "\n").encode("utf-8"))
                await writer.drain()
        finally:
            writer.close()
            await writer.wait_closed()


def ok_response(request: dict[str, Any], **overrides: Any) -> dict[str, Any]:
    return {
        "schemaVersion": "1.0.0",
        "requestId": request["requestId"],
        "ok": True,
        "exitCode": 0,
        "stdout": "ok-output",
        "stderr": "",
        "timedOut": False,
        "truncated": False,
        **overrides,
    }


def test_runner_returns_validated_result_without_privileged_fields(tmp_path: Path) -> None:
    async def run() -> None:
        socket_path = str(tmp_path / "broker.sock")

        def respond(request: dict[str, Any]) -> dict[str, Any]:
            return ok_response(request, exitCode=7, stdout="custom", timedOut=False)

        async with FakeBroker(socket_path, respond) as broker:
            runner = SandboxedCommandRunner(socket_path)
            result = await runner.run(["echo", "hi"], cwd="/workspace/sub", timeout_seconds=12)

        assert result.exit_code == 7
        assert result.stdout == "custom"
        assert result.timed_out is False
        request = broker.requests[0]
        assert request["schemaVersion"] == "1.0.0"
        assert request["argv"] == ["echo", "hi"]
        assert request["cwd"] == "/workspace/sub"
        assert request["timeoutSeconds"] == 12
        assert set(request).isdisjoint({"user", "uid", "gid", "env", "environment", "containerId"})

    asyncio.run(run())


@pytest.mark.parametrize("mode", ["broker_error", "missing_socket"])
def test_runner_never_falls_back_to_local_execution(tmp_path: Path, mode: str) -> None:
    marker = tmp_path / "local-ran.marker"
    argv = [
        sys.executable,
        "-c",
        f"from pathlib import Path; Path({str(marker)!r}).write_text('ran')",
    ]
    socket_path = tmp_path / "broker.sock"

    async def run() -> None:
        runner = SandboxedCommandRunner(str(socket_path))
        if mode == "missing_socket":
            with pytest.raises(SandboxExecError) as captured:
                await runner.run(argv)
            assert captured.value.code == "sandbox.unavailable"
            return

        def reject(_request: dict[str, Any]) -> dict[str, Any]:
            return {
                "schemaVersion": "1.0.0",
                "requestId": "placeholder",
                "ok": False,
                "error": {"code": "EXEC_FAILED", "message": "nope"},
            }

        async def raw_server(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
            line = await reader.readuntil(b"\n")
            request = json.loads(line.decode("utf-8"))
            response = reject(request)
            response["requestId"] = request["requestId"]
            writer.write((json.dumps(response) + "\n").encode("utf-8"))
            await writer.drain()
            writer.close()

        server = await asyncio.start_unix_server(raw_server, path=str(socket_path))
        try:
            with pytest.raises(SandboxExecError) as captured:
                await runner.run(argv)
            assert captured.value.code == "sandbox.exec_failed"
        finally:
            server.close()
            await server.wait_closed()

    asyncio.run(run())
    assert not marker.exists()


def test_runner_rejects_mismatched_request_id(tmp_path: Path) -> None:
    async def run() -> None:
        socket_path = str(tmp_path / "broker.sock")
        async with FakeBroker(
            socket_path,
            lambda request: ok_response(request, requestId=str(uuid4())),
        ) as _broker:
            runner = SandboxedCommandRunner(socket_path)
            with pytest.raises(SandboxExecError) as captured:
                await runner.run(["true"])
            assert captured.value.code == "sandbox.protocol_error"

    asyncio.run(run())


def test_runner_times_out_when_executor_does_not_respond(tmp_path: Path) -> None:
    async def run() -> None:
        socket_path = str(tmp_path / "broker.sock")

        async def silent(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
            try:
                await reader.read()
            finally:
                writer.close()

        server = await asyncio.start_unix_server(silent, path=socket_path)
        try:
            runner = SandboxedCommandRunner(socket_path, grace_seconds=0.1)
            with pytest.raises(SandboxExecError) as captured:
                await runner.run(["sleep", "30"], timeout_seconds=1)
            assert captured.value.code == "sandbox.timeout"
        finally:
            server.close()
            await server.wait_closed()

    asyncio.run(run())


def test_sandboxed_command_tool_enforces_permissions_and_schema(tmp_path: Path) -> None:
    async def run() -> None:
        socket_path = str(tmp_path / "broker.sock")
        async with FakeBroker(
            socket_path,
            lambda request: ok_response(request, exitCode=0, stdout="hello"),
        ) as broker:
            tool = sandboxed_command_tool(SandboxedCommandRunner(socket_path))
            assert tool.spec.required_permissions == frozenset({"command.execute"})
            registry = ToolRegistry([tool])

            unprivileged = RegistryToolExecutor(registry, granted_permissions=[])
            denied = await unprivileged.execute(
                ToolCallRequest(id="call-1", name=tool.spec.name, arguments={"argv": ["id"]}),
                tool.spec,
            )
            assert denied.status == "error"
            assert denied.error is not None
            assert denied.error.code == "tool.permission_denied"
            assert broker.requests == []

            privileged = RegistryToolExecutor(registry, granted_permissions=["command.execute"])
            invalid = await privileged.execute(
                ToolCallRequest(id="call-2", name=tool.spec.name, arguments={"argv": []}),
                tool.spec,
            )
            assert invalid.status == "error"
            assert invalid.error is not None
            assert invalid.error.code == "tool.invalid_arguments"
            assert broker.requests == []

            allowed = await privileged.execute(
                ToolCallRequest(
                    id="call-3",
                    name=tool.spec.name,
                    arguments={"argv": ["echo", "hi"], "timeoutSeconds": 10},
                ),
                tool.spec,
            )
            assert allowed.status == "ok"
            assert isinstance(allowed.output, str)
            payload = json.loads(allowed.output)
            assert payload == {
                "exitCode": 0,
                "stdout": "hello",
                "stderr": "",
                "timedOut": False,
                "truncated": False,
            }
            assert len(broker.requests) == 1

    asyncio.run(run())


def test_sandboxed_command_tools_requires_bound_socket(tmp_path: Path) -> None:
    missing = tmp_path / "missing.sock"
    assert sandboxed_command_tools(str(missing)) == []
    regular = tmp_path / "regular-file"
    regular.write_text("not a socket")
    assert sandboxed_command_tools(str(regular)) == []

    socket_path = tmp_path / "exec.sock"
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        server.bind(str(socket_path))
        tools = sandboxed_command_tools(str(socket_path))
        assert len(tools) == 1
        assert "command.execute" in tools[0].spec.required_permissions
    finally:
        server.close()
