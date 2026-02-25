import { describe, expect, it } from "vitest";
import { agent, useMsw } from "./helpers/setup.js";
import { makeIdempotencyKey } from "./factories/idempotency-key.factory.js";
import { makeAuthorizeBody } from "./factories/payment.factory.js";

useMsw();

// MSW runs in-process; Promise.all yields control between requests at microtask
// checkpoints. inFlightLocks (Map<string, Promise<void>>) in src/server/store.ts
// serialises concurrent same-key requests — that locking mechanism is under test here.

describe("Race conditions — concurrent same-key requests", () => {
  it("two simultaneous same-key authorizations return the same payment id", async () => {
    const key = makeIdempotencyKey();
    const body = makeAuthorizeBody();

    const [r1, r2] = await Promise.all([
      agent.post("/authorize").set("Idempotency-Key", key).send(body),
      agent.post("/authorize").set("Idempotency-Key", key).send(body),
    ]);

    // One may be the original (201) and the other the replay (200), or both may
    // see the cached response depending on scheduling. Core guarantee: same id.
    expect(r1.body.id).toBe(r2.body.id);
  });

  it("concurrent same-key responses are semantically equal (ignoring replayed flag)", async () => {
    const key = makeIdempotencyKey();
    const body = makeAuthorizeBody();

    const [r1, r2] = await Promise.all([
      agent.post("/authorize").set("Idempotency-Key", key).send(body),
      agent.post("/authorize").set("Idempotency-Key", key).send(body),
    ]);

    const { replayed: _r1, ...r1Body } = r1.body as Record<string, unknown>;
    const { replayed: _r2, ...r2Body } = r2.body as Record<string, unknown>;
    expect(r1Body).toEqual(r2Body);
  });

  it("different keys produce different payment IDs under concurrent load", async () => {
    const body = makeAuthorizeBody();

    const [r1, r2] = await Promise.all([
      agent.post("/authorize").set("Idempotency-Key", makeIdempotencyKey()).send(body),
      agent.post("/authorize").set("Idempotency-Key", makeIdempotencyKey()).send(body),
    ]);

    expect(r1.body.id).not.toBe(r2.body.id);
  });

  it("five concurrent same-key requests all return the same payment id", async () => {
    const key = makeIdempotencyKey();
    const body = makeAuthorizeBody();

    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        agent.post("/authorize").set("Idempotency-Key", key).send(body)
      )
    );

    const ids = responses.map((r) => r.body.id as string);
    expect(new Set(ids).size).toBe(1);
  });
});
