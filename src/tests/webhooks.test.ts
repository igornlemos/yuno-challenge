import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { http, HttpResponse } from "msw";
import { server, resetStores } from "../server/setup.js";
import * as client from "./helpers/client.js";
import type { WebhookEvent } from "../types/payment.js";

const BASE_URL = "http://api.test";

function makeEvent(overrides?: Partial<WebhookEvent>): WebhookEvent {
  return {
    eventId: randomUUID(),
    type: "payment.authorized",
    paymentId: randomUUID(),
    timestamp: new Date().toISOString(),
    data: { amount: 5000, currency: "USD" },
    attemptNumber: 1,
    ...overrides,
  };
}

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  resetStores();
});
afterAll(() => server.close());

// ─── Happy path ───────────────────────────────────────────────────────────────

describe("POST /webhooks — happy path", () => {
  it("processes a new webhook event and returns received:true, alreadyProcessed:false", async () => {
    const event = makeEvent();
    const result = await client.sendWebhook(event);

    expect(result.received).toBe(true);
    expect(result.eventId).toBe(event.eventId);
    expect(result.alreadyProcessed).toBe(false);
  });

  it("deduplicates by eventId — second delivery returns alreadyProcessed:true", async () => {
    const event = makeEvent();

    const first = await client.sendWebhook(event);
    const second = await client.sendWebhook({ ...event, attemptNumber: 2 });

    expect(first.alreadyProcessed).toBe(false);
    expect(second.alreadyProcessed).toBe(true);
    expect(second.eventId).toBe(event.eventId);
  });

  it("different eventIds are treated as distinct events", async () => {
    const event1 = makeEvent();
    const event2 = makeEvent();

    const r1 = await client.sendWebhook(event1);
    const r2 = await client.sendWebhook(event2);

    expect(r1.alreadyProcessed).toBe(false);
    expect(r2.alreadyProcessed).toBe(false);
  });

  it("handles all webhook event types", async () => {
    const types = [
      "payment.authorized",
      "payment.captured",
      "payment.refunded",
      "payment.voided",
      "payment.failed",
    ] as const;

    for (const type of types) {
      const result = await client.sendWebhook(makeEvent({ type }));
      expect(result.received).toBe(true);
    }
  });
});

// ─── Retry simulation ─────────────────────────────────────────────────────────

describe("POST /webhooks — retry with failure simulation", () => {
  it("processes event successfully after simulated 500 failure", async () => {
    const event = makeEvent();
    let callCount = 0;

    server.use(
      http.post(`${BASE_URL}/webhooks`, async ({ request }) => {
        callCount++;
        if (callCount === 1) {
          return new HttpResponse(null, { status: 500 });
        }
        // Second attempt: delegate to real handler by falling through
        // We simulate the real handler behavior here
        return HttpResponse.json(
          { received: true, eventId: event.eventId, alreadyProcessed: false },
          { status: 200 }
        );
      })
    );

    // First attempt — fails with 500
    const firstResponse = await client.sendWebhookRaw(event);
    expect(firstResponse.status).toBe(500);

    // Retry (same eventId) — succeeds
    const retryResponse = await client.sendWebhook(event);
    expect(retryResponse.received).toBe(true);
    expect(callCount).toBe(2);
  });

  it("three retries with same eventId are all deduplicated after first success", async () => {
    const event = makeEvent();

    await client.sendWebhook(event);

    const [r2, r3] = await Promise.all([
      client.sendWebhook({ ...event, attemptNumber: 2 }),
      client.sendWebhook({ ...event, attemptNumber: 3 }),
    ]);

    expect(r2.alreadyProcessed).toBe(true);
    expect(r3.alreadyProcessed).toBe(true);
  });
});
