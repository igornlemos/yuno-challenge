import { randomUUID } from "node:crypto";

export function makeIdempotencyKey(): string {
  return randomUUID();
}
