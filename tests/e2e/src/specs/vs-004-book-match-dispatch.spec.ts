import type { Browser, BrowserContext, Page, Response } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  FULFILLMENT_CREDENTIAL,
  FIXTURE_ZIPS,
  TECHNICIAN_WEB_ORIGIN,
  WEB_ORIGIN,
  type Company,
  type JobRun,
  type TestPrincipal,
  activateFixturePolicy,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  api,
  concludedCase,
  confirmServiceZone,
  data,
  drainOutbox,
  ensureTrade,
  expect,
  fulfillmentRows,
  mintPlatformAdmin,
  mintPrincipal,
  registerFor,
  retireSchedulingFixture,
  rowsByCorrelation,
  runFulfillmentJob,
  seedActiveTechnicians,
  seedContractorAdmin,
  setFulfillmentConsumers,
  test,
  visitDayHasCome,
} from '../harness/index.js';

/**
 * FIX-VS-004 Part 2a (exit-readiness plan section 2.9; founder round 20 D-1, D-12): the book, match
 * and dispatch journey of the Staging run sheet (`docs/runbooks/dispatch-staging-run.md`), phase by
 * phase, on the LOCAL stack in real browsers: a Homeowner context in the homeowner app and one
 * context per Technician in the technician app, the staff steps as real calls to the real `/manage`
 * routes under staff principals (the run sheet's `staff-call` commands; no staff screen exists before
 * Wave 8). NO MOCKED SERVER: no `page.route`, no `route.fulfill`, no stub route set; every screen
 * reads and writes through the real E2E composition (real Diagnosis, Supply, Trust & Risk, Home
 * Intelligence and Fulfillment over PostgreSQL, the real Authorizer). The source scan
 * `scripts/exit-journey-no-mock.test.mjs` fails if a `vs-*` spec breaks this.
 *
 * Inputs no route creates, seeded through the control server only, each named here:
 * 1. the processed upload row of the case (the media pipeline is not on the local stack; FIX-VS-002
 *    Part 1 and FIX-FUL-006 precedent) - `/diagnosis/processed-media`;
 * 2. the scripted "no active safety policy" answer (the real default), so the case is held for a
 *    person - `/diagnosis/safety`, then one pipeline step to `MEDIA_PROCESSING` - `/diagnosis/advance`;
 * 3. the OUTCOME of the Wave 3 onboarding for the two technicians (an `ACTIVE` technician, membership,
 *    role, one `VERIFIED` credential of the fixture code); the onboarding itself is the proof of
 *    `vs-003-onboarding.spec.ts` - `/fulfillment/technicians`;
 * 4. the FIXTURE policy versions the lead said to take from the control server: technician
 *    compliance (opaque code), eligibility freshness (OD-W4-14's 300 s), scheduling (OD-W4-04) and
 *    booking blocks (OD-W4-17: the owner's confirmed values of 2026-11-24, 8 am to 12 pm and 12 pm
 *    to 5 pm, Monday to Saturday, the whole pilot area, used here as fixture data) -
 *    `/supply/fixture-policy`, `/fulfillment/policy`, `/fulfillment/scheduling-policy`;
 * 5. the worker's one-minute schedule: each Fulfillment job of `fixora-worker`, composed with
 *    automatic matching ON over the same shared ports, run once on demand, optionally later than the
 *    wall clock (an offer's two hours cannot pass in a browser run) - `/fulfillment/jobs/run`;
 * 6. the worker's Fulfillment consumers over Redis, fed in process by the composition's outbox
 *    dispatcher, switched on only for the suspension leg - `/fulfillment/consumers`.
 * The matching version (OD-W4-02 and 03, decided values) is NOT a control fixture: Staff A authors and
 * validates it and Staff B approves and activates it through the real Trust & Risk routes, exactly as
 * phase 2 of the run sheet does, and Staff B retires it at the end (phase 12).
 */
const ZONE = ['America', 'Chicago'].join('/');
const TRADE = 'PLUMBING';
const SKILL = 'PLUMBING_SERVICE';
const EVENT = 'fixora.marketplace_fulfillment.';
/** What one run of the matching job leaves for one booked request (sorted, as `hop` returns them). */
const MATCHED = ['job_offered', 'match_candidates_generated', 'matching_started'];
const MATCHING_VALUES = {
  offerExpiryMinutes: 120,
  maxSimultaneousOffers: 1,
  maxCandidatesTried: 3,
  orderingRule: 'EARLIEST_AVAILABILITY_THEN_LEAST_RECENTLY_OFFERED',
} as const;

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly correlation: string | undefined;
}

/** Every API answer a page receives (method, path, status, the correlation id the server answered). */
function recordApi(page: Page): Seen[] {
  const seen: Seen[] = [];
  page.on('response', (response: Response) => {
    const url = new URL(response.url());
    if (url.origin !== API_ORIGIN || response.request().method() === 'OPTIONS') return;
    seen.push({
      method: response.request().method(),
      path: url.pathname.replace('/api/v1', ''),
      status: response.status(),
      correlation: response.headers()['x-correlation-id'],
    });
  });
  return seen;
}

function lastPost(seen: readonly Seen[], pattern: RegExp, status: number): Seen {
  const hit = seen.findLast((s) => s.method === 'POST' && pattern.test(s.path));
  if (hit === undefined) throw new Error(`no POST ${String(pattern)} was sent`);
  expect(hit.status, `POST ${hit.path}`).toBe(status);
  return hit;
}

/** The evidence table of the journey (stdout at the end): one row per hop. */
const evidence: { hop: string; actor: string; correlation: string; events: string[] }[] = [];

/** The outbox event types (and audit actions) one correlation id left; recorded as one hop. */
async function hop(
  name: string,
  actor: string,
  correlation: string | undefined,
): Promise<{ events: string[]; audit: string[] }> {
  expect(correlation, `${name}: a correlation id was answered`).toMatch(/^[0-9a-f-]{36}$/);
  const rows = await rowsByCorrelation(correlation ?? '');
  // sorted: the rows of one transaction share `recorded_at`, so their read order is not defined
  const events = rows.outbox.map((r) => r.event_type.replace(EVENT, '')).sort();
  evidence.push({ hop: name, actor, correlation: correlation ?? '', events });
  return { events, audit: rows.audit.map((r) => r.action) };
}

/** The correlation id of an API answer the spec itself made (staff calls). */
const correlationOf = (answer: { body: unknown }): string | undefined =>
  (answer.body as { meta?: { correlation_id?: string } }).meta?.correlation_id;

async function signedInTab(
  browser: Browser,
  origin: string,
  token: string,
  options: { timezoneId?: string } = {},
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ serviceWorkers: 'block', ...options });
  const page = await context.newPage();
  await page.goto(`${origin}/health`);
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, token] as const,
  );
  return { context, page };
}

/** The label the homeowner app gives an arrival window in `zone` (as `windowLabel` formats it). */
function windowLabelIn(startsAt: string, endsAt: string, zone: string): string {
  const inZone = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-US', { ...options, timeZone: zone });
  return `${inZone({ weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(startsAt))} to ${inZone({ hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date(endsAt))}`;
}
const normal = (text: string): string => text.replace(/\s+/gu, ' ').trim();

interface Technician {
  readonly name: string;
  readonly person: TestPrincipal;
  readonly id: string;
  context: BrowserContext;
  page: Page;
  seen: Seen[];
}

interface Offer {
  readonly id: string;
  readonly service_request_id: string;
  readonly state: string;
  readonly expires_at: string | null;
}

async function openOffersOf(technician: Technician): Promise<Offer[]> {
  return data<{ offers: Offer[] }>(
    await api(technician.person, 'GET', '/technician/job-offers'),
    200,
    'listMyJobOffers',
  ).offers;
}

interface Job {
  readonly service_request_id: string;
  readonly current_appointment_id: string | null;
}

async function jobsOf(technician: Technician): Promise<Job[]> {
  return data<{ assignments: Job[] }>(
    await api(technician.person, 'GET', '/technician/assignments'),
    200,
    'listMyAssignments',
  ).assignments;
}

test.describe
  .serial('FIX-VS-004 Part 2a: book, match and dispatch in two browsers, local stack', () => {
  test.setTimeout(180_000);
  let staffA: TestPrincipal;
  let staffB: TestPrincipal;
  let company: Company;
  let owner: TestPrincipal;
  let homeContext: BrowserContext | undefined;
  let home: Page;
  let homeSeen: Seen[];
  const techs: Technician[] = [];
  let caseId = '';
  let propertyId = '';
  let matchingVersion: { id: string; version: number } | undefined;
  /** Request M (main, automatic), D (staff-driven, declined once), F (forced failure), R (double press), T (takeover). */
  const requests: Record<string, string> = {};

  const tech = (i: number): Technician => {
    const t = techs[i];
    if (t === undefined) throw new Error(`no technician ${String(i)}`);
    return t;
  };
  /** The technician holding the one open offer of a request (the ranking decides who; never assumed). */
  const offeredFor = async (
    requestId: string,
  ): Promise<{ technician: Technician; offer: Offer }> => {
    const found: { technician: Technician; offer: Offer }[] = [];
    for (const technician of techs) {
      for (const offer of await openOffersOf(technician)) {
        if (offer.service_request_id === requestId) found.push({ technician, offer });
      }
    }
    expect(found, `exactly one open offer of ${requestId}`).toHaveLength(1);
    return found[0] as { technician: Technician; offer: Offer };
  };
  const other = (technician: Technician): Technician =>
    technician === tech(0) ? tech(1) : tech(0);

  /** Homeowner: book the `nth` block of a part of the day from the result page (run sheet phase 4). */
  const book = async (part: 'morning' | 'afternoon', nth: number): Promise<string> => {
    await home.goto(`${WEB_ORIGIN}/diagnose/result?case=${caseId}`);
    await expect(home.getByTestId('result-page')).toBeVisible();
    await home.getByTestId('booking-entry').click();
    await expect(home).toHaveURL(new RegExp(`/diagnose/book\\?case=${caseId}$`));
    const block = home.locator('label').filter({ hasText: part }).nth(nth);
    const label = normal(await block.innerText());
    // the run sheet's example shape: date, part of the day, hours, zone (the owner's confirmed hours, OD-W4-17)
    expect(label).toMatch(
      /^[A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2}, (morning, 8 AM to 12 PM|afternoon, 12 PM to 5 PM), Central Time$/,
    );
    await block.getByTestId('booking-window').check();
    await home.getByTestId('booking-review-button').click();
    await expect(home.getByTestId('booking-review-windows')).toHaveText(label);
    // every earlier request of this journey is still open: the server names them all, makes nothing,
    // and makes another one only after the homeowner asked for it
    const earlier = Object.values(requests);
    await home.getByTestId('booking-send').click();
    if (earlier.length > 0) {
      const open = home.getByTestId('booking-open-request');
      await expect(open.getByTestId('booking-open-it')).toHaveCount(earlier.length);
      const links = await open
        .getByTestId('booking-open-it')
        .evaluateAll((all) => all.map((link) => link.getAttribute('href')));
      expect([...links].sort()).toEqual(
        earlier.map((id) => `/diagnose/request?request=${id}`).sort(),
      );
      await open.getByTestId('booking-another').click();
    }
    await expect(home).toHaveURL(/\/diagnose\/request\?request=[0-9a-f-]{36}$/);
    await expect(home.getByTestId('request-outcome')).toHaveAttribute('data-outcome', 'matching');
    await expect(home.getByTestId('request-title')).toHaveText('Looking for a technician');
    const requestId = new URL(home.url()).searchParams.get('request') ?? '';
    const booked = lastPost(homeSeen, /^\/service-requests$/, 201);
    expect((await hop(`book ${part}`, 'Homeowner', booked.correlation)).events).toEqual([
      'service_requested',
    ]);
    return requestId;
  };

  /** Homeowner: the request page of `requestId`, read again, and its outcome. */
  const homeownerSees = async (requestId: string, outcome: string, title: string) => {
    await home.goto(`${WEB_ORIGIN}/diagnose/request?request=${requestId}`);
    await expect(home.getByTestId('request-outcome')).toHaveAttribute('data-outcome', outcome);
    await expect(home.getByTestId('request-title')).toHaveText(title);
  };

  /** Technician: the offer seen in the Job offers page, opened and accepted on the screen (phase 6). */
  const acceptOnScreen = async (technician: Technician, offer: Offer, label: string) => {
    const { page } = technician;
    await page.goto(`${TECHNICIAN_WEB_ORIGIN}/offers`);
    const list = page.getByTestId('offer-list');
    await expect(list.getByTestId('open-offer')).toHaveCount(1);
    await expect(list.getByTestId('offer-area')).toHaveText(FIXTURE_ZIPS.open[0]);
    await expect(list.getByTestId('offer-expiry')).toBeVisible();
    await expect(list.getByText('Open until', { exact: true })).toBeVisible();
    await list.getByTestId('open-offer').click();
    await expect(page).toHaveURL(new RegExp(`/offers/${offer.id}$`));
    await page.getByTestId('accept').click();
    await expect(page.locator('[data-state="accepted"]')).toContainText(
      'Accepted. Fixora confirmed it.',
    );
    await expect(page.getByRole('heading', { name: 'Your assignment' })).toBeVisible();
    const accepted = lastPost(technician.seen, /\/technician\/job-offers\/[^/]+\/accept$/, 200);
    expect((await hop(`accept ${label}`, technician.name, accepted.correlation)).events).toEqual([
      'job_accepted',
      'technician_assigned',
    ]);
  };

  /** Technician: My jobs lists the request; Set the visit time with the first offered start (phase 7). */
  const setVisitTime = async (technician: Technician, requestId: string, label: string) => {
    const { page } = technician;
    await page.goto(`${TECHNICIAN_WEB_ORIGIN}/jobs`);
    await expect(page.getByRole('heading', { name: 'My jobs', level: 1 })).toBeVisible();
    const card = page
      .getByTestId('my-jobs-list')
      .getByTestId('job')
      .filter({ has: page.locator(`[href="/jobs/${requestId}/brief"]`) });
    await expect(card).toHaveCount(1);
    await expect(card.getByTestId('job-zone')).toHaveText(`Central Time (${ZONE})`);
    await expect(card.getByTestId('job-visit')).toHaveText('Not set yet.');
    await card.getByTestId('job-schedule').click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${requestId}/visit-time$`));
    await page.getByTestId('visit-date').selectOption({ index: 1 });
    await page.getByTestId('visit-start').selectOption({ index: 1 });
    await expect(page.getByTestId('visit-preview')).toContainText('Arrive between');
    await page.getByTestId('send-visit-time').click();
    await expect(page.locator('[data-state="visit_scheduled"]')).toContainText(
      'Visit time set. Fixora confirmed it.',
    );
    const scheduled = lastPost(
      technician.seen,
      new RegExp(`/technician/service-requests/${requestId}/appointment$`),
      201,
    );
    expect((await hop(`schedule ${label}`, technician.name, scheduled.correlation)).events).toEqual(
      ['appointment_scheduled'],
    );
    await page.getByTestId('visit-open-appointment').click();
    await expect(page).toHaveURL(/\/schedule\/[0-9a-f-]{36}$/);
    await expect(page.getByTestId('appointment-state')).toHaveText('Confirmed.');
    return new URL(page.url()).pathname.split('/').at(-1) ?? '';
  };

  /** Homeowner: the appointment card, reached from the request, in the area's zone (not the device's). */
  const homeownerSeesVisit = async (
    requestId: string,
    technician: Technician,
    appointmentId: string,
    outcome: 'scheduled' | 'enroute' | 'arrived',
    title: string,
  ) => {
    // once the visit is under way the page above its card no longer calls it scheduled
    const pageTitle =
      outcome === 'scheduled' ? 'Your appointment is scheduled' : "Your technician's visit";
    await homeownerSees(requestId, 'scheduled', pageTitle);
    const card = home.getByTestId('appointment');
    await expect(card).toHaveAttribute('data-outcome', outcome);
    await expect(card.getByRole('heading', { level: 2 })).toHaveText(title);
    const appointment = data<{ window_starts_at: string; window_ends_at: string }>(
      await api(technician.person, 'GET', `/technician/appointments/${appointmentId}`),
      200,
      'getTechnicianAppointment',
    );
    const shown = normal(await card.getByTestId('appointment-window').innerText());
    expect(shown).toBe(
      normal(windowLabelIn(appointment.window_starts_at, appointment.window_ends_at, ZONE)),
    );
    expect(shown).toMatch(/ C[SD]T$/);
    // the device runs in another zone, so the label is the area's, not the browser's
    expect(shown).not.toBe(
      normal(windowLabelIn(appointment.window_starts_at, appointment.window_ends_at, 'Asia/Tokyo')),
    );
  };

  test.beforeAll(async ({ browser }) => {
    // the company (createContractor, the administrator's invitation) and its zone, by the real routes
    company = await seedContractorAdmin('Fixture Dispatch LLC');
    await confirmServiceZone(company);
    staffA = await mintPlatformAdmin();
    staffB = await mintPlatformAdmin();
    // the compliance fixture alone (one opaque code the technicians' verified records carry); no
    // Fulfillment version yet, because phase 1 needs none active
    await activateFixturePolicy([FULFILLMENT_CREDENTIAL]);
    const people = [await mintPrincipal('homeowner'), await mintPrincipal('homeowner')];
    for (const person of people) await registerFor(person);
    const ids = await seedActiveTechnicians(company.organizationId, people);
    for (const [i, person] of people.entries()) {
      const tab = await signedInTab(browser, TECHNICIAN_WEB_ORIGIN, person.token);
      techs.push({
        name: `Technician ${String(i + 1)}`,
        person,
        id: ids[i] ?? '',
        ...tab,
        seen: recordApi(tab.page),
      });
    }
    owner = await mintPrincipal('homeowner');
    // the homeowner's device runs in a zone that is not the area's (the labels must be the area's)
    const tab = await signedInTab(browser, WEB_ORIGIN, owner.token, { timezoneId: 'Asia/Tokyo' });
    homeContext = tab.context;
    home = tab.page;
    homeSeen = recordApi(home);
  });

  test.afterAll(async () => {
    // every clean-up step runs, whatever an earlier one or a failed test left; the first error is
    // reported after all of them
    const failures: unknown[] = [];
    const step = async (work: () => Promise<unknown>): Promise<void> => {
      try {
        await work();
      } catch (error) {
        failures.push(error);
      }
    };
    await step(() => setFulfillmentConsumers(false));
    // phase 12: Staff B retires the matching version through the real route (recorded as soon as it
    // was created, so a failed assertion in phase 2 cannot leave it active)
    await step(async () => {
      if (matchingVersion === undefined) return;
      const read = data<{ version: number; state: string }>(
        await api(staffB, 'GET', `/manage/policy-versions/${matchingVersion.id}`),
        200,
        'getPolicyVersion',
      );
      if (read.state !== 'ACTIVE') return;
      data(
        await api(staffB, 'POST', `/manage/policy-versions/${matchingVersion.id}/retire`, {
          expected_version: read.version,
          reason: 'End of the FIX-VS-004 Part 2a run',
        }),
        200,
        'retirePolicyVersion',
      );
    });
    // the scheduling and booking-blocks fixtures, as every spec that activates them does; the
    // compliance and freshness fixtures stay active by existing practice (later specs activate them
    // again; no retire endpoint exists for them)
    await step(() => retireSchedulingFixture());
    for (const t of techs) await step(() => t.context.close());
    await step(async () => {
      await homeContext?.close();
    });
    // the evidence table of the completion record
    process.stdout.write(
      `FIX-VS-004 Part 2a evidence\n${evidence.map((e) => `${e.hop} | ${e.actor} | ${e.correlation} | ${e.events.join(',')}`).join('\n')}\n`,
    );
    if (failures.length > 0) throw failures[0];
  });

  test('B5 to B8: staff create the trade and skill and give each technician the skill; each technician saves availability on the Availability page; the staff reads of the run sheet answer', async () => {
    // B8 rows 1 to 8: the trade and its first skill (an existing code is 409 and changes nothing)
    data(await api(staffA, 'GET', '/manage/trades'), 200, 'listTradesWithSkills');
    await ensureTrade(staffA, TRADE);
    const tradeOf = async () =>
      data<{
        trades: { id: string; trade_code: string; skills: { id: string; skill_code: string }[] }[];
      }>(await api(staffA, 'GET', '/manage/trades'), 200, 'listTradesWithSkills').trades.find(
        (t) => t.trade_code === TRADE,
      );
    const trade = await tradeOf();
    if (trade === undefined) throw new Error('the trade was not created');
    const createdSkill = await api(staffA, 'POST', `/manage/trades/${trade.id}/skills`, {
      skill_code: SKILL,
    });
    expect([201, 409]).toContain(createdSkill.status);
    const skillId = (await tradeOf())?.skills.find((s) => s.skill_code === SKILL)?.id ?? '';
    expect(skillId).toMatch(/^[0-9a-f-]{36}$/);

    for (const technician of techs) {
      // B8 rows 9 to 11: an ACTIVE technician's skill, revised by staff independent of the company
      const before = data<{ skill_ids: string[]; version: number }>(
        await api(staffA, 'GET', `/technicians/${technician.id}/skills`),
        200,
        'getTechnicianSkills',
      );
      const revised = await api(staffA, 'POST', `/manage/technicians/${technician.id}/skills`, {
        expected_version: before.version,
        skill_ids: [...before.skill_ids, skillId],
        reason_code: 'PILOT_TRADE_ONBOARDING',
      });
      expect(revised.status).toBe(200);
      expect(
        data<{ skill_ids: string[] }>(
          await api(staffA, 'GET', `/technicians/${technician.id}/skills`),
          200,
          'getTechnicianSkills',
        ).skill_ids,
      ).toContain(skillId);
      // the company's own skill route stays locked for an ACTIVE technician (FIX-SUP-002 D14)
      const locked = await api(company.admin, 'POST', `/technicians/${technician.id}/skills`, {
        expected_version: before.version + 1,
        skill_ids: [skillId],
      });
      expect(locked.body.error?.code).toBe('SUPPLY_SKILLS_LOCKED');

      // phase 4 (before the booking): the technician's own Availability page, one window, typed
      // in the zone of the browser
      const { page } = technician;
      await page.goto(`${TECHNICIAN_WEB_ORIGIN}/availability`);
      await expect(page.getByRole('heading', { name: 'Availability', level: 1 })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Your windows' })).toBeVisible();
      await page.getByTestId('add-window').click();
      const hourOnPage = (ms: number) =>
        page.evaluate((at) => {
          const d = new Date(at);
          const two = (n: number) => String(n).padStart(2, '0');
          return `${String(d.getFullYear())}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:00`;
        }, ms);
      await page.getByLabel('Window 1 starts').fill(await hourOnPage(Date.now() - 3_600_000));
      await page.getByLabel('Window 1 ends').fill(await hourOnPage(Date.now() + 20 * 86_400_000));
      await page.getByRole('button', { name: 'Save availability' }).click();
      await expect(page.getByTestId('save-notice')).toContainText('Saved. Fixora confirmed it.');
      lastPost(technician.seen, new RegExp(`/technicians/${technician.id}/my-availability$`), 200);

      // B5 to B7: the reads the run sheet names, by staff
      const eligibility = data<{ eligible: boolean; reason_codes: string[] }>(
        await api(staffA, 'GET', `/technicians/${technician.id}/eligibility`),
        200,
        'getTechnicianEligibility',
      );
      expect(eligibility).toMatchObject({ eligible: true });
      data(
        await api(staffA, 'GET', `/technicians/${technician.id}/service-zones`),
        200,
        'getTechnicianServiceZones',
      );
      const held = data<{ windows: unknown[] }>(
        await api(staffA, 'GET', `/technicians/${technician.id}/availability`),
        200,
        'getTechnicianAvailability',
      );
      expect(held.windows).toHaveLength(1);
    }
    const zones = data<{ zones: { postal_code: string | null }[] }>(
      await api(staffA, 'GET', `/contractors/${company.organizationId}/service-zones`),
      200,
      'getContractorServiceZones',
    );
    expect(zones.zones.map((z) => z.postal_code)).toContain(FIXTURE_ZIPS.open[0]);
  });

  test('phase 3 then phase 1: a published result naming the trade; with no scheduling version nothing can be booked and no technician has an offer', async () => {
    caseId = await concludedCase(owner, staffA, TRADE);
    const read = data<{ property_id: string }>(
      await api(owner, 'GET', `/diagnostics/${caseId}`),
      200,
      'getDiagnosticCase',
    );
    propertyId = read.property_id;
    // phase 1: no Fulfillment version is active
    const policies = data<{ policies: { name: string; active_versions: string[] }[] }>(
      await api(staffA, 'GET', '/manage/policies'),
      200,
      'listPolicies',
    ).policies;
    for (const name of [
      'fulfillment.scheduling',
      'fulfillment.booking-blocks',
      'fulfillment.matching',
      'fulfillment.eligibility-freshness',
    ]) {
      expect(policies.find((p) => p.name === name)?.active_versions ?? [], name).toEqual([]);
    }
    // the Homeowner's result page shows the result and no "Request a technician"
    const offerRead = home.waitForResponse(
      (r) => r.url().includes('/booking/offer') && r.request().method() === 'GET',
    );
    await home.goto(`${WEB_ORIGIN}/diagnose/result?case=${caseId}`);
    await expect(home.getByTestId('result-page')).toBeVisible();
    expect(await (await offerRead).json()).toMatchObject({ data: { booking_offer: null } });
    await expect(home.getByTestId('booking-entry')).toHaveCount(0);
    // the booking address typed by hand offers nothing either: the screen cannot send a booking
    await home.goto(`${WEB_ORIGIN}/diagnose/book?case=${caseId}`);
    // (a first load of this page reads the case, the result and the offer in turn: on a loaded machine
    // it took longer than the default five seconds once, so this one wait is longer)
    await expect(home.getByTestId('booking-no-offer')).toContainText(
      'Requests are not available for this result',
      { timeout: 20_000 },
    );
    // so the run sheet's phase 1 refusal (422) is reachable only by a direct call in the Homeowner's
    // own session (the staff script refuses `createServiceRequest`): the booking itself is refused,
    // and nothing is created
    const day = Date.now() + 2 * 86_400_000;
    const refused = await api(owner, 'POST', '/service-requests', {
      property_id: propertyId,
      diagnostic_case_id: caseId,
      urgency: 'STANDARD',
      availability_windows: [
        {
          starts_at: new Date(day).toISOString(),
          ends_at: new Date(day + 4 * 3_600_000).toISOString(),
        },
      ],
    });
    expect([refused.status, refused.body.error?.code]).toEqual([
      422,
      'FULFILLMENT_BOOKING_POLICY_UNAVAILABLE',
    ]);
    // and no request reached a person: the list is empty (this journey runs on its own database,
    // and no earlier spec of the run creates a service request)
    const exceptions = data<{ exceptions: unknown[] }>(
      await api(staffA, 'GET', '/manage/dispatch-exceptions'),
      200,
      'listOpenDispatchExceptions',
    );
    expect(exceptions.exceptions).toEqual([]);
    // the Technician's Job offers page: "No offers right now"
    for (const technician of techs) {
      await technician.page.goto(`${TECHNICIAN_WEB_ORIGIN}/offers`);
      await expect(
        technician.page.getByRole('heading', { name: 'No offers right now' }),
      ).toBeVisible();
    }
  });

  test('phase 2: the fixture versions; Staff A authors the matching version and Staff B approves and activates it through the real routes', async () => {
    await activateSchedulingFixture();
    await activateFulfillmentPolicies(); // compliance (again) and eligibility freshness
    const created = data<{ policy_version_id: string; version: number; state: string }>(
      await api(staffA, 'POST', '/manage/policies/fulfillment.matching/versions', {
        scope: {},
        values: MATCHING_VALUES,
      }),
      201,
      'createPolicyVersion',
    );
    // recorded at once: the clean-up retires it even if a later assertion fails
    matchingVersion = { id: created.policy_version_id, version: created.version };
    expect(created.state).toBe('DRAFT');
    const validated = data<{ version: number; state: string }>(
      await api(staffA, 'POST', `/manage/policy-versions/${created.policy_version_id}/validate`, {
        expected_version: created.version,
      }),
      200,
      'validatePolicyVersion',
    );
    const approved = data<{ version: number; state: string }>(
      await api(staffB, 'POST', `/manage/policy-versions/${created.policy_version_id}/approve`, {
        expected_version: validated.version,
        reason: 'Fixture for the FIX-VS-004 Part 2a run',
      }),
      200,
      'approvePolicyVersion',
    );
    const activated = data<{ version: number; state: string }>(
      await api(staffB, 'POST', `/manage/policy-versions/${created.policy_version_id}/activate`, {
        expected_version: approved.version,
        reason: 'Fixture for the FIX-VS-004 Part 2a run',
      }),
      200,
      'activatePolicyVersion',
    );
    expect(activated.state).toBe('ACTIVE');
    const policies = data<{ policies: { name: string; active_versions: string[] }[] }>(
      await api(staffA, 'GET', '/manage/policies'),
      200,
      'listPolicies',
    ).policies;
    for (const name of [
      'fulfillment.scheduling',
      'fulfillment.booking-blocks',
      'fulfillment.matching',
      'fulfillment.eligibility-freshness',
    ]) {
      expect(policies.find((p) => p.name === name)?.active_versions, name).toHaveLength(1);
    }
  });

  test('phases 4 to 8, matching automatic: the Homeowner books a morning block, the worker job offers it, the Technician accepts, finds it in My jobs, sets the visit time, goes on the way and arrives; the Homeowner follows each step in the area time zone', async () => {
    const m = await book('morning', 0);
    requests.M = m;
    // phase 4 step 4: back on the result page the request is listed and links to its tracking page
    await home.goto(`${WEB_ORIGIN}/diagnose/result?case=${caseId}`);
    await expect(home.getByTestId('booking-request-link')).toHaveCount(1);
    await home.getByTestId('booking-request-link').click();
    await expect(home).toHaveURL(new RegExp(`/diagnose/request\\?request=${m}$`));

    // phase 5: the worker's matching job (switch on), nobody at Fixora calls anything
    const run: JobRun = await runFulfillmentJob('match');
    expect(run.result.outcome).toBe('succeeded');
    expect((await hop('match M', 'fulfillment.matching-job', run.correlation_id)).events).toEqual(
      MATCHED,
    );
    const candidates = data<{ candidates: { technician_id: string; rank: number | null }[] }>(
      await api(staffA, 'GET', `/manage/service-requests/${m}/candidates`),
      200,
      'getMatchCandidates',
    ).candidates;
    expect(candidates.map((c) => c.technician_id).sort()).toEqual(techs.map((t) => t.id).sort());
    const { technician, offer } = await offeredFor(m);
    expect(offer.state).toBe('OFFERED');
    // "Open until" two hours on (the decided expiry)
    expect(Date.parse(offer.expires_at ?? '') - Date.now()).toBeGreaterThan(115 * 60_000);
    await homeownerSees(m, 'matching', 'Looking for a technician');

    // phase 6: accept on the screen; the Homeowner's request moves to assigned
    await acceptOnScreen(technician, offer, 'M');
    await homeownerSees(m, 'assigned', 'A technician is assigned');
    expect((await fulfillmentRows(m)).assignments).toBe(1);
    // the other technician never had an offer of M
    expect((await openOffersOf(other(technician))).map((o) => o.service_request_id)).not.toContain(
      m,
    );

    // phase 7: My jobs and Set the visit time; the Homeowner sees the visit from the request
    const appointmentId = await setVisitTime(technician, m, 'M');
    await homeownerSeesVisit(m, technician, appointmentId, 'scheduled', 'Your appointment');

    // phase 8: arrived before en route is refused; then on the way and arrived from the buttons
    const page = technician.page;
    // G-FUL-007-1: days before the visit "on the way" is not offered, and a press made anyway is refused
    await expect(page.getByTestId('appointment-actions')).toBeVisible();
    await expect(page.getByTestId('en-route')).toHaveCount(0);
    const daysBefore = await api(
      technician.person,
      'POST',
      `/technician/appointments/${appointmentId}/en-route`,
      {},
    );
    expect([daysBefore.status, daysBefore.body.error?.code]).toEqual([
      409,
      'FULFILLMENT_PRECONDITION_NOT_MET',
    ]);
    await visitDayHasCome(appointmentId);
    await page.reload();
    await expect(page.getByTestId('en-route')).toBeVisible();
    await expect(page.getByTestId('arrived')).toHaveCount(0);
    const early = await api(
      technician.person,
      'POST',
      `/technician/appointments/${appointmentId}/arrived`,
      {},
    );
    expect([early.status, early.body.error?.code]).toEqual([
      409,
      'FULFILLMENT_INVALID_STATE_TRANSITION',
    ]);
    await page.getByTestId('en-route').click();
    await expect(
      page.getByRole('heading', { name: 'Marked en route. Fixora confirmed it.' }),
    ).toBeVisible();
    const enRoute = lastPost(technician.seen, new RegExp('/en-route$'), 200);
    expect((await hop('en route M', technician.name, enRoute.correlation)).events).toEqual([
      'technician_en_route',
    ]);
    await homeownerSeesVisit(
      m,
      technician,
      appointmentId,
      'enroute',
      'Your technician is on the way',
    );
    await expect(home.getByTestId('appointment-text')).toContainText('This is not live tracking.');
    await page.reload();
    await page.getByTestId('arrived').click();
    await expect(
      page.getByRole('heading', { name: 'Marked arrived. Fixora confirmed it.' }),
    ).toBeVisible();
    const arrived = lastPost(technician.seen, /\/arrived$/, 200);
    expect((await hop('arrived M', technician.name, arrived.correlation)).events).toEqual([
      'technician_arrived',
    ]);
    await homeownerSeesVisit(
      m,
      technician,
      appointmentId,
      'arrived',
      'Your technician has arrived',
    );
  });

  test('phase 5 fallback and a decline: staff drive matching by hand, the first technician declines on the screen, staff offer again, the second technician accepts and sets the visit time', async () => {
    const d = await book('afternoon', 0);
    requests.D = d;
    const started = await api(staffA, 'POST', `/manage/service-requests/${d}/start-matching`, {});
    expect(started.status).toBe(200);
    expect((await hop('start matching D', 'Staff A', correlationOf(started))).events).toEqual([
      'matching_started',
    ]);
    const generated = data<{ routed_to: string; admitted: number }>(
      await api(staffA, 'POST', `/manage/service-requests/${d}/generate-candidates`, {}),
      200,
      'generateMatchCandidates',
    );
    expect(generated).toMatchObject({ routed_to: 'OFFERING', admitted: 2 });
    const offered = await api(staffA, 'POST', `/manage/service-requests/${d}/offer`, {});
    expect(offered.status).toBe(200);
    expect((offered.body.data as { offer?: { state: string } }).offer?.state).toBe('OFFERED');
    expect((await hop('offer D (staff)', 'Staff A', correlationOf(offered))).events).toEqual([
      'job_offered',
    ]);
    const first = await offeredFor(d);

    // the first technician declines on the offer page (asked once, no reason, no free text)
    const page = first.technician.page;
    await page.goto(`${TECHNICIAN_WEB_ORIGIN}/offers/${first.offer.id}`);
    await page.getByTestId('decline').click();
    await expect(page.locator('[data-state="confirm_decline"]')).toContainText(
      'Decline this offer?',
    );
    await page.getByRole('button', { name: 'Confirm decline' }).click();
    await expect(page.locator('[data-state="declined"]')).toContainText(
      'Declined. Fixora confirmed it.',
    );
    const declined = lastPost(first.technician.seen, /\/decline$/, 200);
    expect((await hop('decline D', first.technician.name, declined.correlation)).events).toEqual([
      'job_declined',
    ]);
    // the request waits for the next offer and is listed for a person meanwhile; the homeowner still waits
    await homeownerSees(d, 'matching', 'Looking for a technician');
    const waiting = data<{ exceptions: { service_request_id: string; state: string }[] }>(
      await api(staffA, 'GET', '/manage/dispatch-exceptions'),
      200,
      'listOpenDispatchExceptions',
    ).exceptions.find((e) => e.service_request_id === d);
    expect(waiting?.state).toBe('OFFERING');

    // staff offer again: the next candidate, the other technician
    const again = await api(staffA, 'POST', `/manage/service-requests/${d}/offer`, {});
    expect(again.status).toBe(200);
    const second = await offeredFor(d);
    expect(second.technician).toBe(other(first.technician));
    await acceptOnScreen(second.technician, second.offer, 'D');
    await homeownerSees(d, 'assigned', 'A technician is assigned');
    expect((await jobsOf(first.technician)).map((j) => j.service_request_id)).not.toContain(d);
    const appointmentId = await setVisitTime(second.technician, d, 'D');
    await homeownerSeesVisit(d, second.technician, appointmentId, 'scheduled', 'Your appointment');
  });

  test('phase 9, forced failure: nobody answers, each offer expires, the worker routes the request to a person, Staff A assigns the technician whose offer expired, who finds the job in My jobs and sets the visit time', async () => {
    const f = await book('morning', 1);
    requests.F = f;
    const matched = await runFulfillmentJob('match');
    expect(matched.result.outcome).toBe('succeeded');
    const first = await offeredFor(f);
    // the first technician sees the offer in the list and leaves it alone
    await first.technician.page.goto(`${TECHNICIAN_WEB_ORIGIN}/offers`);
    await expect(
      first.technician.page.getByTestId('offer-list').getByTestId('open-offer'),
    ).toHaveCount(1);

    // the expiry job three hours on (past the two-hour expiry), then the retry job: the next candidate
    const expired = await runFulfillmentJob('expire', 180);
    expect(
      (await hop('expire F #1', 'fulfillment.matching-job', expired.correlation_id)).events,
    ).toEqual(['job_offer_expired']);
    const retried = await runFulfillmentJob('retry', 180);
    expect(
      (await hop('retry F #1', 'fulfillment.matching-job', retried.correlation_id)).events,
    ).toEqual(['job_offered']);
    const second = await offeredFor(f);
    expect(second.technician).toBe(other(first.technician));
    // the first technician's offer page says so (run sheet phase 9) and offers no answer
    await first.technician.page.goto(`${TECHNICIAN_WEB_ORIGIN}/offers/${first.offer.id}`);
    await expect(
      first.technician.page.getByRole('heading', { name: 'This offer has expired', level: 2 }),
    ).toBeVisible();
    await expect(first.technician.page.getByTestId('accept')).toHaveCount(0);
    await expect(first.technician.page.getByTestId('decline')).toHaveCount(0);

    // the second offer expires too; the retry job finds no candidate left and asks a person
    await runFulfillmentJob('expire', 360);
    const exhausted = await runFulfillmentJob('retry', 360);
    expect(
      (await hop('retry F #2', 'fulfillment.matching-job', exhausted.correlation_id)).events,
    ).toEqual(['manual_dispatch_required']);
    const listed = data<{
      exceptions: { service_request_id: string; state: string; reason: string | null }[];
    }>(
      await api(staffA, 'GET', '/manage/dispatch-exceptions'),
      200,
      'listOpenDispatchExceptions',
    ).exceptions.find((e) => e.service_request_id === f);
    expect(listed).toMatchObject({ state: 'MANUAL_DISPATCH', reason: 'CANDIDATES_EXHAUSTED' });
    await homeownerSees(f, 'manual', 'A person is looking at your request');

    // the person assigns the technician whose (first) offer expired: eligibility checked again, accepted
    const assigned = await api(staffA, 'POST', `/manage/service-requests/${f}/assign`, {
      assignee_technician_id: first.technician.id,
    });
    expect(assigned.status).toBe(200);
    expect((await hop('assign F (staff)', 'Staff A', correlationOf(assigned))).events).toEqual([
      'technician_assigned',
    ]);
    await homeownerSees(f, 'assigned', 'A technician is assigned');
    const appointmentId = await setVisitTime(first.technician, f, 'F');
    await homeownerSeesVisit(f, first.technician, appointmentId, 'scheduled', 'Your appointment');
  });

  test('phase 10: one technician presses Accept in two tabs at the same moment; one assignment, both tabs settle on accepted (the two-technician race is Part 1 test 3 and tech-003)', async ({
    browser,
  }) => {
    const r = await book('morning', 3);
    requests.R = r;
    const run = await runFulfillmentJob('match');
    expect((await hop('match R', 'fulfillment.matching-job', run.correlation_id)).events).toEqual(
      MATCHED,
    );
    const { technician, offer } = await offeredFor(r);
    const second = await signedInTab(browser, TECHNICIAN_WEB_ORIGIN, technician.person.token);
    const tabs = [technician.page, second.page];
    for (const tab of tabs) {
      await tab.goto(`${TECHNICIAN_WEB_ORIGIN}/offers/${offer.id}`);
      await expect(tab.getByTestId('accept')).toBeVisible();
    }
    await Promise.all(tabs.map((tab) => tab.getByTestId('accept').click()));
    for (const tab of tabs) {
      await expect(tab.locator('[data-state="accepted"]')).toContainText(
        'Accepted. Fixora confirmed it.',
      );
    }
    const rows = await fulfillmentRows(r);
    expect(rows.assignments).toBe(1);
    expect(rows.offers.map((o) => o.state)).toEqual(['ACCEPTED']);
    await second.context.close();
    await homeownerSees(r, 'assigned', 'A technician is assigned');
  });

  test('phase 11: a suspended assignee is frozen on the screen and refused by the server; Staff A takes the request over and assigns the other technician, who sets the visit time', async () => {
    const t = await book('morning', 2);
    requests.T = t;
    const run = await runFulfillmentJob('match');
    expect((await hop('match T', 'fulfillment.matching-job', run.correlation_id)).events).toEqual(
      MATCHED,
    );
    const { technician, offer } = await offeredFor(t);
    await acceptOnScreen(technician, offer, 'T');
    const appointmentId = await setVisitTime(technician, t, 'T');
    const page = technician.page;
    await visitDayHasCome(appointmentId);
    await page.reload();
    await expect(page.getByTestId('en-route')).toBeVisible();

    // the suspension, a real staff decision; the worker's consumers flag the visit
    await setFulfillmentConsumers(true);
    const read = data<{ version: number }>(
      await api(staffA, 'GET', `/technicians/${technician.id}`),
      200,
      'getTechnician',
    );
    data(
      await api(staffA, 'POST', `/manage/technicians/${technician.id}/suspend`, {
        expected_version: read.version,
        reason_code: 'SAFETY_INCIDENT_UNDER_REVIEW',
      }),
      200,
      'suspendTechnician',
    );
    await drainOutbox();

    // GAP-1: the page, read again, shows the visit and no action; a press made anyway is refused
    await page.reload();
    await expect(page.getByTestId('appointment-state')).toHaveText('Confirmed.');
    await expect(page.getByTestId('no-actions')).toHaveText('No change can be made from here.');
    await expect(page.getByTestId('en-route')).toHaveCount(0);
    const pressed = await api(
      technician.person,
      'POST',
      `/technician/appointments/${appointmentId}/en-route`,
      {},
    );
    expect([pressed.status, pressed.body.error?.code]).toEqual([
      403,
      'FULFILLMENT_ACTOR_NOT_PERMITTED',
    ]);

    // Find it: listed for a person, SCHEDULED, reason TECHNICIAN_SUSPENDED
    const listed = data<{
      exceptions: {
        service_request_id: string;
        state: string;
        reason: string | null;
        version: number;
      }[];
    }>(
      await api(staffA, 'GET', '/manage/dispatch-exceptions'),
      200,
      'listOpenDispatchExceptions',
    ).exceptions.find((e) => e.service_request_id === t);
    expect(listed).toMatchObject({ state: 'SCHEDULED', reason: 'TECHNICIAN_SUSPENDED' });

    // Take over at the listed version (a power action: Staff A signed in just now)
    const taken = await api(staffA, 'POST', `/manage/service-requests/${t}/take-over`, {
      expected_version: listed?.version,
      reason_code: 'ASSIGNED_TECHNICIAN_SUSPENDED',
    });
    expect(taken.status).toBe(200);
    expect(taken.body.data).toMatchObject({
      request: { state: 'MANUAL_DISPATCH' },
      ended_assignment: { end_reason: 'STAFF_TAKEOVER' },
      cancelled_appointment_ids: [appointmentId],
    });
    expect((await hop('take over T (staff)', 'Staff A', correlationOf(taken))).events).toEqual([
      'appointment_cancelled',
      'manual_dispatch_required',
    ]);
    await setFulfillmentConsumers(false);

    // the displaced technician: the visit is refused and gone from My jobs; the Homeowner waits for a person
    await page.reload();
    await expect(page.locator('[data-state="forbidden"]')).toContainText('not available to you');
    expect((await jobsOf(technician)).map((j) => j.service_request_id)).not.toContain(t);
    await homeownerSees(t, 'manual', 'A person is looking at your request');

    // Reassign: the other technician, eligibility checked again; they find T in My jobs
    const reassigned = other(technician);
    const assigned = await api(staffA, 'POST', `/manage/service-requests/${t}/assign`, {
      assignee_technician_id: reassigned.id,
    });
    expect(assigned.status).toBe(200);
    const next = await setVisitTime(reassigned, t, 'T (reassigned)');
    await homeownerSeesVisit(t, reassigned, next, 'scheduled', 'Your appointment');
    // nothing double: exactly one live assignment and no open offer per request of the journey; T
    // also holds the assignment the takeover ended
    expect(Object.keys(requests).sort()).toEqual(['D', 'F', 'M', 'R', 'T']);
    for (const [name, id] of Object.entries(requests)) {
      const rows = await fulfillmentRows(id);
      expect([rows.live_assignments, rows.assignments], name).toEqual([1, name === 'T' ? 2 : 1]);
      expect(
        rows.offers.filter((o) => o.state === 'OFFERED'),
        name,
      ).toEqual([]);
    }
  });
});
