import type { QueryClient } from "@tanstack/react-query";

export function providersQueryKey(orgId: string) {
  return ["providers", orgId] as const;
}

export function providerModelsQueryKey(orgId: string, connectionId?: string) {
  return ["provider-models", orgId, connectionId] as const;
}

export async function invalidateDiscoveredModels(
  queryClient: Pick<QueryClient, "invalidateQueries">,
  orgId: string,
  providerId: string,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: providersQueryKey(orgId) }),
    queryClient.invalidateQueries({ queryKey: providerModelsQueryKey(orgId, providerId) }),
  ]);
}
