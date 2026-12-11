import type { WorkerCapabilities, WorkerHealthReported } from "@kairo/contracts";
import { and, eq, isNull, lt, ne, or } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { workers } from "../db/schema.ts";
import { conflict, HttpError } from "../errors.ts";
import { recordAuditEvent } from "../identity/service.ts";
import { createWorkerToken } from "./credentials.ts";

export type WorkerRow = typeof workers.$inferSelect;
export type WorkerStatus = WorkerRow["status"];
export type WorkerHealth = WorkerRow["health"];

export interface WorkerSummary {
  id: string;
  organizationId: string;
  name: string;
  status: WorkerStatus;
  health: WorkerHealth;
  capabilities: WorkerCapabilities;
  activeExecutions: number;
  lastHeartbeatAt: Date | null;
  connectedAt: Date | null;
  disconnectedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function publicWorker(worker: WorkerRow): WorkerSummary {
  return {
    id: worker.id,
    organizationId: worker.organizationId,
    name: worker.name,
    status: worker.status,
    health: worker.health,
    capabilities: worker.capabilities,
    activeExecutions: worker.activeExecutions,
    lastHeartbeatAt: worker.lastHeartbeatAt,
    connectedAt: worker.connectedAt,
    disconnectedAt: worker.disconnectedAt,
    createdAt: worker.createdAt,
    updatedAt: worker.updatedAt,
  };
}

export async function createWorker(
  database: Database,
  input: {
    organizationId: string;
    actorUserId: string;
    name: string;
    capabilities?: WorkerCapabilities | undefined;
  },
): Promise<{ worker: WorkerSummary; token: string }> {
  const name = input.name.trim();
  if (!name) {
    throw new HttpError(400, "VALIDATION_ERROR", "Worker name is required");
  }

  const credential = createWorkerToken();
  const [created] = await database.db
    .insert(workers)
    .values({
      organizationId: input.organizationId,
      name,
      tokenHash: credential.tokenHash,
      capabilities: input.capabilities ?? {},
      createdByUserId: input.actorUserId,
    })
    .onConflictDoNothing({ target: [workers.organizationId, workers.name] })
    .returning();

  if (!created) {
    throw conflict("A worker with that name already exists");
  }

  await recordAuditEvent(database, {
    action: "worker.registered",
    actorUserId: input.actorUserId,
    organizationId: input.organizationId,
    targetType: "worker",
    targetId: created.id,
  });

  return { worker: publicWorker(created), token: credential.token };
}

export async function listWorkers(
  database: Database,
  organizationId: string,
): Promise<WorkerSummary[]> {
  const rows = await database.db
    .select()
    .from(workers)
    .where(eq(workers.organizationId, organizationId))
    .orderBy(workers.name);

  return rows.map(publicWorker);
}

export async function getWorker(
  database: Database,
  organizationId: string,
  workerId: string,
): Promise<WorkerSummary | undefined> {
  const [worker] = await database.db
    .select()
    .from(workers)
    .where(and(eq(workers.id, workerId), eq(workers.organizationId, organizationId)))
    .limit(1);

  return worker ? publicWorker(worker) : undefined;
}

export async function findWorkerByTokenHash(
  database: Database,
  tokenHash: string,
): Promise<WorkerRow | undefined> {
  const [worker] = await database.db
    .select()
    .from(workers)
    .where(eq(workers.tokenHash, tokenHash))
    .limit(1);

  return worker;
}

export async function setWorkerEnabled(
  database: Database,
  input: {
    organizationId: string;
    workerId: string;
    actorUserId: string;
    enabled: boolean;
  },
): Promise<WorkerSummary | undefined> {
  const updated = await database.db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(workers)
      .where(and(eq(workers.id, input.workerId), eq(workers.organizationId, input.organizationId)))
      .for("update")
      .limit(1);
    if (!current) {
      return undefined;
    }

    const [row] = await tx
      .update(workers)
      .set(
        input.enabled
          ? {
              status: current.status === "disabled" ? "offline" : current.status,
              ...(current.status === "disabled" ? { health: "unknown", activeExecutions: 0 } : {}),
            }
          : {
              status: "disabled",
              connectionId: null,
              health: "unknown",
              activeExecutions: 0,
              disconnectedAt: new Date(),
            },
      )
      .where(and(eq(workers.id, input.workerId), eq(workers.organizationId, input.organizationId)))
      .returning();

    return row;
  });
  if (!updated) {
    return undefined;
  }

  await recordAuditEvent(database, {
    action: input.enabled ? "worker.enabled" : "worker.disabled",
    actorUserId: input.actorUserId,
    organizationId: input.organizationId,
    targetType: "worker",
    targetId: updated.id,
  });

  return publicWorker(updated);
}

export async function rotateWorkerCredential(
  database: Database,
  input: {
    organizationId: string;
    workerId: string;
    actorUserId: string;
  },
): Promise<{ worker: WorkerSummary; token: string } | undefined> {
  const credential = createWorkerToken();
  const updated = await database.db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(workers)
      .where(and(eq(workers.id, input.workerId), eq(workers.organizationId, input.organizationId)))
      .for("update")
      .limit(1);
    if (!current) {
      return undefined;
    }

    const online = current.status === "online";
    const [row] = await tx
      .update(workers)
      .set({
        tokenHash: credential.tokenHash,
        connectionId: null,
        health: "unknown",
        activeExecutions: 0,
        ...(online ? { status: "offline" as const, disconnectedAt: new Date() } : {}),
      })
      .where(and(eq(workers.id, input.workerId), eq(workers.organizationId, input.organizationId)))
      .returning();

    return row;
  });
  if (!updated) {
    return undefined;
  }

  await recordAuditEvent(database, {
    action: "worker.credential_rotated",
    actorUserId: input.actorUserId,
    organizationId: input.organizationId,
    targetType: "worker",
    targetId: updated.id,
  });

  return { worker: publicWorker(updated), token: credential.token };
}

export async function markWorkerConnected(
  database: Database,
  input: {
    workerId: string;
    connectionId: string;
    tokenHash: string;
    now?: Date;
  },
): Promise<boolean> {
  const now = input.now ?? new Date();
  const updated = await database.db
    .update(workers)
    .set({
      status: "online",
      health: "unknown",
      activeExecutions: 0,
      connectionId: input.connectionId,
      lastHeartbeatAt: now,
      connectedAt: now,
      disconnectedAt: null,
    })
    .where(
      and(
        eq(workers.id, input.workerId),
        eq(workers.tokenHash, input.tokenHash),
        ne(workers.status, "disabled"),
      ),
    )
    .returning({ id: workers.id });

  return updated.length > 0;
}

export async function markWorkerHeartbeat(
  database: Database,
  input: {
    workerId: string;
    connectionId: string;
    health: WorkerHealthReported;
    activeExecutions: number;
    capabilities?: WorkerCapabilities | undefined;
    now?: Date;
  },
): Promise<boolean> {
  const updated = await database.db
    .update(workers)
    .set({
      status: "online",
      health: input.health,
      activeExecutions: input.activeExecutions,
      lastHeartbeatAt: input.now ?? new Date(),
      ...(input.capabilities ? { capabilities: input.capabilities } : {}),
    })
    .where(
      and(
        eq(workers.id, input.workerId),
        eq(workers.status, "online"),
        eq(workers.connectionId, input.connectionId),
      ),
    )
    .returning({ id: workers.id });

  return updated.length > 0;
}

export async function markWorkerDisconnected(
  database: Database,
  input: {
    workerId: string;
    connectionId: string;
    now?: Date;
  },
): Promise<boolean> {
  const updated = await database.db
    .update(workers)
    .set({
      status: "offline",
      health: "unknown",
      activeExecutions: 0,
      connectionId: null,
      disconnectedAt: input.now ?? new Date(),
    })
    .where(
      and(
        eq(workers.id, input.workerId),
        eq(workers.status, "online"),
        eq(workers.connectionId, input.connectionId),
      ),
    )
    .returning({ id: workers.id });

  return updated.length > 0;
}

export async function markStaleWorkersOffline(
  database: Database,
  input: {
    timeoutMs: number;
    now?: Date;
  },
): Promise<Array<{ id: string; organizationId: string }>> {
  const now = input.now ?? new Date();
  const cutoff = new Date(now.getTime() - input.timeoutMs);
  return database.db
    .update(workers)
    .set({
      status: "offline",
      health: "unknown",
      activeExecutions: 0,
      connectionId: null,
      disconnectedAt: now,
    })
    .where(
      and(
        eq(workers.status, "online"),
        or(
          isNull(workers.connectionId),
          isNull(workers.lastHeartbeatAt),
          lt(workers.lastHeartbeatAt, cutoff),
        ),
      ),
    )
    .returning({ id: workers.id, organizationId: workers.organizationId });
}
