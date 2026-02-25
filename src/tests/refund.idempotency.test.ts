import { describe, expect, it } from "vitest";
import { agent, useMsw } from "./helpers/setup.js";
import { makeIdempotencyKey } from "./factories/idempotency-key.factory.js";
import { makeAuthorizeBody, makeCaptureBody, makeRefundBody } from "./factories/payment.factory.js";

useMsw();

async function authorizeAndCapture(): Promise<string> {
  const authRes = await agent
    .post("/authorize")
    .set("Idempotency-Key", makeIdempotencyKey())
    .send(makeAuthorizeBody());
  const paymentId = authRes.body.id as string;

  await agent
    .post("/capture")
    .set("Idempotency-Key", makeIdempotencyKey())
    .send(makeCaptureBody(paymentId));

  return paymentId;
}

// ─── Category 1: Refund twice same key → only one refund ─────────────────

describe("POST /refund — idempotency: same key replay", () => {
  it("first refund returns 200 REFUNDED", async () => {
    const paymentId = await authorizeAndCapture();
    const key = makeIdempotencyKey();

    const first = await agent.post("/refund").set("Idempotency-Key", key).send(makeRefundBody(paymentId));

    expect(first.status).toBe(200);
    expect(first.body.state).toBe("REFUNDED");
    expect(first.body.replayed).toBeUndefined();
  });

  it("second refund with same key returns 200 REFUNDED with replayed:true and same id", async () => {
    const paymentId = await authorizeAndCapture();
    const key = makeIdempotencyKey();
    const body = makeRefundBody(paymentId);

    const first = await agent.post("/refund").set("Idempotency-Key", key).send(body);
    const second = await agent.post("/refund").set("Idempotency-Key", key).send(body);

    expect(second.status).toBe(200);
    expect(second.body.replayed).toBe(true);
    expect(second.body.id).toBe(first.body.id);
  });
});

// ─── Category 2: Refund already-refunded with new key → 409 ──────────────

describe("POST /refund — idempotency: invalid state transition", () => {
  it("refunding already-REFUNDED payment with a new key returns 409 INVALID_STATE_TRANSITION", async () => {
    const paymentId = await authorizeAndCapture();

    const key1 = makeIdempotencyKey();
    await agent.post("/refund").set("Idempotency-Key", key1).send(makeRefundBody(paymentId));

    // REFUNDED is a terminal state — no further transitions allowed
    const key2 = makeIdempotencyKey();
    const conflict = await agent
      .post("/refund")
      .set("Idempotency-Key", key2)
      .send(makeRefundBody(paymentId));

    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe("INVALID_STATE_TRANSITION");
  });

  it("original key still replays correctly after a state-transition rejection", async () => {
    const paymentId = await authorizeAndCapture();
    const key1 = makeIdempotencyKey();
    const body = makeRefundBody(paymentId);

    const first = await agent.post("/refund").set("Idempotency-Key", key1).send(body);

    // State-transition rejection with a different key — does not corrupt key1's cache
    const key2 = makeIdempotencyKey();
    await agent.post("/refund").set("Idempotency-Key", key2).send(body);

    // key1 replay must still return the original cached success response
    const replay = await agent.post("/refund").set("Idempotency-Key", key1).send(body);
    expect(replay.status).toBe(200);
    expect(replay.body.replayed).toBe(true);
    expect(replay.body.id).toBe(first.body.id);
  });
});

// ─── Category 3: Missing header → 422 ────────────────────────────────────

describe("POST /refund — idempotency: missing key", () => {
  it("returns 422 MISSING_IDEMPOTENCY_KEY when Idempotency-Key header is absent", async () => {
    const paymentId = await authorizeAndCapture();
    const response = await agent.post("/refund").send(makeRefundBody(paymentId));

    expect(response.status).toBe(422);
    expect(response.body.code).toBe("MISSING_IDEMPOTENCY_KEY");
  });
});
