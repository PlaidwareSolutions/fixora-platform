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
 * FIX-HO-016 against a STUBBED API origin, for the states the real composition cannot reach
 * cheaply: an entry corrected by someone else under an open confirm, a lost correction race (409
 * HOME_RECORD_SUPERSEDED), a subject gone (404), a lost send retried with the same key, an unreadable
 * read. Every 2xx body is held to the published contract by the control server (only the unreadable
 * test serves a malformed body, on purpose). The unmocked journey is `ho-016-records-live.spec.ts`.
 */
test.describe.configure({ timeout: 60_000 });

const CORS = {
  'access-control-allow-origin': WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id,idempotency-replayed',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
};

const P = TWIN_IDS.property;
const W1 = '00000000-0000-4000-8000-000000000201';
const W2 = '00000000-0000-4000-8000-000000000202';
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

const failure = (status: number, code: string) => ({
  error: { code, message: 'x', retryable: status >= 500, details: {} },
});

const warranty = (over: Record<string, unknown> = {}) => ({
  warranty_id: W1,
  property_id: P,
  subject: { type: 'property', id: null },
  provider_name: 'Acme Home Plans',
  start_date: '2024-01-15',
  end_date: null,
  source_type: 'USER_PROVIDED',
  status: 'REPORTED',
  supersedes_warranty_id: null,
  superseded_by_warranty_id: null,
  recorded_at: AT,
  ...over,
});

interface Stub {
  warranties: unknown[];
  /** What the next write answers: 201 (the server records it), a status and code, `abort`, or `lost` (recorded, no answer). */
  write: { status: number; code?: string } | 'abort' | 'lost';
  warrantyReads: number;
  /** What each request code recorded. */
  readonly made: Map<string, unknown>;
  readonly sent: { path: string; key: string | undefined; body: unknown }[];
  listBody?: unknown;
  /** The entries cannot be read. */
  readDown?: boolean;
}

async function install(page: Page, over: Partial<Stub> = {}): Promise<Stub> {
  const stub: Stub = {
    warranties: [warranty()],
    write: { status: 201 },
    warrantyReads: 0,
    sent: [],
    made: new Map(),
    ...over,
  };
  await page.route(`${API_ORIGIN}/api/v1/notifications/unread-count`, (route) =>
    answer(route, 200, { data: { unread_count: 0 } }),
  );
  await page.route(`${API_ORIGIN}/api/v1/properties/${P}/twin`, (route) =>
    answer(route, 200, { data: twinBody([]) }),
  );
  await page.route(`${API_ORIGIN}/api/v1/properties/${P}/maintenance-records`, (route) =>
    answer(route, 200, { data: { property_id: P, maintenance_records: [], next_after: null } }),
  );
  await page.route(
    new RegExp(`^${API_ORIGIN}/api/v1/properties/${P}/warranties(/[^/]+/correction)?(\\?.*)?$`),
    async (route) => {
      const request = route.request();
      if (request.method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: CORS });
        return;
      }
      if (request.method() === 'GET') {
        stub.warrantyReads += 1;
        if (stub.readDown === true) {
          await answer(route, 503, {
            error: { code: 'DATABASE_UNAVAILABLE', message: 'x', retryable: true, details: {} },
          });
          return;
        }
        await answer(route, 200, {
          data: stub.listBody ?? { property_id: P, warranties: stub.warranties, next_after: null },
        });
        return;
      }
      const path = new URL(request.url()).pathname;
      const body = request.postDataJSON() as Record<string, unknown>;
      stub.sent.push({ path, key: request.headers()['idempotency-key'], body });
      const write = stub.write;
      if (write === 'abort') {
        await route.abort('internetdisconnected');
        return;
      }
      if (write !== 'lost' && write.status !== 201) {
        await answer(route, write.status, failure(write.status, write.code ?? 'X'));
        return;
      }
      // a known key is answered as it was the first time
      const known = stub.made.get(request.headers()['idempotency-key'] ?? '');
      if (known !== undefined) {
        if (write === 'lost') await route.abort('internetdisconnected');
        else await answer(route, 201, { data: known });
        return;
      }
      const corrected = /\/([^/]+)\/correction$/.exec(path)?.[1];
      const made = warranty({
        warranty_id: W2,
        ...body,
        supersedes_warranty_id: corrected ?? null,
      });
      stub.made.set(request.headers()['idempotency-key'] ?? '', made);
      stub.warranties = [
        made,
        ...stub.warranties.map((w) =>
          (w as { warranty_id: string }).warranty_id === corrected
            ? { ...(w as object), status: 'SUPERSEDED', superseded_by_warranty_id: W2 }
            : w,
        ),
      ];
      if (stub.write === 'lost') await route.abort('internetdisconnected');
      else await answer(route, 201, { data: made });
    },
  );
  return stub;
}

const open = (page: Page) => page.goto(`/maintenance?property=${P}`);
const warranties = (page: Page) =>
  page.locator('[data-testid="records-section"][data-list="warranty-home"]');

async function openCorrection(page: Page): Promise<void> {
  const section = warranties(page);
  await section.getByTestId('record-entry').getByTestId('record-open-form').click();
  await section.getByTestId('record-provider-input').fill('Acme Plans Ltd');
  await section.getByTestId('record-review').click();
  await expect(section.getByTestId('record-confirm')).toBeVisible();
}

test('D-10: an entry corrected by another member under an open confirm closes it; nothing is sent', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page);
  await open(page);
  await openCorrection(page);
  // another member's correction arrives with the next read (return to the app)
  stub.warranties = [
    warranty({ warranty_id: W2, supersedes_warranty_id: W1, provider_name: 'Other name' }),
    warranty({ status: 'SUPERSEDED', superseded_by_warranty_id: W2 }),
  ];
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  const section = warranties(page);
  await expect(section.getByTestId('record-outcome')).toHaveText(
    'The entry on this page was changed, so this form was closed. Nothing was recorded from it.',
  );
  await expect(section.getByTestId('record-confirm')).toHaveCount(0);
  await expect(section.getByTestId('record-provider').first()).toHaveText('Other name');
  expect(stub.sent).toHaveLength(0);
});

test('D-10: an entry corrected by another member while its form is open closes the form; the other buttons work', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page);
  await open(page);
  const section = warranties(page);
  await section.getByTestId('record-entry').getByTestId('record-open-form').click();
  await section.getByTestId('record-provider-input').fill('Acme Plans Ltd');
  await expect(section.getByTestId('record-open-form')).toBeDisabled();
  stub.warranties = [
    warranty({ warranty_id: W2, supersedes_warranty_id: W1, provider_name: 'Other name' }),
    warranty({ status: 'SUPERSEDED', superseded_by_warranty_id: W2 }),
  ];
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(section.getByTestId('record-outcome')).toHaveText(
    'The entry on this page was changed, so this form was closed. Nothing was recorded from it.',
  );
  await expect(section.getByTestId('record-provider').first()).toHaveText('Other name');
  await section.getByTestId('record-open-form').last().click();
  await expect(section.getByTestId('record-provider-input')).toHaveValue('');
  expect(stub.sent).toHaveLength(0);
});

test('D-12: a correction that lost the race (409 HOME_RECORD_SUPERSEDED) is not shown as recorded, and the page re-reads', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { write: { status: 409, code: 'HOME_RECORD_SUPERSEDED' } });
  await open(page);
  await openCorrection(page);
  const reads = stub.warrantyReads;
  await warranties(page).getByTestId('record-confirm-send').click();
  const section = warranties(page);
  await expect(section.getByTestId('record-outcome')).toHaveText(
    'This entry was already corrected. Nothing was recorded from your correction. This page now shows what Fixora has on record.',
  );
  await expect(section.getByTestId('record-outcome')).toBeFocused();
  await expect(section.getByTestId('record-form')).toHaveCount(0);
  expect(stub.sent).toHaveLength(1);
  await expect.poll(() => stub.warrantyReads).toBeGreaterThan(reads);
});

test('D-12: a refused correction while the entries cannot be read again: the page never says that it shows the newest', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { write: { status: 409, code: 'HOME_RECORD_SUPERSEDED' } });
  await open(page);
  await openCorrection(page);
  stub.readDown = true;
  const section = warranties(page);
  await section.getByTestId('record-confirm-send').click();
  const outcome = section.getByTestId('record-outcome');
  await expect(outcome).toHaveText(
    'This entry was already corrected. Nothing was recorded from your correction. The newest details could not be read just now. Try again in a moment.',
  );
  stub.readDown = false;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(outcome).toContainText('This page now shows what Fixora has on record.');
});

test('D-12: a subject Fixora cannot find (404) and an invalid entry (400) are shown, the form kept', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { write: { status: 404, code: 'HOME_SUBJECT_NOT_FOUND' } });
  await open(page);
  const section = warranties(page);
  await section.getByTestId('record-open-form').last().click();
  await section.getByTestId('record-provider-input').fill('Acme');
  await section.getByTestId('record-review').click();
  await section.getByTestId('record-confirm-send').click();
  await expect(section.getByTestId('record-outcome')).toHaveText(
    'Fixora could not find what this entry is about. Nothing was recorded. This page now shows what Fixora has on record.',
  );
  await expect(section.getByTestId('record-provider-input')).toHaveValue('Acme');
  stub.write = { status: 400, code: 'HOME_REQUEST_INVALID' };
  await section.getByTestId('record-review').click();
  await section.getByTestId('record-confirm-send').click();
  await expect(section.getByTestId('record-outcome')).toHaveText(
    'Fixora did not accept this entry. Nothing was recorded. Check the entry and try again.',
  );
  expect(stub.sent).toHaveLength(2);
});

test('D-11: a lost send keeps the confirm open; Confirm again retries with the same key and the server answer is shown', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { write: 'abort' });
  await open(page);
  const section = warranties(page);
  await section.getByTestId('record-open-form').last().click();
  await section.getByTestId('record-provider-input').fill('Acme');
  await section.getByTestId('record-review').click();
  await section.getByTestId('record-confirm-send').click();
  await expect(section.locator('[data-state="offline"]')).toBeVisible();
  await expect(section.getByTestId('record-outcome')).toHaveText(
    'Fixora has not confirmed this entry. Confirm it again here, and do not add it a second time.',
  );
  await expect(section.getByTestId('record-confirm')).toBeVisible();
  const lost = stub.sent.length;
  expect(lost).toBeGreaterThanOrEqual(1);
  stub.write = { status: 201 };
  await section.getByTestId('record-confirm-send').click();
  await expect(section.getByTestId('record-outcome')).toHaveText('Fixora recorded the entry.');
  const keys = new Set(stub.sent.map((s) => s.key));
  expect(keys.size).toBe(1);
  await expect(section.getByTestId('record-entry')).toHaveCount(2);
});

test('D-11: an entry recorded without an answer is read again and seen; a failed read takes nothing away', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { write: 'lost' });
  await open(page);
  const section = warranties(page);
  await section.getByTestId('record-open-form').last().click();
  await section.getByTestId('record-provider-input').fill('Acme');
  await section.getByTestId('record-review').click();
  stub.readDown = true;
  const reads = stub.warrantyReads;
  await section.getByTestId('record-confirm-send').click();
  const outcome = section.getByTestId('record-outcome');
  const notConfirmed =
    'Fixora has not confirmed this entry. Confirm it again here, and do not add it a second time.';
  await expect(outcome).toHaveText(notConfirmed);
  await expect.poll(() => stub.warrantyReads).toBeGreaterThan(reads);
  await expect(section.getByTestId('record-entry')).toHaveCount(1);
  await expect(section.getByTestId('record-confirm')).toContainText('Acme');
  stub.readDown = false;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(section.getByTestId('record-entry')).toHaveCount(2);
  await expect(outcome).toHaveText(notConfirmed);
  stub.write = { status: 201 };
  await section.getByTestId('record-confirm-send').click();
  await expect(outcome).toHaveText('Fixora recorded the entry.');
  await expect(section.getByTestId('record-entry')).toHaveCount(2);
  expect(new Set(stub.sent.map((s) => s.key)).size).toBe(1);
  expect(new Set(stub.sent.map((s) => JSON.stringify(s.body))).size).toBe(1);
});

test('D-10, D-11: a correction recorded without an answer: the page shows it and never says that nothing was sent', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { write: 'lost' });
  await open(page);
  await openCorrection(page);
  const section = warranties(page);
  await section.getByTestId('record-confirm-send').click();
  await expect(section.getByTestId('record-outcome')).toHaveText(
    'This page changed before Fixora confirmed what you sent. It may have been recorded. Check the entries here before you send it again.',
  );
  await expect(section.getByTestId('record-provider').first()).toHaveText('Acme Plans Ltd');
  await expect(section.getByTestId('record-confirm')).toHaveCount(0);
  await expect(section.getByTestId('record-open-form').first()).toBeEnabled();
  expect(new Set(stub.sent.map((s) => s.key)).size).toBe(1);
});

test('D-10, D-11: a correction without an answer, then entries this app cannot read: the confirm is kept and comes back', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  servesMalformedOnPurpose();
  const stub = await install(page, { write: 'abort' });
  await open(page);
  await openCorrection(page);
  stub.listBody = {
    property_id: P,
    warranties: [{ ...warranty(), start_date: '15/01/2024' }],
    next_after: null,
  };
  const section = warranties(page);
  await section.getByTestId('record-confirm-send').click();
  await expect(section.getByTestId('records-unreadable')).toBeVisible();
  const outcome = section.getByTestId('record-outcome');
  await expect(outcome).toHaveText(
    'Fixora has not confirmed this entry. Confirm it again here, and do not add it a second time.',
  );
  stub.listBody = undefined;
  stub.write = { status: 201 };
  await section.getByTestId('records-unreadable').getByRole('button').click();
  await expect(section.getByTestId('record-confirm')).toContainText('Acme Plans Ltd');
  await section.getByTestId('record-confirm-send').click();
  await expect(outcome).toHaveText('Fixora recorded the correction.');
  expect(new Set(stub.sent.map((s) => s.key)).size).toBe(1);
  expect(new Set(stub.sent.map((s) => JSON.stringify(s.body))).size).toBe(1);
});

test('D-10, D-11: a correction recorded without an answer, then another text not taken: it is not said that nothing was sent', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { write: 'lost' });
  await open(page);
  await openCorrection(page);
  stub.readDown = true;
  const section = warranties(page);
  const outcome = section.getByTestId('record-outcome');
  await section.getByTestId('record-confirm-send').click();
  await expect(outcome).toContainText('Fixora has not confirmed this entry.');
  await section
    .getByTestId('record-confirm')
    .getByRole('button', { name: 'Go back', exact: true })
    .click();
  await section.getByTestId('record-provider-input').fill('Another name');
  await section.getByTestId('record-review').click();
  stub.write = { status: 429, code: 'API_RATE_LIMITED' };
  await section.getByTestId('record-confirm-send').click();
  await expect(outcome).toContainText('Fixora has not confirmed this entry.');
  expect(new Set(stub.sent.map((s) => s.key)).size).toBe(2);
  stub.readDown = false;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(outcome).toHaveText(
    'This page changed before Fixora confirmed what you sent. It may have been recorded. Check the entries here before you send it again.',
  );
  await expect(section.getByTestId('record-provider').first()).toHaveText('Acme Plans Ltd');
});

test('D-6: a read this app cannot read shows no entry at all', async ({ page, signInAs }) => {
  await signInAs('homeowner');
  servesMalformedOnPurpose();
  await install(page, {
    listBody: {
      property_id: P,
      warranties: [{ ...warranty(), start_date: '15/01/2024' }],
      next_after: null,
    },
  });
  await open(page);
  const section = warranties(page);
  await expect(section.getByTestId('records-unreadable')).toBeVisible();
  await expect(section.getByTestId('record-entry')).toHaveCount(0);
});
