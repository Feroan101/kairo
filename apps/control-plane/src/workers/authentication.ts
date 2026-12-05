import type { FastifyRequest } from "fastify";
import type { Database } from "../db/client.ts";
import { forbidden, unauthorized } from "../errors.ts";
import { recordAuditEvent } from "../identity/service.ts";
import { hashWorkerToken, isValidWorkerToken } from "./credentials.ts";
import { findWorkerByTokenHash } from "./service.ts";

export interface WorkerIdentity {
  id: string;
  organizationId: string;
  name: string;
}

declare module "fastify" {
  interface FastifyRequest {
    worker?: WorkerIdentity;
  }
}

export function createWorkerAuthenticationHook(database: Database) {
  return async (request: FastifyRequest): Promise<void> => {
    const header = request.headers.authorization;
    const match = header?.match(/^Bearer (\S+)$/);
    const token = match?.[1];

    if (!token || !isValidWorkerToken(token)) {
      await recordAuditEvent(database, {
        action: "worker.auth_denied",
        actorUserId: null,
        targetType: "worker",
      });
      throw unauthorized("Invalid worker credential");
    }

    const worker = await findWorkerByTokenHash(database, hashWorkerToken(token));
    if (!worker) {
      await recordAuditEvent(database, {
        action: "worker.auth_denied",
        actorUserId: null,
        targetType: "worker",
      });
      throw unauthorized("Invalid worker credential");
    }

    if (worker.status === "disabled") {
      await recordAuditEvent(database, {
        action: "worker.auth_denied",
        actorUserId: null,
        organizationId: worker.organizationId,
        targetType: "worker",
        targetId: worker.id,
      });
      throw forbidden("Worker is disabled");
    }

    request.worker = {
      id: worker.id,
      organizationId: worker.organizationId,
      name: worker.name,
    };
  };
}

export function getWorkerIdentity(request: FastifyRequest): WorkerIdentity {
  if (!request.worker) {
    throw unauthorized("Worker authentication required");
  }
  return request.worker;
}
