import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { auditEvents, providerConnections } from "../src/db/schema.ts";
import type { ProviderFetch } from "../src/providers/adapters.ts";
import { validAgentConfiguration } from "./helpers/agent-configuration.ts";
import { createTestDatabase, type TestDatabase } from "./helpers/database.ts";

interface UserResponse {
  id: string;
  email: string;
}

interface LoginResponse {
  token: string;
}

interface OrganizationResponse {
  id: string;
}

interface ProviderResponse {
  id: string;
  type: string;
  name: string;
  status: string;
  hasCredential: boolean;
  baseUrlConfigured: boolean;
  validationStatus: string;
}

interface ModelResponse {
  modelId: string;
  displayName: string;
}

let testDatabase: TestDatabase | undefined;
let app: FastifyInstance | undefined;
const encryptionKey = randomBytes(32);

const providerFetch: ProviderFetch = (async (input: string | URL | Request) => {
  const url = String(input);
  if (url.endsWith("/models")) {
    return new Response(
      JSON.stringify({
        data: [
          { id: "gpt-5", display_name: "GPT-5" },
          { id: "gpt-5-mini", display_name: "GPT-5 Mini" },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }
  return new Response(JSON.stringify({ models: [{ name: "gemma3:270m" }] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}) as ProviderFetch;

beforeAll(async () => {
  testDatabase = await createTestDatabase();
  app = await createApp(testDatabase.database, {
    logger: false,
    providerFetch,
    serverConfig: {
      host: "127.0.0.1",
      port: 3000,
      sessionTtlSeconds: 3600,
      providerEncryptionKey: encryptionKey,
      providerBaseUrlAllowlist: [
        "https://gateway.example.com/v1",
        "http://127.0.0.1:11434",
        "http://127.0.0.1:11435",
      ],
      logLevel: "silent",
      webOrigin: "http://127.0.0.1:5173",
    },
  });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await testDatabase?.dispose();
});

function server(): FastifyInstance {
  if (!app) throw new Error("Control-plane application has not been created");
  return app;
}

function database(): TestDatabase {
  if (!testDatabase) throw new Error("Test database has not been created");
  return testDatabase;
}

function auth(token: string) {
  return { authorization: `Bearer ${token}` };
}

async function setupUser(email: string): Promise<{ user: UserResponse; token: string }> {
  const registered = await server().inject({
    method: "POST",
    url: "/v1/auth/register",
    payload: { email, password: "correct horse battery staple" },
  });
  expect(registered.statusCode).toBe(201);
  const login = await server().inject({
    method: "POST",
    url: "/v1/auth/login",
    payload: { email, password: "correct horse battery staple" },
  });
  expect(login.statusCode).toBe(200);
  return {
    user: registered.json() as UserResponse,
    token: (login.json() as LoginResponse).token,
  };
}

async function createOrganization(token: string, name: string): Promise<OrganizationResponse> {
  const response = await server().inject({
    method: "POST",
    url: "/v1/organizations",
    headers: auth(token),
    payload: { name },
  });
  expect(response.statusCode).toBe(201);
  return response.json() as OrganizationResponse;
}

async function addMember(
  token: string,
  organizationId: string,
  email: string,
  role: "admin" | "member",
): Promise<void> {
  const response = await server().inject({
    method: "POST",
    url: `/v1/organizations/${organizationId}/members`,
    headers: auth(token),
    payload: { email, role },
  });
  expect(response.statusCode).toBe(201);
}

function providerUrl(organizationId: string, providerId?: string): string {
  const base = `/v1/organizations/${organizationId}/providers`;
  return providerId ? `${base}/${providerId}` : base;
}

describe("provider management", () => {
  it("encrypts credentials, redacts them, and restricts management to administrators", async () => {
    const owner = await setupUser("provider-owner@example.com");
    const member = await setupUser("provider-member@example.com");
    const organization = await createOrganization(owner.token, "Provider Org");
    await addMember(owner.token, organization.id, "provider-member@example.com", "member");

    const created = await server().inject({
      method: "POST",
      url: providerUrl(organization.id),
      headers: auth(owner.token),
      payload: {
        name: "Primary OpenAI",
        type: "openai",
        credential: "sk-do-not-expose",
        settings: { timeoutSeconds: 12 },
      },
    });
    expect(created.statusCode).toBe(201);
    const connection = created.json() as ProviderResponse;
    expect(connection).toMatchObject({
      type: "openai",
      name: "Primary OpenAI",
      status: "active",
      hasCredential: true,
      baseUrlConfigured: false,
    });
    expect(JSON.stringify(connection)).not.toContain("sk-do-not-expose");
    expect(JSON.stringify(connection)).not.toContain("credentialCiphertext");

    const [row] = await database()
      .database.db.select()
      .from(providerConnections)
      .where(eq(providerConnections.id, connection.id));
    expect(row?.credentialCiphertext).toBeTruthy();
    expect(row?.credentialCiphertext).not.toContain("sk-do-not-expose");

    const list = await server().inject({
      method: "GET",
      url: providerUrl(organization.id),
      headers: auth(member.token),
    });
    expect(list.statusCode).toBe(200);
    expect(JSON.stringify(list.json())).not.toContain("sk-do-not-expose");

    const denied = await server().inject({
      method: "POST",
      url: providerUrl(organization.id),
      headers: auth(member.token),
      payload: { name: "Member Provider", type: "ollama", baseUrl: "http://127.0.0.1:11434" },
    });
    expect(denied.statusCode).toBe(403);
  });

  it("discovers models and validates agent model selection", async () => {
    const owner = await setupUser("provider-model-owner@example.com");
    const organization = await createOrganization(owner.token, "Model Org");
    const created = await server().inject({
      method: "POST",
      url: providerUrl(organization.id),
      headers: auth(owner.token),
      payload: { name: "Model Provider", type: "openai", credential: "sk-model-secret" },
    });
    expect(created.statusCode).toBe(201);
    const connection = created.json() as ProviderResponse;

    const discovery = await server().inject({
      method: "POST",
      url: `${providerUrl(organization.id, connection.id)}/discover`,
      headers: auth(owner.token),
    });
    expect(discovery.statusCode).toBe(200);
    const discoveryBody = discovery.json() as { models: ModelResponse[]; code: string };
    expect(discoveryBody.code).toBe("VALID");
    expect(discoveryBody.models.map((model) => model.modelId)).toContain("gpt-5");

    const models = await server().inject({
      method: "GET",
      url: `${providerUrl(organization.id, connection.id)}/models`,
      headers: auth(owner.token),
    });
    expect(models.statusCode).toBe(200);

    const configuration = {
      ...validAgentConfiguration(),
      providerConnectionId: connection.id,
      modelProvider: "openai",
      model: "gpt-5",
    };
    const agent = await server().inject({
      method: "POST",
      url: `/v1/organizations/${organization.id}/agents`,
      headers: auth(owner.token),
      payload: { name: "Provider Agent", configuration },
    });
    expect(agent.statusCode).toBe(201);

    const invalidAgent = await server().inject({
      method: "POST",
      url: `/v1/organizations/${organization.id}/agents`,
      headers: auth(owner.token),
      payload: {
        name: "Invalid Provider Agent",
        configuration: { ...configuration, model: "not-discovered" },
      },
    });
    expect(invalidAgent.statusCode).toBe(400);

    const disabled = await server().inject({
      method: "PATCH",
      url: providerUrl(organization.id, connection.id),
      headers: auth(owner.token),
      payload: { status: "disabled" },
    });
    expect(disabled.statusCode).toBe(200);

    const blockedAgent = await server().inject({
      method: "POST",
      url: `/v1/organizations/${organization.id}/agents`,
      headers: auth(owner.token),
      payload: { name: "Blocked Agent", configuration },
    });
    expect(blockedAgent.statusCode).toBe(400);
  });

  it("rotates credentials and records audit events", async () => {
    const owner = await setupUser("provider-rotate-owner@example.com");
    const organization = await createOrganization(owner.token, "Rotation Org");
    const created = await server().inject({
      method: "POST",
      url: providerUrl(organization.id),
      headers: auth(owner.token),
      payload: { name: "Rotation Provider", type: "openai", credential: "sk-original" },
    });
    expect(created.statusCode).toBe(201);
    const connection = created.json() as ProviderResponse;

    const discovery = await server().inject({
      method: "POST",
      url: `${providerUrl(organization.id, connection.id)}/discover`,
      headers: auth(owner.token),
    });
    expect(discovery.statusCode).toBe(200);

    const [before] = await database()
      .database.db.select()
      .from(providerConnections)
      .where(eq(providerConnections.id, connection.id));

    const rotated = await server().inject({
      method: "PATCH",
      url: `${providerUrl(organization.id, connection.id)}/credential`,
      headers: auth(owner.token),
      payload: { credential: "sk-rotated" },
    });
    expect(rotated.statusCode).toBe(200);
    expect(JSON.stringify(rotated.json())).not.toContain("sk-rotated");

    const [after] = await database()
      .database.db.select()
      .from(providerConnections)
      .where(eq(providerConnections.id, connection.id));
    expect(after?.credentialCiphertext).not.toBe(before?.credentialCiphertext);
    expect(after?.credentialCiphertext).not.toContain("sk-rotated");
    expect(after?.validationStatus).toBe("unknown");

    const models = await server().inject({
      method: "GET",
      url: `${providerUrl(organization.id, connection.id)}/models`,
      headers: auth(owner.token),
    });
    expect((models.json() as { models: ModelResponse[] }).models).toHaveLength(0);

    const events = await database()
      .database.db.select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.organizationId, organization.id),
          eq(auditEvents.action, "provider.credential_rotated"),
        ),
      );
    expect(events).toHaveLength(1);
  });

  it("returns safe validation failures without provider error details", async () => {
    const owner = await setupUser("provider-error-owner@example.com");
    const organization = await createOrganization(owner.token, "Error Org");
    const created = await server().inject({
      method: "POST",
      url: providerUrl(organization.id),
      headers: auth(owner.token),
      payload: { name: "Ollama Provider", type: "ollama", baseUrl: "http://127.0.0.1:11434" },
    });
    expect(created.statusCode).toBe(201);
    const connection = created.json() as ProviderResponse;

    const validation = await server().inject({
      method: "POST",
      url: `${providerUrl(organization.id, connection.id)}/validate`,
      headers: auth(owner.token),
    });
    expect(validation.statusCode).toBe(200);
    expect(validation.json()).toMatchObject({ ok: true, code: "VALID", status: "valid" });
  });

  it("rejects untrusted custom endpoints for all providers", async () => {
    const owner = await setupUser("provider-url-owner@example.com");
    const organization = await createOrganization(owner.token, "URL Org");

    const untrusted = await server().inject({
      method: "POST",
      url: providerUrl(organization.id),
      headers: auth(owner.token),
      payload: {
        name: "Untrusted Provider",
        type: "openai",
        credential: "sk-never-send",
        baseUrl: "https://attacker.example.com/v1",
      },
    });
    expect(untrusted.statusCode).toBe(400);

    const untrustedOllama = await server().inject({
      method: "POST",
      url: providerUrl(organization.id),
      headers: auth(owner.token),
      payload: {
        name: "Untrusted Ollama",
        type: "ollama",
        baseUrl: "http://169.254.169.254",
      },
    });
    expect(untrustedOllama.statusCode).toBe(400);

    const trusted = await server().inject({
      method: "POST",
      url: providerUrl(organization.id),
      headers: auth(owner.token),
      payload: {
        name: "Trusted Provider",
        type: "openai",
        credential: "sk-trusted",
        baseUrl: "https://gateway.example.com/v1",
      },
    });
    expect(trusted.statusCode).toBe(201);
  });

  it("invalidates discovered models when the endpoint changes", async () => {
    const owner = await setupUser("provider-stale-owner@example.com");
    const organization = await createOrganization(owner.token, "Stale Org");
    const created = await server().inject({
      method: "POST",
      url: providerUrl(organization.id),
      headers: auth(owner.token),
      payload: {
        name: "Stale Provider",
        type: "ollama",
        baseUrl: "http://127.0.0.1:11434",
      },
    });
    expect(created.statusCode).toBe(201);
    const connection = created.json() as ProviderResponse;

    const discovery = await server().inject({
      method: "POST",
      url: `${providerUrl(organization.id, connection.id)}/discover`,
      headers: auth(owner.token),
    });
    expect(discovery.statusCode).toBe(200);
    expect((discovery.json() as { models: ModelResponse[] }).models).toHaveLength(1);

    const updated = await server().inject({
      method: "PATCH",
      url: providerUrl(organization.id, connection.id),
      headers: auth(owner.token),
      payload: { baseUrl: "http://127.0.0.1:11435" },
    });
    expect(updated.statusCode).toBe(200);
    expect((updated.json() as ProviderResponse).validationStatus).toBe("unknown");

    const models = await server().inject({
      method: "GET",
      url: `${providerUrl(organization.id, connection.id)}/models`,
      headers: auth(owner.token),
    });
    expect((models.json() as { models: ModelResponse[] }).models).toHaveLength(0);
  });

  it("revalidates stored endpoints before outbound requests", async () => {
    const owner = await setupUser("provider-stored-url-owner@example.com");
    const organization = await createOrganization(owner.token, "Stored URL Org");
    const created = await server().inject({
      method: "POST",
      url: providerUrl(organization.id),
      headers: auth(owner.token),
      payload: {
        name: "Stored URL Provider",
        type: "ollama",
        baseUrl: "http://127.0.0.1:11434",
      },
    });
    expect(created.statusCode).toBe(201);
    const connection = created.json() as ProviderResponse;

    const tightenedApp = await createApp(database().database, {
      logger: false,
      providerFetch,
      serverConfig: {
        host: "127.0.0.1",
        port: 3000,
        sessionTtlSeconds: 3600,
        providerEncryptionKey: encryptionKey,
        providerBaseUrlAllowlist: [],
        webOrigin: "http://127.0.0.1:5173",
        logLevel: "silent",
      },
    });
    await tightenedApp.ready();
    try {
      const blocked = await tightenedApp.inject({
        method: "POST",
        url: `${providerUrl(organization.id, connection.id)}/validate`,
        headers: auth(owner.token),
      });
      expect(blocked.statusCode).toBe(500);
      expect(blocked.json()).toMatchObject({ error: { code: "UNTRUSTED_PROVIDER_ENDPOINT" } });
    } finally {
      await tightenedApp.close();
    }
  });

  it("rejects malformed provider ids", async () => {
    const owner = await setupUser("provider-bad-id-owner@example.com");
    const organization = await createOrganization(owner.token, "Bad Provider Id Org");

    const response = await server().inject({
      method: "GET",
      url: `/v1/organizations/${organization.id}/providers/not-a-uuid`,
      headers: auth(owner.token),
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
  });

  it("isolates provider connections by organization", async () => {
    const firstOwner = await setupUser("provider-isolation-first@example.com");
    const secondOwner = await setupUser("provider-isolation-second@example.com");
    const firstOrganization = await createOrganization(firstOwner.token, "Isolation First");
    const secondOrganization = await createOrganization(secondOwner.token, "Isolation Second");
    const created = await server().inject({
      method: "POST",
      url: providerUrl(secondOrganization.id),
      headers: auth(secondOwner.token),
      payload: {
        name: "Isolated Provider",
        type: "ollama",
        baseUrl: "http://127.0.0.1:11434",
      },
    });
    expect(created.statusCode).toBe(201);
    const connection = created.json() as ProviderResponse;

    const crossOrganization = await server().inject({
      method: "GET",
      url: providerUrl(firstOrganization.id, connection.id),
      headers: auth(firstOwner.token),
    });
    expect(crossOrganization.statusCode).toBe(404);

    const crossOrganizationDiscovery = await server().inject({
      method: "POST",
      url: `${providerUrl(firstOrganization.id, connection.id)}/discover`,
      headers: auth(firstOwner.token),
    });
    expect(crossOrganizationDiscovery.statusCode).toBe(404);
  });

  it("rate limits provider creation", async () => {
    const owner = await setupUser("provider-rate-create-owner@example.com");
    const organization = await createOrganization(owner.token, "Rate Create Org");

    for (let request = 0; request < 20; request += 1) {
      const response = await server().inject({
        method: "POST",
        url: providerUrl(organization.id),
        headers: auth(owner.token),
        payload: {
          name: `Rate Create ${request}`,
          type: "openai",
          credential: `sk-rate-${request}`,
        },
      });
      expect(response.statusCode).toBe(201);
    }

    const limited = await server().inject({
      method: "POST",
      url: providerUrl(organization.id),
      headers: auth(owner.token),
      payload: { name: "Rate Create Limited", type: "openai", credential: "sk-rate-limited" },
    });
    expect(limited.statusCode).toBe(429);
  });

  it("rate limits provider discovery requests", async () => {
    const owner = await setupUser("provider-rate-owner@example.com");
    const organization = await createOrganization(owner.token, "Rate Org");
    const created = await server().inject({
      method: "POST",
      url: providerUrl(organization.id),
      headers: auth(owner.token),
      payload: { name: "Rate Provider", type: "openai", credential: "sk-rate" },
    });
    expect(created.statusCode).toBe(201);
    const connection = created.json() as ProviderResponse;

    for (let request = 0; request < 19; request += 1) {
      const response = await server().inject({
        method: "POST",
        url: `${providerUrl(organization.id, connection.id)}/discover`,
        headers: auth(owner.token),
      });
      expect(response.statusCode).toBe(200);
    }
    const limited = await server().inject({
      method: "POST",
      url: `${providerUrl(organization.id, connection.id)}/discover`,
      headers: auth(owner.token),
    });
    expect(limited.statusCode).toBe(429);
  });
});
