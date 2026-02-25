import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { merchantStore } from '../server/store';
import { MERCHANT_WEBHOOK_URL } from '../services/webhook.service';
import { client, validAuthorizeRequest } from './helpers/client';
import type { WebhookEvent } from '../types/payment';

const JSON_HEADERS = { 'Content-Type': 'application/json' };

function makeEvent(): WebhookEvent {
  return {
    eventId: randomUUID(),
    type: 'payment.authorized',
    paymentId: randomUUID(),
    timestamp: new Date().toISOString(),
    data: { amount: 10000, currency: 'USD' },
    attemptNumber: 1,
  };
}

async function authorizeAndCapture() {
  const authRes = await client.authorize(validAuthorizeRequest(), randomUUID());
  await client.capture({ paymentId: authRes.body.id }, randomUUID());
  return authRes.body as { id: string };
}

// Extra reset before each test (global afterEach in setup.ts handles between-file cleanup,
// but this guards against in-file ordering issues)
beforeEach(() => {
  merchantStore.reset();
});

describe('Webhook retry — merchant returns 500', () => {
  it('retries up to 3 times and delivers on the 3rd attempt', async () => {
    merchantStore.setFailNext(2); // first 2 POSTs → 500, 3rd → 200

    await authorizeAndCapture();

    // authorize webhook: attempts 1,2 → 500 (failNextCount 2→0); attempt 3 → 200
    // capture webhook:   attempt 1 → 200 (failNextCount already 0)
    expect(merchantStore.receivedEvents.length).toBe(2);
    expect(merchantStore.failNextCount).toBe(0);
  });

  it('first failed retry still records the eventual delivery', async () => {
    merchantStore.setFailNext(1); // 1 failure then success
    await client.authorize(validAuthorizeRequest(), randomUUID());

    expect(merchantStore.receivedEvents.length).toBe(1);
    expect(merchantStore.receivedEvents[0].type).toBe('payment.authorized');
  });
});

describe('Merchant idempotency — same event_id delivered twice', () => {
  it('processes the event only once', async () => {
    const event = makeEvent();

    await fetch(MERCHANT_WEBHOOK_URL, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(event),
    });
    await fetch(MERCHANT_WEBHOOK_URL, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ ...event, attemptNumber: 2 }),
    });

    expect(merchantStore.processedEventIds.size).toBe(1);
    expect(merchantStore.receivedEvents.length).toBe(1);
  });

  it('returns alreadyProcessed:true on the second delivery', async () => {
    const event = makeEvent();

    await fetch(MERCHANT_WEBHOOK_URL, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(event) });
    const res = await fetch(MERCHANT_WEBHOOK_URL, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ ...event, attemptNumber: 2 }),
    });
    const body = await res.json();

    expect(body.alreadyProcessed).toBe(true);
  });
});

describe('Payment transition triggers webhook', () => {
  it('authorize emits exactly one webhook to the merchant endpoint', async () => {
    await client.authorize(validAuthorizeRequest(), randomUUID());

    expect(merchantStore.receivedEvents.length).toBe(1);
    expect(merchantStore.receivedEvents[0].type).toBe('payment.authorized');
  });

  it('capture emits a second webhook with type payment.captured', async () => {
    const authRes = await client.authorize(validAuthorizeRequest(), randomUUID());
    await client.capture({ paymentId: authRes.body.id }, randomUUID());

    expect(merchantStore.receivedEvents.length).toBe(2);
    expect(merchantStore.receivedEvents[1].type).toBe('payment.captured');
  });

  it('refund emits a third webhook with type payment.refunded', async () => {
    const authRes = await client.authorize(validAuthorizeRequest(), randomUUID());
    await client.capture({ paymentId: authRes.body.id }, randomUUID());
    await client.refund(
      { paymentId: authRes.body.id, amount: 10000, reason: 'requested_by_customer' },
      randomUUID(),
    );

    expect(merchantStore.receivedEvents.length).toBe(3);
    expect(merchantStore.receivedEvents[2].type).toBe('payment.refunded');
  });

  it('idempotency replay does NOT trigger a duplicate webhook', async () => {
    const key = randomUUID();
    const body = validAuthorizeRequest();

    await client.authorize(body, key);
    await client.authorize(body, key); // replay — webhook must NOT fire again

    expect(merchantStore.receivedEvents.length).toBe(1);
  });
});
