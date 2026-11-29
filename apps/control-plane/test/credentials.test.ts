import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  decryptCredential,
  encryptCredential,
  requireProviderEncryptionKey,
} from "../src/providers/credentials.ts";

describe("provider credential encryption", () => {
  const key = randomBytes(32);
  const organizationId = randomUUID();

  it("round-trips a credential without storing plaintext", () => {
    const payload = encryptCredential(key, "sk-super-secret", organizationId);
    expect(payload).toMatch(/^v1\./);
    expect(payload).not.toContain("sk-super-secret");
    expect(decryptCredential(key, payload, organizationId)).toBe("sk-super-secret");
  });

  it("rejects tampered ciphertext", () => {
    const payload = encryptCredential(key, "sk-super-secret", organizationId);
    const parts = payload.split(".");
    const ciphertext = Buffer.from(parts[3] ?? "", "base64url");
    ciphertext[0] = (ciphertext[0] ?? 0) ^ 1;
    parts[3] = ciphertext.toString("base64url");
    expect(() => decryptCredential(key, parts.join("."), organizationId)).toThrow(
      "could not be decrypted",
    );
  });

  it("binds ciphertext to its organization", () => {
    const payload = encryptCredential(key, "sk-super-secret", organizationId);
    expect(() => decryptCredential(key, payload, randomUUID())).toThrow("could not be decrypted");
  });

  it("requires a 32-byte key", () => {
    expect(() => requireProviderEncryptionKey(undefined)).toThrow("not configured");
    expect(() => requireProviderEncryptionKey(randomBytes(16))).toThrow("not configured");
  });
});
