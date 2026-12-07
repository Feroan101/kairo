import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { Database } from "../db/client.ts";
import { notFound } from "../errors.ts";
import { createOrganizationRoleHook } from "../identity/authorization.ts";
import { ErrorResponseSchema, OrganizationIdParamsSchema } from "../identity/schemas.ts";
import { JobListResponseSchema, JobParamsSchema, JobSchema } from "./schemas.ts";
import { getJob, type JobSummary, listJobs } from "./service.ts";

export interface JobRouteOptions {
  database: Database;
}

const errorResponses = {
  400: ErrorResponseSchema,
  401: ErrorResponseSchema,
  403: ErrorResponseSchema,
  404: ErrorResponseSchema,
  500: ErrorResponseSchema,
};

function jobResponse(job: JobSummary) {
  return {
    ...job,
    leaseExpiresAt: job.leaseExpiresAt?.toISOString() ?? null,
    lastLeaseRenewedAt: job.lastLeaseRenewedAt?.toISOString() ?? null,
    claimedAt: job.claimedAt?.toISOString() ?? null,
    acceptedAt: job.acceptedAt?.toISOString() ?? null,
    startedAt: job.startedAt?.toISOString() ?? null,
    finishedAt: job.finishedAt?.toISOString() ?? null,
    cancellationRequestedAt: job.cancellationRequestedAt?.toISOString() ?? null,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
  };
}

export const jobRoutes: FastifyPluginAsyncTypebox<JobRouteOptions> = async (app, options) => {
  const { database } = options;

  app.get(
    "/v1/organizations/:organizationId/jobs",
    {
      preHandler: createOrganizationRoleHook(database, "member"),
      schema: {
        tags: ["Jobs"],
        summary: "List execution jobs",
        operationId: "listJobs",
        params: OrganizationIdParamsSchema,
        response: { 200: JobListResponseSchema, ...errorResponses },
      },
    },
    async (request) => {
      const jobs = await listJobs(database, request.params.organizationId);
      return { jobs: jobs.map(jobResponse) };
    },
  );

  app.get(
    "/v1/organizations/:organizationId/jobs/:jobId",
    {
      preHandler: createOrganizationRoleHook(database, "member"),
      schema: {
        tags: ["Jobs"],
        summary: "Get an execution job",
        operationId: "getJob",
        params: JobParamsSchema,
        response: { 200: JobSchema, ...errorResponses },
      },
    },
    async (request) => {
      const job = await getJob(database, request.params.organizationId, request.params.jobId);
      if (!job) {
        throw notFound("Job not found");
      }
      return jobResponse(job);
    },
  );
};
