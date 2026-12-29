import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { FastifyRequest } from "fastify";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import type { Database } from "../src/db/client.ts";
import { auditEvents, organizations, users, workers } from "../src/db/schema.ts";
import { createWorkerAuthenticationHook } from "../src/workers/authentication.ts";
import { hashWorkerToken } from "../src/workers/credentials.ts";
import {
  createWorker,
  getWorker,
  markStaleWorkersOffline,
  markWorkerConnected,
  markWorkerDisconnected,
  markWorkerHeartbeat,
  rotateWorkerCredential,
  setWorkerEnabled,
} from "../src/workers/service.ts";
import { createTestDatabase } from "./helpers/database.ts";

async function seedActors(database: Database): Promise<{ organizationId: string; userId: string }> {
  const [user] = await database.db
    .insert(users)
    .values({ email: `worker-state-${randomUUID()}@example.com` })
    .returning({ id: users.id });
  const [organization] = await database.db
    .insert(organizations)
    .values({ name: `worker-state-${randomUUID()}` })
    .returning({ id: organizations.id });
  if (!user || !organization) {
    throw new Error("Failed to seed worker state actors");
  }
  return { organizationId: organization.id, userId: user.id };
}

async function readWorker(database: Database, organizationId: string, workerId: string) {
  const worker = await getWorker(database, organizationId, workerId);
  if (!worker) {
    throw new Error("Worker not found");
  }
  return worker;
}

async function waitFor<T>(read: () => Promise<T>, predicate: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 6000;
  let value = await read();
  while (!predicate(value)) {
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for worker state");
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
    value = await read();
  }
  return value;
}

describe("worker connection state", () => {
  it("ignores a late disconnect from a replaced connection", async () => {
    const testDatabase = await createTestDatabase();
    try {
      const database = testDatabase.database;
      const { organizationId, userId } = await seedActors(database);
      const created = await createWorker(database, {
        organizationId,
        actorUserId: userId,
        name: "replacement-worker",
      });
      const tokenHash = hashWorkerToken(created.token);
      const firstConnection = randomUUID();
      const secondConnection = randomUUID();

      expect(
        await markWorkerConnected(database, {
          workerId: created.worker.id,
          connectionId: firstConnection,
          tokenHash,
        }),
      ).toBe(true);
      expect(
        await markWorkerConnected(database, {
          workerId: created.worker.id,
          connectionId: secondConnection,
          tokenHash,
        }),
      ).toBe(true);
      await database.db
        .update(workers)
        .set({ health: "degraded", activeExecutions: 3 })
        .where(eq(workers.id, created.worker.id));

      expect(
        await markWorkerDisconnected(database, {
          workerId: created.worker.id,
          connectionId: firstConnection,
        }),
      ).toBe(false);

      const online = await readWorker(database, organizationId, created.worker.id);
      expect(online).toMatchObject({
        status: "online",
        health: "degraded",
        activeExecutions: 3,
      });
      const [row] = await database.db
        .select()
        .from(workers)
        .where(eq(workers.id, created.worker.id));
      expect(row?.connectionId).toBe(secondConnection);

      expect(
        await markWorkerDisconnected(database, {
          workerId: created.worker.id,
          connectionId: secondConnection,
        }),
      ).toBe(true);
      const offline = await readWorker(database, organizationId, created.worker.id);
      expect(offline).toMatchObject({
        status: "offline",
        health: "unknown",
        activeExecutions: 0,
        disconnectedAt: expect.any(Date),
      });
      const [offlineRow] = await database.db
        .select()
        .from(workers)
        .where(eq(workers.id, created.worker.id));
      expect(offlineRow?.connectionId).toBeNull();
    } finally {
      await testDatabase.dispose();
    }
  });

  it("reconciles stale and orphaned online workers without touching fresh heartbeats", async () => {
    const testDatabase = await createTestDatabase();
    try {
      const database = testDatabase.database;
      const { organizationId, userId } = await seedActors(database);
      const stale = await createWorker(database, {
        organizationId,
        actorUserId: userId,
        name: "stale-worker",
      });
      const fresh = await createWorker(database, {
        organizationId,
        actorUserId: userId,
        name: "fresh-worker",
      });
      const orphaned = await createWorker(database, {
        organizationId,
        actorUserId: userId,
        name: "orphaned-worker",
      });

      for (const worker of [stale, fresh, orphaned]) {
        expect(
          await markWorkerConnected(database, {
            workerId: worker.worker.id,
            connectionId: randomUUID(),
            tokenHash: hashWorkerToken(worker.token),
          }),
        ).toBe(true);
      }

      const now = new Date();
      await database.db
        .update(workers)
        .set({ lastHeartbeatAt: new Date(now.getTime() - 5 * 60_000) })
        .where(eq(workers.id, stale.worker.id));
      await database.db
        .update(workers)
        .set({ lastHeartbeatAt: now })
        .where(eq(workers.id, fresh.worker.id));
      await database.db
        .update(workers)
        .set({ lastHeartbeatAt: now, connectionId: null })
        .where(eq(workers.id, orphaned.worker.id));

      const reconciled = await markStaleWorkersOffline(database, {
        timeoutMs: 60_000,
        now,
      });
      expect(reconciled.map((worker) => worker.id).sort()).toEqual(
        [stale.worker.id, orphaned.worker.id].sort(),
      );

      const staleAfter = await readWorker(database, organizationId, stale.worker.id);
      expect(staleAfter).toMatchObject({
        status: "offline",
        health: "unknown",
        activeExecutions: 0,
      });
      const orphanedAfter = await readWorker(database, organizationId, orphaned.worker.id);
      expect(orphanedAfter.status).toBe("offline");
      const freshAfter = await readWorker(database, organizationId, fresh.worker.id);
      expect(freshAfter.status).toBe("online");
    } finally {
      await testDatabase.dispose();
    }
  });

  it("rejects connection establishment after credential rotation", async () => {
    const testDatabase = await createTestDatabase();
    try {
      const database = testDatabase.database;
      const { organizationId, userId } = await seedActors(database);
      const created = await createWorker(database, {
        organizationId,
        actorUserId: userId,
        name: "rotated-worker",
      });
      const oldTokenHash = hashWorkerToken(created.token);

      const rotated = await rotateWorkerCredential(database, {
        organizationId,
        workerId: created.worker.id,
        actorUserId: userId,
      });
      expect(rotated).toBeDefined();

      expect(
        await markWorkerConnected(database, {
          workerId: created.worker.id,
          connectionId: randomUUID(),
          tokenHash: oldTokenHash,
        }),
      ).toBe(false);

      const worker = await readWorker(database, organizationId, created.worker.id);
      expect(worker).toMatchObject({ status: "pending", health: "unknown", activeExecutions: 0 });
    } finally {
      await testDatabase.dispose();
    }
  });

  it("clears health and active executions when a worker is disabled", async () => {
    const testDatabase = await createTestDatabase();
    try {
      const database = testDatabase.database;
      const { organizationId, userId } = await seedActors(database);
      const created = await createWorker(database, {
        organizationId,
        actorUserId: userId,
        name: "disabled-worker",
      });
      const tokenHash = hashWorkerToken(created.token);
      const connectionId = randomUUID();

      expect(
        await markWorkerConnected(database, {
          workerId: created.worker.id,
          connectionId,
          tokenHash,
        }),
      ).toBe(true);
      expect(
        await markWorkerHeartbeat(database, {
          workerId: created.worker.id,
          connectionId,
          health: "degraded",
          activeExecutions: 2,
        }),
      ).toBe(true);

      await setWorkerEnabled(database, {
        organizationId,
        workerId: created.worker.id,
        actorUserId: userId,
        enabled: false,
      });

      const worker = await readWorker(database, organizationId, created.worker.id);
      expect(worker).toMatchObject({
        status: "disabled",
        health: "unknown",
        activeExecutions: 0,
      });
      expect(
        await markWorkerDisconnected(database, {
          workerId: created.worker.id,
          connectionId,
        }),
      ).toBe(false);
    } finally {
      await testDatabase.dispose();
    }
  });

  it("throttles repeated denied authentication audit events by source", async () => {
    const testDatabase = await createTestDatabase();
    try {
      const database = testDatabase.database;
      const hook = createWorkerAuthenticationHook(database);
      const request = {
        headers: { authorization: "Bearer not-a-valid-token" },
        ip: "192.0.2.10",
      } as unknown as FastifyRequest;

      for (let attempt = 0; attempt < 5; attempt += 1) {
        await expect(hook(request)).rejects.toMatchObject({ statusCode: 401 });
      }

      const denied = await database.db
        .select()
        .from(auditEvents)
        .where(eq(auditEvents.action, "worker.auth_denied"));
      expect(denied).toHaveLength(1);
    } finally {
      await testDatabase.dispose();
    }
  });

  it("reconciles stale database rows during application startup", async () => {
    const testDatabase = await createTestDatabase();
    try {
      const database = testDatabase.database;
      const { organizationId, userId } = await seedActors(database);
      const stale = await createWorker(database, {
        organizationId,
        actorUserId: userId,
        name: "startup-stale-worker",
      });
      const fresh = await createWorker(database, {
        organizationId,
        actorUserId: userId,
        name: "startup-fresh-worker",
      });
      for (const worker of [stale, fresh]) {
        await markWorkerConnected(database, {
          workerId: worker.worker.id,
          connectionId: randomUUID(),
          tokenHash: hashWorkerToken(worker.token),
        });
      }
      await database.db
        .update(workers)
        .set({ lastHeartbeatAt: new Date(Date.now() - 60 * 60_000) })
        .where(eq(workers.id, stale.worker.id));
      await database.db
        .update(workers)
        .set({ lastHeartbeatAt: new Date() })
        .where(eq(workers.id, fresh.worker.id));

      const app = await createApp(database, {
        logger: false,
        serverConfig: {
          host: "127.0.0.1",
          port: 3000,
          sessionTtlSeconds: 3600,
          logLevel: "silent",
          webOrigin: "http://127.0.0.1:5173",
        },
      });
      try {
        await app.ready();
        const staleAfter = await waitFor(
          () => readWorker(database, organizationId, stale.worker.id),
          (worker) => worker.status === "offline",
        );
        expect(staleAfter).toMatchObject({ health: "unknown", activeExecutions: 0 });
        const freshAfter = await readWorker(database, organizationId, fresh.worker.id);
        expect(freshAfter.status).toBe("online");
      } finally {
        await app.close();
      }
    } finally {
      await testDatabase.dispose();
    }
  });
});
