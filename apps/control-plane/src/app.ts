import swagger from "@fastify/swagger";
import websocket from "@fastify/websocket";
import { Type } from "@sinclair/typebox";
import Fastify, { type FastifyInstance } from "fastify";
import { agentRoutes } from "./agents/routes.ts";
import { loadServerConfig, type ServerConfig } from "./config.ts";
import { checkDatabaseConnection, type Database } from "./db/client.ts";
import { registerErrorHandling } from "./errors.ts";
import { executionLiveRoutes } from "./executions/live.ts";
import { executionRoutes } from "./executions/routes.ts";
import { routingRoutes } from "./executions/routing-routes.ts";
import { authRoutes } from "./identity/auth-routes.ts";
import { createAuthenticationHook } from "./identity/authorization.ts";
import { organizationRoutes } from "./identity/organization-routes.ts";
import { ErrorResponseSchema } from "./identity/schemas.ts";
import { jobRoutes } from "./jobs/routes.ts";
import type { ProviderFetch } from "./providers/adapters.ts";
import { providerRoutes } from "./providers/routes.ts";
import { WorkerConnectionManager } from "./workers/manager.ts";
import { workerRoutes } from "./workers/routes.ts";

export interface AppOptions {
  serverConfig?: ServerConfig;
  logger?: boolean;
  providerFetch?: ProviderFetch;
  workerHeartbeatIntervalSeconds?: number;
  workerHeartbeatTimeoutSeconds?: number;
  workerStaleCheckIntervalMs?: number;
  jobLeaseDurationSeconds?: number;
  executionLivePollIntervalMs?: number;
  executionLiveHeartbeatIntervalMs?: number;
}

export async function createApp(
  database: Database,
  options: AppOptions = {},
): Promise<FastifyInstance> {
  const serverConfig = options.serverConfig ?? loadServerConfig();
  const app = Fastify({
    bodyLimit: 16 * 1024,
    ajv: { customOptions: { removeAdditional: false } },
    logger:
      options.logger === false
        ? false
        : {
            level: serverConfig.logLevel,
            redact: [
              "req.headers.authorization",
              "req.headers['sec-websocket-protocol']",
              "req.body.password",
              "req.body.credential",
              "res.headers.set-cookie",
            ],
          },
  });

  registerErrorHandling(app);
  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });

  app.addHook("onRequest", async (request, reply) => {
    const origin = request.headers.origin;
    if (origin && origin === serverConfig.webOrigin) {
      reply.header("access-control-allow-origin", origin);
      reply.header("vary", "Origin");
      reply.header("access-control-allow-credentials", "false");
      reply.header("access-control-allow-headers", "authorization, content-type");
      reply.header("access-control-allow-methods", "GET,POST,PATCH,DELETE,OPTIONS");
    }
    if (request.method === "OPTIONS" && origin && origin === serverConfig.webOrigin) {
      return reply.code(204).send();
    }
  });

  const workerManager = new WorkerConnectionManager(database, {
    heartbeatIntervalSeconds: options.workerHeartbeatIntervalSeconds,
    heartbeatTimeoutSeconds: options.workerHeartbeatTimeoutSeconds,
    staleCheckIntervalMs: options.workerStaleCheckIntervalMs,
    jobLeaseDurationSeconds: options.jobLeaseDurationSeconds,
    providerRuntime: {
      encryptionKey: serverConfig.providerEncryptionKey,
      trustedBaseUrls: new Set(serverConfig.providerBaseUrlAllowlist ?? []),
      fetchImpl: options.providerFetch,
    },
    logger: app.log,
  });
  app.addHook("onClose", async () => {
    await workerManager.close();
  });
  void workerManager.start();

  app.addHook("preHandler", createAuthenticationHook(database));

  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "Kairo Control Plane API",
        version: "0.1.0",
        description:
          "REST API for authentication, organizations, agents, executions, jobs, provider connections, and workers.",
      },
      tags: [
        { name: "System", description: "Service discovery and health." },
        { name: "Authentication", description: "User registration, login, and sessions." },
        { name: "Organizations", description: "Organization and membership management." },
        { name: "Agents", description: "Agent configuration and lifecycle." },
        { name: "Executions", description: "Agent execution requests and status." },
        { name: "Jobs", description: "Durable execution job coordination and worker leases." },
        { name: "Providers", description: "Model provider connections and discovery." },
        { name: "Workers", description: "Worker registration, credentials, and health." },
      ],
      security: [{ bearerAuth: [] }],
      components: {
        securitySchemes: {
          bearerAuth: {
            type: "http",
            scheme: "bearer",
            bearerFormat: "opaque",
            description: "Opaque session token returned by the login endpoint.",
          },
        },
      },
    },
  });

  app.get(
    "/openapi.json",
    {
      config: { public: true },
      schema: {
        tags: ["System"],
        summary: "Get the OpenAPI document",
        operationId: "getOpenApiDocument",
        security: [],
        response: {
          200: Type.Any({ description: "OpenAPI document." }),
          500: ErrorResponseSchema,
        },
      },
    },
    async () => app.swagger({ yaml: false }),
  );

  app.get(
    "/health",
    {
      config: { public: true },
      schema: {
        tags: ["System"],
        summary: "Check service health",
        operationId: "getHealth",
        security: [],
        response: {
          200: Type.Object(
            { status: Type.Literal("ok") },
            { additionalProperties: false, description: "Service health." },
          ),
          500: ErrorResponseSchema,
        },
      },
    },
    async () => {
      await checkDatabaseConnection(database);
      return { status: "ok" as const };
    },
  );

  await app.register(authRoutes, { database, serverConfig });
  await app.register(organizationRoutes, { database });
  await app.register(agentRoutes, { database });
  await app.register(executionRoutes, { database, manager: workerManager });
  await app.register(executionLiveRoutes, {
    database,
    pollIntervalMs: options.executionLivePollIntervalMs,
    heartbeatIntervalMs: options.executionLiveHeartbeatIntervalMs,
  });
  await app.register(routingRoutes, { database });
  await app.register(providerRoutes, {
    database,
    encryptionKey: serverConfig.providerEncryptionKey,
    providerBaseUrlAllowlist: serverConfig.providerBaseUrlAllowlist,
    fetchImpl: options.providerFetch,
  });
  await app.register(workerRoutes, { database, manager: workerManager });
  await app.register(jobRoutes, { database });

  return app;
}
