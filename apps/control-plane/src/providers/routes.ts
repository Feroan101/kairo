import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { Database } from "../db/client.ts";
import { createOrganizationRoleHook, getAuthenticationContext } from "../identity/authorization.ts";
import { ErrorResponseSchema, OrganizationIdParamsSchema } from "../identity/schemas.ts";
import type { ProviderFetch } from "./adapters.ts";
import { createProviderRateLimiter } from "./rate-limit.ts";
import {
  CreateProviderConnectionBodySchema,
  ProviderConnectionListResponseSchema,
  ProviderConnectionParamsSchema,
  ProviderConnectionSchema,
  ProviderDiscoveryResponseSchema,
  ProviderModelListResponseSchema,
  ProviderValidationResponseSchema,
  RotateProviderCredentialBodySchema,
  UpdateProviderConnectionBodySchema,
} from "./schemas.ts";
import {
  createProviderConnection,
  discoverProviderModels,
  getProviderConnection,
  listProviderConnections,
  listProviderModels,
  type ProviderRuntime,
  rotateProviderCredential,
  updateProviderConnection,
  validateProviderConnection,
} from "./service.ts";

export interface ProviderRouteOptions {
  database: Database;
  encryptionKey?: Buffer;
  providerBaseUrlAllowlist?: readonly string[];
  fetchImpl?: ProviderFetch;
}

const errorResponses = {
  400: ErrorResponseSchema,
  401: ErrorResponseSchema,
  403: ErrorResponseSchema,
  404: ErrorResponseSchema,
  500: ErrorResponseSchema,
};

export const providerRoutes: FastifyPluginAsyncTypebox<ProviderRouteOptions> = async (
  app,
  options,
) => {
  const { database } = options;
  const runtime: ProviderRuntime = {
    encryptionKey: options.encryptionKey,
    trustedBaseUrls: new Set(options.providerBaseUrlAllowlist ?? []),
    fetchImpl: options.fetchImpl,
  };
  const rateLimit = createProviderRateLimiter();

  app.post(
    "/v1/organizations/:organizationId/providers",
    {
      preHandler: createOrganizationRoleHook(database, "admin"),
      schema: {
        tags: ["Providers"],
        summary: "Create a provider connection",
        operationId: "createProviderConnection",
        params: OrganizationIdParamsSchema,
        body: CreateProviderConnectionBodySchema,
        response: {
          201: ProviderConnectionSchema,
          ...errorResponses,
          409: ErrorResponseSchema,
          429: ErrorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const context = getAuthenticationContext(request);
      rateLimit(`${context.userId}:${request.params.organizationId}`);
      const connection = await createProviderConnection(database, runtime, {
        organizationId: request.params.organizationId,
        actorUserId: context.userId,
        name: request.body.name,
        type: request.body.type,
        credential: request.body.credential,
        baseUrl: request.body.baseUrl,
        settings: request.body.settings,
      });
      return reply.code(201).send(connection);
    },
  );

  app.get(
    "/v1/organizations/:organizationId/providers",
    {
      preHandler: createOrganizationRoleHook(database, "member"),
      schema: {
        tags: ["Providers"],
        summary: "List provider connections",
        operationId: "listProviderConnections",
        params: OrganizationIdParamsSchema,
        response: { 200: ProviderConnectionListResponseSchema, ...errorResponses },
      },
    },
    async (request) => {
      const context = getAuthenticationContext(request);
      const connections = await listProviderConnections(
        database,
        context.userId,
        request.params.organizationId,
      );
      return { connections };
    },
  );

  app.get(
    "/v1/organizations/:organizationId/providers/:providerId",
    {
      preHandler: createOrganizationRoleHook(database, "member"),
      schema: {
        tags: ["Providers"],
        summary: "Get a provider connection",
        operationId: "getProviderConnection",
        params: ProviderConnectionParamsSchema,
        response: { 200: ProviderConnectionSchema, ...errorResponses },
      },
    },
    async (request) => {
      const context = getAuthenticationContext(request);
      return getProviderConnection(
        database,
        context.userId,
        request.params.organizationId,
        request.params.providerId,
      );
    },
  );

  app.patch(
    "/v1/organizations/:organizationId/providers/:providerId",
    {
      preHandler: createOrganizationRoleHook(database, "admin"),
      schema: {
        tags: ["Providers"],
        summary: "Update a provider connection",
        operationId: "updateProviderConnection",
        params: ProviderConnectionParamsSchema,
        body: UpdateProviderConnectionBodySchema,
        response: {
          200: ProviderConnectionSchema,
          ...errorResponses,
          409: ErrorResponseSchema,
          429: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      const context = getAuthenticationContext(request);
      rateLimit(`${context.userId}:${request.params.organizationId}`);
      return updateProviderConnection(database, runtime, {
        organizationId: request.params.organizationId,
        providerId: request.params.providerId,
        actorUserId: context.userId,
        name: request.body.name,
        status: request.body.status,
        baseUrl: request.body.baseUrl,
        settings: request.body.settings,
      });
    },
  );

  app.patch(
    "/v1/organizations/:organizationId/providers/:providerId/credential",
    {
      preHandler: createOrganizationRoleHook(database, "admin"),
      schema: {
        tags: ["Providers"],
        summary: "Rotate a provider credential",
        operationId: "rotateProviderCredential",
        params: ProviderConnectionParamsSchema,
        body: RotateProviderCredentialBodySchema,
        response: {
          200: ProviderConnectionSchema,
          ...errorResponses,
          429: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      const context = getAuthenticationContext(request);
      rateLimit(`${context.userId}:${request.params.organizationId}`);
      return rotateProviderCredential(database, runtime, {
        organizationId: request.params.organizationId,
        providerId: request.params.providerId,
        actorUserId: context.userId,
        credential: request.body.credential,
      });
    },
  );

  app.post(
    "/v1/organizations/:organizationId/providers/:providerId/validate",
    {
      preHandler: createOrganizationRoleHook(database, "admin"),
      schema: {
        tags: ["Providers"],
        summary: "Validate a provider connection",
        operationId: "validateProviderConnection",
        params: ProviderConnectionParamsSchema,
        response: {
          200: ProviderValidationResponseSchema,
          ...errorResponses,
          429: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      const context = getAuthenticationContext(request);
      rateLimit(`${context.userId}:${request.params.organizationId}`);
      return validateProviderConnection(database, runtime, {
        organizationId: request.params.organizationId,
        providerId: request.params.providerId,
        actorUserId: context.userId,
      });
    },
  );

  app.post(
    "/v1/organizations/:organizationId/providers/:providerId/discover",
    {
      preHandler: createOrganizationRoleHook(database, "admin"),
      schema: {
        tags: ["Providers"],
        summary: "Discover provider models",
        operationId: "discoverProviderModels",
        params: ProviderConnectionParamsSchema,
        response: {
          200: ProviderDiscoveryResponseSchema,
          ...errorResponses,
          429: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      const context = getAuthenticationContext(request);
      rateLimit(`${context.userId}:${request.params.organizationId}`);
      return discoverProviderModels(database, runtime, {
        organizationId: request.params.organizationId,
        providerId: request.params.providerId,
        actorUserId: context.userId,
      });
    },
  );

  app.get(
    "/v1/organizations/:organizationId/providers/:providerId/models",
    {
      preHandler: createOrganizationRoleHook(database, "member"),
      schema: {
        tags: ["Providers"],
        summary: "List provider models",
        operationId: "listProviderModels",
        params: ProviderConnectionParamsSchema,
        response: { 200: ProviderModelListResponseSchema, ...errorResponses },
      },
    },
    async (request) => {
      const context = getAuthenticationContext(request);
      return listProviderModels(
        database,
        context.userId,
        request.params.organizationId,
        request.params.providerId,
      );
    },
  );
};
