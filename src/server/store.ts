import { createHash } from "node:crypto";
import type { IdempotencyRecord, PaymentRecord } from "../types/payment.js";

// ─── Hashing ──────────────────────────────────────────────────────────────────

export function hashBody(body: unknown): string {
  return createHash("sha256").update(JSON.stringify(body)).digest("hex");
}

// ─── Idempotency Store ────────────────────────────────────────────────────────

const idempotencyStore = new Map<string, IdempotencyRecord>();

/**
 * In-flight locks: Map from key → Promise that resolves when the first
 * request completes. Using Promise (not boolean) so subsequent requests
 * can await the result rather than racing past a boolean flag.
 */
const inFlightLocks = new Map<string, Promise<void>>();

export type IdempotencyResult =
  | { type: "NEW"; unlock: () => void }
  | { type: "CACHED"; record: IdempotencyRecord }
  | { type: "CONFLICT"; existingHash: string };

/**
 * Check the idempotency store for an existing record.
 * Returns NEW (first time), CACHED (same body replay), or CONFLICT (body mismatch).
 * Callers must call `completeIdempotent` after generating the response.
 */
export async function checkIdempotent(
  key: string,
  endpoint: string,
  bodyHash: string
): Promise<IdempotencyResult> {
  const compositeKey = `${endpoint}:${key}`;

  // If another request with the same key is in-flight, wait for it to finish
  const inflight = inFlightLocks.get(compositeKey);
  if (inflight) {
    await inflight;
  }

  const existing = idempotencyStore.get(compositeKey);
  if (existing) {
    if (existing.requestBodyHash !== bodyHash) {
      return { type: "CONFLICT", existingHash: existing.requestBodyHash };
    }
    return { type: "CACHED", record: existing };
  }

  // Atomically acquire the in-flight lock before returning NEW.
  // No await follows this point, so no other request can slip through
  // checkIdempotent with the same compositeKey before the lock is visible.
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  inFlightLocks.set(compositeKey, promise);
  const unlock = (): void => {
    inFlightLocks.delete(compositeKey);
    resolve();
  };

  return { type: "NEW", unlock };
}

/**
 * Persist the response for a completed idempotent request.
 */
export function completeIdempotent(
  key: string,
  endpoint: string,
  bodyHash: string,
  status: number,
  body: unknown
): void {
  const now = new Date();
  const expires = new Date(now.getTime() + 24 * 60 * 60 * 1000); // 24h TTL
  idempotencyStore.set(`${endpoint}:${key}`, {
    key,
    endpoint,
    requestBodyHash: bodyHash,
    responseStatus: status,
    responseBody: body,
    createdAt: now,
    expiresAt: expires,
  });
}

// ─── Payment Store ────────────────────────────────────────────────────────────

export const paymentStore = new Map<string, PaymentRecord>();

// ─── Webhook Deduplication Store ─────────────────────────────────────────────

export const processedWebhooks = new Set<string>();

// ─── Reset (for test isolation) ───────────────────────────────────────────────

export function resetStores(): void {
  idempotencyStore.clear();
  inFlightLocks.clear();
  paymentStore.clear();
  processedWebhooks.clear();
}
