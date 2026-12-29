import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "@sinclair/typebox";
import type { Database } from "../db/client.ts";
import { createOrganizationRoleHook, getAuthenticationContext } from "../identity/authorization.ts";
import { ErrorResponseSchema, OrganizationIdParamsSchema } from "../identity/schemas.ts";
import { resolveTaskRoute } from "./routing.ts";

const Body = Type.Object(
  {
    task: Type.String({ minLength: 1, maxLength: 10000 }),
    manual: Type.Optional(
      Type.Object(
        {
          agentId: Type.Optional(Type.String()),
          provider: Type.Optional(Type.String()),
          model: Type.Optional(Type.String()),
          providerConnectionId: Type.Optional(Type.String()),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

const TaskKindSchema = Type.Union([
  Type.Literal("research"),
  Type.Literal("coding"),
  Type.Literal("writing"),
  Type.Literal("creative"),
  Type.Literal("general"),
]);

const ModelCandidateSchema = Type.Object(
  {
    provider: Type.String(),
    model: Type.String(),
    displayName: Type.String(),
    providerConnectionId: Type.Union([Type.String(), Type.Null()]),
    capabilities: Type.Object({
      streaming: Type.Boolean(),
      toolCalls: Type.Boolean(),
      structuredOutput: Type.Boolean(),
    }),
    score: Type.Number(),
    reason: Type.String(),
    incompatibilities: Type.Array(Type.String()),
    warnings: Type.Array(Type.String()),
  },
  { additionalProperties: false },
);

const Response = Type.Object(
  {
    mode: Type.Union([Type.Literal("automatic"), Type.Literal("manual")]),
    taskKind: TaskKindSchema,
    analysis: Type.Object(
      {
        kind: TaskKindSchema,
        complexity: Type.Union([
          Type.Literal("simple"),
          Type.Literal("moderate"),
          Type.Literal("complex"),
        ]),
        requiresTools: Type.Boolean(),
        estimatedContextTokens: Type.Integer(),
        requiredCapabilities: Type.Array(
          Type.Union([
            Type.Literal("tools"),
            Type.Literal("streaming"),
            Type.Literal("structured_output"),
          ]),
        ),
      },
      { additionalProperties: false },
    ),
    agent: Type.Union([
      Type.Object(
        { id: Type.String(), name: Type.String(), status: Type.String() },
        { additionalProperties: false },
      ),
      Type.Null(),
    ]),
    provider: Type.Union([Type.String(), Type.Null()]),
    model: Type.Union([Type.String(), Type.Null()]),
    providerConnectionId: Type.Union([Type.String(), Type.Null()]),
    primary: Type.Union([ModelCandidateSchema, Type.Null()]),
    fallbacks: Type.Array(ModelCandidateSchema),
    reason: Type.String(),
    compatible: Type.Boolean(),
    warnings: Type.Array(Type.String()),
  },
  { additionalProperties: false, description: "Resolved task route." },
);

export const routingRoutes: FastifyPluginAsyncTypebox<{ database: Database }> = async (
  app,
  options,
) => {
  const { database } = options;
  app.post(
    "/v1/organizations/:organizationId/task-route",
    {
      preHandler: createOrganizationRoleHook(database, "member"),
      schema: {
        tags: ["Executions"],
        summary: "Resolve agent/model selection for a task",
        operationId: "resolveTaskRoute",
        params: OrganizationIdParamsSchema,
        body: Body,
        response: {
          200: Response,
          400: ErrorResponseSchema,
          401: ErrorResponseSchema,
          403: ErrorResponseSchema,
          404: ErrorResponseSchema,
          500: ErrorResponseSchema,
        },
      },
    },
    async (request) => {
      const context = getAuthenticationContext(request);
      return resolveTaskRoute(database, {
        organizationId: request.params.organizationId,
        userId: context.userId,
        task: request.body.task,
        manual: request.body.manual,
      });
    },
  );
};
