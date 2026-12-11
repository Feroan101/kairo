import type { WorkerConfig } from "../config.ts";
import { DockerRuntime } from "./docker.ts";
import type { RuntimeBackend } from "./types.ts";

export function createRuntimeBackend(config: WorkerConfig): RuntimeBackend {
  return new DockerRuntime({ connection: config.runtime });
}

export * from "./errors.ts";
export * from "./types.ts";
