import { createHash, randomBytes } from "node:crypto";

const TOKEN_BYTES = 32;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface WorkerToken {
  token: string;
  tokenHash: string;
}

export function hashWorkerToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function isValidWorkerToken(token: string): boolean {
  return TOKEN_PATTERN.test(token);
}

export function createWorkerToken(): WorkerToken {
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  return { token, tokenHash: hashWorkerToken(token) };
}
