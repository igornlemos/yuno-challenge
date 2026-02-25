import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../app';
import { client, validAuthorizeRequest } from './helpers/client';

const app = createApp();
const agent = request(app);

describe('POST /authorize', () => {
  describe('success', () => {
    it('returns 201 with authorized payment on first call', async () => {
      const res = await client.authorize(validAuthorizeRequest(), randomUUID());

      expect(res.status).toBe(201);
      expect(res.body.state).toBe('AUTHORIZED');
      expect(typeof res.body.id).toBe('string');
      expect(res.body.amount).toBe(10000);
      expect(res.body.currency).toBe('USD');
      expect(typeof res.body.idempotencyKey).toBe('string');
      expect(typeof res.body.createdAt).toBe('string');
      expect(typeof res.body.expiresAt).toBe('string');
    });

    it('expiresAt is ~24 hours after createdAt', async () => {
      const res = await client.authorize(validAuthorizeRequest(), randomUUID());
      const created = new Date(res.body.createdAt).getTime();
      const expires = new Date(res.body.expiresAt).getTime();
      const diff = expires - created;
      expect(diff).toBeGreaterThanOrEqual(23 * 60 * 60 * 1000);
      expect(diff).toBeLessThanOrEqual(25 * 60 * 60 * 1000);
    });

    it('idempotencyKey in response matches the request header', async () => {
      const key = randomUUID();
      const res = await client.authorize(validAuthorizeRequest(), key);
      expect(res.body.idempotencyKey).toBe(key);
    });
  });

  describe('idempotency', () => {
    it('returns 200 with replayed:true on replay (same key + same body)', async () => {
      const key = randomUUID();
      const body = validAuthorizeRequest();

      const first = await client.authorize(body, key);
      const second = await client.authorize(body, key);

      expect(first.status).toBe(201);
      expect(second.status).toBe(200);
      expect(second.body.replayed).toBe(true);
      expect(second.body.id).toBe(first.body.id);
      expect(second.body.state).toBe('AUTHORIZED');
    });

    it('replay returns same amount and currency', async () => {
      const key = randomUUID();
      const body = validAuthorizeRequest({ amount: 5500, currency: 'EUR' });

      const first = await client.authorize(body, key);
      const second = await client.authorize(body, key);

      expect(second.body.amount).toBe(first.body.amount);
      expect(second.body.currency).toBe(first.body.currency);
    });

    it('returns 409 IDEMPOTENCY_KEY_REUSE when same key used with different amount', async () => {
      const key = randomUUID();
      await client.authorize(validAuthorizeRequest({ amount: 100 }), key);
      const res = await client.authorize(validAuthorizeRequest({ amount: 200 }), key);

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('IDEMPOTENCY_KEY_REUSE');
    });

    it('same key on capture endpoint is independent of authorize key', async () => {
      const sharedKey = randomUUID();

      // Authorize with one key, capture with the SAME key — no conflict expected
      const authRes = await client.authorize(validAuthorizeRequest(), randomUUID());
      const captureRes = await client.capture({ paymentId: authRes.body.id }, sharedKey);

      expect(captureRes.status).toBe(200);
      expect(captureRes.body.state).toBe('CAPTURED');
    });
  });

  describe('validation', () => {
    it('returns 422 MISSING_IDEMPOTENCY_KEY when header is absent', async () => {
      const res = await agent.post('/authorize').send(validAuthorizeRequest());
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('MISSING_IDEMPOTENCY_KEY');
    });

    it('returns 422 MISSING_IDEMPOTENCY_KEY for empty header value', async () => {
      const res = await agent
        .post('/authorize')
        .set('Idempotency-Key', '   ')
        .send(validAuthorizeRequest());
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('MISSING_IDEMPOTENCY_KEY');
    });

    it('returns 422 INVALID_AMOUNT for zero amount', async () => {
      const res = await client.authorize(validAuthorizeRequest({ amount: 0 }), randomUUID());
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('INVALID_AMOUNT');
    });

    it('returns 422 INVALID_AMOUNT for negative amount', async () => {
      const res = await client.authorize(validAuthorizeRequest({ amount: -50 }), randomUUID());
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('INVALID_AMOUNT');
    });

    it('returns 422 INVALID_CURRENCY for lowercase currency code', async () => {
      const res = await client.authorize(
        validAuthorizeRequest({ currency: 'usd' as unknown as 'USD' }),
        randomUUID(),
      );
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('INVALID_CURRENCY');
    });

    it('returns 422 INVALID_CURRENCY for non-3-letter code', async () => {
      const res = await client.authorize(
        validAuthorizeRequest({ currency: 'US' as unknown as 'USD' }),
        randomUUID(),
      );
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('INVALID_CURRENCY');
    });
  });
});
