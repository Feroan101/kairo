import swagger from "@fastify/swagger";
import { Type } from "@sinclair/typebox";
import Fastify, { type FastifyInstance } from "fastify";
import { agentRoutes } from "./agents/routes.ts";
import { loadServerConfig, type ServerConfig } from "./config.ts";
import { checkDatabaseConnection, type Database } from "./db/client.ts";
import { registerErrorHandling } from "./errors.ts";
import { executionRoutes } from "./executions/routes.ts";
import { authRoutes } from "./identity/auth-routes.ts";
import { createAuthenticationHook } from "./identity/authorization.ts";
import { organizationRoutes } from "./identity/organization-routes.ts";
import { ErrorResponseSchema } from "./identity/schemas.ts";
import type { ProviderFetch } from "./providers/adapters.ts";
import { providerRoutes } from "./providers/routes.ts";

export interface AppOptions {
  serverConfig?: ServerConfig;
  logger?: boolean;
  providerFetch?: ProviderFetch;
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
              "req.body.password",
              "req.body.credential",
              "res.headers.set-cookie",
            ],
          },
  });

  registerErrorHandling(app);
  app.addHook("preHandler", createAuthenticationHook(database));

  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "Kairo Control Plane API",
        version: "0.1.0",
        description:
          "REST API for authentication, organizations, agents, executions, and provider connections.",
      },
      tags: [
        { name: "System", description: "Service discovery and health." },
        { name: "Authentication", description: "User registration, login, and sessions." },
        { name: "Organizations", description: "Organization and membership management." },
        { name: "Agents", description: "Agent configuration and lifecycle." },
        { name: "Executions", description: "Agent execution requests and status." },
        { name: "Providers", description: "Model provider connections and discovery." },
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
  await app.register(executionRoutes, { database });
  await app.register(providerRoutes, {
    database,
    encryptionKey: serverConfig.providerEncryptionKey,
    providerBaseUrlAllowlist: serverConfig.providerBaseUrlAllowlist,
    fetchImpl: options.providerFetch,
  });

  return app;
}
