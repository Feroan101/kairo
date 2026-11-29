import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { Database } from "../db/client.ts";
import { createOrganizationRoleHook, getAuthenticationContext } from "../identity/authorization.ts";
import { OrganizationIdParamsSchema } from "../identity/schemas.ts";
import type { ProviderFetch } from "./adapters.ts";
import { createProviderRateLimiter } from "./rate-limit.ts";
import {
  CreateProviderConnectionBodySchema,
  ProviderConnectionListResponseSchema,
  ProviderConnectionParamsSchema,
  ProviderConnectionSchema,
  ProviderDiscoveryResponseSchema,
  ProviderErrorResponseSchema,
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
  400: ProviderErrorResponseSchema,
  401: ProviderErrorResponseSchema,
  403: ProviderErrorResponseSchema,
  404: ProviderErrorResponseSchema,
  409: ProviderErrorResponseSchema,
  429: ProviderErrorResponseSchema,
  500: ProviderErrorResponseSchema,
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
        params: OrganizationIdParamsSchema,
        body: CreateProviderConnectionBodySchema,
        response: { 201: ProviderConnectionSchema, ...errorResponses },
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
        params: ProviderConnectionParamsSchema,
        body: UpdateProviderConnectionBodySchema,
        response: { 200: ProviderConnectionSchema, ...errorResponses },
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
        params: ProviderConnectionParamsSchema,
        body: RotateProviderCredentialBodySchema,
        response: { 200: ProviderConnectionSchema, ...errorResponses },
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
        params: ProviderConnectionParamsSchema,
        response: { 200: ProviderValidationResponseSchema, ...errorResponses },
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
        params: ProviderConnectionParamsSchema,
        response: { 200: ProviderDiscoveryResponseSchema, ...errorResponses },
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
