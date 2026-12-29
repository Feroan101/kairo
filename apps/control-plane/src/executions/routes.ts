import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { Database } from "../db/client.ts";
import { notFound } from "../errors.ts";
import { createOrganizationRoleHook, getAuthenticationContext } from "../identity/authorization.ts";
import { OrganizationIdParamsSchema } from "../identity/schemas.ts";
import { getJobForExecution } from "../jobs/service.ts";
import type { WorkerConnectionManager } from "../workers/manager.ts";
import { listExecutionEvents } from "./events.ts";
import { executionSummaryResponse } from "./live.ts";
import { publishLiveExecutionChanged } from "./live-bus.ts";
import {
  CancelExecutionBodySchema,
  CreateExecutionBodySchema,
  ExecutionErrorResponseSchema as ErrorResponseSchema,
  ExecutionEventListResponseSchema,
  ExecutionListResponseSchema,
  ExecutionParamsSchema,
  ExecutionSchema,
  InterruptExecutionBodySchema,
} from "./schemas.ts";
import {
  createExecution,
  getExecution,
  listExecutions,
  requestExecutionCancellation,
  requestGenerationInterrupt,
} from "./service.ts";

export interface ExecutionRouteOptions {
  database: Database;
  manager: WorkerConnectionManager;
}

const executionResponse = executionSummaryResponse;

export const executionRoutes: FastifyPluginAsyncTypebox<ExecutionRouteOptions> = async (
  app,
  options,
) => {
  const { database, manager } = options;

  app.post(
    "/v1/organizations/:organizationId/executions",
    {
      preHandler: createOrganizationRoleHook(database, "member"),
      schema: {
        tags: ["Executions"],
        summary: "Create an execution",
        operationId: "createExecution",
        params: OrganizationIdParamsSchema,
        body: CreateExecutionBodySchema,
        response: {
          201: ExecutionSchema,
          400: ErrorResponseSchema,
          401: ErrorResponseSchema,
          403: ErrorResponseSchema,
          404: ErrorResponseSchema,
          409: ErrorResponseSchema,
          500: ErrorResponseSchema,
        },
      },
    },
    async (request, reply) => {
      const context = getAuthenticationContext(request);
      const execution = await createExecution(database, {
        organizationId: request.params.organizationId,
        requestedByUserId: context.userId,
        agentId: request.body.agentId,
        manual: request.body.manual,
        task: request.body.task,
        correlationId: request.body.correlationId,
        requiredCapabilities: request.body.requiredCapabilities,
      });
      const job = await getJobForExecution(database, request.params.organizationId, execution.id);
      if (job) {
        manager.broadcastJobAvailable(job);
      }
      return reply.code(201).send(executionResponse(execution));
    },
  );

  app.get(
    "/v1/organizations/:organizationId/executions",
    {
      preHandler: createOrganizationRoleHook(database, "member"),
      schema: {
        tags: ["Executions"],
        summary: "List executions",
        operationId: "listExecutions",
        params: OrganizationIdParamsSchema,
        response: {
          200: ExecutionListResponseSchema,
          400: ErrorResponseSchema,
          401: ErrorResponseSchema,
          403: ErrorResponseSchema,
          404: ErrorResponseSchema,
          500: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      const executions = await listExecutions(database, request.params.organizationId);
      return { executions: executions.map(executionResponse) };
    },
  );

  app.get(
    "/v1/organizations/:organizationId/executions/:executionId",
    {
      preHandler: createOrganizationRoleHook(database, "member"),
      schema: {
        tags: ["Executions"],
        summary: "Get an execution",
        operationId: "getExecution",
        params: ExecutionParamsSchema,
        response: {
          200: ExecutionSchema,
          400: ErrorResponseSchema,
          401: ErrorResponseSchema,
          403: ErrorResponseSchema,
          404: ErrorResponseSchema,
          500: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      const execution = await getExecution(
        database,
        request.params.organizationId,
        request.params.executionId,
      );
      if (!execution) {
        throw notFound("Execution not found");
      }
      return executionResponse(execution);
    },
  );

  app.get(
    "/v1/organizations/:organizationId/executions/:executionId/events",
    {
      preHandler: createOrganizationRoleHook(database, "member"),
      schema: {
        tags: ["Executions"],
        summary: "List execution events",
        operationId: "listExecutionEvents",
        params: ExecutionParamsSchema,
        response: {
          200: ExecutionEventListResponseSchema,
          400: ErrorResponseSchema,
          401: ErrorResponseSchema,
          403: ErrorResponseSchema,
          404: ErrorResponseSchema,
          500: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      const execution = await getExecution(
        database,
        request.params.organizationId,
        request.params.executionId,
      );
      if (!execution) {
        throw notFound("Execution not found");
      }
      const events = await listExecutionEvents(
        database,
        request.params.organizationId,
        request.params.executionId,
      );
      return {
        events: events.map((event) => ({
          ...event,
          occurredAt: event.occurredAt.toISOString(),
          receivedAt: event.receivedAt.toISOString(),
        })),
      };
    },
  );

  app.post(
    "/v1/organizations/:organizationId/executions/:executionId/cancel",
    {
      preHandler: createOrganizationRoleHook(database, "member"),
      schema: {
        tags: ["Executions"],
        summary: "Cancel an execution",
        operationId: "cancelExecution",
        params: ExecutionParamsSchema,
        body: CancelExecutionBodySchema,
        response: {
          200: ExecutionSchema,
          400: ErrorResponseSchema,
          401: ErrorResponseSchema,
          403: ErrorResponseSchema,
          404: ErrorResponseSchema,
          409: ErrorResponseSchema,
          500: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      const context = getAuthenticationContext(request);
      const execution = await requestExecutionCancellation(database, {
        organizationId: request.params.organizationId,
        executionId: request.params.executionId,
        actorUserId: context.userId,
        reason: request.body.reason,
      });
      if (!execution) {
        throw notFound("Execution not found");
      }
      await manager.notifyExecutionCancellation(
        request.params.organizationId,
        request.params.executionId,
      );
      publishLiveExecutionChanged({
        organizationId: request.params.organizationId,
        executionId: execution.id,
      });
      return executionResponse(execution);
    },
  );

  app.post(
    "/v1/organizations/:organizationId/executions/:executionId/interrupt",
    {
      preHandler: createOrganizationRoleHook(database, "member"),
      schema: {
        tags: ["Executions"],
        summary: "Interrupt the active generation for an execution",
        operationId: "interruptExecutionGeneration",
        params: ExecutionParamsSchema,
        body: InterruptExecutionBodySchema,
        response: {
          200: ExecutionSchema,
          400: ErrorResponseSchema,
          401: ErrorResponseSchema,
          403: ErrorResponseSchema,
          404: ErrorResponseSchema,
          409: ErrorResponseSchema,
          500: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      const context = getAuthenticationContext(request);
      const execution = await requestGenerationInterrupt(database, {
        organizationId: request.params.organizationId,
        executionId: request.params.executionId,
        actorUserId: context.userId,
        reason: request.body.reason,
      });
      if (!execution) {
        throw notFound("Execution not found");
      }
      await manager.notifyGenerationInterrupt(
        request.params.organizationId,
        request.params.executionId,
      );
      publishLiveExecutionChanged({
        organizationId: request.params.organizationId,
        executionId: execution.id,
      });
      return executionResponse(execution);
    },
  );
};
