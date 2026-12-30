import AxeBuilder from '@axe-core/playwright';
import { type Page, expect } from '@playwright/test';

import { CASE_ID, ExceptionsStub, err, meWith, uuid } from '../exceptions-stub';
import { expectConsoleErrors, signInWithEmailCode, stub, test } from '../fixtures';

/**
 * The service-exception lists in a real browser (FIX-OPSW-011 Part 2, D-9 to D-12): each list read
 * only with its own key, one keyset page at a time, a refusal of one list kept to that list, and
 * nothing written. The API is a real-shaped stub that records every call. Rule R-1: stubs only.
 */

const REFUSED_STATUS = /Failed to load resource/;
const ALL = ['work-order.staff-read', 'job-failure.read', 'ops-case.read'];

async function enter(page: Page, es: ExceptionsStub, permissions: string[], path: string) {
  const stubs = await stub(page, meWith(permissions));
  stubs.handler = es.handler;
  await page.goto(path);
  await signInWithEmailCode(page);
}

const list = (page: Page, id: string) => page.locator(`[data-list="${id}"]`);

test('the home prompts a holder to look, and the page shows every list with the server’s values', async ({
  page,
}) => {
  const es = new ExceptionsStub();
  await enter(page, es, ALL, '/ops');
  await page.getByTestId('exceptions-prompt').getByRole('link').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Service exceptions' })).toBeVisible();
  await expect(list(page, 'needs-person').locator('tbody tr')).toHaveCount(2);
  await expect(list(page, 'refused-completions')).toContainText(
    'No rule for finishing a job is in force',
  );
  await expect(list(page, 'rejection-paths')).toContainText('Can be confirmed now');
  await expect(
    list(page, 'ended-assignments').getByTestId('ended-assignments-empty'),
  ).toBeVisible();
  await expect(list(page, 'ended-assignments').getByTestId('close-reasons-none')).toHaveCount(0);
  const failure = list(page, 'job-failures').locator('tbody tr');
  await expect(failure.getByRole('cell').first()).toHaveText(/Withheld$/);
  await expect(list(page, 'job-failures').getByRole('link')).toHaveAttribute(
    'href',
    `/ops/cases/${CASE_ID}`,
  );
  await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
  // review L-4: with every list answered, the only controls in the lists are paging
  const controls = await page.locator('[data-list] button').allTextContents();
  expect(controls.map((t) => t.trim())).toEqual(['Next page']);

  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(results.violations.map((v) => v.id)).toEqual([]);
  expect(es.violations).toEqual([]);
  expect(es.requests.filter((r) => r.method !== 'GET')).toEqual([]);
});

test('a dispatcher goes on from a record to its request; the codes are one press away', async ({
  page,
}) => {
  const es = new ExceptionsStub();
  await enter(page, es, [...ALL, 'dispatch.exception.read'], '/ops/exceptions');
  const needs = list(page, 'needs-person');
  await expect(needs.getByRole('link', { name: 'Open request 00000301' })).toHaveAttribute(
    'href',
    `/ops/dispatch/${uuid(301)}`,
  );
  // an arrival for a changed visit, and a work order that could not be created
  const rows = needs.locator('tbody tr');
  await expect(rows.nth(0)).toContainText('The visit was changed or replaced');
  await expect(rows.nth(1)).toContainText('Another work order of this request is still open');
  const code = needs.getByText('VISIT_NOT_REACHED', { exact: true }).first();
  await expect(code).toBeHidden();
  await needs.getByText('Details for support').click();
  await expect(code).toBeVisible();
  // the whole reference, for whoever reports it
  await expect(needs.getByText(uuid(901), { exact: true })).toBeVisible();

  // without that key the request is named, not linked
  await enter(page, new ExceptionsStub(), ALL, '/ops/exceptions');
  await expect(list(page, 'needs-person').locator('tbody tr').first()).toContainText('00000301');
  await expect(list(page, 'needs-person').getByRole('link')).toHaveCount(0);
});

test('a list pages by the server’s cursor and returns to the first page', async ({ page }) => {
  const es = new ExceptionsStub();
  await enter(page, es, ALL, '/ops/exceptions');
  const needs = list(page, 'needs-person');
  await expect(needs.locator(`[data-record="${uuid(901)}"]`)).toBeVisible();
  await needs.getByRole('button', { name: 'Next page' }).click();
  await expect(needs.locator(`[data-record="${uuid(903)}"]`)).toBeVisible();
  await expect(needs.locator('tbody tr')).toHaveCount(1);
  await expect(needs.getByRole('button', { name: 'Next page' })).toHaveCount(0);
  const reads = es.requestsTo(/needs-person-records$/);
  expect(reads.at(-1)?.query).toEqual({ after: uuid(902) });
  await needs.getByRole('button', { name: 'First page' }).click();
  await expect(needs.locator(`[data-record="${uuid(901)}"]`)).toBeVisible();
  expect(es.requestsTo(/needs-person-records$/).at(-1)?.query).toEqual({});
  expect(es.violations).toEqual([]);
});

test('a page that fails shows nothing of the previous page and offers no next page (review M-1)', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const es = new ExceptionsStub();
  await enter(page, es, ALL, '/ops/exceptions');
  const needs = list(page, 'needs-person');
  await expect(needs.locator(`[data-record="${uuid(901)}"]`)).toBeVisible();
  es.failNext = { match: /needs-person-records$/, answer: err(503, 'DATABASE_UNAVAILABLE') };
  await needs.getByRole('button', { name: 'Next page' }).dblclick();
  await expect(needs.getByRole('alert')).toBeVisible();
  await expect(needs.locator('tbody tr')).toHaveCount(0);
  await expect(needs.getByRole('button', { name: 'Next page' })).toHaveCount(0);
  // one cursor, one read, however often it was clicked
  expect(es.requestsTo(/needs-person-records$/).map((r) => r.query)).toEqual([
    {},
    { after: uuid(902) },
  ]);
  await needs.getByRole('button', { name: 'First page' }).click();
  await expect(needs.locator(`[data-record="${uuid(901)}"]`)).toBeVisible();
  expect(es.violations).toEqual([]);
});

test('each list is read only with its own key', async ({ page }) => {
  const es = new ExceptionsStub();
  await enter(page, es, ['work-order.staff-read'], '/ops/exceptions');
  await expect(list(page, 'rejection-paths').locator('tbody tr')).toHaveCount(1);
  await expect(list(page, 'job-failures')).toHaveCount(0);
  expect(es.requestsTo(/job-failures/)).toEqual([]);

  const only = new ExceptionsStub();
  await enter(page, only, ['job-failure.read'], '/ops/exceptions');
  await expect(list(page, 'job-failures').locator('tbody tr')).toHaveCount(1);
  // without ops-case.read the case is named, not linked
  await expect(list(page, 'job-failures').getByRole('link')).toHaveCount(0);
  await expect(list(page, 'needs-person')).toHaveCount(0);
  expect(only.requests.map((r) => r.path)).toEqual(['/api/v1/manage/job-failures']);
});

test('a refusal of one list stays on that list, and Refresh reads it again', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const es = new ExceptionsStub();
  es.failNext = { match: /refused-completions$/, answer: err(503, 'DATABASE_UNAVAILABLE') };
  await enter(page, es, ALL, '/ops/exceptions');
  await expect(list(page, 'refused-completions').getByRole('alert')).toBeVisible();
  await expect(list(page, 'refused-completions').getByTestId('support-reference')).toBeVisible();
  await expect(list(page, 'needs-person').locator('tbody tr')).toHaveCount(2);
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(list(page, 'refused-completions').getByRole('alert')).toHaveCount(0);
  await expect(list(page, 'refused-completions').locator('tbody tr')).toHaveCount(1);
  expect(es.violations).toEqual([]);
});

test('an ordinary list refused after it was shown keeps its rows, marked', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const es = new ExceptionsStub();
  await enter(page, es, ALL, '/ops/exceptions');
  const refused = list(page, 'refused-completions');
  await expect(refused.locator('tbody tr')).toHaveCount(1);
  es.failNext = { match: /refused-completions$/, answer: err(403, 'AUTH_FORBIDDEN') };
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(refused.getByRole('alert')).toBeVisible();
  await expect(refused.locator('tbody tr')).toHaveCount(1);
  expect(es.violations).toEqual([]);
});

test('a code entered in another tab: "Enter the code" reads the lists again', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const es = new ExceptionsStub();
  es.failNext = {
    match: /refused-completions$/,
    answer: err(403, 'AUTH_MULTI_FACTOR_REQUIRED'),
  };
  await enter(page, es, ALL, '/ops/exceptions');
  const enterCode = page.getByRole('button', { name: 'Enter the code' });
  await expect(enterCode).toBeVisible();
  await expect(list(page, 'refused-completions').locator('tbody tr')).toHaveCount(0);
  // the server accepts the next read
  await enterCode.click();
  await expect(list(page, 'refused-completions').locator('tbody tr')).toHaveCount(1);
  await expect(enterCode).toHaveCount(0);
  expect(es.violations).toEqual([]);
});

test('a person with neither key sees no entry and the page refuses', async ({ page }) => {
  const es = new ExceptionsStub();
  await enter(page, es, ['ops-case.read'], '/ops/exceptions');
  await expect(page.getByText('You do not have access to this page')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Service exceptions' })).toHaveCount(0);
  expect(es.requests).toEqual([]);
});
