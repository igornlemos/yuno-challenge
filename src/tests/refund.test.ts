import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { server, resetStores } from "../server/setup.js";
import * as client from "./helpers/client.js";
import { PaymentState } from "../types/payment.js";
import type { RefundReason } from "../types/payment.js";

const authRequest = () => ({
  amount: 8000,
  currency: "EUR" as const,
  paymentMethodId: "pm_test_mc",
  merchantId: "mer_002",
});

async function authorizeAndCapture() {
  const auth = await client.authorize(authRequest(), randomUUID());
  await client.capture({ paymentId: auth.id }, randomUUID());
  return auth;
}

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => { resetStores(); });
afterEach(() => { server.resetHandlers(); });
afterAll(() => server.close());

// ─── Happy path ───────────────────────────────────────────────────────────────

describe("POST /refund — happy path", () => {
  it("refunds a CAPTURED payment and returns REFUNDED state", async () => {
    const auth = await authorizeAndCapture();
    const refundKey = randomUUID();

    const result = await client.refund(
      { paymentId: auth.id, amount: 8000, reason: "requested_by_customer" },
      refundKey
    );

    expect(result.state).toBe(PaymentState.REFUNDED);
    expect(result.paymentId).toBe(auth.id);
    expect(result.refundedAmount).toBe(8000);
    expect(result.idempotencyKey).toBe(refundKey);
    expect(result.refundedAt).toBeDefined();
    expect(result.replayed).toBeUndefined();
  });

  it("returns replayed:true on duplicate refund with same key and body", async () => {
    const auth = await authorizeAndCapture();
    const refundKey = randomUUID();
    const refundBody = { paymentId: auth.id, amount: 8000, reason: "duplicate" as RefundReason };

    const first = await client.refund(refundBody, refundKey);
    const second = await client.refund(refundBody, refundKey);

    expect(second.id).toBe(first.id);
    expect(second.refundedAmount).toBe(first.refundedAmount);
    expect(second.replayed).toBe(true);
  });

  it("supports all valid refund reasons", async () => {
    const reasons: RefundReason[] = ["duplicate", "fraudulent", "requested_by_customer"];

    for (const reason of reasons) {
      const auth = await authorizeAndCapture();
      const result = await client.refund(
        { paymentId: auth.id, amount: 8000, reason },
        randomUUID()
      );
      expect(result.state).toBe(PaymentState.REFUNDED);
    }
  });
});

// ─── State transition enforcement ────────────────────────────────────────────

describe("POST /refund — invalid state transitions", () => {
  it("returns 409 INVALID_STATE_TRANSITION when refunding an AUTHORIZED (non-CAPTURED) payment", async () => {
    const auth = await client.authorize(authRequest(), randomUUID());

    const response = await client.refundRaw(
      { paymentId: auth.id, amount: 8000, reason: "duplicate" },
      randomUUID()
    );
    const body = await response.json() as { code: string };

    expect(response.status).toBe(409);
    expect(body.code).toBe("INVALID_STATE_TRANSITION");
  });

  it("returns 409 INVALID_STATE_TRANSITION when refunding an already REFUNDED payment (new key)", async () => {
    const auth = await authorizeAndCapture();
    await client.refund(
      { paymentId: auth.id, amount: 8000, reason: "duplicate" },
      randomUUID()
    );

    const response = await client.refundRaw(
      { paymentId: auth.id, amount: 8000, reason: "duplicate" },
      randomUUID()
    );
    const body = await response.json() as { code: string };

    expect(response.status).toBe(409);
    expect(body.code).toBe("INVALID_STATE_TRANSITION");
  });

  it("returns 404 PAYMENT_NOT_FOUND for nonexistent paymentId", async () => {
    const response = await client.refundRaw(
      { paymentId: "pay_ghost", amount: 100, reason: "duplicate" },
      randomUUID()
    );
    const body = await response.json() as { code: string };

    expect(response.status).toBe(404);
    expect(body.code).toBe("PAYMENT_NOT_FOUND");
  });

  it("returns 422 MISSING_IDEMPOTENCY_KEY when header is absent", async () => {
    const response = await client.refundWithoutKey({
      paymentId: "pay_123",
      amount: 100,
      reason: "duplicate",
    });
    const body = await response.json() as { code: string };

    expect(response.status).toBe(422);
    expect(body.code).toBe("MISSING_IDEMPOTENCY_KEY");
  });
});
