import type { Page, Request, Route } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  TECHNICIAN_WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  takeContractViolations,
  test,
} from '../harness/index.js';
import { expectForgetTellsTheTruth, expectOldScreenHarmless } from '../harness/other-tab.js';
import { sentTo } from '../harness/sent-keys.js';

/**
 * FIX-TECH-009: the states of the scope-change screen that the real server cannot be driven to on
 * demand (a lost response, each refusal, an outage, a refused price (FIX-TECH-021), the device offline, a
 * confirmed stop). Every one runs against a MOCKED API origin, and every 2xx body served is held to
 * the published contract by the E2E control server (`checkMockedAnswer`; the spec fails on any
 * violation). The journey itself (a request on the screen, the homeowner's approval and rejection
 * through the real routes, the path recorded on the screen and confirmed by staff, the stale screen,
 * a priced work order, a stranger) runs UNMOCKED in `tech-009-scope-change.spec.ts`.
 */
const CONTRACTOR = '33333333-3333-4333-8333-333333333333';
const TECHNICIAN = 'abcdef12-3333-4333-8333-333333333333';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const V1 = '11111111-1111-4111-8111-111111111111';
const V2 = '22222222-2222-4222-8222-222222222222';
const CHANGE = '77777777-7777-4777-8777-777777777777';
const PATH = '88888888-8888-4888-8888-888888888888';
const CORS = {
  'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id, idempotency-replayed',
};
const INTENTS_KEY = 'fixora.technician.scope-change-intents.v1';
const WORDS = 'Clear the condensate line and replace the cracked trap.';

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

const version = (id: string, n: number, words: string) => ({
  id,
  work_order_id: WORK_ORDER,
  version_number: n,
  based_on_scope_version_id: n === 1 ? null : V1,
  work_description: words,
  created_at: '2030-01-05T15:00:00Z',
  price: null,
});
const V1_ROW = version(V1, 1, 'Clear the condensate line.');
const V2_ROW = version(V2, 2, WORDS);
const change = (status: string) => ({
  id: CHANGE,
  work_order_id: WORK_ORDER,
  base_scope_version_id: V1,
  proposed_scope_version_id: V2,
  status,
  requested_at: '2030-01-05T16:00:00Z',
  decided_at: status === 'PENDING' ? null : '2030-01-05T17:00:00Z',
  version: status === 'PENDING' ? 1 : 2,
});
const scopeBody = (extra: Record<string, unknown> = {}) => ({
  data: {
    work_order_id: WORK_ORDER,
    work_order_state: 'IN_PROGRESS',
    current: V1_ROW,
    pending_change: null,
    work_order_version: 5,
    can_confirm_scope: false,
    can_start_work: false,
    // FIX-TECH-021 D-1, D-4: never without a price; the screen reads the priced statement
    can_request_scope_change: false,
    can_record_rejection_path: false,
    rejection_path: null,
    can_confirm_scope_with_price: false,
    can_request_scope_change_with_price: true,
    ...extra,
  },
});
const historyBody = (versions: unknown[] = [V1_ROW], changes: unknown[] = []) => ({
  data: { work_order_id: WORK_ORDER, current_scope_version_id: V1, versions, changes },
});
const workOrder = (v: number, state = 'IN_PROGRESS') => ({
  id: WORK_ORDER,
  service_request_id: REQUEST,
  state,
  state_changed_at: '2030-01-05T14:00:00Z',
  version: v,
});
const requested = {
  data: {
    work_order: workOrder(6, 'SCOPE_CHANGE_PENDING'),
    scope_version: V2_ROW,
    scope_change: change('PENDING'),
  },
};
const waitingScope = scopeBody({
  work_order_state: 'SCOPE_CHANGE_PENDING',
  pending_change: change('PENDING'),
  work_order_version: 6,
  can_request_scope_change_with_price: false,
});
const waitingHistory = historyBody([V1_ROW, V2_ROW], [change('PENDING')]);

type Handler = (route: Route) => Promise<void>;
interface Mocks {
  /** G-OWNER-BIND-2: the self read itself, when a state names another person or fails later. */
  readonly memberships?: Handler;
  /** G-OWNER-BIND-2 review M-1: the work-order list read fails while this says so. */
  readonly failWorkOrders?: () => boolean;
  readonly scope?: Handler;
  readonly history?: Handler;
  readonly request?: Handler;
  readonly path?: Handler;
}

/** One dispatcher over the API origin: the self reads, the work-order list, the scope reads and writes. */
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
    if (path === `${base}/scope` && method === 'GET') {
      return (mocks.scope ?? ((r) => answer(r, 200, scopeBody())))(route);
    }
    if (path === `${base}/scope-history`) {
      return (mocks.history ?? ((r) => answer(r, 200, historyBody())))(route);
    }
    if (path === `${base}/scope-changes/v2` && method === 'POST') {
      return (mocks.request ?? ((r) => answer(r, 201, requested)))(route);
    }
    if (path === `${base}/rejection-path` && method === 'POST') {
      return (mocks.path ?? ((r) => answer(r, 500, error('INTERNAL_UNEXPECTED'))))(route);
    }
    return answer(route, 500, error('INTERNAL_UNEXPECTED'));
  });
}

interface Posted {
  readonly path: string;
  readonly key: string | undefined;
  readonly body: string | null;
}
function changePosts(page: Page): Posted[] {
  const posts: Posted[] = [];
  page.on('request', (request: Request) => {
    if (request.method() === 'POST' && request.url().includes(`/work-orders/${WORK_ORDER}/`)) {
      posts.push({
        path: new URL(request.url()).pathname.replace(
          `/api/v1/technician/work-orders/${WORK_ORDER}`,
          '',
        ),
        key: request.headers()['idempotency-key'],
        body: request.postData(),
      });
    }
  });
  return posts;
}

async function openAndWrite(page: Page, words = WORDS): Promise<void> {
  await page.goto(`/jobs/${REQUEST}/scope-change`);
  await expect(page.getByTestId('change-form')).toBeVisible();
  await page.getByTestId('change-input').fill(words);
  await page.getByTestId('change-labor').fill('145.50');
}
/** FIX-TECH-021 D-7: the review, then "Yes": the one confirmed send. */
async function requestTap(page: Page): Promise<void> {
  await page.getByTestId('request-change').click();
  await expect(page.getByTestId('change-confirm')).toBeVisible();
  await page.getByTestId('change-confirm-yes').click();
}
/** The price the screen sends for 145.50 (TEST DATA). */
const SENT_PRICE = {
  lines: [{ kind: 'LABOR', amount: { amount_minor: 14550, currency: 'USD' } }],
  total: { amount_minor: 14550, currency: 'USD' },
};
const stored = (page: Page) => page.evaluate((key) => localStorage.getItem(key), INTENTS_KEY);

test('signed-out access to the scope-change screen redirects to sign-in and calls no API', async ({
  page,
}) => {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(`${API_ORIGIN}/api/`)) calls.push(request.url());
  });
  await page.goto(`/jobs/${REQUEST}/scope-change`);
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(calls).toEqual([]);
});

test.describe('Scope change (mocked states)', () => {
  test('a lost request is "may or may not"; a reload sends nothing by itself; the check resends the SAME key and words; then waiting', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = changePosts(page);
    let lost = true;
    await mock(page, {
      request: async (route) => {
        if (lost) {
          await route.abort('connectionreset');
          return;
        }
        await answer(route, 201, requested);
      },
      scope: (route) => answer(route, 200, lost ? scopeBody() : waitingScope),
      history: (route) => answer(route, 200, lost ? historyBody() : waitingHistory),
    });
    await openAndWrite(page);
    await requestTap(page);
    const result = page.getByTestId('change-result');
    await expect(result).toContainText('We could not confirm whether your change was saved');
    await expect(result).toContainText('It may or may not have been saved.');
    await expect(page.getByTestId('change-sent-text')).toHaveText(WORDS);
    await expect(result).toBeFocused();
    await expect(page.getByTestId('change-form')).toHaveCount(0);
    await checkAccessibility();
    const sentBefore = posts.length;
    await page.reload();
    await expect(page.getByTestId('change-sent-text')).toHaveText(WORDS);
    expect(posts.length).toBe(sentBefore);
    lost = false;
    await page.getByTestId('change-check').click();
    await expect(result).toContainText('Change requested. Fixora recorded it.');
    await expect(page.getByTestId('change-status')).toHaveText(
      "Waiting for the homeowner's decision",
    );
    expect(new Set(posts.map((p) => p.key)).size).toBe(1);
    expect(new Set(posts.map((p) => p.body)).size).toBe(1);
    // FIX-TECH-021 D-8: the words, the version and the reviewed price
    expect(JSON.parse(posts[0]?.body ?? '{}')).toEqual({
      expected_version: 5,
      work_description: WORDS,
      price: SENT_PRICE,
    });
    expect((await stored(page))?.includes(REQUEST) ?? false).toBe(false);
  });

  for (const refused of [true, false]) {
    test(`while a change waits, a reading that is ${refused ? 'refused takes it off the page' : 'not answered keeps the last view and says so'}`, async ({
      page,
      signInAs,
    }) => {
      await signInAs('homeowner');
      await page.clock.install();
      let later = false;
      await mock(page, {
        scope: (route) => {
          if (!later) return answer(route, 200, waitingScope);
          return refused
            ? answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED'))
            : answer(route, 503, error('SERVICE_PORT_UNAVAILABLE'));
        },
        history: (route) => answer(route, 200, waitingHistory),
      });
      await page.goto(`/jobs/${REQUEST}/scope-change`);
      await expect(page.locator('main')).toContainText(WORDS);
      later = true;
      await page.clock.fastForward(61_000);
      if (refused) {
        await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
        await expect(page.locator('main')).not.toContainText(WORDS);
      } else {
        await expect(page.getByTestId('change-poll-failed')).toBeVisible();
        await expect(page.locator('main')).toContainText(WORDS);
      }
    });
  }

  test('"Forget it" on a device that refuses the removal, then allows it: the page says it is still kept only while it is', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page, { request: (route) => route.abort('connectionreset') });
    await openAndWrite(page);
    await requestTap(page);
    await expectForgetTellsTheTruth({
      page,
      shown: page.getByTestId('change-sent-text'),
      forget: page.getByTestId('change-forget'),
    });
  });

  test('another tab forgot this send, or sent something else in its place: the old screen sends and removes nothing', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const sent = changePosts(page);
    await mock(page, { request: (route) => route.abort('connectionreset') });
    await openAndWrite(page);
    await requestTap(page);
    await expectOldScreenHarmless({
      page,
      storageKey: INTENTS_KEY,
      sent,
      shown: page.getByTestId('change-sent-text'),
      check: page.getByTestId('change-check'),
      forget: page.getByTestId('change-forget'),
    });
  });

  test('the account refused by the send itself: nothing of the job stays, also when the next reading fails', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const commands = sentTo(page, '/scope-changes/v2');
    let sent = false;
    await mock(page, {
      scope: (route) =>
        sent
          ? answer(route, 503, error('SERVICE_PORT_UNAVAILABLE'))
          : answer(route, 200, scopeBody()),
      request: (route) => {
        sent = true;
        return answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED'));
      },
    });
    await openAndWrite(page);
    await requestTap(page);
    await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
    await expect(page.getByTestId('change-current')).toHaveCount(0);
    await expect(page.getByTestId('change-form')).toHaveCount(0);
    await page.getByRole('alert').getByRole('button', { name: 'Try again' }).click();
    await expect(
      page.locator('[data-state="unavailable"], [data-state="provider_unavailable"]'),
    ).toBeVisible();
    await expect(page.getByTestId('change-current')).toHaveCount(0);
    sent = false;
    await page.getByRole('alert').getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId('change-current')).toBeVisible();
    // the refusal was of the account, not of the send: it is kept, and checking it is the same command
    await page.getByTestId('change-check').click();
    await expect.poll(() => commands.length).toBe(2);
    expect(commands[0]?.key).toBeTruthy();
    expect(commands[1]).toEqual(commands[0]);
  });

  test('SERVICE_SCOPE_CHANGE_PENDING (a race): "only one change can wait", nothing saved, the words kept, the waiting change shown', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    let reads = 0;
    await mock(page, {
      request: (route) => answer(route, 409, error('SERVICE_SCOPE_CHANGE_PENDING')),
      scope: (route) => {
        reads += 1;
        return answer(route, 200, reads > 1 ? waitingScope : scopeBody());
      },
      history: (route) => answer(route, 200, reads > 1 ? waitingHistory : historyBody()),
    });
    await openAndWrite(page, 'My own words.');
    await requestTap(page);
    const result = page.getByTestId('change-result');
    await expect(result).toContainText('Another change is already waiting for a decision');
    await expect(result).toContainText('Nothing was saved');
    await expect(page.getByTestId('change-conflict-unsent')).toHaveText('My own words.');
    await expect(page.getByTestId('change-conflict-waiting')).toBeVisible();
    await expect(page.getByTestId('change-form')).toHaveCount(0);
    await checkAccessibility();
  });

  test('FIX-TECH-021 D-10: a refused price (PRICE_REQUIRED) names the price, saves nothing and keeps the words and amounts', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page, {
      request: (route) =>
        answer(
          route,
          409,
          error('SERVICE_PRECONDITION_NOT_MET', { precondition: 'PRICE_REQUIRED' }),
        ),
    });
    await openAndWrite(page, 'My own words for this job.');
    await requestTap(page);
    const result = page.getByTestId('change-result');
    await expect(result).toContainText('Fixora did not accept this price');
    await expect(page.getByTestId('change-invalid-fields')).toContainText('the price');
    await expect(page.getByTestId('change-refused-not-for-release')).toBeVisible();
    await expect(page.getByTestId('change-input')).toHaveValue('My own words for this job.');
    await expect(page.getByTestId('change-labor')).toHaveValue('145.50');
  });

  for (const [name, status, body, title] of [
    ['not permitted', 403, error('AUTH_FORBIDDEN'), 'Fixora did not let you request this change'],
    [
      'an outage',
      503,
      error('SERVICE_PORT_UNAVAILABLE'),
      'Fixora could not take your change right now',
    ],
  ] as const) {
    test(`a refusal (${name}) is truthful, claims no reason and keeps the words`, async ({
      page,
      signInAs,
      checkAccessibility,
    }) => {
      await signInAs('homeowner');
      const posts = changePosts(page);
      await mock(page, { request: (route) => answer(route, status, body) });
      await openAndWrite(page);
      await requestTap(page);
      const result = page.getByTestId('change-result');
      await expect(result).toContainText(title);
      await expect(result).not.toContainText(/suspend|assign|ended|status/i);
      if (status === 503) {
        await expect(result).toContainText('It was not saved.');
        await expect(page.getByTestId('change-check')).toHaveText('Try again');
        await page.getByTestId('change-check').click();
        await expect(result).toContainText(title);
        expect(new Set(posts.map((p) => p.key)).size).toBe(1);
      } else {
        await expect(result).toContainText('Nothing was saved.');
        await expect(page.getByTestId('change-input')).toHaveValue(WORDS);
      }
      await checkAccessibility();
    });
  }

  test('D-7: offline, nothing is stored or sent (never queued); the words stay; online again, it is requested', async ({
    page,
    signInAs,
    context,
  }) => {
    await signInAs('homeowner');
    const posts = changePosts(page);
    await mock(page);
    await openAndWrite(page);
    await context.setOffline(true);
    await requestTap(page);
    const result = page.getByTestId('change-result');
    await expect(result).toContainText('You are offline, so nothing was sent');
    await expect(result).toContainText('never kept to send later');
    await expect(page.getByTestId('change-input')).toHaveValue(WORDS);
    expect(posts).toHaveLength(0);
    expect((await stored(page))?.includes(REQUEST) ?? false).toBe(false);
    await context.setOffline(false);
    await requestTap(page);
    await expect(result).toContainText('Change requested.');
    expect(posts).toHaveLength(1);
  });

  test('a lost path record is "may or may not" and the check resends the SAME key and choice; a confirmed stop shows as Fixora holds it', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = changePosts(page);
    let lost = true;
    let recorded = false;
    const rejected = historyBody([V1_ROW, V2_ROW], [change('REJECTED')]);
    const path = (confirmedAt: string | null) => ({
      id: PATH,
      work_order_id: WORK_ORDER,
      scope_change_id: CHANGE,
      choice: 'CANCEL',
      chosen_at: '2030-01-05T18:00:00Z',
      confirmed_at: confirmedAt,
    });
    await mock(page, {
      scope: (route) =>
        answer(
          route,
          200,
          scopeBody({
            work_order_state: recorded ? 'CANCELLED' : 'CUSTOMER_REJECTED',
            work_order_version: 7,
            can_request_scope_change_with_price: false,
            can_record_rejection_path: !recorded,
            rejection_path: recorded ? path('2030-01-05T19:00:00Z') : null,
          }),
        ),
      history: (route) => answer(route, 200, rejected),
      path: async (route) => {
        if (lost) {
          await route.abort('connectionreset');
          return;
        }
        recorded = true;
        await answer(route, 201, {
          data: { work_order: workOrder(8, 'CUSTOMER_REJECTED'), rejection_path: path(null) },
        });
      },
    });
    await page.goto(`/jobs/${REQUEST}/scope-change`);
    await expect(page.getByTestId('change-status')).toHaveText('Rejected by the homeowner');
    await page.getByTestId('path-cancel').check();
    await page.getByTestId('record-path').click();
    const result = page.getByTestId('change-result');
    await expect(result).toContainText('We could not confirm whether your choice was recorded');
    await expect(page.getByTestId('path-sent')).toContainText('Stop the job');
    await expect(page.getByTestId('path-form')).toHaveCount(0);
    await checkAccessibility();
    lost = false;
    await page.getByTestId('change-check').click();
    await expect(result).toContainText('Your choice is recorded. Fixora recorded it.');
    expect(posts.every((p) => p.path === '/rejection-path')).toBe(true);
    expect(new Set(posts.map((p) => p.key)).size).toBe(1);
    expect(JSON.parse(posts[0]?.body ?? '{}')).toEqual({ expected_version: 7, choice: 'CANCEL' });
    // the person at Fixora confirmed the stop (the mocked read): shown, and nothing is offered
    await expect(page.getByTestId('path-recorded-choice')).toHaveText('Stop the job');
    await expect(page.getByTestId('path-confirmed')).toContainText('Fixora confirmed it');
    // review m5: a confirmed stop is said as such (display only, from the recorded path)
    await expect(page.getByTestId('change-closed')).toHaveAttribute('data-reason', 'stopped');
    await expect(page.getByTestId('change-closed')).toContainText(
      'confirmed your choice to stop this job',
    );
    await expect(page.getByTestId('path-form')).toHaveCount(0);
    await expect(page.getByTestId('change-form')).toHaveCount(0);
    await checkAccessibility();
  });
});

/** G-OWNER-BIND-2: the self read naming `user`, or failing with 500 when `user` is null. */
const membershipsOf =
  (who: () => string | null): Handler =>
  (route) => {
    const user = who();
    return user === null
      ? answer(route, 500, error('INTERNAL_UNEXPECTED'))
      : answer(route, 200, {
          data: {
            user_id: user,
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
  };
const PERSON_A = '44444444-4444-4444-8444-444444444444';
const PERSON_B = '45555555-4444-4444-8444-444444444444';

test.describe('G-OWNER-BIND-2: the person is read again right before a stored scope change request is sent', () => {
  test('another person at the FIRST send: nothing is sent, the screen reads again as them, nothing of the first person kept', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = changePosts(page);
    let person: string | null = PERSON_A;
    await mock(page, { memberships: membershipsOf(() => person) });
    await openAndWrite(page);
    person = PERSON_B;
    await requestTap(page);
    await expect(page.getByTestId('change-form')).toBeVisible();
    await expect(page.getByTestId('change-input')).toHaveValue('');
    await page.waitForTimeout(1_000);
    expect(posts).toEqual([]);
    await expect(page.getByTestId('change-result')).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText(WORDS);
    expect((await stored(page)) ?? '').not.toContain(WORDS);
  });

  test('G-OWNER-BIND-2: the send answers 401 and the renewal lands on another person: the retry is NOT sent (one POST)', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = changePosts(page);
    let person: string | null = PERSON_A;
    await mock(page, {
      memberships: membershipsOf(() => person),
      request: (route) => {
        // the session expired; the renewal that follows signs in someone else
        person = PERSON_B;
        return answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'));
      },
    });
    await openAndWrite(page);
    await requestTap(page);
    await expect(page.getByTestId('change-form')).toBeVisible();
    await expect(page.getByTestId('change-input')).toHaveValue('');
    await page.waitForTimeout(1_500);
    expect(posts).toHaveLength(1);
    // the dropped retry is not an expiry: the renewed session stays signed in, no sign-in prompt
    await expect(page.locator('[data-state="session_expired"]')).toHaveCount(0);
    await expect(page.getByTestId('change-result')).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText(WORDS);
    expect((await stored(page)) ?? '').not.toContain(WORDS);
  });

  test('the self read works at opening but FAILS at the send: nothing is sent, the ordinary error, the send is kept', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = changePosts(page);
    let person: string | null = PERSON_A;
    await mock(page, { memberships: membershipsOf(() => person) });
    await openAndWrite(page);
    person = null;
    await requestTap(page);
    await expect(page.getByTestId('support-reference')).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(posts).toEqual([]);
    expect((await stored(page)) ?? '').toContain(WORDS);
  });
});

test.describe('G-OWNER-BIND-2 review M-1: nothing of the first person stays when the next person’s read fails', () => {
  test('a renewal lands on another person whose read then fails: the first person’s scope change request is not shown, the entry kept', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = changePosts(page);
    let person: string | null = PERSON_A;
    await mock(page, {
      memberships: membershipsOf(() => person),
      failWorkOrders: () => person === PERSON_B,
      request: (route) => {
        // the session expired; the renewal that follows signs in someone else
        person = PERSON_B;
        return answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'));
      },
    });
    await openAndWrite(page);
    await requestTap(page);
    await expect(page.getByTestId('support-reference')).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(posts).toHaveLength(1);
    await expect(page.locator('main')).not.toContainText(WORDS);
    // the entry stays on the device until the right person's read deletes it, never shown
    expect((await stored(page)) ?? '').toContain(WORDS);
  });

  test('another person at the tap whose read then fails: nothing sent, the first person’s scope change request is not shown', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = changePosts(page);
    let person: string | null = PERSON_A;
    await mock(page, {
      memberships: membershipsOf(() => person),
      failWorkOrders: () => person === PERSON_B,
    });
    await openAndWrite(page);
    person = PERSON_B;
    await requestTap(page);
    await expect(page.getByTestId('support-reference')).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(posts).toEqual([]);
    await expect(page.locator('main')).not.toContainText(WORDS);
  });
});

test.describe('G-OWNER-BIND-2 review m-3: the path after a rejection is gated the same way', () => {
  const rejectedScope = (r: Route) =>
    answer(
      r,
      200,
      scopeBody({
        work_order_state: 'CUSTOMER_REJECTED',
        work_order_version: 7,
        can_request_scope_change_with_price: false,
        can_record_rejection_path: true,
      }),
    );
  const rejectedHistory = (r: Route) =>
    answer(r, 200, historyBody([V1_ROW, V2_ROW], [change('REJECTED')]));
  const STORED_CHOICE = '"choice":"CANCEL"';

  test('another person at the path tap: nothing is sent, the screen reads again, the choice not kept', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = changePosts(page);
    let person: string | null = PERSON_A;
    await mock(page, {
      memberships: membershipsOf(() => person),
      scope: rejectedScope,
      history: rejectedHistory,
    });
    await page.goto(`/jobs/${REQUEST}/scope-change`);
    await page.getByTestId('path-cancel').check();
    person = PERSON_B;
    await page.getByTestId('record-path').click();
    await expect(page.getByTestId('path-form')).toBeVisible();
    await expect(page.getByTestId('path-cancel')).not.toBeChecked();
    await page.waitForTimeout(1_000);
    expect(posts).toEqual([]);
    await expect(page.getByTestId('change-result')).toHaveCount(0);
    expect((await stored(page)) ?? '').not.toContain(STORED_CHOICE);
  });

  test('the path send answers 401 and the renewal lands on another person: ONE POST, nothing shown or kept', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = changePosts(page);
    let person: string | null = PERSON_A;
    await mock(page, {
      memberships: membershipsOf(() => person),
      scope: rejectedScope,
      history: rejectedHistory,
      path: (route) => {
        person = PERSON_B;
        return answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'));
      },
    });
    await page.goto(`/jobs/${REQUEST}/scope-change`);
    await page.getByTestId('path-cancel').check();
    await page.getByTestId('record-path').click();
    await expect(page.getByTestId('path-form')).toBeVisible();
    await expect(page.getByTestId('path-cancel')).not.toBeChecked();
    await page.waitForTimeout(1_500);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.path).toBe('/rejection-path');
    await expect(page.locator('[data-state="session_expired"]')).toHaveCount(0);
    await expect(page.getByTestId('change-result')).toHaveCount(0);
    expect((await stored(page)) ?? '').not.toContain(STORED_CHOICE);
  });
});

test.describe('G-OWNER-BIND-2 second review MAJ-1: a renewal inside the owner read before the send', () => {
  test('the owner read is expired, renewed, then fails: nothing sent, the first person’s scope change request not shown, the entry kept', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = changePosts(page);
    let phase: 'a' | 'expire' | 'fail' = 'a';
    await mock(page, {
      memberships: (route) => {
        if (phase === 'expire') {
          // the session expired at the owner read; the renewal signs in, the re-read then fails
          phase = 'fail';
          return answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'));
        }
        return membershipsOf(() => (phase === 'fail' ? null : PERSON_A))(route);
      },
    });
    await openAndWrite(page);
    phase = 'expire';
    await requestTap(page);
    await expect(page.getByTestId('support-reference')).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(phase).toBe('fail');
    expect(posts).toEqual([]);
    await expect(page.locator('main')).not.toContainText(WORDS);
    expect((await stored(page)) ?? '').toContain(WORDS);
  });
});

/** FIX-TECH-OWNER-BIND-3: another person's fixture token (another uuid), put in the tab before a renewal. */
const PERSON_B_TOKEN = 'fixture-46666666-4444-4444-8444-444444444444';
const mountId = (page: Page): Promise<string | null> =>
  page.locator('[data-mount-id]').first().getAttribute('data-mount-id');

test.describe('FIX-TECH-OWNER-BIND-3: the screen’s own load after a renewal', () => {
  test('the load is renewed to ANOTHER provider person whose read then fails: the screen starts afresh, nothing of the first person shown or kept, nothing sent', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = changePosts(page);
    let phase: 'a' | 'expire' | 'b' = 'a';
    await mock(page, {
      memberships: async (route) => {
        if (phase === 'expire') {
          // the session expired at the load's self read; the tab now holds another person, whom
          // the renewal finds; that person's reads then fail
          phase = 'b';
          await page.evaluate(
            ([key, value]) => {
              sessionStorage.setItem(key, value);
            },
            [FIXTURE_SESSION_KEY, PERSON_B_TOKEN] as const,
          );
          return answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'));
        }
        return membershipsOf(() => (phase === 'b' ? null : PERSON_A))(route);
      },
      request: (route) => route.abort('connectionreset'),
    });
    await openAndWrite(page);
    await requestTap(page);
    await expect(page.getByTestId('change-result')).toContainText('may or may not');
    await expect(page.locator('main')).toContainText(WORDS);
    expect((await stored(page)) ?? '').toContain(WORDS);
    // the lost send's own attempts (the command runner retries a lost answer); nothing after them
    const sent = posts.length;
    const mounted = await mountId(page);
    phase = 'expire';
    await page.getByTestId('change-refresh').click();
    await expect(page.getByTestId('support-reference').first()).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(phase).toBe('b');
    // the exposure itself: the error state never shows the first person's words
    await expect(page.locator('main')).not.toContainText(WORDS);
    expect(posts).toHaveLength(sent);
    expect(await mountId(page)).not.toBe(mounted);
    await expect(page.locator('[data-state="session_expired"]')).toHaveCount(0);
    // the sign-out cleanups ran on the person change: the first person's stored send is gone
    expect((await stored(page)) ?? '').not.toContain(WORDS);
  });
});
