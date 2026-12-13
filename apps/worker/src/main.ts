import pino from "pino";
import { WorkerAgent } from "./agent.ts";
import { loadWorkerConfig } from "./config.ts";
import { ContainerManager } from "./container-manager.ts";
import { createRuntimeBackend } from "./runtime/index.ts";
import { WebSocketTransport } from "./transport.ts";
import { WorkspaceManager } from "./workspace.ts";

async function main(): Promise<void> {
  const config = loadWorkerConfig();
  const logger = pino({
    level: config.logLevel,
    redact: ["token", "*.token", "authorization", "*.authorization"],
  });

  const runtime = createRuntimeBackend(config);
  const workspace = new WorkspaceManager({
    root: config.workspaceRoot,
    containerUser: config.containerUser,
  });
  await workspace.initialize();

  let agent: WorkerAgent | undefined;
  const containers = new ContainerManager({
    backend: runtime,
    workspace,
    config,
    logger,
    onExit: (exit) => agent?.handleContainerExit(exit),
    onEvent: (jobId, event) => agent?.handleExecutionEvent(jobId, event),
  });
  const transport = new WebSocketTransport({
    url: config.controlPlaneUrl,
    token: config.workerToken,
    logger,
  });
  agent = new WorkerAgent({
    config,
    transport,
    runtime,
    containers,
    logger,
  });

  process.once("SIGINT", () => {
    void agent?.stop();
  });
  process.once("SIGTERM", () => {
    void agent?.stop();
  });

  try {
    await agent.start();
  } finally {
    await runtime.close();
  }
}

await main();
