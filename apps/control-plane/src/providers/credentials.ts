import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { HttpError } from "../errors.ts";

const CREDENTIAL_VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const MAX_CREDENTIAL_BYTES = 4096;

function configurationError(message: string): HttpError {
  return new HttpError(500, "CONFIGURATION_ERROR", message);
}

export function requireProviderEncryptionKey(key: Buffer | undefined): Buffer {
  if (!key || key.length !== KEY_BYTES) {
    throw configurationError("Provider credential encryption is not configured");
  }
  return key;
}

function contextAad(organizationId: string): Buffer {
  return Buffer.from(`kairo:provider-credential:${CREDENTIAL_VERSION}:${organizationId}`, "utf8");
}

export function encryptCredential(key: Buffer, plaintext: string, organizationId: string): string {
  const secret = Buffer.from(plaintext, "utf8");
  if (secret.length === 0 || secret.length > MAX_CREDENTIAL_BYTES) {
    throw new HttpError(400, "VALIDATION_ERROR", "Credential must be between 1 and 4096 bytes");
  }

  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", requireProviderEncryptionKey(key), iv);
  cipher.setAAD(contextAad(organizationId));
  const encrypted = Buffer.concat([cipher.update(secret), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [
    CREDENTIAL_VERSION,
    iv.toString("base64url"),
    tag.toString("base64url"),
    encrypted.toString("base64url"),
  ].join(".");
}

export function decryptCredential(key: Buffer, payload: string, organizationId: string): string {
  const parts = payload.split(".");
  if (parts.length !== 4 || parts[0] !== CREDENTIAL_VERSION) {
    throw new HttpError(
      500,
      "CREDENTIAL_DECRYPTION_FAILED",
      "Stored provider credential is invalid",
    );
  }

  const encryptionKey = requireProviderEncryptionKey(key);

  try {
    const [, encodedIv, encodedTag, encodedCiphertext] = parts;
    const iv = Buffer.from(encodedIv ?? "", "base64url");
    const tag = Buffer.from(encodedTag ?? "", "base64url");
    const ciphertext = Buffer.from(encodedCiphertext ?? "", "base64url");
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES || ciphertext.length === 0) {
      throw new Error("Invalid credential payload");
    }

    const decipher = createDecipheriv("aes-256-gcm", encryptionKey, iv);
    decipher.setAAD(contextAad(organizationId));
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString("utf8");
  } catch {
    throw new HttpError(
      500,
      "CREDENTIAL_DECRYPTION_FAILED",
      "Stored provider credential could not be decrypted",
    );
  }
}
