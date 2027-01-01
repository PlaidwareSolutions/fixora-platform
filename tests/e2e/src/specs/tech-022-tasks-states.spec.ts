import type { Page, Request, Route } from '@playwright/test';

import {
  API_ORIGIN,
  TECHNICIAN_WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  takeContractViolations,
  test,
} from '../harness/index.js';
import { expectForgetTellsTheTruth, expectOldScreenHarmless } from '../harness/other-tab.js';
import { sentTo } from '../harness/sent-keys.js';

/**
 * FIX-TECH-022 (review M-1): the states of the task screen that the real server cannot be driven to on demand (a
 * lost response, each refusal, an outage on a background re-read, the device offline, a 4000-code-
 * point unbroken text at 360 px). Every one runs against a MOCKED API origin, and every 2xx body
 * served is held to the published contract by the E2E control server (`checkMockedAnswer`; the spec
 * fails on any violation). The journey itself (a part recorded and corrected on the screen, the
 * closed state before work starts, a stranger) runs UNMOCKED in `tech-011-parts.spec.ts`.
 */
const CONTRACTOR = '33333333-3333-4333-8333-333333333333';
const TECHNICIAN = 'abcdef12-3333-4333-8333-333333333333';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const T1 = '11111111-1111-4111-8111-111111111111';
const V1 = '77777777-7777-4777-8777-777777777777';
const CORS = {
  'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id, idempotency-replayed',
};
const INTENTS_KEY = 'fixora.technician.task-intents.v1';
const WORDS = 'Replaced the shut-off valve and tested for leaks';

test.afterEach(() => {
  expect(takeContractViolations()).toEqual([]);
});

async function answer(route: Route, status: number, body: unknown): Promise<void> {
  await checkMockedAnswer(route.request(), status, body);
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}
const error = (code: string, details: Record<string, unknown> = {}) => ({
  error: { code, message: 'x', retryable: false, details },
});

const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  work_order_id: WORK_ORDER,
  scope_version_id: V1,
  description: 'Isolated the supply',
  completed_at: '2030-01-05T15:00:00Z',
  ...extra,
});
const tasksBody = (extra: Record<string, unknown> = {}) => ({
  data: {
    work_order_id: WORK_ORDER,
    tasks: [],
    work_order_version: 5,
    can_record_task: true,
    scope_version_id: V1,
    ...extra,
  },
});
const workOrder = (v: number, state = 'IN_PROGRESS') => ({
  id: WORK_ORDER,
  service_request_id: REQUEST,
  state,
  state_changed_at: '2030-01-05T14:00:00Z',
  version: v,
});
const recorded = (row: unknown) => ({ data: { work_order: workOrder(6), work_task: row } });
const NEW_TASK = task(T1, { description: WORDS });

type Handler = (route: Route) => Promise<void>;
interface Mocks {
  /** G-OWNER-BIND-2: the self read itself, when a state names another person or fails later. */
  readonly memberships?: Handler;
  /** G-OWNER-BIND-2 review M-1: the work-order list read fails while this says so. */
  readonly failWorkOrders?: () => boolean;
  readonly tasks?: Handler;
  readonly record?: Handler;
}

/** One dispatcher over the API origin: the self reads, the work-order list , the tasks read and write. */
async function mock(page: Page, mocks: Mocks = {}): Promise<void> {
  await page.route(`${API_ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const method = request.method();
    if (method === 'OPTIONS') return route.continue(); // the real API answers the preflight
    const path = new URL(request.url()).pathname.replace('/api/v1', '');
    if (path === '/me/organization-memberships') {
      if (mocks.memberships !== undefined) return mocks.memberships(route);
      return answer(route, 200, {
        data: {
          user_id: '44444444-4444-4444-8444-444444444444',
          memberships: [
            {
              organization_membership_id: '55555555-5555-4555-8555-555555555555',
              organization_id: CONTRACTOR,
              started_at: '2026-11-01T00:00:00Z',
              role_keys: ['opaque'],
            },
          ],
        },
      });
    }
    if (/^\/contractors\/[^/]+\/technicians\/me$/.test(path)) {
      return answer(route, 200, {
        data: {
          id: TECHNICIAN,
          contractor_id: CONTRACTOR,
          status: 'ACTIVE',
          created_at: '2026-10-28T18:00:00.000Z',
          profile_started_at: '2026-10-30T18:00:00.000Z',
          status_changed_at: '2026-11-02T00:00:00Z',
          version: 3,
          service_profile_approved: true,
        },
      });
    }
    if (/^\/contractors\/[^/]+$/.test(path)) {
      return answer(route, 200, {
        data: { id: CONTRACTOR, legal_name: 'Acme Heating LLC', version: 1 },
      });
    }
    if (path === `/technician/contractors/${CONTRACTOR}/work-orders`) {
      if (mocks.failWorkOrders?.() === true)
        return answer(route, 500, error('INTERNAL_UNEXPECTED'));
      return answer(route, 200, { data: { work_orders: [workOrder(5)] } });
    }
    const base = `/technician/work-orders/${WORK_ORDER}`;
    if (path === `${base}/tasks` && method === 'GET') {
      return (mocks.tasks ?? ((r) => answer(r, 200, tasksBody())))(route);
    }
    if (path === `${base}/tasks` && method === 'POST') {
      return (mocks.record ?? ((r) => answer(r, 200, recorded(NEW_TASK))))(route);
    }
    return answer(route, 500, error('INTERNAL_UNEXPECTED'));
  });
}

interface Posted {
  readonly key: string | undefined;
  readonly body: string | null;
}
function taskPosts(page: Page): Posted[] {
  const posts: Posted[] = [];
  page.on('request', (request: Request) => {
    if (request.method() === 'POST' && request.url().endsWith(`/work-orders/${WORK_ORDER}/tasks`)) {
      posts.push({ key: request.headers()['idempotency-key'], body: request.postData() });
    }
  });
  return posts;
}

async function openAndWrite(page: Page, words = WORDS): Promise<void> {
  await page.goto(`/jobs/${REQUEST}/tasks`);
  await expect(page.getByTestId('task-form')).toBeVisible();
  await page.getByTestId('task-description').fill(words);
}
const stored = (page: Page) => page.evaluate((key) => localStorage.getItem(key), INTENTS_KEY);

test('signed-out access to the task screen redirects to sign-in and calls no API', async ({
  page,
}) => {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(`${API_ORIGIN}/api/`)) calls.push(request.url());
  });
  await page.goto(`/jobs/${REQUEST}/tasks`);
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(calls).toEqual([]);
});

test.describe('Tasks (mocked states)', () => {
  test('a lost record is "may or may not"; a reload sends nothing by itself; the check resends the SAME key and body; then it is listed', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = taskPosts(page);
    let lost = true;
    await mock(page, {
      record: async (route) => {
        if (lost) {
          await route.abort('connectionreset');
          return;
        }
        await answer(route, 200, recorded(NEW_TASK));
      },
      tasks: (route) => answer(route, 200, lost ? tasksBody() : tasksBody({ tasks: [NEW_TASK] })),
    });
    await openAndWrite(page);
    await page.getByTestId('record-task').click();
    const result = page.getByTestId('task-result');
    await expect(result).toContainText('We could not confirm whether this task was recorded');
    await expect(result).toContainText('It may or may not have been saved.');
    await expect(page.getByTestId('task-sent-text')).toHaveText(WORDS);
    await expect(result).toBeFocused();
    await expect(page.getByTestId('task-form')).toHaveCount(0);
    await checkAccessibility();
    const sentBefore = posts.length;
    await page.reload();
    await expect(page.getByTestId('task-sent-text')).toHaveText(WORDS);
    expect(posts.length).toBe(sentBefore);
    lost = false;
    await page.getByTestId('task-check').click();
    await expect(result).toContainText('Task recorded. Fixora confirmed it.');
    await expect(page.getByTestId('task-text')).toHaveText(WORDS);
    expect(new Set(posts.map((p) => p.key)).size).toBe(1);
    expect(new Set(posts.map((p) => p.body)).size).toBe(1);
    // exactly the contract fields, under the scope version the server named
    const sent = JSON.parse(posts[0]?.body ?? '{}') as Record<string, unknown>;
    expect(Object.keys(sent).sort()).toEqual(
      ['completed_at', 'description', 'expected_version', 'scope_version_id'].sort(),
    );
    expect(sent).toMatchObject({ expected_version: 5, description: WORDS, scope_version_id: V1 });
    expect((await stored(page))?.includes(REQUEST) ?? false).toBe(false);
  });

  test('a lost record that is forgotten gives the words back to the form and stores nothing', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page, { record: (route) => route.abort('connectionreset') });
    await openAndWrite(page);
    await page.getByTestId('record-task').click();
    await expect(page.getByTestId('task-result')).toContainText('may or may not have been saved');
    await page.reload();
    await expect(page.getByTestId('task-sent-text')).toHaveText(WORDS);
    await page.getByTestId('task-forget').click();
    await expect(page.getByTestId('task-form')).toBeVisible();
    await expect(page.getByTestId('task-description')).toHaveValue(WORDS);
    expect((await stored(page))?.includes(REQUEST) ?? false).toBe(false);
  });

  test('offline: nothing is stored or sent (never queued); the words stay; online again, it is recorded', async ({
    page,
    signInAs,
    context,
  }) => {
    await signInAs('homeowner');
    const posts = taskPosts(page);
    await mock(page);
    await openAndWrite(page);
    await context.setOffline(true);
    await page.getByTestId('record-task').click();
    const result = page.getByTestId('task-result');
    await expect(result).toContainText('You are offline, so nothing was sent');
    await expect(result).toContainText('Nothing was kept to send later');
    await expect(page.getByTestId('task-description')).toHaveValue(WORDS);
    expect(posts).toHaveLength(0);
    expect((await stored(page))?.includes(REQUEST) ?? false).toBe(false);
    await context.setOffline(false);
    await page.getByTestId('record-task').click();
    await expect(result).toContainText('Task recorded.');
    expect(posts).toHaveLength(1);
  });

  for (const [name, status, body, title] of [
    ['a refusal (403)', 403, error('AUTH_FORBIDDEN'), 'Fixora did not let you record this task'],
    [
      'work no longer in progress (409)',
      409,
      error('SERVICE_WRITE_NOT_ALLOWED_IN_STATE', { record: 'workTask', state: 'COMPLETED' }),
      'Tasks cannot be recorded on this job right now',
    ],
    [
      'a stale version (409)',
      409,
      error('VERSION_CONFLICT'),
      'The job changed, so this request saved nothing',
    ],
    [
      'an instant the server refuses (400)',
      400,
      error('SERVICE_REQUEST_INVALID', { fields: ['completed_at'] }),
      'Fixora did not accept this task as written',
    ],
  ] as const) {
    test(`${name}: nothing was saved, the words are kept`, async ({
      page,
      signInAs,
      checkAccessibility,
    }) => {
      await signInAs('homeowner');
      await mock(page, { record: (route) => answer(route, status, body) });
      await openAndWrite(page);
      await page.getByTestId('record-task').click();
      const result = page.getByTestId('task-result');
      await expect(result).toContainText(title);
      await expect(result).toContainText('Nothing was saved');
      await expect(page.getByTestId('task-description')).toHaveValue(WORDS);
      if (status === 400) {
        await expect(page.getByTestId('task-invalid-fields')).toContainText(
          'the time it was recorded',
        );
      }
      expect((await stored(page))?.includes(REQUEST) ?? false).toBe(false);
      await checkAccessibility();
    });
  }

  test('rule 6: a failed background re-read keeps the last view with a small notice', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let reads = 0;
    await mock(page, {
      tasks: (route) => {
        reads += 1;
        return reads > 1
          ? answer(route, 503, error('SERVICE_PORT_UNAVAILABLE'))
          : answer(route, 200, tasksBody({ tasks: [task(T1)] }));
      },
    });
    await openAndWrite(page);
    await page.getByTestId('record-task').click();
    await expect(page.getByTestId('task-result')).toContainText('Task recorded.');
    await expect(page.getByTestId('tasks-reread-failed')).toBeVisible();
    await expect(page.getByTestId('tasks-list')).toBeVisible();
  });

  test('a background re-read the server refuses (a restricted account) takes the tasks off the page', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let reads = 0;
    await mock(page, {
      tasks: (route) => {
        reads += 1;
        return reads > 1
          ? answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED'))
          : answer(route, 200, tasksBody({ tasks: [task(T1)] }));
      },
    });
    await openAndWrite(page);
    await page.getByTestId('record-task').click();
    await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
    await expect(page.getByTestId('tasks-list')).toHaveCount(0);
  });

  test('"Forget it" on a device that refuses the removal, then allows it: the page says it is still kept only while it is', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page, { record: (route) => route.abort('connectionreset') });
    await openAndWrite(page);
    await page.getByTestId('record-task').click();
    await expectForgetTellsTheTruth({
      page,
      shown: page.getByTestId('task-sent-text'),
      forget: page.getByTestId('task-forget'),
    });
  });

  test('another tab forgot this send, or sent something else in its place: the old screen sends and removes nothing', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const sent = taskPosts(page);
    await mock(page, { record: (route) => route.abort('connectionreset') });
    await openAndWrite(page);
    await page.getByTestId('record-task').click();
    await expectOldScreenHarmless({
      page,
      storageKey: INTENTS_KEY,
      sent,
      shown: page.getByTestId('task-sent-text'),
      check: page.getByTestId('task-check'),
      forget: page.getByTestId('task-forget'),
    });
  });

  test('the account refused by the send itself: nothing of the job stays, also when the next reading fails', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const commands = sentTo(page, '/tasks');
    let sent = false;
    await mock(page, {
      tasks: (route) =>
        sent
          ? answer(route, 503, error('SERVICE_PORT_UNAVAILABLE'))
          : answer(route, 200, tasksBody({ tasks: [task(T1)] })),
      record: (route) => {
        sent = true;
        return answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED'));
      },
    });
    await openAndWrite(page);
    await page.getByTestId('record-task').click();
    await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
    await expect(page.getByTestId('tasks-list')).toHaveCount(0);
    await expect(page.getByTestId('task-form')).toHaveCount(0);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(
      page.locator('[data-state="unavailable"], [data-state="provider_unavailable"]'),
    ).toBeVisible();
    await expect(page.getByTestId('tasks-list')).toHaveCount(0);
    sent = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId('tasks-list')).toBeVisible();
    // the refusal was of the account, not of the send: it is kept, and checking it is the same command
    await page.getByTestId('task-check').click();
    await expect.poll(() => commands.length).toBe(2);
    expect(commands[0]?.key).toBeTruthy();
    expect(commands[1]).toEqual(commands[0]);
  });

  test('no task offered: the list read-only, a sentence and links, never a dead end', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await mock(page, {
      tasks: (route) =>
        answer(
          route,
          200,
          tasksBody({ tasks: [task(T1)], can_record_task: false, scope_version_id: null }),
        ),
    });
    await page.goto(`/jobs/${REQUEST}/tasks`);
    await expect(page.getByTestId('task')).toHaveCount(1);
    await expect(page.getByTestId('tasks-closed')).toBeVisible();
    await expect(page.getByTestId('task-form')).toHaveCount(0);
    await expect(page.getByTestId('tasks-scope-link')).toBeVisible();
    await checkAccessibility();
  });
});
