import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { server, resetStores } from "../server/setup.js";
import * as client from "./helpers/client.js";
import { PaymentState, VALID_TRANSITIONS } from "../types/payment.js";

const baseAuth = () => ({
  amount: 12000,
  currency: "GBP" as const,
  paymentMethodId: "pm_test_state",
  merchantId: "mer_state",
});

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  resetStores();
});
afterAll(() => server.close());

// ─── Full state machine coverage ──────────────────────────────────────────────

describe("State machine — PENDING → AUTHORIZED", () => {
  it("authorize returns 201 AUTHORIZED (PENDING → AUTHORIZED transition)", async () => {
    const result = await client.authorize(baseAuth(), randomUUID());
    expect(result.state).toBe(PaymentState.AUTHORIZED);
  });
});

describe("State machine — AUTHORIZED → CAPTURED", () => {
  it("capture transitions AUTHORIZED payment to CAPTURED", async () => {
    const auth = await client.authorize(baseAuth(), randomUUID());
    const result = await client.capture({ paymentId: auth.id }, randomUUID());

    expect(result.state).toBe(PaymentState.CAPTURED);
    expect(result.capturedAmount).toBe(12000);
  });
});

describe("State machine — AUTHORIZED → double-capture prevention (critical double-charge vector)", () => {
  it("CAPTURED → capture with new key returns 409 INVALID_STATE_TRANSITION", async () => {
    const auth = await client.authorize(baseAuth(), randomUUID());
    await client.capture({ paymentId: auth.id }, randomUUID());

    // Attempt second capture with a NEW key — this is the double-charge vector
    const response = await client.captureRaw(
      { paymentId: auth.id },
      randomUUID() // <-- different key, so NOT a replay
    );
    const body = await response.json() as { code: string; message?: string };

    expect(response.status).toBe(409);
    expect(body.code).toBe("INVALID_STATE_TRANSITION");
  });

  it("CAPTURED → capture with SAME key returns 200 replayed (idempotent retry is safe)", async () => {
    const auth = await client.authorize(baseAuth(), randomUUID());
    const captureKey = randomUUID();

    const first = await client.capture({ paymentId: auth.id }, captureKey);
    const second = await client.capture({ paymentId: auth.id }, captureKey); // same key

    expect(second.state).toBe(PaymentState.CAPTURED);
    expect(second.id).toBe(first.id);
    expect(second.replayed).toBe(true);
  });
});

describe("State machine — CAPTURED → REFUNDED", () => {
  it("refund transitions CAPTURED payment to REFUNDED", async () => {
    const auth = await client.authorize(baseAuth(), randomUUID());
    await client.capture({ paymentId: auth.id }, randomUUID());

    const result = await client.refund(
      { paymentId: auth.id, amount: 12000, reason: "requested_by_customer" },
      randomUUID()
    );

    expect(result.state).toBe(PaymentState.REFUNDED);
    expect(result.paymentId).toBe(auth.id);
  });
});

describe("State machine — AUTHORIZED → refund (invalid: skip capture)", () => {
  it("returns 409 INVALID_STATE_TRANSITION when trying to refund an AUTHORIZED payment", async () => {
    const auth = await client.authorize(baseAuth(), randomUUID());

    const response = await client.refundRaw(
      { paymentId: auth.id, amount: 12000, reason: "duplicate" },
      randomUUID()
    );
    const body = await response.json() as { code: string };

    expect(response.status).toBe(409);
    expect(body.code).toBe("INVALID_STATE_TRANSITION");
  });
});

describe("State machine — REFUNDED → refund (terminal state)", () => {
  it("REFUNDED → refund with new key returns 409 INVALID_STATE_TRANSITION", async () => {
    const auth = await client.authorize(baseAuth(), randomUUID());
    await client.capture({ paymentId: auth.id }, randomUUID());
    await client.refund(
      { paymentId: auth.id, amount: 12000, reason: "duplicate" },
      randomUUID()
    );

    // Try to refund again with a new key
    const response = await client.refundRaw(
      { paymentId: auth.id, amount: 12000, reason: "duplicate" },
      randomUUID()
    );
    const body = await response.json() as { code: string };

    expect(response.status).toBe(409);
    expect(body.code).toBe("INVALID_STATE_TRANSITION");
  });

  it("REFUNDED → refund with SAME key returns 200 replayed", async () => {
    const auth = await client.authorize(baseAuth(), randomUUID());
    await client.capture({ paymentId: auth.id }, randomUUID());

    const refundKey = randomUUID();
    const refundBody = { paymentId: auth.id, amount: 12000, reason: "duplicate" as const };

    const first = await client.refund(refundBody, refundKey);
    const second = await client.refund(refundBody, refundKey);

    expect(second.id).toBe(first.id);
    expect(second.replayed).toBe(true);
  });
});

describe("State machine — VALID_TRANSITIONS map completeness", () => {
  it("covers all 6 states", () => {
    const states = Object.keys(PaymentState);
    const covered = Object.keys(VALID_TRANSITIONS);
    expect(covered.sort()).toEqual(states.sort());
  });
});
