import { setupServer } from 'msw/node';
import { handlers } from './handlers';
import { resetStores } from './store';
import { beforeAll, afterEach, afterAll } from 'vitest';

export const server = setupServer(...handlers);

beforeAll(() => server.listen({ onUnhandledRequest: 'bypass' }));
afterEach(() => {
  server.resetHandlers();
  resetStores();
});
afterAll(() => server.close());
