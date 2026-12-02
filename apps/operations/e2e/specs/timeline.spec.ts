import AxeBuilder from '@axe-core/playwright';
import { type Page, expect } from '@playwright/test';

import { CASE_AGENT_ME, CASE_ID, CaseStub, timelineEntry } from '../case-stub';
import { expectConsoleErrors, signInWithEmailCode, stub, test } from '../fixtures';

/**
 * The case's unified timeline in a real browser (FIX-OPSW-004 D-1 to D-4; AC-1, AC-2): the entries
 * the server returned, oldest first, as kinds, times, producers and identifiers; later pages on
 * request; read again with the case after every answer; and never a gate or a source of an action.
 * The API is the case workspace's stateful, real-shaped stub. Rule R-1: stubs only.
 */

const REFUSED_STATUS = /Failed to load resource/;
const TIMELINE = new RegExp(`^GET /api/v1/manage/ops/cases/${CASE_ID}/timeline$`);
const timelineReads = (cs: CaseStub) => cs.requestsTo(TIMELINE);
const section = (page: Page) => page.locator('[data-section="timeline"]');

async function enter(page: Page, cs: CaseStub): Promise<void> {
  const stubs = await stub(page, CASE_AGENT_ME);
  stubs.handler = cs.handler;
  await page.goto(`/ops/cases/${CASE_ID}`);
  await signInWithEmailCode(page);
  await expect(page.getByTestId('case-state')).toBeVisible();
}

test('the timeline shows the server’s entries in order, as kinds, times, producers and identifiers', async ({
  page,
}) => {
  const cs = new CaseStub();
  cs.timeline = [
    timelineEntry(1, 'fixora.diagnosis_ai.diagnostic_case_created', 'diagnosis-ai'),
    timelineEntry(
      2,
      'fixora.marketplace_fulfillment.service_request_submitted',
      'marketplace-fulfillment',
    ),
    timelineEntry(3, 'fixora.service_execution.work_order_completed', 'service-execution'),
  ];
  await enter(page, cs);
  const items = section(page).getByTestId('timeline').locator('li');
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText('Diagnostic case created');
  await expect(items.nth(0)).toContainText('from Diagnosis AI');
  await expect(items.nth(2)).toContainText(
    'fixora.service_execution.work_order_completed version 1',
  );
  await expect(items.nth(2)).toContainText(cs.timeline[2]?.event_id.slice(0, 8) ?? 'missing');
  // AC-1: nothing in the timeline can act
  await expect(section(page).locator('form, a, input, select, button')).toHaveCount(0);
  const results = await new AxeBuilder({ page })
    .include('[data-section="timeline"]')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(results.violations.map((v) => v.id)).toEqual([]);
  expect(timelineReads(cs)[0]?.query).toEqual({ limit: '50' });
  expect(cs.violations).toEqual([]);
});

test('later entries are read on request after the last one shown, each shown once', async ({
  page,
}) => {
  const cs = new CaseStub();
  cs.timelinePageSize = 2;
  cs.timeline = [1, 2, 3, 4, 5].map((n) =>
    timelineEntry(n, `fixora.commerce.event_${String(n)}_recorded`, 'commerce'),
  );
  await enter(page, cs);
  const items = section(page).getByTestId('timeline').locator('li');
  await expect(items).toHaveCount(2);
  const more = section(page).getByRole('button', { name: 'Show later entries' });
  await more.click();
  await expect(items).toHaveCount(4);
  expect(timelineReads(cs).at(-1)?.query).toEqual({ after: cs.timeline[1]?.entry_id, limit: '50' });
  await more.click();
  await expect(items).toHaveCount(5);
  await expect(more).toHaveCount(0);
  await expect(items.nth(4)).toContainText('Event 5 recorded');
  await expect(section(page).getByTestId('timeline-count')).toContainText('5 entries shown');
  // D-3: a new read of the case starts the timeline again from its first page
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(items).toHaveCount(2);
  await expect(section(page).getByRole('button', { name: 'Show later entries' })).toBeVisible();
  expect(cs.violations).toEqual([]);
});

test('a command’s answer reads the timeline again from its first page', async ({ page }) => {
  const cs = new CaseStub();
  cs.timeline = [timelineEntry(1, 'fixora.diagnosis_ai.diagnostic_case_created', 'diagnosis-ai')];
  await enter(page, cs);
  await expect(section(page).getByTestId('timeline').locator('li')).toHaveCount(1);
  const reads = timelineReads(cs).length;
  cs.timeline.push(
    timelineEntry(2, 'fixora.service_execution.work_order_started', 'service-execution'),
  );
  const take = page.locator('[data-action="take"]');
  await take.getByRole('button', { name: 'Review and confirm' }).click();
  await take.getByRole('button', { name: /^Confirm: / }).click();
  await expect(page.getByTestId('done')).toBeVisible();
  await expect.poll(() => timelineReads(cs).length).toBeGreaterThan(reads);
  await expect(section(page).getByTestId('timeline').locator('li')).toHaveCount(2);
  expect(timelineReads(cs).at(-1)?.query).toEqual({ limit: '50' });
  expect(cs.violations).toEqual([]);
});

test('a refused timeline read is shown in its own words and leaves the case’s actions as they were', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new CaseStub();
  cs.failNext = {
    match: /\/timeline$/,
    answer: {
      status: 503,
      body: {
        error: {
          code: 'DATABASE_UNAVAILABLE',
          message: 'SERVER PROSE THAT MUST NOT BE SHOWN',
          retryable: true,
          details: {},
        },
      },
    },
  };
  await enter(page, cs);
  await expect(section(page).locator('[data-refusal]')).toBeVisible();
  await expect(page.getByText('SERVER PROSE THAT MUST NOT BE SHOWN')).toHaveCount(0);
  // AC-1: the timeline neither enables nor holds back an action
  await expect(
    page.locator('[data-action="take"]').getByRole('button', { name: 'Review and confirm' }),
  ).toBeEnabled();
  expect(cs.violations).toEqual([]);
});

test('an empty timeline says nothing is recorded yet', async ({ page }) => {
  const cs = new CaseStub();
  await enter(page, cs);
  await expect(section(page).getByTestId('timeline-empty')).toBeVisible();
  expect(cs.violations).toEqual([]);
});
