import type { Page, Request, Route } from '@playwright/test';

import {
  API_ORIGIN,
  TECHNICIAN_WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  takeContractViolations,
  test,
} from '../harness/index.js';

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

/** Opens the form and fills a window inside the one range (14:00 to 17:00 UTC, the meeting of the two). */
async function openAndFill(page: Page): Promise<void> {
  await page.goto(`/jobs/${REQUEST}/visit-time`);
  await expect(page.getByTestId('visit-range')).toHaveCount(1);
  await page.getByTestId('visit-range').check();
  await page.getByTestId('visit-start').fill('2030-01-05T15:00');
  await page.getByTestId('visit-end').fill('2030-01-05T17:00');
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
    await expect(cards.nth(0).getByTestId('job-window')).toContainText('Sat, Jan 5, 2:00 PM UTC');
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
    await expect(page.getByTestId('visit-sent-window')).toContainText('3:00 PM UTC');
    expect(posts.length).toBe(sentBefore);
  });

  for (const [name, status, body, kind, text] of [
    [
      'the length',
      422,
      error('FULFILLMENT_APPOINTMENT_WINDOW_INVALID', { reason: 'LENGTH' }),
      'visit_window_length',
      'exactly the length Fixora sets',
    ],
    [
      'outside the availability',
      422,
      error('FULFILLMENT_APPOINTMENT_WINDOW_INVALID', {
        reason: 'OUTSIDE_TECHNICIAN_AVAILABILITY',
      }),
      'visit_window_outside_availability',
      'inside your availability',
    ],
    [
      'an overlap',
      409,
      error('FULFILLMENT_APPOINTMENT_OVERLAP'),
      'visit_overlap',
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
      const result = page.locator(`[data-state="${kind}"]`);
      await expect(result).toContainText(text);
      await expect(result).toContainText('Nothing was changed');
      await expect(page.getByTestId('back-to-jobs')).toBeVisible();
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

  test('no range, a job that may not be scheduled and a structural problem: no send', async ({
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
    await expect(page.locator('[data-state="visit_no_ranges"]')).toContainText('No time to offer');
    await expect(page.getByTestId('visit-to-availability')).toHaveAttribute(
      'href',
      '/availability',
    );
    await checkAccessibility();

    await page.unrouteAll();
    await mock(page, {
      jobs: (r) =>
        answer(r, 200, { data: { assignments: [job({ can_schedule: false })], next_after: null } }),
    });
    await page.reload();
    await expect(page.locator('[data-state="visit_not_schedulable"]')).toBeVisible();
    await expect(page.getByTestId('visit-form')).toHaveCount(0);

    await page.unrouteAll();
    await mock(page);
    await page.reload();
    await page.getByTestId('visit-range').check();
    await page.getByTestId('visit-start').fill('2030-01-05T12:00');
    await page.getByTestId('visit-end').fill('2030-01-05T14:00');
    await page.getByTestId('send-visit-time').click();
    await expect(page.getByTestId('visit-problem')).toContainText('inside the time you chose');
    expect(posts).toEqual([]);
  });
});
