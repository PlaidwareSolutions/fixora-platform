import AxeBuilder from '@axe-core/playwright';
import { type Locator, type Page, expect } from '@playwright/test';

import { type MeAnswer, expectConsoleErrors, signInWithEmailCode, stub, test } from '../fixtures';
import {
  COMPLAINTS_ME,
  ComplaintStub,
  PROBLEMS_ME,
  complaintId,
  err,
  meWith,
  problemId,
  stubComplaint,
  stubIncident,
  stubProblem,
  workOrderId,
} from '../complaint-stub';

/**
 * The complaint and incident screens in a real browser (FIX-OPSW-009 Part 2 D-19): sign in, the
 * complaints and incidents of a work order, opening each, every complaint step, versions, the
 * approved-list refusals and the keys. The API is a stateful, real-shaped stub that checks the bearer,
 * the `Idempotency-Key`, the closed body fields and the query; each test asserts what the server
 * received. A failing request logs a browser console error, which the suite fails on unless the test
 * declares it. Rule R-1: stubs only.
 */

const REFUSED_STATUS = /Failed to load resource/;

async function enter(page: Page, cs: ComplaintStub, path: string, me: MeAnswer = COMPLAINTS_ME) {
  const stubs = await stub(page, me);
  stubs.handler = cs.handler;
  await page.goto(path);
  await signInWithEmailCode(page);
}

const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);
const posts = (cs: ComplaintStub) => cs.requests.filter((r) => r.method === 'POST');
const status = (page: Page): Locator => page.getByTestId('complaint-status');

async function confirm(page: Page, id: string): Promise<void> {
  const scope = panel(page, id);
  await scope.getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId(`${id}-statement`)).toBeVisible();
  await scope.getByRole('button', { name: /^Confirm: / }).click();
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

const noViolations = (cs: ComplaintStub): void => {
  expect(cs.violations, 'requests that broke the contract').toEqual([]);
};

test('what is waiting comes first: the complaints queue, for a holder of its key', async ({
  page,
}) => {
  const cs = new ComplaintStub();
  const queueReads: string[] = [];
  let fails = false;
  const me = meWith(['risk.complaint.read', 'ops-queue.read']);
  const stubs = await stub(page, me);
  const queueId = '00000710-0000-4000-8000-000000000000';
  stubs.handler = (request) => {
    if (request.path !== '/api/v1/manage/ops/queues') return cs.handler(request);
    queueReads.push(request.method);
    if (fails) return { status: 500, body: {} };
    return {
      status: 200,
      body: {
        data: {
          queues: [
            {
              id: queueId,
              queue_key: 'COMPLAINT_CLAIM',
              open_case_count: 2,
              oldest_opened_at: '2026-11-21T10:00:00.000Z',
              my_case_count: 0,
              untaken_incident_count: 0,
              newest_untaken_incident_opened_at: null,
            },
          ],
        },
        meta: { request_id: queueId, correlation_id: queueId },
      },
    };
  };
  await page.goto('/ops/complaints');
  await signInWithEmailCode(page);
  await expect(page.getByTestId('waiting-count')).toHaveText(
    '2 cases open. The oldest was opened Nov 21, 2026, 4:00 AM CST. A complaint can be open without a case, and is then not counted here.',
  );
  await expect(page.getByRole('link', { name: 'Open the queue' })).toHaveAttribute(
    'href',
    `/ops/queues/${queueId}`,
  );
  await expect(
    page.getByText(
      'This page cannot list every open complaint. Look them up by work order. Recording one here opens a case in the Complaints and claims queue. No message is sent to anyone.',
    ),
  ).toBeVisible();
  await axe(page);
  // Refresh reads the count again; a read that fails is said, and the old count is marked as old
  expectConsoleErrors(REFUSED_STATUS);
  fails = true;
  const before = queueReads.length;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.locator('main [data-refusal]')).toBeVisible();
  await expect(page.getByTestId('waiting-count')).toContainText('When it was last read: 2 cases');
  expect(queueReads.length).toBeGreaterThan(before);
  expect(new Set(queueReads)).toEqual(new Set(['GET']));
  noViolations(cs);
});

const problems = (page: Page): Locator => page.locator('[data-list="reported-problems"]');
const problem = (page: Page, n: number): Locator =>
  problems(page).locator(`[data-record="${problemId(n)}"]`);
const problemReads = (cs: ComplaintStub) =>
  cs.requestsTo(/^GET \/api\/v1\/manage\/customer-concerns$/);

test('what customers reported: the full words, oldest first, paged by the server’s cursor', async ({
  page,
}) => {
  const cs = new ComplaintStub();
  const words =
    '<b>Not fixed</b>\nThe tap still drips. ' + 'Averylongwordwithoutanyspace'.repeat(12);
  cs.problems = [
    stubProblem(1, { statement: words }),
    stubProblem(2, { work_order_state: 'CUSTOMER_REVIEW' }),
    stubProblem(3),
  ];
  await enter(page, cs, '/ops/complaints', PROBLEMS_ME);
  const cards = problems(page).locator('li[data-record]');
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0).locator('.statement')).toHaveText(words, { useInnerText: true });
  await expect(cards.nth(0)).toContainText('Work order 00000601');
  await expect(cards.nth(0)).toContainText('Completed');
  await expect(cards.nth(0)).toContainText('Reported Nov 21, 2026, 2:00 AM CST');
  await expect(cards.nth(1)).toContainText('Customer review');
  await expect(page.getByTestId('reported-problems-rule')).toHaveText(
    'A problem stays on this list until the job itself is closed. Opening a complaint does not take it off, and no message is sent to the customer.',
  );
  await axe(page);
  // a long word stays inside a phone's window
  await page.setViewportSize({ width: 320, height: 700 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    'the page fits its window',
  ).toBe(true);
  await problems(page).getByRole('button', { name: 'Next page' }).click();
  await expect(problem(page, 3)).toBeVisible();
  await expect(cards).toHaveCount(1);
  expect(problemReads(cs).at(-1)?.query).toEqual({ after: problemId(2) });
  await problems(page).getByRole('button', { name: 'First page' }).click();
  await expect(cards).toHaveCount(2);
  expect(posts(cs)).toHaveLength(0);
  noViolations(cs);
});

test('a complaint from a reported problem: only the reference is filled in, and the problem stays listed', async ({
  page,
}) => {
  const cs = new ComplaintStub();
  cs.problems = [stubProblem(1), stubProblem(2)];
  cs.complaints = [stubComplaint(4, { work_order_id: workOrderId(2), status: 'TRIAGED' })];
  await enter(page, cs, '/ops/complaints', PROBLEMS_ME);
  const form = panel(page, 'complaint-open');
  const reference = form.getByLabel('Work order reference');
  const open = (n: number) =>
    problem(page, n).getByRole('button', {
      name: `Open a complaint on work order ${workOrderId(n).slice(0, 8)}`,
    });
  // what was chosen for another job does not stay with the new one
  await reference.fill(workOrderId(1));
  await form.getByLabel('What it is about').selectOption('TECHNICIAN');
  await form.getByLabel('Category').selectOption('UNPROFESSIONAL_CONDUCT');
  await open(2).click();
  await expect(reference).toHaveValue(workOrderId(2));
  await expect(reference).toBeFocused();
  await expect(form.getByLabel('What it is about')).toHaveValue('');
  await expect(form.getByLabel('Category')).toHaveValue('');
  // the complaint this job already has is shown before another is opened
  await expect(page.locator('[data-section="complaint-list"] tbody tr')).toHaveCount(1);
  expect(posts(cs)).toHaveLength(0);

  // while it is being confirmed, no other problem may change the job under the confirmation
  await form.getByLabel('What it is about').selectOption('WORK_ORDER');
  await form.getByLabel('Category').selectOption('LATE_OR_NO_SHOW');
  await form.getByRole('button', { name: 'Review and confirm' }).click();
  await expect(open(1)).toBeDisabled();
  await expect(problems(page).getByRole('status')).toContainText('Finish or go back');
  await axe(page);
  await form.getByRole('button', { name: 'Go back' }).click();
  await expect(open(1)).toBeEnabled();

  await confirm(page, 'complaint-open');
  await expect(page.getByTestId('opened-complaint')).toBeVisible();
  expect(posts(cs).map((r) => r.body)).toEqual([
    { work_order_id: workOrderId(2), subject_kind: 'WORK_ORDER', category_code: 'LATE_OR_NO_SHOW' },
  ]);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(problem(page, 2)).toBeVisible();
  // the customer's words were sent nowhere
  expect(JSON.stringify(cs.requests)).not.toContain('drips');
  noViolations(cs);
});

test('what customers reported leaves the screen once the server refuses the read, and stays on a lost answer', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new ComplaintStub();
  cs.problems = [stubProblem(1)];
  await enter(page, cs, '/ops/complaints', PROBLEMS_ME);
  await expect(problem(page, 1)).toBeVisible();
  const refresh = page.getByRole('button', { name: 'Refresh' });

  cs.problemsRefused = err(503, 'DATABASE_UNAVAILABLE');
  await refresh.click();
  await expect(problems(page).getByRole('alert')).toBeVisible();
  await expect(problem(page, 1)).toBeVisible();

  cs.problemsRefused = err(403, 'AUTH_FORBIDDEN');
  await refresh.click();
  await expect(problem(page, 1)).toHaveCount(0);
  await expect(problems(page).getByRole('alert')).toBeVisible();
  await expect(page.getByText('drips')).toHaveCount(0);

  cs.problemsRefused = undefined;
  await refresh.click();
  await expect(problem(page, 1)).toBeVisible();
  await expect(problems(page).getByRole('alert')).toHaveCount(0);

  // a missing second factor asks for the code in place of the page
  cs.problemsRefused = err(403, 'AUTH_MULTI_FACTOR_REQUIRED');
  await refresh.click();
  await expect(page.getByRole('button', { name: 'Enter the code' })).toBeVisible();
  await expect(page.getByText('drips')).toHaveCount(0);
});

test('words the server refused do not come back when a later read is lost, only when one succeeds', async ({
  page,
  context,
}) => {
  expectConsoleErrors(/Failed to load resource|ERR_INTERNET_DISCONNECTED/);
  const cs = new ComplaintStub();
  cs.problems = [stubProblem(1)];
  await enter(page, cs, '/ops/complaints', PROBLEMS_ME);
  await expect(problem(page, 1)).toBeVisible();
  const refresh = page.getByRole('button', { name: 'Refresh' });
  /** Reads again and waits until the answer is on the screen. */
  const readAgain = async (): Promise<void> => {
    const before = problemReads(cs).length;
    await refresh.click();
    await expect.poll(() => problemReads(cs).length).toBeGreaterThan(before);
    await expect(refresh).toBeEnabled();
  };
  const gone = async (): Promise<void> => {
    await expect(problems(page).getByRole('alert')).toBeVisible();
    await expect(problem(page, 1)).toHaveCount(0);
    await expect(page.getByText('drips')).toHaveCount(0);
  };

  cs.problemsRefused = err(403, 'AUTH_FORBIDDEN');
  await readAgain();
  await gone();

  for (const lost of [err(503, 'DATABASE_UNAVAILABLE'), err(429, 'RATE_LIMITED')]) {
    cs.problemsRefused = lost;
    await readAgain();
    await gone();
  }

  // no connection at all: the read never reaches the server
  await context.setOffline(true);
  await refresh.click();
  await expect(refresh).toBeEnabled();
  await gone();

  cs.problemsRefused = undefined;
  await context.setOffline(false);
  await expect(problem(page, 1)).toBeVisible();
  await expect(problems(page).getByRole('alert')).toHaveCount(0);
});

test('a code entered in another tab: "Enter the code" reads the problems again', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new ComplaintStub();
  cs.problems = [stubProblem(1)];
  cs.problemsRefused = err(403, 'AUTH_MULTI_FACTOR_REQUIRED');
  await enter(page, cs, '/ops/complaints', PROBLEMS_ME);
  const enterCode = page.getByRole('button', { name: 'Enter the code' });
  await expect(enterCode).toBeVisible();
  // still refused: the page goes on asking for the code
  const before = problemReads(cs).length;
  await enterCode.click();
  await expect.poll(() => problemReads(cs).length).toBeGreaterThan(before);
  await expect(enterCode).toBeVisible();
  // the server now accepts this session
  cs.problemsRefused = undefined;
  await enterCode.click();
  await expect(problem(page, 1)).toBeVisible();
  await expect(enterCode).toHaveCount(0);
});

test('a code entered in another tab: the page returns after a refused opening or a refused lookup, with what was typed', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new ComplaintStub();
  await enter(page, cs, '/ops/complaints');
  const enterCode = page.getByRole('button', { name: 'Enter the code' });
  const open = panel(page, 'complaint-open');
  await open.getByLabel('Work order reference').fill(workOrderId(1));
  await open.getByLabel('What it is about').selectOption('WORK_ORDER');
  await open.getByLabel('Category').selectOption('LATE_OR_NO_SHOW');
  cs.complaintsRefused = err(403, 'AUTH_MULTI_FACTOR_REQUIRED');
  await confirm(page, 'complaint-open');
  await expect(enterCode).toBeVisible();
  cs.complaintsRefused = undefined;
  await enterCode.click();
  await expect(open.getByLabel('Category')).toHaveValue('LATE_OR_NO_SHOW');
  // nothing is sent again by itself
  expect(posts(cs)).toHaveLength(1);

  cs.complaintsRefused = err(403, 'AUTH_MULTI_FACTOR_REQUIRED');
  await page.locator('#complaint-lookup').fill(workOrderId(1));
  await expect(enterCode).toBeVisible();
  cs.complaintsRefused = undefined;
  await enterCode.click();
  await expect(page.getByTestId('complaint-list-empty')).toBeVisible();
  await expect(enterCode).toHaveCount(0);
  noViolations(cs);
});

test('each key on its own: the problems without the key to open, and no read without the key to read', async ({
  page,
}) => {
  const cs = new ComplaintStub();
  cs.problems = [stubProblem(1)];
  await enter(
    page,
    cs,
    '/ops/complaints',
    meWith(['risk.complaint.read', 'work-order.staff-read']),
  );
  await expect(problem(page, 1)).toBeVisible();
  await expect(page.getByRole('button', { name: /Open a complaint/ })).toHaveCount(0);

  const without = new ComplaintStub();
  without.problems = [stubProblem(1)];
  await enter(page, without, '/ops/complaints', COMPLAINTS_ME);
  await expect(page.getByTestId('problems-not-yours')).toContainText(
    'Your account cannot read those reports',
  );
  await expect(problems(page)).toHaveCount(0);
  expect(problemReads(without)).toHaveLength(0);
});

test('the complaints of a work order: what the server listed, the entries and rule R-1', async ({
  page,
}) => {
  const cs = new ComplaintStub();
  cs.complaints = [
    stubComplaint(1),
    stubComplaint(2, { status: 'TRIAGED', version: 2, subject_kind: 'CONTRACTOR' }),
    stubComplaint(3, { work_order_id: workOrderId(2) }),
  ];
  cs.truncated = true;
  await enter(page, cs, '/ops/complaints');
  await expect(page.getByRole('heading', { name: 'Complaints', exact: true })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav).toContainText('Complaints');
  await expect(nav).toContainText('Incidents');
  // the test version is said at the sign-in and under "About this app", not on the page itself
  await expect(page.getByTestId('r1-notice')).toBeHidden();
  // nothing is read until a work order identifier is typed
  expect(cs.requestsTo(/^GET \/api\/v1\/manage\/complaints$/)).toHaveLength(0);
  await page.locator('#complaint-lookup').fill(workOrderId(1));
  const rows = page.locator('[data-section="complaint-list"] tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('The contractor on it');
  await expect(page.getByTestId('complaint-list-truncated')).toBeVisible();
  await axe(page);
  await page.locator('#complaint-lookup').fill(workOrderId(2));
  await expect(rows).toHaveCount(1);
  expect(cs.requestsTo(/^GET \/api\/v1\/manage\/complaints$/).map((r) => r.query)).toEqual([
    { work_order_id: workOrderId(1) },
    { work_order_id: workOrderId(2) },
  ]);
  await page.getByRole('link', { name: `Open complaint ${complaintId(3).slice(0, 8)}` }).click();
  await expect(status(page)).toHaveText('Open');
  expect(posts(cs)).toHaveLength(0);
  noViolations(cs);
});

test('a person without the read keys sees no entry, and both pages are refused with no read sent', async ({
  page,
}) => {
  const cs = new ComplaintStub();
  await enter(
    page,
    cs,
    '/ops/complaints',
    meWith(['risk.complaint.advance', 'risk.incident.open']),
  );
  await expect(
    page.getByRole('heading', { name: 'You do not have access to this page' }),
  ).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav).not.toContainText('Complaints');
  await expect(nav).not.toContainText('Incidents');
  await page.goto('/ops/incidents');
  await expect(
    page.getByRole('heading', { name: 'You do not have access to this page' }),
  ).toBeVisible();
  expect(cs.requests).toHaveLength(0);
});

test('a complaint from open to closed through every step (AC-1): each request is what the contract allows', async ({
  page,
}) => {
  const cs = new ComplaintStub();
  await enter(page, cs, '/ops/complaints');
  const open = panel(page, 'complaint-open');
  await open.getByLabel('Work order reference').fill(workOrderId(1));
  await open.getByLabel('What it is about').selectOption('TECHNICIAN');
  await open.getByLabel('Category').selectOption('UNPROFESSIONAL_CONDUCT');
  await confirm(page, 'complaint-open');
  await expect(page.getByTestId('opened-complaint')).toBeVisible();
  expect(posts(cs)[0]?.body).toEqual({
    work_order_id: workOrderId(1),
    subject_kind: 'TECHNICIAN',
    category_code: 'UNPROFESSIONAL_CONDUCT',
  });
  // the list shows the new complaint's work order
  await expect(page.locator('[data-section="complaint-list"] tbody tr')).toHaveCount(1);
  await page.getByTestId('opened-complaint').getByRole('link').click();
  await expect(status(page)).toHaveText('Open');
  await axe(page);

  const steps: [string, string, string][] = [
    ['complaint-triage', 'triage', 'Triaged'],
    ['complaint-investigate', 'investigate', 'Being investigated'],
    ['complaint-propose', 'propose-resolution', 'Resolution proposed'],
    ['complaint-resolve', 'resolve', 'Resolved'],
    ['complaint-close', 'close', 'Closed'],
  ];
  for (const [action, , after] of steps) {
    await confirm(page, action);
    await expect(status(page)).toHaveText(after);
  }
  await expect(page.getByTestId('no-action')).toBeVisible();
  const id = cs.complaints[0]?.complaint_id ?? '';
  const stepPosts = posts(cs).slice(1);
  expect(stepPosts.map((r) => r.path)).toEqual(
    steps.map(([, path]) => `/api/v1/manage/complaints/${id}/${path}`),
  );
  expect(stepPosts.map((r) => r.body)).toEqual(
    [1, 2, 3, 4, 5].map((v) => ({ expected_version: v })),
  );
  expect(new Set(posts(cs).map((r) => r.key)).size).toBe(6);
  noViolations(cs);
});

test('no approved category list, then a code not on it: each refused with its own text, the typed values kept', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new ComplaintStub();
  cs.categories = null;
  await enter(page, cs, '/ops/complaints');
  const open = panel(page, 'complaint-open');
  await open.getByLabel('Work order reference').fill(workOrderId(1));
  await open.getByLabel('What it is about').selectOption('WORK_ORDER');
  await open.getByLabel('Category').selectOption('OTHER');
  await confirm(page, 'complaint-open');
  await expect(page.locator('[data-refusal="categories_not_approved"]')).toBeVisible();
  cs.categories = ['LATE_OR_NO_SHOW'];
  await confirm(page, 'complaint-open');
  await expect(page.locator('[data-refusal="category_not_listed"]')).toBeVisible();
  await expect(open.getByLabel('Category')).toHaveValue('OTHER');
  await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
  expect(cs.complaints).toHaveLength(0);
  // the same body is the same submission: one key for both tries
  const keys = posts(cs).map((r) => r.key);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
  noViolations(cs);
});

test('a version conflict: the complaint is read again and nothing is resent until confirmed again', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new ComplaintStub();
  cs.complaints = [stubComplaint(1, { status: 'RESOLUTION_PENDING', version: 4 })];
  await enter(page, cs, `/ops/complaints/${complaintId(1)}`);
  await expect(status(page)).toHaveText('Resolution proposed');
  const record = cs.find(complaintId(1));
  if (record !== undefined) record.version = 5;
  const reads = () =>
    cs.requestsTo(new RegExp(`^GET /api/v1/manage/complaints/${complaintId(1)}$`)).length;
  const before = reads();
  await confirm(page, 'complaint-resolve');
  await expect(page.locator('[data-section="actions"] [data-refusal]')).toHaveAttribute(
    'data-refusal',
    'conflict',
  );
  await expect.poll(reads).toBeGreaterThan(before);
  expect(cs.requestsTo(/\/resolve$/)).toHaveLength(1);
  await confirm(page, 'complaint-resolve');
  await expect(status(page)).toHaveText('Resolved');
  expect(cs.requestsTo(/\/resolve$/).map((r) => r.body)).toEqual([
    { expected_version: 4 },
    { expected_version: 5 },
  ]);
  noViolations(cs);
});

test('a reader alone is offered no open form and no step, and is told so', async ({ page }) => {
  const cs = new ComplaintStub();
  cs.complaints = [stubComplaint(1)];
  await enter(page, cs, `/ops/complaints/${complaintId(1)}`, meWith(['risk.complaint.read']));
  await expect(status(page)).toHaveText('Open');
  await expect(page.getByTestId('not-your-action')).toBeVisible();
  await expect(panel(page, 'complaint-triage')).toHaveCount(0);
  await page.getByRole('link', { name: 'Back to the complaints' }).click();
  await expect(page.getByRole('heading', { name: 'Complaints', exact: true })).toBeVisible();
  await expect(panel(page, 'complaint-open')).toHaveCount(0);
  expect(posts(cs)).toHaveLength(0);
  noViolations(cs);
});

test('nothing is sent before Confirm, offline switches the step off, and an unknown complaint says so', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new ComplaintStub();
  cs.complaints = [stubComplaint(1, { status: 'TRIAGED', version: 2 })];
  await enter(page, cs, `/ops/complaints/${complaintId(1)}`);
  const step = panel(page, 'complaint-investigate');
  await step.getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId('complaint-investigate-statement')).toContainText(
    'no finding, outcome, block, suspension',
  );
  await step.getByRole('button', { name: 'Go back' }).click();
  await page.context().setOffline(true);
  await expect(page.getByTestId('offline')).toBeVisible();
  await expect(step.getByRole('button', { name: 'Review and confirm' })).toBeDisabled();
  await page.context().setOffline(false);
  await expect(step.getByRole('button', { name: 'Review and confirm' })).toBeEnabled();
  expect(posts(cs)).toHaveLength(0);
  await page.goto(`/ops/complaints/${complaintId(9)}`);
  await expect(page.locator('[data-refusal="complaint_not_found"]')).toBeVisible();
  await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
  noViolations(cs);
});

test('the incidents of a work order, opening one with when it occurred, and its record', async ({
  page,
}) => {
  const cs = new ComplaintStub();
  cs.incidents = [stubIncident(1)];
  await enter(page, cs, '/ops/incidents');
  await expect(page.getByRole('heading', { name: 'Incidents', exact: true })).toBeVisible();
  // an incident nobody looked up must not read as one that needs nothing
  await expect(
    page.getByText(
      'This page cannot list incidents that need attention. Look them up by work order. Recording one here opens a case in the Safety queue. No message is sent to anyone, so tell the person who must act.',
    ),
  ).toBeVisible();
  await page.locator('#incident-lookup').fill(workOrderId(1));
  const rows = page.locator('[data-section="incident-list"] tbody tr');
  await expect(rows).toHaveCount(1);
  await expect(rows.nth(0)).toContainText('A leak or flooding during the service');
  await axe(page);
  const open = panel(page, 'incident-open');
  await open.getByLabel('Work order reference').fill(workOrderId(1));
  await open.getByLabel('What happened').selectOption('PERSONAL_INJURY');
  const occurred = open.getByLabel('When it occurred');
  await occurred.fill('2026-03-08T02:30');
  await expect(open.getByText('This time does not exist: the clocks go forward.')).toBeVisible();
  await expect(open.getByRole('button', { name: 'Review and confirm' })).toBeDisabled();
  await occurred.fill('2026-11-01T01:30');
  await expect(open.getByText(/^This time comes twice.* 1:30 AM CDT\.$/)).toBeVisible();
  await occurred.fill('2026-11-30T08:15');
  // before and after: nobody is told by the system, so the person at the screen must do it
  await open.getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId('incident-open-statement')).toContainText(
    'no message is sent to anyone, so tell the person who must act.',
  );
  await expect(page.getByTestId('incident-open-statement')).toContainText(
    'It occurred Nov 30, 2026, 8:15 AM CST.',
  );
  await open.getByRole('button', { name: /^Confirm: / }).click();
  await expect(page.getByTestId('opened-incident')).toContainText(
    'No message was sent to anyone, so tell the person who must act.',
  );
  await expect(rows).toHaveCount(2);
  const body = posts(cs)[0]?.body as Record<string, string>;
  expect(Object.keys(body).sort()).toEqual(['occurred_at', 'reason_code', 'work_order_id']);
  expect(body.reason_code).toBe('PERSONAL_INJURY');
  expect(body.occurred_at).toBe('2026-11-30T14:15:00.000Z');
  await page.getByTestId('opened-incident').getByRole('link').click();
  await expect(page.getByTestId('incident-status')).toHaveText('Open');
  await expect(page.locator('[data-section="incident"]')).toContainText('PERSONAL_INJURY');
  // the whole work order reference, which the forms of the claims and complaints pages ask for
  const support = page.locator('[data-section="incident"] details.support');
  await support.getByText('Details for support').click();
  await expect(support.getByText(workOrderId(1), { exact: true })).toBeVisible();
  await expect(page.locator('[data-action]')).toHaveCount(0);
  await axe(page);
  noViolations(cs);
});

test('an incident refused for no reason list, an unknown work order and a future time, each with its own text', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new ComplaintStub();
  cs.reasons = null;
  await enter(page, cs, '/ops/incidents');
  const open = panel(page, 'incident-open');
  await open.getByLabel('Work order reference').fill(workOrderId(1));
  await open.getByLabel('What happened').selectOption('WATER_DAMAGE');
  await open.getByLabel('When it occurred').fill('2026-11-30T08:15');
  await confirm(page, 'incident-open');
  await expect(page.locator('[data-refusal="reasons_not_approved"]')).toBeVisible();
  cs.reasons = ['WATER_DAMAGE'];
  await open.getByLabel('Work order reference').fill(workOrderId(7));
  await confirm(page, 'incident-open');
  await expect(page.locator('[data-refusal="work_order_unknown"]')).toBeVisible();
  await open.getByLabel('Work order reference').fill(workOrderId(1));
  await open.getByLabel('When it occurred').fill('2099-01-01T08:15');
  await confirm(page, 'incident-open');
  await expect(page.locator('[data-refusal="occurred_at_invalid"]')).toBeVisible();
  await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
  expect(cs.incidents).toHaveLength(0);
  noViolations(cs);
});
