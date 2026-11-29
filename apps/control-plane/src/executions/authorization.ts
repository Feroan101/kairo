import { and, eq } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { executions } from "../db/schema.ts";
import { forbidden, notFound } from "../errors.ts";
import { hasRequiredRole, type OrganizationRole } from "../identity/roles.ts";
import { getOrganizationForUser } from "../identity/service.ts";

export interface ExecutionAccess {
  execution: typeof executions.$inferSelect;
  role: OrganizationRole;
  canCancel: boolean;
}

export async function getExecutionAccess(
  database: Database,
  userId: string,
  organizationId: string,
  executionId: string,
): Promise<ExecutionAccess | undefined> {
  const membership = await getOrganizationForUser(database, userId, organizationId);
  if (!membership) {
    return undefined;
  }

  const [execution] = await database.db
    .select()
    .from(executions)
    .where(and(eq(executions.id, executionId), eq(executions.organizationId, organizationId)))
    .limit(1);
  if (!execution) {
    return undefined;
  }

  return {
    execution,
    role: membership.role,
    canCancel: hasRequiredRole(membership.role, "admin") || execution.requestedByUserId === userId,
  };
}

export async function assertExecutionCancellationAccess(
  database: Database,
  userId: string,
  organizationId: string,
  executionId: string,
): Promise<ExecutionAccess> {
  const access = await getExecutionAccess(database, userId, organizationId, executionId);
  if (!access) {
    throw notFound("Execution not found");
  }
  if (!access.canCancel) {
    throw forbidden(
      "Only the requester or an organization administrator can cancel this execution",
    );
  }
  return access;
}
