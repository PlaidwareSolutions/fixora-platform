import { readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { type Page, expect } from '@playwright/test';

import {
  type Seen,
  expectAccessible,
  expectKeyboard,
  expectReflow,
  invalidControls,
  record,
  stored,
} from '../baseline-checks';
import { CASE_ADMIN_ME, CASE_ID, CaseStub, timelineEntry } from '../case-stub';
import { CREDENTIAL_REVIEWER_ME, CredentialStub, technician } from '../credential-stub';
import {
  type ApiAnswer,
  FORBIDDEN_ME,
  STAFF_ME,
  type Stubs,
  expectConsoleErrors,
  signInWithEmailCode,
  stub,
  test,
} from '../fixtures';
import { STORAGE_ORIGIN } from '../playwright.config';
import { ReviewStub, review } from '../review-stub';
import { type Handler, SCREENS, type ScreenRead, type ScreenRow } from '../screens';

/**
 * The Operations accessibility and security baseline (FIX-OPSW-015 Part 1; specification sections 16,
 * 17 and 22; OD-W8-26 A). Every page of the app has a row in `../screens.ts`, and every row is checked
 * in each state it can be in. A check runs only on a settled state: its own marker is visible and no
 * read is in flight, so a page that is still drawing is never judged. Rule R-1: stubs only.
 */

const NIL = '00000000-0000-4000-8000-000000000000';
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-/i;
const NETWORK = /Failed to load resource|ERR_INTERNET_DISCONNECTED/;
const failure: ApiAnswer = {
  status: 500,
  body: {
    error: { code: 'INTERNAL_ERROR', message: 'SERVER PROSE', retryable: true, details: {} },
    meta: { request_id: NIL, correlation_id: NIL },
  },
};

const heading = (page: Page, name: string | RegExp) =>
  page.getByRole('heading', { level: 1, name, exact: typeof name === 'string' });
const reading = (page: Page) =>
  page.locator('main [role="status"]').filter({ hasText: /^(Reading |Checking )/ });

async function enter(page: Page, row: ScreenRow, handler: Handler, me = row.me): Promise<Stubs> {
  const stubs = await stub(page, me);
  stubs.handler = handler;
  await page.goto(row.path);
  await signInWithEmailCode(page);
  return stubs;
}

/** Fills the field a screen needs before it reads anything (the work order lookups). */
async function typeFirst(page: Page, row: ScreenRow): Promise<void> {
  if (row.type !== undefined) await page.locator(row.type.field).fill(row.type.text);
}

/** The state has arrived and nothing is still being read. */
async function settled(page: Page, marker: string): Promise<void> {
  await expect(page.locator(marker).first()).toBeVisible();
  await expect(reading(page)).toHaveCount(0);
}

async function openReady(page: Page, row: ScreenRow): Promise<Stubs> {
  const stubs = await enter(page, row, row.handler());
  await expect(heading(page, row.heading)).toBeVisible();
  await typeFirst(page, row);
  await settled(page, row.ready);
  return stubs;
}

/** The screen's handler with one read answered by `answer`, after the access check's own requests. */
function answering(row: ScreenRow, read: ScreenRead, answer: (real: Handler) => Handler): Handler {
  const real = row.handler();
  const changed = answer(real);
  let seen = 0;
  return (request) => {
    if (request.method !== 'GET' || !read.match.test(request.path)) return real(request);
    seen += 1;
    return seen <= (read.admission ?? 0) ? real(request) : changed(request);
  };
}

/** A refused read is announced, and its reference is the correlation id of its one report (D-6). */
async function expectReported(
  page: Page,
  seen: Seen,
  read: ScreenRead,
  polite = false,
): Promise<void> {
  const alert = page.locator('main [data-refusal]');
  await expect(alert).toHaveCount(1);
  // the screen's own read is an alert; a section of the case may say it politely
  await expect(alert).toHaveAttribute('role', polite ? /^(alert|status)$/ : 'alert');
  await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
  const sent = () => seen.reports.filter((r) => r.kind === 'error' && r.name === read.report);
  await expect.poll(sent).toHaveLength(1);
  const reference = sent()[0]?.correlationId ?? '';
  expect(reference).toMatch(UUID);
  await expect(alert.getByTestId('support-reference')).toHaveText(reference);
}

test('every page of the app has a row, and every row names a page that exists (D-3)', () => {
  const app = resolve(dirname(fileURLToPath(import.meta.url)), '../../src/app');
  const pages = readdirSync(app, { recursive: true, encoding: 'utf8' })
    .filter((file) => /(^|[\\/])page\.tsx$/.test(file))
    .map(
      (file) =>
        `/${relative(app, dirname(join(app, file)))
          .split(sep)
          .join('/')}`,
    );
  expect(pages.length).toBeGreaterThan(0);
  expect(SCREENS.map((row) => row.page).sort()).toEqual(pages.sort());
});

for (const row of SCREENS) {
  test.describe(row.page, () => {
    test('ready: accessible, reached by keyboard, and nothing of it leaves the page', async ({
      page,
    }) => {
      const seen = record(page);
      const stubs = await openReady(page, row);
      await expectAccessible(page, 'ready');
      await expectKeyboard(page);
      await expectReflow(page);

      // D-7: nothing is stored, and no session value, permission or record text is in an address,
      // the console or a report
      expect(await stored(page), 'browser storage').toBe('');
      expect(seen.policy, 'content security policy violations').toEqual([]);
      const cookies = (await page.context().cookies()).map((cookie) => cookie.value);
      const { permissions } = (row.me.body as { data: { permissions: string[] } }).data;
      const main = await page.locator('main').innerText();
      for (const text of row.recordText) expect(main, 'the record is on the page').toContain(text);
      const secrets = [
        ...stubs.issuedJwts,
        ...cookies,
        ...permissions,
        ...row.recordText,
        'session-token-test',
        'staff@example.test',
      ];
      expect(cookies.length).toBeGreaterThan(0);
      for (const secret of secrets) {
        expect(seen.urls.join('\n').includes(secret), `${secret} in an address`).toBe(false);
        expect(seen.logs.join('\n').includes(secret), `${secret} in the console`).toBe(false);
      }
      const opened = seen.reports
        .filter((r) => (r.name ?? '').endsWith('_opened'))
        .map((r) => r.name);
      expect(opened).toEqual(row.opened === undefined ? [] : [row.opened]);
      for (const report of seen.reports) {
        const { kind, name, route, state = '', correlationId, ...other } = report;
        expect(other, 'fields beyond the reporter’s own').toEqual({});
        expect(kind).toMatch(/^(funnel|error)$/);
        expect(`${String(name)} ${String(route)} ${state}`, 'an identifier').not.toMatch(UUID);
        if (kind === 'funnel') expect(correlationId).toBeUndefined();
      }
    });

    test('offline: says so, and every action is off', async ({ page, context }) => {
      expectConsoleErrors(NETWORK);
      await openReady(page, row);
      await context.setOffline(true);
      await expect(page.getByTestId('offline')).toBeVisible();
      for (const name of ['Review and confirm', 'Take', 'Send to review', 'Search']) {
        await expect(page.locator('main button:enabled', { hasText: name })).toHaveCount(0);
      }
      await expectAccessible(page, 'offline');
      await context.setOffline(false);
      await expect(page.getByTestId('offline')).toHaveCount(0);
      await settled(page, row.ready);
    });

    const { read, empty, refusedMe } = row;
    if (read !== undefined) {
      test('loading: announced', async ({ page }) => {
        const slow = answering(row, read, (real) => (request) => {
          const answer = real(request);
          return answer === undefined ? undefined : { ...answer, delayMs: 5_000 };
        });
        await enter(page, row, slow);
        await expect(heading(page, row.heading)).toBeVisible();
        await typeFirst(page, row);
        await expect(reading(page).first()).toBeVisible();
        await expectAccessible(page, 'loading');
        // still loading: the checks above judged this state and not the next one
        await expect(reading(page).first()).toBeVisible();
      });

      test('its read refused: an alert with the reference of its report', async ({ page }) => {
        expectConsoleErrors(NETWORK);
        const seen = record(page);
        await enter(
          page,
          row,
          answering(row, read, () => () => failure),
        );
        await typeFirst(page, row);
        await settled(page, 'main [data-refusal]');
        await expectReported(page, seen, read);
        await expectAccessible(page, 'read refused');
      });
    }

    for (const other of row.otherReads ?? []) {
      test(`only ${other.report} (${other.match.source}): an alert, the rest still shown`, async ({
        page,
      }) => {
        expectConsoleErrors(NETWORK);
        const seen = record(page);
        await enter(
          page,
          row,
          answering(row, other, () => () => failure),
        );
        await settled(page, 'main [data-refusal]');
        await expectReported(page, seen, other, true);
        await expectAccessible(page, other.report);
      });
    }

    if (empty !== undefined) {
      test('empty: says so', async ({ page }) => {
        await enter(page, row, empty.handler());
        await typeFirst(page, row);
        await settled(page, empty.marker);
        await expectAccessible(page, 'empty');
      });
    }

    if (refusedMe !== undefined) {
      test('refused: an account without the page’s key sees no record and sends no read', async ({
        page,
      }) => {
        const stubs = await enter(page, row, row.handler(), refusedMe);
        await expect(heading(page, 'You do not have access to this page')).toBeVisible();
        await expect(page.locator(row.ready)).toHaveCount(0);
        if (read !== undefined) {
          const reads = stubs.apiRequests.filter((r) => read.match.test(r.replace(/^GET /, '')));
          expect(reads).toHaveLength(0);
        }
        await expectAccessible(page, 'refused');
      });
    }
  });
}

test('signed out, every page is the sign-in screen: a strict policy, no record, nothing asked of the API (D-7)', async ({
  page,
}) => {
  const nonces = new Set<string>();
  for (const row of SCREENS) {
    const stubs = await stub(page, row.me);
    stubs.handler = row.handler();
    const response = await page.goto(row.path);
    const policy = response?.headers()['content-security-policy'] ?? '';
    const nonce = /'nonce-([A-Za-z0-9+/=]+)'/.exec(policy)?.[1] ?? '';
    expect(nonce, row.page).not.toBe('');
    nonces.add(nonce);
    expect(policy, row.page).toBe(
      [
        "default-src 'self'",
        `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
        "style-src 'self' 'unsafe-inline'",
        `img-src 'self' data: ${STORAGE_ORIGIN}`,
        `media-src 'self' ${STORAGE_ORIGIN}`,
        "font-src 'self'",
        "connect-src 'self'",
        "frame-src 'none'",
        "frame-ancestors 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "object-src 'none'",
        'upgrade-insecure-requests',
      ].join('; '),
    );
    expect(response?.headers()['cache-control'], row.page).toBe('no-store');
    expect(response?.headers()['x-content-type-options'], row.page).toBe('nosniff');
    await expect(heading(page, 'Sign in to continue')).toBeVisible();
    await expect(page.locator(row.ready)).toHaveCount(0);
    await expect(page.getByRole('navigation')).toHaveCount(0);
    const document = (await response?.text()) ?? '';
    expect(document).toContain('<html');
    for (const text of row.recordText) expect(document.includes(text), text).toBe(false);
    expect(stubs.apiRequests, row.page).toEqual([]);
  }
  expect(nonces.size, 'a nonce of its own for every response').toBe(SCREENS.length);
});

test('the gate states: sign in, the code, a refused code, no access, the server down, signed out', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource|\[Stytch\]/);
  const stubs = await stub(page, FORBIDDEN_ME);
  stubs.codeFails = true;
  await page.goto('/ops');
  await expect(heading(page, 'Sign in to continue')).toBeVisible();
  await expectAccessible(page, 'sign in');
  await expectKeyboard(page);
  await signInWithEmailCode(page);
  await expect(page.getByRole('alert').filter({ hasText: 'That did not work' })).toBeVisible();
  await expectAccessible(page, 'a refused code');
  stubs.codeFails = false;
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(heading(page, 'You do not have access')).toBeVisible();
  await expectAccessible(page, 'no access');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(heading(page, 'You are signed out')).toBeVisible();
  await expectAccessible(page, 'signed out');

  const down = await stub(page, {
    status: 503,
    body: { error: { code: 'AUTH_AUTHORIZER_UNAVAILABLE', message: 'x', retryable: true } },
  });
  await page.goto('/ops');
  await signInWithEmailCode(page);
  await expect(heading(page, 'Fixora is temporarily unavailable')).toBeVisible();
  await expectAccessible(page, 'the server down');
  down.me = STAFF_ME;
});

test('an address that is no page, and a page that cannot be drawn', async ({ page }) => {
  expectConsoleErrors(/./);
  const stubs = await stub(page, STAFF_ME);
  await page.goto('/ops/no-such-page');
  await signInWithEmailCode(page);
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await expect(page.getByText('This page could not be found.')).toBeVisible();
  await expectAccessible(page, 'no such page');

  // an answer of a shape the screen cannot draw reaches the error page, inside the gate
  const home = SCREENS.find((row) => row.page === '/ops');
  if (home === undefined) throw new Error('no home row');
  stubs.me = home.me;
  stubs.handler = (request) =>
    request.path === '/api/v1/manage/ops/queues'
      ? { status: 200, body: { data: { queues: [null] }, meta: {} } }
      : undefined;
  await page.goto('/ops');
  await expect(heading(page, 'Something went wrong')).toBeVisible();
  await expectAccessible(page, 'a page that cannot be drawn');
});

test('a confirmation takes the focus, and going back returns it (D-5)', async ({ page }) => {
  const stubs = await stub(page, CASE_ADMIN_ME);
  stubs.handler = new CaseStub().handler;
  await page.goto(`/ops/cases/${CASE_ID}`);
  await signInWithEmailCode(page);
  await settled(page, '[data-testid="case-state"]');
  const panel = page.locator('[data-action="take"]');
  const review = panel.getByRole('button', { name: 'Review and confirm' });
  await expect(review).toBeEnabled();
  await review.focus();
  await page.keyboard.press('Enter');
  await expect(panel.getByRole('group', { name: /^Confirm: / })).toBeFocused();
  await expect(panel.getByRole('group', { name: /^Confirm: / })).toHaveAccessibleDescription(/./);
  await expectAccessible(page, 'a confirmation open');
  await page.keyboard.press('Tab');
  await expect(panel.getByRole('button', { name: /^Confirm: / })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(review).toBeFocused();

  // the same in a table row (the AI review queue's own confirmation)
  const queue = SCREENS.find((row) => row.page === '/ops/ai-review');
  if (queue === undefined) throw new Error('no AI review row');
  await openReady(page, queue);
  const route = page.getByRole('button', { name: 'Send to review' });
  await route.focus();
  await page.keyboard.press('Enter');
  const asked = page.getByRole('group', { name: 'Confirm: Send to review' });
  await expect(asked).toBeFocused();
  await expect(asked).toHaveAccessibleDescription(/puts the case in the review queue/);
  await expectAccessible(page, 'a row confirmation open');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(route).toBeFocused();
});

test('a field that cannot be used says why, in text tied to the field (D-4)', async ({ page }) => {
  const invalid: string[] = [];
  const typeWrong = async (state: string): Promise<void> => {
    const fields = page.locator('main input:not([type="datetime-local"]):enabled');
    for (let n = 0; n < (await fields.count()); n += 1) await fields.nth(n).fill('not valid !');
    const controls = await invalidControls(page);
    for (const [id, reason] of Object.entries(controls)) {
      expect(reason, `${id} gives its reason`).not.toBe('');
      invalid.push(id);
    }
    await expectAccessible(page, state);
  };
  for (const row of SCREENS) {
    await openReady(page, row);
    await typeWrong(`${row.page} with wrong values`);
  }
  // the safety close is offered only for a refused case
  const workbench = SCREENS.find((row) => row.page === '/ops/ai-review/[reviewId]');
  if (workbench === undefined) throw new Error('no review workbench row');
  const refused = new ReviewStub();
  refused.reviews = [review(1, { hold_reasons: ['SAFETY_CHECK_REFUSED'] })];
  await enter(page, workbench, refused.handler);
  await settled(page, '[data-testid="safety-only"]');
  await typeWrong('the safety close with wrong values');
  // every field with a rule of its own took part
  expect(invalid.sort()).toEqual([
    'background-provider',
    'claim-evidence-reference',
    'claim-incident',
    'claim-work-order',
    'complaint-category',
    'complaint-lookup',
    'complaint-work-order',
    'guidance-id',
    'guidance-version',
    'incident-lookup',
    'incident-reason',
    'incident-work-order',
    'open-claim-id',
    'open-complaint-id',
    'open-technician',
  ]);
});

test('a later page that is refused keeps what is shown and is reported once (D-9)', async ({
  page,
}) => {
  expectConsoleErrors(NETWORK);
  const seen = record(page);
  const refusedLater =
    (real: Handler, path: RegExp): Handler =>
    (request) =>
      path.test(request.path) && request.query.after !== undefined ? failure : real(request);

  const cs = new CredentialStub();
  cs.pageSize = 1;
  cs.technicians = [technician(1, { status: 'REVIEW' }), technician(2, { status: 'REVIEW' })];
  const stubs = await stub(page, CREDENTIAL_REVIEWER_ME);
  stubs.handler = refusedLater(cs.handler, /technician-activation-reviews$/);
  await page.goto('/ops/credentials');
  await signInWithEmailCode(page);
  await page.getByRole('button', { name: 'Show more' }).click();
  await expectReported(page, seen, { match: /./, report: 'credential_load_failed' });
  await expect(page.locator('[data-section="credential-queue"] tbody tr')).toHaveCount(1);
  await expectAccessible(page, 'a later page of the credential queue refused');

  const ops = new CaseStub();
  ops.timelinePageSize = 1;
  ops.timeline = [1, 2].map((n) => timelineEntry(n, 'fulfillment.match.failed', 'fulfillment'));
  const later = await stub(page, CASE_ADMIN_ME);
  later.handler = refusedLater(ops.handler, /\/timeline$/);
  await page.goto(`/ops/cases/${CASE_ID}`);
  await signInWithEmailCode(page);
  await page.getByRole('button', { name: 'Show later entries' }).click();
  await expectReported(page, seen, { match: /./, report: 'timeline_load_failed' });
  await expect(page.locator('[data-entry]')).toHaveCount(1);
  await expectAccessible(page, 'a later page of the timeline refused');
});

test('ending a review is reported as ai_review_completed, with the action and nothing else (D-9)', async ({
  page,
}) => {
  const seen = record(page);
  const workbench = SCREENS.find((row) => row.page === '/ops/ai-review/[reviewId]');
  if (workbench === undefined) throw new Error('no review workbench row');
  await openReady(page, workbench);
  const panel = page.locator('[data-action="complete"]');
  await panel.getByRole('button', { name: 'Review and confirm' }).click();
  await panel.getByRole('button', { name: /^Confirm: / }).click();
  await expect(page.getByTestId('done')).toBeVisible();
  await expect
    .poll(() => seen.reports.filter((report) => report.name === 'ai_review_completed'))
    .toEqual([
      {
        kind: 'funnel',
        name: 'ai_review_completed',
        route: '/ops/ai-review',
        state: 'complete:ok',
      },
    ]);
});
