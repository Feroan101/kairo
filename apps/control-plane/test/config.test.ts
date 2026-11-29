import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { loadServerConfig } from "../src/config.ts";
import { loadDatabaseConfig } from "../src/db/config.ts";

describe("database configuration", () => {
  it("requires DATABASE_URL", () => {
    expect(() => loadDatabaseConfig({})).toThrow("DATABASE_URL");
  });

  it("rejects non-PostgreSQL URLs", () => {
    expect(() => loadDatabaseConfig({ DATABASE_URL: "sqlite://localhost/kairo.db" })).toThrow(
      "must use postgres or postgresql",
    );
  });

  it("does not expose the password in the connection target", () => {
    const config = loadDatabaseConfig({
      DATABASE_URL: "postgresql://kairo:do-not-log@localhost:5432/kairo",
    });
    expect(config.target).toBe("localhost:5432/kairo (user: kairo)");
    expect(config.target).not.toContain("do-not-log");
  });
});

describe("server configuration", () => {
  it("loads a base64-encoded provider encryption key", () => {
    const key = randomBytes(32).toString("base64");
    const config = loadServerConfig({ PROVIDER_ENCRYPTION_KEY: key });
    expect(config.providerEncryptionKey).toEqual(Buffer.from(key, "base64"));
  });

  it("rejects an invalid provider encryption key", () => {
    expect(() => loadServerConfig({ PROVIDER_ENCRYPTION_KEY: "short" })).toThrow("32 bytes");
  });

  it("normalizes the provider base URL allowlist", () => {
    const config = loadServerConfig({
      PROVIDER_BASE_URL_ALLOWLIST: "https://gateway.example.com/v1/, https://other.example.com/v1",
    });
    expect(config.providerBaseUrlAllowlist).toEqual([
      "https://gateway.example.com/v1",
      "https://other.example.com/v1",
    ]);
  });

  it("rejects provider base URLs with query strings", () => {
    expect(() =>
      loadServerConfig({
        PROVIDER_BASE_URL_ALLOWLIST: "https://gateway.example.com/v1?key=secret",
      }),
    ).toThrow("plain http or https URLs");
  });
});
