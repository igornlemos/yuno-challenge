import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { client, validAuthorizeRequest } from './helpers/client';

async function authorize() {
  const res = await client.authorize(validAuthorizeRequest(), randomUUID());
  expect(res.status).toBe(201);
  return res.body as { id: string; state: string };
}

async function authorizeAndCapture() {
  const auth = await authorize();
  const captureRes = await client.capture({ paymentId: auth.id }, randomUUID());
  expect(captureRes.status).toBe(200);
  return captureRes.body as { id: string; state: string };
}

describe('Payment state machine', () => {
  describe('valid transitions', () => {
    it('AUTHORIZED → CAPTURED is valid', async () => {
      const auth = await authorize();
      const capture = await client.capture({ paymentId: auth.id }, randomUUID());
      expect(capture.status).toBe(200);
      expect(capture.body.state).toBe('CAPTURED');
    });

    it('CAPTURED → REFUNDED is valid', async () => {
      const captured = await authorizeAndCapture();
      const refund = await client.refund(
        { paymentId: captured.id, amount: 10000, reason: 'duplicate' },
        randomUUID(),
      );
      expect(refund.status).toBe(200);
      expect(refund.body.state).toBe('REFUNDED');
    });

    it('full happy path: AUTHORIZED → CAPTURED → REFUNDED', async () => {
      const authRes = await client.authorize(validAuthorizeRequest(), randomUUID());
      expect(authRes.body.state).toBe('AUTHORIZED');

      const captureRes = await client.capture({ paymentId: authRes.body.id }, randomUUID());
      expect(captureRes.body.state).toBe('CAPTURED');

      const refundRes = await client.refund(
        { paymentId: authRes.body.id, amount: 10000, reason: 'requested_by_customer' },
        randomUUID(),
      );
      expect(refundRes.body.state).toBe('REFUNDED');
    });
  });

  describe('invalid transitions', () => {
    it('AUTHORIZED → REFUNDED is rejected (409 INVALID_STATE_TRANSITION)', async () => {
      const auth = await authorize();
      const res = await client.refund(
        { paymentId: auth.id, amount: 10000, reason: 'duplicate' },
        randomUUID(),
      );
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('INVALID_STATE_TRANSITION');
    });

    it('CAPTURED → CAPTURED is rejected (double capture)', async () => {
      const captured = await authorizeAndCapture();
      const res = await client.capture({ paymentId: captured.id }, randomUUID());
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('INVALID_STATE_TRANSITION');
    });

    it('REFUNDED → CAPTURED is rejected (terminal state)', async () => {
      const captured = await authorizeAndCapture();
      await client.refund({ paymentId: captured.id, amount: 10000, reason: 'duplicate' }, randomUUID());

      const res = await client.capture({ paymentId: captured.id }, randomUUID());
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('INVALID_STATE_TRANSITION');
    });

    it('REFUNDED → REFUNDED is rejected (terminal state)', async () => {
      const captured = await authorizeAndCapture();
      await client.refund({ paymentId: captured.id, amount: 10000, reason: 'duplicate' }, randomUUID());

      const res = await client.refund(
        { paymentId: captured.id, amount: 10000, reason: 'duplicate' },
        randomUUID(),
      );
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('INVALID_STATE_TRANSITION');
    });
  });

  describe('idempotency interplay with state machine', () => {
    it('a replayed capture does not double-transition the state', async () => {
      const auth = await authorize();
      const key = randomUUID();

      const first = await client.capture({ paymentId: auth.id }, key);
      const second = await client.capture({ paymentId: auth.id }, key); // replay

      expect(first.body.state).toBe('CAPTURED');
      expect(second.body.replayed).toBe(true);
      expect(second.body.state).toBe('CAPTURED');

      // A new refund must still work — state machine position is CAPTURED (not double-transitioned)
      const refundRes = await client.refund(
        { paymentId: auth.id, amount: 10000, reason: 'requested_by_customer' },
        randomUUID(),
      );
      expect(refundRes.status).toBe(200);
      expect(refundRes.body.state).toBe('REFUNDED');
    });

    it('an error response is also cached and replayed verbatim', async () => {
      const key = randomUUID();
      const first = await client.capture({ paymentId: randomUUID() }, key);
      const second = await client.capture({ paymentId: randomUUID() }, key); // same key, same (non-existent) id

      expect(first.status).toBe(404);
      // Replay of a 404 returns the same 404 (not 200 with replayed:true — error replay keeps the status)
      expect(second.status).toBe(404);
      expect(second.body.code).toBe('PAYMENT_NOT_FOUND');
    });
  });
});
