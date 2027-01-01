import AxeBuilder from '@axe-core/playwright';
import { type Locator, type Page, expect } from '@playwright/test';

import {
  DISCONNECTED,
  type MeAnswer,
  expectConsoleErrors,
  signInWithEmailCode,
  stub,
  test,
} from '../fixtures';
import {
  DISPATCHER_ME,
  DispatchStub,
  caseId,
  meWith,
  requestId,
  serviceRequest,
  stubCandidate,
  technicianId,
  workOrderId,
} from '../dispatch-stub';

/**
 * The dispatch exception list and workbench in a real browser (FIX-OPSW-006 D-13): sign in, the open
 * exceptions, every dispatch leg of the staff script, the takeover with its fresh sign-in, versions,
 * offline and the server's refusals, driven as a dispatcher would. The API is a stateful, real-shaped
 * stub that checks the bearer, the `Idempotency-Key`, the closed body fields and the query; each
 * test asserts what the server received. A failing request logs a browser console error, which the
 * suite fails on unless the test declares it. Rule R-1: stubs only.
 */

const REFUSED_STATUS = /Failed to load resource/;

async function enter(
  page: Page,
  ds: DispatchStub,
  path: string,
  me: MeAnswer = DISPATCHER_ME,
): Promise<{ logs: string[]; stubs: Awaited<ReturnType<typeof stub>> }> {
  const logs: string[] = [];
  page.on('console', (message) => logs.push(message.text()));
  const stubs = await stub(page, me);
  stubs.handler = ds.handler;
  await page.goto(path);
  await signInWithEmailCode(page);
  return { logs, stubs };
}

const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);
const refusal = (page: Page): Locator => page.locator('[data-section="actions"] [data-refusal]');
const workbench = (n: number): string => `/ops/dispatch/${requestId(n)}`;
const posts = (ds: DispatchStub) => ds.requests.filter((r) => r.method === 'POST');
/** Reads of one request: the workbench's only source of its state and version. */
const requestReads = (ds: DispatchStub): number =>
  ds.requestsTo(/^GET \/api\/v1\/manage\/service-requests\/[0-9a-f-]{36}$/).length;

async function confirm(page: Page, id: string): Promise<void> {
  const scope = panel(page, id);
  await scope.getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId(`${id}-statement`)).toBeVisible();
  await scope.getByRole('button', { name: /^Confirm: / }).click();
}

async function decided(page: Page, text: RegExp | string): Promise<void> {
  await expect(page.getByTestId('done')).toContainText(text);
}

async function axe(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
    'axe violations',
  ).toEqual([]);
}

const noViolations = (ds: DispatchStub): void => {
  expect(ds.violations, 'requests that broke the contract').toEqual([]);
};

test('the open exceptions: what the server listed, with the navigation entry and rule R-1', async ({
  page,
}) => {
  const ds = new DispatchStub();
  ds.serviceRequests = [
    serviceRequest(1, { state: 'MANUAL_DISPATCH', reason: 'NO_ELIGIBLE_CANDIDATE' }),
    serviceRequest(2, { state: 'OFFERING', reason: null }),
    serviceRequest(3, {
      state: 'SCHEDULED',
      flagged: true,
      reason: 'ASSIGNED_TECHNICIAN_UNAVAILABLE',
    }),
    // not listed by the server: matching, an open offer, an assigned request with an active technician
    serviceRequest(4, { state: 'MATCHING' }),
    serviceRequest(5, { state: 'OFFERING', liveOffer: true }),
    serviceRequest(6, { state: 'ASSIGNED' }),
  ];
  await enter(page, ds, '/ops/dispatch');
  await expect(
    page.getByRole('heading', { name: 'Dispatch exceptions', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' })).toContainText('Dispatch exceptions');
  // the test version is said at the sign-in and under "About this app", not on the page itself
  await expect(page.getByTestId('r1-notice')).toBeHidden();
  const rows = page.locator('[data-section="dispatch-list"] tbody tr');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('Waiting for a person (manual dispatch)');
  await expect(rows.nth(0)).toContainText('No eligible technician was found');
  await expect(rows.nth(2)).toContainText('Assigned technician unavailable');
  await axe(page);
  await page.getByRole('link', { name: `Open request ${requestId(1).slice(0, 8)}` }).click();
  await expect(page.getByTestId('request-state')).toHaveText(
    'Waiting for a person (manual dispatch)',
  );
  await expect(panel(page, 'assign')).toBeVisible();
  for (const read of ds.requests) expect(read.authorization).toMatch(/^Bearer /);
  expect(posts(ds)).toHaveLength(0);
  noViolations(ds);
});

test('a request whose booked times are over: the list and the request say so', async ({ page }) => {
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1, { state: 'MANUAL_DISPATCH', reason: 'NO_WINDOWS' })];
  await enter(page, ds, '/ops/dispatch');
  await expect(page.locator('[data-section="dispatch-list"] tbody tr')).toContainText(
    'The booked times are over or missing',
  );
  await page.getByRole('link', { name: `Open request ${requestId(1).slice(0, 8)}` }).click();
  await expect(page.getByTestId('request-reason')).toHaveText(
    'The booked times are over or missing',
  );
  noViolations(ds);
});

test('a full list says that more may be waiting; a shorter one does not', async ({ page }) => {
  const ds = new DispatchStub();
  ds.serviceRequests = Array.from({ length: 49 }, (_, i) =>
    serviceRequest(i + 1, { state: 'MANUAL_DISPATCH', reason: 'NO_ELIGIBLE_CANDIDATE' }),
  );
  await enter(page, ds, '/ops/dispatch');
  const rows = page.locator('[data-section="dispatch-list"] tbody tr');
  await expect(rows).toHaveCount(49);
  await expect(page.getByTestId('dispatch-list-full')).toHaveCount(0);
  ds.serviceRequests.push(serviceRequest(50, { state: 'MANUAL_DISPATCH', reason: null }));
  await page.getByRole('button', { name: /refresh/i }).click();
  await expect(rows).toHaveCount(50);
  await expect(page.getByTestId('dispatch-list-full')).toContainText('more may be waiting');
  await axe(page);
});

test('an empty list says so and does not suggest a fault', async ({ page }) => {
  const ds = new DispatchStub();
  await enter(page, ds, '/ops/dispatch');
  await expect(page.getByTestId('dispatch-list-empty')).toHaveText(
    'No request is waiting for a person.',
  );
  await axe(page);
});

test('the dispatch legs (AC-1): start matching, generate, read candidates, offer, escalate, assign, with the bodies and keys the server received', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const ds = new DispatchStub();
  ds.pool = [technicianId(1), technicianId(2)];
  ds.serviceRequests = [
    serviceRequest(1, { state: 'CREATED', jobFailed: true, reason: 'JOB_FAILED', version: 1 }),
  ];
  ds.workOrders.set(requestId(1), [{ id: workOrderId(1), state: 'CANCELLED', version: 3 }]);
  await enter(page, ds, workbench(1));
  await expect(page.getByTestId('request-state')).toHaveText('Created, matching not started');
  await expect(page.getByTestId('work-orders')).toContainText('Cancelled');
  // the test version is said at the sign-in and under "About this app", not on the page itself
  await expect(page.getByTestId('r1-notice')).toBeHidden();
  await axe(page);

  await confirm(page, 'start-matching');
  await decided(page, 'Matching started');
  // a matching request is in no list: the workbench reads the request itself (G-OPSW-006-2)
  await expect(page.getByTestId('request-state')).toHaveText('Matching');
  await confirm(page, 'generate-candidates');
  await decided(page, 'Candidates listed');
  await decided(page, '2 candidates can be offered the job');
  await expect(page.locator('[data-section="candidates"] tbody tr')).toHaveCount(2);
  await confirm(page, 'offer');
  await decided(page, 'An offer was sent');
  // the offer is not answered: the dispatcher pulls the request to a person
  await panel(page, 'escalate').getByLabel('Reason').selectOption('NO_ELIGIBLE_TECHNICIAN');
  await confirm(page, 'escalate');
  await decided(page, 'manual dispatch');
  await expect(page.getByTestId('request-state')).toHaveText(
    'Waiting for a person (manual dispatch)',
  );
  await expect(page.getByTestId('request-reason')).toHaveText('No eligible technician');
  await panel(page, 'assign')
    .getByLabel('Technician', { exact: true })
    .selectOption(technicianId(2));
  await confirm(page, 'assign');
  await decided(page, `Technician ${technicianId(2).slice(0, 8)} was assigned`);
  // the assigned request is in no list, and the workbench reads its new state and version: the
  // takeover a person may decide on is offered (G-OPSW-006-2)
  await expect(page.getByTestId('request-state')).toHaveText('Assigned');
  await expect(page.getByTestId('request-version')).toHaveText(
    String(ds.find(requestId(1))?.version),
  );
  await expect(panel(page, 'take-over')).toBeVisible();
  await axe(page);

  expect(posts(ds).map((r) => r.path.replace(/[0-9a-f-]{36}/g, ':id'))).toEqual([
    '/api/v1/manage/service-requests/:id/start-matching',
    '/api/v1/manage/service-requests/:id/generate-candidates',
    '/api/v1/manage/service-requests/:id/offer',
    '/api/v1/manage/service-requests/:id/escalate',
    '/api/v1/manage/service-requests/:id/assign',
  ]);
  expect(posts(ds).map((r) => r.body)).toEqual([
    {},
    {},
    {},
    { reason_code: 'NO_ELIGIBLE_TECHNICIAN' },
    { assignee_technician_id: technicianId(2) },
  ]);
  expect(new Set(posts(ds).map((r) => r.key)).size).toBe(posts(ds).length);
  expect(ds.find(requestId(1))?.state).toBe('ASSIGNED');
  noViolations(ds);
});

test('the takeover (AC-1): a request whose technician can no longer serve it is taken over, then assigned to another technician', async ({
  page,
}) => {
  const ds = new DispatchStub();
  ds.serviceRequests = [
    serviceRequest(1, {
      state: 'SCHEDULED',
      flagged: true,
      reason: 'ASSIGNED_TECHNICIAN_UNAVAILABLE',
      version: 7,
      candidates: [stubCandidate(1), stubCandidate(2, { rank: 2 })],
      assignment: {
        id: '00000990-0000-4000-8000-000000000000',
        technician_id: technicianId(1),
        candidate_id: stubCandidate(1).id,
      },
      visits: ['00001190-0000-4000-8000-000000000000'],
    }),
  ];
  await enter(page, ds, workbench(1));
  await expect(page.getByTestId('request-state')).toHaveText('Scheduled');
  const takeOver = panel(page, 'take-over');
  await expect(takeOver.getByRole('button', { name: 'Review and confirm' })).toBeDisabled();
  await takeOver.getByLabel('Reason').selectOption('TECHNICIAN_UNAVAILABLE');
  await takeOver.getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId('take-over-statement')).toContainText('cannot be undone');
  await expect(page.getByTestId('take-over-statement')).toContainText('15 minutes');
  await expect(page.getByTestId('take-over-statement')).toContainText('version 7');
  await axe(page);
  expect(posts(ds)).toHaveLength(0);
  await takeOver.getByRole('button', { name: /^Confirm: / }).click();
  await decided(page, 'taken over');
  await decided(page, '1 visit cancelled');
  // the technician just taken off is marked and is not the first choice for the next assign
  await expect(page.locator(`[data-candidate="${technicianId(1)}"]`)).toContainText(
    'Taken off this request',
  );
  await expect(page.locator(`[data-candidate="${technicianId(2)}"]`)).not.toContainText(
    'Taken off this request',
  );
  await expect(panel(page, 'assign').getByLabel('Technician', { exact: true })).toHaveValue(
    technicianId(2),
  );
  await expect(page.getByTestId('request-state')).toHaveText(
    'Waiting for a person (manual dispatch)',
  );
  await panel(page, 'assign')
    .getByLabel('Technician', { exact: true })
    .selectOption(technicianId(2));
  await confirm(page, 'assign');
  await decided(page, 'was assigned');
  expect(posts(ds).map((r) => r.body)).toEqual([
    { expected_version: 7, reason_code: 'TECHNICIAN_UNAVAILABLE' },
    { assignee_technician_id: technicianId(2) },
  ]);
  expect(ds.find(requestId(1))?.assignment?.technician_id).toBe(technicianId(2));

  // the second one is taken off too: the choice made for them is not kept, and both are marked
  await panel(page, 'take-over').getByLabel('Reason').selectOption('CUSTOMER_REQUEST');
  await confirm(page, 'take-over');
  await decided(page, 'taken over');
  await expect(
    page.locator('[data-candidate]').filter({ hasText: 'Taken off this request' }),
  ).toHaveCount(2);
  await expect(panel(page, 'assign').getByLabel('Technician', { exact: true })).toHaveValue(
    'other',
  );
  noViolations(ds);
});

test('the customer’s times have passed: the takeover never sends staff to assign somebody else, and the page keeps saying why, also after a reload', async ({
  page,
}) => {
  const ds = new DispatchStub();
  ds.serviceRequests = [
    serviceRequest(1, {
      state: 'ASSIGNED',
      reason: 'ASSIGNED_TIMES_PASSED',
      timesOver: true,
      version: 4,
      candidates: [stubCandidate(1), stubCandidate(2, { rank: 2 })],
      assignment: {
        id: '00000990-0000-4000-8000-000000000000',
        technician_id: technicianId(1),
        candidate_id: stubCandidate(1).id,
      },
    }),
  ];
  await enter(page, ds, workbench(1));
  await expect(page.getByTestId('request-reason')).toHaveText(
    'The customer’s times have passed and no visit is booked',
  );
  const takeOver = panel(page, 'take-over');
  await takeOver.getByLabel('Reason').selectOption('CUSTOMER_REQUEST');
  await takeOver.getByRole('button', { name: 'Review and confirm' }).click();
  const statement = page.getByTestId('take-over-statement');
  await expect(statement).toContainText('no other technician can set a visit');
  await expect(statement).not.toContainText('assigned again');
  await takeOver.getByRole('button', { name: /^Confirm: / }).click();
  await decided(page, 'do not assign another technician: see below');
  await expect(page.locator('main')).not.toContainText('Assign another technician below');
  const notice = page.getByTestId('times-passed');
  const says = async (): Promise<void> => {
    await expect(page.getByTestId('request-reason')).toContainText('Staff took the request over');
    await expect(page.getByTestId('request-reason')).toContainText('times have passed');
    await expect(notice).toContainText('no technician can set a visit: do not assign another one');
    await expect(notice).toContainText(
      'If no work order shows started, completed or cancelled work, the customer can cancel the request and send a new one.',
    );
    // where it sends the person: both steps are on this page. The assign form is not taken away
    await expect(panel(page, 'record-contact')).toBeVisible();
    await expect(panel(page, 'close-asked')).toBeVisible();
    await expect(panel(page, 'assign')).toBeVisible();
  };
  await says();
  await axe(page);
  // somebody who opens it later reads the same, and the list names it
  await page.reload();
  await says();
  await page.goto('/ops/dispatch');
  const row = page.locator('[data-section="dispatch-list"] tbody tr');
  await expect(row).toContainText('Staff took the request over');
  await expect(row).toContainText('The customer’s times have passed');
  await axe(page);
  noViolations(ds);
});

test('the times are over while a question waits: the customer is not asked again, and their wish to close ends the question and closes', async ({
  page,
}) => {
  const ds = new DispatchStub();
  ds.serviceRequests = [
    serviceRequest(1, {
      timesOver: true,
      question: { asked_at: '2026-11-20T12:00:00.000Z', answered_at: null, open: true },
    }),
  ];
  await enter(page, ds, workbench(1));
  const instead = page.getByTestId('no-question');
  await expect(instead).toContainText('they are not asked here if we should keep looking');
  await expect(instead).toContainText('record that below: it ends the question');
  await expect(panel(page, 'ask-customer')).toHaveCount(0);
  await expect(page.getByTestId('times-passed')).toContainText(
    'Fixora refuses to close it once work has started or is completed.',
  );
  await axe(page);
  // what follows a try never sends the person to a technician
  await recordTry(page, 'Phone call', 'Not reached');
  await decided(page, 'Do not assign a technician: the customer’s times have passed.');
  await recordTry(page, 'Phone call', 'Reached: they still want the work');
  await decided(
    page,
    'If no work order shows started, completed or cancelled work, the customer can cancel the request and send a new one.',
  );
  await expect(page.locator('main')).not.toContainText('Assign a technician.');
  await recordTry(page, 'Phone call', 'Reached: they asked Fixora to close the request');
  await expect(instead).not.toContainText('ends the question');
  await confirm(page, 'close-asked');
  await decided(page, 'The request is closed, because the customer asked.');
  expect(ds.find(requestId(1))?.state).toBe('CANCELLED');
  noViolations(ds);
});

test('assigned here, taken over here: the page agrees with itself, without a visit named that never was', async ({
  page,
}) => {
  const ds = new DispatchStub();
  ds.serviceRequests = [
    serviceRequest(1, { state: 'MANUAL_DISPATCH', reason: 'STAFF_TAKEOVER', candidates: [] }),
  ];
  await enter(page, ds, workbench(1));
  await expect(page.getByTestId('request-reason')).toHaveText(
    'Staff took the request over from its technician',
  );
  const short = technicianId(1).slice(0, 8);
  await panel(page, 'assign').getByLabel('Technician reference').fill(technicianId(1));
  await confirm(page, 'assign');
  await decided(page, `Technician ${short} was assigned.`);
  const who = page.getByTestId('assignment-not-shown');
  await expect(who).toContainText(`Technician ${short} has this request.`);
  await expect(who).not.toContainText('cannot show which technician');
  await expect(page.getByTestId('not-ranked')).toContainText('assigned this technician by hand');
  // another person changes the request, and no visit was booked: the page no longer claims it
  const record = ds.find(requestId(1));
  if (record !== undefined) {
    record.version += 1;
    record.visits = [];
  }
  await page.getByRole('button', { name: /refresh/i }).click();
  await expect(who).toContainText(`Technician ${short} was assigned here, and the request has`);
  await expect(who).not.toContainText('has this request.');

  await panel(page, 'take-over').getByLabel('Reason').selectOption('CUSTOMER_REQUEST');
  await confirm(page, 'take-over');
  await decided(page, 'taken over from its technician. Assign');
  await expect(page.locator('main')).not.toContainText(/visits? cancelled/);
  const row = page.locator(`[data-candidate="${technicianId(1)}"]`);
  await expect(row).toContainText('Taken off this request');
  // nobody else is listed, so nobody is chosen; the same technician can still be chosen on purpose
  const choice = panel(page, 'assign').getByLabel('Technician', { exact: true });
  await expect(choice).toHaveValue('other');
  await expect(choice.locator('option').first()).toContainText('taken off this request');
  // the reference typed for them is not kept either, so nothing can be confirmed by a quick press
  const assign = panel(page, 'assign');
  await expect(assign.getByLabel('Technician reference')).toHaveValue('');
  await expect(assign.getByRole('button', { name: 'Review and confirm' })).toBeDisabled();
  // typed again on purpose, the statement says who it is
  await assign.getByLabel('Technician reference').fill(technicianId(1));
  await assign.getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId('assign-statement')).toContainText(
    `technician ${short}, who was taken off this request, to the request`,
  );
  await assign.getByRole('button', { name: 'Go back' }).click();
  await axe(page);
  // the server says so too: a new visit to the page still marks them, and chooses nobody
  await page.reload();
  await expect(row).toContainText('Taken off this request');
  await expect(choice).toHaveValue('other');
  await expect(choice.locator('option').first()).toContainText('taken off this request');
  // assigned again on purpose, the mark is gone
  await choice.selectOption(technicianId(1));
  await confirm(page, 'assign');
  await decided(page, `Technician ${short} was assigned.`);
  await expect(row).not.toContainText('Taken off');
  noViolations(ds);
});

test('a takeover without a fresh sign-in (AC-2): the server’s refusal asks for one, the code is kept, and the same request is sent once after', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.recentSignIn = false;
  ds.serviceRequests = [
    serviceRequest(1, {
      state: 'ASSIGNED',
      flagged: true,
      reason: 'ASSIGNED_TECHNICIAN_UNAVAILABLE',
      version: 4,
    }),
  ];
  await enter(page, ds, workbench(1));
  await panel(page, 'take-over').getByLabel('Reason').selectOption('TECHNICIAN_UNAVAILABLE');
  await confirm(page, 'take-over');
  // the gate shows the sign-in form in place with the notice of the power action
  await expect(page.locator('[data-state="recent_sign_in_required"]')).toBeVisible();
  await expect(page.getByLabel('Work email')).toBeVisible();
  expect(ds.find(requestId(1))?.state).toBe('ASSIGNED');
  ds.recentSignIn = true;
  await signInWithEmailCode(page);
  await expect(page.locator('[data-state="recent_sign_in_required"]')).toHaveCount(0);
  const again = panel(page, 'take-over');
  // what was typed is kept above the gate (amendment A-43)
  await expect(again.getByLabel('Reason')).toHaveValue('TECHNICIAN_UNAVAILABLE');
  await confirm(page, 'take-over');
  await decided(page, 'taken over');
  const sent = ds.requestsTo(/\/take-over$/);
  expect(sent).toHaveLength(2);
  expect(sent[1]?.key).toBe(sent[0]?.key);
  expect(sent[1]?.body).toEqual(sent[0]?.body);
  expect(ds.find(requestId(1))?.state).toBe('MANUAL_DISPATCH');
  await axe(page);
  noViolations(ds);
});

test('a version conflict whose new read fails: the page does not say that it was read again', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1, { state: 'SCHEDULED', flagged: true, version: 7 })];
  await enter(page, ds, workbench(1));
  await panel(page, 'take-over').getByLabel('Reason').selectOption('TECHNICIAN_UNAVAILABLE');
  const record = ds.find(requestId(1));
  if (record !== undefined) record.version = 8;
  ds.failNext = {
    match: /^\/api\/v1\/manage\/service-requests\/[0-9a-f-]{36}$/,
    answer: {
      status: 503,
      body: { error: { code: 'DATABASE_UNAVAILABLE', message: 'x', retryable: true, details: {} } },
    },
  };
  await confirm(page, 'take-over');
  const said = page.locator('[data-refusal="conflict"]');
  await expect(said).toContainText('could not be read again just now');
  await expect(said).not.toContainText('was read again');
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(said).toContainText('was read again');
});

test('a version conflict (AC-3): the request is read again and its current state shown; nothing is resent until the dispatcher confirms again', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1, { state: 'SCHEDULED', flagged: true, version: 7 })];
  await enter(page, ds, workbench(1));
  await expect(page.getByTestId('request-version')).toHaveText('7');
  // another person changed the request after this screen read it
  const record = ds.find(requestId(1));
  if (record !== undefined) record.version = 8;
  const reads = requestReads(ds);
  await panel(page, 'take-over').getByLabel('Reason').selectOption('TECHNICIAN_UNAVAILABLE');
  await confirm(page, 'take-over');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'conflict');
  await expect.poll(() => requestReads(ds)).toBeGreaterThan(reads);
  await expect(page.getByTestId('request-version')).toHaveText('8');
  expect(record?.state).toBe('SCHEDULED');
  // nothing was sent again by itself
  await page.waitForTimeout(500);
  expect(ds.requestsTo(/\/take-over$/)).toHaveLength(1);
  await confirm(page, 'take-over');
  await decided(page, 'taken over');
  const sent = ds.requestsTo(/\/take-over$/);
  expect(sent.map((r) => r.body)).toEqual([
    { expected_version: 7, reason_code: 'TECHNICIAN_UNAVAILABLE' },
    { expected_version: 8, reason_code: 'TECHNICIAN_UNAVAILABLE' },
  ]);
  expect(sent[0]?.key).not.toBe(sent[1]?.key);
  noViolations(ds);
});

test('a visit under way: the takeover is refused, nothing changes, and the screen says no operation resolves it today', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.serviceRequests = [
    serviceRequest(1, { state: 'SCHEDULED', flagged: true, version: 3, visitUnderWay: true }),
  ];
  await enter(page, ds, workbench(1));
  await panel(page, 'take-over').getByLabel('Reason').selectOption('TECHNICIAN_UNAVAILABLE');
  await confirm(page, 'take-over');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'visit_under_way');
  await expect(refusal(page)).toContainText('ask your lead to run it');
  await expect(refusal(page)).not.toContainText('SERVER PROSE');
  expect(ds.find(requestId(1))?.state).toBe('SCHEDULED');
  await axe(page);
  noViolations(ds);
});

const works = (n: number, over: Partial<DispatchStub['areaTechnicians'][number]> = {}) => ({
  technician_id: technicianId(n),
  company_name: `Fixture Company ${String(n)}`,
  eligible_now: 'YES' as const,
  reason_codes: [],
  ...over,
});

test('nobody to offer the job to: a technician is chosen from the list, page by page, and assigned', async ({
  page,
}) => {
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1)];
  ds.selfTechnicianId = technicianId(40);
  ds.areaTechnicians = [
    works(1, { eligible_now: 'NO', reason_codes: ['ZONE'] }),
    works(2, { eligible_now: 'UNKNOWN' }),
    works(40),
    ...Array.from({ length: 20 }, (_, i) => works(i + 3)),
  ];
  await enter(page, ds, workbench(1));
  const assign = panel(page, 'assign');
  const rows = assign.locator('[data-technician]');
  await expect(assign).toBeVisible();
  // each page is put on record, so nothing is read before a person asks
  expect(ds.requestsTo(/\/technicians$/)).toEqual([]);
  await assign.getByRole('button', { name: 'Show technicians for this job' }).click();
  await expect(rows).toHaveCount(20);
  await expect(rows.nth(0)).toContainText('No: does not work in this area');
  await expect(rows.nth(0).getByRole('button')).toHaveCount(0);
  await expect(rows.nth(1)).toContainText('Not known right now');
  await axe(page);
  // the end of the first page is gone meanwhile: the list starts again
  ds.areaTechnicians = ds.areaTechnicians.filter((t) => t.technician_id !== technicianId(20));
  await assign.getByRole('button', { name: 'Show more technicians' }).click();
  await expect(assign.locator(`[data-technician="${technicianId(20)}"]`)).toHaveCount(0);
  await expect(rows).toHaveCount(20);
  await expect(rows.nth(0)).toBeFocused();
  await assign.getByRole('button', { name: 'Show more technicians' }).click();
  await expect(rows).toHaveCount(21);
  // that was the last page, so the button is gone: the reader goes on at the first new row
  await expect(assign.getByRole('button', { name: 'Show more technicians' })).toHaveCount(0);
  await expect(rows.nth(20)).toBeFocused();
  // the reader's own technician record is on no page
  await expect(assign.locator(`[data-technician="${technicianId(40)}"]`)).toHaveCount(0);
  await assign
    .getByRole('button', {
      name: `Choose technician ${technicianId(22).slice(0, 8)} of Fixture Company 22`,
    })
    .click();
  await expect(assign.getByLabel('Technician reference')).toHaveValue(technicianId(22));
  // the long list makes way for the choice, which has the focus; it can be opened again unread
  await expect(rows).toHaveCount(0);
  await expect(page.getByTestId('technician-chosen')).toBeFocused();
  await expect(page.getByTestId('technician-chosen')).toHaveText(
    `Chosen: technician ${technicianId(22).slice(0, 8)} of Fixture Company 22.`,
  );
  const reads = ds.requestsTo(/\/technicians$/).length;
  await assign.getByRole('button', { name: 'Choose someone else' }).click();
  await expect(rows.nth(20)).toContainText('Chosen');
  await expect(rows.nth(20)).toBeFocused();
  expect(ds.requestsTo(/\/technicians$/)).toHaveLength(reads);
  await assign.getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId('assign-statement')).toContainText(
    `This assigns technician ${technicianId(22).slice(0, 8)} of Fixture Company 22 to the request`,
  );
  await assign.getByRole('button', { name: /^Confirm: / }).click();
  await decided(page, `Technician ${technicianId(22).slice(0, 8)} was assigned.`);
  expect(posts(ds).map((r) => r.body)).toEqual([{ assignee_technician_id: technicianId(22) }]);
  noViolations(ds);
  expectConsoleErrors(REFUSED_STATUS);
});

test('on a phone every answer is on the screen: the list that failed, the refusal and what was done', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  await page.setViewportSize({ width: 390, height: 844 });
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1)];
  ds.areaTechnicians = Array.from({ length: 21 }, (_, i) => works(i + 1));
  ds.ineligible.add(technicianId(20));
  await enter(page, ds, workbench(1));
  const assign = panel(page, 'assign');
  await assign.getByRole('button', { name: 'Show technicians for this job' }).click();
  await expect(page.getByTestId('technicians-count')).toHaveText(
    'Listed so far: 20. Can take the job now: 20.',
  );
  ds.failNext = {
    match: /technicians$/,
    times: 9,
    answer: {
      status: 503,
      body: { error: { code: 'DATABASE_UNAVAILABLE', message: 'x', retryable: true, details: {} } },
    },
  };
  await assign.getByRole('button', { name: 'Show more technicians' }).click();
  await expect(refusal(page)).toBeInViewport({ timeout: 30_000 });
  ds.failNext = undefined;
  await assign
    .getByRole('button', { name: `Choose technician ${technicianId(20).slice(0, 8)} of` })
    .click();
  await expect(page.getByTestId('technician-chosen')).toBeInViewport();
  await expect(refusal(page)).toHaveCount(0);
  await confirm(page, 'assign');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'not_eligible');
  await expect(refusal(page)).toBeInViewport();
  await expect(assign.getByRole('button', { name: 'Review and confirm' })).toBeFocused();
  await expect(assign.getByLabel('Technician reference')).toHaveValue(technicianId(20));
  await axe(page);
  // opened again, the list says of the one just refused what Fixora said, and does not offer them
  await assign.getByRole('button', { name: 'Choose someone else' }).click();
  const refused = assign.locator(`[data-technician="${technicianId(20)}"]`);
  await expect(refused).toContainText('No:');
  await expect(refused.getByRole('button')).toHaveCount(0);
  await assign
    .getByRole('button', { name: `Choose technician ${technicianId(3).slice(0, 8)} of` })
    .click();
  // the refusal was about somebody else
  await expect(refusal(page)).toHaveCount(0);
  await confirm(page, 'assign');
  await decided(page, 'was assigned');
  await expect(page.getByTestId('request-state')).toHaveText('Assigned');
  await expect(page.getByTestId('done')).toBeInViewport();
  await expect(page.locator(':focus')).toContainText('was assigned');
  noViolations(ds);
});

test('nobody can take the job: the page says why and what to do, and the list read again offers whoever can', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1)];
  await enter(page, ds, workbench(1));
  const assign = panel(page, 'assign');
  const nobody = page.getByTestId('technicians-nobody');
  await assign.getByRole('button', { name: 'Show technicians for this job' }).click();
  await expect(page.getByTestId('technicians-none')).toBeVisible();
  await expect(nobody).toContainText('tell your lead');
  await expect(nobody.getByRole('listitem')).toHaveCount(0);
  ds.areaTechnicians = [
    works(1, { eligible_now: 'NO', reason_codes: ['AVAILABILITY'] }),
    works(2, { eligible_now: 'NO', reason_codes: ['AVAILABILITY', 'CREDENTIAL'] }),
  ];
  const again = assign.getByRole('button', { name: 'Read the list again' });
  await again.click();
  await expect(nobody.getByRole('listitem')).toHaveText([
    'has not set any times to work (2)',
    'a required document is missing or out of date (1)',
  ]);
  await expect(nobody).toBeInViewport();
  await axe(page);
  ds.areaTechnicians = [works(1), works(2, { eligible_now: 'NO', reason_codes: ['CREDENTIAL'] })];
  await again.click();
  await expect(nobody).toHaveCount(0);
  await expect(assign.getByRole('button', { name: /^Choose technician/ })).toHaveCount(1);
  noViolations(ds);
});

test('on a phone a refused assignment is on the screen, and goes when another reference is typed', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  await page.setViewportSize({ width: 390, height: 844 });
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1)];
  ds.areaTechnicians = Array.from({ length: 20 }, (_, i) => works(i + 1));
  ds.ineligible.add(technicianId(30));
  await enter(page, ds, workbench(1));
  const assign = panel(page, 'assign');
  // the list is open, and someone who is not on it is assigned by their reference, far below its top
  await assign.getByRole('button', { name: 'Show technicians for this job' }).click();
  await expect(assign.locator('[data-technician]')).toHaveCount(20);
  const reference = assign.getByLabel('Technician reference');
  await reference.fill(technicianId(30));
  await confirm(page, 'assign');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'not_eligible');
  await expect(refusal(page)).toBeInViewport();
  await reference.fill(technicianId(31));
  await expect(refusal(page)).toHaveCount(0);
  noViolations(ds);
});

test('the next page of technicians comes late: whoever went on to the reference field stays in it', async ({
  page,
}) => {
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1)];
  ds.areaTechnicians = Array.from({ length: 21 }, (_, i) => works(i + 1));
  await enter(page, ds, workbench(1));
  const assign = panel(page, 'assign');
  await assign.getByRole('button', { name: 'Show technicians for this job' }).click();
  const rows = assign.locator('[data-technician]');
  await expect(rows).toHaveCount(20);
  const late = Promise.withResolvers<undefined>();
  await page.route(/\/technicians\?/, async (route) => {
    await late.promise;
    await route.fallback();
  });
  await assign.getByRole('button', { name: 'Show more technicians' }).click();
  const reference = assign.getByLabel('Technician reference');
  await reference.focus();
  await page.keyboard.type('10');
  late.resolve(undefined);
  await expect(rows).toHaveCount(21);
  await page.keyboard.type('20');
  await expect(reference).toHaveValue('1020');
  await expect(reference).toBeFocused();
  noViolations(ds);
});

test('a field taken up the moment an answer is shown keeps the focus', async ({ page }) => {
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1)];
  ds.areaTechnicians = [works(1)];
  await enter(page, ds, workbench(1));
  // the quickest person there can be: in a field at once when the answer is on the page. The field is the
  // test's own, because those of the form go away with the assignment
  await page.evaluate(() => {
    const field = document.createElement('input');
    field.id = 'taken-up';
    field.setAttribute('aria-label', 'Taken up');
    document.body.append(field);
    new MutationObserver((_, observer) => {
      if (document.querySelector('[role="group"] > [data-testid="done"]') === null) return;
      observer.disconnect();
      field.focus();
      field.dataset.taken = 'yes';
    }).observe(document.body, { subtree: true, childList: true, attributes: true });
  });
  const assign = panel(page, 'assign');
  await assign.getByLabel('Technician reference').fill(technicianId(1));
  await confirm(page, 'assign');
  await decided(page, 'was assigned');
  await expect(page.locator('#taken-up')).toHaveAttribute('data-taken', 'yes');
  await expect(page.getByTestId('request-state')).toHaveText('Assigned');
  await expect(page.locator('#taken-up')).toBeFocused();
  noViolations(ds);
});

test('the technician list for a request somebody else dealt with: it is read again and nobody is shown', async ({
  page,
}) => {
  const ds = new DispatchStub();
  const request = serviceRequest(1);
  ds.serviceRequests = [request];
  ds.areaTechnicians = [works(1)];
  await enter(page, ds, workbench(1));
  await expect(panel(page, 'assign')).toBeVisible();
  request.state = 'ASSIGNED';
  request.version += 1;
  await panel(page, 'assign')
    .getByRole('button', { name: 'Show technicians for this job' })
    .click();
  await expect(refusal(page)).toContainText('no longer in the state this action needs');
  await expect(page.getByTestId('request-state')).toContainText('Assigned');
  await expect(panel(page, 'assign')).toHaveCount(0);
  noViolations(ds);
  expectConsoleErrors(REFUSED_STATUS);
});

test('assign refusals: yourself, and a technician the eligibility check refuses; another technician by identifier', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.selfTechnicianId = technicianId(1);
  ds.ineligible.add(technicianId(3));
  ds.serviceRequests = [
    serviceRequest(1, { state: 'MANUAL_DISPATCH', candidates: [stubCandidate(1)] }),
  ];
  await enter(page, ds, workbench(1));
  await confirm(page, 'assign');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'actor_not_permitted');
  await expect(refusal(page)).toContainText('assign yourself');
  const assign = panel(page, 'assign');
  await assign.getByLabel('Technician', { exact: true }).selectOption('other');
  await expect(assign.getByRole('button', { name: 'Review and confirm' })).toBeDisabled();
  await assign.getByLabel('Technician reference').fill(technicianId(3));
  await confirm(page, 'assign');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'not_eligible');
  await expect(refusal(page).getByTestId('refusal-reasons')).toHaveText('Fixture not eligible');
  // the code stays with the support reference
  await expect(refusal(page)).toContainText('(FIXTURE_NOT_ELIGIBLE)');
  expect(ds.find(requestId(1))?.state).toBe('MANUAL_DISPATCH');
  await assign.getByLabel('Technician reference').fill(technicianId(4));
  await confirm(page, 'assign');
  await decided(page, 'was assigned');
  expect(ds.requestsTo(/\/assign$/).map((r) => r.body)).toEqual([
    { assignee_technician_id: technicianId(1) },
    { assignee_technician_id: technicianId(3) },
    { assignee_technician_id: technicianId(4) },
  ]);
  noViolations(ds);
});

test('nothing is sent until Confirm, Go back sends nothing, and an invalid code is never sent', async ({
  page,
}) => {
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1, { state: 'OFFERING', reason: null })];
  await enter(page, ds, workbench(1));
  const offer = panel(page, 'offer');
  await offer.getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId('offer-statement')).toContainText('one at a time');
  await offer.getByRole('button', { name: 'Go back' }).click();
  const escalate = panel(page, 'escalate');
  // no reason from the approved list is chosen yet
  await expect(escalate.getByLabel('Reason')).toHaveValue('');
  await expect(escalate.getByRole('button', { name: 'Review and confirm' })).toBeDisabled();
  expect(posts(ds)).toHaveLength(0);
  await axe(page);
});

test('offline: actions are switched off, and coming back online reads again before they return', async ({
  page,
  context,
}) => {
  expectConsoleErrors(DISCONNECTED);
  const ds = new DispatchStub();
  ds.serviceRequests = [
    serviceRequest(1, { state: 'MANUAL_DISPATCH', candidates: [stubCandidate(1)] }),
  ];
  await enter(page, ds, workbench(1));
  const button = panel(page, 'assign').getByRole('button', { name: 'Review and confirm' });
  await expect(button).toBeEnabled();
  await context.setOffline(true);
  await expect(page.getByTestId('offline')).toBeVisible();
  await expect(button).toBeDisabled();
  const reads = requestReads(ds);
  await context.setOffline(false);
  await expect(page.getByTestId('offline')).toHaveCount(0);
  await expect.poll(() => requestReads(ds)).toBeGreaterThan(reads);
  await expect(button).toBeEnabled();
  expect(posts(ds)).toHaveLength(0);
});

/** The same person without one key. */
const without = (key: string): MeAnswer => {
  const me = structuredClone(DISPATCHER_ME) as { body: { data: { permissions: string[] } } };
  me.body.data.permissions = me.body.data.permissions.filter((held) => held !== key);
  return me as unknown as MeAnswer;
};

test('without the work order key the work orders are never asked for, and the page says they are hidden (G-OPSW-006-6)', async ({
  page,
}) => {
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1)];
  await enter(page, ds, `/ops/dispatch/${requestId(1)}`, without('work-order.staff-read'));
  await expect(page.getByTestId('work-orders-not-permitted')).toContainText('may not see');
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled();
  expect(ds.requestsTo(/work-orders/)).toHaveLength(0);
});

test('an account that may not see the work orders still dispatches: that section says so, and the takeover says what cannot be seen (G-OPSW-006-6)', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.workOrdersAllowed = false;
  ds.serviceRequests = [
    serviceRequest(1, {
      state: 'ASSIGNED',
      candidates: [stubCandidate(1)],
      assignment: {
        id: '00000990-0000-4000-8000-000000000000',
        technician_id: technicianId(1),
        candidate_id: stubCandidate(1).id,
      },
    }),
  ];
  await enter(page, ds, `/ops/dispatch/${requestId(1)}`);
  await expect(page.getByTestId('request-state')).toHaveText('Assigned');
  await expect(page.getByTestId('work-orders-not-permitted')).toContainText('may not see');
  await expect(page.getByTestId('work-orders-none')).toHaveCount(0);
  await expect(page.locator('main [data-refusal]')).toHaveCount(0);
  await axe(page);
  const takeover = panel(page, 'take-over');
  await takeover.getByLabel('Reason').selectOption('CUSTOMER_REQUEST');
  await takeover.getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId('take-over-statement')).toContainText(
    'cannot say whether a visit is under way',
  );
  await takeover.getByRole('button', { name: /^Confirm: / }).click();
  await decided(page, 'taken over');
  await expect(page.getByTestId('request-state')).toContainText('manual dispatch');
});

test('the takeover a person decides on (AC-1): a request the list does not hold is opened by its identifier, taken over at the version read, then assigned', async ({
  page,
}) => {
  const ds = new DispatchStub();
  // scheduled with an active technician: in no list
  ds.serviceRequests = [
    serviceRequest(1),
    serviceRequest(2, {
      state: 'SCHEDULED',
      reason: null,
      version: 4,
      candidates: [stubCandidate(1), stubCandidate(2, { rank: 2 })],
      assignment: {
        id: '00000990-0000-4000-8000-000000000000',
        technician_id: technicianId(1),
        candidate_id: stubCandidate(1).id,
      },
      visits: ['00001190-0000-4000-8000-000000000000'],
    }),
  ];
  await enter(page, ds, '/ops/dispatch');
  await expect(page.locator('[data-section="dispatch-list"] tbody tr')).toHaveCount(1);
  const field = page.getByLabel(/^Request reference/);
  await field.fill('not-an-id');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByTestId('open-by-id')).toHaveCount(0);
  await field.fill(`  ${requestId(2).toUpperCase()} `);
  await axe(page);
  await page.getByTestId('open-by-id').click();
  await expect(page.getByTestId('request-state')).toHaveText('Scheduled');
  await expect(page.getByTestId('request-version')).toHaveText('4');
  // what the screen cannot know is said before the takeover (G-OPSW-006-3)
  await expect(page.getByTestId('assignment-not-shown')).toContainText('can be older');
  await panel(page, 'take-over').getByLabel('Reason').selectOption('CUSTOMER_REQUEST');
  await confirm(page, 'take-over');
  await decided(page, 'taken over');
  await expect(page.getByTestId('assignment-not-shown')).toHaveCount(0);
  await panel(page, 'assign')
    .getByLabel('Technician', { exact: true })
    .selectOption(technicianId(2));
  await confirm(page, 'assign');
  await decided(page, 'was assigned');
  expect(posts(ds).map((r) => r.body)).toEqual([
    { expected_version: 4, reason_code: 'CUSTOMER_REQUEST' },
    { assignee_technician_id: technicianId(2) },
  ]);
  expect(ds.find(requestId(2))?.assignment?.technician_id).toBe(technicianId(2));
  noViolations(ds);
});

test('a request the server does not know, a closed one, and an address that is not an identifier', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(2, { state: 'CANCELLED' })];
  await enter(page, ds, workbench(9));
  await expect(page.locator('[data-refusal="request_not_found"]')).toBeVisible();
  await expect(page.locator('[data-section="request"]')).toHaveCount(0);
  await page.goto(workbench(2));
  await expect(page.getByTestId('no-action')).toBeVisible();
  await expect(page.locator('[data-section="actions"] [data-action]')).toHaveCount(0);
  await page.goto('/ops/dispatch/not-an-id');
  await expect(page.getByTestId('not-found')).toBeVisible();
  expect(ds.requestsTo(/not-an-id/)).toHaveLength(0);
  expect(posts(ds)).toHaveLength(0);
});

test('a failed re-read keeps what is shown, says so and switches actions off until a read answers', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.serviceRequests = [
    serviceRequest(1, { state: 'MANUAL_DISPATCH', candidates: [stubCandidate(1)] }),
  ];
  await enter(page, ds, workbench(1));
  const button = panel(page, 'assign').getByRole('button', { name: 'Review and confirm' });
  await expect(button).toBeEnabled();
  ds.failNext = {
    match: /^\/api\/v1\/manage\/service-requests\/[0-9a-f-]{36}$/,
    answer: {
      status: 503,
      body: { error: { code: 'DATABASE_UNAVAILABLE', message: 'x', retryable: true, details: {} } },
    },
  };
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.locator('[data-refusal="unavailable"]')).toBeVisible();
  await expect(page.getByTestId('request-state')).toHaveText(
    'Waiting for a person (manual dispatch)',
  );
  await expect(button).toBeDisabled();
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.locator('[data-refusal="unavailable"]')).toHaveCount(0);
  await expect(button).toBeEnabled();
  expect(posts(ds)).toHaveLength(0);
  noViolations(ds);
});

test('review I-1: after a command only the server’s newest read counts: what another person did since replaces it', async ({
  page,
}) => {
  const ds = new DispatchStub();
  ds.serviceRequests = [
    serviceRequest(1, {
      state: 'OFFERING',
      reason: null,
      version: 2,
      candidates: [stubCandidate(1)],
    }),
  ];
  await enter(page, ds, workbench(1));
  await confirm(page, 'offer');
  await decided(page, 'An offer was sent');
  await panel(page, 'escalate').getByLabel('Reason').selectOption('NO_ELIGIBLE_TECHNICIAN');
  await confirm(page, 'escalate');
  await decided(page, 'manual dispatch');
  await expect(panel(page, 'assign')).toBeVisible();
  // another person assigns it elsewhere: the next read shows that, and assign is gone
  const record = ds.find(requestId(1));
  if (record !== undefined) {
    record.state = 'ASSIGNED';
    record.version += 1;
  }
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByTestId('request-state')).toHaveText('Assigned');
  await expect(page.getByTestId('request-version')).toHaveText(String(record?.version));
  await expect(panel(page, 'assign')).toHaveCount(0);
  await expect(panel(page, 'take-over')).toBeVisible();
  noViolations(ds);
});

type Stubs = Awaited<ReturnType<typeof stub>>;

/** The server carries the command out and its answer never arrives, for as long as `on` is true. */
function loseAnswers(ds: DispatchStub, stubs: Stubs, end: string): { on: boolean } {
  const net = { on: true };
  stubs.handler = (request) => {
    const answer = ds.handler(request);
    return net.on && request.path.endsWith(end)
      ? {
          status: 503,
          body: { error: { code: 'DATABASE_COMMIT_UNKNOWN', message: 'x', retryable: true } },
        }
      : answer;
  };
  return net;
}

test('an offer whose answer was lost, with no policy active since: pressing again is the same request, and the offer stays', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.serviceRequests = [
    serviceRequest(1, {
      state: 'OFFERING',
      reason: null,
      version: 2,
      candidates: [stubCandidate(1), stubCandidate(2)],
    }),
  ];
  const { stubs } = await enter(page, ds, workbench(1));
  const net = loseAnswers(ds, stubs, '/offer');
  await confirm(page, 'offer');
  await expect(refusal(page)).toBeVisible({ timeout: 30_000 });
  expect(ds.find(requestId(1))?.liveOffer).toBe(true);
  net.on = false;
  ds.policyActive = false;
  await expect(panel(page, 'offer').getByRole('button').first()).toBeEnabled();
  await confirm(page, 'offer');
  await decided(page, 'This request had already been carried out');
  await expect(page.getByTestId('request-state')).not.toContainText('manual dispatch');
  expect(ds.find(requestId(1))).toMatchObject({ liveOffer: true, state: 'OFFERING' });
  expect(new Set(posts(ds).map((r) => r.key)).size).toBe(1);
  await axe(page);
  noViolations(ds);
});

test('an assignment refused after one without an answer: the instruction stays, and it is said of this try only', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.serviceRequests = [
    serviceRequest(1, { state: 'MANUAL_DISPATCH', candidates: [stubCandidate(1)] }),
  ];
  await enter(page, ds, workbench(1));
  const refuse = (status: number, code: string, times: number): void => {
    ds.failNext = {
      match: /\/assign$/,
      times,
      answer: { status, body: { error: { code, message: 'x', retryable: false, details: {} } } },
    };
  };
  refuse(500, 'INTERNAL_ERROR', 20);
  await confirm(page, 'assign');
  await expect(refusal(page)).toBeVisible({ timeout: 30_000 });
  refuse(422, 'FULFILLMENT_NOT_ELIGIBLE', 1);
  await expect(panel(page, 'assign').getByRole('button').first()).toBeEnabled();
  await confirm(page, 'assign');
  const said = page.locator('[data-refusal="not_eligible"]');
  await expect(said).toContainText(
    'The reasons it named are listed below. Nothing was changed. This answer is about this try only: an earlier try had no clear answer',
  );
  noViolations(ds);
});

test('a command whose re-read fails: its result is said, the old state is marked stale and nothing can be sent from it', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1, { state: 'MATCHING', reason: null, version: 2 })];
  await enter(page, ds, workbench(1));
  await panel(page, 'escalate').getByLabel('Reason').selectOption('NO_ELIGIBLE_TECHNICIAN');
  ds.failNext = {
    match: /^\/api\/v1\/manage\/service-requests\/[0-9a-f-]{36}$/,
    answer: {
      status: 503,
      body: { error: { code: 'DATABASE_UNAVAILABLE', message: 'x', retryable: true, details: {} } },
    },
  };
  await confirm(page, 'escalate');
  await decided(page, 'manual dispatch');
  await expect(page.locator('[data-refusal="unavailable"]')).toBeVisible();
  for (const button of await page.getByRole('button', { name: 'Review and confirm' }).all()) {
    await expect(button).toBeDisabled();
  }
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(panel(page, 'assign')).toBeVisible();
  expect(posts(ds)).toHaveLength(1);
});

test('review N-2: an open confirmation closes when the version it names changes', async ({
  page,
}) => {
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1, { state: 'SCHEDULED', flagged: true, version: 7 })];
  await enter(page, ds, workbench(1));
  const takeOver = panel(page, 'take-over');
  await takeOver.getByLabel('Reason').selectOption('TECHNICIAN_UNAVAILABLE');
  await takeOver.getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId('take-over-statement')).toContainText('version 7');
  const record = ds.find(requestId(1));
  if (record !== undefined) record.version = 8;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByTestId('request-version')).toHaveText('8');
  await expect(page.getByTestId('take-over-statement')).toHaveCount(0);
  await expect(panel(page, 'take-over').getByRole('button', { name: /^Confirm: / })).toHaveCount(0);
  expect(posts(ds)).toHaveLength(0);
});

test('review N-3: actions are off while a read is in flight and come back when it answers', async ({
  page,
}) => {
  const ds = new DispatchStub();
  ds.serviceRequests = [
    serviceRequest(1, { state: 'MANUAL_DISPATCH', candidates: [stubCandidate(1)] }),
  ];
  await enter(page, ds, workbench(1));
  const button = panel(page, 'assign').getByRole('button', { name: 'Review and confirm' });
  await expect(button).toBeEnabled();
  ds.readDelayMs = 3_000;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(button).toBeDisabled();
  await expect(button).toBeEnabled({ timeout: 10_000 });
  expect(posts(ds)).toHaveLength(0);
});

test('review N-B: only the latest read is shown; an earlier slow read that answers after a later one is discarded', async ({
  page,
}) => {
  const ds = new DispatchStub();
  ds.serviceRequests = [
    serviceRequest(1, { state: 'MANUAL_DISPATCH', version: 5, candidates: [stubCandidate(1)] }),
  ];
  await enter(page, ds, workbench(1));
  await expect(page.getByTestId('request-version')).toHaveText('5');
  const reads = requestReads(ds);
  // read A: slow, computed while the request is still at version 5
  ds.readDelays = [4_000];
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => requestReads(ds)).toBeGreaterThan(reads);
  // the request changes; read B starts later and answers first
  const record = ds.find(requestId(1));
  if (record !== undefined) {
    record.state = 'OFFERING';
    record.reason = null;
    record.version = 6;
  }
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByTestId('request-version')).toHaveText('6');
  await expect(page.getByTestId('request-state')).toHaveText('Offering');
  // read A answers now, with the old state: it must not replace what B showed
  await page.waitForTimeout(5_000);
  await expect(page.getByTestId('request-version')).toHaveText('6');
  await expect(page.getByTestId('request-state')).toHaveText('Offering');
  await expect(panel(page, 'assign')).toHaveCount(0);
  expect(posts(ds)).toHaveLength(0);
});

test('review M7: a refusal that says the state changed re-reads: the current state is shown and nothing is resent', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1, { state: 'MATCHING', reason: null, version: 2 })];
  await enter(page, ds, workbench(1));
  await expect(panel(page, 'generate-candidates')).toBeVisible();
  // the matching job moved it on meanwhile
  const record = ds.find(requestId(1));
  if (record !== undefined) {
    record.state = 'OFFERING';
    record.liveOffer = true;
    record.version += 1;
  }
  await confirm(page, 'generate-candidates');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'state_changed');
  await expect(page.getByTestId('request-state')).toHaveText('Offering');
  await expect(page.getByTestId('request-version')).toHaveText('3');
  await expect(panel(page, 'generate-candidates')).toHaveCount(0);
  expect(posts(ds)).toHaveLength(1);
  noViolations(ds);
});

// FIX-OPSW-006 Part 2 (P2-1 to P2-5): the request's Operations case -------------------------------

const CASE_KEYS = ['ops-case.create', 'ops-case.read'];
const caseSection = (page: Page): Locator => page.locator('[data-section="case-link"]');
const casePosts = (ds: DispatchStub) => ds.requestsTo(/^POST \/api\/v1\/manage\/ops\/cases$/);

test('the case link: nothing is sent until Confirm, the case is opened once about the request, and the link leads to its workspace', async ({
  page,
}) => {
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1)];
  await enter(page, ds, workbench(1), meWith(CASE_KEYS));
  await expect(panel(page, 'open-case')).toBeVisible();
  await panel(page, 'open-case').getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId('open-case-statement')).toContainText(
    'Nothing changes on the request.',
  );
  expect(casePosts(ds)).toHaveLength(0);
  await panel(page, 'open-case')
    .getByRole('button', { name: /^Confirm: / })
    .click();
  const linked = page.getByTestId('case-linked');
  await expect(linked).toHaveAttribute('data-how', 'opened');
  await expect(page.getByTestId('case-link')).toHaveAttribute('href', `/ops/cases/${caseId(1)}`);
  await expect(panel(page, 'open-case')).toHaveCount(0);
  const sent = casePosts(ds);
  expect(sent).toHaveLength(1);
  expect(sent[0]?.body).toEqual({
    case_kind: 'DISPATCH',
    subject_type: 'SERVICE_REQUEST',
    subject_id: requestId(1),
  });
  expect(sent[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
  // the request itself was not touched
  expect(posts(ds)).toHaveLength(1);
  expect(ds.find(requestId(1))?.version).toBe(5);
  await axe(page);
  // Refresh drops what was shown and asks again: the server now names the working case, with a
  // new key, and opens nothing
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(linked).toHaveCount(0);
  expectConsoleErrors(REFUSED_STATUS);
  await confirm(page, 'open-case');
  await expect(linked).toHaveAttribute('data-how', 'existing');
  await expect(page.getByTestId('case-link')).toHaveAttribute('href', `/ops/cases/${caseId(1)}`);
  expect(casePosts(ds)).toHaveLength(2);
  expect(casePosts(ds)[1]?.key).not.toBe(sent[0]?.key);
  expect(ds.cases.size).toBe(1);
  expect(ds.violations).toEqual([]);
});

test('a working case already exists: the server’s duplicate names it, it is shown as the link and nothing is opened or resent', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1)];
  ds.cases.set(requestId(1), caseId(7));
  await enter(page, ds, workbench(1), meWith(CASE_KEYS));
  await confirm(page, 'open-case');
  await expect(page.getByTestId('case-linked')).toHaveAttribute('data-how', 'existing');
  await expect(page.getByTestId('case-linked')).toContainText('none was opened');
  await expect(page.getByTestId('case-link')).toHaveAttribute('href', `/ops/cases/${caseId(7)}`);
  expect(casePosts(ds)).toHaveLength(1);
  expect(ds.cases.size).toBe(1);
  await expect(refusal(page)).toHaveCount(0);
});

test('the case link follows the server’s keys and refusals: no key, no control; a refusal opens nothing and shows no server prose', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1)];
  await enter(page, ds, workbench(1));
  await expect(page.getByTestId('case-link-not-permitted')).toBeVisible();
  await expect(caseSection(page).getByRole('button')).toHaveCount(0);
  // a holder of the create key alone: the refusal, then the case as a reference without a link
  const holder = new DispatchStub();
  holder.serviceRequests = [serviceRequest(1)];
  holder.failNext = {
    match: /^\/api\/v1\/manage\/ops\/cases$/,
    answer: {
      status: 409,
      body: {
        error: {
          code: 'OPERATIONS_CASE_DUPLICATE',
          message: 'SERVER PROSE THAT MUST NOT BE SHOWN',
          retryable: false,
          details: { case_id: 'javascript:alert(1)' },
        },
      },
    },
  };
  await enter(page, holder, workbench(1), meWith(['ops-case.create']));
  await confirm(page, 'open-case');
  await expect(page.locator('[data-refusal="case_not_opened"]')).toBeVisible();
  await expect(page.getByTestId('case-linked')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('SERVER PROSE');
  await confirm(page, 'open-case');
  await expect(page.getByTestId('case-reference')).toBeVisible();
  await expect(caseSection(page).getByRole('link')).toHaveCount(0);
  expect(holder.cases.size).toBe(1);
});

test('G-OPSW-006-5: once a case is linked, the takeover is withdrawn here and the screen points to the case; nothing is taken over', async ({
  page,
}) => {
  const ds = new DispatchStub();
  ds.serviceRequests = [
    serviceRequest(1, {
      state: 'SCHEDULED',
      flagged: true,
      reason: 'ASSIGNED_TECHNICIAN_UNAVAILABLE',
      version: 7,
    }),
  ];
  await enter(page, ds, workbench(1), meWith(CASE_KEYS));
  await expect(panel(page, 'take-over')).toBeVisible();
  await confirm(page, 'open-case');
  await expect(page.getByTestId('case-linked')).toBeVisible();
  await expect(panel(page, 'take-over')).toHaveCount(0);
  await expect(page.getByTestId('take-over-through-case')).toBeVisible();
  expect(ds.requestsTo(/take-over$/)).toHaveLength(0);
  expect(ds.find(requestId(1))?.state).toBe('SCHEDULED');
  // Refresh forgets the link, so the direct takeover is offered again until the case is found
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(panel(page, 'take-over')).toBeVisible();
  expect(ds.violations).toEqual([]);
});

const ASKED = 'Reached: they asked Fixora to close the request';
const GO_ON = 'Reached: they still want the work';
const askedToClose = () => [
  { channel: 'PHONE', outcome: 'ASKED_TO_CLOSE', recorded_at: '2026-11-20T11:00:00.000Z' },
];
const closeButton = (page: Page): Locator =>
  panel(page, 'close-asked').getByRole('button', { name: 'Review and confirm' });

async function recordTry(page: Page, way: string, outcome: string): Promise<void> {
  const scope = panel(page, 'record-contact');
  await scope.getByLabel('How you tried').selectOption({ label: way });
  await scope.getByLabel('What came of it').selectOption({ label: outcome });
  await confirm(page, 'record-contact');
  await decided(page, `Recorded: ${way}. ${outcome}.`);
}

test('the customer asked to close (G-FUL-002-1, Q7a): each try is recorded, the wish switches the close on, what follows is said first, and the result is announced', async ({
  page,
}) => {
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1, { version: 5 })];
  await enter(page, ds, workbench(1));
  const record = panel(page, 'record-contact');
  const close = panel(page, 'close-asked');
  await expect(page.getByTestId('tries-none')).toBeVisible();
  await expect(closeButton(page)).toBeDisabled();
  await expect(page.getByTestId('not-reached-closed')).toContainText(
    'The owner has not approved how many tries that needs',
  );
  await recordTry(page, 'Phone call', 'Not reached');
  // a try without an answer closes nothing, and the next one starts from an empty choice
  await expect(closeButton(page)).toBeDisabled();
  await expect(record.getByLabel('How you tried')).toHaveValue('');
  await expect(record.getByLabel('What came of it')).toHaveValue('');
  await recordTry(page, 'Email', ASKED);
  await decided(page, 'The request is still open');
  await expect(page.locator(':focus')).toContainText('The request is still open');
  await expect(page.getByTestId('tries').getByRole('listitem')).toHaveText([
    /^Phone call, .* Not reached\.$/,
    /^Email, .* Reached: they asked Fixora to close the request\.$/,
  ]);
  await expect(page.getByTestId('request-state')).toHaveText(
    'Waiting for a person (manual dispatch)',
  );
  await axe(page);

  await closeButton(page).click();
  for (const told of [
    'the customer asked',
    'No visit is booked and no technician is on it now',
    'Nothing is charged',
    'does not touch a hold on the customer’s card',
    'if it cannot, a person at Fixora is told',
    'cannot be undone',
  ]) {
    await expect(page.getByTestId('close-asked-statement')).toContainText(told);
  }
  await axe(page);
  await close.getByRole('button', { name: 'Go back' }).click();
  expect(ds.requestsTo(/\/close-before-work$/)).toHaveLength(0);
  await confirm(page, 'close-asked');
  await decided(page, 'The request is closed, because the customer asked.');
  await expect(page.locator(':focus')).toContainText('The request is closed');
  await decided(page, 'A hold on their card is freed by itself when no work had started');
  await decided(
    page,
    'closed in the manual actions of its case, by someone who has no part in the job',
  );
  await expect(page.getByTestId('request-state')).toHaveText('Cancelled');
  await expect(close).toHaveCount(0);
  await expect(record).toHaveCount(0);
  await expect(page.getByTestId('tries').getByRole('listitem')).toHaveCount(2);
  expect(posts(ds).map((r) => r.body)).toEqual([
    { channel: 'PHONE', outcome: 'NOT_REACHED' },
    { channel: 'EMAIL', outcome: 'ASKED_TO_CLOSE' },
    { expected_version: 7, reason_code: 'HOMEOWNER_ASKED' },
  ]);
  await axe(page);
  noViolations(ds);
});

test('the customer changed their mind: the close is off again, also when a colleague recorded it meanwhile', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1, { contacts: askedToClose() })];
  await enter(page, ds, workbench(1));
  await expect(closeButton(page)).toBeEnabled();
  const record = ds.find(requestId(1));
  if (record === undefined) throw new Error('no request');
  // a colleague talks to the customer after this screen read the request
  record.contacts.push({
    channel: 'PHONE',
    outcome: 'WANTS_TO_GO_ON',
    recorded_at: '2026-11-20T12:00:00.000Z',
  });
  record.wish = 'WANTS_TO_GO_ON';
  record.version += 1;
  await confirm(page, 'close-asked');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'conflict');
  await expect(page.getByTestId('customer-wish')).toContainText('they still want the work');
  await expect(closeButton(page)).toBeDisabled();
  expect(record.state).toBe('MANUAL_DISPATCH');
  expect(ds.requestsTo(/\/close-before-work$/)).toHaveLength(1);
  await recordTry(page, 'Text message', ASKED);
  await expect(closeButton(page)).toBeEnabled();
  await recordTry(page, 'Phone call', GO_ON);
  await expect(closeButton(page)).toBeDisabled();
  noViolations(ds);
});

test('the close without a fresh sign-in: the server’s refusal asks for one, and the same request is sent once after', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.recentSignIn = false;
  ds.serviceRequests = [serviceRequest(1, { contacts: askedToClose() })];
  await enter(page, ds, workbench(1));
  await confirm(page, 'close-asked');
  await expect(page.locator('[data-state="recent_sign_in_required"]')).toBeVisible();
  expect(ds.find(requestId(1))?.state).toBe('MANUAL_DISPATCH');
  ds.recentSignIn = true;
  await signInWithEmailCode(page);
  await confirm(page, 'close-asked');
  await decided(page, 'The request is closed');
  const sent = ds.requestsTo(/\/close-before-work$/);
  expect(sent).toHaveLength(2);
  expect(sent[1]?.key).toBe(sent[0]?.key);
  noViolations(ds);
});

test('the close refused: started work, finished work and a tie to the job each say what to do; nothing is closed or sent again', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1, { contacts: askedToClose(), work: 'STARTED' })];
  await enter(page, ds, workbench(1));
  const record = ds.find(requestId(1));
  if (record === undefined) throw new Error('no request');
  const refused = async (id: string, next: string): Promise<void> => {
    await confirm(page, 'close-asked');
    const said = panel(page, 'close-asked').locator('[data-refusal]');
    await expect(said).toHaveAttribute('data-refusal', id);
    await expect(said).toContainText(next);
    await expect(said).toBeInViewport();
    await expect(closeButton(page)).toBeFocused();
    expect(record.state).toBe('MANUAL_DISPATCH');
  };
  await refused('work_started', 'tell your lead');
  await axe(page);
  record.work = 'COMPLETED';
  await refused('work_completed', 'Assign nobody');
  ds.tied = true;
  await refused('actor_not_permitted', 'Ask another staff member');
  expect(ds.requestsTo(/\/close-before-work$/)).toHaveLength(3);
  noViolations(ds);
});

test('a try whose answer was lost is written once and shown; the next real one of the same kind is another', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1)];
  const { stubs } = await enter(page, ds, workbench(1));
  let lose = true;
  // the server writes the try, and its answer never arrives
  stubs.handler = (request) => {
    const answer = ds.handler(request);
    return lose && request.path.endsWith('/homeowner-contacts')
      ? { status: 500, body: { error: { code: 'INTERNAL_UNEXPECTED', message: 'x' } } }
      : answer;
  };
  const scope = panel(page, 'record-contact');
  await scope.getByLabel('How you tried').selectOption('PHONE');
  await scope.getByLabel('What came of it').selectOption('NOT_REACHED');
  await confirm(page, 'record-contact');
  // the page read again shows it: said, and nothing stays chosen that would ask for this one again
  await expect(page.getByTestId('tries').getByRole('listitem')).toHaveCount(1, { timeout: 30_000 });
  await decided(page, 'The answer to your request was lost.');
  await decided(page, 'shows a try like yours: Phone call. Not reached.');
  await expect(refusal(page)).toHaveCount(0);
  await expect(scope.getByLabel('How you tried')).toHaveValue('');
  await expect(scope.getByLabel('What came of it')).toHaveValue('');
  const sent = ds.requestsTo(/\/homeowner-contacts$/);
  expect(new Set(sent.map((r) => r.key)).size).toBe(1);
  expect(ds.find(requestId(1))?.contacts).toHaveLength(1);

  // an hour later, the same way and the same outcome: a second try, not the first one again
  lose = false;
  await recordTry(page, 'Phone call', 'Not reached');
  await expect(page.getByTestId('tries').getByRole('listitem')).toHaveCount(2);
  expect(ds.find(requestId(1))?.contacts).toHaveLength(2);
  noViolations(ds);
});

test('the customer is asked in the app (G-ID-009-4): one question at a time, no answer changes nothing, and a yes takes the wish to close back', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1, { contacts: askedToClose() })];
  await enter(page, ds, workbench(1));
  const ask = panel(page, 'ask-customer');
  const askButton = ask.getByRole('button', { name: 'Review and confirm' });
  const told = page.getByTestId('app-question');
  await expect(told).toHaveCount(0);
  await askButton.click();
  await expect(page.getByTestId('ask-customer-statement')).toContainText(
    'No email or text message is sent',
  );
  await axe(page);
  await ask.getByRole('button', { name: 'Go back' }).click();
  expect(ds.requestsTo(/\/homeowner-question$/)).toHaveLength(0);
  await confirm(page, 'ask-customer');
  await decided(page, 'The customer was asked in the app.');
  await expect(told).toContainText('No answer yet.');
  await expect(page.getByTestId('question-waits')).toBeVisible();
  await expect(askButton).toBeDisabled();
  // their page says that the request stays open, so it cannot be closed under them
  await expect(closeButton(page)).toBeDisabled();
  await expect(page.getByTestId('customer-wish')).toContainText(
    'If they tell you again to close it',
  );
  await axe(page);

  ds.customerSaysYes(requestId(1));
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(told).toContainText('yes, keep looking');
  await expect(page.getByTestId('customer-wish')).toContainText('they still want the work');
  await expect(closeButton(page)).toBeDisabled();
  await expect(askButton).toBeEnabled();
  expect(ds.find(requestId(1))?.state).toBe('MANUAL_DISPATCH');
  expect(ds.requestsTo(/\/homeowner-question$/).map((r) => r.body)).toEqual([{}]);
  noViolations(ds);
});

test('a colleague asked meanwhile: the close is refused, and the wish recorded again ends the question and closes', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1, { contacts: askedToClose() })];
  await enter(page, ds, workbench(1));
  const record = ds.find(requestId(1));
  if (record === undefined) throw new Error('no request');
  await expect(closeButton(page)).toBeEnabled();
  // under the version this page read, so that the question itself is what refuses
  record.question = { asked_at: '2026-11-20T12:00:00.000Z', answered_at: null, open: true };
  await confirm(page, 'close-asked');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'question_open');
  await expect(refusal(page)).toContainText('nothing was closed');
  await expect(closeButton(page)).toBeDisabled();
  expect(ds.find(requestId(1))?.state).toBe('MANUAL_DISPATCH');
  await recordTry(page, 'Phone call', 'Reached: they asked Fixora to close the request');
  await expect(closeButton(page)).toBeEnabled();
  await confirm(page, 'close-asked');
  await expect.poll(() => ds.find(requestId(1))?.state).toBe('CANCELLED');
  noViolations(ds);
});

test('the question refused: a colleague asked first, and words nobody approved yet', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1)];
  await enter(page, ds, workbench(1));
  const said = panel(page, 'ask-customer').locator('[data-refusal]');
  ds.wordsApproved = false;
  await confirm(page, 'ask-customer');
  await expect(said).toHaveAttribute('data-refusal', 'question_not_approved');
  await expect(said).toContainText('the customer was not asked');
  ds.wordsApproved = true;
  const record = ds.find(requestId(1));
  if (record === undefined) throw new Error('no request');
  record.question = { asked_at: '2026-11-20T12:00:00.000Z', answered_at: null, open: true };
  record.version += 1;
  await confirm(page, 'ask-customer');
  await expect(said).toHaveAttribute('data-refusal', 'question_open');
  await expect(page.getByTestId('app-question')).toContainText('No answer yet.');
  noViolations(ds);
});

test('a try that never reached the server, and a colleague’s like it: the page does not call it this person’s, and theirs can be recorded', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1)];
  const { stubs } = await enter(page, ds, workbench(1));
  let lose = true;
  const keys: (string | undefined)[] = [];
  stubs.handler = (request) => {
    if (!request.path.endsWith('/homeowner-contacts')) return ds.handler(request);
    keys.push(request.headers['idempotency-key']);
    if (!lose) return ds.handler(request);
    const record = ds.find(requestId(1));
    if (record?.contacts.length === 0)
      record.contacts.push({
        channel: 'PHONE',
        outcome: 'NOT_REACHED',
        recorded_at: '2026-11-20T11:58:00.000Z',
      });
    return { status: 500, body: { error: { code: 'INTERNAL_UNEXPECTED', message: 'x' } } };
  };
  await panel(page, 'record-contact').getByLabel('How you tried').selectOption('PHONE');
  await panel(page, 'record-contact').getByLabel('What came of it').selectOption('NOT_REACHED');
  await confirm(page, 'record-contact');
  await expect(page.getByTestId('tries').getByRole('listitem')).toHaveCount(1, { timeout: 30_000 });
  await decided(page, 'shows a try like yours: Phone call. Not reached.');
  await decided(page, 'If it is not yours, record yours again.');
  lose = false;
  await recordTry(page, 'Phone call', 'Not reached');
  await expect(page.getByTestId('tries').getByRole('listitem')).toHaveCount(2);
  expect(ds.find(requestId(1))?.contacts).toHaveLength(2);
  // another try, not the lost one again
  expect(new Set(keys).size).toBe(2);
  noViolations(ds);
});

test('a try that never reached the server: it stays chosen, and is sent again under the same key', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.serviceRequests = [serviceRequest(1)];
  const { stubs } = await enter(page, ds, workbench(1));
  let lose = true;
  const keys: (string | undefined)[] = [];
  stubs.handler = (request) => {
    if (!request.path.endsWith('/homeowner-contacts')) return ds.handler(request);
    keys.push(request.headers['idempotency-key']);
    return lose
      ? { status: 500, body: { error: { code: 'INTERNAL_UNEXPECTED', message: 'x' } } }
      : ds.handler(request);
  };
  const scope = panel(page, 'record-contact');
  await scope.getByLabel('How you tried').selectOption('PHONE');
  await scope.getByLabel('What came of it').selectOption('NOT_REACHED');
  await confirm(page, 'record-contact');
  await expect(refusal(page)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('tries-none')).toBeVisible();
  await expect(scope.getByLabel('How you tried')).toHaveValue('PHONE');
  lose = false;
  await confirm(page, 'record-contact');
  await decided(page, 'Recorded: Phone call. Not reached.');
  await expect(page.getByTestId('tries').getByRole('listitem')).toHaveCount(1);
  expect(new Set(keys).size).toBe(1);
  noViolations(ds);
});

for (const [id, answer] of [
  ['record-contact', 'done'],
  ['record-contact', 'lost'],
  ['close-asked', 'refused'],
] as const) {
  test(`${id}: a person who went on to another field before the answer (${answer}) is not moved`, async ({
    page,
  }) => {
    if (answer !== 'done') expectConsoleErrors(REFUSED_STATUS);
    const ds = new DispatchStub();
    ds.serviceRequests = [serviceRequest(1, { contacts: askedToClose() })];
    ds.tied = answer === 'refused';
    const { stubs } = await enter(page, ds, workbench(1));
    await page.setViewportSize({ width: 1280, height: 500 });
    stubs.handler = (request) => {
      const made = ds.handler(request);
      if (request.method !== 'POST') return made;
      return answer === 'lost'
        ? {
            status: 500,
            body: { error: { code: 'INTERNAL_UNEXPECTED', message: 'x' } },
            delayMs: 300,
          }
        : made === undefined
          ? made
          : { ...made, delayMs: 700 };
    };
    if (id === 'record-contact') {
      await panel(page, id).getByLabel('How you tried').selectOption('PHONE');
      await panel(page, id).getByLabel('What came of it').selectOption('NOT_REACHED');
    }
    await panel(page, id).getByRole('button', { name: 'Review and confirm' }).click();
    await panel(page, id)
      .getByRole('button', { name: /^Confirm: / })
      .press('Enter');
    const other = page.getByLabel('Technician reference');
    await other.fill('0000');
    const top = () => other.evaluate((el) => el.getBoundingClientRect().top);
    // the browser has brought the field into view by now
    await page.waitForTimeout(100);
    const before = await top();
    if (answer === 'refused') await expect(refusal(page)).toBeVisible();
    else await decided(page, answer === 'done' ? 'Recorded: Phone call' : 'shows a try like yours');
    if (answer !== 'refused')
      await expect(page.getByTestId('tries').getByRole('listitem')).toHaveCount(2);
    await page.waitForTimeout(300);
    expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(2);
    await expect(other).toBeFocused();
    await expect(other).toHaveValue('0000');
    noViolations(ds);
  });
}
