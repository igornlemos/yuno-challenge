export type WebhookEventType =
  | 'payment.authorized'
  | 'payment.captured'
  | 'payment.refunded'
  | 'payment.voided'
  | 'payment.failed';

export interface WebhookEvent {
  eventId: string;
  type: WebhookEventType;
  paymentId: string;
  timestamp: string;
  data: { amount: number; currency: string };
  attemptNumber: number;
}

export interface WebhookResponse {
  received: boolean;
  eventId: string;
  alreadyProcessed: boolean;
}

/** Minimal payment shape required by the webhook service */
export interface WebhookPaymentContext {
  id: string;
  amount: number;
  currency: string;
}
