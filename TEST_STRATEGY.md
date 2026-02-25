# TEST_STRATEGY.md — FlavorBox Payment System

> **Audience**: Engineers, SREs, and reviewers inheriting this codebase.
> **Purpose**: Explain why the double-charge incident happened, how the test suite is structured to prevent it, and what gaps still exist.

---

## 1. Incident Analysis

### What happened

FlavorBox suffered a double-charge incident. Two concurrent capture requests arrived for the same `paymentId` but carried **different** idempotency keys. Both returned HTTP 200. The customer was charged twice.

### Exact failure sequence

```
T+0ms    Request A: POST /capture  { paymentId: "pay_xyz", amount: 5000 }
                    Idempotency-Key: key-A
         Request B: POST /capture  { paymentId: "pay_xyz", amount: 5000 }
                    Idempotency-Key: key-B

T+0ms    A: checkIdempotent("key-A", ...)  → NEW   (key-A unseen)
T+0ms    B: checkIdempotent("key-B", ...)  → NEW   (key-B unseen)

T+0ms    A: lockIdempotent("key-A")        → acquires lock on key-A
T+0ms    B: lockIdempotent("key-B")        → acquires lock on key-B
                                              (different key — no wait)

T+1ms    A: paymentStore.get("pay_xyz")    → { state: AUTHORIZED }
T+1ms    B: paymentStore.get("pay_xyz")    → { state: AUTHORIZED }
                                              (both see AUTHORIZED — no lock)

T+2ms    A: VALID_TRANSITIONS[AUTHORIZED]  → ["capture", "void", "fail"] ✓
T+2ms    B: VALID_TRANSITIONS[AUTHORIZED]  → ["capture", "void", "fail"] ✓
                                              (both pass the guard)

T+3ms    A: payment.state = CAPTURED       → paymentStore mutated
T+3ms    B: payment.state = CAPTURED       → paymentStore mutated again
                                              (second write wins silently)

T+4ms    A → HTTP 200 { state: CAPTURED, capturedAmount: 5000 }
T+4ms    B → HTTP 200 { state: CAPTURED, capturedAmount: 5000 }
```

Both requests completed successfully. No error code was produced. The customer was charged **5000** twice.

### Root cause: scope mismatch

The in-flight lock system in `store.ts` operates at **request scope** (keyed by idempotency key). Payment state lives in `paymentStore`, which is keyed by **resource scope** (`paymentId`). There is no lock preventing two concurrent requests with *different* keys from reading and writing the same payment record simultaneously.

```
┌─────────────────────────────────────────────────────┐
│  inFlightLocks: Map<idempotencyKey, Promise<void>>  │  ← request scope
│  paymentStore:  Map<paymentId,      PaymentRecord>  │  ← resource scope
└─────────────────────────────────────────────────────┘
         ↑
     No bridge between these two scopes.
     State-machine guard is read-modify-write without
     a resource-level critical section.
```

The critical section in `captureHandler` (`handlers.ts:141–153`) is:

```typescript
// handlers.ts:141-153 — NOT protected against cross-key concurrency
const validTransitions = VALID_TRANSITIONS[payment.state];   // READ
if (!validTransitions.includes("capture")) {
  return errorResponse(409, "INVALID_STATE_TRANSITION", ...);
}
payment.state = PaymentState.CAPTURED;                        // WRITE
```

Both requests pass the guard before either completes the write.

### Why monitoring missed it

Both requests returned HTTP 200. There were no 4xx or 5xx responses. Application error-rate dashboards showed nothing. The anomaly was only visible at the **data layer**: `capturedAt` was written twice on the same record, and two settlement events appeared downstream for the same `paymentId`. Standard API monitoring does not alert on duplicate state writes that both succeed.

---

## 2. Testing Philosophy

### Why API integration layer (not unit or E2E)

The system has **no UI surface**. E2E tests are inapplicable. The risk profile is dominated by **correctness under concurrency** — a property that requires real Promise scheduling against real handler logic. Unit tests of individual functions (e.g., `hashBody`, `VALID_TRANSITIONS`) cannot reproduce interleaving between two concurrent HTTP requests.

MSW intercepts `fetch` calls inside the same Node.js process, which means:

- Handlers execute with real TypeScript logic (no mocks, no stubs for the critical paths).
- `Promise.all()` submits multiple requests to the same event loop, reproducing microtask-level races.
- `inFlightLocks` and `paymentStore` are the actual in-memory stores used by handlers — not test doubles.

This makes MSW in-process the **only layer** where the double-charge race can be reproduced and asserted against.

### Why capture/refund is the highest priority

Authorization creates a hold; it can be voided. Refunds are customer-facing reversals. **Capture** moves money. A double-capture means a real charge hits the payment network twice. It is:

- Irreversible without manual intervention and potential chargeback fees.
- Silent from an HTTP perspective (both return 200).
- The highest-severity class of payment bug.

Every test file that touches capture treats it as a correctness-critical path. State-machine and concurrency tests are biased toward the AUTHORIZED → CAPTURED transition accordingly.

---

## 3. Test Pyramid Allocation

```
                        ┌──────────────────────┐
                        │  E2E / UI  (0%)      │  No UI surface
                        ├──────────────────────┤
                        │  State Machine (15%) │  Full transition matrix
                        ├──────────────────────┤
                        │  Concurrency   (25%) │  4th layer — timing
                        ├──────────────────────┤
                        │  Integration   (55%) │  All HTTP flows
                        ├──────────────────────┤
                        │  Unit           (5%) │  hashBody, VALID_TRANSITIONS
                        └──────────────────────┘
```

| Layer | % | Rationale |
|---|---|---|
| Unit | 5% | `hashBody` determinism, `VALID_TRANSITIONS` completeness — functions with no external dependencies. Fast. Narrow. |
| Integration | 55% | All HTTP flows: happy path, 4xx/5xx errors, idempotency rules (NEW/CACHED/CONFLICT), state transitions. One test per documented contract row. |
| Concurrency / Race | 25% | A 4th layer not found in the classic pyramid. Tests timing properties impossible to verify sequentially. The incident vector lives here. |
| State Machine Exhaustive | 15% | Full 6×5 transition matrix. Every BLOCKED cell is a test — not just the ALLOWED ones. Guards `VALID_TRANSITIONS` against future regression. |
| E2E / UI | 0% | There is no UI. In-process MSW already executes real handler code. True E2E adds no signal and adds flakiness. |

---

## 4. Edge Cases Prioritized

### 4a. Cross-key same-paymentId capture (the incident vector)

**This is the missing test.** The existing race-condition suite covers same-key concurrency thoroughly (5 concurrent same-key authorizations, in-flight lock behavior, same-key reuse conflicts). It does not cover two concurrent capture requests with **different** keys targeting the **same** `paymentId`.

Expected outcome with a correct per-resource lock:
```
statuses: [200, 409]    // one CAPTURED, one INVALID_STATE_TRANSITION
```

Actual outcome with current code:
```
statuses: [200, 200]    // both CAPTURED — double-charge
```

The test pattern that would have caught this:

```typescript
// The missing test
it("concurrent captures with different keys on same paymentId: only one succeeds", async () => {
  const authKey = randomUUID();
  const auth = await client.authorize(baseRequest(), authKey);

  const captureKey1 = randomUUID();
  const captureKey2 = randomUUID();

  const [r1, r2] = await Promise.allSettled([
    client.captureRaw({ paymentId: auth.id }, captureKey1),
    client.captureRaw({ paymentId: auth.id }, captureKey2),
  ]);

  const statuses = [r1, r2].map(r =>
    r.status === "fulfilled" ? r.value.status : null
  ).sort();

  // Exactly one capture must succeed; the other must see INVALID_STATE_TRANSITION
  expect(statuses).toEqual([200, 409]);   // ← would have been [200, 200] before fix
});
```

The assertion `[200, 409]` cannot be satisfied by any adjustment to the idempotency key logic. It requires per-resource (per-`paymentId`) locking.

### 4b. Timeout and retry (3 sub-cases)

**Sub-case 1 — Server did not process the request**
Client times out; server never began processing. Retry with the same idempotency key is safe: the key is unseen, handler processes it fresh, returns 201/200. No double-charge.

**Sub-case 2 — Server processed; response was lost**
Server completed the operation and stored the idempotency record before the client's connection dropped. Retry with the same key hits `checkIdempotent → CACHED`, returns the original response with `replayed: true`. No double-charge.

**Sub-case 3 — Retry with a new key (client bug)**
If the client generates a new idempotency key for the retry, the server treats it as a NEW request. If the payment is already CAPTURED, the state-machine guard should reject the second capture with 409 INVALID_STATE_TRANSITION — but only if per-resource locking is correct (see §4a).

These three sub-cases map to distinct test scenarios in `race-conditions.test.ts` covering timeout simulation, the `replayed: true` path, and manual retry loops with the same key.

### 4c. State machine: full transition matrix with blocked cells

The VALID_TRANSITIONS table in `payment.ts` defines 6 states × 5 transitions = 30 cells. The integration tests assert every ALLOWED transition. The state-machine test file (`state-machine.test.ts`) must also assert every **BLOCKED** cell: e.g., `CAPTURED → capture` must return 409 INVALID_STATE_TRANSITION, not silently succeed. Blocked transitions are as important as allowed ones — they enforce the invariant that a payment cannot be captured twice even in the sequential case.

```
Full matrix (A = allowed, B = blocked):

            authorize  capture  refund   void    fail
PENDING         A         B       B       B       A
AUTHORIZED      B         A       B       A       A
CAPTURED        B         B       A       B       B   ← capture blocked here
REFUNDED        B         B       B       B       B
VOIDED          B         B       B       B       B
FAILED          B         B       B       B       B
```

Every B cell in the CAPTURED row and below is a regression guard against the double-charge path.

### 4d. Webhook concurrent same-eventId delivery

The webhook handler uses a synchronous `Set.has()` + `Set.add()` pattern (`handlers.ts:241–243`):

```typescript
const alreadyProcessed = processedWebhooks.has(body.eventId);
if (!alreadyProcessed) {
  processedWebhooks.add(body.eventId);
}
```

In Node.js, `Set.has` and `Set.add` are synchronous operations executed atomically within a single turn of the event loop. Between `has` and `add` there is no `await`, so no other microtask can interleave. Two concurrent webhook deliveries with the same `eventId` will serialize at the event loop level: one sees `has → false`, adds it; the second sees `has → true`. Unlike the capture handler, there is no async gap in this critical section. The test verifying concurrent same-`eventId` delivery should confirm that exactly one response has `alreadyProcessed: false`.

---

## 5. Concurrency Strategy

### How Node.js microtask scheduling enables race reproduction

`Promise.all([req1, req2])` submits both fetch calls to the microtask queue before either handler's first `await` resolves. In practice:

1. Both handlers start executing synchronously up to their first `await` (`request.json()`).
2. Both calls to `checkIdempotent` are initiated before either returns.
3. If the keys are different, neither waits for the other's in-flight lock.
4. Both proceed past the state-machine guard concurrently.

This is not a timing-dependent flake — it is a deterministic property of Node.js's cooperative multitasking. The race can be reproduced in any test run.

### Canonical correctness signal: "exactly one non-replayed"

For same-key concurrent requests, the canonical assertion is:

```typescript
const notReplayed = results.filter(r => r.value.replayed === undefined);
const replayed    = results.filter(r => r.value.replayed === true);
expect(notReplayed.length).toBe(1);
expect(replayed.length).toBe(N - 1);
```

This is more robust than asserting on a specific index, because scheduler order is not guaranteed. It asserts the **invariant** (exactly one mutation) rather than a specific ordering.

For cross-key requests on the same resource, the canonical correctness signal is:

```typescript
const statuses = responses.map(r => r.status).sort();
expect(statuses).toEqual([200, 409]);
```

One request may succeed; exactly one must be rejected.

### delay(10ms) stagger for in-flight lock path

The in-flight lock test (`Tier 2: In-flight lock`) uses a 10ms stagger:

```typescript
client.delay(10).then(() => client.authorize(request, sharedKey))
```

This ensures the second request arrives **while the first is still in-flight** (after `lockIdempotent` is called but before `unlock()` runs), specifically exercising the `await inflight` path in `checkIdempotent`. Without the stagger, both requests might complete the lock-check before either acquires the lock.

### Cross-key assertion pattern

When testing the incident vector directly, assert on the sorted status array rather than individual request outcomes:

```typescript
// Wrong — assumes ordering
expect(r1.status).toBe(200);
expect(r2.status).toBe(409);

// Correct — order-independent
expect([r1.status, r2.status].sort()).toEqual([200, 409]);
```

---

## 6. Test Data Strategy

### Factory functions prevent shared-reference mutation

Test fixtures are defined as factory functions `() => ({...})`, never as plain object constants:

```typescript
// Wrong — all tests share the same object reference
const baseRequest = { amount: 10000, currency: "USD", ... };

// Correct — each call returns a fresh object
const baseRequest = () => ({ amount: 10000, currency: "USD" as const, ... });
```

In race-condition tests that submit multiple requests concurrently, shared references can cause one test's mutation to bleed into another. Factory functions eliminate this class of bug.

### randomUUID() for idempotency keys

Every test generates its own idempotency keys with `randomUUID()`. This is intentional — it ensures no key from a previous test (even a failed one) can accidentally hit the CACHED path in a subsequent test. Key variable naming conventions:

- `sharedKey` — a single key shared across multiple concurrent requests (same-key tests).
- `captureKey1`, `captureKey2` — distinct keys for cross-key concurrency tests.
- `authKey` — the key used for the authorize step, distinct from capture/refund keys.

### resetStores() in afterEach provides total isolation

`resetStores()` (`store.ts:102–107`) clears all four stores:

```typescript
idempotencyStore.clear();    // Clears all cached responses and TTL records
inFlightLocks.clear();       // Clears any locks left by a failed/timed-out handler
paymentStore.clear();        // Clears all payment records
processedWebhooks.clear();   // Clears webhook deduplication state
```

This is called in `afterEach` (not `afterAll`) so every test starts from a clean slate regardless of what the previous test did. Calling it in `afterAll` would leave state contamination across tests within the same file.

### forks pool as a second isolation layer

`vitest.config.ts` sets `pool: "forks"`, which runs each test **file** in a separate V8 process via `child_process.fork`. This means:

- The in-memory stores are completely independent between files.
- A crash or unhandled rejection in one test file cannot corrupt the store state seen by another.
- `pool: "forks"` is slower than `pool: "threads"` because it spawns processes instead of threads, but it avoids the shared-memory hazards that threads introduce in a stateful in-memory system.

`resetStores()` handles intra-file isolation; `pool: "forks"` handles inter-file isolation. Both are required.

---

## 7. CI/CD Strategy

### Recommended 4-job pipeline

```
┌─────────────────┐     ┌──────────────────────┐     ┌──────────────────────┐
│  type-check     │────▶│  unit + integration   │────▶│  coverage gate       │
│  tsc --noEmit   │     │  vitest run --pool    │     │  lines ≥ 90%         │
│  ~10s           │     │    forks              │     │  functions ≥ 90%     │
└─────────────────┘     │  ~30s                 │     │  branches ≥ 85%      │
                        └──────────────────────┘     └──────────────────────┘
                                                              │
                        ┌─────────────────────────────────────┘
                        ▼
                ┌────────────────────────┐
                │  race conditions       │
                │  vitest run            │
                │    race-conditions.    │
                │    test.ts             │
                │  timeout: 60s          │
                │  retries: 3            │
                └────────────────────────┘
```

Race-condition tests are isolated to a separate job for two reasons:

1. They require a longer timeout (the 15s per-test timeout in `vitest.config.ts` is tight for multi-request scenarios with delays).
2. Flake detection: the race job runs 3 times before marking the build red. A single race failure is infrastructure noise; consistent failure across 3 runs means a real regression.

### Per-file coverage floors

The global thresholds (90/90/85) should be supplemented with per-file floors:

| File | Lines | Functions | Branches |
|---|---|---|---|
| `src/server/handlers.ts` | 100% | 100% | — |
| `src/server/store.ts` | 100% | 100% | — |
| `src/types/payment.ts` | — | — | — |

`handlers.ts` and `store.ts` are the blast-radius files for the double-charge class of bugs. 100% line coverage on these files ensures every error path (404, 409, 422, the CACHED branch, the CONFLICT branch) is exercised by at least one test.

### Operational alert: capture count per paymentId

Add a metric: **capture events per paymentId > 1**. If the payment processor receives two `CAPTURED` records for the same `paymentId` within any settlement window, page immediately. This is the runtime equivalent of the missing test — a last-resort detection that fires even if the idempotency logic fails in production.

---

## 8. How This Suite Would Have Prevented the Incident

### The specific missing test

The test file `race-conditions.test.ts` covers:

- 5 concurrent same-key authorizations (`Tier 1`)
- In-flight lock behavior with staggered second request (`Tier 2`)
- Key reuse with different body — concurrent (`Tier 3`)
- Timeout-and-retry scenarios

It does **not** cover: two concurrent captures with **different idempotency keys** targeting the **same paymentId**.

### The assertion that would have failed

With the missing test in place, the assertion would be:

```typescript
expect([r1.status, r2.status].sort()).toEqual([200, 409]);
```

With the current implementation, this assertion would receive:

```
Expected: [200, 409]
Received: [200, 200]   ← both succeeded → double-charge confirmed
```

The test would have turned red on first run. The PR adding the capture handler would not have merged.

### Why the fix is unambiguous

The failing assertion `[200, 409]` cannot be satisfied by any change to the idempotency key logic, TTL, body hashing, or the in-flight lock mechanism. It can **only** be satisfied by adding a per-resource (per-`paymentId`) critical section around the state-machine read-modify-write. The test dictates the fix precisely:

```
Per-resource lock on paymentId must be held across:
  paymentStore.get(paymentId)           // read
  VALID_TRANSITIONS[payment.state]      // guard check
  payment.state = PaymentState.CAPTURED // write
```

No other architectural change satisfies the constraint.

---

## 9. Future Improvements

### Per-resource lock test suite

The immediate fix adds a per-`paymentId` lock. Once implemented, add a dedicated suite:

- 10-way concurrent captures on the same paymentId: exactly 1 returns `{ state: CAPTURED }`, exactly 9 return 409.
- Lock-crash resilience: if the handler throws inside the resource lock's critical section, the lock must be released (verify via `finally`). Subsequent requests on the same paymentId must not deadlock.

### Distributed lock validation

The in-memory `Map<string, Promise<void>>` lock works within a single process. Any horizontal scaling (multiple Node processes, Lambda concurrency) removes this protection. The next step is Redis SET NX with a TTL:

```
SET lock:paymentId:{id} 1 NX PX 5000
```

The test suite would need a mock Redis (e.g., `ioredis-mock`) and should validate:

- Lock acquired: request proceeds.
- Lock not acquired within N ms: request returns 409 or 503 (configurable).
- Lock TTL expiry: subsequent request can acquire the lock after the original holder crashed.
- Degradation: if Redis is unavailable, fail open (allow the request, accept the race risk) or fail closed (reject), documented explicitly.

### Property-based testing for state machine

Replace the hand-written transition matrix with a property-based suite using [fast-check](https://fast-check.dev/):

```typescript
fc.property(
  fc.array(fc.constantFrom("authorize", "capture", "refund", "void", "fail")),
  (operations) => {
    // Apply each operation in sequence; verify final state is reachable
    // from PENDING via VALID_TRANSITIONS. Any operation not in VALID_TRANSITIONS
    // for the current state must return 409, never mutate state.
  }
)
```

This generates thousands of arbitrary operation sequences and verifies the state machine invariants exhaustively, catching gaps in the hand-written matrix.

### Chaos engineering

Insert `throw` at specific execution points inside handlers to verify `finally` block guarantees:

| Injection point | Expected invariant |
|---|---|
| After `lockIdempotent(key)`, before `paymentStore.get` | Lock is released; next request on same key processes normally |
| After state read, before state write | Payment remains in original state; next request can complete the transition |
| After state write, before `completeIdempotent` | Payment is in new state but idempotency record is missing; retry with same key re-executes |

The last case is the most dangerous: if `completeIdempotent` fails after `payment.state = CAPTURED`, a retry with the same key will not find a CACHED record (result: NEW), will attempt to capture again, and will hit the state-machine guard (409 INVALID_STATE_TRANSITION) — which is safe. This path should be an explicit test.

---

*Last updated: 2026-02-25*
*Authors: Engineering — Payments Infrastructure*
