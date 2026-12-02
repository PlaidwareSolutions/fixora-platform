import type { StatusNotice, StatusNotifier } from '@fixora/platform-realtime';
import { describe, expect, test } from 'vitest';

import type { ApiRequest, RouteDefinition } from './http/router.js';
import { createRouter } from './http/router.js';
import { apiRoutes } from './routes/index.js';
import { type OperationsRoutesOptions, operationsRoutes } from './routes/operations.js';
import { stubApiDomains, stubApiDomainsWithStreams } from './test-support/domains.js';

/**
 * FIX-OPSW-014 at the route (plan D-2, D-3): the two streams exist only with a notifier; every
 * Operations command publishes the case and its queue, and only once its transaction committed; a
 * command that fails publishes nothing; a notice holds a type, an id and a version.
 */
const CASE_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const QUEUE_ID = '22222222-2222-4222-8222-222222222222';
const ANY_ID = '33333333-3333-4333-8333-333333333333';
const STREAMS = ['streamOpsCaseEvents', 'streamOpsQueueEvents'];

const IDENTITY = {
  service_name: 'fixora-api',
  service_version: 'operations-streams',
  environment: 'development',
} as const;
const HEALTH = { checks: [], checkTimeoutMs: 100, draining: () => false };

function recordingNotifier(): { notifier: StatusNotifier; notices: StatusNotice[] } {
  const notices: StatusNotice[] = [];
  return {
    notices,
    notifier: {
      publish: (notice) => {
        notices.push(notice);
      },
      subscribe: () => () => undefined,
    },
  };
}

interface FakeApplication {
  fail: boolean;
  completed: number;
  queueId: string | null;
}

function routesWith(notifier: StatusNotifier | undefined, state: FakeApplication) {
  const answer = () => {
    if (state.fail) return Promise.reject(new Error('the command failed'));
    return Promise.resolve({
      data: {
        case: {
          id: CASE_ID,
          ops_queue_id: state.queueId,
          version: 7,
          state: 'OPEN',
          subject_id: 'never sent',
        },
        manual_action: { id: ANY_ID },
      },
      call: { kind: 'TEST' },
    });
  };
  const commands = new Proxy({}, { get: () => answer });
  const application = {
    commands,
    queries: new Proxy({}, { get: () => () => Promise.resolve({}) }),
    completeManualActionExecution: () => {
      state.completed += 1;
      return Promise.resolve();
    },
  } as unknown as OperationsRoutesOptions['application'];
  return operationsRoutes(
    { application, ...(notifier === undefined ? {} : { stream: { notifier } }) },
    {},
    () => {
      throw new Error('no search in this test');
    },
  );
}

/** Runs a command route's handler as the pipeline would inside the transaction; returns its hooks. */
async function run(route: RouteDefinition): Promise<(() => Promise<void> | void)[]> {
  const hooks: (() => Promise<void> | void)[] = [];
  const request = (body: unknown): ApiRequest =>
    ({
      method: 'POST',
      path: route.path,
      params: new Proxy({}, { get: () => ANY_ID }),
      query: new URLSearchParams(),
      actor: { kind: 'user', id: ANY_ID },
      principal: { kind: 'anonymous' },
      body,
      transaction: {},
      expectedVersion: 1,
      afterCommit: (hook: () => Promise<void> | void) => {
        hooks.push(hook);
      },
    }) as unknown as ApiRequest;
  try {
    await route.handle(request({ expected_version: 1 }));
  } catch (error) {
    if ((error as { code?: string }).code !== 'OPERATIONS_REQUEST_INVALID') throw error;
    hooks.length = 0;
    await route.handle(request({}));
  }
  return hooks;
}

describe('FIX-OPSW-014 D-2: the streams exist only where the process has a notifier', () => {
  test('without a notifier no route is a stream and the two paths match nothing', () => {
    const routes = apiRoutes(IDENTITY, HEALTH, stubApiDomains());
    expect(routes.filter((route) => route.stream !== undefined)).toEqual([]);
    const router = createRouter(routes);
    for (const path of [`/queues/${QUEUE_ID}/events`, `/cases/${CASE_ID}/events`]) {
      expect(router.match('GET', `/api/v1/manage/ops${path}`).kind).toBe('not-found');
    }
  });

  test('with a notifier the two streams are mounted, and no other stream exists', () => {
    const routes = apiRoutes(IDENTITY, HEALTH, stubApiDomainsWithStreams());
    const streams = routes.filter((route) => route.stream !== undefined);
    expect(streams.map((route) => route.operationId).sort()).toEqual(STREAMS);
    expect(streams.map((route) => route.path).sort()).toEqual([
      '/api/v1/manage/ops/cases/:caseId/events',
      '/api/v1/manage/ops/queues/:queueId/events',
    ]);
  });

  test('a stream names its own record: the path id when it is a lower-case uuid, else none', () => {
    const { notifier } = recordingNotifier();
    const routes = routesWith(notifier, { fail: false, completed: 0, queueId: QUEUE_ID });
    const resourceOf = (operationId: string, params: Record<string, string>) =>
      routes
        .find((route) => route.operationId === operationId)
        ?.stream?.resource({ params } as unknown as ApiRequest);
    expect(resourceOf('streamOpsQueueEvents', { queueId: QUEUE_ID })).toEqual({
      type: 'ops-queue',
      id: QUEUE_ID,
    });
    expect(resourceOf('streamOpsCaseEvents', { caseId: CASE_ID })).toEqual({
      type: 'ops-case',
      id: CASE_ID,
    });
    // an empty id is no resource: the pipeline answers 404 before it authorises
    for (const bad of ['x', CASE_ID.toUpperCase(), `${CASE_ID} `, '']) {
      expect(resourceOf('streamOpsCaseEvents', { caseId: bad })?.id, bad).toBe('');
    }
  });
});

describe('FIX-OPSW-014 D-3: a command publishes after its commit, and only then', () => {
  const commandsOf = (routes: readonly RouteDefinition[]) =>
    // the search is a POST that reads (FIX-OPSW-003 D-1): no transaction, nothing to publish
    routes.filter((route) => route.method === 'POST' && route.idempotency === 'required');

  test('the commands are the nine of the plan', () => {
    const { notifier } = recordingNotifier();
    const routes = routesWith(notifier, { fail: false, completed: 0, queueId: QUEUE_ID });
    expect(
      commandsOf(routes)
        .map((route) => route.operationId)
        .sort(),
    ).toEqual([
      'addOpsCaseNote',
      'assignOpsCase',
      'authorizeOpsManualAction',
      'closeOpsCase',
      'createOpsCase',
      'escalateOpsCase',
      'executeOpsManualAction',
      'proposeOpsManualAction',
      'resolveOpsCase',
    ]);
  });

  test('every command: nothing before the commit, then the case with its version and its queue without one', async () => {
    const state = { fail: false, completed: 0, queueId: QUEUE_ID };
    const { notifier, notices } = recordingNotifier();
    for (const route of commandsOf(routesWith(notifier, state))) {
      notices.length = 0;
      const hooks = await run(route);
      expect(notices, route.operationId).toEqual([]);
      expect(hooks, route.operationId).toHaveLength(1);
      for (const hook of hooks) await hook();
      const expected = [
        { resource: { type: 'ops-case', id: CASE_ID }, version: 7 },
        { resource: { type: 'ops-queue', id: QUEUE_ID } },
      ];
      if (route.operationId === 'executeOpsManualAction') {
        // once for the claim, once more when the owning call's result is recorded (no version: the
        // route does not know what the result made of the case)
        expect(notices).toEqual([
          ...expected,
          { resource: { type: 'ops-case', id: CASE_ID } },
          { resource: { type: 'ops-queue', id: QUEUE_ID } },
        ]);
      } else {
        expect(notices, route.operationId).toEqual(expected);
      }
    }
    expect(state.completed).toBe(1);
  });

  test('a case in no queue publishes the case only', async () => {
    const { notifier, notices } = recordingNotifier();
    const routes = routesWith(notifier, { fail: false, completed: 0, queueId: null });
    const note = routes.find((route) => route.operationId === 'addOpsCaseNote');
    if (note === undefined) throw new Error('addOpsCaseNote is not mounted');
    for (const hook of await run(note)) await hook();
    expect(notices).toEqual([{ resource: { type: 'ops-case', id: CASE_ID }, version: 7 }]);
  });

  test('a command that fails registers nothing and publishes nothing', async () => {
    const { notifier, notices } = recordingNotifier();
    for (const route of commandsOf(
      routesWith(notifier, { fail: true, completed: 0, queueId: QUEUE_ID }),
    )) {
      await expect(run(route), route.operationId).rejects.toThrow('the command failed');
    }
    expect(notices).toEqual([]);
  });

  test('a notifier that throws never fails the command or its recorded result', async () => {
    const state = { fail: false, completed: 0, queueId: QUEUE_ID };
    const broken: StatusNotifier = {
      publish: () => {
        throw new Error('the notifier is broken');
      },
      subscribe: () => () => undefined,
    };
    for (const route of commandsOf(routesWith(broken, state))) {
      for (const hook of await run(route)) await hook();
    }
    expect(state.completed).toBe(1);
  });

  test('without a notifier a command registers no notice hook', async () => {
    const state = { fail: false, completed: 0, queueId: QUEUE_ID };
    for (const route of commandsOf(routesWith(undefined, state))) {
      const hooks = await run(route);
      expect(hooks, route.operationId).toHaveLength(
        route.operationId === 'executeOpsManualAction' ? 1 : 0,
      );
    }
  });
});
