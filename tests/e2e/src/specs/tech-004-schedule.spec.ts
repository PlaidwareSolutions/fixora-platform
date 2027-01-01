import type { Page, Request, Route } from '@playwright/test';

import {
  API_ORIGIN,
  TECHNICIAN_WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  expectPickerFocus,
  servesMalformedOnPurpose,
  takeContractViolations,
  test,
} from '../harness/index.js';
import { anotherTab, expectOldScreenHarmless, keptText } from '../harness/other-tab.js';
import {
  pageErrors,
  pastTheWait,
  signOutThenSignInB,
  unavailableWithWait,
} from '../harness/person-change.js';
import { sentTo } from '../harness/sent-keys.js';

/**
 * FIX-TECH-004 in the browser: the schedule, the appointment detail, the technician-side
 * reschedule and cancel, and the availability editor (OD-W4-11). Every state runs against a MOCKED
 * API origin (the TECH-002 and TECH-003 precedent): the E2E composition mounts stub Fulfillment
 * routes and cannot seed a Supply technician with appointments. Server authorization is
 * FIX-FUL-005's matrix, not this suite. The signed-out redirect runs against the real app.
 * FIX-SUP-006: the availability page now reads and saves through the technician's own routes
 * (`/technicians/{id}/my-availability`); its round trip against the REAL server of the E2E composition
 * is `tech-004-availability-live.spec.ts`. The mocked availability states below (a lost response, a
 * conflict, an outage) are the ones a real server cannot be driven to.
 *
 * The contract carries no address, contact or allowed-action field on an appointment today
 * (OD-W4-09 and OD-W4-10 are open), so those tests mock the PROVISIONAL optional sections
 * (`customer_disclosure`, `allowed_actions`) the screen reads, and prove that without them nothing
 * is shown and no action is offered.
 */
const CONTRACTOR = '33333333-3333-4333-8333-333333333333';
const TECHNICIAN = 'abcdef12-3333-4333-8333-333333333333';
const APPT = '77777777-7777-4777-8777-777777777777';
const APPT2 = '78787878-7878-4878-8878-787878787878';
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
const DELIBERATE: readonly string[] = [
  'street_address',
  'phone',
  'price',
  'customer_disclosure',
  'address',
  'contact_phone',
  'customer_name',
  'customer',
];

// the zone of the technician's device, which is said where the server states none
test.use({ timezoneId: 'America/Indiana/Knox' });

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
  readonly reschedule?: Handler;
  readonly cancel?: Handler;
  readonly availabilityGet?: Handler;
  readonly availabilitySet?: Handler;
  /** G-OWNER-BIND-1: the self read naming another person later. */
  readonly memberships?: Handler;
}

/** G-OWNER-BIND-1: the self read naming whoever `who()` says. */
const membershipsNaming =
  (who: () => string): Handler =>
  (route) =>
    answer(route, 200, {
      data: {
        user_id: who(),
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

const heldAvailability = (version = 4, windows: unknown[] = []) => ({
  data: { technician_id: TECHNICIAN, version, windows },
});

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
    const fallback: Handler = (r) => answer(r, 500, error('INTERNAL_UNEXPECTED'));
    if (path === '/technician/appointments' && method === 'GET') {
      return (mocks.list ?? ((r) => answer(r, 200, { data: { appointments: [] } })))(route);
    }
    // the read of the replacement a reschedule answered (the page reads it after the command)
    if (
      path === `/technician/appointments/${APPT2}` &&
      method === 'GET' &&
      afterCommand !== undefined
    ) {
      const after = afterCommand as { state: string };
      return answer(route, 200, {
        data: { ...after, allowed_actions: WORDS_AFTER[after.state] ?? [] },
      });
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
    if (path === `/technician/appointments/${APPT}/reschedule`)
      return (mocks.reschedule ?? fallback)(route);
    if (path === `/technician/appointments/${APPT}/cancel`)
      return (mocks.cancel ?? fallback)(route);
    if (path === `/technicians/${TECHNICIAN}/my-availability`) {
      return method === 'GET'
        ? (mocks.availabilityGet ?? ((r) => answer(r, 200, heldAvailability())))(route)
        : (mocks.availabilitySet ?? fallback)(route);
    }
    return fallback(route);
  });
  return seen;
}

const ALLOW_BOTH = { allowed_actions: ['RESCHEDULE', 'CANCEL'] };

async function storedIntents(page: Page): Promise<unknown> {
  const raw = await keptText(page, INTENTS_KEY);
  return raw === null ? null : (JSON.parse(raw) as { intents: unknown[] }).intents;
}

test('signed-out access redirects to sign-in and calls no API', async ({ page }) => {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(`${API_ORIGIN}/api/`)) calls.push(request.url());
  });
  for (const path of ['/schedule', `/schedule/${APPT}`, '/availability']) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/sign-in$/);
  }
  expect(calls).toEqual([]);
});

test.describe('the schedule on a device that travels', () => {
  test.use({ timezoneId: undefined });
  test('the zone changes while the visits are read again: the note and the times name the same zone', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let release = (): void => undefined;
    let held = Promise.resolve();
    await mock(page, {
      list: async (route) => {
        await held;
        return answer(route, 200, { data: { appointments: [read('SCHEDULED')] } });
      },
    });
    // the job list waits too: nothing but the zone has changed when the page is drawn again
    await page.route('**/api/v1/technician/assignments*', async (route) => {
      await held;
      return route.fallback();
    });
    const cdp = await page.context().newCDPSession(page);
    const travel = (timezoneId: string) =>
      cdp.send('Emulation.setTimezoneOverride', { timezoneId });
    await travel('America/Indiana/Knox');
    await page.goto('/schedule');
    const shown = page.getByTestId('appointment-window');
    await expect(shown).toContainText('9:00 AM to 11:00 AM CST');
    await expect(page.getByTestId('pull-note')).toContainText('could not be read');
    held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await travel('America/New_York');
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(page.getByTestId('pull-note')).toContainText('Eastern Time');
    await expect(shown).toContainText('10:00 AM to 12:00 PM EST');
    release();
  });
});

test.describe('the schedule', () => {
  test('renders the server states and windows in the zone of the device, survives a reload, shows nothing hostile', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const hostile = { street_address: '1 Hostile Street', phone: '555-0100', price: 4242 };
    await mock(page, {
      list: (route) =>
        answer(route, 200, {
          data: {
            appointments: [
              read('SCHEDULED', hostile),
              read(
                'RESCHEDULED',
                {},
                'b0000000-0000-4000-8000-000000000001',
                '2030-01-06T15:00:00Z',
              ),
              read('CANCELLED', {}, 'b0000000-0000-4000-8000-000000000002', '2030-01-07T15:00:00Z'),
              read('__proto__', {}, 'b0000000-0000-4000-8000-000000000003', '2030-01-08T15:00:00Z'),
            ],
          },
        }),
    });
    await page.goto('/schedule');
    await expect(page.getByRole('heading', { name: 'Schedule', level: 1 })).toBeVisible();
    const rows = page.getByTestId('appointment-list').getByRole('article');
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(0).getByTestId('appointment-window')).toContainText(
      'Sat, Jan 5, 9:00 AM to 11:00 AM CST',
    );
    await expect(rows.nth(0).getByTestId('appointment-state')).toHaveText('Scheduled.');
    await expect(rows.nth(1).getByTestId('appointment-state')).toContainText('Rescheduled');
    await expect(rows.nth(2).getByTestId('appointment-state')).toHaveText('Cancelled.');
    await expect(rows.nth(3).getByTestId('appointment-state')).toContainText('does not recognise');
    await expect(page.getByTestId('last-updated')).toContainText('Last updated');
    const text = await page.locator('main').innerText();
    const html = await page.locator('main').innerHTML();
    for (const body of [text, html])
      expect(body).not.toMatch(/Hostile|555-0100|4242|99999999|__proto__/);
    expect(await page.locator('main button:not(:has-text("Refresh"))').count()).toBe(0);
    await checkAccessibility();
    await page.reload();
    await expect(rows).toHaveCount(4);
    await expect(rows.nth(2).getByTestId('appointment-state')).toHaveText('Cancelled.');
  });

  test('the refresh shows what the server now says; a failed poll keeps the last list and says so', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let calls = 0;
    await mock(page, {
      list: (route) => {
        calls += 1;
        if (calls === 2) return answer(route, 503, error('DATABASE_UNAVAILABLE'));
        return answer(route, 200, {
          data: { appointments: [read(calls === 1 ? 'SCHEDULED' : 'CONFIRMED')] },
        });
      },
    });
    await page.goto('/schedule');
    const state = page.getByTestId('appointment-state');
    await expect(state).toHaveText('Scheduled.');
    await page.getByRole('button', { name: 'Refresh' }).click();
    const notice = page.getByRole('status').filter({ hasText: 'Could not refresh at' });
    await expect(notice).toBeVisible();
    await expect(state).toHaveText('Scheduled.');
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(state).toHaveText('Confirmed.');
    await expect(page.getByTestId('refresh-failed')).toHaveCount(0);
  });

  test('empty, refused and an outage are three different states', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await mock(page);
    await page.goto('/schedule');
    await expect(page.locator('[data-state="empty"]')).toContainText('No appointments');
    await checkAccessibility();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await mock(page, { list: (route) => answer(route, 403, error('AUTH_FORBIDDEN')) });
    await page.goto('/schedule');
    await expect(page.locator('[data-state="schedule_blocked"]')).toBeVisible();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await mock(page, { list: (route) => answer(route, 503, error('DATABASE_UNAVAILABLE')) });
    await page.goto('/schedule');
    await expect(page.locator('[data-state="unavailable"]')).toBeVisible();
    await expect(page.locator('[data-state="empty"]')).toHaveCount(0);
  });

  test('the header and the page link to the schedule and the availability editor', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page);
    await page.goto('/schedule');
    await expect(
      page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Schedule' }),
    ).toBeVisible();
    await page.getByTestId('to-availability').click();
    await expect(page).toHaveURL(/\/availability$/);
  });
});

test.describe('the appointment detail: address and contact only when the response carries them', () => {
  test('without a customer section nothing of the customer is shown, whatever else the response carries', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const hostile = {
      street_address: '1 Hostile Street',
      address: '2 Hostile Road',
      contact_phone: '555-0100',
      customer_name: 'Pat Hostile',
      customer: { address: '3 Hostile Lane' },
    };
    await mock(page, {
      one: (route) => answer(route, 200, { data: read('CONFIRMED', hostile) }),
      assignment: (route) =>
        answer(route, 200, { data: assignment({ street_address: '4 Hostile Way' }) }),
    });
    await page.goto(`/schedule/${APPT}`);
    await expect(page.getByRole('heading', { name: 'Appointment', level: 1 })).toBeVisible();
    await expect(page.getByTestId('appointment-window')).toHaveText(
      'Sat, Jan 5, 9:00 AM to 11:00 AM CST',
    );
    await expect(page.getByTestId('appointment-state')).toHaveText('Confirmed.');
    await expect(page.getByTestId('appointment-area')).toHaveText('77406');
    await expect(page.getByTestId('disclosure-note')).toBeVisible();
    await expect(page.getByTestId('appointment-address')).toHaveCount(0);
    await expect(page.getByTestId('appointment-contact-name')).toHaveCount(0);
    await expect(page.getByTestId('appointment-contact-phone')).toHaveCount(0);
    // no client rule: a CONFIRMED appointment with no allowance offers nothing
    await expect(page.getByTestId('no-actions')).toBeVisible();
    await expect(page.getByTestId('reschedule')).toHaveCount(0);
    await expect(page.getByTestId('cancel')).toHaveCount(0);
    for (const body of [
      await page.locator('main').innerText(),
      // the request id is only in the brief link's path (FIX-TECH-006), never in text
      (await page.locator('main').innerHTML()).replace(/href="[^"]*"/g, ''),
    ]) {
      expect(body).not.toMatch(/Hostile|555-0100|99999999/);
    }
    await checkAccessibility();
  });

  test('when the response carries a customer section, address and contact are shown as text and nothing else is', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await mock(page, {
      one: (route) =>
        answer(route, 200, {
          data: read('CONFIRMED', {
            customer_disclosure: {
              address: '12 <b>Elm</b> St, Richmond',
              contact_name: 'Pat Doe',
              contact_phone: '555-0199',
              token: 'SECRET-TOKEN',
              email: 'hostile@example.com',
            },
          }),
        }),
    });
    await page.goto(`/schedule/${APPT}`);
    await expect(page.getByTestId('appointment-address')).toHaveText('12 <b>Elm</b> St, Richmond');
    await expect(page.getByTestId('appointment-contact-name')).toHaveText('Pat Doe');
    await expect(page.getByTestId('appointment-contact-phone')).toHaveText('555-0199');
    await expect(page.getByTestId('disclosure-note')).toHaveCount(0);
    expect(await page.locator('main b').count()).toBe(0);
    for (const body of [
      await page.locator('main').innerText(),
      await page.locator('main').innerHTML(),
    ]) {
      expect(body).not.toMatch(/SECRET-TOKEN|hostile@example/);
    }
    await checkAccessibility();
  });

  test('FIX-FUL-007 D-5: the detail reads the technician own appointment; a refusal is the answer and no list is read in its place', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const seen = await mock(page, {
      one: (route) => answer(route, 403, error('FULFILLMENT_ACTOR_NOT_PERMITTED')),
      list: (route) => answer(route, 200, { data: { appointments: [read('SCHEDULED')] } }),
    });
    await page.goto(`/schedule/${APPT}`);
    await expect(page.locator('[data-state="forbidden"]')).toContainText('not available to you');
    expect(seen).toContain(`GET /technician/appointments/${APPT}`);
    expect(seen).not.toContain('GET /technician/appointments');
  });

  test('an unreadable assignment leaves the area stated as not stated, never guessed', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page, { assignment: (route) => answer(route, 403, error('AUTH_FORBIDDEN')) });
    await page.goto(`/schedule/${APPT}`);
    await expect(page.getByTestId('appointment-area')).toHaveText('Area not stated');
  });
});

test.describe('reschedule and cancel: only when the response allows, with the intent semantics', () => {
  test('a visit in another time zone: the form is in the zone of the device, and says what the window is at the job', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const mountain = { ...ALLOW_BOTH, time_zone: 'America/Denver' };
    await mock(page, { one: (route) => answer(route, 200, { data: read('SCHEDULED', mountain) }) });
    await page.goto(`/schedule/${APPT}`);
    await expect(page.getByTestId('appointment-window')).toContainText(
      'Sat, Jan 5, 8:00 AM to 10:00 AM MST',
    );
    await page.getByTestId('reschedule').click();
    await expect(page.getByTestId('reschedule-zone')).toHaveText(
      'Central Time (America/Indiana/Knox)',
    );
    await expect(page.getByTestId('reschedule-area')).toHaveCount(0);
    await page.getByLabel('New start').fill('2030-02-01T10:00');
    await page.getByLabel('New end').fill('2030-02-01T12:00');
    await expect(page.getByTestId('reschedule-area')).toHaveText(
      'At the job, in Mountain Time (America/Denver), this is Fri, Feb 1, 9:00 AM MST to Fri, Feb 1, 11:00 AM MST.',
    );
    await checkAccessibility();
  });

  test.describe('a device that travels', () => {
    // the test sets the zone itself, more than once
    test.use({ timezoneId: undefined });
    test('the device changes its zone while the new window is typed: the form names the new zone, and no window goes out in a zone it did not name', async ({
      page,
      signInAs,
      checkAccessibility,
    }) => {
      await signInAs('homeowner');
      const posts = recordPosts(page);
      await mock(page, {
        one: (route) => answer(route, 200, { data: read('SCHEDULED', ALLOW_BOTH) }),
        reschedule: (route) => answer(route, 403, error('AUTH_FORBIDDEN')),
      });
      const cdp = await page.context().newCDPSession(page);
      const travel = (timezoneId: string) =>
        cdp.send('Emulation.setTimezoneOverride', { timezoneId });
      const zone = page.getByTestId('reschedule-zone');
      const moved = page.getByTestId('reschedule-zone-moved');
      await travel('America/Indiana/Knox');
      await page.goto(`/schedule/${APPT}`);
      await page.getByTestId('reschedule').click();
      await expect(zone).toHaveText('Central Time (America/Indiana/Knox)');
      await expect(moved).toHaveText('');
      await page.getByLabel('New start').fill('2030-02-01T10:00');
      await page.getByLabel('New end').fill('2030-02-01T12:00');
      // back on the page in another zone: the form says so, and the person stays in their field
      await travel('America/New_York');
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(zone).toHaveText('Eastern Time (America/New_York)');
      await expect(moved).toContainText('Check them');
      await expect(page.getByLabel('New end')).toBeFocused();
      // the person changes a time: the notice was read and goes away
      await page.getByLabel('New end').fill('2030-02-01T13:00');
      await expect(moved).toHaveText('');
      await expect(zone).toHaveText('Eastern Time (America/New_York)');
      // and where the page did not notice before the send
      await travel('America/Denver');
      await page.getByTestId('send-reschedule').click();
      await expect(page.getByTestId('reschedule-problem')).toContainText('nothing was sent');
      await expect(zone).toHaveText('Mountain Time (America/Denver)');
      await expect(page.getByLabel('New start')).toHaveValue('2030-02-01T10:00');
      expect(posts).toEqual([]);
      expect(await storedIntents(page)).toBeNull();
      await checkAccessibility();
      await page.getByLabel('New end').fill('2030-02-01T12:00');
      await expect(page.getByTestId('reschedule-problem')).toHaveCount(0);
      await expect(moved).toHaveText('');
      // the person has seen the zone: now it is sent, read in that zone
      await page.getByTestId('send-reschedule').click();
      await expect.poll(() => posts.length).toBe(1);
      expect(JSON.parse(posts[0]?.body ?? '{}')).toEqual({
        starts_at: '2030-02-01T17:00:00.000Z',
        ends_at: '2030-02-01T19:00:00.000Z',
      });
    });
  });

  test('a response with no allowance offers no action, whatever the state (reads only)', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    for (const state of ['UNSCHEDULED', 'SCHEDULED', 'CONFIRMED', 'EN_ROUTE']) {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await mock(page, {
        one: (route) => answer(route, 200, { data: read(state, { allowed_actions: [] }) }),
      });
      await page.goto(`/schedule/${APPT}`);
      await expect(page.getByTestId('no-actions')).toBeVisible();
      await expect(page.locator('main button')).toHaveCount(0);
    }
    expect(posts).toEqual([]);
  });

  test('a one-sided allowance offers exactly that action', async ({ page, signInAs }) => {
    // the unknown word DELETE is served on purpose: the client drops it
    servesMalformedOnPurpose();
    await signInAs('homeowner');
    await mock(page, {
      one: (route) =>
        answer(route, 200, {
          data: read('SCHEDULED', { allowed_actions: ['CANCEL', 'DELETE'] }),
        }),
    });
    await page.goto(`/schedule/${APPT}`);
    await expect(page.getByTestId('cancel')).toBeVisible();
    await expect(page.getByTestId('reschedule')).toHaveCount(0);
  });

  test('reschedule: pending until the server confirms, key stored before the send, then the server appointment', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await mock(page, {
      one: (route) => answer(route, 200, { data: read('SCHEDULED', ALLOW_BOTH) }),
      reschedule: async (route) => {
        await gate;
        await answer(route, 200, {
          // the server answers the REPLACEMENT (a new id), never the retired one
          data: {
            appointment: appointment('CONFIRMED', {}, APPT2, '2030-02-01T16:00:00Z'),
          },
        });
      },
    });
    await page.goto(`/schedule/${APPT}`);
    await page.getByTestId('reschedule').click();
    await expect(page.locator('[data-state="reschedule_form"]')).toBeFocused();
    await checkAccessibility();
    // structural checks only: an end before the start is not sent
    await page.getByLabel('New start').fill('2030-02-01T12:00');
    await page.getByLabel('New end').fill('2030-02-01T10:00');
    await page.getByTestId('send-reschedule').click();
    await expect(page.getByTestId('reschedule-problem')).toContainText('end must be after');
    expect(posts).toEqual([]);
    await page.getByLabel('New start').fill('2030-02-01T10:00');
    await page.getByLabel('New end').fill('2030-02-01T12:00');
    await page.getByTestId('send-reschedule').click();
    const sending = page.locator('[data-state="sending"]');
    await expect(sending).toContainText('not confirmed yet');
    await expect(page.getByTestId('live-region')).toContainText('not confirmed yet');
    await expect(page.locator('[data-state="rescheduled"]')).toHaveCount(0);
    expect(await storedIntents(page)).toHaveLength(1);
    await checkAccessibility();
    release();
    await expect(page.locator('[data-state="rescheduled"]')).toContainText(
      'Rescheduled. Fixora confirmed it.',
    );
    await expect(page.locator('[data-state="rescheduled"]')).toBeFocused();
    await expect(page.getByTestId('appointment-window')).toContainText(
      'Feb 1, 10:00 AM to 12:00 PM CST',
    );
    expect(await storedIntents(page)).toBeNull();
    expect(posts).toHaveLength(1);
    expect(posts[0]?.path).toBe(`/technician/appointments/${APPT}/reschedule`);
    expect(JSON.parse(posts[0]?.body ?? '{}')).toEqual({
      starts_at: '2030-02-01T16:00:00.000Z',
      ends_at: '2030-02-01T18:00:00.000Z',
    });
    expect(posts[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    await checkAccessibility();
  });

  test('cancel: a lost response is not final; the check resends the SAME key and body; the confirmed cancellation shows', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    let calls = 0;
    await mock(page, {
      one: (route) => answer(route, 200, { data: read('SCHEDULED', ALLOW_BOTH) }),
      cancel: async (route) => {
        calls += 1;
        // the first three sends (the runner's own retries) never get an answer
        if (calls <= 3) return route.abort('failed');
        return answer(route, 200, { data: { appointment: appointment('CANCELLED') } });
      },
    });
    await page.goto(`/schedule/${APPT}`);
    await page.getByTestId('cancel').click();
    await page.getByTestId('send-cancel').click();
    await expect(page.locator('[data-state="cancel_form"]')).toContainText('Choose a reason');
    await page.getByLabel('I have a scheduling conflict').check();
    await page.getByTestId('send-cancel').click();
    const lost = page.locator('[data-state="unconfirmed"]');
    await expect(lost).toContainText('It is not final');
    await expect(page.locator('[data-state="cancelled"]')).toHaveCount(0);
    expect(await storedIntents(page)).toHaveLength(1);
    await checkAccessibility();
    await page.getByTestId('check').click();
    await expect(page.locator('[data-state="cancelled"]')).toContainText(
      'Cancelled. Fixora confirmed it.',
    );
    await expect(page.getByTestId('appointment-state')).toHaveText('Cancelled.');
    expect(posts.length).toBeGreaterThanOrEqual(4);
    expect(new Set(posts.map((p) => p.key)).size).toBe(1);
    for (const p of posts)
      expect(JSON.parse(p.body ?? '{}')).toEqual({ reason_code: 'SCHEDULING_CONFLICT' });
    expect(await storedIntents(page)).toBeNull();
  });

  test('another tab forgot this send, or sent something else in its place: the old screen sends and removes nothing', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const sent = recordPosts(page);
    await mock(page, {
      one: (route) => answer(route, 200, { data: read('SCHEDULED', ALLOW_BOTH) }),
      cancel: (route) => route.abort('failed'),
    });
    await page.goto(`/schedule/${APPT}`);
    await page.getByTestId('cancel').click();
    await page.getByLabel('Another reason').check();
    await page.getByTestId('send-cancel').click();
    await expectOldScreenHarmless({
      page,
      storageKey: INTENTS_KEY,
      sent,
      shown: page.locator('[data-state="unconfirmed"]'),
      check: page.getByTestId('check'),
    });
    // nothing waits any more: the visit is as the server says, and can be cancelled anew
    await expect(page.getByTestId('cancel')).toBeVisible();
  });

  test('a reload with an unresolved intent shows "not confirmed" and sends nothing by itself', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    await mock(page, {
      one: (route) => answer(route, 200, { data: read('SCHEDULED', ALLOW_BOTH) }),
      cancel: (route) => route.abort('failed'),
    });
    await page.goto(`/schedule/${APPT}`);
    await page.getByTestId('cancel').click();
    await page.getByLabel('Another reason').check();
    await page.getByTestId('send-cancel').click();
    await expect(page.locator('[data-state="unconfirmed"]')).toBeVisible();
    const before = posts.length;
    await page.reload();
    await expect(page.locator('[data-state="unconfirmed"]')).toBeVisible();
    await expect(page.getByTestId('cancel')).toHaveCount(0);
    expect(posts.length).toBe(before);
    expect(await storedIntents(page)).toHaveLength(1);
  });

  test('refusals are read by code and claim no reason the code does not prove', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const cases: [number, string, string, RegExp][] = [
      [422, 'FULFILLMENT_RESCHEDULE_LIMIT', 'limit', /allowance is used up/],
      [409, 'FULFILLMENT_APPOINTMENT_OVERLAP', 'overlap', /overlaps another appointment/],
      [
        422,
        'FULFILLMENT_APPOINTMENT_WINDOW_INVALID',
        'window_invalid',
        // the server's closed reason in this app's words, never its code or message
        /Fixora's current booking rules do not allow this visit/,
      ],
    ];
    for (const [status, code, kind, words] of cases) {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await mock(page, {
        one: (route) => answer(route, 200, { data: read('SCHEDULED', ALLOW_BOTH) }),
        reschedule: (route) =>
          answer(route, status, {
            error: {
              code,
              message: 'TOO_SOON secret reason',
              retryable: false,
              details: { reason: 'TOO_SOON' },
            },
          }),
      });
      await page.goto(`/schedule/${APPT}`);
      await page.getByTestId('reschedule').click();
      await page.getByLabel('New start').fill('2030-02-01T10:00');
      await page.getByLabel('New end').fill('2030-02-01T12:00');
      await page.getByTestId('send-reschedule').click();
      const result = page.locator(`[data-state="${kind}"]`);
      await expect(result).toContainText(words);
      expect(await result.innerText()).not.toMatch(/TOO_SOON|secret/i);
      expect(await storedIntents(page)).toBeNull();
    }
    await checkAccessibility();
  });

  test('a conflict is read again: the server state is shown, with no reason claimed', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let reads = 0;
    await mock(page, {
      one: (route) => {
        reads += 1;
        return answer(route, 200, {
          data: reads === 1 ? read('SCHEDULED', ALLOW_BOTH) : read('CANCELLED'),
        });
      },
      cancel: (route) => answer(route, 409, error('FULFILLMENT_INVALID_STATE_TRANSITION')),
    });
    await page.goto(`/schedule/${APPT}`);
    await page.getByTestId('cancel').click();
    await page.getByLabel('Another reason').check();
    await page.getByTestId('send-cancel').click();
    const changed = page.locator('[data-state="changed"]');
    await expect(changed).toContainText('Fixora did not accept that request');
    await expect(page.getByTestId('appointment-state')).toHaveText('Cancelled.');
    expect(await changed.innerText()).not.toMatch(/because|homeowner|you cancelled/i);
    expect(await storedIntents(page)).toBeNull();
  });
});

test.describe('a visit the server does not show any more after a step', () => {
  const CARD = /77406|Plumbing|Jan 5/;
  const cancelNow = async (page: Page): Promise<void> => {
    await page.getByTestId('cancel').click();
    await page.getByLabel('I have a scheduling conflict').check();
    await page.getByTestId('send-cancel').click();
  };

  for (const [code, status, kept] of [
    ['FULFILLMENT_ACTOR_NOT_PERMITTED', 403, false],
    ['IDENTITY_ACCOUNT_RESTRICTED', 403, false],
    ['DATABASE_UNAVAILABLE', 503, true],
  ] as const) {
    test(`cancelled, then the read answers ${code}: the confirmation stays, the visit ${kept ? 'too' : 'does not'}`, async ({
      page,
      signInAs,
      checkAccessibility,
    }) => {
      await signInAs('homeowner');
      let cancelled = false;
      await mock(page, {
        one: (route) => answer(route, 200, { data: read('SCHEDULED', ALLOW_BOTH) }),
        cancel: async (route) => {
          cancelled = true;
          await answer(route, 200, { data: { appointment: appointment('CANCELLED') } });
        },
      });
      await page.route(`${API_ORIGIN}/api/v1/technician/appointments/${APPT}`, (route) =>
        cancelled && route.request().method() === 'GET'
          ? answer(route, status, error(code))
          : route.fallback(),
      );
      await page.goto(`/schedule/${APPT}`);
      await expect(page.getByTestId('appointment-trade')).toHaveText('Plumbing');
      await page.getByTestId('cancel').click();
      await page.getByLabel('I have a scheduling conflict').check();
      await page.getByTestId('send-cancel').click();
      const result = page.locator(`[data-state="${kept ? 'cancelled' : 'done_not_shown'}"]`);
      await expect(result).toContainText('Cancelled. Fixora confirmed it.');
      await expect(result).toBeFocused();
      const main = await page.locator('main').innerText();
      if (kept) expect(main).toMatch(CARD);
      else {
        expect(main).not.toMatch(CARD);
        await expect(result).toContainText('Fixora is not showing you this visit any more');
        await expect(page.getByTestId('live-region')).toContainText('Cancelled. Fixora confirmed');
      }
      expect(await storedIntents(page)).toBeNull();
      await checkAccessibility();
    });
  }

  for (const step of ['cancel', 'en_route'] as const) {
    test(`the account refused by the ${step} itself: the visit goes, whatever the assignment said`, async ({
      page,
      signInAs,
    }) => {
      await signInAs('homeowner');
      const refuse: Handler = (route) => answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED'));
      await mock(page, {
        one: (route) =>
          answer(route, 200, {
            data: read('CONFIRMED', { allowed_actions: ['RESCHEDULE', 'CANCEL', 'MARK_EN_ROUTE'] }),
          }),
        cancel: refuse,
      });
      await page.route(`${API_ORIGIN}/api/v1/technician/appointments/${APPT}/en-route`, (route) =>
        route.request().method() === 'POST' ? refuse(route) : route.fallback(),
      );
      await page.goto(`/schedule/${APPT}`);
      await expect(page.getByTestId('appointment-trade')).toHaveText('Plumbing');
      if (step === 'cancel') await cancelNow(page);
      else await page.getByTestId('en-route').click();
      await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
      expect(await page.locator('main').innerText()).not.toMatch(CARD);
    });
  }

  for (const [answered, retried] of [
    ['confirmed', false],
    ['confirmed', true],
    ['lost', false],
    ['lost', true],
  ] as const) {
    test(`the account refused by the assignment while a cancel is on its way (${answered}${retried ? ', "Try again" meanwhile' : ''}): the visit does not come back by itself`, async ({
      page,
      signInAs,
    }) => {
      await signInAs('homeowner');
      const gate: { assignment?: () => void; cancel?: () => void } = {};
      let reads = 0;
      await mock(page, {
        one: (route) => {
          reads += 1;
          return reads === 1
            ? answer(route, 200, { data: read('SCHEDULED', ALLOW_BOTH) })
            : answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED'));
        },
        assignment: async (route) => {
          await new Promise<void>((resolve) => (gate.assignment = resolve));
          await answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED'));
        },
        cancel: async (route) => {
          if (gate.cancel === undefined)
            await new Promise<void>((resolve) => (gate.cancel = resolve));
          if (answered === 'lost') return route.abort('failed');
          return answer(route, 200, { data: { appointment: appointment('CANCELLED') } });
        },
      });
      // the mock's own read after a confirmed step is not this account's: it is refused
      await page.route(`${API_ORIGIN}/api/v1/technician/appointments/${APPT}`, (route) =>
        reads > 0 && route.request().method() === 'GET'
          ? answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED'))
          : route.fallback(),
      );
      await page.goto(`/schedule/${APPT}`);
      await cancelNow(page);
      await expect(page.locator('[data-state="sending"]')).toBeVisible();
      await expect.poll(() => gate.cancel !== undefined).toBe(true);
      gate.assignment?.();
      const refused = page.locator('[data-state="account_restricted"]');
      await expect(refused).toBeVisible();
      await expect(page.getByTestId('appointment')).toHaveCount(0);
      if (retried) {
        const again = page.waitForResponse(
          (r) => r.url().endsWith(`/appointments/${APPT}`) && r.request().method() === 'GET',
        );
        await page.getByRole('button', { name: 'Try again' }).click();
        await again;
        await expect(refused).toBeVisible();
      }
      gate.cancel?.();
      if (answered === 'confirmed') {
        await expect(page.locator('[data-state="done_not_shown"]')).toContainText(
          'Cancelled. Fixora confirmed it.',
        );
        expect(await storedIntents(page)).toBeNull();
      } else {
        await page.waitForTimeout(3_000);
        await expect(refused).toBeVisible();
        // not known yet: the step is kept, to be checked when the visit is shown again
        expect(await storedIntents(page)).toHaveLength(1);
      }
      await expect(page.locator('[data-state="unconfirmed"]')).toHaveCount(0);
      expect(await page.locator('main').innerText()).not.toMatch(CARD);
    });
  }

  for (const [name, command, reread, shown] of [
    [
      'confirmed, its own reading refuses the account',
      200,
      'IDENTITY_ACCOUNT_RESTRICTED',
      'done_not_shown',
    ],
    ['confirmed, its own reading refuses the visit', 200, 'AUTH_FORBIDDEN', 'done_not_shown'],
    [
      'a conflict, its own reading refuses the account',
      409,
      'API_ACTOR_NOT_REGISTERED',
      'not_registered',
    ],
    [
      'refused itself, asked before the good reading',
      403,
      'IDENTITY_ACCOUNT_RESTRICTED',
      'account_restricted',
    ],
  ] as const) {
    test(`"on my way" under way, the account refused, "Try again" shows the visit, then the step is answered (${name}): the visit goes`, async ({
      page,
      signInAs,
    }) => {
      await signInAs('homeowner');
      const gate: { assignment?: () => void; step?: () => void; reading?: () => void } = {};
      const allowed = { allowed_actions: ['RESCHEDULE', 'CANCEL', 'MARK_EN_ROUTE'] };
      let assignments = 0;
      let answeredStep = false;
      await mock(page, {
        one: (route) => answer(route, 200, { data: read('CONFIRMED', allowed) }),
        assignment: async (route) => {
          assignments += 1;
          if (assignments > 1) return answer(route, 200, { data: assignment() });
          await new Promise<void>((resolve) => (gate.assignment = resolve));
          return answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED'));
        },
      });
      await page.route(
        `${API_ORIGIN}/api/v1/technician/appointments/${APPT}/en-route`,
        async (route) => {
          if (route.request().method() !== 'POST') return route.fallback();
          await new Promise<void>((resolve) => (gate.step = resolve));
          answeredStep = true;
          if (command === 200)
            return answer(route, 200, { data: { appointment: appointment('EN_ROUTE') } });
          return command === 409
            ? answer(route, 409, error('FULFILLMENT_INVALID_STATE_TRANSITION'))
            : answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED'));
        },
      );
      // every reading after the step's answer is refused, once the test lets it be answered
      await page.route(`${API_ORIGIN}/api/v1/technician/appointments/${APPT}`, async (route) => {
        if (!answeredStep || route.request().method() !== 'GET') return route.fallback();
        await new Promise<void>((resolve) => (gate.reading = resolve));
        return answer(route, 403, error(reread));
      });
      await page.goto(`/schedule/${APPT}`);
      await page.getByTestId('en-route').click();
      await expect.poll(() => gate.step !== undefined).toBe(true);
      await expect.poll(() => gate.assignment !== undefined).toBe(true);
      gate.assignment?.();
      await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
      await page.getByRole('button', { name: 'Try again' }).click();
      await expect(page.getByTestId('appointment-trade')).toHaveText('Plumbing');
      gate.step?.();
      await expect.poll(() => gate.reading !== undefined).toBe(true);
      // the step refused itself: nothing an earlier reading said stays while the visit is read again
      if (command === 403) expect(await page.locator('main').innerText()).not.toMatch(CARD);
      gate.reading?.();
      await expect(page.locator(`[data-state="${shown}"]`)).toBeVisible();
      expect(await page.locator('main').innerText()).not.toMatch(CARD);
      await page.waitForTimeout(500);
      expect(await page.locator('main').innerText()).not.toMatch(CARD);
      // only the step the account refusal answered is still open
      if (command === 403) expect(await storedIntents(page)).toHaveLength(1);
      else expect(await storedIntents(page)).toBeNull();
    });
  }

  test('the account refused by the assignment after a confirmed cancel: the confirmation stays, the visit does not', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    await mock(page, {
      one: (route) => answer(route, 200, { data: read('SCHEDULED', ALLOW_BOTH) }),
      cancel: (route) => answer(route, 200, { data: { appointment: appointment('CANCELLED') } }),
      assignment: async (route) => {
        await held;
        await answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED'));
      },
    });
    await page.goto(`/schedule/${APPT}`);
    await cancelNow(page);
    await expect(page.locator('[data-state="cancelled"]')).toBeVisible();
    release();
    await expect(page.locator('[data-state="done_not_shown"]')).toContainText(
      'Cancelled. Fixora confirmed it.',
    );
    expect(await page.locator('main').innerText()).not.toMatch(CARD);
  });

  test('the account refused by the times to choose after that step was closed: the visit goes too', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let release: (() => void) | undefined;
    await mock(page, {
      one: (route) => answer(route, 200, { data: read('SCHEDULED', ALLOW_BOTH) }),
    });
    await page.route(`${API_ORIGIN}/api/v1/technician/assignments*`, async (route) => {
      if (route.request().method() === 'OPTIONS') return route.fallback();
      await new Promise<void>((resolve) => (release = resolve));
      return answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED'));
    });
    await page.goto(`/schedule/${APPT}`);
    await expect(page.getByTestId('appointment-trade')).toHaveText('Plumbing');
    await page.getByTestId('reschedule').click();
    await expect.poll(() => release !== undefined).toBe(true);
    await page.getByRole('button', { name: 'Keep the appointment as it is' }).click();
    await expect(page.getByTestId('reschedule')).toBeVisible();
    release?.();
    await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
    expect(await page.locator('main').innerText()).not.toMatch(CARD);
  });

  test('the account refused by a read beside the visit: the assignment, then the times to choose', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let refused = true;
    await mock(page, {
      one: (route) => answer(route, 200, { data: read('SCHEDULED', ALLOW_BOTH) }),
      assignment: (route) =>
        refused
          ? answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED'))
          : answer(route, 200, { data: assignment() }),
    });
    await page.route(`${API_ORIGIN}/api/v1/technician/assignments*`, (route) =>
      answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED')),
    );
    await page.goto(`/schedule/${APPT}`);
    await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
    await expect(page.getByTestId('appointment')).toHaveCount(0);
    refused = false;
    await page.reload();
    await expect(page.getByTestId('appointment-trade')).toHaveText('Plumbing');
    await page.getByTestId('reschedule').click();
    await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
    expect(await page.locator('main').innerText()).not.toMatch(CARD);
  });
});

test.describe('G-OWNER-BIND-1: reschedule and cancel are not retried under another person after a renewal', () => {
  for (const action of ['reschedule', 'cancel'] as const) {
    test(`${action}: the send answers 401 and the renewal lands on another person: exactly one POST`, async ({
      page,
      signInAs,
    }) => {
      await signInAs('homeowner');
      const posts = recordPosts(page);
      let person = '44444444-4444-4444-8444-444444444444';
      const expire: Handler = (route) => {
        person = '45555555-4444-4444-8444-444444444444';
        return answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'));
      };
      await mock(page, {
        memberships: membershipsNaming(() => person),
        one: (route) => answer(route, 200, { data: read('SCHEDULED', ALLOW_BOTH) }),
        ...(action === 'reschedule' ? { reschedule: expire } : { cancel: expire }),
      });
      await page.goto(`/schedule/${APPT}`);
      if (action === 'reschedule') {
        await page.getByTestId('reschedule').click();
        await page.getByLabel('New start').fill('2030-02-01T10:00');
        await page.getByLabel('New end').fill('2030-02-01T12:00');
        await page.getByTestId('send-reschedule').click();
      } else {
        await page.getByTestId('cancel').click();
        await page.getByLabel('Another reason').check();
        await page.getByTestId('send-cancel').click();
      }
      await expect(page.getByTestId(action)).toBeVisible();
      await page.waitForTimeout(1_500);
      expect(posts).toHaveLength(1);
      expect(posts[0]?.path).toBe(`/technician/appointments/${APPT}/${action}`);
      await expect(page.locator('[data-state="unconfirmed"]')).toHaveCount(0);
      await expect(page.locator('[data-state="session_expired"]')).toHaveCount(0);
      expect(await storedIntents(page)).toBeNull();
    });
  }
});

test.describe('the availability editor (OD-W4-11)', () => {
  const held = [{ starts_at: '2030-01-05T15:00:00Z', ends_at: '2030-01-05T19:00:00Z' }];

  test('says plainly that availability is intent and assigns nothing, and shows what the server holds', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await mock(page, { availabilityGet: (route) => answer(route, 200, heldAvailability(4, held)) });
    await page.goto('/availability');
    await expect(page.getByRole('heading', { name: 'Availability', level: 1 })).toBeVisible();
    await expect(page.getByTestId('availability-intent-note')).toContainText(
      'does not assign you a job',
    );
    await expect(page.getByTestId('availability-intent-note')).toContainText(
      'does not create an appointment',
    );
    await expect(page.getByTestId('held-window')).toHaveCount(1);
    await expect(page.getByTestId('held-window')).toContainText(
      'Sat, Jan 5, 9:00 AM to 1:00 PM CST',
    );
    await expect(page.getByLabel('Window 1 starts')).toHaveValue('2030-01-05T09:00');
    await expect(page.getByTestId('save')).toBeDisabled();
    await checkAccessibility();
  });

  test('the account refused by the save of the times: no window stays on the page; "Try again" reads them', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = sentTo(page, '/my-availability');
    await mock(page, {
      availabilityGet: (route) => answer(route, 200, heldAvailability(4, held)),
      availabilitySet: (route) => answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED')),
    });
    await page.goto('/availability');
    await expect(page.getByTestId('held-window')).toHaveCount(1);
    await page.getByLabel('Window 1 ends').fill('2030-01-05T12:00');
    await page.getByTestId('save').click();
    await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
    await expect(page.getByTestId('held-window')).toHaveCount(0);
    await expect(page.getByTestId('save')).toHaveCount(0);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId('held-window')).toHaveCount(1);
    // the refusal was of the account, not of the times: they are kept, and checking is the same save
    await page.getByTestId('check').click();
    await expect.poll(() => posts.length).toBe(2);
    expect(posts[0]?.body).toContain('2030-01-05T18:00');
    expect(posts[1]).toEqual(posts[0]);
  });

  test('every keyboard stop inside a date and time field shows the focus, the calendar button included', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page, { availabilityGet: (route) => answer(route, 200, heldAvailability(4, held)) });
    await page.goto('/availability');
    await expectPickerFocus(page.getByLabel('Window 1 starts'));
    await expectPickerFocus(page.getByLabel('Window 1 ends'));
  });

  test('round-trips: pending until confirmed, key stored first, the complete list at the read version, then the server list', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let saved = false;
    const afterSave = [
      ...held,
      { starts_at: '2030-01-06T15:00:00Z', ends_at: '2030-01-06T19:00:00Z' },
    ];
    await mock(page, {
      availabilityGet: (route) =>
        answer(route, 200, saved ? heldAvailability(5, afterSave) : heldAvailability(4, held)),
      availabilitySet: async (route) => {
        await gate;
        saved = true;
        await answer(route, 200, {
          data: {
            id: TECHNICIAN,
            contractor_id: CONTRACTOR,
            status: 'ACTIVE',
            created_at: '2026-10-28T18:00:00.000Z',
            profile_started_at: '2026-10-30T18:00:00.000Z',
            status_changed_at: '2026-11-02T00:00:00Z',
            version: 5,
            service_profile_approved: true,
          },
        });
      },
    });
    await page.goto('/availability');
    await page.getByTestId('add-window').click();
    await page.getByLabel('Window 2 starts').fill('2030-01-06T09:00');
    await page.getByLabel('Window 2 ends').fill('2030-01-06T13:00');
    await expect(page.getByTestId('save')).toBeEnabled();
    await page.getByTestId('save').click();
    await expect(page.locator('[data-state="sending"]')).toContainText('not confirmed yet');
    await expect(page.getByTestId('live-region')).toContainText('not confirmed yet');
    await expect(page.getByTestId('held-window')).toHaveCount(1); // the server list is unchanged until it answers
    expect(await storedIntents(page)).toHaveLength(1);
    await checkAccessibility();
    release();
    await expect(page.getByTestId('save-notice')).toContainText('Fixora confirmed it');
    await expect(page.getByTestId('held-window')).toHaveCount(2);
    await expect(page.getByTestId('save')).toBeDisabled();
    expect(await storedIntents(page)).toBeNull();
    expect(posts).toHaveLength(1);
    expect(posts[0]?.path).toBe(`/technicians/${TECHNICIAN}/my-availability`);
    expect(JSON.parse(posts[0]?.body ?? '{}')).toEqual({
      expected_version: 4,
      windows: [
        // the window nobody touched goes back exactly as it came
        { starts_at: '2030-01-05T15:00:00Z', ends_at: '2030-01-05T19:00:00Z' },
        { starts_at: '2030-01-06T15:00:00.000Z', ends_at: '2030-01-06T19:00:00.000Z' },
      ],
    });
    expect(posts[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    await checkAccessibility();
  });

  test('the days the clocks change: an hour that is jumped over is refused, an untouched second hour stays the second', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    // 1:30 AM CST on November 3, the second of the two
    const second = { starts_at: '2030-11-03T07:30:00Z', ends_at: '2030-11-03T10:00:00Z' };
    await mock(page, {
      availabilityGet: (route) => answer(route, 200, heldAvailability(4, [second])),
      availabilitySet: (route) => answer(route, 403, error('AUTH_FORBIDDEN')),
    });
    await page.goto('/availability');
    await expect(page.getByTestId('device-zone')).toHaveText('Central Time (America/Indiana/Knox)');
    await expect(page.getByTestId('held-window')).toContainText(
      'Sun, Nov 3, 1:30 AM to 4:00 AM CST',
    );
    const start1 = page.getByLabel('Window 1 starts');
    await expect(start1).toHaveValue('2030-11-03T01:30');
    await expect(start1).toHaveAccessibleDescription(
      /comes twice.*This is Sun, Nov 3, 1:30 AM CST/,
    );
    await page.getByTestId('add-window').click();
    const start2 = page.getByLabel('Window 2 starts');
    await start2.fill('2030-03-10T02:30');
    await page.getByLabel('Window 2 ends').fill('2030-03-10T05:00');
    await expect(start2).toHaveAccessibleDescription(
      'This time does not exist: the clocks go forward.',
    );
    await checkAccessibility();
    await page.getByTestId('save').click();
    await expect(page.getByTestId('save-notice')).toContainText(
      'This time does not exist: the clocks go forward. Check window 2.',
    );
    expect(posts).toEqual([]);
    await start2.fill('2030-03-10T03:30');
    await expect(start2).toHaveAccessibleDescription('');
    await page.getByTestId('save').click();
    await expect(page.getByTestId('save-notice')).toContainText('did not allow this');
    expect(JSON.parse(posts[0]?.body ?? '{}')).toEqual({
      expected_version: 4,
      windows: [
        second,
        { starts_at: '2030-03-10T08:30:00.000Z', ends_at: '2030-03-10T10:00:00.000Z' },
      ],
    });
  });

  test.describe('a device that travels', () => {
    // the test sets the zone itself, more than once
    test.use({ timezoneId: undefined });
    test('the device changes its zone while the form is open: the form follows, and nothing is sent that it did not show', async ({
      page,
      signInAs,
    }) => {
      await signInAs('homeowner');
      const posts = recordPosts(page);
      await mock(page, {
        availabilityGet: (route) => answer(route, 200, heldAvailability(4, held)),
        availabilitySet: (route) => answer(route, 403, error('AUTH_FORBIDDEN')),
      });
      const cdp = await page.context().newCDPSession(page);
      const travel = (timezoneId: string) =>
        cdp.send('Emulation.setTimezoneOverride', { timezoneId });
      await travel('America/Indiana/Knox');
      await page.goto('/availability');
      await expect(page.getByLabel('Window 1 starts')).toHaveValue('2030-01-05T09:00');
      await page.getByLabel('Window 1 ends').fill('2030-01-05T14:30');
      // back on the page in another zone: the form follows, and the person stays in their field
      await travel('America/New_York');
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(page.getByTestId('device-zone')).toHaveText('Eastern Time (America/New_York)');
      await expect(page.getByTestId('zone-moved')).toContainText('Check the ones you typed');
      await expect(page.getByLabel('Window 1 starts')).toHaveValue('2030-01-05T10:00');
      await expect(page.getByLabel('Window 1 ends')).toHaveValue('2030-01-05T14:30');
      await expect(page.getByLabel('Window 1 ends')).toBeFocused();
      // and where the page did not notice before the save
      await travel('America/Denver');
      await page.getByTestId('save').click();
      await expect(page.getByTestId('save-notice')).toContainText('nothing was sent');
      expect(posts).toEqual([]);
      await expect(page.getByTestId('device-zone')).toHaveText('Mountain Time (America/Denver)');
      await expect(page.getByTestId('zone-moved')).toContainText('Check the ones you typed');
      await expect(page.getByLabel('Window 1 starts')).toHaveValue('2030-01-05T08:00');
      await expect(page.getByLabel('Window 1 ends')).toHaveValue('2030-01-05T14:30');
      await page.getByTestId('save').click();
      await expect(page.getByTestId('save-notice')).toContainText('did not allow this');
      expect(JSON.parse(posts[0]?.body ?? '{}')).toEqual({
        expected_version: 4,
        windows: [{ starts_at: '2030-01-05T15:00:00Z', ends_at: '2030-01-05T21:30:00.000Z' }],
      });
    });

    test('the device changes its zone while a save is not confirmed, and the save is forgotten in another tab: the form shows the instants that were sent', async ({
      page,
      signInAs,
    }) => {
      await signInAs('homeowner');
      const posts = recordPosts(page);
      await mock(page, { availabilitySet: (route) => route.abort('failed') });
      const cdp = await page.context().newCDPSession(page);
      const travel = (timezoneId: string) =>
        cdp.send('Emulation.setTimezoneOverride', { timezoneId });
      await travel('America/Indiana/Knox');
      await page.goto('/availability');
      await page.getByTestId('add-window').click();
      await page.getByLabel('Window 1 starts').fill('2030-01-06T09:00');
      await page.getByLabel('Window 1 ends').fill('2030-01-06T13:00');
      await page.getByTestId('save').click();
      await expect(page.locator('[data-state="unconfirmed"]')).toBeVisible();
      const windows = [
        { starts_at: '2030-01-06T15:00:00.000Z', ends_at: '2030-01-06T19:00:00.000Z' },
      ];
      expect(JSON.parse(posts[0]?.body ?? '{}')).toMatchObject({ windows });
      await travel('America/New_York');
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await anotherTab(page, INTENTS_KEY, 'forgot');
      const before = posts.length;
      await page.getByTestId('check').click();
      await expect(page.getByTestId('device-zone')).toHaveText('Eastern Time (America/New_York)');
      await expect(page.getByLabel('Window 1 starts')).toHaveValue('2030-01-06T10:00');
      await expect(page.getByLabel('Window 1 ends')).toHaveValue('2030-01-06T14:00');
      expect(posts).toHaveLength(before);
      await page.getByTestId('save').click();
      await expect.poll(() => posts.length).toBeGreaterThan(before);
      expect(JSON.parse(posts[before]?.body ?? '{}')).toMatchObject({ windows });
    });
  });

  for (const unknown of [undefined, 'Etc/Unknown']) {
    test(`a browser that cannot tell its zone (${String(unknown)}): the screens stand, in UTC and named so`, async ({
      page,
      signInAs,
    }) => {
      await signInAs('homeowner');
      await page.addInitScript((zone) => {
        const real = new Intl.DateTimeFormat().resolvedOptions();
        Object.defineProperty(Intl.DateTimeFormat.prototype, 'resolvedOptions', {
          value: () => ({ ...real, timeZone: zone }),
        });
      }, unknown);
      await mock(page, {
        one: (route) => answer(route, 200, { data: read('SCHEDULED', ALLOW_BOTH) }),
        availabilityGet: (route) => answer(route, 200, heldAvailability(4, held)),
      });
      await page.goto('/availability');
      await expect(page.getByTestId('device-zone')).toHaveText('UTC');
      await expect(page.getByTestId('held-window')).toContainText(
        'Sat, Jan 5, 3:00 PM to 7:00 PM UTC',
      );
      await expect(page.getByLabel('Window 1 starts')).toHaveValue('2030-01-05T15:00');
      await page.goto(`/schedule/${APPT}`);
      await expect(page.getByTestId('appointment-window')).toContainText(
        'Sat, Jan 5, 3:00 PM to 5:00 PM UTC',
      );
    });
  }

  test('a lost response is not final; the check resends the SAME key and body', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    let calls = 0;
    await mock(page, {
      availabilitySet: async (route) => {
        calls += 1;
        if (calls <= 3) return route.abort('failed');
        return answer(route, 200, {
          data: {
            id: TECHNICIAN,
            contractor_id: CONTRACTOR,
            status: 'ACTIVE',
            created_at: '2026-10-28T18:00:00.000Z',
            profile_started_at: '2026-10-30T18:00:00.000Z',
            status_changed_at: '2026-11-02T00:00:00Z',
            version: 5,
            service_profile_approved: true,
          },
        });
      },
    });
    await page.goto('/availability');
    await page.getByTestId('add-window').click();
    await page.getByLabel('Window 1 starts').fill('2030-01-06T09:00');
    await page.getByLabel('Window 1 ends').fill('2030-01-06T13:00');
    await page.getByTestId('save').click();
    await expect(page.locator('[data-state="unconfirmed"]')).toContainText('It is not final');
    await expect(page.getByTestId('save-notice')).toHaveCount(0);
    expect(await storedIntents(page)).toHaveLength(1);
    await page.getByTestId('check').click();
    await expect(page.getByTestId('save-notice')).toContainText('Fixora confirmed it');
    expect(new Set(posts.map((p) => p.key)).size).toBe(1);
    expect(new Set(posts.map((p) => p.body)).size).toBe(1);
    expect(posts.length).toBeGreaterThanOrEqual(4);
  });

  test('availability: another tab forgot this send, or sent something else in its place: the old screen sends and removes nothing', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const sent = recordPosts(page);
    await mock(page, { availabilitySet: (route) => route.abort('failed') });
    await page.goto('/availability');
    await page.getByTestId('add-window').click();
    await page.getByLabel('Window 1 starts').fill('2030-01-06T09:00');
    await page.getByLabel('Window 1 ends').fill('2030-01-06T13:00');
    await page.getByTestId('save').click();
    await expectOldScreenHarmless({
      page,
      storageKey: INTENTS_KEY,
      sent,
      shown: page.locator('[data-state="unconfirmed"]'),
      check: page.getByTestId('check'),
    });
    // what was typed is not lost with the forgotten send: it is back in the editor, not saved
    await expect(page.getByLabel('Window 1 starts')).toHaveValue('2030-01-06T09:00');
    await expect(page.getByLabel('Window 1 ends')).toHaveValue('2030-01-06T13:00');
  });

  test('a half-filled row is not sent; a refusal reads neutrally and keeps what was typed; a conflict loads the server list', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    let mode: 'forbidden' | 'conflict' = 'forbidden';
    await mock(page, {
      availabilityGet: (route) =>
        answer(
          route,
          200,
          heldAvailability(mode === 'conflict' ? 9 : 4, mode === 'conflict' ? held : []),
        ),
      availabilitySet: (route) =>
        mode === 'forbidden'
          ? answer(route, 403, error('AUTH_FORBIDDEN'))
          : answer(route, 409, error('VERSION_CONFLICT')),
    });
    await page.goto('/availability');
    await page.getByTestId('add-window').click();
    await page.getByLabel('Window 1 starts').fill('2030-01-06T09:00');
    await page.getByTestId('save').click();
    await expect(page.getByTestId('save-notice')).toContainText('Enter a real start and end');
    expect(posts).toEqual([]);
    await page.getByLabel('Window 1 ends').fill('2030-01-06T13:00');
    await page.getByTestId('save').click();
    const refused = page.getByTestId('save-notice');
    await expect(refused).toContainText('did not allow this');
    expect(await refused.innerText()).not.toMatch(/because|eligible|suspend/i);
    await expect(page.getByLabel('Window 1 ends')).toHaveValue('2030-01-06T13:00');
    await checkAccessibility();
    mode = 'conflict';
    await page.getByTestId('save').click();
    await expect(page.getByTestId('save-notice')).toContainText('changed somewhere else');
    await expect(page.getByTestId('held-window')).toHaveCount(1);
    await expect(page.getByLabel('Window 1 starts')).toHaveValue('2030-01-05T09:00');
    expect(await storedIntents(page)).toBeNull();
  });

  test('G-OWNER-BIND-1: the save answers 401 and the renewal lands on another person: the retry is NOT sent (one POST)', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    let person = '44444444-4444-4444-8444-444444444444';
    await mock(page, {
      memberships: (route) =>
        answer(route, 200, {
          data: {
            user_id: person,
            memberships: [
              {
                organization_membership_id: '55555555-5555-4555-8555-555555555555',
                organization_id: CONTRACTOR,
                started_at: '2026-11-01T00:00:00Z',
                role_keys: ['opaque'],
              },
            ],
          },
        }),
      availabilityGet: (route) => answer(route, 200, heldAvailability(4, held)),
      availabilitySet: (route) => {
        person = '45555555-4444-4444-8444-444444444444';
        return answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'));
      },
    });
    await page.goto('/availability');
    await page.getByTestId('add-window').click();
    await page.getByLabel('Window 2 starts').fill('2030-01-06T09:00');
    await page.getByLabel('Window 2 ends').fill('2030-01-06T13:00');
    await page.getByTestId('save').click();
    await expect(page.getByTestId('held-window')).toHaveCount(1);
    await page.waitForTimeout(1_500);
    expect(posts).toHaveLength(1);
    await expect(page.locator('[data-state="unconfirmed"]')).toHaveCount(0);
    await expect(page.getByTestId('save-notice')).toHaveCount(0);
    // the dropped retry is not an expiry: the renewed session stays signed in, no sign-in prompt
    await expect(page.locator('[data-state="session_expired"]')).toHaveCount(0);
    expect(await storedIntents(page)).toBeNull();
  });

  test('an outage reading the availability is a retryable error, never an empty list', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let calls = 0;
    await mock(page, {
      availabilityGet: (route) => {
        calls += 1;
        return calls === 1
          ? answer(route, 503, error('DATABASE_UNAVAILABLE'))
          : answer(route, 200, heldAvailability(4, held));
      },
    });
    await page.goto('/availability');
    await expect(page.locator('[data-state="unavailable"]')).toBeVisible();
    await expect(page.getByTestId('held-empty')).toHaveCount(0);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId('held-window')).toHaveCount(1);
  });
});

test('responsive: a narrow screen has no horizontal scroll on the three screens', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await mock(page, {
    list: (route) =>
      answer(route, 200, { data: { appointments: [read('SCHEDULED', ALLOW_BOTH)] } }),
    one: (route) => answer(route, 200, { data: read('SCHEDULED', ALLOW_BOTH) }),
  });
  await page.setViewportSize({ width: 320, height: 640 });
  for (const path of ['/schedule', `/schedule/${APPT}`, '/availability']) {
    await page.goto(path);
    await expect(page.locator('main h1')).toBeVisible();
    await page.waitForLoadState('networkidle');
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, path).toBeLessThanOrEqual(0);
  }
});

test.describe('G-CMD-RETRY-PERSON-1: a send is never retried under another person (FIX-TECH-CMD-RETRY-PERSON)', () => {
  test('the availability save answers 503 with a wait, then A signs out and B signs in during it: exactly ONE save POST, no page error, nothing of A kept', async ({
    page,
    signInAs,
  }) => {
    const errors = pageErrors(page);
    await signInAs('homeowner');
    const posts = recordPosts(page);
    const held = [{ starts_at: '2030-01-05T15:00:00Z', ends_at: '2030-01-05T19:00:00Z' }];
    await mock(page, {
      availabilityGet: (route) => answer(route, 200, heldAvailability(4, held)),
      availabilitySet: (route) => unavailableWithWait(route, TECHNICIAN_WEB_ORIGIN),
    });
    await page.goto('/availability');
    await page.getByTestId('add-window').click();
    await page.getByLabel('Window 2 starts').fill('2030-01-06T09:00');
    await page.getByLabel('Window 2 ends').fill('2030-01-06T13:00');
    await page.getByTestId('save').click();
    await expect.poll(() => posts.length).toBe(1);
    const startedAt = Date.now();
    await signOutThenSignInB(page);
    await pastTheWait(page, startedAt);
    expect(posts.filter((p) => p.path.includes('availability'))).toHaveLength(1);
    expect(errors).toEqual([]);
    expect(await storedIntents(page)).toBeNull();
    await expect(page.getByTestId('save-notice')).toHaveCount(0);
  });
});
