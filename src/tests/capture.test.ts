import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { server, resetStores } from "../server/setup.js";
import * as client from "./helpers/client.js";
import { PaymentState } from "../types/payment.js";

const authRequest = () => ({
  amount: 5000,
  currency: "USD" as const,
  paymentMethodId: "pm_test_visa",
  merchantId: "mer_001",
});

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => { resetStores(); });
afterEach(() => { server.resetHandlers(); });
afterAll(() => server.close());

// ─── Happy path ───────────────────────────────────────────────────────────────

describe("POST /capture — happy path", () => {
  it("captures an AUTHORIZED payment and returns CAPTURED state", async () => {
    const authKey = randomUUID();
    const auth = await client.authorize(authRequest(), authKey);

    const captureKey = randomUUID();
    const result = await client.capture({ paymentId: auth.id }, captureKey);

    expect(result.state).toBe(PaymentState.CAPTURED);
    expect(result.capturedAmount).toBe(5000);
    expect(result.idempotencyKey).toBe(captureKey);
    expect(result.capturedAt).toBeDefined();
    expect(result.replayed).toBeUndefined();
  });

  it("returns replayed:true on duplicate capture with same key and body", async () => {
    const auth = await client.authorize(authRequest(), randomUUID());
    const captureKey = randomUUID();

    const first = await client.capture({ paymentId: auth.id }, captureKey);
    const second = await client.capture({ paymentId: auth.id }, captureKey);

    expect(second.id).toBe(first.id);
    expect(second.capturedAmount).toBe(first.capturedAmount);
    expect(second.replayed).toBe(true);
  });

  it("allows partial capture with explicit amount", async () => {
    const auth = await client.authorize(authRequest(), randomUUID());
    const result = await client.capture({ paymentId: auth.id, amount: 2500 }, randomUUID());

    expect(result.capturedAmount).toBe(2500);
    expect(result.state).toBe(PaymentState.CAPTURED);
  });
});

// ─── State transition enforcement ────────────────────────────────────────────

describe("POST /capture — invalid state transitions", () => {
  it("returns 409 INVALID_STATE_TRANSITION when capturing already CAPTURED payment (new key)", async () => {
    const auth = await client.authorize(authRequest(), randomUUID());
    await client.capture({ paymentId: auth.id }, randomUUID());

    // New key = new request, not a replay
    const response = await client.captureRaw({ paymentId: auth.id }, randomUUID());
    const body = await response.json() as { code: string };

    expect(response.status).toBe(409);
    expect(body.code).toBe("INVALID_STATE_TRANSITION");
  });

  it("returns 404 PAYMENT_NOT_FOUND for nonexistent paymentId", async () => {
    const response = await client.captureRaw({ paymentId: "pay_nonexistent" }, randomUUID());
    const body = await response.json() as { code: string };

    expect(response.status).toBe(404);
    expect(body.code).toBe("PAYMENT_NOT_FOUND");
  });

  it("returns 422 MISSING_IDEMPOTENCY_KEY when header is absent", async () => {
    const response = await client.captureWithoutKey({ paymentId: "pay_123" });
    const body = await response.json() as { code: string };

    expect(response.status).toBe(422);
    expect(body.code).toBe("MISSING_IDEMPOTENCY_KEY");
  });

  it("returns 409 IDEMPOTENCY_KEY_REUSE on key reuse with different paymentId", async () => {
    const auth = await client.authorize(authRequest(), randomUUID());
    const captureKey = randomUUID();

    await client.capture({ paymentId: auth.id }, captureKey);

    const auth2 = await client.authorize(authRequest(), randomUUID());
    const response = await client.captureRaw({ paymentId: auth2.id }, captureKey);
    const body = await response.json() as { code: string };

    expect(response.status).toBe(409);
    expect(body.code).toBe("IDEMPOTENCY_KEY_REUSE");
  });
});
