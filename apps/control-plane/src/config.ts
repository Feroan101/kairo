import { type Static, Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

const ServerEnvironmentSchema = Type.Object({
  HOST: Type.Optional(Type.String({ minLength: 1 })),
  PORT: Type.Optional(Type.String({ pattern: "^[0-9]+$" })),
  SESSION_TTL_SECONDS: Type.Optional(Type.String({ pattern: "^[0-9]+$" })),
  PROVIDER_ENCRYPTION_KEY: Type.Optional(Type.String({ minLength: 1 })),
  PROVIDER_BASE_URL_ALLOWLIST: Type.Optional(Type.String({ minLength: 1 })),
  WEB_ORIGIN: Type.Optional(Type.String({ minLength: 1 })),
  LOG_LEVEL: Type.Optional(
    Type.Union([
      Type.Literal("fatal"),
      Type.Literal("error"),
      Type.Literal("warn"),
      Type.Literal("info"),
      Type.Literal("debug"),
      Type.Literal("trace"),
      Type.Literal("silent"),
    ]),
  ),
});

type ServerEnvironment = Static<typeof ServerEnvironmentSchema>;

export interface ServerConfig {
  host: string;
  port: number;
  sessionTtlSeconds: number;
  providerEncryptionKey?: Buffer;
  providerBaseUrlAllowlist?: readonly string[];
  webOrigin: string;
  logLevel: ServerEnvironment["LOG_LEVEL"];
}

function invalid(message: string): never {
  throw new Error(`Invalid server configuration: ${message}`);
}

function boundedInteger(
  raw: string | undefined,
  name: string,
  min: number,
  max: number,
  defaultValue: number,
): number {
  if (raw === undefined) {
    return defaultValue;
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    invalid(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function providerEncryptionKey(raw: string | undefined): Buffer | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(raw)) {
    invalid("PROVIDER_ENCRYPTION_KEY must be base64-encoded 32 bytes");
  }
  const key = Buffer.from(raw.replaceAll("-", "+").replaceAll("_", "/"), "base64");
  if (key.length !== 32) {
    invalid("PROVIDER_ENCRYPTION_KEY must be base64-encoded 32 bytes");
  }
  return key;
}

function providerBaseUrlAllowlist(raw: string | undefined): string[] | undefined {
  if (raw === undefined) {
    return undefined;
  }

  const values = raw
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0)
    .map((value) => value.replace(/\/+$/, ""));
  if (values.length === 0) {
    invalid("PROVIDER_BASE_URL_ALLOWLIST must contain at least one URL");
  }

  for (const value of values) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      invalid("PROVIDER_BASE_URL_ALLOWLIST must contain valid URLs");
    }
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      invalid("PROVIDER_BASE_URL_ALLOWLIST must contain plain http or https URLs");
    }
  }

  return values;
}

export function loadServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  if (!Value.Check(ServerEnvironmentSchema, env)) {
    const first = [...Value.Errors(ServerEnvironmentSchema, env)][0];
    invalid(`${first?.path || "configuration"}: ${first?.message ?? "invalid value"}`);
  }

  const environment = env as ServerEnvironment;
  return {
    host: environment.HOST ?? "127.0.0.1",
    port: boundedInteger(environment.PORT, "PORT", 1, 65535, 3000),
    sessionTtlSeconds: boundedInteger(
      environment.SESSION_TTL_SECONDS,
      "SESSION_TTL_SECONDS",
      60,
      2592000,
      604800,
    ),
    providerEncryptionKey: providerEncryptionKey(environment.PROVIDER_ENCRYPTION_KEY),
    providerBaseUrlAllowlist: providerBaseUrlAllowlist(environment.PROVIDER_BASE_URL_ALLOWLIST),
    webOrigin: (environment.WEB_ORIGIN ?? "http://127.0.0.1:5173").replace(/\/+$/, ""),
    logLevel: environment.LOG_LEVEL ?? "info",
  };
}
