import type { Browser, Page } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  WEB_ORIGIN,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  api,
  createHouseholdFor,
  createPropertyFor,
  data,
  ensureFixtureZone,
  expect,
  mintPrincipal,
  retireSchedulingFixture,
  seedOffers,
  staffAssign,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-TECH-020 against the REAL E2E composition (plan section 4, AC-1 to AC-4): no `page.route` and no
 * stub of the API origin anywhere in this file (founder round 20, D-12). Every assertion is on what
 * the real Fulfillment, Supply and Trust & Risk routes and PostgreSQL answered. The control server
 * seeds only what no route creates yet (the request, the technician's Supply facts including the
 * availability, and the offer: FIX-TECH-003's fixture); the offer is accepted on the offer page, a
 * staff-assigned job is made through the real `/manage` escalate and assign routes, and the visit time
 * is set through the new form. The FIXTURE scheduling version (OD-W4-04's shape) is authored through
 * Trust & Risk's own commands and retired afterwards, as in tech-007.
 */

interface Job {
  readonly id: string;
  readonly service_request_id: string;
  readonly availability_windows: readonly { starts_at: string; ends_at: string }[];
  readonly current_appointment_id: string | null;
  readonly can_schedule: boolean;
}

/** The one job of a list (the test fails if there is not exactly one). */
function only(jobs: readonly Job[]): Job {
  const [first, ...rest] = jobs;
  if (first === undefined || rest.length > 0) throw new Error('expected exactly one job');
  return first;
}

/** The caller's jobs as the real route answers them. */
async function jobsOf(principal: TestPrincipal): Promise<Job[]> {
  return data<{ assignments: Job[] }>(
    await api(principal, 'GET', '/technician/assignments'),
    200,
    'listMyAssignments',
  ).assignments;
}

/** This tab signed in through the fixture adapter's session key (as `signInAs` does). */
async function signIn(page: Page, token: string): Promise<void> {
  await page.goto('/health');
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, token] as const,
  );
}

async function homeownerTab(browser: Browser, token: string): Promise<Page> {
  const context = await browser.newContext();
  const tab = await context.newPage();
  await tab.goto(`${WEB_ORIGIN}/health`);
  await tab.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, token] as const,
  );
  return tab;
}

/** Every POST the page made to the API (path and key); a stub would answer without the real routes, none is installed. */
function posts(page: Page): { path: string; key: string | undefined }[] {
  const seen: { path: string; key: string | undefined }[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().startsWith(`${API_ORIGIN}/api/`)) {
      seen.push({
        path: new URL(request.url()).pathname.replace('/api/v1', ''),
        key: request.headers()['idempotency-key'],
      });
    }
  });
  return seen;
}

/** `datetime-local` text of an instant's UTC minute. */
const minute = (ms: number): string => new Date(ms).toISOString().slice(0, 16);

/**
 * Fills the form with an arrival window of the fixture version's length (120 minutes, a value the
 * TEST knows because it authored the fixture version; the app is never told it) starting 30 minutes
 * into the only range, which is the homeowner's window (the seeded availability covers it).
 */
async function fillVisit(page: Page, job: Job): Promise<{ startsAt: string; endsAt: string }> {
  const window = job.availability_windows[0];
  if (window === undefined) throw new Error('the job carries no homeowner window');
  const start = Math.ceil((Date.parse(window.starts_at) + 30 * 60_000) / 60_000) * 60_000;
  const end = start + 120 * 60_000;
  await expect(page.getByTestId('visit-range')).toHaveCount(1);
  await page.getByTestId('visit-range').check();
  await page.getByTestId('visit-start').fill(minute(start));
  await page.getByTestId('visit-end').fill(minute(end));
  return { startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString() };
}

/** The words the server states for the technician's appointment (its own single read). */
async function serverWords(technician: TestPrincipal, appointmentId: string): Promise<string[]> {
  return data<{ allowed_actions: string[] }>(
    await api(technician, 'GET', `/technician/appointments/${appointmentId}`),
    200,
    'getTechnicianAppointment',
  ).allowed_actions;
}

async function shownWords(page: Page): Promise<string[]> {
  const words: string[] = [];
  for (const [testId, word] of [
    ['reschedule', 'RESCHEDULE'],
    ['cancel', 'CANCEL'],
    ['en-route', 'MARK_EN_ROUTE'],
    ['arrived', 'MARK_ARRIVED'],
  ] as const) {
    if ((await page.getByTestId(testId).count()) > 0) words.push(word);
  }
  return words;
}

test.describe.serial('FIX-TECH-020 My jobs and Set the visit time on the real server', () => {
  test.setTimeout(120_000);

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });

  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  test('accept an offer, find the job in My jobs, set the visit time once (double tap), see the appointment and the homeowner sees it', async ({
    page,
    browser,
    checkAccessibility,
  }) => {
    await ensureFixtureZone();
    const owner = await mintPrincipal('homeowner');
    const householdId = await createHouseholdFor(owner);
    const propertyId = await createPropertyFor(owner, householdId);
    const world = await seedOffers(1, { requester: owner, propertyId });
    const seeded = world.offers[0];
    if (seeded === undefined) throw new Error('no offer was seeded');
    const { technician } = seeded;
    await signIn(page, technician.token);
    const sent = posts(page);

    // accept on the offer page; the accepted card leads to My jobs (the job no longer vanishes)
    await page.goto(`/offers/${seeded.offerId}`);
    await page.getByTestId('accept').click();
    await expect(page.locator('[data-state="accepted"]')).toContainText('Fixora confirmed it');
    await page.getByTestId('to-my-jobs').click();
    await expect(page).toHaveURL(/\/jobs$/);
    await expect(page.getByRole('heading', { name: 'My jobs', level: 1 })).toBeVisible();
    const jobs = await jobsOf(technician);
    expect(jobs).toHaveLength(1);
    const job = only(jobs);
    expect(job.service_request_id).toBe(world.requestId);
    expect([job.can_schedule, job.current_appointment_id]).toEqual([true, null]);
    const card = page.getByTestId('my-jobs-list').getByTestId('job');
    await expect(card).toHaveCount(1);
    await expect(card.getByTestId('job-area')).toHaveText('99701');
    await expect(card.getByTestId('job-visit')).toHaveText('Not set yet.');
    await expect(card.getByTestId('job-brief')).toHaveAttribute(
      'href',
      `/jobs/${world.requestId}/brief`,
    );
    // area level only: nothing of the homeowner beyond the windows
    expect(await page.locator('main').innerText()).not.toMatch(/street|phone|@/i);
    await checkAccessibility();

    // the form: the range comes from the real homeowner window and the real availability
    await card.getByTestId('job-schedule').click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${world.requestId}/visit-time$`));
    await expect(page.getByTestId('visit-form')).toBeVisible();
    await checkAccessibility();
    const window = await fillVisit(page, job);
    // a double tap: two synchronous clicks before the page re-renders
    await page.evaluate(() => {
      const button = document.querySelector<HTMLButtonElement>('[data-testid="send-visit-time"]');
      button?.click();
      button?.click();
    });
    await expect(page.locator('[data-state="visit_scheduled"]')).toContainText(
      'Visit time set. Fixora confirmed it.',
    );
    const schedulePosts = sent.filter((p) => p.path.endsWith('/appointment'));
    expect(schedulePosts).toHaveLength(1);
    expect(schedulePosts[0]?.path).toBe(
      `/technician/service-requests/${world.requestId}/appointment`,
    );
    expect(schedulePosts[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    // the server holds exactly one appointment for this request, in the window sent
    const appointments = data<{
      appointments: { id: string; service_request_id: string; window_starts_at: string }[];
    }>(
      await api(technician, 'GET', '/technician/appointments'),
      200,
      'listMyAppointments',
    ).appointments.filter((a) => a.service_request_id === world.requestId);
    expect(appointments).toHaveLength(1);
    const appointmentId = (appointments[0] as { id: string }).id;
    expect(Date.parse(appointments[0]?.window_starts_at ?? '')).toBe(Date.parse(window.startsAt));
    await checkAccessibility();

    // the appointment page shows exactly the server's words
    await page.getByTestId('visit-open-appointment').click();
    await expect(page).toHaveURL(new RegExp(`/schedule/${appointmentId}$`));
    await expect(page.getByTestId('appointment-state')).toHaveText('Confirmed.');
    await expect(page.getByTestId('en-route')).toBeVisible();
    expect(await shownWords(page)).toEqual(await serverWords(technician, appointmentId));

    // My jobs now links the appointment, and no longer offers the form
    await page.goto('/jobs');
    await expect(card.getByTestId('job-appointment')).toHaveAttribute(
      'href',
      `/schedule/${appointmentId}`,
    );
    await expect(card.getByTestId('job-schedule')).toHaveCount(0);

    // the homeowner's request shows the scheduled visit (reached from the request, no hand-built address)
    const home = await homeownerTab(browser, owner.token);
    await home.goto(`${WEB_ORIGIN}/diagnose/request?request=${world.requestId}`);
    await expect(home.getByTestId('appointment')).toHaveAttribute('data-outcome', 'scheduled');
    await home.context().close();
  });

  test('a staff-assigned job (no offer) appears in My jobs and is scheduled through the form', async ({
    page,
    checkAccessibility,
  }) => {
    const world = await seedOffers(1);
    const seeded = world.offers[0];
    if (seeded === undefined) throw new Error('no offer was seeded');
    const { technician } = seeded;
    // before a person assigns it, the job is nowhere in the technician's jobs (an open offer is not a job)
    expect(await jobsOf(technician)).toEqual([]);
    await staffAssign(world.requestId, seeded.technicianId);
    const jobs = await jobsOf(technician);
    expect(jobs.map((j) => j.service_request_id)).toEqual([world.requestId]);

    await signIn(page, technician.token);
    await page.goto('/jobs');
    const card = page.getByTestId('my-jobs-list').getByTestId('job');
    await expect(card).toHaveCount(1);
    await expect(card.getByTestId('job-visit')).toHaveText('Not set yet.');
    await card.getByTestId('job-schedule').click();
    await fillVisit(page, only(jobs));
    await page.getByTestId('send-visit-time').click();
    await expect(page.locator('[data-state="visit_scheduled"]')).toContainText(
      'Fixora confirmed it',
    );
    await page.getByTestId('visit-open-appointment').click();
    await expect(page.getByTestId('appointment-state')).toHaveText('Confirmed.');
    const after = await jobsOf(technician);
    expect(after[0]?.current_appointment_id).not.toBeNull();
    expect(after[0]?.can_schedule).toBe(false);
    await checkAccessibility();
  });

  test('a technician who is not on the job sees nothing of it, and the server refuses the visit time', async ({
    page,
    checkAccessibility,
  }) => {
    const world = await seedOffers(1);
    const seeded = world.offers[0];
    if (seeded === undefined) throw new Error('no offer was seeded');
    data(
      await api(seeded.technician, 'POST', `/technician/job-offers/${seeded.offerId}/accept`, {}),
      200,
      'acceptJobOffer',
    );
    const stranger = (await seedOffers(1)).offers[0]?.technician;
    if (stranger === undefined) throw new Error('no second technician');
    expect((await jobsOf(stranger)).map((j) => j.service_request_id)).not.toContain(
      world.requestId,
    );
    const refused = await api(
      stranger,
      'POST',
      `/technician/service-requests/${world.requestId}/appointment`,
      { starts_at: '2030-01-05T15:00:00Z', ends_at: '2030-01-05T17:00:00Z' },
    );
    expect(refused.status).toBe(403);

    await signIn(page, stranger.token);
    await page.goto('/jobs');
    await expect(page.locator('[data-state="jobs_empty"]')).toContainText('No jobs');
    await checkAccessibility();
    await page.goto(`/jobs/${world.requestId}/visit-time`);
    await expect(page.locator('[data-state="visit_absent"]')).toContainText(
      'This job is not in your jobs',
    );
    await expect(page.getByTestId('visit-form')).toHaveCount(0);
    expect(await page.locator('main').innerText()).not.toContain(world.requestId);
  });
});
