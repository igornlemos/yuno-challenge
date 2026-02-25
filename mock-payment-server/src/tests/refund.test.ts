import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../app';
import { client, validAuthorizeRequest } from './helpers/client';

const app = createApp();
const agent = request(app);

async function authorizeThenCapture() {
  const authRes = await client.authorize(validAuthorizeRequest(), randomUUID());
  expect(authRes.status).toBe(201);
  const captureRes = await client.capture({ paymentId: authRes.body.id }, randomUUID());
  expect(captureRes.status).toBe(200);
  return authRes.body as { id: string };
}

describe('POST /refund', () => {
  describe('success', () => {
    it('returns 200 with REFUNDED state', async () => {
      const { id } = await authorizeThenCapture();
      const res = await client.refund(
        { paymentId: id, amount: 10000, reason: 'requested_by_customer' },
        randomUUID(),
      );

      expect(res.status).toBe(200);
      expect(res.body.state).toBe('REFUNDED');
      expect(res.body.id).toBe(id);
      expect(res.body.paymentId).toBe(id);
      expect(typeof res.body.refundedAmount).toBe('number');
      expect(typeof res.body.refundedAt).toBe('string');
      expect(typeof res.body.idempotencyKey).toBe('string');
    });

    it('refundedAmount matches the requested refund amount', async () => {
      const { id } = await authorizeThenCapture();
      const res = await client.refund(
        { paymentId: id, amount: 7500, reason: 'duplicate' },
        randomUUID(),
      );

      expect(res.body.refundedAmount).toBe(7500);
    });

    it('idempotencyKey in response matches the refund request header', async () => {
      const { id } = await authorizeThenCapture();
      const key = randomUUID();
      const res = await client.refund(
        { paymentId: id, amount: 10000, reason: 'fraudulent' },
        key,
      );

      expect(res.body.idempotencyKey).toBe(key);
    });
  });

  describe('idempotency', () => {
    it('returns 200 with replayed:true on second refund with same key', async () => {
      const { id } = await authorizeThenCapture();
      const key = randomUUID();
      const body = { paymentId: id, amount: 10000, reason: 'requested_by_customer' as const };

      const first = await client.refund(body, key);
      const second = await client.refund(body, key);

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(second.body.replayed).toBe(true);
      expect(second.body.id).toBe(first.body.id);
    });

    it('returns 409 IDEMPOTENCY_KEY_REUSE when same key used with different paymentId', async () => {
      const p1 = await authorizeThenCapture();
      const p2 = await authorizeThenCapture();
      const key = randomUUID();

      await client.refund({ paymentId: p1.id, amount: 10000, reason: 'duplicate' }, key);
      const res = await client.refund({ paymentId: p2.id, amount: 10000, reason: 'duplicate' }, key);

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('IDEMPOTENCY_KEY_REUSE');
    });
  });

  describe('error cases', () => {
    it('returns 422 MISSING_IDEMPOTENCY_KEY when header is absent', async () => {
      const { id } = await authorizeThenCapture();
      const res = await agent
        .post('/refund')
        .send({ paymentId: id, amount: 10000, reason: 'duplicate' });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('MISSING_IDEMPOTENCY_KEY');
    });

    it('returns 404 PAYMENT_NOT_FOUND for unknown paymentId', async () => {
      const res = await client.refund(
        { paymentId: randomUUID(), amount: 100, reason: 'duplicate' },
        randomUUID(),
      );
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('PAYMENT_NOT_FOUND');
    });

    it('returns 409 INVALID_STATE_TRANSITION when payment is only AUTHORIZED (not captured)', async () => {
      const authRes = await client.authorize(validAuthorizeRequest(), randomUUID());
      const res = await client.refund(
        { paymentId: authRes.body.id, amount: 10000, reason: 'duplicate' },
        randomUUID(),
      );
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('INVALID_STATE_TRANSITION');
    });

    it('returns 409 INVALID_STATE_TRANSITION when payment is already REFUNDED', async () => {
      const { id } = await authorizeThenCapture();
      await client.refund({ paymentId: id, amount: 10000, reason: 'duplicate' }, randomUUID());

      const res = await client.refund(
        { paymentId: id, amount: 10000, reason: 'duplicate' },
        randomUUID(),
      );
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('INVALID_STATE_TRANSITION');
    });
  });
});
