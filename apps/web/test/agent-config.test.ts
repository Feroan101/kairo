import { describe, expect, it } from "vitest";
import {
  buildAgentConfigurationInput,
  computeGrantedPermissions,
  modelToolIssues,
  readToolPermissions,
  removeToolPermission,
  setToolAllowed,
  type ToolPermissionEntry,
  upsertToolPermission,
} from "../src/lib/agent-config";

const CONNECTION_ID = "44444444-4444-4444-8444-444444444441";

const ALLOWED_CONFIGURATION_KEYS = [
  "modelProvider",
  "model",
  "harnessVersion",
  "providerConnectionId",
  "systemInstructions",
  "modelSettings",
  "tools",
  "grantedPermissions",
  "executionPolicy",
  "memoryScope",
].sort();

describe("tool permission rules", () => {
  it("grants permissions for allowed tools and revokes exclusive permissions when disabled", () => {
    const tools: ToolPermissionEntry[] = [
      { name: "run_command", allowed: true, permissions: ["command.execute"] },
      { name: "fs.read", allowed: false, permissions: ["filesystem.read"] },
    ];
    const granted = computeGrantedPermissions(tools, [
      "command.execute",
      "filesystem.read",
      "memory.read",
    ]);
    expect(granted).toEqual(["memory.read", "command.execute"]);

    const enabledFs = setToolAllowed(tools, "fs.read", true, ["filesystem.read"]);
    expect(computeGrantedPermissions(enabledFs, granted)).toEqual([
      "memory.read",
      "command.execute",
      "filesystem.read",
    ]);

    const shared = setToolAllowed(enabledFs, "run_command", true, [
      "command.execute",
      "filesystem.read",
    ]);
    const disabledCommand = setToolAllowed(shared, "run_command", false);
    expect(computeGrantedPermissions(disabledCommand, ["filesystem.read"])).toEqual([
      "filesystem.read",
    ]);
  });

  it("validates and deduplicates tool rules without mutating input", () => {
    const initial: ToolPermissionEntry[] = [
      { name: "run_command", allowed: true, permissions: ["command.execute"] },
    ];
    const copy = structuredClone(initial);
    expect(() =>
      upsertToolPermission(initial, { name: "1bad", allowed: true, permissions: [] }),
    ).toThrow(/letter/);
    expect(() =>
      upsertToolPermission(initial, {
        name: "custom_tool",
        allowed: true,
        permissions: ["Command Execute"],
      }),
    ).toThrow(/Invalid permission/);
    expect(initial).toEqual(copy);

    const updated = upsertToolPermission(initial, {
      name: "custom_tool",
      allowed: true,
      permissions: ["memory.read", "memory.read"],
    });
    expect(updated).toHaveLength(2);
    expect(updated[1]).toEqual({
      name: "custom_tool",
      allowed: true,
      permissions: ["memory.read"],
    });
    expect(removeToolPermission(updated, "custom_tool")).toHaveLength(1);
    expect(updated).toHaveLength(2);

    expect(setToolAllowed(initial, "run_command", false)).toEqual([
      { name: "run_command", allowed: false, permissions: ["command.execute"] },
    ]);
    expect(initial[0]?.allowed).toBe(true);
  });

  it("reads legacy or partial tool configuration safely", () => {
    expect(readToolPermissions({})).toEqual([]);
    expect(
      readToolPermissions({
        tools: [
          {
            name: "run_command",
            allowed: true,
            permissions: ["command.execute", "command.execute"],
          },
          { name: "run_command", allowed: false, permissions: [] },
          { bad: true },
        ],
      }),
    ).toEqual([{ name: "run_command", allowed: true, permissions: ["command.execute"] }]);
  });
});

describe("buildAgentConfigurationInput", () => {
  it("produces a strict AgentConfigurationInput payload and preserves the permission invariant", () => {
    const configuration = buildAgentConfigurationInput({
      base: {
        harnessVersion: "0.1.0",
        memoryScope: "project",
        capabilities: ["tool-calls"],
        extraUnknown: "drop-me",
        systemInstructions: "Keep responses concise.",
        modelSettings: { temperature: 0.4, maxTokens: 8192, streamResponses: true, unknown: 1 },
        executionPolicy: {
          maxIterations: 12,
          maxModelRequests: 10,
          maxToolCalls: 20,
          timeoutSeconds: 600,
        },
      },
      modelProvider: "openai",
      model: "gpt-4.1-mini",
      providerConnectionId: CONNECTION_ID,
      tools: [{ name: "run_command", allowed: true, permissions: ["command.execute"] }],
      grantedPermissions: ["memory.read"],
      modelSettings: { streamResponses: true },
      executionPolicy: { maxToolCalls: 20 },
    });

    expect(Object.keys(configuration).sort()).toEqual(ALLOWED_CONFIGURATION_KEYS);
    expect(configuration.providerConnectionId).toBe(CONNECTION_ID);
    expect(configuration.memoryScope).toBe("private");
    expect(configuration.systemInstructions).toBe("Keep responses concise.");
    expect(configuration.grantedPermissions).toEqual(["memory.read", "command.execute"]);
    expect(configuration.modelSettings).toEqual({
      temperature: 0.4,
      maxTokens: 8192,
      timeoutSeconds: 30,
      streamResponses: true,
    });
    expect(configuration.executionPolicy).toEqual({
      maxIterations: 12,
      maxModelRequests: 10,
      maxToolCalls: 20,
      timeoutSeconds: 600,
    });

    const tools = configuration.tools as ToolPermissionEntry[];
    const granted = configuration.grantedPermissions as string[];
    for (const tool of tools) {
      if (tool.allowed) {
        for (const permission of tool.permissions) {
          expect(granted).toContain(permission);
        }
      }
    }
  });

  it("omits empty providerConnectionId and rejects invalid provider or model identifiers", () => {
    const configuration = buildAgentConfigurationInput({
      modelProvider: "ollama",
      model: "qwen2.5-coder:7b",
      providerConnectionId: "",
      tools: [],
      memoryScope: "organization",
    });
    expect("providerConnectionId" in configuration).toBe(false);
    expect(configuration.memoryScope).toBe("organization");
    expect(configuration.grantedPermissions).toEqual([]);

    expect(() =>
      buildAgentConfigurationInput({
        modelProvider: "OpenAI",
        model: "gpt-4.1",
        tools: [],
      }),
    ).toThrow(/Provider/);
    expect(() =>
      buildAgentConfigurationInput({
        modelProvider: "openai",
        model: "model with spaces",
        tools: [],
      }),
    ).toThrow(/model identifier/);
  });
});

describe("modelToolIssues", () => {
  it("flags tool and streaming capability mismatches for connection-validated models", () => {
    expect(
      modelToolIssues(
        { streaming: false, toolCalls: false },
        [{ name: "run_command", allowed: true, permissions: ["command.execute"] }],
        { streamResponses: true },
      ),
    ).toHaveLength(2);

    expect(
      modelToolIssues(
        { streaming: true, toolCalls: false },
        [{ name: "run_command", allowed: false, permissions: ["command.execute"] }],
        { streamResponses: true },
      ),
    ).toEqual([]);

    expect(modelToolIssues(undefined, [], { streamResponses: true })).toEqual([]);
  });
});
