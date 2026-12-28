import type { BrowserContext, Page, Request, Route } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  TECHNICIAN_WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  servesMalformedOnPurpose,
  takeContractViolations,
  test,
} from '../harness/index.js';
import {
  pageErrors,
  pastTheWait,
  signOutThenSignInB,
  unavailableWithWait,
} from '../harness/person-change.js';

/**
 * FIX-TECH-005 in the browser: en route and arrival on the appointment detail. FIX-TECH-016 Part 2
 * (G-TECH-016-3 option A) withdrew the Wave 4 offline queue (D5): both taps refuse offline.
 * Same MOCKED API origin as FIX-TECH-004 (the E2E composition cannot seed a technician with
 * appointments); server authorization is FIX-FUL-005's matrix, not this suite. No location is ever
 * captured (OD-W4-05) and the navigation hand-off is a plain maps link by address (OD-W4-06).
 * The allowance words `MARK_EN_ROUTE` and `MARK_ARRIVED` are PROVISIONAL (the contract carries no
 * allowance): without them nothing is offered.
 *
 * The mock plumbing is the FIX-TECH-004 spec's.
 */
const CONTRACTOR = '33333333-3333-4333-8333-333333333333';
const TECHNICIAN = 'abcdef12-3333-4333-8333-333333333333';
const APPT = '77777777-7777-4777-8777-777777777777';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const CORS = {
  'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id, idempotency-replayed',
};
const INTENTS_KEY = 'fixora.technician.action-intents.v1';

/**
 * FIX-FUL-007: a command's answer carries no allowance on the real server, so after a confirmed
 * command the page reads the appointment again. This mocked origin answers that read with the
 * appointment its last confirmed command returned (reset by every `mock`), as a real server would.
 */
let afterCommand: unknown;

/**
 * FIX-FUL-007 review m4: the fields this spec serves on purpose although no route sends them (to prove
 * the client's allowlist); everything else a mock serves is held to the contract.
 */
const DELIBERATE: readonly string[] = ['customer_disclosure'];

test.afterEach(() => {
  expect(takeContractViolations()).toEqual([]);
});

async function answer(route: Route, status: number, body: unknown): Promise<void> {
  await checkMockedAnswer(route.request(), status, body, DELIBERATE);
  const data = (body as { data?: { appointment?: unknown } } | null)?.data;
  if (route.request().method() === 'POST' && status === 200 && data?.appointment !== undefined) {
    afterCommand = data.appointment;
  }
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}
const error = (code: string) => ({ error: { code, message: 'x', retryable: false, details: {} } });

const appointment = (
  state = 'SCHEDULED',
  extra: Record<string, unknown> = {},
  id = APPT,
  start = '2030-01-05T15:00:00Z',
) => ({
  id,
  service_request_id: REQUEST,
  state,
  window_starts_at: start,
  window_ends_at: new Date(Date.parse(start) + 2 * 3_600_000).toISOString(),
  version: 2,
  ...extra,
});

/**
 * FIX-FUL-007 review m4: a technician READ always carries the server's words (`allowed_actions`, empty
 * when none); a command's answer (`appointment(...)`) never does.
 */
const read = (...args: Parameters<typeof appointment>) => ({
  allowed_actions: [] as string[],
  ...appointment(...args),
});

/**
 * The words this mocked server states on the read after a confirmed command, by the state the command
 * produced (the mock plays the server's allowance for a technician holding every permission).
 */
const WORDS_AFTER: Readonly<Record<string, readonly string[]>> = {
  SCHEDULED: ['RESCHEDULE', 'CANCEL'],
  CONFIRMED: ['RESCHEDULE', 'CANCEL', 'MARK_EN_ROUTE'],
  EN_ROUTE: ['MARK_ARRIVED'],
};
const assignment = (extra: Record<string, unknown> = {}) => ({
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  service_request_id: REQUEST,
  assigned_at: '2030-01-01T00:00:00Z',
  ended_at: null,
  trade_code: 'PLUMBING',
  postal_code: '77406',
  service_region_id: '88888888-8888-4888-8888-888888888888',
  availability_windows: [],
  version: 1,
  ...extra,
});

type Handler = (route: Route) => Promise<void>;
interface Mocks {
  readonly list?: Handler;
  readonly one?: Handler;
  readonly assignment?: Handler;
  readonly enRoute?: Handler;
  readonly arrived?: Handler;
  readonly memberships?: Handler;
}

interface Posted {
  readonly path: string;
  readonly key: string | undefined;
  readonly body: string | null;
}

/** Records every POST to the API (path, key, body). */
function recordPosts(page: Page): Posted[] {
  const posts: Posted[] = [];
  page.on('request', (request: Request) => {
    if (request.method() !== 'POST' || !request.url().startsWith(`${API_ORIGIN}/api/`)) return;
    posts.push({
      path: new URL(request.url()).pathname.replace('/api/v1', ''),
      key: request.headers()['idempotency-key'],
      body: request.postData(),
    });
  });
  return posts;
}

/** One dispatcher over the API origin: the self reads, the schedule, the detail, the writes, availability. */
async function mock(page: Page, mocks: Mocks = {}): Promise<string[]> {
  const seen: string[] = [];
  afterCommand = undefined;
  await page.route(`${API_ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const method = request.method();
    if (method === 'OPTIONS') return route.continue(); // the real API answers the preflight
    const path = new URL(request.url()).pathname.replace('/api/v1', '');
    seen.push(`${method} ${path}`);
    if (path === '/me/organization-memberships') {
      // FIX-TECH-OWNER-BIND: a state may name another person, or fail, at a later read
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
    const fallback: Handler = (r) => answer(r, 500, error('INTERNAL_UNEXPECTED'));
    if (path === '/technician/appointments' && method === 'GET') {
      return (mocks.list ?? ((r) => answer(r, 200, { data: { appointments: [] } })))(route);
    }
    if (path === `/technician/appointments/${APPT}` && method === 'GET') {
      if (afterCommand !== undefined) {
        const after = afterCommand as { state: string };
        return answer(route, 200, {
          data: { ...after, allowed_actions: WORDS_AFTER[after.state] ?? [] },
        });
      }
      return (mocks.one ?? ((r) => answer(r, 200, { data: read() })))(route);
    }
    if (/^\/technician\/service-requests\/[^/]+\/assignment$/.test(path)) {
      return (mocks.assignment ?? ((r) => answer(r, 200, { data: assignment() })))(route);
    }
    if (path === `/technician/appointments/${APPT}/en-route`)
      return (mocks.enRoute ?? fallback)(route);
    if (path === `/technician/appointments/${APPT}/arrived`)
      return (mocks.arrived ?? fallback)(route);
    return fallback(route);
  });
  return seen;
}

/** FIX-TECH-OWNER-BIND: the self read naming `user`, or failing with 500 when `user` is null. */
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

const ALLOW_EN_ROUTE = { allowed_actions: ['MARK_EN_ROUTE'] };
const ALLOW_ARRIVED = { allowed_actions: ['MARK_ARRIVED'] };

async function storedIntents(page: Page): Promise<Record<string, unknown>[]> {
  return page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    return raw === null ? [] : (JSON.parse(raw) as { intents: Record<string, unknown>[] }).intents;
  }, INTENTS_KEY);
}

/** Counts every use of the geolocation API in the page; the app must make none (OD-W4-05). */
async function watchGeolocation(page: Page): Promise<() => Promise<number>> {
  await page.addInitScript(() => {
    const w = window as unknown as { __geo: number };
    w.__geo = 0;
    for (const name of ['getCurrentPosition', 'watchPosition'] as const) {
      const original = (navigator.geolocation as Geolocation | undefined)?.[name].bind(
        navigator.geolocation,
      );
      if (original === undefined) continue;
      navigator.geolocation[name] = ((...args: unknown[]) => {
        w.__geo += 1;
        return (original as (...a: unknown[]) => unknown)(...args);
      }) as never;
    }
  });
  return () => page.evaluate(() => (window as unknown as { __geo: number }).__geo);
}

test.describe('the offer: only when the server says the step is offered', () => {
  test('no allowance, hostile words and state names offer neither tap, whatever the state', async ({
    page,
    signInAs,
  }) => {
    // hostile words and shapes are served on purpose: the client drops them
    servesMalformedOnPurpose();
    await signInAs('homeowner');
    const posts = recordPosts(page);
    const cases: [string, Record<string, unknown>][] = [
      ['CONFIRMED', {}],
      ['CONFIRMED', { allowed_actions: [] }],
      ['CONFIRMED', { allowed_actions: ['EN_ROUTE', 'ARRIVED', 'mark_en_route', '__proto__'] }],
      ['EN_ROUTE', { allowed_actions: 'MARK_ARRIVED' }],
      ['EN_ROUTE', { allowed_actions: { MARK_ARRIVED: true } }],
    ];
    for (const [state, extra] of cases) {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await mock(page, { one: (route) => answer(route, 200, { data: read(state, extra) }) });
      await page.goto(`/schedule/${APPT}`);
      await expect(page.getByTestId('no-actions')).toBeVisible();
      await expect(page.getByTestId('en-route')).toHaveCount(0);
      await expect(page.getByTestId('arrived')).toHaveCount(0);
    }
    expect(posts).toEqual([]);
  });

  test('a one-sided allowance offers exactly that tap', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await mock(page, {
      one: (route) => answer(route, 200, { data: read('CONFIRMED', ALLOW_EN_ROUTE) }),
    });
    await page.goto(`/schedule/${APPT}`);
    await expect(page.getByTestId('en-route')).toHaveText("I'm on my way");
    await expect(page.getByTestId('arrived')).toHaveCount(0);
    await checkAccessibility();
  });
});

test.describe('en route and arrival round-trip, pending until the server confirms', () => {
  test('en route then arrived: key stored first, empty body, server-confirmed states, no location', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const geo = await watchGeolocation(page);
    const posts = recordPosts(page);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await mock(page, {
      one: (route) => answer(route, 200, { data: read('CONFIRMED', ALLOW_EN_ROUTE) }),
      enRoute: async (route) => {
        await gate;
        await answer(route, 200, {
          data: { appointment: appointment('EN_ROUTE') },
        });
      },
      arrived: (route) => answer(route, 200, { data: { appointment: appointment('ARRIVED') } }),
    });
    await page.goto(`/schedule/${APPT}`);
    await page.getByTestId('en-route').click();
    await expect(page.locator('[data-state="sending"]')).toContainText('not confirmed yet');
    await expect(page.getByTestId('live-region')).toContainText('not confirmed yet');
    await expect(page.locator('[data-state="en_route"]')).toHaveCount(0);
    const stored = await storedIntents(page);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ action: 'en_route' });
    // FIX-TECH-016 Part 2: nothing marks a tap as offline or queued any more
    expect(stored[0]).not.toHaveProperty('offline');
    expect(stored[0]).not.toHaveProperty('sent');
    await checkAccessibility();
    release();
    await expect(page.locator('[data-state="en_route"]')).toContainText(
      'Marked en route. Fixora confirmed it.',
    );
    await expect(page.locator('[data-state="en_route"]')).toBeFocused();
    await expect(page.getByTestId('appointment-state')).toHaveText('Marked en route.');
    expect(await storedIntents(page)).toEqual([]);
    await checkAccessibility();
    // the arrival is offered only because the confirmed response allowed it
    await page.getByTestId('arrived').click();
    await expect(page.locator('[data-state="arrived"]')).toContainText(
      'Marked arrived. Fixora confirmed it.',
    );
    await expect(page.getByTestId('appointment-state')).toHaveText('Marked arrived.');
    await expect(page.getByTestId('arrived')).toHaveCount(0);
    await checkAccessibility();
    expect(posts.map((p) => p.path)).toEqual([
      `/technician/appointments/${APPT}/en-route`,
      `/technician/appointments/${APPT}/arrived`,
    ]);
    for (const p of posts) {
      expect(JSON.parse(p.body ?? 'null')).toEqual({});
      expect(p.key).toMatch(/^[0-9a-f-]{36}$/);
    }
    expect(posts[0]?.key).not.toBe(posts[1]?.key);
    expect(await geo()).toBe(0);
  });

  test('a lost response is not final; the check resends the SAME key; the confirmed state shows', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    let calls = 0;
    await mock(page, {
      one: (route) => answer(route, 200, { data: read('CONFIRMED', ALLOW_EN_ROUTE) }),
      enRoute: async (route) => {
        calls += 1;
        if (calls <= 3) return route.abort('failed');
        return answer(route, 200, { data: { appointment: appointment('EN_ROUTE') } });
      },
    });
    await page.goto(`/schedule/${APPT}`);
    await page.getByTestId('en-route').click();
    await expect(page.locator('[data-state="unconfirmed"]')).toContainText('It is not final');
    await expect(page.locator('[data-state="en_route"]')).toHaveCount(0);
    expect(await storedIntents(page)).toHaveLength(1);
    await page.getByTestId('check').click();
    await expect(page.locator('[data-state="en_route"]')).toBeVisible();
    expect(new Set(posts.map((p) => p.key)).size).toBe(1);
    expect(await storedIntents(page)).toEqual([]);
  });
});

/** A held answer: the route waits until it is released. */
function held(): { readonly wait: Promise<void>; readonly release: () => void } {
  let release: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    wait,
    release: () => {
      release();
    },
  };
}

test.describe('the visit is left while its send is still on its way, and opened again', () => {
  const listed: Handler = (route) =>
    answer(route, 200, { data: { appointments: [read('CONFIRMED', ALLOW_EN_ROUTE)] } });

  /** Leaves by the page's own link, so its send goes on, and opens the visit again. */
  async function leaveAndReopen(page: Page): Promise<void> {
    await page.getByTestId('back-to-schedule').click();
    await page.locator(`a[href="/schedule/${APPT}"]`).click();
    await expect(page.locator('[data-state="unconfirmed"]')).toBeVisible();
  }

  test('the late answer of the left page does not erase the key of the NEXT step', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    const first = held();
    let sent = 0;
    const seen = await mock(page, {
      list: listed,
      one: (route) => answer(route, 200, { data: read('CONFIRMED', ALLOW_EN_ROUTE) }),
      enRoute: async (route) => {
        sent += 1;
        if (sent === 1) await first.wait;
        return answer(route, 200, { data: { appointment: appointment('EN_ROUTE') } });
      },
      arrived: (route) => route.abort('failed'),
    });
    await page.goto(`/schedule/${APPT}`);
    await page.getByTestId('en-route').click();
    await expect.poll(() => posts.length).toBe(1);
    await leaveAndReopen(page);
    await page.getByTestId('check').click();
    await expect(page.locator('[data-state="en_route"]')).toBeVisible();
    expect(posts.map((p) => p.key)).toEqual([posts[0]?.key, posts[0]?.key]);
    await page.waitForTimeout(600); // the second half of a double tap is held back
    await page.getByTestId('arrived').click();
    await expect(page.locator('[data-state="unconfirmed"]')).toBeVisible();
    const arrival = await storedIntents(page);
    expect(arrival.map((i) => i.action)).toEqual(['arrived']);

    const reads = () => seen.filter((s) => s === `GET /technician/appointments/${APPT}`).length;
    const before = reads();
    first.release();
    await expect.poll(reads).toBeGreaterThan(before); // the left page has its answer
    await page.waitForTimeout(500);
    expect(await storedIntents(page)).toEqual(arrival);
    await page.reload();
    await expect(page.locator('[data-state="unconfirmed"]')).toBeVisible();
  });

  test('a refusal told after opening it again is final: the left page sends no further try', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    const first = held();
    let sent = 0;
    await mock(page, {
      list: listed,
      one: (route) => answer(route, 200, { data: read('CONFIRMED', ALLOW_EN_ROUTE) }),
      enRoute: async (route) => {
        sent += 1;
        if (sent === 1) {
          await first.wait;
          return route.abort('failed');
        }
        return answer(route, 409, error('FULFILLMENT_INVALID_STATE_TRANSITION'));
      },
    });
    await page.goto(`/schedule/${APPT}`);
    await page.getByTestId('en-route').click();
    await expect.poll(() => posts.length).toBe(1);
    await leaveAndReopen(page);
    await page.getByTestId('check').click();
    await expect(page.locator('[data-state="not_allowed"]')).toBeVisible();
    expect(posts).toHaveLength(2);
    expect(await storedIntents(page)).toEqual([]);

    first.release();
    await page.waitForTimeout(2_500); // longer than both waits between tries
    expect(posts).toHaveLength(2);
    await expect(page.locator('[data-state="not_allowed"]')).toBeVisible();
  });

  test('the send is answered on another page while "Check" reads who is signed in: nothing is sent, the visit is read again once', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    const owner = held();
    let holding = false;
    const seen = await mock(page, {
      one: (route) => answer(route, 200, { data: read('CONFIRMED', ALLOW_EN_ROUTE) }),
      enRoute: (route) => route.abort('failed'),
      memberships: async (route) => {
        if (holding) await owner.wait;
        return membershipsOf(() => PERSON_A)(route);
      },
    });
    await page.goto(`/schedule/${APPT}`);
    await page.getByTestId('en-route').click();
    await expect(page.locator('[data-state="unconfirmed"]')).toBeVisible();
    await page.reload(); // the page holds no copy of the key but the stored one
    await expect(page.locator('[data-state="unconfirmed"]')).toBeVisible();
    const tries = posts.length;
    const reads = () => seen.filter((s) => s === `GET /technician/appointments/${APPT}`).length;
    const owners = () => seen.filter((s) => s === 'GET /me/organization-memberships').length;
    const [readsBefore, ownersBefore] = [reads(), owners()];

    holding = true;
    await page.getByTestId('check').click();
    await expect.poll(owners).toBeGreaterThan(ownersBefore);
    // what the page that was left does with its answer
    await page.evaluate((key) => {
      localStorage.setItem(key, JSON.stringify({ version: 1, intents: [] }));
    }, INTENTS_KEY);
    await page.waitForTimeout(600);
    await page.getByTestId('check').click();
    await page.waitForTimeout(300);
    expect(reads()).toBe(readsBefore);

    holding = false;
    owner.release();
    await expect(page.getByTestId('en-route')).toBeVisible();
    await page.waitForTimeout(500);
    expect(posts).toHaveLength(tries);
    expect(reads()).toBe(readsBefore + 1);
  });
});

test.describe('FIX-TECH-OWNER-BIND review: the person is read again right before a stored key is sent', () => {
  test('another person at the FIRST tap: nothing is sent, the screen reads again, and the tap is not kept for them', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    let person: string | null = PERSON_A;
    await mock(page, {
      memberships: membershipsOf(() => person),
      one: (route) => answer(route, 200, { data: read('CONFIRMED', ALLOW_EN_ROUTE) }),
      enRoute: (route) => answer(route, 200, { data: { appointment: appointment('EN_ROUTE') } }),
    });
    await page.goto(`/schedule/${APPT}`);
    await expect(page.getByTestId('en-route')).toBeVisible();
    person = PERSON_B;
    await page.getByTestId('en-route').click();
    await expect(page.getByTestId('en-route')).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(posts).toEqual([]);
    await expect(page.locator('[data-state="en_route"]')).toHaveCount(0);
    expect(await storedIntents(page)).toEqual([]);
  });

  test('another person at "Check with Fixora": the stored key is not sent and not shown again', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    let person: string | null = PERSON_A;
    await mock(page, {
      memberships: membershipsOf(() => person),
      one: (route) => answer(route, 200, { data: read('CONFIRMED', ALLOW_EN_ROUTE) }),
      enRoute: (route) => route.abort('failed'),
    });
    await page.goto(`/schedule/${APPT}`);
    await page.getByTestId('en-route').click();
    await expect(page.locator('[data-state="unconfirmed"]')).toContainText('It is not final');
    const before = posts.length;
    person = PERSON_B;
    await page.getByTestId('check').click();
    await expect(page.getByTestId('en-route')).toBeVisible();
    await expect(page.locator('[data-state="unconfirmed"]')).toHaveCount(0);
    await page.waitForTimeout(1_000);
    expect(posts.slice(before)).toEqual([]);
    expect(await storedIntents(page)).toEqual([]);
  });

  test('G-OWNER-BIND-1: the send answers 401 and the renewal lands on another person: the retry is NOT sent (one POST)', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    let person: string | null = PERSON_A;
    await mock(page, {
      memberships: membershipsOf(() => person),
      one: (route) => answer(route, 200, { data: read('CONFIRMED', ALLOW_EN_ROUTE) }),
      enRoute: (route) => {
        // the session expired; the renewal that follows signs in someone else
        person = PERSON_B;
        return answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'));
      },
    });
    await page.goto(`/schedule/${APPT}`);
    await page.getByTestId('en-route').click();
    await expect(page.getByTestId('en-route')).toBeVisible();
    await page.waitForTimeout(1_500);
    expect(posts).toHaveLength(1);
    await expect(page.locator('[data-state="en_route"]')).toHaveCount(0);
    // the dropped retry is not an expiry: the renewed session stays signed in, no sign-in prompt
    await expect(page.locator('[data-state="session_expired"]')).toHaveCount(0);
    await expect(page.locator('[data-state="unconfirmed"]')).toHaveCount(0);
    expect(await storedIntents(page)).toEqual([]);
  });

  test('FIX-AUTH-CLIENT-RENEWAL-SUBJECT: the send answers 401 and the renewal holds ANOTHER provider person (the server still names A): ONE POST, the screen starts afresh, no sign-in prompt', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    await mock(page, {
      // the server keeps naming A, so the owner gate alone would let the retry through
      memberships: membershipsOf(() => PERSON_A),
      one: (route) => answer(route, 200, { data: read('CONFIRMED', ALLOW_EN_ROUTE) }),
      enRoute: async (route) => {
        // the session expired; the tab now holds another person's fixture token (another uuid),
        // which the renewal reads: the session controller must not resend A's request
        await page.evaluate(
          ([key, value]) => {
            sessionStorage.setItem(key, value);
          },
          [FIXTURE_SESSION_KEY, 'fixture-46666666-4444-4444-8444-444444444444'] as const,
        );
        return answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'));
      },
    });
    await page.goto(`/schedule/${APPT}`);
    await expect(page.getByTestId('en-route')).toBeVisible();
    const mounted = await page.locator('[data-mount-id]').first().getAttribute('data-mount-id');
    await page.getByTestId('en-route').click();
    await expect
      .poll(() => page.locator('[data-mount-id]').first().getAttribute('data-mount-id'))
      .not.toBe(mounted);
    await expect(page.getByTestId('en-route')).toBeVisible();
    await page.waitForTimeout(1_500);
    expect(posts).toHaveLength(1);
    await expect(page.locator('[data-state="en_route"]')).toHaveCount(0);
    await expect(page.locator('[data-state="session_expired"]')).toHaveCount(0);
    await expect(page.locator('[data-state="unconfirmed"]')).toHaveCount(0);
    // the sign-out cleanups ran: nothing of A's tap is kept on the device
    expect(await storedIntents(page)).toEqual([]);
  });

  test('G-OWNER-BIND-1: the send answers 401 and the renewal is the SAME person: exactly one retry, with the same key', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    let calls = 0;
    await mock(page, {
      memberships: membershipsOf(() => PERSON_A),
      one: (route) => answer(route, 200, { data: read('CONFIRMED', ALLOW_EN_ROUTE) }),
      enRoute: (route) => {
        calls += 1;
        return calls === 1
          ? answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'))
          : answer(route, 200, { data: { appointment: appointment('EN_ROUTE') } });
      },
    });
    await page.goto(`/schedule/${APPT}`);
    await page.getByTestId('en-route').click();
    await expect(page.locator('[data-state="en_route"]')).toContainText('Fixora confirmed it');
    expect(posts).toHaveLength(2);
    expect(posts[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(posts[1]?.key).toBe(posts[0]?.key);
    await expect(page.locator('[data-state="session_expired"]')).toHaveCount(0);
    expect(await storedIntents(page)).toEqual([]);
  });

  test('the self read works at opening but FAILS at the send: nothing is sent, the ordinary error, the tap is kept', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    let person: string | null = PERSON_A;
    await mock(page, {
      memberships: membershipsOf(() => person),
      one: (route) => answer(route, 200, { data: read('CONFIRMED', ALLOW_EN_ROUTE) }),
      enRoute: (route) => answer(route, 200, { data: { appointment: appointment('EN_ROUTE') } }),
    });
    await page.goto(`/schedule/${APPT}`);
    await expect(page.getByTestId('en-route')).toBeVisible();
    person = null;
    await page.getByTestId('en-route').click();
    await expect(page.getByTestId('support-reference')).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(posts).toEqual([]);
    expect(await storedIntents(page)).toHaveLength(1);
  });
});

test.describe('a refused transition shows the honest copy of its code', () => {
  test('FULFILLMENT_INVALID_STATE_TRANSITION: not allowed in the state the server holds, state re-read, intent resolved', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    let reads = 0;
    await mock(page, {
      one: (route) => {
        reads += 1;
        return answer(route, 200, {
          data: reads === 1 ? read('CONFIRMED', ALLOW_EN_ROUTE) : read('CANCELLED'),
        });
      },
      enRoute: (route) => answer(route, 409, error('FULFILLMENT_INVALID_STATE_TRANSITION')),
    });
    await page.goto(`/schedule/${APPT}`);
    await page.getByTestId('en-route').click();
    const refused = page.locator('[data-state="not_allowed"]');
    await expect(refused).toContainText('Fixora does not allow that step now');
    await expect(refused).toContainText('Nothing was changed');
    await expect(refused).toBeFocused();
    await expect(page.getByTestId('appointment-state')).toHaveText('Cancelled.');
    await expect(page.getByTestId('en-route')).toHaveCount(0);
    expect(await storedIntents(page)).toEqual([]);
    await checkAccessibility();
  });

  test('FULFILLMENT_PRECONDITION_NOT_MET names no condition; forbidden is neutral', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page, {
      one: (route) => answer(route, 200, { data: read('EN_ROUTE', ALLOW_ARRIVED) }),
      arrived: (route) =>
        answer(route, 409, {
          error: {
            code: 'FULFILLMENT_PRECONDITION_NOT_MET',
            message: 'ASSIGNMENT_ENDED details must not be shown',
            retryable: false,
            details: { precondition: 'ASSIGNMENT_ENDED' },
          },
        }),
    });
    await page.goto(`/schedule/${APPT}`);
    await page.getByTestId('arrived').click();
    const refused = page.locator('[data-state="precondition"]');
    await expect(refused).toContainText('A condition for that step is not met');
    await expect(refused).toContainText('does not say which');
    await expect(page.locator('main')).not.toContainText('ASSIGNMENT_ENDED');
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await mock(page, {
      one: (route) => answer(route, 200, { data: read('EN_ROUTE', ALLOW_ARRIVED) }),
      arrived: (route) => answer(route, 403, error('FULFILLMENT_ACTOR_NOT_PERMITTED')),
    });
    await page.goto(`/schedule/${APPT}`);
    await page.getByTestId('arrived').click();
    await expect(page.locator('[data-state="forbidden"]')).toContainText('not available to you');
  });
});

/** Seeds the device as the Wave 4 build left it: one tap queued offline (`sent: false`), never sent. */
async function seedWave4QueuedTap(
  page: Page,
  action: 'en_route' | 'arrived',
  visit = APPT,
): Promise<void> {
  await page.goto('/health');
  await page.evaluate(
    ([key, tap, subjectId]) => {
      localStorage.setItem(
        key,
        JSON.stringify({
          version: 1,
          intents: [
            {
              subjectId,
              action: tap,
              idempotencyKey: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
              correlationId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
              payload: {},
              createdAt: Date.now() - 60_000,
              offline: true,
              sent: false,
            },
          ],
        }),
      );
    },
    [INTENTS_KEY, action, visit] as const,
  );
}

/** Back online; any reconnect trigger has had its chance, and a reload (the Wave 4 "next open") too. */
async function reconnectAndReopen(page: Page, context: BrowserContext): Promise<void> {
  await context.setOffline(false);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
  await page.waitForTimeout(1_000); // a listener on the online event would have sent by now
  await page.reload();
  await expect(page.getByTestId('appointment-state')).toBeVisible();
}

test.describe('FIX-TECH-016 Part 2: both taps refuse offline; nothing is queued (G-TECH-016-3 option A)', () => {
  for (const [tap, state, allow, refusal] of [
    [
      'en-route',
      'CONFIRMED',
      ALLOW_EN_ROUTE,
      'This device is offline, so you were not marked on your way',
    ],
    [
      'arrived',
      'EN_ROUTE',
      ALLOW_ARRIVED,
      'This device is offline, so you were not marked as arrived',
    ],
  ] as const) {
    test(`"${tap}" tapped offline is refused in place: nothing sent, nothing kept, nothing sent after reconnecting`, async ({
      page,
      context,
      signInAs,
      checkAccessibility,
    }) => {
      await signInAs('homeowner');
      const posts = recordPosts(page);
      let commands = 0;
      const ok = async (route: Route, next: string): Promise<void> => {
        commands += 1;
        await answer(route, 200, { data: { appointment: appointment(next) } });
      };
      await mock(page, {
        one: (route) => answer(route, 200, { data: read(state, allow) }),
        enRoute: (route) => ok(route, 'EN_ROUTE'),
        arrived: (route) => ok(route, 'ARRIVED'),
      });
      await page.goto(`/schedule/${APPT}`);
      await expect(page.getByTestId(tap)).toBeVisible();
      await context.setOffline(true);
      await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
      await page.getByTestId(tap).dblclick();
      const refused = page.getByTestId('offline-refusal');
      await expect(refused).toContainText(refusal);
      await expect(refused).toContainText('Nothing was sent and nothing is kept on this device.');
      await expect(refused).toBeFocused();
      await expect(page.getByTestId('live-region')).toContainText(refusal);
      await expect(page.locator('[data-state="queued"]')).toHaveCount(0);
      // the server's buttons stay, for a tap once online
      await expect(page.getByTestId(tap)).toBeVisible();
      // review MINOR-2: a second tap offline moves focus back to the refusal and announces it again
      const said = await page.getByTestId('live-region').textContent();
      await page.getByTestId(tap).click();
      await expect(refused).toBeFocused();
      // the raw text changes (a no-break space toggles), so the region is announced again
      await expect.poll(() => page.getByTestId('live-region').textContent()).not.toBe(said);
      await expect(page.getByTestId('live-region')).toContainText(refusal);
      expect(posts).toEqual([]);
      expect(await storedIntents(page)).toEqual([]);
      await checkAccessibility();

      await reconnectAndReopen(page, context);
      expect(posts).toEqual([]);
      expect(commands).toBe(0);
      expect(await storedIntents(page)).toEqual([]);
      await expect(page.getByTestId('offline-refusal')).toHaveCount(0);

      // online, the same tap is the ordinary send: ONE request, a NEW key, confirmed by the server
      await page.getByTestId(tap).click();
      await expect(
        page.locator(`[data-state="${tap === 'en-route' ? 'en_route' : 'arrived'}"]`),
      ).toContainText('Fixora confirmed it');
      expect(posts).toHaveLength(1);
      expect(posts[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    });
  }

  test('a tap the Wave 4 build queued on this device is deleted unsent, said so, and never sent after reconnecting', async ({
    page,
    context,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    let commands = 0;
    await mock(page, {
      one: (route) => answer(route, 200, { data: read('CONFIRMED', ALLOW_EN_ROUTE) }),
      enRoute: async (route) => {
        commands += 1;
        await answer(route, 200, { data: { appointment: appointment('EN_ROUTE') } });
      },
    });
    await seedWave4QueuedTap(page, 'en_route');
    // opened ONLINE: the Wave 4 build sent such a tap by itself here
    await page.goto(`/schedule/${APPT}`);
    const notice = page.getByTestId('queued-tap-dropped');
    await expect(notice).toContainText('kept your "I\'m on my way" tap on this device');
    await expect(notice).toContainText('It was not sent to Fixora and is no longer kept.');
    await expect(page.getByTestId('en-route')).toBeVisible();
    expect(posts).toEqual([]);
    expect(await storedIntents(page)).toEqual([]);
    await checkAccessibility();
    // the old build sent it on the online event as well: nothing is sent now
    await context.setOffline(true);
    await reconnectAndReopen(page, context);
    expect(posts).toEqual([]);
    expect(commands).toBe(0);
    await expect(page.getByTestId('queued-tap-dropped')).toHaveCount(0);
    // a tap now is a NEW key, never the queued one
    await page.getByTestId('en-route').click();
    await expect(page.locator('[data-state="en_route"]')).toContainText('Fixora confirmed it');
    expect(posts).toHaveLength(1);
    expect(posts[0]?.key).not.toBe('dddddddd-dddd-4ddd-8ddd-dddddddddddd');
  });

  test('a queued tap of ANOTHER visit is not erased by opening this one: it waits, unsent, and is named on its own', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    const other = '78787878-7878-4878-8878-787878787878';
    await mock(page, {
      one: (route) => answer(route, 200, { data: read('CONFIRMED', ALLOW_EN_ROUTE) }),
      enRoute: (route) => answer(route, 200, { data: { appointment: appointment('EN_ROUTE') } }),
    });
    await page.route(`${API_ORIGIN}/api/v1/technician/appointments/${other}`, (route) =>
      answer(route, 200, { data: { ...read('CONFIRMED', ALLOW_ARRIVED), id: other } }),
    );
    await seedWave4QueuedTap(page, 'arrived', other);
    // this visit is opened, and a tap of its own is stored, sent and settled
    await page.goto(`/schedule/${APPT}`);
    await page.getByTestId('en-route').click();
    await expect(page.locator('[data-state="en_route"]')).toContainText('Fixora confirmed it');
    await expect(page.getByTestId('queued-tap-dropped')).toHaveCount(0);
    expect(await storedIntents(page)).toMatchObject([{ subjectId: other, sent: false }]);
    await page.goto(`/schedule/${other}`);
    await expect(page.getByTestId('queued-tap-dropped')).toContainText(
      'kept your "I\'ve arrived" tap on this device',
    );
    expect(await storedIntents(page)).toEqual([]);
    expect(posts.map((p) => p.path)).toEqual([`/technician/appointments/${APPT}/en-route`]);
  });

  test('a queued tap of a visit that was replaced, read only on the second try, is still named', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    let down = true;
    await mock(page, {
      one: (route) =>
        down
          ? answer(route, 500, error('INTERNAL_ERROR'))
          : answer(route, 200, { data: read('RESCHEDULED', {}) }),
    });
    await seedWave4QueuedTap(page, 'en_route');
    await page.goto(`/schedule/${APPT}`);
    const retry = page.getByRole('button', { name: 'Try again' });
    await expect(retry).toBeVisible({ timeout: 30_000 });
    down = false;
    await retry.click();
    await expect(page.getByTestId('queued-tap-dropped')).toContainText('It was not sent to Fixora');
    expect(posts).toEqual([]);
  });
});

test.describe('the navigation hand-off is a plain maps link, only when an address was sent', () => {
  test('no address, no link; an address is encoded into the one query parameter, whatever it holds', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const geo = await watchGeolocation(page);
    await mock(page, {
      one: (route) =>
        answer(route, 200, {
          data: read('CONFIRMED', {
            ...ALLOW_EN_ROUTE,
            customer_disclosure: { contact_name: 'Pat' },
          }),
        }),
    });
    await page.goto(`/schedule/${APPT}`);
    await expect(page.getByTestId('maps-link')).toHaveCount(0);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    const hostile = '1 Elm St&query=evil"><script>alert(1)</script>#x';
    await mock(page, {
      one: (route) =>
        answer(route, 200, {
          data: read('CONFIRMED', {
            ...ALLOW_EN_ROUTE,
            customer_disclosure: { address: hostile },
          }),
        }),
    });
    await page.goto(`/schedule/${APPT}`);
    await expect(page.getByTestId('appointment-address')).toHaveText(hostile);
    const link = page.getByTestId('maps-link');
    await expect(link).toBeVisible();
    const href = (await link.getAttribute('href')) ?? '';
    const url = new URL(href);
    expect(url.origin).toBe('https://www.google.com');
    expect([...url.searchParams.keys()]).toEqual(['api', 'query']);
    expect(url.searchParams.get('query')).toBe(hostile);
    expect(url.hash).toBe('');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(page.getByTestId('maps-note')).toContainText(
      'does not read or send your location',
    );
    await checkAccessibility();
    expect(await geo()).toBe(0);
  });

  test('an address that cannot be encoded (a lone surrogate) shows without a link and without crashing the screen', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const geo = await watchGeolocation(page);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await mock(page, {
      one: (route) =>
        answer(route, 200, {
          data: read('CONFIRMED', {
            ...ALLOW_EN_ROUTE,
            customer_disclosure: { address: '1 Elm St \uD800' },
          }),
        }),
    });
    await page.goto(`/schedule/${APPT}`);
    // the screen rendered (the offered tap is there) and the address text is shown, but no link was built
    await expect(page.getByTestId('en-route')).toBeVisible();
    await expect(page.getByTestId('appointment-address')).toBeVisible();
    await expect(page.getByTestId('maps-link')).toHaveCount(0);
    expect(errors).toEqual([]);
    expect(await geo()).toBe(0);
  });
});

test.describe('G-CMD-RETRY-PERSON-1: a send is never retried under another person (FIX-TECH-CMD-RETRY-PERSON)', () => {
  test('a 503 with a wait, then A signs out and B signs in during it: exactly ONE en-route POST, no page error, nothing of A kept', async ({
    page,
    signInAs,
  }) => {
    const errors = pageErrors(page);
    await signInAs('homeowner');
    const posts = recordPosts(page);
    await mock(page, {
      memberships: membershipsOf(() => PERSON_A),
      one: (route) => answer(route, 200, { data: read('CONFIRMED', ALLOW_EN_ROUTE) }),
      enRoute: (route) => unavailableWithWait(route, TECHNICIAN_WEB_ORIGIN),
    });
    await page.goto(`/schedule/${APPT}`);
    await page.getByTestId('en-route').click();
    await expect.poll(() => posts.length).toBe(1);
    const startedAt = Date.now();
    await signOutThenSignInB(page);
    await pastTheWait(page, startedAt);
    expect(posts.filter((p) => p.path.endsWith('/en-route'))).toHaveLength(1);
    expect(errors).toEqual([]);
    expect(await storedIntents(page)).toEqual([]);
    // the screen started afresh for B: nothing of A's tap is shown
    await expect(page.locator('[data-state="unconfirmed"]')).toHaveCount(0);
    await expect(page.locator('[data-state="en_route"]')).toHaveCount(0);
  });

  test("a 503 with a wait, then another call's renewal names ANOTHER provider person during it: ONE POST, the screen remounted, no page error, no sign-in prompt", async ({
    page,
    signInAs,
  }) => {
    const errors = pageErrors(page);
    await signInAs('homeowner');
    const posts = recordPosts(page);
    let lists = 0;
    await mock(page, {
      memberships: membershipsOf(() => PERSON_A),
      one: (route) => answer(route, 200, { data: read('CONFIRMED', ALLOW_EN_ROUTE) }),
      enRoute: (route) => unavailableWithWait(route, TECHNICIAN_WEB_ORIGIN),
      // the schedule read answers "expired" once: its renewal reads the tab's (now another) token
      list: (route) => {
        lists += 1;
        return lists === 1
          ? answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'))
          : answer(route, 200, { data: { appointments: [] } });
      },
    });
    await page.goto(`/schedule/${APPT}`);
    const mounted = await page.locator('[data-mount-id]').first().getAttribute('data-mount-id');
    await page.getByTestId('en-route').click();
    await expect.poll(() => posts.length).toBe(1);
    const startedAt = Date.now();
    await page.evaluate(
      ([key, value]) => {
        sessionStorage.setItem(key, value);
      },
      [FIXTURE_SESSION_KEY, 'fixture-46666666-4444-4444-8444-444444444444'] as const,
    );
    // another call, client-side: the schedule list's read (the en-route run is still waiting)
    await page.getByRole('link', { name: 'Schedule', exact: true }).click();
    await expect.poll(() => lists).toBeGreaterThan(0);
    await expect
      .poll(() => page.locator('[data-mount-id]').first().getAttribute('data-mount-id'))
      .not.toBe(mounted);
    await pastTheWait(page, startedAt);
    expect(posts.filter((p) => p.path.endsWith('/en-route'))).toHaveLength(1);
    expect(errors).toEqual([]);
    await expect(page.locator('[data-state="session_expired"]')).toHaveCount(0);
    expect(await storedIntents(page)).toEqual([]);
  });
});
