import type { FastifyRequest } from "fastify";
import type { Database } from "../db/client.ts";
import { forbidden, unauthorized } from "../errors.ts";
import { recordAuditEvent } from "../identity/service.ts";
import { WorkerAuthAuditThrottle } from "./audit-throttle.ts";
import { hashWorkerToken, isValidWorkerToken } from "./credentials.ts";
import { findWorkerByTokenHash } from "./service.ts";

export interface WorkerIdentity {
  id: string;
  organizationId: string;
  name: string;
  tokenHash: string;
}

declare module "fastify" {
  interface FastifyRequest {
    worker?: WorkerIdentity;
  }
}

export function createWorkerAuthenticationHook(database: Database) {
  const auditThrottle = new WorkerAuthAuditThrottle();

  const recordDenied = async (
    request: FastifyRequest,
    reason: "malformed" | "unknown" | "disabled",
    worker?: { id: string; organizationId: string },
  ): Promise<void> => {
    if (!auditThrottle.shouldRecord(`${request.ip}:${reason}`)) {
      return;
    }
    await recordAuditEvent(database, {
      action: "worker.auth_denied",
      actorUserId: null,
      ...(worker ? { organizationId: worker.organizationId } : {}),
      targetType: "worker",
      ...(worker ? { targetId: worker.id } : {}),
    });
  };

  return async (request: FastifyRequest): Promise<void> => {
    const header = request.headers.authorization;
    const match = header?.match(/^Bearer (\S+)$/);
    const token = match?.[1];

    if (!token || !isValidWorkerToken(token)) {
      await recordDenied(request, "malformed");
      throw unauthorized("Invalid worker credential");
    }

    const tokenHash = hashWorkerToken(token);
    const worker = await findWorkerByTokenHash(database, tokenHash);
    if (!worker) {
      await recordDenied(request, "unknown");
      throw unauthorized("Invalid worker credential");
    }

    if (worker.status === "disabled") {
      await recordDenied(request, "disabled", worker);
      throw forbidden("Worker is disabled");
    }

    request.worker = {
      id: worker.id,
      organizationId: worker.organizationId,
      name: worker.name,
      tokenHash,
    };
  };
}

export function getWorkerIdentity(request: FastifyRequest): WorkerIdentity {
  if (!request.worker) {
    throw unauthorized("Worker authentication required");
  }
  return request.worker;
}
