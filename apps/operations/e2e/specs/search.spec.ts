import AxeBuilder from '@axe-core/playwright';
import { type Page, expect } from '@playwright/test';

import { CASE_ID, EMAIL, SR_ID, SearchStub, USER_ID, WO_ID, err, meWith } from '../search-stub';
import { expectConsoleErrors, signInWithEmailCode, stub, test } from '../fixtures';

/**
 * The operational search in a real browser (FIX-OPSW-003 D-1, D-2, D-7, D-8): one POST per search
 * with the text in its body, the server's answer shown as sent, each key refusal in its own words,
 * and the text never in a URL, browser storage, the console or a report. The API is a real-shaped
 * stub that records every call. Rule R-1: stubs only.
 */

const REFUSED_STATUS = /Failed to load resource/;

async function enter(page: Page, ss: SearchStub, permissions: string[]) {
  const urls: string[] = [];
  const logs: string[] = [];
  page.on('request', (request) => urls.push(request.url()));
  page.on('console', (message) => logs.push(message.text()));
  const stubs = await stub(page, meWith(permissions));
  stubs.handler = ss.handler;
  await page.goto('/ops/search');
  await signInWithEmailCode(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Search' })).toBeVisible();
  return { urls, logs };
}

/** The screen's refusal (Next's own route announcer is an empty alert too). */
const notice = (page: Page) => page.locator('section.notice-box[role="alert"]');
const field = (page: Page) =>
  page.getByLabel('Case, customer, work order or payment reference, or an exact email address');
async function search(page: Page, text: string) {
  await field(page).fill(text);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
}

test('an identifier finds the case, a work order and a payment; each opens its own screen', async ({
  page,
}) => {
  const ss = new SearchStub();
  await enter(page, ss, ['ops-case.read']);
  await search(page, ` ${CASE_ID.toUpperCase()} `);
  const results = page.getByRole('region', { name: 'Search results' });
  await expect(results.locator('tbody tr')).toHaveCount(1);
  await expect(results.getByRole('link', { name: 'Open the case' })).toHaveAttribute(
    'href',
    `/ops/cases/${CASE_ID}`,
  );
  await search(page, WO_ID);
  await expect(results.locator('tbody tr')).toHaveCount(2);
  await expect(results.getByRole('link')).toHaveCount(2);
  await expect(results.getByRole('link').first()).toHaveAttribute('href', `/ops/dispatch/${SR_ID}`);
  await expect(results.getByRole('link').first()).toHaveText('Open its request in dispatch');
  await expect(results.getByRole('link').last()).toHaveText('Open the payment');
  await expect(results.getByRole('link').last()).toHaveAttribute('href', `/ops/payments/${WO_ID}`);
  await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
  // the text is sent as typed; the server trims and decides
  expect(ss.requests.map((r) => r.body)).toEqual([
    { query: ` ${CASE_ID.toUpperCase()} ` },
    { query: WO_ID },
  ]);
  const scan = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(scan.violations.map((v) => v.id)).toEqual([]);
  expect(ss.violations).toEqual([]);
});

test('AC-1: a key the server does not allow is refused and the screen says so; an email without the permission too', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ss = new SearchStub();
  ss.emailAllowed = false;
  await enter(page, ss, ['ops-case.read']);
  await search(page, '12 Main Street');
  await expect(notice(page)).toContainText('Search by this is not allowed');
  await expect(page.getByTestId('support-reference')).toBeVisible();
  await search(page, EMAIL);
  await expect(notice(page)).toContainText('You cannot search by email address');
  await expect(page.getByRole('region', { name: 'Search results' })).toHaveCount(0);
  await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
  expect(ss.violations).toEqual([]);
});

test('an email with the permission finds the customer; nothing found says search is not complete', async ({
  page,
}) => {
  const ss = new SearchStub();
  await enter(page, ss, ['ops-case.read']);
  await search(page, EMAIL);
  const results = page.getByRole('region', { name: 'Search results' });
  await expect(results.locator(`tr[data-kind="CUSTOMER"]`)).toContainText(USER_ID);
  await expect(results.getByRole('link')).toHaveCount(0);
  await search(page, '00000999-0000-4000-8000-000000000000');
  await expect(page.getByTestId('no-results')).toContainText('not a complete record');
  expect(ss.violations).toEqual([]);
});

test('AC-2: no search text reaches a URL, browser storage, the console or a report', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ss = new SearchStub();
  const { urls, logs } = await enter(page, ss, ['ops-case.read']);
  await search(page, EMAIL);
  await expect(page.getByRole('region', { name: 'Search results' })).toBeVisible();
  await search(page, 'Needle Street 12');
  await expect(notice(page)).toBeVisible();
  const stored = await page.evaluate(() => {
    const dump = (store: Storage): string =>
      Array.from({ length: store.length }, (_, i) => {
        const key = store.key(i) ?? '';
        return `${key}=${store.getItem(key) ?? ''}`;
      }).join('\n');
    return [
      location.href,
      dump(window.localStorage),
      dump(window.sessionStorage),
      document.cookie,
    ].join('\n');
  });
  const haystacks = { urls: urls.join('\n'), stored, logs: logs.join('\n') };
  for (const needle of [EMAIL, 'needle', 'Needle']) {
    for (const [where, text] of Object.entries(haystacks)) {
      expect(text.includes(needle), `${needle} found in ${where}`).toBe(false);
    }
  }
  // the reporter's development sink is the console: the search events carry names and key kinds only
  expect(logs.some((line) => line.includes('search_performed'))).toBe(true);
  expect(logs.some((line) => line.includes('search_refused'))).toBe(true);
});

test('a failed search keeps the text, shows the refusal with its reference, and a second search works', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const ss = new SearchStub();
  ss.failNext = err(503, 'DATABASE_UNAVAILABLE');
  await enter(page, ss, ['ops-case.read']);
  await search(page, CASE_ID);
  await expect(notice(page)).toBeVisible();
  await expect(field(page)).toHaveValue(CASE_ID);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(
    page.getByRole('region', { name: 'Search results' }).locator('tbody tr'),
  ).toHaveCount(1);
  await expect(notice(page)).toHaveCount(0);
  expect(ss.violations).toEqual([]);
});

test('without ops-case.read there is no Search entry and the page refuses, sending nothing', async ({
  page,
}) => {
  const ss = new SearchStub();
  const stubs = await stub(page, meWith(['ops-queue.read']));
  stubs.handler = ss.handler;
  await page.goto('/ops/search');
  await signInWithEmailCode(page);
  await expect(page.getByText('You do not have access to this page')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Search', exact: true })).toHaveCount(0);
  expect(ss.requests.filter((r) => r.path === '/api/v1/manage/ops/search')).toEqual([]);
});
