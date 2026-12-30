import AxeBuilder from '@axe-core/playwright';
import { type Page, expect } from '@playwright/test';

import { expectConsoleErrors, signInWithEmailCode, stub, test } from '../fixtures';
import { AGENT_ID, QUEUE_AGENT_ME, QueueStub, caseId, queueId, stubCase } from '../queue-stub';

/**
 * The queue home and queue page in a real browser (FIX-OPSW-002 D-2 to D-9): the counts as the server
 * answered, "My cases", the server-side filters mirrored in the URL, the take with its confirmation,
 * version and refusals, and offline. The API is a stateful, real-shaped stub that checks the bearer,
 * the `Idempotency-Key`, the closed query and body fields; each test asserts what the server
 * received. Rule R-1: stubs only.
 */

const REFUSED_STATUS = /Failed to load resource/;

async function enter(page: Page, qs: QueueStub, path: string): Promise<void> {
  const stubs = await stub(page, QUEUE_AGENT_ME);
  stubs.handler = qs.handler;
  await page.goto(path);
  await signInWithEmailCode(page);
}

const pageReads = (qs: QueueStub): number =>
  qs.requestsTo(/^GET \/api\/v1\/manage\/ops\/queues\/[0-9a-f-]{36}\/cases$/).length;
const posts = (qs: QueueStub) => qs.requests.filter((r) => r.method === 'POST');
const row = (page: Page, n: number) => page.locator(`[data-case="${caseId(n)}"]`);

async function axe(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
    'axe violations',
  ).toEqual([]);
}

function seeded(): QueueStub {
  const qs = new QueueStub();
  qs.cases = [
    stubCase(1, 0),
    stubCase(2, 0, { state: 'ASSIGNED', assignee: AGENT_ID, version: 3 }),
    stubCase(3, 0, { state: 'ESCALATED', assignee: '22222222-2222-4222-8222-222222222222' }),
    stubCase(4, 0, { state: 'RESOLVED' }),
    stubCase(5, 1),
    stubCase(6, 0, { state: 'CLOSED' }),
  ];
  return qs;
}

test('the home shows the server’s counts and my cases, and a refresh replaces them', async ({
  page,
}) => {
  const qs = seeded();
  await enter(page, qs, '/ops');
  const table = page.getByTestId('queue-table');
  const dispatch = table.locator('[data-queue="DISPATCH"]');
  await expect(dispatch.getByTestId('open-count')).toHaveText('4');
  await expect(table.locator('[data-queue="CREDENTIAL"]').getByTestId('open-count')).toHaveText(
    '1',
  );
  await expect(table.locator('[data-queue="SAFETY"]').getByTestId('open-count')).toHaveText('0');
  await expect(page.getByTestId('my-cases')).toContainText('Dispatch: 1');
  await expect(page.getByTestId('my-cases').getByRole('link')).toHaveAttribute(
    'href',
    `/ops/queues/${queueId(0)}?assignee=me`,
  );
  await expect(page.getByTestId('review-count')).toHaveText('0 open');
  await axe(page);

  qs.cases.push(stubCase(7, 0));
  qs.cases[0] = { ...stubCase(1, 0), state: 'ASSIGNED', assignee: AGENT_ID, version: 3 };
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(dispatch.getByTestId('open-count')).toHaveText('5');
  await expect(page.getByTestId('my-cases')).toContainText('Dispatch: 2');
  expect(qs.violations).toEqual([]);
});

test('the queue page sends the filters to the server and mirrors them in the URL', async ({
  page,
}) => {
  const qs = seeded();
  await enter(page, qs, `/ops/queues/${queueId(0)}?assignee=me`);
  await expect(row(page, 2)).toBeVisible();
  await expect(row(page, 1)).toHaveCount(0);
  const first = qs.requestsTo(/cases$/).at(-1);
  expect(first?.query).toEqual({ limit: '100', assignee: 'me' });

  const filters = page.getByTestId('queue-filters');
  // the order the server uses when none is chosen is said, not "Any"
  await expect(filters.locator('[data-filter="order"] [aria-current="true"]')).toHaveText(
    'Oldest first (chosen)',
  );
  await expect(
    filters.locator('[data-filter="order"]').getByRole('link', { name: 'Any' }),
  ).toHaveCount(0);
  await filters.locator('[data-filter="assignee"]').getByRole('link', { name: 'Any' }).click();
  await filters
    .locator('[data-filter="order"]')
    .getByRole('link', { name: 'Newest first' })
    .click();
  await expect(page).toHaveURL(new RegExp(`/ops/queues/${queueId(0)}\\?order=newest$`));
  await expect(row(page, 1)).toBeVisible();
  await expect
    .poll(() => qs.requestsTo(/cases$/).at(-1)?.query)
    .toEqual({ limit: '100', order: 'newest' });
  await expect
    .poll(() =>
      page
        .locator('[data-case]')
        .evaluateAll((rows) => rows.map((r) => r.getAttribute('data-case'))),
    )
    .toEqual([caseId(4), caseId(3), caseId(2), caseId(1)]);

  await filters.locator('[data-filter="state"]').getByRole('link', { name: 'Escalated' }).click();
  await expect(page).toHaveURL(/\?state=ESCALATED&order=newest$/);
  await expect(page.locator('[data-case]')).toHaveCount(1);
  // a value the server does not accept never leaves the browser
  await page.goto(`/ops/queues/${queueId(0)}?state=CLOSED&assignee=${AGENT_ID}`);
  await expect(page.locator('[data-case]')).toHaveCount(4);
  await expect.poll(() => qs.requestsTo(/cases$/).at(-1)?.query).toEqual({ limit: '100' });
  await axe(page);
  expect(qs.violations).toEqual([]);
});

test('Take states what changes, assigns to me at the version read, and reads again', async ({
  page,
}) => {
  const qs = seeded();
  await enter(page, qs, `/ops/queues/${queueId(0)}`);
  await expect(row(page, 4)).toBeVisible();
  await expect(row(page, 4).getByRole('button', { name: 'Take' })).toHaveCount(0);
  // heard alone, each link and button says which case it is for
  const ref = caseId(1).slice(0, 8);
  await expect(page.getByRole('link', { name: `Open case ${ref}`, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: `Take: case ${ref}`, exact: true })).toBeVisible();
  await row(page, 1).getByRole('button', { name: 'Take' }).click();
  await expect(row(page, 1)).toContainText(
    `Assign case ${caseId(1).slice(0, 8)} to you. If another person holds it, it moves to you.`,
  );
  expect(posts(qs)).toHaveLength(0);
  const reads = pageReads(qs);
  await row(page, 1).getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByTestId('done')).toHaveText(
    `Case ${caseId(1).slice(0, 8)} is assigned to you.`,
  );
  await expect.poll(() => pageReads(qs)).toBeGreaterThan(reads);
  await expect(row(page, 1)).toContainText('Assigned');
  const [sent] = posts(qs);
  expect(sent?.path).toBe(`/api/v1/manage/ops/cases/${caseId(1)}/assignment`);
  expect(sent?.body).toEqual({ assignee_user_id: AGENT_ID, expected_version: 1 });
  expect(sent?.key).toMatch(/^[0-9a-f-]{36}$/);
  expect(qs.violations).toEqual([]);
});

test('a take that loses a race or finds the case already assigned says so and reads again', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const qs = seeded();
  qs.takenByOtherFirst = caseId(1);
  await enter(page, qs, `/ops/queues/${queueId(0)}`);
  const reads = pageReads(qs);
  await row(page, 1).getByRole('button', { name: 'Take' }).click();
  await row(page, 1).getByRole('button', { name: 'Confirm' }).click();
  await expect(page.locator('[data-refusal="conflict"]')).toBeVisible();
  await expect(page.locator('body')).not.toContainText('SERVER PROSE');
  await expect.poll(() => pageReads(qs)).toBeGreaterThan(reads);
  await expect(row(page, 1)).toContainText('Assigned');

  await row(page, 2).getByRole('button', { name: 'Take' }).click();
  await row(page, 2).getByRole('button', { name: 'Confirm' }).click();
  await expect(page.locator('[data-refusal="already_assigned"]')).toBeVisible();
  expect(qs.violations).toEqual([]);
});

test('a take that loses a race while the queue cannot be read: the page does not say that it was read again', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const qs = seeded();
  qs.takenByOtherFirst = caseId(1);
  await enter(page, qs, `/ops/queues/${queueId(0)}`);
  await row(page, 1).getByRole('button', { name: 'Take' }).click();
  qs.failNext = {
    match: /^\/api\/v1\/manage\/ops\/queues\/[0-9a-f-]{36}/,
    answer: {
      status: 503,
      body: { error: { code: 'DATABASE_UNAVAILABLE', message: 'x', retryable: true, details: {} } },
    },
  };
  await row(page, 1).getByRole('button', { name: 'Confirm' }).click();
  const said = page.locator('[data-refusal="conflict"]');
  await expect(said).toContainText('could not be read again just now');
  await expect(said).not.toContainText('was read again');
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(said).toContainText('was read again');
});

test('offline switches Take off until the queue is read again', async ({ page, context }) => {
  // the reads sent while the browser is offline fail in the browser, as they should
  expectConsoleErrors(REFUSED_STATUS);
  const qs = seeded();
  await enter(page, qs, `/ops/queues/${queueId(0)}`);
  const button = row(page, 1).getByRole('button', { name: 'Take' });
  await expect(button).toBeEnabled();
  await context.setOffline(true);
  await expect(page.getByTestId('offline')).toBeVisible();
  await expect(button).toBeDisabled();
  const reads = pageReads(qs);
  await context.setOffline(false);
  await expect(page.getByTestId('offline')).toHaveCount(0);
  await expect.poll(() => pageReads(qs)).toBeGreaterThan(reads);
  await expect(button).toBeEnabled();
  expect(posts(qs)).toHaveLength(0);
});
