import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  TWIN_IDS,
  WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  servesMalformedOnPurpose,
  takeContractViolations,
  test,
  twinBody,
} from '../harness/index.js';

/**
 * FIX-HO-015 against a STUBBED API origin (plan D-10 to D-16): the history list with its provenance
 * labels, the honest empty state, "Show older work" following `next_after`, a property the server
 * hides (404, the not-found state, nothing shown) and an unreadable read. Every 2xx body is held to
 * the published contract by the control server (only the unreadable test serves a malformed body, on
 * purpose). Which entries a person sees is the server's (OD-W7-09 placeholder C), proven by the API's
 * route test `home-service-history.integration.test.ts`; this spec proves the screen shows what the
 * server answers, and nothing about money (AC-3).
 */
test.describe.configure({ timeout: 60_000 });

const CORS = {
  'access-control-allow-origin': WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id,idempotency-replayed',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
};

const P = TWIN_IDS.property;
const WO1 = '00000000-0000-4000-8000-000000000151';
const WO2 = '00000000-0000-4000-8000-000000000152';
const R1 = '00000000-0000-4000-8000-000000000153';
const F1 = '00000000-0000-4000-8000-000000000154';
const F2 = '00000000-0000-4000-8000-000000000155';
const PART = '00000000-0000-4000-8000-000000000156';
const OUT = '00000000-0000-4000-8000-000000000157';
const AT = '2026-11-20T15:00:00.000Z';

test.afterEach(() => {
  expect(takeContractViolations()).toEqual([]);
});

async function answer(route: Route, status: number, body: unknown): Promise<void> {
  if (route.request().method() === 'OPTIONS') {
    await route.fulfill({ status: 204, headers: CORS });
    return;
  }
  await checkMockedAnswer(route.request(), status, body);
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}

const entry = (over: Record<string, unknown> = {}) => ({
  work_order_id: WO1,
  service_request_id: R1,
  completed_at: AT,
  source_type: 'TECHNICIAN_CONFIRMED',
  trade_code: 'PLUMBING',
  findings: [
    {
      finding_id: F1,
      observed_at: AT,
      source_type: 'TECHNICIAN_CONFIRMED',
      status: 'SUPERSEDED',
      superseded_by_finding_id: F2,
      description: null,
    },
    {
      finding_id: F2,
      observed_at: AT,
      source_type: 'TECHNICIAN_CONFIRMED',
      status: 'CURRENT',
      superseded_by_finding_id: null,
      description: 'Corroded valve seat under the kitchen sink',
    },
  ],
  installed_parts: [
    {
      installed_part_id: PART,
      work_task_id: null,
      quantity: 2,
      installed_at: AT,
      source_type: 'TECHNICIAN_CONFIRMED',
      status: 'CURRENT',
      superseded_by_installed_part_id: null,
      description: 'Quarter-turn shut-off valve',
    },
  ],
  outcomes: [
    {
      service_outcome_id: OUT,
      outcome_code: 'RESOLVED',
      recorded_at: AT,
      status: 'CURRENT',
      superseded_by_outcome_id: null,
      summary: 'Leak stopped; valve replaced',
    },
  ],
  ...over,
});

interface Stub {
  /** The pages the history read answers, by the `after` it was asked with (`''` for the first). */
  pages: Record<string, unknown>;
  /** A refusal of the history read instead of a page. */
  refuse?: { status: number; code: string };
  readonly asked: string[];
}

async function install(page: Page, over: Partial<Stub> = {}): Promise<Stub> {
  const stub: Stub = {
    pages: { '': { property_id: P, entries: [entry()], next_after: null } },
    asked: [],
    ...over,
  };
  await page.route(`${API_ORIGIN}/api/v1/notifications/unread-count`, (route) =>
    answer(route, 200, { data: { unread_count: 0 } }),
  );
  await page.route(`${API_ORIGIN}/api/v1/properties/${P}`, (route) =>
    answer(route, 200, { data: twinBody([]).property }),
  );
  await page.route(
    new RegExp(`^${API_ORIGIN}/api/v1/properties/${P}/service-history(\\?.*)?$`),
    async (route) => {
      if (route.request().method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: CORS });
        return;
      }
      const after = new URL(route.request().url()).searchParams.get('after') ?? '';
      stub.asked.push(after);
      if (stub.refuse !== undefined) {
        await answer(route, stub.refuse.status, {
          error: { code: stub.refuse.code, message: 'x', retryable: false },
        });
        return;
      }
      await answer(route, 200, { data: stub.pages[after] });
    },
  );
  return stub;
}

const open = (page: Page) => page.goto(`/history?property=${P}`);

test('AC-1: the server entries with their trade, the technician text and provenance labels; nothing about money; accessible', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  await install(page);
  await open(page);
  const item = page.getByTestId('history-entry');
  await expect(item).toHaveCount(1);
  await expect(item.getByTestId('history-trade')).toHaveText('Trade: Plumbing');
  await expect(item.getByTestId('history-finding')).toHaveCount(1);
  await expect(item.getByTestId('history-finding')).toContainText(
    'Corroded valve seat under the kitchen sink',
  );
  await expect(item.getByTestId('history-part')).toContainText('Quarter-turn shut-off valve');
  await expect(item.getByTestId('history-outcome')).toContainText('Leak stopped; valve replaced');
  const labels = item.getByTestId('history-provenance');
  await expect(labels).toHaveCount(3);
  for (const label of await labels.all()) {
    await expect(label).toHaveText('Confirmed by your technician');
  }
  await expect(item.getByTestId('history-corrected')).toHaveText(
    'One earlier record of this visit was corrected by your technician.',
  );
  await expect(item.getByTestId('history-work-link')).toHaveAttribute(
    'href',
    `/service/${R1}/complete`,
  );
  const shown = await page.locator('main').innerText();
  expect(shown).not.toMatch(/pric|estimat|payment|\bpaid\b|\bcost|invoice|photo|\$/i);
  await checkAccessibility();
});

test('D-14: no completed work is the honest empty state', async ({ page, signInAs }) => {
  await signInAs('homeowner');
  await install(page, { pages: { '': { property_id: P, entries: [], next_after: null } } });
  await open(page);
  await expect(page.getByTestId('history-empty')).toHaveText(
    'No completed work is recorded for this home yet. Completed work you booked through Fixora appears here.',
  );
  await expect(page.getByTestId('history-entry')).toHaveCount(0);
});

test('D-11: "Show older work" reads the next page after the cursor the server gave', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    pages: {
      '': { property_id: P, entries: [entry()], next_after: WO1 },
      [WO1]: {
        property_id: P,
        entries: [entry({ work_order_id: WO2, trade_code: 'ELECTRICAL' })],
        next_after: null,
      },
    },
  });
  await open(page);
  await expect(page.getByTestId('history-entry')).toHaveCount(1);
  await page.getByTestId('history-older').click();
  await expect(page.getByTestId('history-entry')).toHaveCount(2);
  await expect(page.getByTestId('history-trade').last()).toHaveText('Trade: Electrical');
  await expect(page.getByTestId('history-older')).toHaveCount(0);
  expect(stub.asked).toContain(WO1);
});

test('AC-2: a property the server hides (404) shows the not-found state and no entry', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await install(page, { refuse: { status: 404, code: 'HOME_PROPERTY_NOT_FOUND' } });
  await open(page);
  await expect(page.locator('[data-state="not_found"]')).toBeVisible();
  await expect(page.getByTestId('history-entry')).toHaveCount(0);
  await expect(page.getByTestId('history-empty')).toHaveCount(0);
});

test('D-11: a read this app cannot read shows no entry at all', async ({ page, signInAs }) => {
  await signInAs('homeowner');
  servesMalformedOnPurpose();
  await install(page, {
    pages: {
      '': { property_id: P, entries: [entry({ trade_code: 'plumbing' })], next_after: null },
    },
  });
  await open(page);
  await expect(page.getByTestId('history-unreadable')).toBeVisible();
  await expect(page.getByTestId('history-entry')).toHaveCount(0);
});
