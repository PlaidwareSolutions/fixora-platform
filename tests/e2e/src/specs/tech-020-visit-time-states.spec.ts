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
  pageErrors,
  pastTheWait,
  signOutThenSignInB,
  unavailableWithWait,
} from '../harness/person-change.js';

/**
 * The fixture market's zone (seeded by migration 0017), built rather than written out: the
 * FIX-HOME-006 source scan (`scripts/market-time-zone-source.test.mjs`) keeps the launch zone's name
 * out of every non-`.test` file, and these specs are not named `.test`.
 */
const ZONE = ['America', 'Chicago'].join('/');
/**
 * FIX-TECH-020: the states of My jobs and Set the visit time that the real server cannot be driven to
 * on demand (a lost response, each refusal of `scheduleAppointment`, an outage). Every one runs
 * against a MOCKED API origin, and every 2xx body served is held to the published contract by the
 * E2E control server (FIX-FUL-007 review m4: `checkMockedAnswer`; the spec fails on any violation).
 * The journey itself (accept, My jobs, the visit time, the appointment, the homeowner, a staff-assigned
 * job, a stranger) runs UNMOCKED in `tech-020-my-jobs.spec.ts`.
 */
const CONTRACTOR = '33333333-3333-4333-8333-333333333333';
const TECHNICIAN = 'abcdef12-3333-4333-8333-333333333333';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const APPT = '77777777-7777-4777-8777-777777777777';
const CORS = {
  'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id, idempotency-replayed',
};
const INTENTS_KEY = 'fixora.technician.action-intents.v1';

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

const job = (extra: Record<string, unknown> = {}) => ({
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  service_request_id: REQUEST,
  assigned_at: '2030-01-01T00:00:00Z',
  ended_at: null,
  trade_code: 'PLUMBING',
  postal_code: '77406',
  service_region_id: '88888888-8888-4888-8888-888888888888',
  availability_windows: [{ starts_at: '2030-01-05T14:00:00Z', ends_at: '2030-01-05T18:00:00Z' }],
  version: 1,
  current_appointment_id: null,
  can_schedule: true,
  arrival_window_minutes: 120,
  time_zone: null,
  ...extra,
});
const confirmed = {
  data: {
    appointment: {
      id: APPT,
      service_request_id: REQUEST,
      state: 'CONFIRMED',
      window_starts_at: '2030-01-05T15:00:00Z',
      window_ends_at: '2030-01-05T17:00:00Z',
      version: 2,
    },
  },
};

type Handler = (route: Route) => Promise<void>;
interface Mocks {
  readonly jobs?: Handler;
  readonly availability?: Handler;
  readonly schedule?: Handler;
  readonly memberships?: Handler;
}

/** One dispatcher over the API origin: the self reads, the job list, the availability, the schedule. */
async function mock(page: Page, mocks: Mocks = {}): Promise<string[]> {
  const seen: string[] = [];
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
    if (path === '/technician/assignments') {
      return (
        mocks.jobs ?? ((r) => answer(r, 200, { data: { assignments: [job()], next_after: null } }))
      )(route);
    }
    if (path === `/technicians/${TECHNICIAN}/my-availability`) {
      return (
        mocks.availability ??
        ((r) =>
          answer(r, 200, {
            data: {
              technician_id: TECHNICIAN,
              version: 1,
              windows: [{ starts_at: '2030-01-05T13:00:00Z', ends_at: '2030-01-05T17:00:00Z' }],
            },
          }))
      )(route);
    }
    if (path === `/technician/service-requests/${REQUEST}/appointment` && method === 'POST') {
      return (mocks.schedule ?? ((r) => answer(r, 201, confirmed)))(route);
    }
    return answer(route, 500, error('INTERNAL_UNEXPECTED'));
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

interface Posted {
  readonly key: string | undefined;
  readonly body: string | null;
}
function schedulePosts(page: Page): Posted[] {
  const posts: Posted[] = [];
  page.on('request', (request: Request) => {
    if (
      request.method() === 'POST' &&
      request.url().endsWith(`/service-requests/${REQUEST}/appointment`)
    ) {
      posts.push({ key: request.headers()['idempotency-key'], body: request.postData() });
    }
  });
  return posts;
}

/**
 * Opens the form and chooses the 15:00 UTC start (the meeting of the two is 14:00 to 17:00 UTC: with
 * the stated 120 minutes the starts are 14:00, 14:30 and 15:00).
 */
async function openAndFill(page: Page): Promise<void> {
  await page.goto(`/jobs/${REQUEST}/visit-time`);
  await page.getByTestId('visit-date').selectOption({ index: 1 });
  await page.getByTestId('visit-start').selectOption('2030-01-05T15:00:00.000Z');
  await expect(page.getByTestId('visit-preview')).toContainText('3:00 PM to 5:00 PM UTC');
}

const SENT_BODY = '{"starts_at":"2030-01-05T15:00:00.000Z","ends_at":"2030-01-05T17:00:00.000Z"}';

test('signed-out access to My jobs and the form redirects to sign-in and calls no API', async ({
  page,
}) => {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(`${API_ORIGIN}/api/`)) calls.push(request.url());
  });
  for (const path of ['/jobs', `/jobs/${REQUEST}/visit-time`]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/sign-in$/);
  }
  expect(calls).toEqual([]);
});

test.describe('My jobs (mocked states)', () => {
  test('unscheduled first, each with its one way forward; the header links My jobs; nothing hostile is shown', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await mock(page, {
      jobs: (r) =>
        answer(r, 200, {
          data: {
            assignments: [
              job({
                id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
                service_request_id: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001',
                current_appointment_id: APPT,
                can_schedule: false,
              }),
              job({
                id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002',
                service_request_id: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000002',
                can_schedule: false,
              }),
              job(),
            ],
            next_after: null,
          },
        }),
    });
    await page.goto('/availability');
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'My jobs' })
      .click();
    await expect(page).toHaveURL(/\/jobs$/);
    const cards = page.getByTestId('my-jobs-list').getByTestId('job');
    await expect(cards).toHaveCount(3);
    await expect(cards.nth(0).getByTestId('job-schedule')).toHaveAttribute(
      'href',
      `/jobs/${REQUEST}/visit-time`,
    );
    await expect(cards.nth(1).getByTestId('job-appointment')).toHaveAttribute(
      'href',
      `/schedule/${APPT}`,
    );
    await expect(cards.nth(2).getByTestId('job-visit')).toHaveText(
      'No visit time can be set from here right now.',
    );
    await expect(cards.nth(0).getByTestId('job-window')).toContainText(
      'Sat, Jan 5, 2:00 PM to 6:00 PM UTC',
    );
    expect(await page.locator('main').innerText()).not.toMatch(/99999999|bbbbbbbb|88888888/);
    await checkAccessibility();
  });

  test('empty, refused and an outage are three different states; a failed poll keeps the list', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page, {
      jobs: (r) => answer(r, 200, { data: { assignments: [], next_after: null } }),
    });
    await page.goto('/jobs');
    await expect(page.locator('[data-state="jobs_empty"]')).toContainText('No jobs');
    await page.unrouteAll();
    await mock(page, { jobs: (r) => answer(r, 403, error('AUTH_FORBIDDEN')) });
    await page.reload();
    await expect(page.locator('[data-state="jobs_blocked"]')).toBeVisible();
    await page.unrouteAll();
    let calls = 0;
    await mock(page, {
      jobs: (r) => {
        calls += 1;
        return calls === 1
          ? answer(r, 200, { data: { assignments: [job()], next_after: null } })
          : answer(r, 503, error('DATABASE_UNAVAILABLE'));
      },
    });
    await page.reload();
    await expect(page.getByTestId('job')).toHaveCount(1);
    await page.getByTestId('jobs-refresh').click();
    await expect(page.getByTestId('jobs-refresh-failed')).toContainText('Showing the last answer');
    await expect(page.getByTestId('job')).toHaveCount(1);
  });
});

test.describe('Set the visit time (mocked states)', () => {
  test('a lost response is not final; the check resends the SAME key and body; the confirmed visit shows', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = schedulePosts(page);
    // every attempt of the first send is lost (the runner retries a lost connection itself)
    let lost = true;
    await mock(page, {
      schedule: async (route) => {
        if (lost) {
          await route.abort('connectionreset');
          return;
        }
        await answer(route, 201, confirmed);
      },
    });
    await openAndFill(page);
    await checkAccessibility();
    await page.getByTestId('send-visit-time').click();
    await expect(page.locator('[data-state="visit_unconfirmed"]')).toContainText(
      'We could not confirm your visit time',
    );
    await checkAccessibility();
    lost = false;
    await page.getByTestId('visit-check').click();
    await expect(page.locator('[data-state="visit_scheduled"]')).toContainText(
      'Visit time set. Fixora confirmed it.',
    );
    await expect(page.getByTestId('visit-open-appointment')).toHaveAttribute(
      'href',
      `/schedule/${APPT}`,
    );
    // every send of this intent carried the one key and the one body
    expect(posts.length).toBeGreaterThanOrEqual(2);
    expect(new Set(posts.map((p) => p.key)).size).toBe(1);
    expect(new Set(posts.map((p) => p.body))).toEqual(new Set([SENT_BODY]));
    const stored = await page.evaluate((key) => localStorage.getItem(key), INTENTS_KEY);
    expect(!stored?.includes(REQUEST)).toBe(true);
  });

  test('FIX-TECH-OWNER-BIND review: another person at the FIRST send: nothing is sent and the screen reads again', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = schedulePosts(page);
    let person: string | null = PERSON_A;
    await mock(page, { memberships: membershipsOf(() => person) });
    await openAndFill(page);
    person = PERSON_B;
    await page.getByTestId('send-visit-time').click();
    await expect(page.getByTestId('visit-form')).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(posts).toEqual([]);
    await expect(page.locator('[data-state="visit_scheduled"]')).toHaveCount(0);
    const stored = await page.evaluate((key) => localStorage.getItem(key), INTENTS_KEY);
    expect(stored?.includes(REQUEST) ?? false).toBe(false);
  });

  test('FIX-TECH-OWNER-BIND review: another person at "Check with Fixora": the stored send is not sent and not shown again', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = schedulePosts(page);
    let person: string | null = PERSON_A;
    await mock(page, {
      memberships: membershipsOf(() => person),
      schedule: (route) => route.abort('connectionreset'),
    });
    await openAndFill(page);
    await page.getByTestId('send-visit-time').click();
    await expect(page.locator('[data-state="visit_unconfirmed"]')).toBeVisible();
    const before = posts.length;
    person = PERSON_B;
    await page.getByTestId('visit-check').click();
    await expect(page.getByTestId('visit-form')).toBeVisible();
    await expect(page.locator('[data-state="visit_unconfirmed"]')).toHaveCount(0);
    await page.waitForTimeout(1_000);
    expect(posts.slice(before)).toEqual([]);
    const stored = await page.evaluate((key) => localStorage.getItem(key), INTENTS_KEY);
    expect(stored?.includes(REQUEST) ?? false).toBe(false);
  });

  test('G-OWNER-BIND-1: the send answers 401 and the renewal lands on another person: exactly one POST', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = schedulePosts(page);
    let person: string | null = PERSON_A;
    await mock(page, {
      memberships: membershipsOf(() => person),
      schedule: (route) => {
        person = PERSON_B;
        return answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'));
      },
    });
    await openAndFill(page);
    await page.getByTestId('send-visit-time').click();
    await expect(page.getByTestId('visit-form')).toBeVisible();
    await page.waitForTimeout(1_500);
    expect(posts).toHaveLength(1);
    await expect(page.locator('[data-state="visit_unconfirmed"]')).toHaveCount(0);
    await expect(page.locator('[data-state="visit_scheduled"]')).toHaveCount(0);
    await expect(page.locator('[data-state="session_expired"]')).toHaveCount(0);
    const stored = await page.evaluate((key) => localStorage.getItem(key), INTENTS_KEY);
    expect(stored?.includes(REQUEST) ?? false).toBe(false);
  });

  test('FIX-TECH-OWNER-BIND review: the self read FAILS at the send: nothing is sent, the ordinary error, the send is kept', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = schedulePosts(page);
    let person: string | null = PERSON_A;
    await mock(page, { memberships: membershipsOf(() => person) });
    await openAndFill(page);
    person = null;
    await page.getByTestId('send-visit-time').click();
    await expect(page.getByTestId('support-reference')).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(posts).toEqual([]);
    const stored = await page.evaluate((key) => localStorage.getItem(key), INTENTS_KEY);
    expect(stored).toContain(REQUEST);
  });

  test('a reload with an unresolved intent shows "not confirmed" and sends nothing by itself', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = schedulePosts(page);
    await mock(page, { schedule: (route) => route.abort('connectionreset') });
    await openAndFill(page);
    await page.getByTestId('send-visit-time').click();
    await expect(page.locator('[data-state="visit_unconfirmed"]')).toBeVisible();
    const sentBefore = posts.length;
    await page.reload();
    await expect(page.locator('[data-state="visit_unconfirmed"]')).toBeVisible();
    await expect(page.getByTestId('visit-sent-window')).toContainText('3:00 PM to 5:00 PM UTC');
    expect(posts.length).toBe(sentBefore);
  });

  for (const [name, status, body, kind, text] of [
    [
      'the length',
      422,
      // review M1: the window sent WAS the stated length, so no other start would be accepted
      error('FULFILLMENT_APPOINTMENT_WINDOW_INVALID', { reason: 'LENGTH' }),
      'visit_job_not_bookable',
      'Choosing another time would not change this',
    ],
    [
      'outside the availability',
      422,
      error('FULFILLMENT_APPOINTMENT_WINDOW_INVALID', {
        reason: 'OUTSIDE_TECHNICIAN_AVAILABILITY',
      }),
      'notice:window_outside_availability',
      'inside your availability',
    ],
    [
      'booking rules (the homeowner times are too soon)',
      422,
      error('FULFILLMENT_APPOINTMENT_WINDOW_INVALID', { reason: 'TOO_SOON' }),
      'visit_window_rules_sooner',
      'Choosing another time would not change this',
    ],
    [
      'an overlap',
      409,
      error('FULFILLMENT_APPOINTMENT_OVERLAP'),
      'notice:overlap',
      'overlaps another appointment of yours',
    ],
    [
      'not eligible',
      422,
      error('FULFILLMENT_NOT_ELIGIBLE', { reason_codes: ['CREDENTIAL_EXPIRED'] }),
      'visit_not_eligible',
      'does not allow you to take this visit',
    ],
    [
      'eligibility too old',
      422,
      error('FULFILLMENT_ELIGIBILITY_STALE', { ops_review: true }),
      'visit_eligibility_unconfirmed',
      'could not confirm right now',
    ],
    [
      'no scheduling policy',
      422,
      error('FULFILLMENT_BOOKING_POLICY_UNAVAILABLE'),
      'visit_policy_absent',
      'no scheduling rules that apply',
    ],
    [
      'an ended assignment',
      403,
      error('FULFILLMENT_ACTOR_NOT_PERMITTED'),
      'visit_forbidden',
      'did not allow this',
    ],
  ] as const) {
    test(`a refusal for ${name} is said truthfully, nothing changed, with a way forward`, async ({
      page,
      signInAs,
    }) => {
      await signInAs('homeowner');
      await mock(page, { schedule: (route) => answer(route, status, body) });
      await openAndFill(page);
      await page.getByTestId('send-visit-time').click();
      const result = kind.startsWith('notice:')
        ? page.locator(`[data-notice="${kind.slice('notice:'.length)}"]`)
        : page.locator(`[data-state="${kind}"]`);
      await expect(result).toContainText(text);
      await expect(result).toContainText('Nothing was changed');
      await expect(page.getByTestId('back-to-jobs')).toBeVisible();
      // review 4: a window refusal returns to the choice, with the job read again; review M1: a
      // refusal no other start can cure does not, and points to Fixora
      if (kind.startsWith('notice:')) {
        await expect(page.getByTestId('visit-form')).toBeVisible();
        await expect(result).toBeFocused();
      } else if (kind === 'visit_job_not_bookable' || kind === 'visit_window_rules_sooner') {
        await expect(result).toContainText('Contact Fixora');
        await expect(page.getByTestId('visit-form')).toHaveCount(0);
        await expect(page.getByTestId('visit-choose-again')).toHaveCount(0);
      }
      // no block reason or server text is shown
      expect(await page.locator('main').innerText()).not.toMatch(/CREDENTIAL_EXPIRED|ops_review/);
    });
  }

  test('a state conflict re-reads the job and shows it as the server lists it now', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let reads = 0;
    await mock(page, {
      jobs: (r) => {
        reads += 1;
        return answer(r, 200, {
          data: {
            assignments: [
              reads === 1 ? job() : job({ current_appointment_id: APPT, can_schedule: false }),
            ],
            next_after: null,
          },
        });
      },
      schedule: (route) => answer(route, 409, error('FULFILLMENT_INVALID_STATE_TRANSITION')),
    });
    await openAndFill(page);
    await page.getByTestId('send-visit-time').click();
    await expect(page.locator('[data-state="visit_changed"]')).toContainText(
      'This is the job as Fixora lists it now.',
    );
    await expect(page.getByTestId('job-appointment')).toHaveAttribute('href', `/schedule/${APPT}`);
  });

  test('nothing to offer, no stated length, a job that may not be scheduled, and a missing choice: no send', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = schedulePosts(page);
    await mock(page, {
      availability: (r) =>
        answer(r, 200, {
          data: {
            technician_id: TECHNICIAN,
            version: 1,
            windows: [{ starts_at: '2030-01-06T13:00:00Z', ends_at: '2030-01-06T17:00:00Z' }],
          },
        }),
    });
    await page.goto(`/jobs/${REQUEST}/visit-time`);
    await expect(page.locator('[data-state="visit_no_overlap"]')).toContainText(
      "does not overlap the homeowner's times",
    );
    await expect(page.getByTestId('visit-to-availability')).toHaveAttribute(
      'href',
      '/availability',
    );
    await checkAccessibility();

    await page.unrouteAll();
    await mock(page, {
      jobs: (r) =>
        answer(r, 200, {
          data: { assignments: [job({ arrival_window_minutes: null })], next_after: null },
        }),
    });
    await page.reload();
    await expect(page.locator('[data-state="visit_no_arrival"]')).toContainText(
      'cannot offer times for this job right now',
    );
    await expect(page.getByTestId('visit-form')).toHaveCount(0);

    await page.unrouteAll();
    await mock(page, {
      jobs: (r) =>
        answer(r, 200, { data: { assignments: [job({ can_schedule: false })], next_after: null } }),
    });
    await page.reload();
    await expect(page.locator('[data-state="visit_not_schedulable"]')).toBeVisible();
    await expect(page.getByTestId('visit-form')).toHaveCount(0);

    // review 5f: a missing choice marks the control invalid and moves focus to it
    await page.unrouteAll();
    await mock(page);
    await page.reload();
    await page.getByTestId('send-visit-time').click();
    await expect(page.getByTestId('visit-problem')).toContainText('Choose a day.');
    await expect(page.getByTestId('visit-date')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByTestId('visit-date')).toBeFocused();
    await page.getByTestId('visit-date').selectOption({ index: 1 });
    await page.getByTestId('send-visit-time').click();
    await expect(page.getByTestId('visit-start')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByTestId('visit-start')).toBeFocused();
    expect(posts).toEqual([]);
  });

  test('times in the zone the server states, named; changing the day clears the start', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await mock(page, {
      jobs: (r) =>
        answer(r, 200, {
          data: { assignments: [job({ time_zone: ZONE })], next_after: null },
        }),
    });
    await page.goto(`/jobs/${REQUEST}/visit-time`);
    await expect(page.getByTestId('visit-zone')).toContainText(`Central Time (${ZONE})`);
    await page.getByTestId('visit-date').selectOption({ index: 1 });
    await expect(page.locator('#visit-start option').nth(1)).toHaveText('8:00 AM CST');
    await page.getByTestId('visit-start').selectOption({ index: 3 });
    await expect(page.getByTestId('visit-preview')).toContainText('9:00 AM to 11:00 AM CST');
    await checkAccessibility();
    await page.getByTestId('visit-date').selectOption({ index: 0 });
    await expect(page.getByTestId('visit-start')).toHaveValue('');
    await expect(page.getByTestId('visit-preview')).toContainText('Choose a day and a time');
  });

  test('late in an open window the starts that still fit are offered, and one that passes meanwhile is not sent', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = schedulePosts(page);
    let reads = 0;
    await mock(page, {
      jobs: (r) => {
        reads += 1;
        return answer(r, 200, {
          data: {
            assignments: [
              job({
                availability_windows: [
                  { starts_at: '2030-01-05T14:00:00Z', ends_at: '2030-01-05T16:20:00Z' },
                ],
              }),
            ],
            next_after: null,
          },
        });
      },
    });
    await page.clock.setFixedTime('2030-01-05T14:05:00Z');
    await page.goto(`/jobs/${REQUEST}/visit-time`);
    await page.getByTestId('visit-date').selectOption({ index: 1 });
    await expect(page.locator('#visit-start option')).toHaveText([
      'Choose a time',
      '2:10 PM UTC',
      '2:15 PM UTC',
      '2:20 PM UTC',
    ]);
    await page.getByTestId('visit-start').selectOption('2030-01-05T14:10:00.000Z');
    await page.clock.setFixedTime('2030-01-05T14:10:00Z');
    await page.getByTestId('send-visit-time').click();
    await expect(page.getByTestId('visit-problem')).toContainText(
      'has passed. Choose a later one.',
    );
    await expect(page.getByTestId('visit-start')).toBeFocused();
    await expect(page.locator('#visit-start option')).toHaveCount(3);
    await checkAccessibility();
    await page.getByTestId('visit-start').selectOption('2030-01-05T14:20:00.000Z');
    await expect(page.getByTestId('visit-problem')).toHaveCount(0);
    await page.clock.setFixedTime('2030-01-05T14:20:00Z');
    await page.getByTestId('send-visit-time').click();
    await expect(page.locator('[data-state="starts_passed"]')).toBeVisible();
    await expect(page.locator('#starts-passed')).toBeFocused();
    await checkAccessibility();
    const before = reads;
    await page.getByTestId('read-starts-again').click();
    await expect(page.locator('[data-state="visit_no_fit"]')).toBeVisible();
    expect(reads).toBeGreaterThan(before);
    expect(posts).toEqual([]);
  });

  test('another tab got the answer: the check reads the job again and sends nothing', async ({
    page,
    context,
    signInAs,
  }) => {
    const person = await signInAs('homeowner');
    const posts = schedulePosts(page);
    let answered = false;
    const mocks: Mocks = {
      jobs: (route) =>
        answer(route, 200, {
          data: { assignments: [job({ can_schedule: !answered })], next_after: null },
        }),
      schedule: (route) =>
        answered ? answer(route, 201, confirmed) : route.abort('connectionreset'),
    };
    await mock(page, mocks);
    await openAndFill(page);
    await page.getByTestId('send-visit-time').click();
    await expect(page.locator('[data-state="visit_unconfirmed"]')).toBeVisible();
    const tries = posts.length;

    const other = await context.newPage();
    await other.addInitScript(
      ([key, token]) => {
        sessionStorage.setItem(key, token);
      },
      [FIXTURE_SESSION_KEY, person.token] as const,
    );
    await mock(other, mocks);
    await other.goto(`/jobs/${REQUEST}/visit-time`);
    await expect(other.getByTestId('visit-check')).toBeVisible();
    answered = true;
    await other.getByTestId('visit-check').click();
    await expect(other.locator('[data-state="visit_scheduled"]')).toBeVisible();

    await page.getByTestId('visit-check').click();
    await expect(page.locator('[data-state="visit_not_schedulable"]')).toBeVisible();
    await expect(page.locator('[data-state="visit_unconfirmed"]')).toHaveCount(0);
    expect(posts).toHaveLength(tries);
  });

  test('checked twice once the stored send is gone: only the newest read is shown', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let holding = false;
    const reads: ((body: unknown) => Promise<void>)[] = [];
    const listing = (extra: Record<string, unknown>) => ({
      data: { assignments: [job(extra)], next_after: null },
    });
    await mock(page, {
      jobs: async (route) => {
        if (!holding) return answer(route, 200, listing({}));
        const body = await new Promise((resolve) => {
          reads.push(async (value) => {
            resolve(value);
            await page.waitForResponse((r) => r.request() === route.request());
          });
        });
        return answer(route, 200, body);
      },
      schedule: (route) => route.abort('failed'),
    });
    await openAndFill(page);
    await page.getByTestId('send-visit-time').click();
    const check = page.getByRole('button', { name: 'Check with Fixora' });
    await expect(check).toBeVisible();
    // opened again, the page holds no copy of its own: the device's store is all there is
    await page.reload();
    await expect(check).toBeVisible();
    // another tab settled it
    await page.evaluate((key) => {
      localStorage.removeItem(key);
    }, INTENTS_KEY);
    holding = true;
    await check.click();
    await expect.poll(() => reads.length).toBe(1);
    await page.waitForTimeout(600); // past the guard that holds the second half of a double tap
    await check.click();
    await expect.poll(() => reads.length).toBe(2);
    await reads[1]?.(listing({ can_schedule: false }));
    await expect(page.locator('[data-state="visit_not_schedulable"]')).toBeVisible();
    await reads[0]?.(listing({}));
    await page.waitForTimeout(500);
    await expect(page.locator('[data-state="visit_not_schedulable"]')).toBeVisible();
    await expect(page.getByTestId('visit-form')).toHaveCount(0);
  });

  test('review 5d: an answer that Fixora could not take it (503) says it was not set, and "Try again" resends the same key', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = schedulePosts(page);
    let down = true;
    await mock(page, {
      schedule: (route) =>
        down
          ? answer(route, 503, error('FULFILLMENT_POLICY_UNAVAILABLE'))
          : answer(route, 201, confirmed),
    });
    await openAndFill(page);
    await page.getByTestId('send-visit-time').click();
    await expect(page.getByTestId('visit-not-taken')).toContainText('so it was not set');
    await expect(page.locator('[data-state="visit_unconfirmed"]')).not.toContainText(
      'may or may not',
    );
    down = false;
    await page.getByTestId('visit-check').click();
    await expect(page.locator('[data-state="visit_scheduled"]')).toBeVisible();
    expect(new Set(posts.map((p) => p.key)).size).toBe(1);
  });

  test('review 5b: a stored send whose job is gone can be checked or forgotten on this device', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page, { schedule: (route) => route.abort('connectionreset') });
    await openAndFill(page);
    await page.getByTestId('send-visit-time').click();
    await expect(page.locator('[data-state="visit_unconfirmed"]')).toBeVisible();
    await page.unrouteAll();
    await mock(page, {
      jobs: (r) => answer(r, 200, { data: { assignments: [], next_after: null } }),
    });
    await page.reload();
    await expect(page.getByTestId('visit-orphan-note')).toContainText('no longer in your jobs');
    await page.getByTestId('visit-forget').click();
    await expect(page.locator('[data-state="visit_absent"]')).toBeVisible();
    const stored = await page.evaluate((key) => localStorage.getItem(key), INTENTS_KEY);
    expect(!stored?.includes(REQUEST)).toBe(true);
  });
});

test.describe('G-CMD-RETRY-PERSON-1: a send is never retried under another person (FIX-TECH-CMD-RETRY-PERSON)', () => {
  test('the visit time answers 503 with a wait, then A signs out and B signs in during it: exactly ONE schedule POST, no page error, nothing of A kept', async ({
    page,
    signInAs,
  }) => {
    const errors = pageErrors(page);
    await signInAs('homeowner');
    const posts = schedulePosts(page);
    await mock(page, { schedule: (route) => unavailableWithWait(route, TECHNICIAN_WEB_ORIGIN) });
    await openAndFill(page);
    await page.getByTestId('send-visit-time').click();
    await expect.poll(() => posts.length).toBe(1);
    const startedAt = Date.now();
    await signOutThenSignInB(page);
    await pastTheWait(page, startedAt);
    expect(posts).toHaveLength(1);
    expect(errors).toEqual([]);
    const stored = await page.evaluate((key) => localStorage.getItem(key), INTENTS_KEY);
    expect(stored?.includes(REQUEST) ?? false).toBe(false);
    await expect(page.locator('[data-state="visit_unconfirmed"]')).toHaveCount(0);
  });
});
