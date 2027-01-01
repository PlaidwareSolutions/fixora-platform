import type { Page, Request, Route } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  TECHNICIAN_WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  mintPrincipal,
  takeContractViolations,
  test,
} from '../harness/index.js';
import {
  anotherTab,
  deviceAcceptsWrites,
  deviceRefusesWrites,
  expectOldScreenHarmless,
  expectSaidElsewhere,
  expectSaidStillKept,
} from '../harness/other-tab.js';
import {
  pageErrors,
  pastTheWait,
  signOutThenSignInB,
  unavailableWithWait,
} from '../harness/person-change.js';

/**
 * FIX-TECH-007: the states of the findings screen that the real server cannot be driven to on demand
 * (a lost response, each refusal of `recordTechnicianFinding`, an outage, a second tab). Every one
 * runs against a MOCKED API origin, and every 2xx body served is held to the published contract by
 * the E2E control server (FIX-FUL-007 review m4: `checkMockedAnswer`; the spec fails on any
 * violation). The journey itself (My jobs, no form while the server refuses, one finding by a double
 * tap, the correction, a suspended assignee refused, a stranger) runs UNMOCKED in
 * `tech-007-findings.spec.ts`.
 */
const CONTRACTOR = '33333333-3333-4333-8333-333333333333';
const TECHNICIAN = 'abcdef12-3333-4333-8333-333333333333';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const F1 = '11111111-1111-4111-8111-111111111111';
const CORS = {
  'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id, idempotency-replayed',
};
const INTENTS_KEY = 'fixora.technician.finding-intents.v1';
const WORDS = 'Corroded shut-off valve under the sink.';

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

const finding = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  work_order_id: WORK_ORDER,
  source_type: 'TECHNICIAN_CONFIRMED',
  description: WORDS,
  observed_at: '2030-01-05T15:00:00Z',
  supersedes_finding_id: null,
  recorded_at: '2030-01-05T15:01:00Z',
  ...extra,
});
const findingsBody = (extra: Record<string, unknown> = {}) => ({
  data: {
    work_order_id: WORK_ORDER,
    findings: [],
    work_order_version: 3,
    can_record_finding: true,
    correctable_finding_ids: [],
    can_accept_work_order: false,
    ...extra,
  },
});
const workOrder = (version: number) => ({
  id: WORK_ORDER,
  service_request_id: REQUEST,
  state: 'TECH_REVIEW',
  state_changed_at: '2030-01-05T14:00:00Z',
  version,
});
const recorded = {
  data: { work_order: workOrder(4), finding: finding(F1) },
};

type Handler = (route: Route) => Promise<void>;
interface Mocks {
  /** Review M1: the person the server names for this tab (memberships `user_id`). */
  readonly userId?: string;
  /** G-OWNER-BIND-2: the self read itself, when a state names another person or fails at a later read. */
  readonly memberships?: Handler;
  /** G-OWNER-BIND-2 review M-1: the work-order list read fails while this says so. */
  readonly failWorkOrders?: () => boolean;
  /** The work-order list names no job any more while this says so. */
  readonly noWorkOrders?: () => boolean;
  readonly findings?: Handler;
  readonly record?: Handler;
  readonly accept?: Handler;
}

/** One dispatcher over the API origin: the self reads, the work-order list, the findings, the brief. */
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
          user_id: mocks.userId ?? '44444444-4444-4444-8444-444444444444',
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
      return answer(route, 200, {
        data: { work_orders: mocks.noWorkOrders?.() === true ? [] : [workOrder(3)] },
      });
    }
    if (path === `/technician/service-requests/${REQUEST}/diagnostic-brief`) {
      return answer(route, 409, error('DIAGNOSIS_RESULT_NOT_READY'));
    }
    if (path === `/technician/work-orders/${WORK_ORDER}/accept` && method === 'POST') {
      return (mocks.accept ?? ((r) => answer(r, 200, { data: { work_order: workOrder(5) } })))(
        route,
      );
    }
    if (path === `/technician/work-orders/${WORK_ORDER}/findings`) {
      if (method === 'GET') {
        return (mocks.findings ?? ((r) => answer(r, 200, findingsBody())))(route);
      }
      return (mocks.record ?? ((r) => answer(r, 200, recorded)))(route);
    }
    return answer(route, 500, error('INTERNAL_UNEXPECTED'));
  });
}

interface Posted {
  readonly key: string | undefined;
  readonly body: string | null;
}
function findingPosts(page: Page): Posted[] {
  const posts: Posted[] = [];
  page.on('request', (request: Request) => {
    if (
      request.method() === 'POST' &&
      request.url().endsWith(`/work-orders/${WORK_ORDER}/findings`)
    ) {
      posts.push({ key: request.headers()['idempotency-key'], body: request.postData() });
    }
  });
  return posts;
}

async function openAndWrite(page: Page, words = WORDS): Promise<void> {
  await page.goto(`/jobs/${REQUEST}/findings`);
  await expect(page.getByTestId('finding-form')).toBeVisible();
  await page.getByTestId('finding-input').fill(words);
}

/** A second tab of the same browser context (the same device storage), signed in as this person. */
async function secondTab(page: Page, token: string): Promise<Page> {
  const tab = await page.context().newPage();
  await tab.goto(`${TECHNICIAN_WEB_ORIGIN}/health`);
  await tab.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, token] as const,
  );
  return tab;
}

test('signed-out access to the findings redirects to sign-in and calls no API', async ({
  page,
}) => {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(`${API_ORIGIN}/api/`)) calls.push(request.url());
  });
  await page.goto(`/jobs/${REQUEST}/findings`);
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(calls).toEqual([]);
});

test.describe('Findings (mocked states)', () => {
  test('findings refused after a good read: nothing of the brief stays under the refusal; shown again, it is read again', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let refused = false;
    let briefs = 0;
    page.on('request', (request: Request) => {
      if (request.method() === 'GET' && request.url().endsWith('/diagnostic-brief')) briefs += 1;
    });
    await mock(page, {
      findings: (route) =>
        refused
          ? answer(route, 403, error('SERVICE_ACTOR_NOT_PERMITTED'))
          : answer(route, 200, findingsBody()),
    });
    await page.goto(`/jobs/${REQUEST}/findings`);
    await expect(page.getByTestId('finding-form')).toBeVisible();
    await expect(page.getByTestId('ai-hypothesis')).toBeVisible();
    refused = true;
    await page.getByTestId('findings-refresh').click();
    await expect(page.getByTestId('findings-refused')).toBeVisible();
    await expect(page.getByTestId('ai-hypothesis')).toHaveCount(0);
    refused = false;
    const before = briefs;
    await page.getByTestId('findings-refresh').click();
    await expect(page.getByTestId('ai-hypothesis')).toBeVisible();
    expect(briefs).toBeGreaterThan(before);
  });

  test('the account refused by the brief alone: the findings beside it are not shown; "Try again" reads both', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page);
    let refused = true;
    await page.route('**/diagnostic-brief', (route) =>
      refused && route.request().method() === 'GET'
        ? answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED'))
        : route.fallback(),
    );
    await page.goto(`/jobs/${REQUEST}/findings`);
    await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
    await expect(page.getByTestId('finding-form')).toHaveCount(0);
    await expect(page.getByTestId('findings-scope-link')).toHaveCount(0);
    refused = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId('finding-form')).toBeVisible();
    await expect(page.getByTestId('ai-hypothesis')).toBeVisible();
  });

  test('the account refused by the send itself: nothing of the job stays, also when the next reading fails', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    await mock(page, {
      record: (route) => answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED')),
    });
    await openAndWrite(page);
    await expect(page.getByTestId('ai-hypothesis')).toBeVisible();
    await page.getByTestId('save-finding').click();
    await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
    await expect(page.getByTestId('ai-hypothesis')).toHaveCount(0);
    await expect(page.getByTestId('finding-form')).toHaveCount(0);
    // the server's findings read still answers, but nothing is read again until the person asks
    await page.waitForTimeout(500);
    await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
    await page.getByRole('button', { name: 'Try again' }).click();
    // the refusal was of the account, not of the finding: it is kept as sent, and checking it is the
    // same command, never a second one
    await expect(page.getByTestId('finding-sent-text')).toHaveText(WORDS);
    await page.getByTestId('finding-check').click();
    await expect.poll(() => posts.length).toBe(2);
    expect(posts[0]?.key).toBeTruthy();
    expect(posts[1]).toEqual(posts[0]);
  });

  test('the account refused by the send, the send forgotten, the next reading fails: the earlier brief does not come back', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let down = false;
    await mock(page, {
      failWorkOrders: () => down,
      record: (route) => answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED')),
    });
    await page.route('**/diagnostic-brief', (route) =>
      down && route.request().method() === 'GET'
        ? answer(route, 503, error('SERVICE_UNAVAILABLE'))
        : route.fallback(),
    );
    await openAndWrite(page);
    const brief = page.getByTestId('ai-hypothesis');
    await expect(brief.getByTestId('ai-not-ready')).toBeVisible();
    await page.getByTestId('save-finding').click();
    await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
    await expect(brief).toHaveCount(0);
    down = true;
    await page.getByTestId('finding-forget').click();
    await expect(page.locator('[data-state="account_restricted"]')).toHaveCount(0);
    await expect(brief.getByTestId('ai-failed')).toBeVisible();
    await expect(brief.getByTestId('ai-not-ready')).toHaveCount(0);
    down = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(brief.getByTestId('ai-not-ready')).toBeVisible();
    await expect(page.getByTestId('finding-form')).toBeVisible();
  });

  test('a finding with no answer, then checked while the account is refused: the next check is still the same command', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    let step: 'lost' | 'refused' | 'answered' = 'lost';
    await mock(page, {
      record: (route) =>
        step === 'lost'
          ? route.abort('connectionreset')
          : step === 'refused'
            ? answer(route, 403, error('API_ACTOR_NOT_REGISTERED'))
            : answer(route, 200, recorded),
    });
    await openAndWrite(page);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-check')).toBeVisible({ timeout: 20_000 });
    step = 'refused';
    await page.getByTestId('finding-check').click();
    await expect(page.locator('[data-state="not_registered"]')).toBeVisible();
    step = 'answered';
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.getByTestId('finding-check').click();
    await expect(page.getByTestId('finding-result')).toContainText(
      'Finding saved. Fixora confirmed it.',
    );
    expect(new Set(posts.map((p) => p.key)).size).toBe(1);
    expect(new Set(posts.map((p) => p.body)).size).toBe(1);
  });

  test('a save refused and the job gone from the list: nothing of the brief stays, the words do', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let gone = false;
    await mock(page, {
      noWorkOrders: () => gone,
      record: async (route) => {
        gone = true;
        await answer(route, 403, error('SERVICE_ACTOR_NOT_PERMITTED'));
      },
    });
    await openAndWrite(page);
    await expect(page.getByTestId('ai-hypothesis')).toBeVisible();
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('findings-absent')).toBeVisible();
    await expect(page.getByTestId('ai-hypothesis')).toHaveCount(0);
    await expect(page.getByTestId('finding-unsaved-text')).toContainText(WORDS);
  });

  test('a lost response is "may or may not"; the check resends the SAME key and body; then saved, and nothing stays on the device', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    let lost = true;
    await mock(page, {
      record: async (route) => {
        if (lost) {
          await route.abort('connectionreset');
          return;
        }
        await answer(route, 200, recorded);
      },
    });
    await openAndWrite(page);
    await page.getByTestId('save-finding').click();
    const result = page.getByTestId('finding-result');
    await expect(result).toContainText('We could not confirm whether your finding was saved');
    await expect(result).toContainText('It may or may not have been saved.');
    await expect(page.getByTestId('finding-sent-text')).toHaveText(WORDS);
    await expect(result).toBeFocused();
    await checkAccessibility();
    lost = false;
    await page.getByTestId('finding-check').click();
    await expect(result).toContainText('Finding saved. Fixora confirmed it.');
    expect(posts.length).toBeGreaterThanOrEqual(2);
    expect(new Set(posts.map((p) => p.key)).size).toBe(1);
    expect(new Set(posts.map((p) => p.body)).size).toBe(1);
    expect(JSON.parse(posts[0]?.body ?? '{}')).toMatchObject({
      expected_version: 3,
      description: WORDS,
      supersedes_finding_id: null,
    });
    const stored = await page.evaluate((key) => localStorage.getItem(key), INTENTS_KEY);
    expect(stored?.includes(REQUEST) ?? false).toBe(false);
  });

  test('a reload with an unresolved send shows it and sends nothing by itself; a second tab checks with the SAME key', async ({
    page,
    signInAs,
  }) => {
    const principal = await signInAs('homeowner');
    const posts = findingPosts(page);
    await mock(page, { record: (route) => route.abort('connectionreset') });
    await openAndWrite(page);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-result')).toContainText('may or may not');
    const sentBefore = posts.length;
    const firstKey = posts[0]?.key;
    await page.reload();
    await expect(page.getByTestId('finding-sent-text')).toHaveText(WORDS);
    await expect(page.getByTestId('finding-form')).toHaveCount(0);
    expect(posts.length).toBe(sentBefore);

    const tab = await secondTab(page, principal.token);
    const tabPosts = findingPosts(tab);
    await mock(tab);
    await tab.goto(`/jobs/${REQUEST}/findings`);
    await expect(tab.getByTestId('finding-sent-text')).toHaveText(WORDS);
    expect(tabPosts).toHaveLength(0);
    await tab.getByTestId('finding-check').click();
    await expect(tab.getByTestId('finding-result')).toContainText('Finding saved.');
    expect(tabPosts.map((p) => p.key)).toEqual([firstKey]);
    await tab.close();
  });

  test('another tab forgot this send, or sent something else in its place: the old screen sends and removes nothing', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const sent = findingPosts(page);
    await mock(page, { record: (route) => route.abort('connectionreset') });
    await openAndWrite(page);
    await page.getByTestId('save-finding').click();
    await expectOldScreenHarmless({
      page,
      storageKey: INTENTS_KEY,
      sent,
      shown: page.getByTestId('finding-sent-text'),
      check: page.getByTestId('finding-check'),
      forget: page.getByTestId('finding-forget'),
    });
  });

  test('the send is forgotten in another tab while a retry waits: it does not go out again', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    await mock(page, {
      record: async (route) => {
        await anotherTab(page, INTENTS_KEY, 'forgot');
        return answer(route, 503, error('SERVICE_UNAVAILABLE'));
      },
    });
    await openAndWrite(page);
    await page.getByTestId('save-finding').click();
    await expectSaidElsewhere(page);
    await page.waitForTimeout(2_500); // both retries would have gone out by now
    expect(posts).toHaveLength(1);
    await expect(page.getByTestId('finding-sent-text')).toHaveCount(0);
    // the words are still in the form
    await expect(page.getByTestId('finding-input')).toHaveValue(WORDS);
  });

  test('"Forget it" on a device that refuses the removal: the page says it is still kept', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await mock(page, { record: (route) => route.abort('connectionreset') });
    await openAndWrite(page);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-sent-text')).toBeVisible();
    await deviceRefusesWrites(page);
    await page.getByTestId('finding-forget').click();
    await expectSaidStillKept(page);
    await expect(page.getByTestId('finding-sent-text')).toHaveText(WORDS);
    await checkAccessibility();
    // room is made and "Forget it" pressed again: nothing says any more that it is kept
    await deviceAcceptsWrites(page);
    await page.getByTestId('finding-forget').click();
    await expect(page.getByTestId('finding-sent-text')).toHaveCount(0);
    await expect(page.getByTestId('send-notice')).toHaveCount(0);
    await expect(page.getByTestId('finding-input')).toHaveValue(WORDS);
  });

  test('"Forget it on this device" removes the stored send and gives the text back to the form', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    await mock(page, { record: (route) => route.abort('connectionreset') });
    await openAndWrite(page);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-result')).toContainText('may or may not');
    await page.reload();
    await page.getByTestId('finding-forget').click();
    await expect(page.getByTestId('finding-form')).toBeVisible();
    await expect(page.getByTestId('finding-input')).toHaveValue(WORDS);
    const sent = posts.length;
    const stored = await page.evaluate((key) => localStorage.getItem(key), INTENTS_KEY);
    expect(stored?.includes(REQUEST) ?? false).toBe(false);
    expect(posts.length).toBe(sent);
  });

  for (const [name, status, body, title] of [
    [
      'the state rule',
      409,
      error('SERVICE_WRITE_NOT_ALLOWED_IN_STATE', { record: 'finding', state: 'COMPLETED' }),
      'Findings cannot be recorded on this job right now',
    ],
    [
      'a stale version',
      409,
      error('VERSION_CONFLICT'),
      'The job changed, so this request saved nothing',
    ],
    [
      'the body',
      400,
      error('SERVICE_REQUEST_INVALID', { fields: ['description'] }),
      'Fixora did not accept this finding as written',
    ],
    ['not permitted', 403, error('AUTH_FORBIDDEN'), 'Fixora did not let you record this finding'],
  ] as const) {
    test(`a refusal (${name}) says nothing was saved and keeps the text`, async ({
      page,
      signInAs,
      checkAccessibility,
    }) => {
      await signInAs('homeowner');
      let reads = 0;
      await mock(page, {
        record: (route) => answer(route, status, body),
        findings: (route) => {
          reads += 1;
          // after the state refusal the server says no finding may be recorded now
          return answer(
            route,
            200,
            findingsBody(
              reads > 1 && name === 'the state rule' ? { can_record_finding: false } : {},
            ),
          );
        },
      });
      await openAndWrite(page);
      await page.getByTestId('save-finding').click();
      const result = page.getByTestId('finding-result');
      await expect(result).toContainText(title);
      await expect(result).toContainText(/Nothing was saved( by this request)?\./);
      await expect(result).toBeFocused();
      if (name === 'the state rule') {
        await expect(page.getByTestId('finding-form')).toHaveCount(0);
        await expect(page.getByTestId('finding-unsaved-text')).toHaveText(WORDS);
      } else {
        await expect(page.getByTestId('finding-input')).toHaveValue(WORDS);
      }
      if (name === 'not permitted') {
        await expect(result).not.toContainText(/suspend|ended|assign|status/i);
      }
      await checkAccessibility();
      const stored = await page.evaluate((key) => localStorage.getItem(key), INTENTS_KEY);
      expect(stored?.includes(REQUEST) ?? false).toBe(false);
    });
  }

  test('a correction refused because the finding was already corrected: said, text kept, the findings read again', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let reads = 0;
    await mock(page, {
      findings: (route) => {
        reads += 1;
        return answer(
          route,
          200,
          reads === 1
            ? findingsBody({ findings: [finding(F1)], correctable_finding_ids: [F1] })
            : findingsBody({ findings: [finding(F1)], correctable_finding_ids: [] }),
        );
      },
      record: (route) =>
        answer(
          route,
          409,
          error('SERVICE_PRECONDITION_NOT_MET', { precondition: 'ROW_ALREADY_SUPERSEDED' }),
        ),
    });
    await page.goto(`/jobs/${REQUEST}/findings`);
    await page.getByTestId('correct-finding').click();
    await page.getByTestId('finding-input').fill(`${WORDS} Also a cracked trap.`);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-result')).toContainText(
      'The finding you were correcting has already been corrected',
    );
    await expect(page.getByTestId('finding-input')).toHaveValue(`${WORDS} Also a cracked trap.`);
    // the server no longer offers the correction: the form records a new finding, text kept
    await expect(page.getByTestId('correct-finding')).toHaveCount(0);
    await expect(page.getByTestId('finding-correcting')).toHaveCount(0);
  });

  test('an outage the server answered (503) is "not saved"; Try again sends the SAME key', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    let down = true;
    await mock(page, {
      record: (route) =>
        down ? answer(route, 503, error('DATABASE_UNAVAILABLE')) : answer(route, 200, recorded),
    });
    await openAndWrite(page);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-result')).toContainText(
      'Fixora could not take your finding right now',
    );
    await expect(page.getByTestId('finding-result')).toContainText('It was not saved.');
    down = false;
    await page.getByTestId('finding-check').click();
    await expect(page.getByTestId('finding-result')).toContainText('Finding saved.');
    expect(new Set(posts.map((p) => p.key)).size).toBe(1);
  });

  test('two submits in one task send ONE request (the form is replaced at once; the in-flight guard backs it)', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    await mock(page);
    await openAndWrite(page);
    await page.getByTestId('finding-form').evaluate((form) => {
      (form as HTMLFormElement).requestSubmit();
      (form as HTMLFormElement).requestSubmit();
    });
    await expect(page.getByTestId('finding-result')).toContainText('Finding saved.');
    expect(posts).toHaveLength(1);
  });

  test('accept (lead ruling G-TECH-007-1): a lost answer is "may or may not"; the check sends the SAME key and version; then the form appears without a reload', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const accepts: Posted[] = [];
    page.on('request', (request: Request) => {
      if (
        request.method() === 'POST' &&
        request.url().endsWith(`/work-orders/${WORK_ORDER}/accept`)
      ) {
        accepts.push({ key: request.headers()['idempotency-key'], body: request.postData() });
      }
    });
    let accepted = false;
    let lost = true;
    await mock(page, {
      findings: (route) =>
        answer(
          route,
          200,
          accepted
            ? findingsBody({ work_order_version: 5 })
            : findingsBody({ can_record_finding: false, can_accept_work_order: true }),
        ),
      accept: async (route) => {
        if (lost) {
          await route.abort('connectionreset');
          return;
        }
        accepted = true;
        await answer(route, 200, { data: { work_order: workOrder(5) } });
      },
    });
    await page.goto(`/jobs/${REQUEST}/findings`);
    await expect(page.getByTestId('accept-work-order')).toHaveText(
      'Accept this job and start your review',
    );
    await expect(page.getByTestId('finding-form')).toHaveCount(0);
    await checkAccessibility();
    await page.getByTestId('accept-work-order').click();
    const result = page.getByTestId('finding-result');
    await expect(result).toContainText('It may or may not have been accepted.');
    await expect(page.getByTestId('accept-work-order')).toHaveCount(0);
    // a reload sends nothing by itself
    const sentBefore = accepts.length;
    await page.reload();
    await expect(page.getByTestId('accept-sent')).toBeVisible();
    expect(accepts.length).toBe(sentBefore);
    lost = false;
    await page.getByTestId('finding-check').click();
    await expect(result).toContainText(
      'Job accepted and your review started. Fixora confirmed it.',
    );
    await expect(page.getByTestId('finding-form')).toBeVisible();
    expect(new Set(accepts.map((p) => p.key)).size).toBe(1);
    expect(new Set(accepts.map((p) => p.body))).toEqual(new Set(['{"expected_version":3}']));
    await checkAccessibility();
  });

  test('accept refused because the job changed: "this request changed nothing", the job read again', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let reads = 0;
    await mock(page, {
      findings: (route) => {
        reads += 1;
        return answer(
          route,
          200,
          findingsBody({ can_record_finding: false, can_accept_work_order: reads === 1 }),
        );
      },
      accept: (route) => answer(route, 409, error('SERVICE_INVALID_STATE_TRANSITION')),
    });
    await page.goto(`/jobs/${REQUEST}/findings`);
    await page.getByTestId('accept-work-order').click();
    const result = page.getByTestId('finding-result');
    // review M2: what THIS request did (nothing), never a claim about the job's state
    await expect(result).toContainText('This request changed nothing');
    await expect(result).toContainText(
      'Nothing was changed by this request. The job is shown below as Fixora holds it now.',
    );
    await expect(result).not.toContainText('not accepted');
    await expect(page.getByTestId('findings-closed')).toBeVisible();
    await expect(page.getByTestId('accept-work-order')).toHaveCount(0);
    expect(reads).toBe(2);
  });

  test('phone: the second tap of a double tap on Save never follows a link that moved under the finger; the confirmation is read, then the link works', async ({
    page,
    signInAs,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signInAs('homeowner');
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const posts = findingPosts(page);
    await mock(page, {
      record: async (route) => {
        await held;
        await answer(route, 200, recorded);
      },
    });
    await openAndWrite(page);
    const save = page.getByTestId('save-finding');
    await save.scrollIntoViewIfNeeded();
    const box = await save.boundingBox();
    if (box === null) throw new Error('the Save button has no box');
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    // the form is replaced at the first tap and the page moves up; whatever the layout, the link
    // is put exactly where the finger is
    await page.evaluate(
      ([left, top]) => {
        document.addEventListener(
          'submit',
          () => {
            const link = document.querySelector<HTMLElement>('main a[href="/jobs"]');
            link?.setAttribute(
              'style',
              `position:fixed;z-index:99;left:${String(left - 40)}px;top:${String(top - 22)}px;width:80px;height:44px`,
            );
          },
          { once: true },
        );
      },
      [x, y] as const,
    );
    await page.mouse.click(x, y);
    await page.mouse.click(x, y);
    await page.mouse.click(x, y); // and an impatient third
    await expect(page.getByTestId('finding-result')).toContainText('Saving your finding');
    expect(
      await page.evaluate(
        ([left, top]) =>
          document.elementFromPoint(left, top)?.closest('a')?.getAttribute('href') ?? null,
        [x, y] as const,
      ),
    ).toBe('/jobs');
    // the message keeps the focus: pressing the link took nothing from it
    await expect(page.getByTestId('finding-result')).toBeFocused();
    release();
    await expect(page.getByTestId('finding-result')).toContainText(
      'Finding saved. Fixora confirmed it.',
    );
    await expect(page).toHaveURL(new RegExp(`/jobs/${REQUEST}/findings$`));
    expect(posts).toHaveLength(1);
    await page.waitForTimeout(600); // a later tap is a new one
    await page.mouse.click(x, y);
    await expect(page).toHaveURL(/\/jobs$/);
  });

  test('while a save is in flight no re-read is offered; the answer, not a stale "may or may not", is shown', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await mock(page, {
      record: async (route) => {
        await held;
        await answer(route, 200, recorded);
      },
    });
    await openAndWrite(page);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-result')).toContainText('Saving your finding');
    await expect(page.getByTestId('findings-refresh')).toHaveCount(0);
    release();
    await expect(page.getByTestId('finding-result')).toContainText('Finding saved.');
    await expect(page.getByTestId('findings-refresh')).toBeVisible();
    await expect(page.getByTestId('finding-result')).not.toContainText('may or may not');
  });

  test('review M1: a second person signing in over the first person’s stored send sees and sends nothing of it', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    await mock(page, { record: (route) => route.abort('connectionreset') });
    await openAndWrite(page);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-result')).toContainText('may or may not');
    expect(await page.evaluate((key) => localStorage.getItem(key), INTENTS_KEY)).toContain(WORDS);
    const sentByA = posts.length;
    // person B signs in on the same tab (the session is replaced without the Sign out button)
    const b = await mintPrincipal('homeowner');
    await page.evaluate(
      ([key, value]) => {
        sessionStorage.setItem(key, value);
      },
      [FIXTURE_SESSION_KEY, b.token] as const,
    );
    await page.unrouteAll();
    await mock(page, { userId: '45555555-4444-4444-8444-444444444444' });
    await page.reload();
    await expect(page.getByTestId('finding-form')).toBeVisible();
    await expect(page.getByTestId('finding-input')).toHaveValue('');
    await expect(page.getByTestId('finding-sent-text')).toHaveCount(0);
    await expect(page.getByTestId('finding-result')).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText(WORDS);
    expect(posts.length).toBe(sentByA);
    // and A's text is gone from the device, not only hidden
    expect(
      (await page.evaluate((key) => localStorage.getItem(key), INTENTS_KEY)) ?? '',
    ).not.toContain(WORDS);
  });

  test('review M2: while the job is read again after an accept, no second accept can be pressed', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let accepted = false;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await mock(page, {
      findings: async (route) => {
        if (accepted) await held;
        await answer(
          route,
          200,
          accepted
            ? findingsBody({ work_order_version: 5 })
            : findingsBody({ can_record_finding: false, can_accept_work_order: true }),
        );
      },
      accept: async (route) => {
        accepted = true;
        await answer(route, 200, { data: { work_order: workOrder(5) } });
      },
    });
    await page.goto(`/jobs/${REQUEST}/findings`);
    await page.getByTestId('accept-work-order').click();
    await expect(page.getByTestId('finding-result')).toContainText('Job accepted');
    // the re-read is held: the old view offered the accept; now nothing is offered
    await expect(page.getByTestId('accept-work-order')).toHaveCount(0);
    await expect(page.getByTestId('findings-refresh')).toHaveCount(0);
    release();
    await expect(page.getByTestId('finding-form')).toBeVisible();
  });

  test('an empty finding is not sent: the problem is said and the text area takes focus', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    await mock(page);
    await openAndWrite(page, '   ');
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-problem')).toHaveText(
      'Write what you found before saving.',
    );
    await expect(page.getByTestId('finding-input')).toBeFocused();
    await expect(page.getByTestId('finding-input')).toHaveAttribute('aria-invalid', 'true');
    expect(posts).toHaveLength(0);
  });

  test('sign-out clears the findings data of this device (OD-W5-12 option A)', async ({ page }) => {
    const principal = await mintPrincipal('homeowner');
    await page.goto('/health');
    await page.evaluate(
      ([key, value]) => {
        sessionStorage.setItem(key, value);
      },
      [FIXTURE_SESSION_KEY, principal.token] as const,
    );
    await mock(page, { record: (route) => route.abort('connectionreset') });
    await openAndWrite(page);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-result')).toContainText('may or may not');
    expect(await page.evaluate((key) => localStorage.getItem(key), INTENTS_KEY)).toContain(WORDS);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).not.toHaveURL(/findings/);
    expect(await page.evaluate((key) => localStorage.getItem(key), INTENTS_KEY)).toBeNull();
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
const storedText = async (page: Page): Promise<string> =>
  (await page.evaluate((key) => localStorage.getItem(key), INTENTS_KEY)) ?? '';

test.describe('G-OWNER-BIND-2: the person is read again right before a stored finding is sent', () => {
  test('another person at the FIRST save: nothing is sent, the screen reads again as them, nothing of the first person kept', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    let person: string | null = PERSON_A;
    await mock(page, { memberships: membershipsOf(() => person) });
    await openAndWrite(page);
    person = PERSON_B;
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-form')).toBeVisible();
    await expect(page.getByTestId('finding-input')).toHaveValue('');
    await page.waitForTimeout(1_000);
    expect(posts).toEqual([]);
    await expect(page.getByTestId('finding-result')).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText(WORDS);
    expect(await storedText(page)).not.toContain(WORDS);
  });

  test('another person at "Check with Fixora": the stored key is not sent and not shown again', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    let person: string | null = PERSON_A;
    await mock(page, {
      memberships: membershipsOf(() => person),
      record: (route) => route.abort('connectionreset'),
    });
    await openAndWrite(page);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-result')).toContainText('may or may not');
    const before = posts.length;
    person = PERSON_B;
    await page.getByTestId('finding-check').click();
    await expect(page.getByTestId('finding-form')).toBeVisible();
    await expect(page.getByTestId('finding-result')).toHaveCount(0);
    await page.waitForTimeout(1_000);
    expect(posts.slice(before)).toEqual([]);
    await expect(page.locator('main')).not.toContainText(WORDS);
    expect(await storedText(page)).not.toContain(WORDS);
  });

  test('G-OWNER-BIND-2: the send answers 401 and the renewal lands on another person: the retry is NOT sent (one POST)', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    let person: string | null = PERSON_A;
    await mock(page, {
      memberships: membershipsOf(() => person),
      record: (route) => {
        // the session expired; the renewal that follows signs in someone else
        person = PERSON_B;
        return answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'));
      },
    });
    await openAndWrite(page);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-form')).toBeVisible();
    await expect(page.getByTestId('finding-input')).toHaveValue('');
    await page.waitForTimeout(1_500);
    expect(posts).toHaveLength(1);
    // the dropped retry is not an expiry: the renewed session stays signed in, no sign-in prompt
    await expect(page.locator('[data-state="session_expired"]')).toHaveCount(0);
    await expect(page.getByTestId('finding-result')).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText(WORDS);
    expect(await storedText(page)).not.toContain(WORDS);
  });

  test('G-OWNER-BIND-2: the send answers 401 and the renewal is the SAME person: exactly one retry, with the same key', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    let calls = 0;
    await mock(page, {
      memberships: membershipsOf(() => PERSON_A),
      record: (route) => {
        calls += 1;
        return calls === 1
          ? answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'))
          : answer(route, 200, recorded);
      },
    });
    await openAndWrite(page);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-result')).toContainText(
      'Finding saved. Fixora confirmed it.',
    );
    expect(posts).toHaveLength(2);
    expect(posts[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(posts[1]?.key).toBe(posts[0]?.key);
    expect(posts[1]?.body).toBe(posts[0]?.body);
    await expect(page.locator('[data-state="session_expired"]')).toHaveCount(0);
  });

  test('the self read works at opening but FAILS at the save: nothing is sent, the ordinary error, the send is kept', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    let person: string | null = PERSON_A;
    await mock(page, { memberships: membershipsOf(() => person) });
    await openAndWrite(page);
    person = null;
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('support-reference')).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(posts).toEqual([]);
    expect(await storedText(page)).toContain(WORDS);
  });

  test('accept: another person at the tap sends nothing; a renewal to another person sends ONE request', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const accepts: string[] = [];
    page.on('request', (request) => {
      if (
        request.method() === 'POST' &&
        request.url().endsWith(`/work-orders/${WORK_ORDER}/accept`)
      ) {
        accepts.push(request.headers()['idempotency-key'] ?? '');
      }
    });
    let person: string | null = PERSON_A;
    let renew = false;
    await mock(page, {
      memberships: membershipsOf(() => person),
      findings: (r) =>
        answer(r, 200, findingsBody({ can_record_finding: false, can_accept_work_order: true })),
      accept: (route) => {
        if (renew) person = PERSON_A;
        return answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'));
      },
    });
    await page.goto(`/jobs/${REQUEST}/findings`);
    await expect(page.getByTestId('accept-work-order')).toBeVisible();
    person = PERSON_B;
    await page.getByTestId('accept-work-order').click();
    await expect(page.getByTestId('accept-work-order')).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(accepts).toEqual([]);
    // now as B: B's own accept, whose renewal lands on yet another person (A): one request only
    renew = true;
    person = PERSON_B;
    await page.getByTestId('accept-work-order').click();
    // review m-1: the screen reads again as A; no answer or "not confirmed" view of B's accept
    await expect(page.getByTestId('accept-work-order')).toBeVisible();
    await page.waitForTimeout(1_500);
    expect(accepts).toHaveLength(1);
    await expect(page.locator('[data-state="session_expired"]')).toHaveCount(0);
    await expect(page.getByTestId('finding-result')).toHaveCount(0);
    await expect(page.getByTestId('accept-sent')).toHaveCount(0);
    // and B's stored accept is gone from the device after A's read
    expect(JSON.parse(await storedText(page))).toEqual({ version: 1, intents: [] });
  });
});

test.describe('G-OWNER-BIND-2 review M-1: nothing of the first person stays when the next person’s read fails', () => {
  test('a renewal lands on another person whose read then fails: the first person’s finding is not shown, the entry kept', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    let person: string | null = PERSON_A;
    await mock(page, {
      memberships: membershipsOf(() => person),
      failWorkOrders: () => person === PERSON_B,
      record: (route) => {
        // the session expired; the renewal that follows signs in someone else
        person = PERSON_B;
        return answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'));
      },
    });
    await openAndWrite(page);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('support-reference')).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(posts).toHaveLength(1);
    await expect(page.locator('main')).not.toContainText(WORDS);
    // the entry stays on the device until the right person's read deletes it, never shown
    expect(await storedText(page)).toContain(WORDS);
  });

  test('another person at the tap whose read then fails: nothing sent, the first person’s finding is not shown', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    let person: string | null = PERSON_A;
    await mock(page, {
      memberships: membershipsOf(() => person),
      failWorkOrders: () => person === PERSON_B,
    });
    await openAndWrite(page);
    person = PERSON_B;
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('support-reference')).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(posts).toEqual([]);
    await expect(page.locator('main')).not.toContainText(WORDS);
  });
});

test.describe('G-OWNER-BIND-2 second review MAJ-1: a renewal inside the owner read before the send', () => {
  test('the owner read is expired, renewed, then fails: nothing sent, the first person’s finding not shown, the entry kept', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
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
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('support-reference')).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(phase).toBe('fail');
    expect(posts).toEqual([]);
    await expect(page.locator('main')).not.toContainText(WORDS);
    expect(await storedText(page)).toContain(WORDS);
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
    const posts = findingPosts(page);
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
      record: (route) => route.abort('connectionreset'),
    });
    await openAndWrite(page);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-result')).toContainText('may or may not');
    await expect(page.locator('main')).toContainText(WORDS);
    expect(await storedText(page)).toContain(WORDS);
    // the lost send's own attempts (the command runner retries a lost answer); nothing after them
    const sent = posts.length;
    const mounted = await mountId(page);
    phase = 'expire';
    await page.getByTestId('findings-refresh').click();
    await expect(page.getByTestId('support-reference').first()).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(phase).toBe('b');
    // the exposure itself: the error state never shows the first person's words
    await expect(page.locator('main')).not.toContainText(WORDS);
    expect(posts).toHaveLength(sent);
    expect(await mountId(page)).not.toBe(mounted);
    await expect(page.locator('[data-state="session_expired"]')).toHaveCount(0);
    // the sign-out cleanups ran on the person change: the first person's stored send is gone
    expect(await storedText(page)).not.toContain(WORDS);
  });

  test('a renewal of the SAME person keeps the screen mounted and the stored send; the retry goes out once with the same key', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    let expire = false;
    await mock(page, {
      memberships: membershipsOf(() => PERSON_A),
      record: (route) => {
        if (expire) {
          // the session expired at the check; the renewal keeps the same token (the same person)
          expire = false;
          return answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'));
        }
        return route.abort('connectionreset');
      },
    });
    await openAndWrite(page);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-result')).toContainText('may or may not');
    // the lost send's own attempts (the command runner retries a lost answer)
    const sent = posts.length;
    const mounted = await mountId(page);
    expire = true;
    await page.getByTestId('finding-check').click();
    // the same attempts again, plus exactly ONE resend of the expired one after the renewal
    await expect.poll(() => posts.length).toBe(2 * sent + 1);
    await expect(page.getByTestId('finding-result')).toContainText('may or may not');
    await page.waitForTimeout(1_000);
    expect(posts).toHaveLength(2 * sent + 1);
    expect(new Set(posts.map((p) => p.key)).size).toBe(1);
    expect(new Set(posts.map((p) => p.body)).size).toBe(1);
    expect(await mountId(page)).toBe(mounted);
    await expect(page.getByTestId('finding-sent-text')).toHaveText(WORDS);
    await expect(page.locator('[data-state="session_expired"]')).toHaveCount(0);
    expect(await storedText(page)).toContain(WORDS);
  });
});

test.describe('G-CMD-RETRY-PERSON-1: a send is never retried under another person (FIX-TECH-CMD-RETRY-PERSON)', () => {
  test('the finding answers 503 with a wait, then A signs out and B signs in during it: exactly ONE record POST, no page error, nothing of A kept or shown', async ({
    page,
    signInAs,
  }) => {
    const errors = pageErrors(page);
    await signInAs('homeowner');
    const posts = findingPosts(page);
    await mock(page, { record: (route) => unavailableWithWait(route, TECHNICIAN_WEB_ORIGIN) });
    await openAndWrite(page);
    await page.getByTestId('save-finding').click();
    await expect.poll(() => posts.length).toBe(1);
    const startedAt = Date.now();
    await signOutThenSignInB(page);
    await pastTheWait(page, startedAt);
    expect(posts).toHaveLength(1);
    expect(errors).toEqual([]);
    expect(await storedText(page)).not.toContain(WORDS);
    await expect(page.locator('main')).not.toContainText(WORDS);
  });
});
