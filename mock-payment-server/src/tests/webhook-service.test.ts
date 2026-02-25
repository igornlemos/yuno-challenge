import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { merchantStore } from '../server/store';
import { MERCHANT_WEBHOOK_URL } from '../services/webhook.service';
import { client } from './helpers/client';
import type { WebhookEvent } from '../types/payment';

function validRequest() {
  return { amount: 100, currency: 'USD' };
}

function makeEvent(): WebhookEvent {
  return {
    eventId: randomUUID(),
    type: 'payment.authorized',
    paymentId: randomUUID(),
    timestamp: new Date().toISOString(),
    data: { amount: 100, currency: 'USD' },
    attemptNumber: 1,
  };
}

async function authorizeAndCapture() {
  const auth = await client.authorize(validRequest(), randomUUID());
  await client.capture({ paymentId: auth.id }, randomUUID());
  return auth;
}

// Reset merchantStore before each test (setup.ts handles afterEach globally,
// but this ensures isolation even if setup runs after state mutations in beforeEach)
beforeEach(() => {
  merchantStore.reset();
});

describe('Webhook retry — merchant returns 500', () => {
  it('retries up to 3 times and delivers on the 3rd attempt', async () => {
    merchantStore.setFailNext(2); // first 2 POSTs → 500, 3rd → 200
    await authorizeAndCapture();
    // authorize webhook: attempts 1,2 → 500; attempt 3 → 200 (failNextCount 2→0)
    // capture webhook: attempt 1 → 200 (failNextCount already 0)
    expect(merchantStore.receivedEvents.length).toBe(2);
    expect(merchantStore.failNextCount).toBe(0);
  });
});

describe('Merchant idempotency — same event_id', () => {
  it('processes event once even if same event_id delivered twice', async () => {
    const event = makeEvent();
    const headers = { 'Content-Type': 'application/json' };

    await fetch(MERCHANT_WEBHOOK_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify(event),
    });
    await fetch(MERCHANT_WEBHOOK_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...event, attemptNumber: 2 }),
    });

    expect(merchantStore.processedEventIds.size).toBe(1);
    expect(merchantStore.receivedEvents.length).toBe(1);
  });
});

describe('Payment transition triggers webhook', () => {
  it('authorize emits exactly one webhook to merchant', async () => {
    await client.authorize(validRequest(), randomUUID());
    expect(merchantStore.receivedEvents.length).toBe(1);
    expect(merchantStore.receivedEvents[0].type).toBe('payment.authorized');
  });

  it('capture emits a second webhook to merchant', async () => {
    const auth = await client.authorize(validRequest(), randomUUID());
    await client.capture({ paymentId: auth.id }, randomUUID());
    expect(merchantStore.receivedEvents.length).toBe(2);
    expect(merchantStore.receivedEvents[1].type).toBe('payment.captured');
  });
});
