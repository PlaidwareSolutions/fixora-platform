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
import {
  anotherTab,
  expectForgetTellsTheTruth,
  expectOldScreenHarmless,
  expectSaidElsewhere,
} from '../harness/other-tab.js';
import { sentTo } from '../harness/sent-keys.js';

/**
 * FIX-TECH-008: the states of the scope screen that the real server cannot be driven to on demand (a
 * lost response, each refusal of `confirmScopeV2` and `startWork`, an outage, a refused price
 * (FIX-TECH-021), the device offline, a second tab). Every one runs against a MOCKED
 * API origin, and every 2xx body served is held to the published contract by the E2E control server
 * (`checkMockedAnswer`; the spec fails on any violation). The journey itself (from a recorded finding
 * to a confirmed scope to started work, the stale-version conflict, the start refused before a
 * confirmed scope, a stranger) runs UNMOCKED in `tech-008-scope.spec.ts`.
 */
const CONTRACTOR = '33333333-3333-4333-8333-333333333333';
const TECHNICIAN = 'abcdef12-3333-4333-8333-333333333333';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const V1 = '11111111-1111-4111-8111-111111111111';
const CORS = {
  'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id, idempotency-replayed',
};
const INTENTS_KEY = 'fixora.technician.scope-intents.v1';
const WORDS = 'Clear the condensate line and flush the trap.';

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
const answerOf400 = (fields: string[]) =>
  [400, error('SERVICE_REQUEST_INVALID', { fields })] as const;

const version = (extra: Record<string, unknown> = {}) => ({
  id: V1,
  work_order_id: WORK_ORDER,
  version_number: 1,
  based_on_scope_version_id: null,
  work_description: WORDS,
  created_at: '2030-01-05T15:00:00Z',
  price: null,
  ...extra,
});
const scopeBody = (extra: Record<string, unknown> = {}) => ({
  data: {
    work_order_id: WORK_ORDER,
    work_order_state: 'TECH_REVIEW',
    current: null,
    pending_change: null,
    work_order_version: 3,
    // FIX-TECH-021 D-1, D-4: never without a price; the screen reads the priced statement
    can_confirm_scope: false,
    can_confirm_scope_with_price: true,
    can_start_work: false,
    // FIX-TECH-009 D-3: required by the contract; this screen reads none of them
    can_request_scope_change: false,
    can_record_rejection_path: false,
    rejection_path: null,
    can_request_scope_change_with_price: false,
    ...extra,
  },
});
const historyBody = (versions: unknown[] = []) => ({
  data: {
    work_order_id: WORK_ORDER,
    current_scope_version_id: versions.length > 0 ? V1 : null,
    versions,
    changes: [],
  },
});
const workOrder = (version: number, state = 'TECH_REVIEW') => ({
  id: WORK_ORDER,
  service_request_id: REQUEST,
  state,
  state_changed_at: '2030-01-05T14:00:00Z',
  version,
});
const confirmed = { data: { work_order: workOrder(5, 'ARRIVED'), scope_version: version() } };
const started = { data: { work_order: workOrder(6, 'IN_PROGRESS') } };

type Handler = (route: Route) => Promise<void>;
interface Mocks {
  /** G-OWNER-BIND-2: the self read itself, when a state names another person or fails later. */
  readonly memberships?: Handler;
  /** G-OWNER-BIND-2 review M-1: the work-order list read fails while this says so. */
  readonly failWorkOrders?: () => boolean;
  readonly scope?: Handler;
  readonly history?: Handler;
  readonly confirm?: Handler;
  readonly start?: Handler;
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
      return answer(route, 200, { data: { work_orders: [workOrder(3)] } });
    }
    const base = `/technician/work-orders/${WORK_ORDER}`;
    if (path === `${base}/scope` && method === 'GET') {
      return (mocks.scope ?? ((r) => answer(r, 200, scopeBody())))(route);
    }
    if (path === `${base}/scope-history`) {
      return (mocks.history ?? ((r) => answer(r, 200, historyBody())))(route);
    }
    if (path === `${base}/scope/confirm/v2` && method === 'POST') {
      return (mocks.confirm ?? ((r) => answer(r, 200, confirmed)))(route);
    }
    if (path === `${base}/start` && method === 'POST') {
      return (mocks.start ?? ((r) => answer(r, 200, started)))(route);
    }
    return answer(route, 500, error('INTERNAL_UNEXPECTED'));
  });
}

interface Posted {
  readonly path: string;
  readonly key: string | undefined;
  readonly body: string | null;
}
function scopePosts(page: Page): Posted[] {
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
  await page.goto(`/jobs/${REQUEST}/scope`);
  await expect(page.getByTestId('scope-form')).toBeVisible();
  await page.getByTestId('scope-input').fill(words);
  await page.getByTestId('scope-labor').fill('100');
  await page.getByTestId('scope-materials').fill('25.50');
}
/** FIX-TECH-021 D-7: the review, then "Yes": the one confirmed send. */
async function confirmTap(page: Page): Promise<void> {
  await page.getByTestId('confirm-scope').click();
  await expect(page.getByTestId('scope-confirm')).toBeVisible();
  await page.getByTestId('scope-confirm-yes').click();
}
/** The price the screen sends for 100 and 25.50 (TEST DATA). */
const SENT_PRICE = {
  lines: [
    { kind: 'LABOR', amount: { amount_minor: 10000, currency: 'USD' } },
    { kind: 'MATERIALS', amount: { amount_minor: 2550, currency: 'USD' } },
  ],
  total: { amount_minor: 12550, currency: 'USD' },
};
const stored = (page: Page) => page.evaluate((key) => localStorage.getItem(key), INTENTS_KEY);

test('signed-out access to the scope redirects to sign-in and calls no API', async ({ page }) => {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(`${API_ORIGIN}/api/`)) calls.push(request.url());
  });
  await page.goto(`/jobs/${REQUEST}/scope`);
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(calls).toEqual([]);
});

test.describe('Scope (mocked states)', () => {
  test('a lost confirmation is "may or may not"; a reload sends nothing by itself; the check resends the SAME key and words; then confirmed', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = scopePosts(page);
    let lost = true;
    let reads = 0;
    await mock(page, {
      confirm: async (route) => {
        if (lost) {
          await route.abort('connectionreset');
          return;
        }
        await answer(route, 200, confirmed);
      },
      scope: (route) => {
        reads += 1;
        return answer(
          route,
          200,
          lost
            ? scopeBody()
            : scopeBody({
                current: version(),
                can_confirm_scope_with_price: false,
                can_start_work: true,
              }),
        );
      },
      history: (route) => answer(route, 200, historyBody(lost ? [] : [version()])),
    });
    await openAndWrite(page);
    await confirmTap(page);
    const result = page.getByTestId('scope-result');
    await expect(result).toContainText('We could not confirm whether your scope was confirmed');
    await expect(result).toContainText('It may or may not have been confirmed.');
    await expect(page.getByTestId('scope-sent-text')).toHaveText(WORDS);
    await expect(result).toBeFocused();
    await expect(page.getByTestId('scope-form')).toHaveCount(0);
    await checkAccessibility();
    const sentBefore = posts.length;
    await page.reload();
    await expect(page.getByTestId('scope-sent-text')).toHaveText(WORDS);
    expect(posts.length).toBe(sentBefore);
    lost = false;
    await page.getByTestId('scope-check').click();
    await expect(result).toContainText('Scope confirmed. Fixora confirmed it.');
    await expect(page.getByTestId('scope-current-number')).toHaveText('Current scope: version 1');
    await expect(page.getByTestId('start-work')).toBeVisible();
    expect(new Set(posts.map((p) => p.key)).size).toBe(1);
    expect(new Set(posts.map((p) => p.body)).size).toBe(1);
    // FIX-TECH-021 D-8: the words, the version and the price, exactly as reviewed
    expect(JSON.parse(posts[0]?.body ?? '{}')).toEqual({
      expected_version: 3,
      work_description: WORDS,
      price: SENT_PRICE,
    });
    expect((await stored(page))?.includes(REQUEST) ?? false).toBe(false);
    expect(reads).toBeGreaterThan(1);
  });

  test('"Forget it" on a device that refuses the removal, then allows it: the page says it is still kept only while it is', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page, { confirm: (route) => route.abort('connectionreset') });
    await openAndWrite(page);
    await confirmTap(page);
    await expectForgetTellsTheTruth({
      page,
      shown: page.getByTestId('scope-sent-text'),
      forget: page.getByTestId('scope-forget'),
    });
  });

  test('another tab forgot this send, or sent something else in its place: the old screen sends and removes nothing', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const sent = scopePosts(page);
    await mock(page, { confirm: (route) => route.abort('connectionreset') });
    await openAndWrite(page);
    await confirmTap(page);
    await expectOldScreenHarmless({
      page,
      storageKey: INTENTS_KEY,
      sent,
      shown: page.getByTestId('scope-sent-text'),
      check: page.getByTestId('scope-check'),
      forget: page.getByTestId('scope-forget'),
    });
  });

  test('the account refused by the send itself: nothing of the job stays, also when the next reading fails', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const commands = sentTo(page, '/scope/confirm/v2');
    let sent = false;
    await mock(page, {
      scope: (route) =>
        sent
          ? answer(route, 503, error('SERVICE_PORT_UNAVAILABLE'))
          : answer(route, 200, scopeBody()),
      confirm: (route) => {
        sent = true;
        return answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED'));
      },
    });
    await openAndWrite(page);
    await confirmTap(page);
    await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
    await expect(page.getByTestId('scope-none')).toHaveCount(0);
    await expect(page.getByTestId('scope-none')).toHaveCount(0);
    await page.getByRole('alert').getByRole('button', { name: 'Try again' }).click();
    await expect(
      page.locator('[data-state="unavailable"], [data-state="provider_unavailable"]'),
    ).toBeVisible();
    await expect(page.getByTestId('scope-none')).toHaveCount(0);
    sent = false;
    await page.getByRole('alert').getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId('scope-none')).toBeVisible();
    // the refusal was of the account, not of the send: it is kept, and checking it is the same command
    await page.getByTestId('scope-check').click();
    await expect.poll(() => commands.length).toBe(2);
    expect(commands[0]?.key).toBeTruthy();
    expect(commands[1]).toEqual(commands[0]);
  });

  test('a stale version (mocked): what Fixora holds now beside the unsent words, kept in the form to re-apply by hand; nothing resent', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = scopePosts(page);
    let reads = 0;
    await mock(page, {
      confirm: (route) => answer(route, 409, error('VERSION_CONFLICT')),
      // the job changed in another way (another finding): still no scope, still confirmable
      scope: (route) => {
        reads += 1;
        return answer(route, 200, scopeBody({ work_order_version: reads > 1 ? 4 : 3 }));
      },
    });
    await openAndWrite(page);
    await confirmTap(page);
    await expect(page.getByTestId('scope-result')).toContainText(
      'The job changed, so this request saved nothing',
    );
    const conflict = page.getByTestId('scope-conflict');
    await expect(conflict.getByTestId('scope-conflict-none')).toBeVisible();
    await expect(conflict.getByTestId('scope-conflict-unsent')).toHaveText(WORDS);
    await expect(page.getByTestId('scope-input')).toHaveValue(WORDS);
    await checkAccessibility();
    expect(posts).toHaveLength(1);
    // re-applied by hand: a new key, at the version the server holds now
    await page.unroute(`${API_ORIGIN}/api/v1/**`);
    await mock(page, {
      scope: (route) => answer(route, 200, scopeBody({ work_order_version: 4 })),
    });
    await confirmTap(page);
    await expect(page.getByTestId('scope-result')).toContainText('Scope confirmed.');
    expect(posts).toHaveLength(2);
    expect(posts[1]?.key).not.toBe(posts[0]?.key);
    expect(JSON.parse(posts[1]?.body ?? '{}')).toEqual({
      expected_version: 4,
      work_description: WORDS,
      price: SENT_PRICE,
    });
  });

  test('FIX-TECH-021 D-10: a refused price (the total, or PRICE_REQUIRED) names the price and keeps the words and amounts', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    for (const refusal of [
      answerOf400(['price.total']),
      [409, error('SERVICE_PRECONDITION_NOT_MET', { precondition: 'PRICE_REQUIRED' })] as const,
    ]) {
      await page.unroute(`${API_ORIGIN}/api/v1/**`);
      await mock(page, { confirm: (route) => answer(route, refusal[0], refusal[1]) });
      await openAndWrite(page, 'My own words for this job.');
      await confirmTap(page);
      const result = page.getByTestId('scope-result');
      await expect(result).toContainText('Fixora did not accept this price');
      await expect(page.getByTestId('scope-invalid-fields')).toContainText('the price');
      await expect(page.getByTestId('scope-refused-not-for-release')).toBeVisible();
      await expect(page.getByTestId('scope-invalid-fields')).toContainText(
        'Your amounts are kept below.',
      );
      await expect(page.getByTestId('scope-input')).toHaveValue('My own words for this job.');
      await expect(page.getByTestId('scope-labor')).toHaveValue('100');
      await expect(page.getByTestId('scope-materials')).toHaveValue('25.50');
      await checkAccessibility();
    }
  });

  test('FIX-TECH-021 D-7: the review opens an in-place confirm state that sends nothing; Not now closes it; a re-read naming another version closes it with a notice', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = scopePosts(page);
    let reads = 0;
    await mock(page, {
      scope: (route) => {
        reads += 1;
        return answer(route, 200, scopeBody({ work_order_version: reads > 1 ? 4 : 3 }));
      },
    });
    await openAndWrite(page);
    await page.getByTestId('confirm-scope').click();
    const confirm = page.getByTestId('scope-confirm');
    await expect(confirm).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Confirm this scope and price' })).toBeFocused();
    await expect(confirm.getByTestId('scope-confirm-price-total')).toContainText('$125.50');
    await expect(confirm.getByTestId('scope-confirm-text')).toHaveText(WORDS);
    await checkAccessibility();
    expect(posts).toHaveLength(0);
    await page.getByTestId('scope-confirm-cancel').click();
    await expect(confirm).toHaveCount(0);
    await expect(page.getByTestId('scope-input')).toBeFocused();
    await expect(page.getByTestId('scope-labor')).toHaveValue('100');
    expect(posts).toHaveLength(0);
    // open again, then the job changes (a re-read names version 4): closed, nothing sent
    await page.getByTestId('confirm-scope').click();
    await expect(confirm).toBeVisible();
    await page.getByTestId('scope-refresh').click();
    await expect(page.getByTestId('scope-confirm-closed')).toBeVisible();
    await expect(page.getByTestId('scope-confirm-yes')).toHaveCount(0);
    expect(posts).toHaveLength(0);
    await checkAccessibility();
  });

  test('FIX-TECH-021 AC-3, AC-6: too many decimals and no amount are refused on the page (nothing sent); no form when the server offers no priced confirmation', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = scopePosts(page);
    await mock(page);
    await page.goto(`/jobs/${REQUEST}/scope`);
    await page.getByTestId('scope-input').fill(WORDS);
    await page.getByTestId('confirm-scope').click();
    await expect(page.getByTestId('scope-price-empty')).toBeVisible();
    await page.getByTestId('scope-materials').fill('3.999');
    await page.getByTestId('confirm-scope').click();
    await expect(page.getByTestId('scope-materials-problem')).toContainText('not rounded');
    await expect(page.getByTestId('scope-confirm')).toHaveCount(0);
    expect(posts).toHaveLength(0);
    await page.unroute(`${API_ORIGIN}/api/v1/**`);
    // the unpriced statement alone offers nothing (FIX-TECH-021 D-4)
    await mock(page, {
      scope: (route) =>
        answer(
          route,
          200,
          scopeBody({ can_confirm_scope: true, can_confirm_scope_with_price: false }),
        ),
    });
    await page.reload();
    await expect(page.getByTestId('scope-closed')).toBeVisible();
    await expect(page.getByTestId('scope-form')).toHaveCount(0);
  });

  for (const [name, status, body, title] of [
    ['not permitted', 403, error('AUTH_FORBIDDEN'), 'Fixora did not let you confirm this scope'],
    [
      'the body',
      400,
      error('SERVICE_REQUEST_INVALID', { fields: ['work_description'] }),
      'Fixora did not accept this scope as written',
    ],
    [
      'an outage',
      503,
      error('SERVICE_PORT_UNAVAILABLE'),
      'Fixora could not take your scope right now',
    ],
  ] as const) {
    test(`a refusal (${name}) says nothing was saved, claims no reason and keeps the words`, async ({
      page,
      signInAs,
      checkAccessibility,
    }) => {
      await signInAs('homeowner');
      const posts = scopePosts(page);
      await mock(page, { confirm: (route) => answer(route, status, body) });
      await openAndWrite(page);
      await confirmTap(page);
      const result = page.getByTestId('scope-result');
      await expect(result).toContainText(title);
      await expect(result).not.toContainText(/suspend|assign|ended|status/i);
      await expect(result).toBeFocused();
      if (status === 503) {
        await expect(page.getByTestId('scope-check')).toHaveText('Try again');
        await page.getByTestId('scope-check').click();
        await expect(result).toContainText('Fixora could not take your scope right now');
        expect(new Set(posts.map((p) => p.key)).size).toBe(1);
      } else {
        await expect(page.getByTestId('scope-input')).toHaveValue(WORDS);
      }
      await checkAccessibility();
    });
  }

  test('D-7: offline, nothing is stored or sent (never queued); the words stay; online again, it is confirmed', async ({
    page,
    signInAs,
    context,
  }) => {
    await signInAs('homeowner');
    const posts = scopePosts(page);
    await mock(page);
    await openAndWrite(page);
    await context.setOffline(true);
    await confirmTap(page);
    const result = page.getByTestId('scope-result');
    await expect(result).toContainText('You are offline, so nothing was sent');
    await expect(result).toContainText('never kept to send later');
    await expect(page.getByTestId('scope-input')).toHaveValue(WORDS);
    expect(posts).toHaveLength(0);
    expect((await stored(page))?.includes(REQUEST) ?? false).toBe(false);
    await context.setOffline(false);
    await confirmTap(page);
    await expect(result).toContainText('Scope confirmed.');
    expect(posts).toHaveLength(1);
  });

  test('a lost start of work is "may or may not"; the check resends the SAME key and version; a second tab sees it and sends nothing by itself', async ({
    page,
    signInAs,
  }) => {
    const principal = await signInAs('homeowner');
    const posts = scopePosts(page);
    let lost = true;
    const arrived = {
      current: version(),
      can_confirm_scope_with_price: false,
      can_start_work: true,
      work_order_version: 5,
    };
    await mock(page, {
      scope: (route) =>
        answer(route, 200, scopeBody(lost ? arrived : { ...arrived, can_start_work: false })),
      history: (route) => answer(route, 200, historyBody([version()])),
      start: async (route) => {
        if (lost) {
          await route.abort('connectionreset');
          return;
        }
        await answer(route, 200, started);
      },
    });
    await page.goto(`/jobs/${REQUEST}/scope`);
    await page.getByTestId('start-work').click();
    await expect(page.getByTestId('scope-result')).toContainText(
      'We could not confirm whether work was started',
    );
    await expect(page.getByTestId('start-work')).toHaveCount(0);
    const tab = await page.context().newPage();
    const tabPosts = scopePosts(tab);
    await tab.goto(`${TECHNICIAN_WEB_ORIGIN}/health`);
    await tab.evaluate(
      ([key, value]) => {
        sessionStorage.setItem(key, value);
      },
      ['fixora.fixture-session', principal.token] as const,
    );
    await mock(tab);
    await tab.goto(`/jobs/${REQUEST}/scope`);
    await expect(tab.getByTestId('start-sent')).toBeVisible();
    expect(tabPosts).toHaveLength(0);
    await tab.close();
    lost = false;
    await page.getByTestId('scope-check').click();
    await expect(page.getByTestId('scope-result')).toContainText(
      'Work started. Fixora confirmed it.',
    );
    expect(posts.every((p) => p.path === '/start')).toBe(true);
    expect(new Set(posts.map((p) => p.key)).size).toBe(1);
    expect(JSON.parse(posts[0]?.body ?? '{}')).toEqual({ expected_version: 5 });
  });

  test('FIX-HO-011 review m2: a 4000-character version with no break point reflows at phone width (no horizontal scroll)', async ({
    page,
    signInAs,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await signInAs('homeowner');
    const long = 'x'.repeat(4000);
    await mock(page, {
      scope: (route) =>
        answer(
          route,
          200,
          scopeBody({
            current: version({ work_description: long }),
            can_confirm_scope_with_price: false,
          }),
        ),
      history: (route) => answer(route, 200, historyBody([version({ work_description: long })])),
    });
    await page.goto(`/jobs/${REQUEST}/scope`);
    await expect(page.getByTestId('scope-version-text').first()).toHaveText(long);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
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

test.describe('G-OWNER-BIND-2: the person is read again right before a stored scope confirmation is sent', () => {
  test('another person at the FIRST send: nothing is sent, the screen reads again as them, nothing of the first person kept', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = scopePosts(page);
    let person: string | null = PERSON_A;
    await mock(page, { memberships: membershipsOf(() => person) });
    await openAndWrite(page);
    person = PERSON_B;
    await confirmTap(page);
    await expect(page.getByTestId('scope-form')).toBeVisible();
    await expect(page.getByTestId('scope-input')).toHaveValue('');
    await page.waitForTimeout(1_000);
    expect(posts).toEqual([]);
    await expect(page.getByTestId('scope-result')).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText(WORDS);
    expect((await stored(page)) ?? '').not.toContain(WORDS);
  });

  test('the send answers 401 and another tab forgets it during the renewal: it does not go out again', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = scopePosts(page);
    await mock(page, {
      memberships: membershipsOf(() => PERSON_A),
      confirm: async (route) => {
        await anotherTab(page, INTENTS_KEY, 'forgot');
        return answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'));
      },
    });
    await openAndWrite(page);
    await confirmTap(page);
    await expectSaidElsewhere(page);
    await page.waitForTimeout(1_500);
    expect(posts).toHaveLength(1);
    await expect(page.getByTestId('scope-input')).toHaveValue(WORDS);
    await expect(page.locator('[data-state="session_expired"]')).toHaveCount(0);
  });

  test('G-OWNER-BIND-2: the send answers 401 and the renewal lands on another person: the retry is NOT sent (one POST)', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = scopePosts(page);
    let person: string | null = PERSON_A;
    await mock(page, {
      memberships: membershipsOf(() => person),
      confirm: (route) => {
        // the session expired; the renewal that follows signs in someone else
        person = PERSON_B;
        return answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'));
      },
    });
    await openAndWrite(page);
    await confirmTap(page);
    await expect(page.getByTestId('scope-form')).toBeVisible();
    await expect(page.getByTestId('scope-input')).toHaveValue('');
    await page.waitForTimeout(1_500);
    expect(posts).toHaveLength(1);
    // the dropped retry is not an expiry: the renewed session stays signed in, no sign-in prompt
    await expect(page.locator('[data-state="session_expired"]')).toHaveCount(0);
    await expect(page.getByTestId('scope-result')).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText(WORDS);
    expect((await stored(page)) ?? '').not.toContain(WORDS);
  });

  test('the self read works at opening but FAILS at the send: nothing is sent, the ordinary error, the send is kept', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = scopePosts(page);
    let person: string | null = PERSON_A;
    await mock(page, { memberships: membershipsOf(() => person) });
    await openAndWrite(page);
    person = null;
    await confirmTap(page);
    await expect(page.getByTestId('support-reference')).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(posts).toEqual([]);
    expect((await stored(page)) ?? '').toContain(WORDS);
  });
});

test.describe('G-OWNER-BIND-2 review M-1: nothing of the first person stays when the next person’s read fails', () => {
  test('a renewal lands on another person whose read then fails: the first person’s scope confirmation is not shown, the entry kept', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = scopePosts(page);
    let person: string | null = PERSON_A;
    await mock(page, {
      memberships: membershipsOf(() => person),
      failWorkOrders: () => person === PERSON_B,
      confirm: (route) => {
        // the session expired; the renewal that follows signs in someone else
        person = PERSON_B;
        return answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'));
      },
    });
    await openAndWrite(page);
    await confirmTap(page);
    await expect(page.getByTestId('support-reference')).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(posts).toHaveLength(1);
    await expect(page.locator('main')).not.toContainText(WORDS);
    // the entry stays on the device until the right person's read deletes it, never shown
    expect((await stored(page)) ?? '').toContain(WORDS);
  });

  test('another person at the tap whose read then fails: nothing sent, the first person’s scope confirmation is not shown', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = scopePosts(page);
    let person: string | null = PERSON_A;
    await mock(page, {
      memberships: membershipsOf(() => person),
      failWorkOrders: () => person === PERSON_B,
    });
    await openAndWrite(page);
    person = PERSON_B;
    await confirmTap(page);
    await expect(page.getByTestId('support-reference')).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(posts).toEqual([]);
    await expect(page.locator('main')).not.toContainText(WORDS);
  });
});

test.describe('G-OWNER-BIND-2 second review MAJ-1: a renewal inside the owner read before the send', () => {
  test('the owner read is expired, renewed, then fails: nothing sent, the first person’s scope confirmation not shown, the entry kept', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = scopePosts(page);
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
    await confirmTap(page);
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
    const posts = scopePosts(page);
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
      confirm: (route) => route.abort('connectionreset'),
    });
    await openAndWrite(page);
    await confirmTap(page);
    await expect(page.getByTestId('scope-result')).toContainText('may or may not');
    await expect(page.locator('main')).toContainText(WORDS);
    expect((await stored(page)) ?? '').toContain(WORDS);
    // the lost send's own attempts (the command runner retries a lost answer); nothing after them
    const sent = posts.length;
    const mounted = await mountId(page);
    phase = 'expire';
    await page.getByTestId('scope-refresh').click();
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
