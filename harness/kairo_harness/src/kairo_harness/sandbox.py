from __future__ import annotations

import asyncio
import contextlib
import json
import os
import uuid
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from kairo_harness.domain import ToolSpec
from kairo_harness.errors import ToolExecutionError
from kairo_harness.tools import Tool

DEFAULT_SANDBOX_SOCKET = "/kairo-ipc/exec.sock"
SANDBOX_SOCKET_ENV_VAR = "KAIRO_EXEC_SOCKET"
SANDBOX_WORKSPACE = "/workspace"
MAX_RESPONSE_LINE_BYTES = 8 * 1024 * 1024
MAX_INNER_TIMEOUT_SECONDS = 120

_BROKER_ERROR_CODES: dict[str, tuple[str, str, bool]] = {
    "INVALID_REQUEST": ("sandbox.invalid_request", "Sandbox command request was rejected", False),
    "BROKER_BUSY": ("sandbox.busy", "Sandbox command capacity is busy", True),
    "BROKER_STOPPING": ("sandbox.stopping", "Sandbox executor is shutting down", True),
    "BROKER_UNAVAILABLE": ("sandbox.unavailable", "Sandbox executor is unavailable", True),
    "CONTAINER_NOT_READY": (
        "sandbox.unavailable",
        "Sandbox container is not ready for commands",
        False,
    ),
    "EXEC_FAILED": ("sandbox.exec_failed", "Sandbox command execution failed", False),
}


class SandboxExecError(ToolExecutionError):
    default_code = "sandbox.exec_failed"
    default_retryable = False


class SandboxExecResult(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    schema_version: str = Field(validation_alias="schemaVersion")
    request_id: str = Field(validation_alias="requestId")
    ok: bool
    exit_code: int | None = Field(validation_alias="exitCode")
    stdout: str
    stderr: str
    timed_out: bool = Field(validation_alias="timedOut")
    truncated: bool


class SandboxedCommandRunner:
    def __init__(
        self,
        socket_path: str | None = None,
        *,
        grace_seconds: float = 15.0,
    ) -> None:
        self.socket_path = (
            socket_path or os.environ.get(SANDBOX_SOCKET_ENV_VAR) or DEFAULT_SANDBOX_SOCKET
        )
        self.grace_seconds = grace_seconds

    async def run(
        self,
        argv: list[str] | tuple[str, ...],
        *,
        cwd: str = SANDBOX_WORKSPACE,
        timeout_seconds: int = 60,
        request_id: str | None = None,
    ) -> SandboxExecResult:
        command = list(argv)
        if (
            not command
            or len(command) > 128
            or any(not isinstance(item, str) or not item or "\0" in item for item in command)
        ):
            raise SandboxExecError(
                "Sandbox command arguments are invalid",
                code="sandbox.invalid_arguments",
            )
        if isinstance(timeout_seconds, bool) or not 1 <= timeout_seconds <= 600:
            raise SandboxExecError(
                "Sandbox command timeout is out of range",
                code="sandbox.invalid_arguments",
            )

        identifier = request_id or str(uuid.uuid4())
        payload = {
            "schemaVersion": "1.0.0",
            "requestId": identifier,
            "argv": command,
            "cwd": cwd,
            "timeoutSeconds": timeout_seconds,
        }
        encoded = (json.dumps(payload, separators=(",", ":")) + "\n").encode("utf-8")

        writer: asyncio.StreamWriter | None = None
        try:
            async with asyncio.timeout(timeout_seconds + self.grace_seconds):
                try:
                    reader, writer = await asyncio.open_unix_connection(
                        self.socket_path,
                        limit=MAX_RESPONSE_LINE_BYTES,
                    )
                except OSError as error:
                    raise SandboxExecError(
                        "Sandbox executor socket is unavailable",
                        code="sandbox.unavailable",
                        retryable=True,
                    ) from error

                writer.write(encoded)
                await writer.drain()
                try:
                    line = await reader.readuntil(b"\n")
                except (asyncio.LimitOverrunError, ValueError) as error:
                    raise SandboxExecError(
                        "Sandbox executor response exceeded size limits",
                        code="sandbox.protocol_error",
                    ) from error
                except asyncio.IncompleteReadError as error:
                    raise SandboxExecError(
                        "Sandbox executor closed the connection without a response",
                        code="sandbox.protocol_error",
                    ) from error
        except TimeoutError as error:
            raise SandboxExecError(
                "Timed out waiting for the sandbox executor",
                code="sandbox.timeout",
                retryable=True,
            ) from error
        finally:
            if writer is not None:
                with contextlib.suppress(OSError, asyncio.CancelledError):
                    writer.close()
                    await writer.wait_closed()

        try:
            decoded: Any = json.loads(line.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise SandboxExecError(
                "Sandbox executor returned invalid JSON",
                code="sandbox.protocol_error",
            ) from error

        if not isinstance(decoded, dict) or decoded.get("schemaVersion") != "1.0.0":
            raise SandboxExecError(
                "Sandbox executor returned an invalid protocol response",
                code="sandbox.protocol_error",
            )
        if decoded.get("requestId") != identifier:
            raise SandboxExecError(
                "Sandbox executor response did not match the request",
                code="sandbox.protocol_error",
            )

        if decoded.get("ok") is not True:
            error = decoded.get("error")
            broker_code = error.get("code") if isinstance(error, dict) else None
            mapped = _BROKER_ERROR_CODES.get(broker_code) if isinstance(broker_code, str) else None
            if mapped is None:
                raise SandboxExecError(
                    "Sandbox command execution failed",
                    code="sandbox.exec_failed",
                )
            code, message, retryable = mapped
            raise SandboxExecError(
                message,
                code=code,
                retryable=retryable,
                details={"brokerCode": str(broker_code)},
            )

        try:
            return SandboxExecResult.model_validate(decoded)
        except ValidationError as error:
            raise SandboxExecError(
                "Sandbox executor result did not match the expected schema",
                code="sandbox.protocol_error",
            ) from error


def sandboxed_command_tool(
    runner: SandboxedCommandRunner | None = None,
    *,
    name: str = "run_command",
) -> Tool:
    active_runner = runner or SandboxedCommandRunner()
    spec = ToolSpec(
        name=name,
        description=(
            "Execute a command in the isolated sandbox as an unprivileged tool user. "
            "Only commands under /workspace run; environment and user cannot be overridden."
        ),
        input_schema={
            "type": "object",
            "additionalProperties": False,
            "required": ["argv"],
            "properties": {
                "argv": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 64,
                    "items": {"type": "string", "minLength": 1, "maxLength": 8192},
                },
                "cwd": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 4096,
                },
                "timeoutSeconds": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": MAX_INNER_TIMEOUT_SECONDS,
                },
            },
        },
        allowed=True,
        required_permissions=frozenset({"command.execute"}),
        timeout_seconds=MAX_INNER_TIMEOUT_SECONDS + 15.0,
    )

    async def handler(arguments: dict[str, Any]) -> str:
        raw_argv = arguments.get("argv")
        if not isinstance(raw_argv, list) or not all(isinstance(item, str) for item in raw_argv):
            raise SandboxExecError(
                "Command arguments must be a list of strings",
                code="sandbox.invalid_arguments",
            )
        raw_cwd = arguments.get("cwd", SANDBOX_WORKSPACE)
        raw_timeout = arguments.get("timeoutSeconds", 60)
        if (
            not isinstance(raw_cwd, str)
            or isinstance(raw_timeout, bool)
            or not isinstance(raw_timeout, int)
        ):
            raise SandboxExecError(
                "Command options are invalid",
                code="sandbox.invalid_arguments",
            )
        result = await active_runner.run(
            raw_argv,
            cwd=raw_cwd,
            timeout_seconds=raw_timeout,
        )
        return json.dumps(
            {
                "exitCode": result.exit_code,
                "stdout": result.stdout,
                "stderr": result.stderr,
                "timedOut": result.timed_out,
                "truncated": result.truncated,
            },
            sort_keys=True,
        )

    return Tool(spec=spec, handler=handler)


def sandboxed_command_tools(socket_path: str | None = None) -> list[Tool]:
    resolved = socket_path or os.environ.get(SANDBOX_SOCKET_ENV_VAR) or DEFAULT_SANDBOX_SOCKET
    if not Path(resolved).is_socket():
        return []
    return [sandboxed_command_tool(SandboxedCommandRunner(resolved))]
