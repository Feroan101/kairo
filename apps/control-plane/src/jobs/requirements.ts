import { type Static, Type } from "@sinclair/typebox";
import type { WorkerCapabilities } from "../workers/protocol.ts";

export const JobRequirementsSchema = Type.Object(
  {
    runtime: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
    labels: Type.Optional(
      Type.Record(
        Type.String({ pattern: "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$" }),
        Type.String({ maxLength: 256 }),
      ),
    ),
  },
  { additionalProperties: false, description: "Capabilities required to claim a job." },
);

export type JobRequirements = Static<typeof JobRequirementsSchema>;

export function jobRequirementsMatch(
  requirements: JobRequirements,
  capabilities: WorkerCapabilities,
): boolean {
  if (requirements.runtime && requirements.runtime !== capabilities.runtime) {
    return false;
  }

  const workerLabels = capabilities.labels ?? {};
  return Object.entries(requirements.labels ?? {}).every(
    ([key, value]) => workerLabels[key] === value,
  );
}
