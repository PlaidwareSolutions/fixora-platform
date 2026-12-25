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
): Promise<{ logs: string[] }> {
  const logs: string[] = [];
  page.on('console', (message) => logs.push(message.text()));
  const stubs = await stub(page, me);
  stubs.handler = ds.handler;
  await page.goto(path);
  await signInWithEmailCode(page);
  return { logs };
}

const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);
const refusal = (page: Page): Locator => page.locator('[data-section="actions"] [data-refusal]');
const workbench = (n: number): string => `/ops/dispatch/${requestId(n)}`;
const posts = (ds: DispatchStub) => ds.requests.filter((r) => r.method === 'POST');
const listReads = (ds: DispatchStub): number =>
  ds.requestsTo(/^GET \/api\/v1\/manage\/dispatch-exceptions$/).length;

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
  await expect(page.getByTestId('r1-notice')).toContainText('do not use this with real data');
  const rows = page.locator('[data-section="dispatch-list"] tbody tr');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('Waiting for a person (manual dispatch)');
  await expect(rows.nth(0)).toContainText('NO_ELIGIBLE_CANDIDATE');
  await expect(rows.nth(2)).toContainText('ASSIGNED_TECHNICIAN_UNAVAILABLE');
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
  await expect(page.getByTestId('work-orders')).toContainText('CANCELLED');
  await expect(page.getByTestId('r1-notice')).toBeVisible();
  await axe(page);

  await confirm(page, 'start-matching');
  await decided(page, 'Matching started');
  // a matching request is in no list: the screen goes on from the server's answer (D-3)
  await expect(page.getByTestId('from-answer')).toBeVisible();
  await confirm(page, 'generate-candidates');
  await decided(page, 'Candidates generated');
  await decided(page, '2 admitted');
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
  await expect(page.getByTestId('request-reason')).toHaveText('NO_ELIGIBLE_TECHNICIAN');
  await panel(page, 'assign')
    .getByLabel('Technician', { exact: true })
    .selectOption(technicianId(2));
  await confirm(page, 'assign');
  await decided(page, `Technician ${technicianId(2).slice(0, 8)} is assigned`);
  // review I-2 (changed on purpose, plan section 9.7): the assigned request is in no list, so the
  // screen shows the server's answer and offers no takeover (it needs the listed version)
  await expect(page.getByTestId('from-answer')).toBeVisible();
  await expect(page.getByTestId('request-state')).toHaveText('Assigned');
  await expect(panel(page, 'take-over')).toHaveCount(0);
  await expect(page.getByTestId('no-action')).toBeVisible();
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
  await decided(page, '1 visit(s) cancelled');
  await expect(page.getByTestId('request-state')).toHaveText(
    'Waiting for a person (manual dispatch)',
  );
  await panel(page, 'assign')
    .getByLabel('Technician', { exact: true })
    .selectOption(technicianId(2));
  await confirm(page, 'assign');
  await decided(page, 'is assigned');
  expect(posts(ds).map((r) => r.body)).toEqual([
    { expected_version: 7, reason_code: 'TECHNICIAN_UNAVAILABLE' },
    { assignee_technician_id: technicianId(2) },
  ]);
  expect(ds.find(requestId(1))?.assignment?.technician_id).toBe(technicianId(2));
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
  const reads = listReads(ds);
  await panel(page, 'take-over').getByLabel('Reason').selectOption('TECHNICIAN_UNAVAILABLE');
  await confirm(page, 'take-over');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'conflict');
  await expect.poll(() => listReads(ds)).toBeGreaterThan(reads);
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
  await expect(refusal(page)).toContainText('record it for your lead');
  await expect(refusal(page)).not.toContainText('SERVER PROSE');
  expect(ds.find(requestId(1))?.state).toBe('SCHEDULED');
  await axe(page);
  noViolations(ds);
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
  await assign.getByLabel('Technician identifier').fill(technicianId(3));
  await confirm(page, 'assign');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'not_eligible');
  await expect(refusal(page).getByTestId('refusal-reasons')).toContainText('FIXTURE_NOT_ELIGIBLE');
  expect(ds.find(requestId(1))?.state).toBe('MANUAL_DISPATCH');
  await assign.getByLabel('Technician identifier').fill(technicianId(4));
  await confirm(page, 'assign');
  await decided(page, 'is assigned');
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
  const reads = listReads(ds);
  await context.setOffline(false);
  await expect(page.getByTestId('offline')).toHaveCount(0);
  await expect.poll(() => listReads(ds)).toBeGreaterThan(reads);
  await expect(button).toBeEnabled();
  expect(posts(ds)).toHaveLength(0);
});

test('a request the server does not know, one it does not list, and an address that is not an identifier', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  // an assigned request whose technician is still active: in no list, so no action (G-OPSW-006-2)
  ds.serviceRequests = [serviceRequest(2, { state: 'ASSIGNED' })];
  await enter(page, ds, workbench(9));
  await expect(page.locator('[data-refusal="request_not_found"]')).toBeVisible();
  await page.goto(workbench(2));
  await expect(page.getByTestId('not-listed')).toBeVisible();
  await expect(page.getByTestId('no-action')).toBeVisible();
  await expect(panel(page, 'take-over')).toHaveCount(0);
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
    match: /^\/api\/v1\/manage\/dispatch-exceptions$/,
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

test('review I-1: a later read that contradicts the server’s answer drops it; one that cannot show the request keeps it', async ({
  page,
}) => {
  const ds = new DispatchStub();
  ds.pool = [technicianId(1)];
  ds.serviceRequests = [serviceRequest(1, { state: 'OFFERING', reason: null, version: 2 })];
  ds.serviceRequests[0]?.candidates.push(stubCandidate(1));
  await enter(page, ds, workbench(1));
  // an offer goes out: the request leaves the list (a live offer), the answer stands in
  await confirm(page, 'offer');
  await decided(page, 'An offer was sent');
  await expect(page.getByTestId('from-answer')).toBeVisible();
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect.poll(() => listReads(ds)).toBeGreaterThan(2);
  // OFFERING with a live offer is a state the list may not show: the answer still stands
  await expect(page.getByTestId('from-answer')).toBeVisible();
  await expect(panel(page, 'escalate')).toBeVisible();

  // escalate: MANUAL_DISPATCH, listed; then another person assigns it elsewhere
  await panel(page, 'escalate').getByLabel('Reason').selectOption('NO_ELIGIBLE_TECHNICIAN');
  await confirm(page, 'escalate');
  await decided(page, 'manual dispatch');
  await expect(panel(page, 'assign')).toBeVisible();
  const record = ds.find(requestId(1));
  if (record !== undefined) {
    record.state = 'ASSIGNED';
    record.version += 1;
  }
  const reads = listReads(ds);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect.poll(() => listReads(ds)).toBeGreaterThan(reads);
  // the read no longer lists it: no old answer, no assign
  await expect(page.getByTestId('not-listed')).toBeVisible();
  await expect(page.getByTestId('from-answer')).toHaveCount(0);
  await expect(panel(page, 'assign')).toHaveCount(0);
  await expect(page.getByTestId('no-action')).toBeVisible();
  // the tab becoming visible again reads under the same rule: still nothing
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(panel(page, 'assign')).toHaveCount(0);
  noViolations(ds);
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
  ds.listDelayMs = 3_000;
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
  const reads = listReads(ds);
  // read A: slow, computed while the request is still at version 5
  ds.listDelays = [4_000];
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => listReads(ds)).toBeGreaterThan(reads);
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

test('review M7: a refusal that re-reads drops the server’s earlier answer', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ds = new DispatchStub();
  ds.pool = [technicianId(1)];
  ds.serviceRequests = [
    serviceRequest(1, { state: 'CREATED', jobFailed: true, reason: 'JOB_FAILED', version: 1 }),
  ];
  await enter(page, ds, workbench(1));
  await confirm(page, 'start-matching');
  await decided(page, 'Matching started');
  await expect(page.getByTestId('from-answer')).toBeVisible();
  // the matching job moved it on meanwhile; the next command is refused and the screen re-reads
  const record = ds.find(requestId(1));
  if (record !== undefined) {
    record.state = 'OFFERING';
    record.liveOffer = true;
    record.version += 1;
  }
  await confirm(page, 'generate-candidates');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'state_changed');
  // the answer is no longer evidence: nothing is offered from it, and the list cannot show the request
  await expect(page.getByTestId('from-answer')).toHaveCount(0);
  await expect(page.getByTestId('not-listed')).toBeVisible();
  await expect(panel(page, 'generate-candidates')).toHaveCount(0);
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
