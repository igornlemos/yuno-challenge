import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { server, resetStores } from "../server/setup.js";
import * as client from "./helpers/client.js";
import { PaymentState } from "../types/payment.js";

const validRequest = () => ({
  amount: 10000,
  currency: "USD" as const,
  paymentMethodId: "pm_test_visa",
  merchantId: "mer_001",
  metadata: { orderId: "ord_123" },
});

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
beforeEach(() => { resetStores(); });
afterEach(() => { server.resetHandlers(); });
afterAll(() => server.close());

// ─── Happy path ───────────────────────────────────────────────────────────────

describe("POST /authorize — happy path", () => {
  it("returns 201 with AUTHORIZED state on first call", async () => {
    const key = randomUUID();
    const result = await client.authorize(validRequest(), key);

    expect(result.state).toBe(PaymentState.AUTHORIZED);
    expect(result.amount).toBe(10000);
    expect(result.currency).toBe("USD");
    expect(result.idempotencyKey).toBe(key);
    expect(result.id).toBeDefined();
    expect(result.createdAt).toBeDefined();
    expect(result.expiresAt).toBeDefined();
    expect(result.replayed).toBeUndefined();
  });

  it("returns 200 with replayed:true on duplicate request (same key + same body)", async () => {
    const key = randomUUID();
    const request = validRequest();

    const first = await client.authorize(request, key);
    const second = await client.authorize(request, key);

    expect(second.id).toBe(first.id);
    expect(second.state).toBe(PaymentState.AUTHORIZED);
    expect(second.replayed).toBe(true);
  });

  it("replayed response contains same amount and currency", async () => {
    const key = randomUUID();
    const request = validRequest();

    const first = await client.authorize(request, key);
    const second = await client.authorize(request, key);

    expect(second.amount).toBe(first.amount);
    expect(second.currency).toBe(first.currency);
  });

  it("generates unique payment IDs across different keys", async () => {
    const first = await client.authorize(validRequest(), randomUUID());
    const second = await client.authorize(validRequest(), randomUUID());

    expect(first.id).not.toBe(second.id);
  });

  it("accepts optional metadata field", async () => {
    const key = randomUUID();
    const result = await client.authorize(
      { ...validRequest(), metadata: { ref: "abc", channel: "web" } },
      key
    );
    expect(result.state).toBe(PaymentState.AUTHORIZED);
  });

  it("supports all valid currency codes", async () => {
    const currencies = ["USD", "EUR", "GBP"] as const;
    for (const currency of currencies) {
      const result = await client.authorize({ ...validRequest(), currency }, randomUUID());
      expect(result.currency).toBe(currency);
    }
  });
});

// ─── Idempotency violations ───────────────────────────────────────────────────

describe("POST /authorize — idempotency violations", () => {
  it("returns 409 IDEMPOTENCY_KEY_REUSE when same key used with different body", async () => {
    const key = randomUUID();
    await client.authorize(validRequest(), key);

    const response = await client.authorizeRaw({ ...validRequest(), amount: 99999 }, key);
    const body = await response.json() as { code: string };

    expect(response.status).toBe(409);
    expect(body.code).toBe("IDEMPOTENCY_KEY_REUSE");
  });

  it("returns 422 MISSING_IDEMPOTENCY_KEY when header is absent", async () => {
    const response = await client.authorizeWithoutKey(validRequest());
    const body = await response.json() as { code: string };

    expect(response.status).toBe(422);
    expect(body.code).toBe("MISSING_IDEMPOTENCY_KEY");
  });
});

// ─── Error paths ──────────────────────────────────────────────────────────────

describe("POST /authorize — error paths", () => {
  it("returns 402 CARD_DECLINED for declined payment method", async () => {
    const response = await client.authorizeRaw(
      { ...validRequest(), paymentMethodId: "pm_declined" },
      randomUUID()
    );
    const body = await response.json() as { code: string };

    expect(response.status).toBe(402);
    expect(body.code).toBe("CARD_DECLINED");
  });
});
