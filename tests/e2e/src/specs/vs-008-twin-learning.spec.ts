import {
  type Browser,
  type BrowserContext,
  type Page,
  type Response,
  devices,
} from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  TECHNICIAN_WEB_ORIGIN,
  WEB_ORIGIN,
  type TestPrincipal,
  activateCompletionFixture,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  api,
  concludedCase,
  createHouseholdFor,
  createPropertyFor,
  data,
  drainOutbox,
  ensureFixtureZone,
  ensureTrade,
  expect,
  mintOpsAgent,
  mintPlatformAdmin,
  mintPrincipal,
  registerFor,
  retireCompletionFixture,
  retireSchedulingFixture,
  rowsByCorrelation,
  runHomeRedeliveries,
  seedOffers,
  setFulfillmentConsumers,
  setHomeConsumers,
  setServiceConsumers,
  staffAssign,
  test,
} from '../harness/index.js';

/**
 * FIX-VS-008 Part 2a (plan section 11; the FIX-VS-004 Part 2a precedent, founder round 20 D-1, D-12):
 * what a completed job teaches the home, on the LOCAL stack in real browsers. The Homeowner books in
 * the homeowner app, the Technician records a finding and a fitted part and completes in the
 * technician app, and the Homeowner reads the service history and the equipment page, on a desktop
 * and on a phone. NO MOCKED SERVER (`scripts/exit-journey-no-mock.test.mjs` fails if a `vs-*` spec
 * breaks this).
 *
 * Inputs no screen creates, each named here (stand-ins):
 * S1. the published result the Homeowner books from: `concludedCase` (the real Diagnosis and review
 *     routes; the processed upload row and the scripted safety answer come from the control server);
 * S2. the Technician and their company: `seedOffers` (FIX-TECH-003's fixture); staff then assign the
 *     Homeowner's real request to them through the real routes. Matching is FIX-VS-004's proof;
 * S3. the worker's consumers over Redis, fed in process by the composition's outbox dispatcher:
 *     Service Execution's, Fulfillment's and Home Intelligence's learning consumers, on for this
 *     journey only. The forced failure is one learning consumer told to refuse; the worker's
 *     `event-redelivery` job is one run on demand (`e2e-home-learning.ts`);
 * S4. the FIXTURE policy versions: technician compliance, scheduling and booking blocks, and the
 *     completion-evidence version (one after-work photo; NOT OD-W5-08's list);
 * S5. the visit time and the arrival, set through the real technician routes, not the screens
 *     (FIX-VS-004 and FIX-VS-005 prove those screens).
 * The outcome leg is left out: no route records one (OD-SVC-002-02, OD-SVC-002-03), so the history
 * says that none is recorded. The one price is the scope price, TEST DATA.
 */
const COMPLETED = 'home-intelligence.work-completed';
const FACTS = 'home-intelligence.part-installed-equipment-facts';
const SLOW = { timeout: 30_000 } as const;
const PHONE = devices['Pixel 7'];

interface Tab {
  readonly context: BrowserContext;
  readonly page: Page;
}
interface Seen {
  readonly path: string;
  readonly status: number;
  readonly correlation: string | undefined;
}
interface Job {
  readonly requestId: string;
  readonly technician: TestPrincipal;
  readonly tab: Tab;
  readonly posts: Seen[];
  readonly workOrderId: string;
}
interface History {
  readonly entries: readonly {
    readonly work_order_id: string;
    readonly source_type: string;
    readonly outcomes: readonly unknown[];
  }[];
}
interface Failure {
  readonly job_type: string;
  readonly job_id: string;
  readonly status: string;
  readonly attempt_count: number;
  readonly ops_case_id: string | null;
}

/** Every POST a page made to the API, with the status and the correlation id the server answered. */
function recordPosts(page: Page): Seen[] {
  const seen: Seen[] = [];
  page.on('response', (response: Response) => {
    const url = new URL(response.url());
    if (url.origin !== API_ORIGIN || response.request().method() !== 'POST') return;
    seen.push({
      path: url.pathname.replace('/api/v1', ''),
      status: response.status(),
      correlation: response.headers()['x-correlation-id'],
    });
  });
  return seen;
}

/** The evidence table of the journey (stdout at the end): one row per hop. */
const evidence: string[] = [];

/** The outbox events and audit actions one correlation id left; recorded as one hop. */
async function hop(
  name: string,
  actor: string,
  correlation: string | undefined,
): Promise<{ events: string[]; audit: string[] }> {
  expect(correlation, `${name}: a correlation id was answered`).toMatch(/^[0-9a-f-]{36}$/);
  const rows = await rowsByCorrelation(correlation ?? '');
  const events = rows.outbox.map((r) => r.event_type.split('.').at(-1) ?? '').sort();
  const audit = rows.audit.map((r) => r.action);
  evidence.push(`${name} | ${actor} | ${correlation ?? ''} | ${events.join(',') || '(none)'}`);
  return { events, audit };
}
async function posted(posts: readonly Seen[], end: string, name: string, actor: string) {
  const hit = posts.findLast((p) => p.path.endsWith(end));
  if (hit === undefined) throw new Error(`no POST ...${end} was sent`);
  expect([200, 201], `POST ${hit.path}`).toContain(hit.status);
  return hop(name, actor, hit.correlation);
}
const correlationOf = (answer: { body: unknown }): string | undefined =>
  (answer.body as { meta?: { correlation_id?: string } }).meta?.correlation_id;

async function openTab(browser: Browser, origin: string, token: string, phone = false) {
  const context = await browser.newContext({
    ...(phone ? PHONE : {}),
    serviceWorkers: 'block',
  });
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

test.describe
  .serial('FIX-VS-008 Part 2a: a completed job teaches the home, in two browsers, local stack', () => {
  test.setTimeout(240_000);

  const stamp = String(Date.now());
  const OLD_SERIAL = `HOME-${stamp}`;
  const SERIAL = `TECH-${stamp}`;
  const MODEL = `BM-${stamp}`;
  const tabs: Tab[] = [];
  let owner: TestPrincipal;
  let staff: TestPrincipal;
  let home: Tab;
  let phone: Tab;
  let homePosts: Seen[];
  let propertyId = '';
  let equipmentId = '';
  let caseId = '';
  let jobA: Job;
  let jobB: Job;
  const finding = `Cracked inducer housing ${stamp}`;
  const part = `Inducer motor ${stamp}`;

  const tab = async (browser: Browser, origin: string, token: string, small = false) => {
    const made = await openTab(browser, origin, token, small);
    tabs.push(made);
    return made;
  };
  const historyUrl = () => `${WEB_ORIGIN}/history?property=${propertyId}`;
  const history = async (): Promise<History> =>
    data<History>(
      await api(owner, 'GET', `/properties/${propertyId}/service-history`),
      200,
      'listServiceHistory',
    );
  const failuresOf = async (consumer: string, status: string): Promise<Failure[]> =>
    data<{ job_failures: Failure[] }>(
      await api(
        staff,
        'GET',
        `/manage/job-failures?job_type=event-consumer:${consumer}&status=${status}`,
      ),
      200,
      'listJobFailures',
    ).job_failures;

  /** The Homeowner books on the screens; staff assign the Technician; the work order waits. */
  const book = async (browser: Browser, nth: number, name: string): Promise<Job> => {
    const { page } = home;
    await page.goto(`${WEB_ORIGIN}/diagnose/result?case=${caseId}`);
    await page.getByTestId('booking-entry').click(SLOW);
    const block = page.locator('label').filter({ hasText: 'morning' }).nth(nth);
    await block.getByTestId('booking-window').check(SLOW);
    await page.getByTestId('booking-review-button').click();
    await page.getByTestId('booking-send').click();
    await expect(page).toHaveURL(/\/diagnose\/request\?request=[0-9a-f-]{36}$/, SLOW);
    const requestId = new URL(page.url()).searchParams.get('request') ?? '';
    const booked = await posted(homePosts, '/service-requests', `${name}: book`, 'Homeowner');
    expect(booked.events).toEqual(['service_requested']);

    const seeded = (await seedOffers(1)).offers[0]; // S2
    if (seeded === undefined) throw new Error('no technician was seeded');
    const { technician } = seeded;
    // staff take the request up, find nobody to offer it to, and assign the technician by hand
    const matching = `/manage/service-requests/${requestId}/start-matching`;
    data(await api(staff, 'POST', matching, {}), 200, 'startMatching');
    await staffAssign(requestId, seeded.technicianId);
    const { availability_windows: windows } = data<{
      availability_windows: { starts_at: string }[];
    }>(
      await api(technician, 'GET', `/technician/service-requests/${requestId}/assignment`),
      200,
      'getAssignment',
    );
    // S5: a 120-minute arrival window (the fixture version's value) inside the booked block
    const starts = Date.parse(windows[0]?.starts_at ?? '') + 30 * 60_000;
    const { appointment } = data<{ appointment: { id: string } }>(
      await api(technician, 'POST', `/technician/service-requests/${requestId}/appointment`, {
        window_starts_at: new Date(starts).toISOString(),
        window_ends_at: new Date(starts + 120 * 60_000).toISOString(),
      }),
      201,
      'scheduleAppointment',
    );
    await drainOutbox();
    for (const step of ['en-route', 'arrived']) {
      const path = `/technician/appointments/${appointment.id}/${step}`;
      data(await api(technician, 'POST', path, {}), 200, step);
    }
    await drainOutbox();
    const listed = data<{ work_orders: { id: string; state: string }[] }>(
      await api(owner, 'GET', `/service-requests/${requestId}/work-orders`),
      200,
      'listWorkOrdersOfRequest',
    ).work_orders;
    expect(listed.map((w) => w.state)).toEqual(['CREATED']);
    const opened = await tab(browser, TECHNICIAN_WEB_ORIGIN, technician.token);
    return {
      requestId,
      technician,
      tab: opened,
      posts: recordPosts(opened.page),
      workOrderId: listed[0]?.id ?? '',
    };
  };

  /** The Technician, on the screens: accept, one finding, the scope and its price, start the work. */
  const begin = async (job: Job, words: string, name: string) => {
    const { page } = job.tab;
    const url = (screen: string) => `${TECHNICIAN_WEB_ORIGIN}/jobs/${job.requestId}/${screen}`;
    await page.goto(url('findings'));
    await page.getByTestId('accept-work-order').click(SLOW);
    await expect(page.getByTestId('finding-result')).toContainText('Job accepted', SLOW);
    await page.getByTestId('finding-input').fill(words);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-result')).toContainText('Finding saved.', SLOW);
    expect((await posted(job.posts, '/findings', `${name}: finding`, 'Technician')).events).toEqual(
      ['technician_finding_recorded'],
    );
    await page.goto(url('scope'));
    await page.getByTestId('scope-input').fill(`Replace the inducer motor ${stamp}`);
    await page.getByTestId('scope-labor').fill('125.50');
    await page.getByTestId('confirm-scope').click();
    await page.getByTestId('scope-confirm-yes').click();
    await expect(page.getByTestId('scope-result')).toContainText('Scope confirmed.', SLOW);
    await page.getByTestId('start-work').click();
    await expect(page.getByTestId('scope-result')).toContainText('Work started.', SLOW);
  };

  /** The Technician, on the screens: the after-work photo, then complete. */
  const complete = async (job: Job, name: string) => {
    const { page } = job.tab;
    await page.goto(`${TECHNICIAN_WEB_ORIGIN}/jobs/${job.requestId}/evidence`);
    await page.getByTestId('evidence-kind-AFTER').check(SLOW);
    await page.getByTestId('evidence-file').setInputFiles({
      name: 'after.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.alloc(4096, 0xff),
    });
    await page.getByTestId('evidence-send').click();
    await expect(page.getByTestId('evidence-result')).toContainText('Photo attached.', SLOW);
    await page.goto(`${TECHNICIAN_WEB_ORIGIN}/jobs/${job.requestId}/complete`);
    await page.getByTestId('completion-open').click(SLOW);
    await page.getByTestId('completion-confirm-yes').click();
    await expect(page.getByTestId('completion-result')).toContainText('Work completed.', SLOW);
    const done = await posted(job.posts, '/complete', `${name}: complete`, 'Technician');
    expect(done.events).toContain('work_completed');
  };

  const workState = async (job: Job): Promise<string | undefined> =>
    data<{ work_orders: { state: string }[] }>(
      await api(owner, 'GET', `/service-requests/${job.requestId}/work-orders`),
      200,
      'listWorkOrdersOfRequest',
    ).work_orders[0]?.state;

  test.beforeAll(async ({ browser }) => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
    await activateCompletionFixture();
    await setServiceConsumers(true);
    await setFulfillmentConsumers(true);
    await setHomeConsumers(true);
    await ensureFixtureZone();
    staff = await mintPlatformAdmin();
    owner = await mintPrincipal('homeowner');
    const householdId = await createHouseholdFor(owner);
    propertyId = await createPropertyFor(owner, householdId);
    const system = data<{ version: number; system: { system_id: string } }>(
      await api(owner, 'POST', `/properties/${propertyId}/systems`, {
        expected_version: 1,
        category_key: 'heating_cooling',
      }),
      201,
      'addPropertySystem',
    );
    const item = data<{ version: number; equipment: { equipment_id: string } }>(
      await api(owner, 'POST', `/properties/${propertyId}/equipment`, {
        expected_version: system.version,
        system_id: system.system.system_id,
        category_key: 'furnace',
      }),
      201,
      'addEquipment',
    );
    equipmentId = item.equipment.equipment_id;
    // what the home believes before the job: the Homeowner's own word for the serial number
    data(
      await api(
        owner,
        'POST',
        `/properties/${propertyId}/equipment/${equipmentId}/identification`,
        { expected_version: item.version, identifier_type: 'serial', value: OLD_SERIAL },
      ),
      201,
      'identifyEquipment',
    );
    await ensureTrade(staff, 'PLUMBING');
    caseId = await concludedCase(owner, staff, 'PLUMBING', { propertyId, equipmentId });
    home = await tab(browser, WEB_ORIGIN, owner.token);
    homePosts = recordPosts(home.page);
    phone = await tab(browser, WEB_ORIGIN, owner.token, true);
  });

  test.afterAll(async () => {
    // every clean-up step runs, whatever an earlier one or a failed test left
    const failures: unknown[] = [];
    const steps: (() => Promise<unknown>)[] = [
      () => setHomeConsumers(false),
      () => setServiceConsumers(false),
      () => setFulfillmentConsumers(false),
      () => retireCompletionFixture(),
      () => retireSchedulingFixture(),
      ...tabs.map((t) => () => t.context.close()),
    ];
    for (const step of steps) {
      try {
        await step();
      } catch (error) {
        failures.push(error);
      }
    }
    process.stdout.write(`FIX-VS-008 Part 2a evidence\n${evidence.join('\n')}\n`);
    if (failures.length > 0) throw failures[0];
  });

  test('1. before the job the history is empty and the serial number is the Homeowner’s own word; the Technician records a finding and a part fitted to the furnace and completes on the screens', async ({
    browser,
  }) => {
    await home.page.goto(historyUrl());
    await expect(home.page.getByTestId('history-empty')).toBeVisible(SLOW);
    await home.page.goto(`${WEB_ORIGIN}/property/equipment/${equipmentId}?property=${propertyId}`);
    const serial = home.page.locator('summary').filter({ hasText: 'Serial number' });
    await expect(serial).toContainText(OLD_SERIAL, SLOW);
    await expect(serial).toContainText('Provided by you');

    jobA = await book(browser, 0, 'job A');
    await begin(jobA, finding, 'job A');
    const { page } = jobA.tab;
    await page.goto(`${TECHNICIAN_WEB_ORIGIN}/jobs/${jobA.requestId}/parts`);
    await page.getByTestId('part-description').fill(part);
    await page.getByTestId('part-quantity').fill('1');
    await page.getByTestId('part-model').fill(MODEL);
    await page.getByTestId('part-serial').fill(SERIAL);
    const furnace = page.locator('label').filter({ hasText: 'Equipment item 1, furnace' });
    await furnace.click();
    await expect(page.getByTestId('part-equipment-1')).toBeChecked();
    await page.getByTestId('record-part').click();
    await expect(page.getByTestId('part-result')).toContainText('Part recorded.', SLOW);
    expect((await posted(jobA.posts, '/parts', 'job A: part', 'Technician')).events).toEqual([
      'part_installed',
    ]);

    // the work is not completed yet, so the history still shows nothing
    await drainOutbox();
    await home.page.goto(historyUrl());
    await expect(home.page.getByTestId('history-empty')).toBeVisible(SLOW);
    await complete(jobA, 'job A');
    await drainOutbox();
  });

  for (const size of ['desktop', 'phone'] as const) {
    test(`2. the Homeowner reads what the job taught the home (${size}): one visit with the finding and the part, confirmed by the technician, no outcome and no price; the furnace shows the confirmed serial and model, and the old serial stays in its history`, async () => {
      const { page } = size === 'phone' ? phone : home;
      await page.goto(historyUrl());
      const entry = page.getByTestId('history-entry');
      await expect(entry).toHaveCount(1, SLOW);
      await expect(entry.getByTestId('history-finding')).toHaveCount(1);
      await expect(entry.getByTestId('history-finding')).toContainText(finding);
      await expect(entry.getByTestId('history-part')).toHaveCount(1);
      await expect(entry.getByTestId('history-part')).toContainText(part);
      // the visit, the finding and the part each say who confirmed them
      await expect(entry.getByTestId('history-provenance')).toHaveText(
        Array.from({ length: 3 }, () => 'Confirmed by your technician'),
      );
      await expect(entry).toContainText('No outcome is recorded yet.');
      await expect(page.locator('main')).not.toContainText(/price|amount|\$|USD|125\.50/i);

      await page.goto(`${WEB_ORIGIN}/property/equipment/${equipmentId}?property=${propertyId}`);
      const facts = page.locator('summary');
      const serial = facts.filter({ hasText: 'Serial number' });
      await expect(serial).toHaveCount(1, SLOW);
      await expect(serial).toContainText(SERIAL);
      await expect(serial).toContainText('Confirmed by a technician');
      const model = facts.filter({ hasText: 'Model' });
      await expect(model).toContainText(MODEL);
      await expect(model).toContainText('Confirmed by a technician');
      // the old statement is replaced, never erased
      const item = page.locator('li').filter({ has: serial }).last();
      await item.getByRole('button', { name: 'Show history' }).click();
      const past = page.getByRole('list', { name: 'History of this fact, oldest first' });
      await expect(past.locator('li')).toHaveCount(2);
      await expect(past.locator('li').nth(0)).toHaveAttribute('data-superseded', 'true');
      await expect(past.locator('li').nth(0)).toContainText('Provided by you');
      await expect(past.locator('li').nth(1)).toHaveAttribute('data-superseded', 'false');
      await expect(past.locator('li').nth(1)).toContainText('Confirmed by a technician');
    });
  }

  test('3. another homeowner reads nothing of the home, and neither does the Technician', async ({
    browser,
  }) => {
    const stranger = await mintPrincipal('homeowner');
    await registerFor(stranger);
    for (const other of [stranger, jobA.technician]) {
      for (const path of ['service-history', `equipment/${equipmentId}`]) {
        const answer = await api(other, 'GET', `/properties/${propertyId}/${path}`);
        expect([path, answer.status, answer.body.error?.code]).toEqual([
          path,
          404,
          'HOME_PROPERTY_NOT_FOUND',
        ]);
      }
    }
    const { page } = await tab(browser, WEB_ORIGIN, stranger.token);
    const read = page.waitForResponse((r) => r.url().includes('/service-history'));
    await page.goto(historyUrl());
    expect((await read).status()).toBe(404);
    await expect(page.locator('main')).toBeVisible();
    await expect(page.getByTestId('history-entry')).toHaveCount(0);
    for (const words of [finding, part]) {
      await expect(page.locator('body')).not.toContainText(words);
    }
  });

  test('4. forced failure: the second visit cannot be written to the history, and the completed work stands; a platform administrator finds the failure and sends the event again with a reason; the visit then appears', async ({
    browser,
  }) => {
    const words = `Loose flue joint ${stamp}`;
    jobB = await book(browser, 1, 'job B');
    await begin(jobB, words, 'job B');
    await setHomeConsumers(true, COMPLETED);
    await complete(jobB, 'job B');
    await drainOutbox();

    // the repair stands for both people; only the history is behind
    expect(await workState(jobB)).toBe('COMPLETED');
    await home.page.goto(`${WEB_ORIGIN}/diagnose/request?request=${jobB.requestId}`);
    await expect(home.page.getByTestId('service-work-title')).toHaveText(
      'The work is recorded as complete',
      SLOW,
    );
    await home.page.goto(historyUrl());
    await expect(home.page.getByTestId('history-entry')).toHaveCount(1, SLOW);
    await expect(home.page.locator('body')).not.toContainText(words);

    // the runbook's step 1: the open failure names the consumer and the event, and no case
    const open = await failuresOf(COMPLETED, 'open');
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ status: 'open', attempt_count: 3, ops_case_id: null });
    expect(await failuresOf(FACTS, 'open')).toEqual([]);
    const eventId = open[0]?.job_id ?? '';
    const ask = { event_id: eventId, consumer: COMPLETED, reason: 'The history was repaired' };

    // only a platform administrator may read the failure or ask
    const agent = await mintOpsAgent();
    for (const other of [owner, jobB.technician, agent.principal]) {
      expect((await api(other, 'GET', '/manage/job-failures?status=open')).status).toBe(403);
      expect((await api(other, 'POST', '/manage/event-redeliveries', ask)).status).toBe(403);
    }

    /** Ask, run the job once, and read the request's outcome, as the runbook does. */
    const redeliver = async (name: string) => {
      const asked = await api(staff, 'POST', '/manage/event-redeliveries', ask);
      const redelivery = data<{ redelivery_id: string; status: string }>(
        asked,
        202,
        'requestEventRedelivery',
      );
      expect(redelivery.status).toBe('REQUESTED');
      const { audit } = await hop(name, 'Platform administrator', correlationOf(asked));
      expect(audit).toContain('event.redelivery.request');
      const [outcome] = await runHomeRedeliveries();
      const read = data<{ status: string }>(
        await api(staff, 'GET', `/manage/event-redeliveries/${redelivery.redelivery_id}`),
        200,
        'getEventRedelivery',
      );
      expect(read.status).toBe(outcome);
      return outcome;
    };

    // asked before the cause is fixed: it fails again, the record stays open, nothing appears
    expect(await redeliver('ask while still broken')).toBe('FAILED');
    expect(await failuresOf(COMPLETED, 'open')).toHaveLength(1);
    expect((await history()).entries).toHaveLength(1);

    // the cause is fixed, then asked again: applied once
    await setHomeConsumers(true);
    expect(await redeliver('ask after the repair')).toBe('DELIVERED');
    expect(await failuresOf(COMPLETED, 'open')).toEqual([]);
    expect((await failuresOf(COMPLETED, 'resolved')).map((f) => f.job_id)).toEqual([eventId]);
    for (const { page } of [home, phone]) {
      await page.goto(historyUrl());
      await expect(page.getByTestId('history-entry')).toHaveCount(2, SLOW);
      // newest first: the repaired visit leads, with the finding recorded before the failure
      await expect(page.getByTestId('history-entry').first()).toContainText(words);
    }
    // a third request changes nothing
    expect(await redeliver('ask once more')).toBe('ALREADY_APPLIED');
    expect((await history()).entries.map((e) => e.work_order_id)).toEqual([
      jobB.workOrderId,
      jobA.workOrderId,
    ]);
    expect(await workState(jobB)).toBe('COMPLETED');
  });
});
