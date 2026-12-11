import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { WORKER_CLOSE_CODES } from "@kairo/contracts";
import type { Database } from "../db/client.ts";
import { notFound } from "../errors.ts";
import { createOrganizationRoleHook, getAuthenticationContext } from "../identity/authorization.ts";
import { ErrorResponseSchema, OrganizationIdParamsSchema } from "../identity/schemas.ts";
import { createWorkerAuthenticationHook, getWorkerIdentity } from "./authentication.ts";
import type { WorkerConnectionManager } from "./manager.ts";
import {
  CreateWorkerBodySchema,
  UpdateWorkerBodySchema,
  WorkerCredentialResponseSchema,
  WorkerListResponseSchema,
  WorkerParamsSchema,
  WorkerSchema,
} from "./schemas.ts";
import {
  createWorker,
  getWorker,
  listWorkers,
  rotateWorkerCredential,
  setWorkerEnabled,
  type WorkerSummary,
} from "./service.ts";

export interface WorkerRouteOptions {
  database: Database;
  manager: WorkerConnectionManager;
}

const errorResponses = {
  400: ErrorResponseSchema,
  401: ErrorResponseSchema,
  403: ErrorResponseSchema,
  404: ErrorResponseSchema,
  500: ErrorResponseSchema,
};

function workerResponse(worker: WorkerSummary) {
  return {
    ...worker,
    lastHeartbeatAt: worker.lastHeartbeatAt?.toISOString() ?? null,
    connectedAt: worker.connectedAt?.toISOString() ?? null,
    disconnectedAt: worker.disconnectedAt?.toISOString() ?? null,
    createdAt: worker.createdAt.toISOString(),
    updatedAt: worker.updatedAt.toISOString(),
  };
}

export const workerRoutes: FastifyPluginAsyncTypebox<WorkerRouteOptions> = async (app, options) => {
  const { database, manager } = options;

  app.get(
    "/v1/workers/connect",
    {
      websocket: true,
      config: { public: true },
      preValidation: createWorkerAuthenticationHook(database),
      schema: { hide: true },
    },
    (socket, request) => {
      manager.accept(socket, getWorkerIdentity(request));
    },
  );

  app.post(
    "/v1/organizations/:organizationId/workers",
    {
      preHandler: createOrganizationRoleHook(database, "admin"),
      schema: {
        tags: ["Workers"],
        summary: "Register a worker",
        operationId: "registerWorker",
        params: OrganizationIdParamsSchema,
        body: CreateWorkerBodySchema,
        response: {
          201: WorkerCredentialResponseSchema,
          ...errorResponses,
          409: ErrorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const context = getAuthenticationContext(request);
      const created = await createWorker(database, {
        organizationId: request.params.organizationId,
        actorUserId: context.userId,
        name: request.body.name,
        capabilities: request.body.capabilities,
      });
      return reply.code(201).send({
        worker: workerResponse(created.worker),
        token: created.token,
      });
    },
  );

  app.get(
    "/v1/organizations/:organizationId/workers",
    {
      preHandler: createOrganizationRoleHook(database, "member"),
      schema: {
        tags: ["Workers"],
        summary: "List workers",
        operationId: "listWorkers",
        params: OrganizationIdParamsSchema,
        response: { 200: WorkerListResponseSchema, ...errorResponses },
      },
    },
    async (request) => {
      const workers = await listWorkers(database, request.params.organizationId);
      return { workers: workers.map(workerResponse) };
    },
  );

  app.get(
    "/v1/organizations/:organizationId/workers/:workerId",
    {
      preHandler: createOrganizationRoleHook(database, "member"),
      schema: {
        tags: ["Workers"],
        summary: "Get a worker",
        operationId: "getWorker",
        params: WorkerParamsSchema,
        response: { 200: WorkerSchema, ...errorResponses },
      },
    },
    async (request) => {
      const worker = await getWorker(
        database,
        request.params.organizationId,
        request.params.workerId,
      );
      if (!worker) {
        throw notFound("Worker not found");
      }
      return workerResponse(worker);
    },
  );

  app.patch(
    "/v1/organizations/:organizationId/workers/:workerId",
    {
      preHandler: createOrganizationRoleHook(database, "admin"),
      schema: {
        tags: ["Workers"],
        summary: "Enable or disable a worker",
        operationId: "updateWorker",
        params: WorkerParamsSchema,
        body: UpdateWorkerBodySchema,
        response: { 200: WorkerSchema, ...errorResponses },
      },
    },
    async (request) => {
      const context = getAuthenticationContext(request);
      const activeConnectionId = manager.connectionId(request.params.workerId);
      const worker = await setWorkerEnabled(database, {
        organizationId: request.params.organizationId,
        workerId: request.params.workerId,
        actorUserId: context.userId,
        enabled: request.body.enabled,
      });
      if (!worker) {
        throw notFound("Worker not found");
      }
      if (!request.body.enabled && activeConnectionId) {
        manager.closeWorker(
          request.params.workerId,
          activeConnectionId,
          WORKER_CLOSE_CODES.unavailable,
          "worker disabled",
        );
      }
      return workerResponse(worker);
    },
  );

  app.post(
    "/v1/organizations/:organizationId/workers/:workerId/credential",
    {
      preHandler: createOrganizationRoleHook(database, "admin"),
      schema: {
        tags: ["Workers"],
        summary: "Rotate a worker credential",
        operationId: "rotateWorkerCredential",
        params: WorkerParamsSchema,
        response: { 200: WorkerCredentialResponseSchema, ...errorResponses },
      },
    },
    async (request) => {
      const context = getAuthenticationContext(request);
      const activeConnectionId = manager.connectionId(request.params.workerId);
      const rotated = await rotateWorkerCredential(database, {
        organizationId: request.params.organizationId,
        workerId: request.params.workerId,
        actorUserId: context.userId,
      });
      if (!rotated) {
        throw notFound("Worker not found");
      }

      if (activeConnectionId) {
        manager.closeWorker(
          request.params.workerId,
          activeConnectionId,
          WORKER_CLOSE_CODES.credentialRotated,
          "credential rotated",
        );
      }

      return {
        worker: workerResponse(rotated.worker),
        token: rotated.token,
      };
    },
  );
};
