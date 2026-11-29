import type { Database } from "../db/client.ts";
import { forbidden, notFound } from "../errors.ts";
import { hasRequiredRole } from "../identity/roles.ts";
import { getOrganizationForUser } from "../identity/service.ts";

export async function assertProviderReadAccess(
  database: Database,
  userId: string,
  organizationId: string,
): Promise<void> {
  const membership = await getOrganizationForUser(database, userId, organizationId);
  if (!membership) {
    throw notFound("Provider connection not found");
  }
}

export async function assertProviderManagementAccess(
  database: Database,
  userId: string,
  organizationId: string,
): Promise<void> {
  const membership = await getOrganizationForUser(database, userId, organizationId);
  if (!membership) {
    throw notFound("Provider connection not found");
  }
  if (!hasRequiredRole(membership.role, "admin")) {
    throw forbidden("Only organization administrators can manage provider connections");
  }
}
