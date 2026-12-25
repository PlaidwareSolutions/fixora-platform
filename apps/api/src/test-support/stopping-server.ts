/**
 * The API's HTTP server in a process of its own (`http/stopping.test.ts`): what an error during a
 * stop does to a real process cannot be seen inside a test runner, which catches it. One route
 * answers after 400 ms. It prints its port, prints `slow` when that route is reached, stops on
 * SIGTERM with a five-second grace, as `bootstrap.ts` does, and prints `stopped`.
 */
import { createLogger, createMemorySink } from '@fixora/platform-observability';

import { UNSELECTED_PROVIDER } from '../http/authentication.js';
import { createRouter, defineRoute } from '../http/router.js';
import { createApiServer } from '../http/server.js';
import { TEST_ROUTE_AUTHORIZER, createStubActorResolver } from './access.js';

const server = createApiServer({
  router: createRouter([
    defineRoute({
      method: 'GET',
      path: '/api/v1/slow',
      operationId: 'slow',
      auth: 'anonymous',
      handle: () => {
        process.stdout.write('slow\n');
        return new Promise((resolve) => {
          setTimeout(() => {
            resolve({ data: 'late' });
          }, 400);
        });
      },
    }),
  ]),
  logger: createLogger({
    identity: { service_name: 'fixora-api', service_version: 'test', environment: 'development' },
    sink: createMemorySink(),
  }),
  provider: UNSELECTED_PROVIDER,
  authorizer: TEST_ROUTE_AUTHORIZER,
  actorResolver: createStubActorResolver(),
  settings: { bodyLimitBytes: 1024, requestTimeoutMs: 5000 },
});
process.once('SIGTERM', () => {
  process.stdout.write('stopping\n');
  void server.close(5000).then(() => {
    process.stdout.write('stopped\n');
  });
});
const { port } = await server.listen(0); // deployed form
process.stdout.write(`port ${String(port)}\n`);
