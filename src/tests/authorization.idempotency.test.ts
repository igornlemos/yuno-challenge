import { describe, expect, it } from "vitest";
import { agent, useMsw } from "./helpers/setup.js";
import { makeIdempotencyKey } from "./factories/idempotency-key.factory.js";
import { makeAuthorizeBody } from "./factories/payment.factory.js";

useMsw();

// ─── Category 1: Same key → only one transaction ───────────────────────────

describe("POST /authorize — idempotency: same key replay", () => {
  it("first call returns 201, second call returns 200 with replayed:true and same id", async () => {
    const key = makeIdempotencyKey();
    const body = makeAuthorizeBody();

    const first = await agent.post("/authorize").set("Idempotency-Key", key).send(body);
    const second = await agent.post("/authorize").set("Idempotency-Key", key).send(body);

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.replayed).toBe(true);
    expect(second.body.id).toBe(first.body.id);
  });

  it("replayed response body equals original plus replayed:true", async () => {
    const key = makeIdempotencyKey();
    const body = makeAuthorizeBody();

    const first = await agent.post("/authorize").set("Idempotency-Key", key).send(body);
    const second = await agent.post("/authorize").set("Idempotency-Key", key).send(body);

    expect(second.body).toEqual({ ...first.body, replayed: true });
  });

  it("different keys produce different payment IDs (one record per key)", async () => {
    const body = makeAuthorizeBody();

    const r1 = await agent.post("/authorize").set("Idempotency-Key", makeIdempotencyKey()).send(body);
    const r2 = await agent.post("/authorize").set("Idempotency-Key", makeIdempotencyKey()).send(body);

    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    expect(r1.body.id).not.toBe(r2.body.id);
  });
});

// ─── Category 2: Timeout then retry ───────────────────────────────────────

describe("POST /authorize — idempotency: timeout-then-retry safety", () => {
  it("retry with same key returns cached response (replayed:true, same id)", async () => {
    const key = makeIdempotencyKey();
    const body = makeAuthorizeBody();

    // First call: server processes and caches the result
    const first = await agent.post("/authorize").set("Idempotency-Key", key).send(body);
    expect(first.status).toBe(201);

    // Second call models a client retry after a client-side timeout where the server
    // may or may not have already processed the first request. The 200+replayed response
    // proves idempotency protects against double-charges regardless of network uncertainty.
    const retry = await agent.post("/authorize").set("Idempotency-Key", key).send(body);
    expect(retry.status).toBe(200);
    expect(retry.body.replayed).toBe(true);
    expect(retry.body.id).toBe(first.body.id);
  });
});

// ─── Category 3: Same key different body → 409 ────────────────────────────

describe("POST /authorize — idempotency: key reuse with different body", () => {
  it("returns 409 IDEMPOTENCY_KEY_REUSE when same key used with different amount", async () => {
    const key = makeIdempotencyKey();
    await agent.post("/authorize").set("Idempotency-Key", key).send(makeAuthorizeBody());

    const conflict = await agent
      .post("/authorize")
      .set("Idempotency-Key", key)
      .send(makeAuthorizeBody({ amount: 99_999 }));

    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe("IDEMPOTENCY_KEY_REUSE");
  });

  it("returns 409 IDEMPOTENCY_KEY_REUSE when same key used with different currency", async () => {
    const key = makeIdempotencyKey();
    await agent.post("/authorize").set("Idempotency-Key", key).send(makeAuthorizeBody({ currency: "USD" }));

    const conflict = await agent
      .post("/authorize")
      .set("Idempotency-Key", key)
      .send(makeAuthorizeBody({ currency: "EUR" }));

    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe("IDEMPOTENCY_KEY_REUSE");
  });

  it("returns 422 MISSING_IDEMPOTENCY_KEY when Idempotency-Key header is absent", async () => {
    const response = await agent.post("/authorize").send(makeAuthorizeBody());

    expect(response.status).toBe(422);
    expect(response.body.code).toBe("MISSING_IDEMPOTENCY_KEY");
  });
});
