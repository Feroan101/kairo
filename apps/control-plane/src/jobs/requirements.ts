import type { JobRequirements, WorkerCapabilities } from "@kairo/contracts";

export type { JobRequirements } from "@kairo/contracts";
export { JobRequirementsSchema } from "@kairo/contracts";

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
