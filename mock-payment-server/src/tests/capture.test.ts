import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../app';
import { client, validAuthorizeRequest } from './helpers/client';

const app = createApp();
const agent = request(app);

async function authorizePayment() {
  const res = await client.authorize(validAuthorizeRequest(), randomUUID());
  expect(res.status).toBe(201);
  return res.body as { id: string };
}

describe('POST /capture', () => {
  describe('success', () => {
    it('returns 200 with CAPTURED state', async () => {
      const { id } = await authorizePayment();
      const res = await client.capture({ paymentId: id }, randomUUID());

      expect(res.status).toBe(200);
      expect(res.body.state).toBe('CAPTURED');
      expect(res.body.id).toBe(id);
      expect(typeof res.body.capturedAmount).toBe('number');
      expect(typeof res.body.capturedAt).toBe('string');
      expect(typeof res.body.idempotencyKey).toBe('string');
    });

    it('capturedAmount defaults to the authorized amount', async () => {
      const authRes = await client.authorize(validAuthorizeRequest({ amount: 8000 }), randomUUID());
      const captureRes = await client.capture({ paymentId: authRes.body.id }, randomUUID());

      expect(captureRes.body.capturedAmount).toBe(8000);
    });

    it('capturedAmount uses the provided amount when given', async () => {
      const authRes = await client.authorize(validAuthorizeRequest({ amount: 8000 }), randomUUID());
      const captureRes = await client.capture(
        { paymentId: authRes.body.id, amount: 5000 },
        randomUUID(),
      );

      expect(captureRes.body.capturedAmount).toBe(5000);
    });

    it('idempotencyKey in response matches the capture request header', async () => {
      const { id } = await authorizePayment();
      const key = randomUUID();
      const res = await client.capture({ paymentId: id }, key);

      expect(res.body.idempotencyKey).toBe(key);
    });
  });

  describe('idempotency', () => {
    it('returns 200 with replayed:true on second capture with same key', async () => {
      const { id } = await authorizePayment();
      const key = randomUUID();

      const first = await client.capture({ paymentId: id }, key);
      const second = await client.capture({ paymentId: id }, key);

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(second.body.replayed).toBe(true);
      expect(second.body.id).toBe(first.body.id);
    });

    it('returns 409 IDEMPOTENCY_KEY_REUSE when same key used with different paymentId', async () => {
      const auth1 = await authorizePayment();
      const auth2 = await authorizePayment();
      const key = randomUUID();

      await client.capture({ paymentId: auth1.id }, key);
      const res = await client.capture({ paymentId: auth2.id }, key);

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('IDEMPOTENCY_KEY_REUSE');
    });
  });

  describe('error cases', () => {
    it('returns 422 MISSING_IDEMPOTENCY_KEY when header is absent', async () => {
      const { id } = await authorizePayment();
      const res = await agent.post('/capture').send({ paymentId: id });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('MISSING_IDEMPOTENCY_KEY');
    });

    it('returns 404 PAYMENT_NOT_FOUND for unknown paymentId', async () => {
      const res = await client.capture({ paymentId: randomUUID() }, randomUUID());
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('PAYMENT_NOT_FOUND');
    });

    it('returns 409 INVALID_STATE_TRANSITION when payment is already CAPTURED', async () => {
      const { id } = await authorizePayment();
      await client.capture({ paymentId: id }, randomUUID());

      const res = await client.capture({ paymentId: id }, randomUUID());
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('INVALID_STATE_TRANSITION');
    });

    it('returns 409 INVALID_STATE_TRANSITION when trying to capture a REFUNDED payment', async () => {
      const { id } = await authorizePayment();
      await client.capture({ paymentId: id }, randomUUID());
      await client.refund({ paymentId: id, amount: 10000, reason: 'requested_by_customer' }, randomUUID());

      const res = await client.capture({ paymentId: id }, randomUUID());
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('INVALID_STATE_TRANSITION');
    });
  });
});
