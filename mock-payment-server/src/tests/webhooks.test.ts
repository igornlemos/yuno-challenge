import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { merchantStore, processedWebhooks } from '../server/store';
import { MERCHANT_WEBHOOK_URL } from '../services/webhook.service';
import { client, validAuthorizeRequest } from './helpers/client';
import type { WebhookEvent } from '../types/payment';

const GENERIC_WEBHOOK_URL = 'http://api.test/webhooks';
const JSON_HEADERS = { 'Content-Type': 'application/json' };

function makeWebhookEvent(overrides: Partial<WebhookEvent> = {}): WebhookEvent {
  return {
    eventId: randomUUID(),
    type: 'payment.authorized',
    paymentId: randomUUID(),
    timestamp: new Date().toISOString(),
    data: { amount: 10000, currency: 'USD' },
    attemptNumber: 1,
    ...overrides,
  };
}

describe('Merchant webhook endpoint (POST /merchant/webhook)', () => {
  it('accepts a new event and returns received:true, alreadyProcessed:false', async () => {
    const event = makeWebhookEvent();
    const res = await fetch(MERCHANT_WEBHOOK_URL, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(event),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.received).toBe(true);
    expect(body.alreadyProcessed).toBe(false);
    expect(body.eventId).toBe(event.eventId);
  });

  it('deduplicates by eventId — second delivery returns alreadyProcessed:true', async () => {
    const event = makeWebhookEvent();

    await fetch(MERCHANT_WEBHOOK_URL, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(event),
    });
    const res = await fetch(MERCHANT_WEBHOOK_URL, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ ...event, attemptNumber: 2 }),
    });
    const body = await res.json();

    expect(body.alreadyProcessed).toBe(true);
    expect(merchantStore.receivedEvents.length).toBe(1);
  });

  it('stores only unique events', async () => {
    const event1 = makeWebhookEvent();
    const event2 = makeWebhookEvent(); // different eventId

    await fetch(MERCHANT_WEBHOOK_URL, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(event1),
    });
    await fetch(MERCHANT_WEBHOOK_URL, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(event2),
    });

    expect(merchantStore.receivedEvents.length).toBe(2);
    expect(merchantStore.processedEventIds.size).toBe(2);
  });
});

describe('Generic webhook endpoint (POST /webhooks)', () => {
  it('accepts a new event', async () => {
    const event = makeWebhookEvent({ type: 'payment.captured' });
    const res = await fetch(GENERIC_WEBHOOK_URL, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(event),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.received).toBe(true);
    expect(body.alreadyProcessed).toBe(false);
  });

  it('deduplicates by eventId', async () => {
    const event = makeWebhookEvent();

    await fetch(GENERIC_WEBHOOK_URL, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(event),
    });
    const res = await fetch(GENERIC_WEBHOOK_URL, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ ...event, attemptNumber: 2 }),
    });
    const body = await res.json();

    expect(body.alreadyProcessed).toBe(true);
    expect(processedWebhooks.events.length).toBe(1);
  });
});

describe('Webhook delivery triggered by payment transitions', () => {
  it('authorize emits payment.authorized webhook', async () => {
    await client.authorize(validAuthorizeRequest(), randomUUID());

    expect(merchantStore.receivedEvents.length).toBe(1);
    expect(merchantStore.receivedEvents[0].type).toBe('payment.authorized');
  });

  it('capture emits payment.captured webhook', async () => {
    const authRes = await client.authorize(validAuthorizeRequest(), randomUUID());
    await client.capture({ paymentId: authRes.body.id }, randomUUID());

    expect(merchantStore.receivedEvents.length).toBe(2);
    expect(merchantStore.receivedEvents[1].type).toBe('payment.captured');
  });

  it('refund emits payment.refunded webhook', async () => {
    const authRes = await client.authorize(validAuthorizeRequest(), randomUUID());
    await client.capture({ paymentId: authRes.body.id }, randomUUID());
    await client.refund(
      { paymentId: authRes.body.id, amount: 10000, reason: 'requested_by_customer' },
      randomUUID(),
    );

    expect(merchantStore.receivedEvents.length).toBe(3);
    expect(merchantStore.receivedEvents[2].type).toBe('payment.refunded');
  });

  it('each webhook event has a unique eventId', async () => {
    const authRes = await client.authorize(validAuthorizeRequest(), randomUUID());
    await client.capture({ paymentId: authRes.body.id }, randomUUID());

    const ids = merchantStore.receivedEvents.map((e) => e.eventId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('webhook payload contains correct amount and currency', async () => {
    await client.authorize(validAuthorizeRequest({ amount: 2500, currency: 'GBP' }), randomUUID());

    const event = merchantStore.receivedEvents[0];
    expect(event.data.amount).toBe(2500);
    expect(event.data.currency).toBe('GBP');
  });

  it('idempotency replay does NOT emit a second webhook', async () => {
    const key = randomUUID();
    const body = validAuthorizeRequest();

    await client.authorize(body, key);
    await client.authorize(body, key); // replay — no new webhook

    expect(merchantStore.receivedEvents.length).toBe(1);
  });
});
