import type { WebhookEvent } from '../types/payment';

export const merchantStore = {
  processedEventIds: new Set<string>(),
  receivedEvents: [] as WebhookEvent[],
  failNextCount: 0,
  setFailNext(n: number) {
    this.failNextCount = n;
  },
  reset() {
    this.processedEventIds.clear();
    this.receivedEvents = [];
    this.failNextCount = 0;
  },
};

export const processedWebhooks = {
  ids: new Set<string>(),
  events: [] as WebhookEvent[],
  reset() {
    this.ids.clear();
    this.events = [];
  },
};

export function resetStores(): void {
  merchantStore.reset();
  processedWebhooks.reset();
}
