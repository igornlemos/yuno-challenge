import { createHash } from 'crypto';
import { IdempotencyEntry } from '../types';

export function hashPayload(body: unknown): string {
  return createHash('sha256').update(JSON.stringify(body)).digest('hex');
}

type HandlerResult = { statusCode: number; body: unknown };
type ProcessResult = { conflict: boolean; entry: IdempotencyEntry; replay: boolean };

export class IdempotencyStore {
  private readonly settled = new Map<string, IdempotencyEntry>();
  private readonly inflight = new Map<string, Promise<HandlerResult>>();

  async process(
    key: string,
    payloadHash: string,
    handler: () => Promise<HandlerResult>,
  ): Promise<ProcessResult> {
    // Phase (a): check settled cache — synchronous, no await
    const cached = this.settled.get(key);
    if (cached !== undefined) {
      if (cached.payloadHash !== payloadHash) {
        return { conflict: true, entry: cached, replay: true };
      }
      return { conflict: false, entry: cached, replay: true };
    }

    // Phase (b): check in-flight — synchronous, no await
    const existing = this.inflight.get(key);
    if (existing !== undefined) {
      // Wait for the in-flight request to finish, then return its result
      const result = await existing;
      const settled = this.settled.get(key);
      if (settled !== undefined) {
        return { conflict: settled.payloadHash !== payloadHash, entry: settled, replay: true };
      }
      // Handler rejected (unexpected error); not cached — pass through
      return { conflict: false, entry: { statusCode: result.statusCode, body: result.body, payloadHash }, replay: true };
    }

    // Phase (c): register in-flight BEFORE any await — synchronous, no await before this point
    let resolveInflight!: (r: HandlerResult) => void;
    let rejectInflight!: (e: unknown) => void;
    const promise = new Promise<HandlerResult>((res, rej) => {
      resolveInflight = res;
      rejectInflight = rej;
    });
    this.inflight.set(key, promise);

    try {
      const result = await handler();
      const entry: IdempotencyEntry = { statusCode: result.statusCode, body: result.body, payloadHash };
      this.settled.set(key, entry);
      resolveInflight(result);
      return { conflict: false, entry, replay: false };
    } catch (err) {
      // Unexpected (non-PaymentError) failure: reject waiters, don't cache
      rejectInflight(err);
      throw err;
    } finally {
      this.inflight.delete(key);
    }
  }

  clear(): void {
    this.settled.clear();
    this.inflight.clear();
  }
}
