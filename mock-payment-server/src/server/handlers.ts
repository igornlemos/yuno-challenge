import { http, HttpResponse } from 'msw';
import { merchantStore, processedWebhooks } from './store';
import type { WebhookEvent, WebhookResponse } from '../types/payment';

const BASE_URL = 'http://api.test';

const merchantWebhookHandler = http.post(`${BASE_URL}/merchant/webhook`, async ({ request }) => {
  const body = (await request.json()) as WebhookEvent;

  if (merchantStore.failNextCount > 0) {
    merchantStore.failNextCount--;
    return new HttpResponse(null, { status: 500 });
  }

  const alreadyProcessed = merchantStore.processedEventIds.has(body.eventId);
  if (!alreadyProcessed) {
    merchantStore.processedEventIds.add(body.eventId);
    merchantStore.receivedEvents.push(body);
  }

  return HttpResponse.json<WebhookResponse>(
    { received: true, eventId: body.eventId, alreadyProcessed },
    { status: 200 },
  );
});

const genericWebhookHandler = http.post(`${BASE_URL}/webhooks`, async ({ request }) => {
  const body = (await request.json()) as WebhookEvent;

  const alreadyProcessed = processedWebhooks.ids.has(body.eventId);
  if (!alreadyProcessed) {
    processedWebhooks.ids.add(body.eventId);
    processedWebhooks.events.push(body);
  }

  return HttpResponse.json<WebhookResponse>(
    { received: true, eventId: body.eventId, alreadyProcessed },
    { status: 200 },
  );
});

export const handlers = [merchantWebhookHandler, genericWebhookHandler];
