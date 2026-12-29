import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import type { Database } from "../src/db/client.ts";

interface OpenApiResponse {
  description?: string;
}

interface OpenApiOperation {
  tags?: string[];
  summary?: string;
  operationId?: string;
  security?: unknown[];
  responses: Record<string, OpenApiResponse>;
}

interface OpenApiDocument {
  openapi: string;
  info: {
    title: string;
    version: string;
    description?: string;
  };
  tags?: Array<{ name: string; description?: string }>;
  security?: Array<Record<string, string[]>>;
  components?: {
    securitySchemes?: Record<string, unknown>;
  };
  paths: Record<string, Record<string, OpenApiOperation | unknown>>;
}

const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete"]);

let app: FastifyInstance | undefined;

beforeAll(async () => {
  app = await createApp({} as Database, {
    logger: false,
    serverConfig: {
      host: "127.0.0.1",
      port: 3000,
      sessionTtlSeconds: 3600,
      logLevel: "silent",
      webOrigin: "http://127.0.0.1:5173",
    },
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
});

function server(): FastifyInstance {
  if (!app) throw new Error("Control-plane application has not been created");
  return app;
}

async function openApiDocument(): Promise<OpenApiDocument> {
  const response = await server().inject({ method: "GET", url: "/openapi.json" });
  expect(response.statusCode).toBe(200);
  return response.json() as OpenApiDocument;
}

function operations(document: OpenApiDocument) {
  return Object.entries(document.paths).flatMap(([path, pathItem]) =>
    Object.entries(pathItem)
      .filter(([method]) => HTTP_METHODS.has(method))
      .map(([method, operation]) => ({
        path,
        method,
        operation: operation as OpenApiOperation,
      })),
  );
}

describe("API foundation", () => {
  it("documents every operation with stable metadata", async () => {
    const document = await openApiDocument();
    expect(document.openapi).toBe("3.1.0");
    expect(document.info.title).toBe("Kairo Control Plane API");
    expect(document.info.version).toBe("0.1.0");
    expect(document.info.description).toContain("REST API");

    const tagNames = new Set(document.tags?.map((tag) => tag.name));
    expect(tagNames).toEqual(
      new Set([
        "System",
        "Authentication",
        "Organizations",
        "Agents",
        "Executions",
        "Jobs",
        "Providers",
        "Workers",
      ]),
    );

    const operationIds = new Set<string>();
    for (const { path, method, operation } of operations(document)) {
      const location = `${method.toUpperCase()} ${path}`;
      expect(operation.tags?.length, `${location} tags`).toBeGreaterThan(0);
      for (const tag of operation.tags ?? []) {
        expect(tagNames.has(tag), `${location} tag ${tag}`).toBe(true);
      }
      expect(operation.summary, `${location} summary`).toBeTruthy();
      expect(operation.operationId, `${location} operationId`).toBeTruthy();
      expect(
        operationIds.has(operation.operationId ?? ""),
        `${location} duplicate operationId`,
      ).toBe(false);
      operationIds.add(operation.operationId ?? "");

      const responses = Object.entries(operation.responses);
      expect(responses.length, `${location} responses`).toBeGreaterThan(0);
      for (const [status, response] of responses) {
        expect(response.description, `${location} ${status} description`).toBeTruthy();
        expect(response.description, `${location} ${status} description`).not.toBe(
          "Default Response",
        );
      }
    }
  });

  it("requires bearer authentication unless an operation is explicitly public", async () => {
    const document = await openApiDocument();
    expect(document.security).toEqual([{ bearerAuth: [] }]);
    expect(document.components?.securitySchemes?.bearerAuth).toMatchObject({
      type: "http",
      scheme: "bearer",
    });

    const publicOperationIds = new Set([
      "getOpenApiDocument",
      "getHealth",
      "registerUser",
      "loginUser",
    ]);
    for (const { path, method, operation } of operations(document)) {
      const location = `${method.toUpperCase()} ${path}`;
      if (publicOperationIds.has(operation.operationId ?? "")) {
        expect(operation.security, `${location} security`).toEqual([]);
      } else {
        expect(operation.security, `${location} security`).toBeUndefined();
      }
    }
  });

  it("returns the standard error shape for invalid public requests", async () => {
    const response = await server().inject({
      method: "POST",
      url: "/v1/auth/register",
      payload: { email: "not-an-email", password: "short" },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: { code: "VALIDATION_ERROR", message: "Invalid request" },
    });
  });
});
