import request from 'supertest';
import { createApp } from '../../app';

const app = createApp();
const agent = request(app);

export interface AuthorizeRequest {
  amount: number;
  currency: string;
  paymentMethodId?: string;
  merchantId?: string;
  metadata?: Record<string, string>;
  simulateTimeout?: boolean;
}

export function validAuthorizeRequest(overrides: Partial<AuthorizeRequest> = {}): AuthorizeRequest {
  return {
    amount: 10000,
    currency: 'USD',
    paymentMethodId: 'pm_test_visa',
    merchantId: 'merchant_test_001',
    ...overrides,
  };
}

export const client = {
  authorize(body: AuthorizeRequest, idempotencyKey: string) {
    return agent.post('/authorize').set('Idempotency-Key', idempotencyKey).send(body);
  },

  capture(body: { paymentId: string; amount?: number }, idempotencyKey: string) {
    return agent.post('/capture').set('Idempotency-Key', idempotencyKey).send(body);
  },

  refund(
    body: { paymentId: string; amount: number; reason: string },
    idempotencyKey: string,
  ) {
    return agent.post('/refund').set('Idempotency-Key', idempotencyKey).send(body);
  },
};
