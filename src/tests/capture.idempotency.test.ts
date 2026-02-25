import { describe, expect, it } from "vitest";
import { agent, useMsw } from "./helpers/setup.js";
import { makeIdempotencyKey } from "./factories/idempotency-key.factory.js";
import { makeAuthorizeBody, makeCaptureBody } from "./factories/payment.factory.js";

useMsw();

async function authorizePayment(): Promise<string> {
  const res = await agent
    .post("/authorize")
    .set("Idempotency-Key", makeIdempotencyKey())
    .send(makeAuthorizeBody());
  return res.body.id as string;
}

// ─── Category 1: Capture twice same key → only one capture ────────────────

describe("POST /capture — idempotency: same key replay", () => {
  it("first capture returns 200 CAPTURED", async () => {
    const paymentId = await authorizePayment();
    const key = makeIdempotencyKey();

    const first = await agent.post("/capture").set("Idempotency-Key", key).send(makeCaptureBody(paymentId));

    expect(first.status).toBe(200);
    expect(first.body.state).toBe("CAPTURED");
    expect(first.body.replayed).toBeUndefined();
  });

  it("second capture with same key returns 200 CAPTURED with replayed:true and same id", async () => {
    const paymentId = await authorizePayment();
    const key = makeIdempotencyKey();
    const body = makeCaptureBody(paymentId);

    const first = await agent.post("/capture").set("Idempotency-Key", key).send(body);
    const second = await agent.post("/capture").set("Idempotency-Key", key).send(body);

    expect(second.status).toBe(200);
    expect(second.body.replayed).toBe(true);
    expect(second.body.id).toBe(first.body.id);
  });
});

// ─── Category 2: Capture already-captured with new key → 409 ─────────────

describe("POST /capture — idempotency: invalid state transition", () => {
  it("capturing already-CAPTURED payment with a new key returns 409 INVALID_STATE_TRANSITION", async () => {
    const paymentId = await authorizePayment();

    const key1 = makeIdempotencyKey();
    await agent.post("/capture").set("Idempotency-Key", key1).send(makeCaptureBody(paymentId));

    // CAPTURED has no further "capture" transition — new key → not a replay, not a conflict
    const key2 = makeIdempotencyKey();
    const conflict = await agent
      .post("/capture")
      .set("Idempotency-Key", key2)
      .send(makeCaptureBody(paymentId));

    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe("INVALID_STATE_TRANSITION");
  });

  it("original key still replays correctly after a state-transition rejection", async () => {
    const paymentId = await authorizePayment();
    const key1 = makeIdempotencyKey();
    const body = makeCaptureBody(paymentId);

    const first = await agent.post("/capture").set("Idempotency-Key", key1).send(body);

    // State-transition rejection with a different key — does not corrupt key1's cache
    const key2 = makeIdempotencyKey();
    await agent.post("/capture").set("Idempotency-Key", key2).send(body);

    // key1 replay must still return the original cached success response
    const replay = await agent.post("/capture").set("Idempotency-Key", key1).send(body);
    expect(replay.status).toBe(200);
    expect(replay.body.replayed).toBe(true);
    expect(replay.body.id).toBe(first.body.id);
  });
});

// ─── Category 3: Missing header → 422 ────────────────────────────────────

describe("POST /capture — idempotency: missing key", () => {
  it("returns 422 MISSING_IDEMPOTENCY_KEY when Idempotency-Key header is absent", async () => {
    const paymentId = await authorizePayment();
    const response = await agent.post("/capture").send(makeCaptureBody(paymentId));

    expect(response.status).toBe(422);
    expect(response.body.code).toBe("MISSING_IDEMPOTENCY_KEY");
  });
});
