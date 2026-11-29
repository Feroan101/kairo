import { HttpError } from "../errors.ts";

export interface ProviderRateLimiterOptions {
  windowMs?: number;
  maxRequests?: number;
  maxKeys?: number;
}

export function createProviderRateLimiter(
  options: ProviderRateLimiterOptions = {},
): (key: string) => void {
  const windowMs = options.windowMs ?? 60_000;
  const maxRequests = options.maxRequests ?? 20;
  const maxKeys = options.maxKeys ?? 1000;
  const windows = new Map<string, { count: number; resetAt: number }>();

  return (key: string): void => {
    const now = Date.now();
    for (const [entryKey, entry] of windows) {
      if (now >= entry.resetAt) {
        windows.delete(entryKey);
      }
    }

    let entry = windows.get(key);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      windows.set(key, entry);
    }
    if (windows.size > maxKeys) {
      for (const entryKey of windows.keys()) {
        if (entryKey !== key) {
          windows.delete(entryKey);
          break;
        }
      }
    }

    if (entry.count >= maxRequests) {
      throw new HttpError(429, "RATE_LIMITED", "Too many provider requests");
    }
    entry.count += 1;
  };
}
