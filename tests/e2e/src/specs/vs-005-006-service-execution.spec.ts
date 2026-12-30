import type { Browser, BrowserContext, CDPSession, Page, Response } from '@playwright/test';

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
  createHouseholdFor,
  createPropertyFor,
  data,
  drainOutbox,
  ensureFixtureZone,
  expect,
  fulfillmentRows,
  mintPlatformAdmin,
  mintPrincipal,
  retireCompletionFixture,
  retireSchedulingFixture,
  rowsByCorrelation,
  seedVisit,
  setFulfillmentConsumers,
  setServiceConsumers,
  test,
} from '../harness/index.js';

/**
 * FIX-VS-005 and FIX-VS-006 Part 2a (the FIX-VS-004 Part 2a precedent, founder round 20 D-1, D-12):
 * the service execution and scope change journey of the two requirements' Part 2 checklists, on the
 * LOCAL stack in real browsers: a Homeowner context in the homeowner app and a Technician context in
 * the technician app, the named engineer's steps (OD-W5-02 option A) as real calls to the real
 * `/manage` routes under a staff principal (no Operations screen before Wave 8). NO MOCKED SERVER: no
 * `page.route`, no `route.fulfill`, no stub route set; every screen reads and writes through the real
 * E2E composition (real Fulfillment, Service Execution, Trust & Risk and Home Intelligence over
 * PostgreSQL, the real Authorizer, the loopback object store). `scripts/exit-journey-no-mock.test.mjs`
 * fails if a `vs-*` spec breaks this.
 *
 * Inputs no route or screen creates, each named here (stand-ins):
 * S1. the arrived visit's request, offer and technician: `seedVisit` (FIX-TECH-003's fixture through
 *     the control server; the technician accepts the offer and sets the visit time through the real
 *     routes). Booking, matching and dispatch are FIX-VS-004's proof, not repeated here;
 * S2. the worker's consumers over Redis, fed in process by the composition's outbox dispatcher:
 *     Service Execution's (`TECHNICIAN_ASSIGNED` creates the work order, `TECHNICIAN_ARRIVED` records
 *     the visit, `POST /service/consumers`) and Fulfillment's (`WORK_COMPLETED` ends the assignment,
 *     `POST /fulfillment/consumers`), both switched on for this journey only;
 * S3. the FIXTURE policy versions from the control server: technician compliance, scheduling, and the
 *     completion-evidence version (one after-work photo: the FIX-SVC-002 review M4 test value, NOT
 *     OD-W5-08's list, which is not supplied), activated only after the fail-closed refusal is shown;
 * S4. the task: no technician screen records a task (product gap, plan section 10), so the
 *     technician's task goes through the REAL technician route `recordWorkTask` with the same token.
 * The one amount is the technician's scope price, entered on the screen as TEST DATA (G-VS-005-1,
 * adopted provisionally 2026-12-01: every scope carries a price since OD-SVC-006-02 option B).
 */
const SVC = 'fixora.service_execution.';
const FUL = 'fixora.marketplace_fulfillment.';
/** A 3G-like link for the technician's findings leg (Chrome DevTools units: bytes per second). */
const THROTTLE = {
  offline: false,
  latency: 300,
  downloadThroughput: 187_500,
  uploadThroughput: 93_750,
} as const;
const SLOW = { timeout: 30_000 } as const;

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

const posts = (seen: readonly Seen[], pattern: RegExp): Seen[] =>
  seen.filter((s) => s.method === 'POST' && pattern.test(s.path));

/**
 * Exactly ONE matching POST, counted only after the page's network has gone quiet, so a late
 * duplicate from a double tap is caught rather than missed by an early count.
 */
async function onlyOne(page: Page, seen: readonly Seen[], pattern: RegExp): Promise<void> {
  await expect.poll(() => posts(seen, pattern).length, { timeout: 5_000 }).toBeGreaterThan(0);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(500);
  expect(posts(seen, pattern)).toHaveLength(1);
}

/** The evidence table of the journey (stdout at the end): one row per hop. */
const evidence: { hop: string; actor: string; correlation: string; events: string[] }[] = [];

/** The outbox event types and audit actions one correlation id left; recorded as one hop. */
async function hop(
  name: string,
  actor: string,
  correlation: string | undefined,
): Promise<{ events: string[]; audit: string[] }> {
  expect(correlation, `${name}: a correlation id was answered`).toMatch(/^[0-9a-f-]{36}$/);
  const rows = await rowsByCorrelation(correlation ?? '');
  // sorted: the rows of one transaction share `recorded_at`, so their read order is not defined
  const events = rows.outbox
    .map((r) => r.event_type.replace(SVC, '').replace(FUL, 'fulfillment.'))
    .sort();
  evidence.push({ hop: name, actor, correlation: correlation ?? '', events });
  return { events, audit: rows.audit.map((r) => r.action) };
}

/** The correlation id of an API answer the spec itself made (staff calls, the task stand-in). */
const correlationOf = (answer: { body: unknown }): string | undefined =>
  (answer.body as { meta?: { correlation_id?: string } }).meta?.correlation_id;

async function signedIn(page: Page, origin: string, token: string): Promise<void> {
  await page.goto(`${origin}/health`);
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, token] as const,
  );
}

async function newTab(
  browser: Browser,
  origin: string,
  token: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  await signedIn(page, origin, token);
  return { context, page };
}

/** Chromium's own network throttling on one tab (DevTools protocol), the "throttled connection". */
async function throttle(context: BrowserContext, page: Page): Promise<CDPSession> {
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', THROTTLE);
  return cdp;
}

interface WorkOrder {
  readonly id: string;
  readonly version: number;
  readonly state: string;
}
interface ScopeVersion {
  readonly id: string;
  readonly version_number: number;
  readonly work_description: string;
  readonly price?: { total: { amount_minor: number; currency: string } } | null;
}
interface TechnicianScope {
  readonly current: ScopeVersion | null;
  readonly pending_change: { id: string; version: number } | null;
  readonly work_order_version: number;
  readonly rejection_path: { choice: string; confirmed_at: string | null } | null;
}
interface Completion {
  readonly can_complete_work: boolean;
  readonly completion_check: { status: string; missing_kinds: string[] };
}

/** Every page of a staff list (keyset `after`), as the named engineer reads it. */
async function staffList(
  staff: TestPrincipal,
  path: string,
  key: string,
): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  let after: string | null = null;
  do {
    const query: string = after === null ? '' : `?after=${after}`;
    const answer: Record<string, unknown> = data<Record<string, unknown>>(
      await api(staff, 'GET', `${path}${query}`),
      200,
      path,
    );
    rows.push(...(answer[key] as Record<string, unknown>[]));
    after = (answer.next_after as string | null | undefined) ?? null;
  } while (after !== null);
  return rows;
}

const code = (answer: { status: number; body: { error?: { code?: string } } }) => [
  answer.status,
  answer.body.error?.code,
];

test.describe
  .serial('FIX-VS-005 and FIX-VS-006 Part 2a: service execution and scope change in two browsers, local stack', () => {
  test.setTimeout(240_000);

  let owner: TestPrincipal;
  let technician: TestPrincipal;
  let staff: TestPrincipal;
  let requestId = '';
  let appointmentId = '';
  let workOrderId = '';
  let home: { context: BrowserContext; page: Page; seen: Seen[] };
  let tech: { context: BrowserContext; page: Page; seen: Seen[] };
  const findingWords: string[] = [];
  let firstScope = '';
  let v1 = '';
  let v2 = '';
  let partWords = '';

  const base = () => `/technician/work-orders/${workOrderId}`;
  const techUrl = (screen: string) => `${TECHNICIAN_WEB_ORIGIN}/jobs/${requestId}/${screen}`;
  const requestPage = () => `${WEB_ORIGIN}/diagnose/request?request=${requestId}`;
  const techScope = async (): Promise<TechnicianScope> =>
    data<TechnicianScope>(
      await api(technician, 'GET', `${base()}/scope`),
      200,
      'getCurrentScopeAsTechnician',
    );
  const techWorkOrder = async (): Promise<WorkOrder> =>
    data<WorkOrder>(await api(technician, 'GET', base()), 200, 'getWorkOrderAsTechnician');
  const completion = async (): Promise<Completion> =>
    data<Completion>(
      await api(technician, 'GET', `${base()}/evidence`),
      200,
      'getCompletionEvidence',
    );

  /** Homeowner: the request page's work status (OD-W5-10 A), as the server's state says. */
  const homeownerSees = async (title: string) => {
    await home.page.goto(requestPage());
    await expect(home.page.getByTestId('service-work-title')).toHaveText(title, SLOW);
  };

  test.beforeAll(async ({ browser }) => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
    // fail closed first (OD-W5-08): no completion-evidence version until the refusal has been shown
    await retireCompletionFixture();
    await setServiceConsumers(true);
    await setFulfillmentConsumers(true);
    await ensureFixtureZone();
    owner = await mintPrincipal('homeowner');
    const householdId = await createHouseholdFor(owner);
    const propertyId = await createPropertyFor(owner, householdId);
    staff = await mintPlatformAdmin();
    const visit = await seedVisit({ requester: owner, propertyId });
    requestId = visit.requestId;
    appointmentId = visit.appointmentId;
    technician = visit.technician;
    const h = await newTab(browser, WEB_ORIGIN, owner.token);
    home = { ...h, seen: recordApi(h.page) };
    const t = await newTab(browser, TECHNICIAN_WEB_ORIGIN, technician.token);
    tech = { ...t, seen: recordApi(t.page) };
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
    await step(() => setServiceConsumers(false));
    await step(() => setFulfillmentConsumers(false));
    await step(() => retireCompletionFixture());
    await step(() => retireSchedulingFixture());
    // `home` and `tech` are unset when beforeAll failed before them
    await step(async () => (home as typeof home | undefined)?.context.close());
    await step(async () => (tech as typeof tech | undefined)?.context.close());
    // the evidence table of the completion record
    process.stdout.write(
      `FIX-VS-005/006 Part 2a evidence\n${evidence.map((e) => `${e.hop} | ${e.actor} | ${e.correlation} | ${e.events.join(',') || '(none)'}`).join('\n')}\n`,
    );
    if (failures.length > 0) throw failures[0];
  });

  test('1. the work order comes from the assignment (the worker consumer), the staff fallback returns the same one; the Technician goes on the way and arrives on the screen; the Homeowner follows', async () => {
    await drainOutbox();
    const listed = data<{ work_orders: WorkOrder[] }>(
      await api(owner, 'GET', `/service-requests/${requestId}/work-orders`),
      200,
      'listWorkOrdersOfRequest',
    ).work_orders;
    expect(listed).toHaveLength(1);
    expect(listed[0]?.state).toBe('CREATED');
    workOrderId = listed[0]?.id ?? '';
    // OD-W5-02 A: the named engineer's createWorkOrder answers the existing one, unchanged (200)
    const assignment = data<{ assignments: { id: string; service_request_id: string }[] }>(
      await api(technician, 'GET', '/technician/assignments'),
      200,
      'listMyAssignments',
    ).assignments.find((a) => a.service_request_id === requestId);
    const fallback = await api(staff, 'POST', '/manage/work-orders', {
      assignment_id: assignment?.id,
    });
    expect(fallback.status).toBe(200);
    expect((fallback.body.data as { work_order: WorkOrder }).work_order.id).toBe(workOrderId);
    expect(
      (await hop('staff createWorkOrder (exists)', 'staff', correlationOf(fallback))).events,
    ).toEqual([]);

    const { page } = tech;
    await page.goto(`${TECHNICIAN_WEB_ORIGIN}/schedule/${appointmentId}`);
    await expect(page.getByTestId('en-route')).toBeVisible();
    await expect(page.getByTestId('arrived')).toHaveCount(0);
    await page.getByTestId('en-route').click();
    await expect(
      page.getByRole('heading', { name: 'Marked en route. Fixora confirmed it.' }),
    ).toBeVisible();
    const enRoute = lastPost(tech.seen, new RegExp('/en-route$'), 200);
    expect((await hop('en route', 'technician', enRoute.correlation)).events).toEqual([
      'fulfillment.technician_en_route',
    ]);
    await home.page.goto(requestPage());
    await expect(home.page.getByTestId('appointment')).toHaveAttribute(
      'data-outcome',
      'enroute',
      SLOW,
    );
    await page.reload();
    await page.getByTestId('arrived').click();
    await expect(
      page.getByRole('heading', { name: 'Marked arrived. Fixora confirmed it.' }),
    ).toBeVisible();
    const arrived = lastPost(tech.seen, /\/arrived$/, 200);
    expect((await hop('arrived', 'technician', arrived.correlation)).events).toEqual([
      'fulfillment.technician_arrived',
    ]);
    await drainOutbox(); // the TECHNICIAN_ARRIVED consumer has run before the next read
    await homeownerSees('Your technician has not confirmed the work yet');
    await expect(home.page.getByTestId('appointment')).toHaveAttribute('data-outcome', 'arrived');
  });

  test('2. VS-005: on a throttled link the Technician accepts and records a finding, shown apart from the AI hypothesis; offline a second finding is kept (offline queue), replayed once at sign-in and listed confirmed in the Sync Center; the Homeowner reads no finding before completion', async () => {
    const cdp = await throttle(tech.context, tech.page);
    const { page } = tech;
    await page.goto(techUrl('findings'));
    await expect(page.getByRole('heading', { name: 'Findings', level: 1 })).toBeVisible(SLOW);
    await expect(page.getByTestId('ai-hypothesis')).toContainText(
      'AI hypothesis: not a finding',
      SLOW,
    );
    await page.getByTestId('accept-work-order').dblclick();
    await expect(page.getByTestId('finding-result')).toContainText(
      'Job accepted and your review started. Fixora confirmed it.',
      SLOW,
    );
    await onlyOne(page, tech.seen, /\/accept$/);
    const accepted = lastPost(tech.seen, /\/work-orders\/[^/]+\/accept$/, 200);
    expect((await hop('accept work order', 'technician', accepted.correlation)).events).toContain(
      'work_order_accepted',
    );

    const first = `Cracked P-trap under the kitchen sink ${String(Date.now())}`;
    await page.getByTestId('finding-input').fill(first);
    await page.getByTestId('save-finding').dblclick();
    await expect(page.getByTestId('finding-result')).toContainText(
      'Finding saved. Fixora confirmed it.',
      SLOW,
    );
    await onlyOne(page, tech.seen, /\/findings$/);
    const saved = lastPost(tech.seen, /\/findings$/, 200);
    expect((await hop('finding (throttled)', 'technician', saved.correlation)).events).toEqual([
      'technician_finding_recorded',
    ]);
    findingWords.push(first);
    await expect(page.getByTestId('findings-list').getByTestId('finding-text')).toHaveText([first]);
    await expect(page.getByTestId('ai-hypothesis')).not.toContainText(first);

    // offline: the second finding is kept on the device and nothing is sent
    await tech.context.setOffline(true);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
    const second = `Water stain on the cabinet floor ${String(Date.now())}`;
    const before = tech.seen.length;
    await page.getByTestId('finding-input').fill(second);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-result')).toHaveAttribute(
      'data-finding-state',
      'queued',
    );
    await expect(page.getByTestId('finding-result')).toContainText(
      'Kept on this device, not sent yet',
    );
    expect(tech.seen.slice(before).filter((s) => s.method === 'POST')).toEqual([]);
    await cdp.detach();

    // the tab closes offline; the device comes back on the same throttled link; signed in, the
    // app replays the kept finding once and the Sync Center lists it as confirmed
    await page.close();
    await tech.context.setOffline(false);
    const next = await tech.context.newPage();
    tech.page = next;
    tech.seen = recordApi(next);
    await throttle(tech.context, next);
    await signedIn(next, TECHNICIAN_WEB_ORIGIN, technician.token);
    await next.goto(`${TECHNICIAN_WEB_ORIGIN}/sync`);
    await expect(next.getByRole('heading', { name: 'Sync', level: 1 })).toBeVisible(SLOW);
    await expect(next.getByTestId('sync-confirmed-item')).toContainText(
      'Finding saved. Fixora confirmed it.',
      SLOW,
    );
    await expect(next.getByTestId('sync-waiting')).toHaveCount(0);
    await onlyOne(next, tech.seen, /\/findings$/);
    const replayed = lastPost(tech.seen, /\/findings$/, 200);
    expect(
      (await hop('finding (offline replay)', 'technician', replayed.correlation)).events,
    ).toEqual(['technician_finding_recorded']);
    findingWords.push(second);
    const held = data<{ findings: { description: string; source_type: string }[] }>(
      await api(technician, 'GET', `${base()}/findings`),
      200,
      'getTechnicianFindings',
    ).findings;
    expect(held.map((f) => [f.description, f.source_type])).toEqual([
      [first, 'TECHNICIAN_CONFIRMED'],
      [second, 'TECHNICIAN_CONFIRMED'],
    ]);
    // back to an unthrottled tab for the rest of the journey (a fresh page carries no throttle)
    await next.close();
    tech.page = await tech.context.newPage();
    tech.seen = recordApi(tech.page);
    await signedIn(tech.page, TECHNICIAN_WEB_ORIGIN, technician.token);

    // FIX-HO-014 D-2: the household reads findings only once the work is completed
    expect((await api(owner, 'GET', `/work-orders/${workOrderId}/findings`)).status).toBe(403);
    await homeownerSees('Your technician has not confirmed the work yet');
  });

  test('3. VS-005: the Technician confirms the scope with its fixture price (G-VS-005-1) and starts the work on the screen; the Homeowner sees the confirmed version without any price, then the work in progress', async () => {
    const { page } = tech;
    await page.goto(techUrl('findings'));
    await page.getByTestId('findings-scope-link').click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${requestId}/scope$`));
    await expect(page.getByTestId('start-work')).toHaveCount(0);
    firstScope = `Replace the cracked P-trap and reseal the drain ${String(Date.now())}`;
    await page.getByTestId('scope-input').fill(firstScope);
    await page.getByTestId('scope-labor').fill('125.50');
    await page.getByTestId('confirm-scope').click();
    await expect(page.getByTestId('scope-confirm-price-total')).toContainText('$125.50');
    await page.getByTestId('scope-confirm-yes').click();
    await expect(page.getByTestId('scope-result')).toContainText(
      'Scope confirmed. Fixora confirmed it.',
    );
    const confirmed = lastPost(tech.seen, /\/scope\/confirm\/v2$/, 200);
    expect(
      (await hop('confirm scope V1 (priced)', 'technician', confirmed.correlation)).events,
    ).toContain('scope_confirmed');
    const scope = await techScope();
    expect(scope.current).toMatchObject({ version_number: 1, work_description: firstScope });
    expect(scope.current?.price?.total).toEqual({ amount_minor: 12550, currency: 'USD' });
    v1 = scope.current?.id ?? '';

    await homeownerSees('Your technician confirmed the work');
    await expect(home.page.getByTestId('appointment')).toHaveAttribute('data-outcome', 'arrived');
    await home.page.goto(`${WEB_ORIGIN}/service/${requestId}/scope`);
    await expect(home.page.getByTestId('scope-current-number')).toHaveText('Version 1');
    await expect(home.page.getByTestId('scope-current-text')).toHaveText(firstScope);
    await expect(home.page.locator('main')).not.toContainText(
      /price|amount|\$|USD|125\.50|145\.50/i,
    );

    await page.getByTestId('start-work').click();
    await expect(page.getByTestId('scope-result')).toContainText(
      'Work started. Fixora confirmed it.',
    );
    const started = lastPost(tech.seen, /\/start$/, 200);
    expect((await hop('start work', 'technician', started.correlation)).events).toEqual([
      'work_started',
    ]);
    expect((await techWorkOrder()).state).toBe('IN_PROGRESS');
    await homeownerSees('Work in progress');
    await expect(home.page.getByTestId('appointment')).toHaveCount(0);
  });

  test('4. VS-006 approved: the Technician requests a priced change on the screen; the Homeowner sees it waiting, approves it in their screen and the work resumes on the new version; extra work under the superseded version is refused; the task is recorded under the approved one', async () => {
    const { page } = tech;
    await page.goto(techUrl('scope'));
    await page.getByTestId('scope-change-link').click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${requestId}/scope-change$`));
    const words = `${firstScope}, and replace the corroded shut-off valve`;
    await page.getByTestId('change-input').fill(words);
    await page.getByTestId('change-labor').fill('145.50');
    await page.getByTestId('request-change').click();
    await expect(page.getByTestId('change-confirm')).toBeVisible();
    await page.getByTestId('change-confirm-yes').click();
    await expect(page.getByTestId('change-result')).toContainText(
      'Change requested. Fixora recorded it.',
    );
    const requested = lastPost(tech.seen, /\/scope-changes\/v2$/, 201);
    expect((await hop('request change 1', 'technician', requested.correlation)).events).toEqual([
      'scope_change_requested',
    ]);
    await expect(page.getByTestId('change-status')).toHaveText(
      "Waiting for the homeowner's decision",
    );
    // invariant 3: no work is written while the change waits
    const waiting = await techScope();
    const whilePending = await api(technician, 'POST', `${base()}/tasks`, {
      expected_version: waiting.work_order_version,
      scope_version_id: v1,
      description: 'Work while the change waits.',
      completed_at: new Date().toISOString(),
    });
    expect(code(whilePending)).toEqual([409, 'SERVICE_WRITE_NOT_ALLOWED_IN_STATE']);

    // the Homeowner (the request's creator, a recent sign-in) answers in their own screen
    await homeownerSees('A change to the scope of work is waiting for an answer');
    await home.page.getByTestId('service-work-change-link').click();
    await expect(home.page).toHaveURL(`${WEB_ORIGIN}/service/${requestId}/scope-change`);
    await expect(home.page.getByTestId('change-base-text')).toHaveText(firstScope);
    await expect(home.page.getByTestId('change-proposed-text')).toHaveText(words);
    // FIX-VS-006 section 8 item 2 (gap G-P2a-2, FIX-HO-022): the homeowner sees both prices and the
    // change between them before approving, and the change once more in the confirm state
    await expect(home.page.getByTestId('change-base-price-total')).toHaveText('$125.50');
    await expect(home.page.getByTestId('change-proposed-price-total')).toHaveText('$145.50');
    await expect(home.page.getByTestId('change-price-change')).toHaveText(
      'Approving this change raises the total by $20.00.',
    );
    await home.page.getByTestId('change-approve').click();
    await expect(home.page.getByTestId('change-confirm')).toHaveAttribute('data-answer', 'approve');
    await expect(home.page.getByTestId('confirm-price-change')).toHaveText(
      'Approving this change raises the total by $20.00.',
    );
    await home.page.getByTestId('change-confirm-send').click();
    await expect(home.page.getByTestId('change-outcome')).toHaveText(
      'Fixora recorded your approval of the change.',
    );
    const approval = lastPost(home.seen, /\/scope-changes\/[^/]+\/approve$/, 200);
    const approved = await hop('approve change 1', 'homeowner', approval.correlation);
    expect(approved.events).toContain('scope_change_approved');
    expect(approved.audit).toContain('work-order.scope-change.approve');
    await homeownerSees('Work in progress');

    await page.getByTestId('change-refresh').click();
    await expect(page.getByTestId('change-status')).toHaveText('Approved by the homeowner');
    await expect(page.getByTestId('change-current-number')).toHaveText('Current scope: version 2');
    const after = await techScope();
    expect(after.current).toMatchObject({ version_number: 2, work_description: words });
    expect(after.current?.price?.total).toEqual({ amount_minor: 14550, currency: 'USD' });
    v2 = after.current?.id ?? '';
    expect((await techWorkOrder()).state).toBe('IN_PROGRESS');

    // S4 (no task screen): the task through the real technician route; V1 is superseded
    const stale = await api(technician, 'POST', `${base()}/tasks`, {
      expected_version: after.work_order_version,
      scope_version_id: v1,
      description: 'Replaced the P-trap.',
      completed_at: new Date().toISOString(),
    });
    expect(code(stale)).toEqual([409, 'SERVICE_SCOPE_APPROVAL_REQUIRED']);
    const task = await api(technician, 'POST', `${base()}/tasks`, {
      expected_version: after.work_order_version,
      scope_version_id: v2,
      description: 'Replaced the P-trap and the shut-off valve.',
      completed_at: new Date().toISOString(),
    });
    expect(task.status).toBe(200);
    expect((await hop('task under V2 (route)', 'technician', correlationOf(task))).events).toEqual([
      'work_task_completed',
    ]);
  });

  test('5. VS-006 rejected: a second change, found waiting by the named engineer, is declined by the Homeowner in their screen; the Technician records the path on the screen; the engineer confirms it (staff route); the work resumes on the last approved version', async () => {
    const { page } = tech;
    await page.goto(techUrl('scope-change'));
    await expect(page.getByTestId('change-form')).toBeVisible();
    const words = `Replace the whole drain line ${String(Date.now())}`;
    await page.getByTestId('change-input').fill(words);
    await page.getByTestId('change-labor').fill('480');
    await page.getByTestId('request-change').click();
    await page.getByTestId('change-confirm-yes').click();
    await expect(page.getByTestId('change-result')).toContainText('Change requested.');
    const requested = lastPost(tech.seen, /\/scope-changes\/v2$/, 201);
    expect((await hop('request change 2', 'technician', requested.correlation)).events).toEqual([
      'scope_change_requested',
    ]);
    const row = page.getByTestId('change-row').filter({ hasText: words });
    await expect(row.getByTestId('change-status')).toHaveText(
      "Waiting for the homeowner's decision",
    );

    // OD-W5-02 A: the unanswered change is on the named engineer's list
    const pending = await staffList(staff, '/manage/pending-scope-changes', 'pending');
    expect(
      pending.filter((r) => (r.work_order as { id: string } | undefined)?.id === workOrderId),
    ).toEqual([
      expect.objectContaining({
        work_order: expect.objectContaining({ state: 'SCOPE_CHANGE_PENDING' }),
        liveness: 'AWAITING_HOMEOWNER',
      }),
    ]);

    await homeownerSees('A change to the scope of work is waiting for an answer');
    await home.page.getByTestId('service-work-change-link').click();
    await expect(home.page.getByTestId('change-proposed-text')).toHaveText(words);
    await home.page.getByTestId('change-reject').click();
    await expect(home.page.getByTestId('change-confirm')).toHaveAttribute('data-answer', 'reject');
    await home.page.getByTestId('change-confirm-send').click();
    await expect(home.page.getByTestId('change-outcome')).toHaveText(
      'Fixora recorded that you declined the change.',
    );
    const rejection = lastPost(home.seen, /\/scope-changes\/[^/]+\/reject$/, 200);
    const rejected = await hop('reject change 2', 'homeowner', rejection.correlation);
    expect(rejected.events).toEqual(['scope_change_rejected']);
    expect(rejected.audit).toContain('work-order.scope-change.reject');
    await homeownerSees('The change to the scope of work was declined');

    await page.getByTestId('change-refresh').click();
    await expect(row.getByTestId('change-status')).toHaveText('Rejected by the homeowner');
    await expect(page.getByTestId('path-form')).toBeVisible();
    await page.getByTestId('path-resume').check();
    await page.getByTestId('record-path').click();
    await expect(page.getByTestId('change-result')).toContainText(
      'Your choice is recorded. Fixora recorded it.',
    );
    const path = lastPost(tech.seen, /\/rejection-path$/, 201);
    expect((await hop('record path RESUME', 'technician', path.correlation)).events).toEqual([]);
    await expect(page.getByTestId('path-unconfirmed')).toContainText(
      'A person at Fixora has not confirmed it yet',
    );
    expect((await techWorkOrder()).state).toBe('CUSTOMER_REJECTED');

    // the named engineer finds the recorded path and confirms it (staff routes, audited)
    const paths = await staffList(staff, '/manage/unconfirmed-rejection-paths', 'rejection_paths');
    expect(paths.filter((r) => r.work_order_id === workOrderId)).toEqual([
      expect.objectContaining({ choice: 'RESUME', liveness: 'AWAITING_PERSON' }),
    ]);
    const staffRead = data<WorkOrder>(
      await api(staff, 'GET', `/manage/work-orders/${workOrderId}`),
      200,
      'getWorkOrderAsStaff',
    );
    const confirm = await api(
      staff,
      'POST',
      `/manage/work-orders/${workOrderId}/rejection-path/confirm`,
      {
        expected_version: staffRead.version,
      },
    );
    expect(confirm.status).toBe(200);
    expect((await hop('confirm path (staff)', 'staff', correlationOf(confirm))).events).toEqual([]);

    await page.getByTestId('change-refresh').click();
    await expect(page.getByTestId('path-confirmed')).toContainText('Fixora confirmed it');
    const after = await techScope();
    expect(after.current?.id).toBe(v2);
    expect(after.rejection_path).toMatchObject({ choice: 'RESUME' });
    expect((await techWorkOrder()).state).toBe('IN_PROGRESS');
    await homeownerSees('Work in progress');
  });

  test("6. VS-005: a part on the screen; completion is refused in the screen with no completion version (reaching the engineer's list) and again with the photo missing; the photo goes from the screen to storage; the Technician completes; the Homeowner sees the completed record", async () => {
    const { page } = tech;
    await page.goto(techUrl('parts'));
    await expect(page.getByTestId('part-form')).toBeVisible();
    partWords = `P-trap 1.5 inch ${String(Date.now())}`;
    await page.getByTestId('part-description').fill(partWords);
    await page.getByTestId('part-quantity').fill('1');
    await page.getByTestId('part-manufacturer').fill('Acme Plumbing');
    await page.getByTestId('record-part').click();
    await expect(page.getByTestId('part-result')).toContainText(
      'Part recorded. Fixora confirmed it.',
    );
    const part = lastPost(tech.seen, /\/parts$/, 200);
    expect((await hop('part', 'technician', part.correlation)).events).toEqual(['part_installed']);

    // forced failure (OD-W5-08): no completion-evidence version; the screen offers no completion
    await page.goto(techUrl('complete'));
    await expect(page.getByTestId('completion-status-text')).toHaveAttribute(
      'data-status',
      'CONDITIONS_UNCONFIGURED',
    );
    await expect(page.getByTestId('completion-open')).toHaveCount(0);
    const unconfigured = await api(technician, 'POST', `${base()}/complete`, {
      expected_version: (await techWorkOrder()).version,
    });
    expect(code(unconfigured)).toEqual([422, 'SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED']);
    const refusals = await staffList(staff, '/manage/refused-completions', 'refused_completions');
    expect(refusals.filter((r) => r.work_order_id === workOrderId)).toEqual([
      expect.objectContaining({
        service_request_id: requestId,
        refusal_code: 'SERVICE_COMPLETION_CONDITIONS_UNCONFIGURED',
        basis: 'NO_ACTIVE_VERSION',
      }),
    ]);

    // S3: the fixture version is activated; the photo is still missing, so the screen lists it
    await activateCompletionFixture();
    await page.reload();
    await expect(page.getByTestId('completion-missing')).toContainText(
      'Still needed: photos of after work.',
    );
    await expect(page.getByTestId('completion-open')).toHaveCount(0);
    const missing = await api(technician, 'POST', `${base()}/complete`, {
      expected_version: (await techWorkOrder()).version,
    });
    expect(code(missing)).toEqual([422, 'SERVICE_COMPLETION_CONDITIONS_NOT_MET']);
    expect((await techWorkOrder()).state).toBe('IN_PROGRESS');

    // the photo from the screen: the upload slot, the bytes to the loopback store, the attach
    await page.getByTestId('completion-add-photos').click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${requestId}/evidence$`));
    await page.getByTestId('evidence-kind-AFTER').check();
    await page.getByTestId('evidence-file').setInputFiles({
      name: 'after.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.alloc(4096, 0xff),
    });
    await page.getByTestId('evidence-send').click();
    await expect(page.getByTestId('evidence-result')).toContainText(
      'Photo attached. Fixora confirmed it.',
    );
    const attached = lastPost(tech.seen, /\/evidence\/[^/]+\/attach$/, 200);
    expect((await hop('attach after photo', 'technician', attached.correlation)).events).toEqual([
      'completion_evidence_attached',
    ]);
    expect(await completion()).toMatchObject({
      can_complete_work: true,
      completion_check: { status: 'READY', missing_kinds: [] },
    });

    await page.goto(techUrl('complete'));
    await page.getByTestId('completion-open').click();
    await page.getByTestId('completion-confirm-yes').click();
    await expect(page.getByTestId('completion-result')).toContainText(
      'Work completed. Fixora confirmed it.',
    );
    await onlyOne(page, tech.seen, /\/complete$/);
    const completed = lastPost(tech.seen, /\/complete$/, 200);
    const done = await hop('complete', 'technician', completed.correlation);
    expect(done.events).toContain('work_completed');
    expect(done.audit).toContain('work-order.complete');

    await homeownerSees('The work is recorded as complete');
    await home.page.getByTestId('service-work-complete-link').click();
    await expect(home.page).toHaveURL(`${WEB_ORIGIN}/service/${requestId}/complete`);
    await expect(home.page.getByTestId('completion-finding-text')).toHaveText(findingWords);
    await expect(home.page.getByTestId('completion-part-text')).toHaveText(partWords);
    await expect(home.page.getByTestId('completion-separate')).toContainText(
      'separate from the preliminary result of your diagnosis',
    );
    await expect(home.page.locator('main')).not.toContainText(
      /price|amount|\$|USD|125\.50|145\.50/i,
    );
  });

  test("7. VS-005 (OD-W5-11 A): after completion the assignment ends (the worker consumer) and the Technician no longer sees the customer's data on any job screen", async () => {
    await drainOutbox();
    await expect.poll(async () => (await fulfillmentRows(requestId)).live_assignments).toBe(0);
    for (const path of ['', '/scope', '/findings', '/parts', '/evidence']) {
      expect([path, (await api(technician, 'GET', `${base()}${path}`)).status]).toEqual([
        path,
        403,
      ]);
    }
    const { page } = tech;
    // none of the customer's words on any job screen (checked on each page, not only the last)
    const noCustomerWords = async () => {
      for (const words of [...findingWords, firstScope, partWords]) {
        await expect(page.locator('body')).not.toContainText(words);
      }
    };
    await page.goto(techUrl('scope'));
    await expect(
      page.locator('[data-testid="scope-absent"], [data-testid="scope-refused"]'),
    ).toBeVisible();
    await noCustomerWords();
    await page.goto(techUrl('findings'));
    await expect(
      page.getByRole('heading', { name: 'The findings of this job are not available to you' }),
    ).toBeVisible();
    await expect(page.getByTestId('finding-form')).toHaveCount(0);
    await noCustomerWords();
    await page.goto(techUrl('complete'));
    await expect(
      page.locator('[data-testid="completion-absent"], [data-testid="completion-refused"]'),
    ).toBeVisible();
    await noCustomerWords();
    await page.goto(techUrl('brief'));
    await expect(page.locator('[data-state="brief_unavailable"]')).toBeVisible();
    await noCustomerWords();
    await page.goto(`${TECHNICIAN_WEB_ORIGIN}/jobs`);
    await expect(page.getByTestId('jobs-note')).toBeVisible();
    await expect(page.locator(`[href="/jobs/${requestId}/brief"]`)).toHaveCount(0);
  });
});
