import supertest from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach } from "vitest";
import { server, resetStores } from "../../server/setup.js";

export const BASE = "http://api.test";
export const agent = supertest(BASE);

export function useMsw(): void {
  beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
  beforeEach(() => resetStores());
  afterEach(() => server.resetHandlers());
  afterAll(() => server.close());
}
