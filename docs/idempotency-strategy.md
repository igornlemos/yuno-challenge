# Idempotency Strategy

## Problem Statement

A double-charge incident occurred because a payment authorization retry was issued without
an idempotency key. The payment processor treated the retry as a new, distinct authorization,
resulting in two charges to the customer.

This document defines the idempotency contract enforced across all mutating payment endpoints.

---

## Core Contract

### What is an idempotency key?

An idempotency key is a client-generated UUID sent as the `Idempotency-Key` HTTP header.
It allows clients to safely retry requests without the risk of processing the same operation
twice. The server stores the result of the first successful request and returns it verbatim
for any subsequent requests with the same key.

### Rules

| Rule | Behavior |
|------|----------|
| Same key + same body | `200 OK` with `replayed: true` |
| Same key + different body | `409 IDEMPOTENCY_KEY_REUSE` |
| Missing key | `422 MISSING_IDEMPOTENCY_KEY` |
| First request | Normal processing, `201`/`200` |

### Key properties

- **UUID format**: All keys must be valid UUIDs (use `crypto.randomUUID()` in Node.js)
- **TTL**: Keys are retained for 24 hours after creation
- **Scope**: Keys are scoped per endpoint — the same UUID can be used on `/authorize` and
  `/capture` independently without conflict
- **Body hashing**: The request body is SHA-256 hashed and stored alongside the key to detect
  body mismatches on reuse

---

## Endpoints

### POST /authorize

Initiates a payment authorization. Creates a payment in `AUTHORIZED` state.

- **Requires**: `Idempotency-Key` header
- **Success**: `201 Created` (first call), `200 OK` with `replayed: true` (replay)
- **Errors**: `402 CARD_DECLINED`, `422 MISSING_IDEMPOTENCY_KEY`, `409 IDEMPOTENCY_KEY_REUSE`

### POST /capture

Captures a previously authorized payment. Transitions `AUTHORIZED → CAPTURED`.

- **Requires**: `Idempotency-Key` header
- **Guard**: Only valid from `AUTHORIZED` state — prevents the double-charge vector where
  a captured payment is captured again with a new key
- **Success**: `200 OK` (first call), `200 OK` with `replayed: true` (replay)
- **Errors**: `409 INVALID_STATE_TRANSITION`, `404 PAYMENT_NOT_FOUND`, `422 MISSING_IDEMPOTENCY_KEY`

### POST /refund

Refunds a captured payment. Transitions `CAPTURED → REFUNDED`.

- **Requires**: `Idempotency-Key` header
- **Guard**: Only valid from `CAPTURED` state
- **Success**: `200 OK` (first call), `200 OK` with `replayed: true` (replay)

### POST /webhooks

Receives event notifications. Deduplication is based on the `eventId` field in the body
(not an HTTP header), as webhooks are delivered by external systems.

- **No idempotency key required**
- **Deduplication**: `eventId` checked against a processed-events set
- **Response**: `{ received: true, eventId, alreadyProcessed: boolean }`

---

## Implementation Details

### In-Flight Lock

The idempotency store uses a `Map<string, Promise<void>>` for in-flight locks. A boolean
flag is insufficient because:

1. A boolean is set synchronously before the first `await`
2. Between event-loop turns, a second request can read `false` and proceed
3. Using a `Promise` allows concurrent requests to `await` the first request's completion

```typescript
const inFlightLocks = new Map<string, Promise<void>>();

function lockIdempotent(key: string): () => void {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  inFlightLocks.set(key, promise);
  return () => { inFlightLocks.delete(key); resolve(); };
}
```

### Request Body Hashing

Request bodies are SHA-256 hashed before storage to detect idempotency key reuse with a
different body:

```typescript
function hashBody(body: unknown): string {
  return createHash("sha256").update(JSON.stringify(body)).digest("hex");
}
```

---

## State Machine

```
PENDING → AUTHORIZED (via /authorize)
AUTHORIZED → CAPTURED  (via /capture)
AUTHORIZED → VOIDED    (via /void — future)
AUTHORIZED → FAILED    (via failure)
CAPTURED → REFUNDED   (via /refund)
REFUNDED → (terminal)
VOIDED → (terminal)
FAILED → (terminal)
```

### Critical Double-Charge Vector

The most dangerous scenario is **CAPTURED → capture (new key)**:

```
Client captures payment    → state: CAPTURED, key: key_A
Network error occurs
Client retries capture     → NEW key (key_B)
Server sees CAPTURED state → 409 INVALID_STATE_TRANSITION ✓
```

Without state machine validation, the second capture would succeed, charging the customer twice.
The guard `VALID_TRANSITIONS[CAPTURED] = ["refund"]` prevents this regardless of the idempotency key.

---

## Test Coverage

| Scenario | Test File | Tier |
|----------|-----------|------|
| First authorization | `authorization.test.ts` | Core |
| Replay with same key | `authorization.test.ts` | Core |
| Key reuse with different body | `authorization.test.ts` | Core |
| Missing key | `authorization.test.ts` | Core |
| AUTHORIZED → CAPTURED | `capture.test.ts` | State |
| CAPTURED → capture (double-charge) | `state-machine.test.ts` | Critical |
| CAPTURED → refund | `refund.test.ts` | State |
| Webhook deduplication | `webhooks.test.ts` | Webhook |
| 5 concurrent same-key requests | `race-conditions.test.ts` | Tier 1 |
| In-flight lock | `race-conditions.test.ts` | Tier 2 |
| Key reuse different body concurrent | `race-conditions.test.ts` | Tier 3 |
| Timeout + retry (same key) | `race-conditions.test.ts` | Retry |

---

## Client Implementation Guidance

1. **Always generate a fresh UUID per logical operation** — not per HTTP request
2. **Store the key before sending the request** — so you can reuse it on retry
3. **Retry with the same key on network errors and 5xx** — safe because of idempotency
4. **Do NOT retry on 4xx errors** — these indicate a problem with the request itself
5. **Use exponential backoff** — add jitter to avoid thundering herd on retries
