import { randomUUID } from 'node:crypto';
import type { WebhookEvent, WebhookEventType, WebhookPaymentContext } from '../types/payment';

export const MERCHANT_WEBHOOK_URL = 'http://api.test/merchant/webhook';
const BASE_DELAY_MS = 50;
const MAX_RETRIES = 3;

export async function emitWebhook(
  payment: WebhookPaymentContext,
  eventType: WebhookEventType,
  merchantUrl: string = MERCHANT_WEBHOOK_URL,
): Promise<void> {
  const event: WebhookEvent = {
    eventId: randomUUID(),
    type: eventType,
    paymentId: payment.id,
    timestamp: new Date().toISOString(),
    data: { amount: payment.amount, currency: payment.currency },
    attemptNumber: 1,
  };
  await sendWithRetry(merchantUrl, event, MAX_RETRIES);
}

async function sendWithRetry(url: string, event: WebhookEvent, maxRetries: number): Promise<void> {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    event.attemptNumber = attempt;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(5000),
      });
      if (response.ok) return;
      if (response.status === 500 && attempt < maxRetries) {
        await delay(BASE_DELAY_MS * Math.pow(2, attempt - 1));
        continue;
      }
      throw new Error(`Webhook failed: HTTP ${response.status} after ${attempt} attempt(s)`);
    } catch (err) {
      const isTimeout = err instanceof Error && err.name === 'TimeoutError';
      if (isTimeout && attempt < maxRetries) {
        await delay(BASE_DELAY_MS * Math.pow(2, attempt - 1));
        continue;
      }
      throw err;
    }
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
