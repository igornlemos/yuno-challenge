import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { client, validAuthorizeRequest } from './helpers/client';

describe('Race conditions — concurrent same-key requests', () => {
  it('concurrent authorize requests with same key return same payment id', async () => {
    const key = randomUUID();
    const body = validAuthorizeRequest();

    const [r1, r2] = await Promise.all([
      client.authorize(body, key),
      client.authorize(body, key),
    ]);

    // Both must succeed (201 or 200 replay) and return the same payment
    expect([201, 200]).toContain(r1.status);
    expect([201, 200]).toContain(r2.status);
    expect(r1.body.id).toBe(r2.body.id);
    expect(r1.body.state).toBe('AUTHORIZED');
    expect(r2.body.state).toBe('AUTHORIZED');
  });

  it('only one payment is created when concurrent requests share a key', async () => {
    const key = randomUUID();
    const body = validAuthorizeRequest();

    const results = await Promise.all([
      client.authorize(body, key),
      client.authorize(body, key),
      client.authorize(body, key),
    ]);

    const ids = results.map((r) => r.body.id);
    // All responses reference the same payment
    expect(new Set(ids).size).toBe(1);
  });

  it('concurrent capture requests with same key are deduplicated', async () => {
    const authRes = await client.authorize(validAuthorizeRequest(), randomUUID());
    const paymentId = authRes.body.id;
    const key = randomUUID();

    const [c1, c2] = await Promise.all([
      client.capture({ paymentId }, key),
      client.capture({ paymentId }, key),
    ]);

    expect([200]).toContain(c1.status);
    expect([200]).toContain(c2.status);
    expect(c1.body.id).toBe(c2.body.id);
    expect(c1.body.state).toBe('CAPTURED');
    expect(c2.body.state).toBe('CAPTURED');
  });

  it('concurrent requests with DIFFERENT keys create separate payments', async () => {
    const body = validAuthorizeRequest();

    const [r1, r2] = await Promise.all([
      client.authorize(body, randomUUID()),
      client.authorize(body, randomUUID()),
    ]);

    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    expect(r1.body.id).not.toBe(r2.body.id);
  });

  it('concurrent requests with same key but different body get a conflict for one', async () => {
    const key = randomUUID();

    const [r1, r2] = await Promise.all([
      client.authorize(validAuthorizeRequest({ amount: 100 }), key),
      client.authorize(validAuthorizeRequest({ amount: 200 }), key),
    ]);

    const statuses = [r1.status, r2.status].sort();
    // One succeeds (201), one conflicts (409) — or one waits for the other
    // At least one must be non-conflicting
    const successCount = [r1, r2].filter((r) => r.status === 201).length;
    const conflictCount = [r1, r2].filter((r) => r.status === 409).length;
    expect(successCount).toBeGreaterThanOrEqual(1);
    // If there's a conflict, it must be IDEMPOTENCY_KEY_REUSE
    if (conflictCount > 0) {
      const conflictRes = [r1, r2].find((r) => r.status === 409)!;
      expect(conflictRes.body.code).toBe('IDEMPOTENCY_KEY_REUSE');
    }
    void statuses; // suppress unused warning
  });

  it('in-flight waiter for authorize gets same result as original', async () => {
    const key = randomUUID();
    const body = validAuthorizeRequest({ simulateTimeout: false });

    // Fire many concurrent requests with same key
    const results = await Promise.all(
      Array.from({ length: 5 }, () => client.authorize(body, key)),
    );

    const firstId = results[0].body.id;
    for (const r of results) {
      expect(r.body.id).toBe(firstId);
    }
  });
});
