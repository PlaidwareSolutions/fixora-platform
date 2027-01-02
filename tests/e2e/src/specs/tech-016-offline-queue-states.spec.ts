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
  deviceReadable,
  deviceRefusesWrites,
  deviceUnreadable,
  expectSaidElsewhere,
  expectSaidStillKept,
  expectSaidUnchecked,
  keptKeys,
  keptText,
  neverConfirmed,
} from '../harness/other-tab.js';
import {
  pageErrors,
  pastTheWait,
  signOutThenSignInB,
  unavailableWithWait,
} from '../harness/person-change.js';

/**
 * FIX-TECH-016 Part 1: the states of the offline queue that the real server cannot be driven to on
 * demand (a replay that gets no answer, a refused replay, a second person on the device). Every one
 * runs against a MOCKED API origin, and every 2xx body served is held to the published contract by
 * the E2E control server (`checkMockedAnswer`; the spec fails on any violation). The journeys
 * themselves (queue, replay once, conflict, sign-out) run UNMOCKED in `tech-016-offline-queue.spec.ts`.
 * The mock dispatcher is FIX-TECH-007's (`tech-007-findings-states.spec.ts`), copied, not shared.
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
      return answer(route, 200, { data: { work_orders: [workOrder(3)] } });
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

const QUEUE_KEY = 'fixora.technician.offline-queue.v1';

type Connection = (offline: boolean) => Promise<void>;
async function queuedOffline(
  page: Page,
  words = WORDS,
  setOffline: Connection = (offline) => page.context().setOffline(offline),
): Promise<void> {
  await page.goto(`/jobs/${REQUEST}/findings`);
  await expect(page.getByTestId('finding-form')).toBeVisible();
  await setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
  await page.getByTestId('finding-input').fill(words);
  await page.getByTestId('save-finding').click();
  await expect(page.getByTestId('finding-result')).toHaveAttribute('data-finding-state', 'queued');
}
const storedQueue = (page: Page): Promise<string | null> => keptText(page, QUEUE_KEY);

test('a replay that gets no answer stays queued ("may or may not"); Send now sends the SAME key and body, and Fixora confirms it', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const posts = findingPosts(page);
  let lose = true;
  await mock(page, {
    record: (route) => (lose ? route.abort('connectionreset') : answer(route, 200, recorded)),
  });
  await queuedOffline(page);
  expect(posts).toEqual([]);
  await page.context().setOffline(false);
  await expect(page.getByTestId('finding-queued-last-try')).toContainText(
    'may or may not have been saved',
  );
  await expect(page.getByTestId('finding-result')).toContainText(
    'Kept on this device, not confirmed yet',
  );
  expect(posts.length).toBeGreaterThan(0);
  expect(await storedQueue(page)).toContain('"status":"QUEUED"');
  lose = false;
  await page.getByTestId('finding-send-now').click();
  await expect(page.getByTestId('finding-result')).toContainText(
    'Finding saved. Fixora confirmed it.',
  );
  const keys = new Set(posts.map((p) => p.key));
  const bodies = new Set(posts.map((p) => p.body));
  expect(keys.size).toBe(1);
  expect(bodies.size).toBe(1);
  expect(JSON.parse([...bodies][0] ?? '{}')).toMatchObject({
    expected_version: 3,
    description: WORDS,
  });
  expect(await storedQueue(page)).toBeNull();
});

test('a refused replay (403) says nothing was saved, returns the words to the form, leaves nothing on the device and is never sent again', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const posts = findingPosts(page);
  await mock(page, { record: (route) => answer(route, 403, error('FORBIDDEN')) });
  await queuedOffline(page);
  await page.context().setOffline(false);
  await expect(page.getByTestId('finding-result')).toContainText(
    'Fixora did not let you record this finding',
  );
  await expect(page.getByTestId('finding-queued-text')).toHaveText(WORDS);
  expect(posts).toHaveLength(1);
  // review MAJOR-1: a refused (neutral 403) finding leaves nothing on the device; words in the form only
  expect(await storedQueue(page)).toBeNull();
  await expect(page.getByTestId('finding-input')).toHaveValue(WORDS);
  await page.context().setOffline(true);
  await page.context().setOffline(false);
  await page.reload();
  await expect(page.getByTestId('finding-form')).toBeVisible();
  await expect(page.locator('main')).not.toContainText(WORDS);
  expect(posts).toHaveLength(1);
});

for (const code of ['IDENTITY_ACCOUNT_RESTRICTED', 'API_ACTOR_NOT_REGISTERED'] as const) {
  test(`the account refused by a replay (${code}): the job leaves the page; the finding stays queued with its key`, async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    let refuse = true;
    await mock(page, {
      findings: (route) => answer(route, 200, findingsBody({ findings: [finding(F1)] })),
      record: (route) => (refuse ? answer(route, 403, error(code)) : answer(route, 200, recorded)),
    });
    await page.goto(`/jobs/${REQUEST}/findings`);
    await expect(page.locator('main')).toContainText(WORDS);
    await queuedOffline(page, 'Second finding, offline.');
    await page.context().setOffline(false);
    await expect(
      page.locator('[data-state="account_restricted"], [data-state="not_registered"]'),
    ).toBeVisible();
    await expect(page.locator('main')).not.toContainText(WORDS);
    await expect(page.getByTestId('finding-form')).toHaveCount(0);
    // nothing brings the job back by itself
    await page.waitForTimeout(1_000);
    await expect(page.locator('main')).not.toContainText(WORDS);
    expect(await storedQueue(page)).toContain('"status":"QUEUED"');
    refuse = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId('finding-result')).toContainText(
      'Finding saved. Fixora confirmed it.',
    );
    expect(new Set(posts.map((p) => p.key)).size).toBe(1);
    expect(new Set(posts.map((p) => p.body)).size).toBe(1);
  });
}

test('the account refused by a replay, the finding forgotten, the next reading fails: the earlier brief does not come back', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  let down = false;
  await mock(page, {
    findings: (route) =>
      down ? answer(route, 503, error('SERVICE_UNAVAILABLE')) : answer(route, 200, findingsBody()),
    record: (route) => answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED')),
  });
  await page.route('**/diagnostic-brief', (route) =>
    down && route.request().method() === 'GET'
      ? answer(route, 503, error('SERVICE_UNAVAILABLE'))
      : route.fallback(),
  );
  await page.goto(`/jobs/${REQUEST}/findings`);
  const brief = page.getByTestId('ai-hypothesis');
  await expect(brief.getByTestId('ai-not-ready')).toBeVisible();
  await queuedOffline(page, 'Written offline.');
  await page.context().setOffline(false);
  await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
  await expect(brief).toHaveCount(0);
  down = true;
  await page.getByTestId('finding-forget').click();
  await expect(page.locator('[data-state="account_restricted"]')).toHaveCount(0);
  await expect(brief.getByTestId('ai-failed')).toBeVisible();
  await expect(brief.getByTestId('ai-not-ready')).toHaveCount(0);
  expect(await storedQueue(page)).toBeNull();
});

test('another tab forgot the queued finding and kept another one: "Forget it" on the old page removes nothing and shows that one', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const posts = findingPosts(page);
  await mock(page);
  await queuedOffline(page);
  const other = 'abababab-0000-4000-8000-000000000001';
  const [first] = (
    JSON.parse((await storedQueue(page)) ?? '{}') as { operations: { payload: object }[] }
  ).operations;
  if (first === undefined) throw new Error('expected a queued finding');
  await anotherTab(page, QUEUE_KEY, {
    key: other,
    changes: { payload: { ...first.payload, description: 'Written in the other tab.' } },
  });
  await page.getByTestId('finding-forget').click();
  await expect(page.locator('main')).toContainText('Written in the other tab.');
  expect(await storedQueue(page)).toContain(other);
  expect(posts).toEqual([]);
});

test('"Forget it" on a queued finding when the device refuses the removal: the page says it is still kept', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await mock(page);
  await queuedOffline(page);
  const kept = await storedQueue(page);
  await deviceRefusesWrites(page);
  await page.getByTestId('finding-forget').click();
  await expectSaidStillKept(page);
  await expect(page.getByTestId('finding-queued-text')).toHaveText(WORDS);
  expect(await storedQueue(page)).toBe(kept);
  await deviceAcceptsWrites(page);
  await page.getByTestId('finding-forget').click();
  await expect(page.getByTestId('finding-queued-text')).toHaveCount(0);
  await expect(page.getByTestId('send-notice')).toHaveCount(0);
  expect(await storedQueue(page)).toBeNull();
});

test('a queued finding is forgotten in another tab while its replay waits to try again: it does not go out again', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const posts = findingPosts(page);
  await mock(page, {
    record: async (route) => {
      await anotherTab(page, QUEUE_KEY, 'forgot');
      return answer(route, 503, error('SERVICE_UNAVAILABLE'));
    },
  });
  await queuedOffline(page);
  await page.context().setOffline(false);
  await expect.poll(() => posts.length).toBe(1);
  await page.waitForTimeout(2_500); // both retries would have gone out by now
  expect(posts).toHaveLength(1);
});

test('a second person signed in on the device never sees or sends the first person’s queued finding', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const posts = findingPosts(page);
  await mock(page);
  await queuedOffline(page);
  const b = await mintPrincipal('homeowner');
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, b.token] as const,
  );
  await page.unrouteAll();
  await mock(page, { userId: '45555555-4444-4444-8444-444444444444' });
  await page.context().setOffline(false);
  await page.reload();
  await expect(page.getByTestId('finding-form')).toBeVisible();
  await expect(page.getByTestId('finding-queued-text')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(WORDS);
  expect(posts).toEqual([]);
  // review MINOR-4: reading as B filters A's entry out and deletes nothing; it stays A's alone until a
  // sign-out clears the device (this tab swapped the session without one)
  const left = JSON.parse((await storedQueue(page)) ?? '{"operations":[]}') as {
    operations: { owner_id: string }[];
  };
  expect(left.operations.map((o) => o.owner_id)).toEqual(['44444444-4444-4444-8444-444444444444']);
});

test('360 px: the queued state fits without a horizontal scroll', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await signInAs('homeowner');
  await mock(page);
  await queuedOffline(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await checkAccessibility();
});

test.describe('G-CMD-RETRY-PERSON-1: a send is never retried under another person (FIX-TECH-CMD-RETRY-PERSON)', () => {
  test("hole 1: the replay of A's queued finding answers 503 with a wait, then A signs out and B signs in during it: NOT retried (one POST) and NOT present (the queue is gone), no page error", async ({
    page,
    signInAs,
  }) => {
    const errors = pageErrors(page);
    await signInAs('homeowner');
    const posts = findingPosts(page);
    await mock(page, { record: (route) => unavailableWithWait(route, TECHNICIAN_WEB_ORIGIN) });
    await queuedOffline(page);
    expect(posts).toEqual([]);
    await page.context().setOffline(false);
    await expect.poll(() => posts.length).toBe(1);
    const startedAt = Date.now();
    await signOutThenSignInB(page);
    await pastTheWait(page, startedAt);
    expect(posts).toHaveLength(1);
    expect(errors).toEqual([]);
    expect(await storedQueue(page)).toBeNull();
  });
});

/** FIX-TECH-017 section 10: two real tabs of one browser over the storage they share. */
test.describe('two tabs, and a device that cannot be read', () => {
  const PERSON_B = '45555555-4444-4444-8444-444444444444';

  /** A second tab, signed in the same way, on a page that is open before the connection goes. */
  async function secondTab(page: Page, path: string, mocks: Mocks = {}): Promise<Page> {
    const token = await page.evaluate((key) => sessionStorage.getItem(key), FIXTURE_SESSION_KEY);
    const second = await page.context().newPage();
    await second.goto('/health');
    await second.evaluate(
      ([key, value]) => {
        sessionStorage.setItem(key, value);
      },
      [FIXTURE_SESSION_KEY, token ?? ''] as const,
    );
    await mock(second, mocks);
    await second.goto(path);
    return second;
  }
  /** The connection of one tab alone: the other one stays online, where a person can remove a finding. */
  async function connectionOf(page: Page): Promise<Connection> {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    return async (offline) => {
      await cdp.send('Network.emulateNetworkConditions', {
        offline,
        latency: 0,
        downloadThroughput: -1,
        uploadThroughput: -1,
      });
    };
  }
  /** The person opens the job in the other tab, whose own try gets no answer, and forgets the finding. */
  async function forgetIn(second: Page): Promise<void> {
    await second.goto(`/jobs/${REQUEST}/findings`);
    await expect(second.getByTestId('finding-queued-last-try')).toBeVisible();
    await second.getByTestId('finding-forget').click();
    await expect(second.getByTestId('finding-queued-text')).toHaveCount(0);
    expect(await storedQueue(second)).toBeNull();
  }
  /** As `deviceUnreadable`, from the first line of the next page on. */
  const nextPageCannot = (
    page: Page,
    names: readonly ('getItem' | 'setItem' | 'removeItem' | 'key')[],
  ) =>
    page.addInitScript((calls) => {
      for (const name of calls) {
        const method = Object.getOwnPropertyDescriptor(Storage.prototype, name)?.value as (
          ...args: unknown[]
        ) => unknown;
        Object.defineProperty(Storage.prototype, name, {
          configurable: true,
          value(this: Storage, ...args: unknown[]) {
            if (this === window.localStorage && !('allowed' in window))
              throw new DOMException('refused', 'SecurityError');
            return method.apply(this, args);
          },
        });
      }
    }, names);

  test('forgotten in the other tab, and this one cannot read the device: nothing goes out, not by itself and not by "Send now"', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    await mock(page);
    const second = await secondTab(page, '/health', {
      record: (route) => answer(route, 503, error('SERVICE_UNAVAILABLE')),
    });
    const setOffline = await connectionOf(page);
    await queuedOffline(page, WORDS, setOffline);
    await deviceUnreadable(page);
    await forgetIn(second);
    await setOffline(false);
    await page.waitForTimeout(2_500); // the app's own round and its retries would have gone out by now
    expect(posts).toEqual([]);
    await page.getByTestId('finding-send-now').click();
    await expectSaidUnchecked(page);
    await deviceReadable(page);
    await page.getByTestId('finding-send-now').click();
    await expectSaidElsewhere(page);
    await expect(page.getByTestId('finding-queued-text')).toHaveCount(0);
    expect(posts).toEqual([]);
  });

  test('replaced in the other tab while "Send now" asks who is signed in: the replacement does not go out with that tap', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    let works = false;
    await mock(page, {
      record: (route) =>
        works ? answer(route, 200, recorded) : answer(route, 503, error('SERVICE_UNAVAILABLE')),
    });
    const second = await secondTab(page, '/sync');
    await expect(second.getByTestId('sync-check-again')).toBeVisible();
    const setOffline = await connectionOf(page);
    await queuedOffline(page, WORDS, setOffline);
    await setOffline(false);
    await expect.poll(() => posts.length).toBe(3);
    await expect(page.getByTestId('finding-result')).toContainText(
      'An earlier try may have been saved',
    );
    works = true;
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let asked = 0;
    await page.route('**/me/organization-memberships', async (route) => {
      if (route.request().method() === 'OPTIONS') return route.fallback();
      asked += 1;
      await held;
      return route.fallback();
    });
    await page.getByTestId('finding-send-now').click();
    await expect.poll(() => asked).toBeGreaterThan(0);
    const [first] = (
      JSON.parse((await storedQueue(second)) ?? '{}') as { operations: { payload: object }[] }
    ).operations;
    const other = 'abababab-0000-4000-8000-000000000004';
    await anotherTab(second, QUEUE_KEY, {
      key: other,
      changes: { payload: { ...first?.payload, description: 'Written in the other tab.' } },
    });
    release();
    await expect(page.locator('main')).toContainText('Written in the other tab.');
    await page.waitForTimeout(700);
    expect(posts).toHaveLength(3);
    expect(await keptKeys(page, QUEUE_KEY)).toEqual([other]);
  });

  test('"Forget it" is refused by the device while it is online: the finding stays, and the page does not send it after that tap', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    await mock(page, {
      record: (route) => answer(route, 503, error('SERVICE_UNAVAILABLE')),
    });
    await queuedOffline(page);
    await page.context().setOffline(false);
    await expect.poll(() => posts.length).toBe(3);
    await expect(page.getByTestId('finding-queued-last-try')).toBeVisible();
    await deviceRefusesWrites(page);
    await page.getByTestId('finding-forget').click();
    await expectSaidStillKept(page);
    await page.waitForTimeout(2_500);
    expect(posts).toHaveLength(3);
    await expect(page.getByTestId('finding-queued-text')).toHaveText(WORDS);
  });

  test('two people, a tab each: one forgets a finding, and the other person’s stays', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page);
    const second = await secondTab(page, `/jobs/${REQUEST}/findings`, { userId: PERSON_B });
    await expect(second.getByTestId('finding-form')).toBeVisible();
    await queuedOffline(page);
    await second.getByTestId('finding-input').fill('The other person’s words.');
    await second.getByTestId('save-finding').click();
    await expect(second.getByTestId('finding-result')).toHaveAttribute(
      'data-finding-state',
      'queued',
    );
    expect(await keptKeys(page, QUEUE_KEY)).toHaveLength(2);
    await page.getByTestId('finding-forget').click();
    await expect(page.getByTestId('finding-queued-text')).toHaveCount(0);
    expect(await keptKeys(page, QUEUE_KEY)).toHaveLength(1);
    expect(await storedQueue(page)).toContain('The other person’s words.');
    await expect(second.getByTestId('finding-queued-text')).toHaveText('The other person’s words.');
  });

  test('a queued finding that the other tab sends: its card goes with a sentence, and the same words are recorded again only by the person’s own choice', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    await mock(page);
    await queuedOffline(page, WORDS, await connectionOf(page));
    const second = await secondTab(page, `/jobs/${REQUEST}/findings`);
    await expect(second.getByTestId('finding-result')).toBeVisible();
    await expectSaidElsewhere(page);
    await expect(page.getByTestId('finding-queued-text')).toHaveCount(0);
    expect(posts).toEqual([]); // the one request was the other tab's
  });

  test('a Save online whose answer was lost, confirmed in the other tab: the same words make no second finding unless the person says so', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    let works = false;
    await mock(page, {
      record: (route) => (works ? answer(route, 200, recorded) : route.abort('connectionreset')),
    });
    await page.goto(`/jobs/${REQUEST}/findings`);
    await page.getByTestId('finding-input').fill(WORDS);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-result')).toContainText('may or may not');
    const tried = posts.length;
    const second = await secondTab(page, `/jobs/${REQUEST}/findings`, {
      record: (route) => answer(route, 200, recorded),
    });
    await second.getByTestId('finding-check').click();
    await expect(second.getByTestId('finding-result')).toContainText('saved');
    await page.getByTestId('finding-check').click();
    await expectSaidElsewhere(page);
    await expect(page.getByTestId('finding-input')).toHaveValue(WORDS);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('send-notice')).toHaveAttribute('data-kind', 'earlier_try');
    await expect(page.getByTestId('finding-input')).toHaveValue(WORDS);
    expect(posts).toHaveLength(tried);
    works = true;
    await page.getByTestId('finding-save-as-new').click();
    await expect.poll(() => posts.length).toBe(tried + 1);
    expect(new Set(posts.map((post) => post.key)).size).toBe(2);
  });

  test('a finding the device never confirmed: a page opened later shows it and does not send it; "Send now" does, under its key', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    await mock(page);
    await queuedOffline(page);
    const [key] = await keptKeys(page, QUEUE_KEY);
    await page.goto('about:blank');
    await page.context().setOffline(false);
    // any page of the app's origin that starts no round of its own
    await page.route('**/quiet', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>quiet</title>' }),
    );
    await page.goto('/quiet');
    await neverConfirmed(page);
    await page.goto(`/jobs/${REQUEST}/findings`);
    await expect(page.getByTestId('finding-queued-by-tap')).toBeVisible();
    await expect(page.getByTestId('finding-queued-text')).toHaveText(WORDS);
    await page.waitForTimeout(2_500); // the app's own round would have gone out by now
    expect(posts).toEqual([]);
    await page.goto('/sync');
    await expect(page.getByTestId('sync-waiting-by-tap')).toBeVisible();
    await page.goto(`/jobs/${REQUEST}/findings`);
    await page.getByTestId('finding-send-now').click();
    await expect.poll(() => posts.length).toBeGreaterThan(0);
    expect(new Set(posts.map((post) => post.key))).toEqual(new Set([key]));
  });

  test('a page that opens while the device cannot be read begins nothing new; once it can, the kept finding is there under its one key', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    await mock(page);
    await queuedOffline(page);
    const kept = await keptKeys(page, QUEUE_KEY);
    expect(kept).toHaveLength(1);
    await deviceUnreadable(page);
    await nextPageCannot(page, ['getItem', 'key']);
    await page.context().setOffline(false);
    await page.reload();
    await page.getByTestId('finding-input').fill('Something else.');
    await page.getByTestId('save-finding').click();
    await expectSaidUnchecked(page);
    await expect(page.getByTestId('finding-input')).toHaveValue('Something else.');
    expect(posts).toEqual([]);
    await page.goto('/sync');
    await expect(page.getByTestId('sync-unread')).toBeVisible();
    await expect(page.locator('main')).not.toContainText('Nothing on this device is waiting');
    await page.evaluate(() => {
      (window as unknown as { allowed: boolean }).allowed = true;
    });
    expect(await keptKeys(page, QUEUE_KEY)).toEqual(kept);
    await page.getByTestId('sync-check-again').click();
    await expect(page.getByTestId('sync-unread')).toHaveCount(0);
    await expect(page.getByTestId('sync-waiting-text')).toHaveText(WORDS);
  });

  test('a device that never allows storage: a finding is sent, tried again under the same key, and the work goes on', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = findingPosts(page);
    let works = false;
    await mock(page, {
      record: (route) =>
        works ? answer(route, 200, recorded) : answer(route, 503, error('SERVICE_UNAVAILABLE')),
    });
    await nextPageCannot(page, ['getItem', 'key', 'setItem', 'removeItem']);
    await page.goto(`/jobs/${REQUEST}/findings`);
    await page.getByTestId('finding-input').fill(WORDS);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-check')).toBeVisible();
    works = true;
    await page.getByTestId('finding-check').click();
    await expect(page.getByTestId('finding-result')).toContainText('Finding saved');
    expect(posts.length).toBeGreaterThan(1);
    expect(new Set(posts.map((p) => p.key)).size).toBe(1);
    await expect(page.getByTestId('finding-check')).toHaveCount(0);
  });
});
