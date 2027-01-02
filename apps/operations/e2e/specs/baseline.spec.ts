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
import { ClaimStub, claimId, stubClaim } from '../claim-stub';
import { ComplaintStub, complaintId, stubComplaint } from '../complaint-stub';
import {
  CREDENTIAL_REVIEWER_ME,
  CredentialStub,
  technician,
  technicianId,
} from '../credential-stub';
import { DispatchStub, requestId, serviceRequest } from '../dispatch-stub';
import {
  type ApiAnswer,
  DISCONNECTED,
  FORBIDDEN_ME,
  STAFF_ME,
  type Stubs,
  breakTheLayout,
  expectConsoleErrors,
  signInWithEmailCode,
  stub,
  test,
} from '../fixtures';
import { STORAGE_ORIGIN } from '../playwright.config';
import { QueueStub, stubCase } from '../queue-stub';
import { ReviewStub, review } from '../review-stub';
import { type Handler, SCREENS, type ScreenRead, type ScreenRow, type Typed } from '../screens';

/**
 * The Operations accessibility and security baseline (FIX-OPSW-015 Part 1; specification sections 16,
 * 17 and 22; OD-W8-26 A). Every page of the app has a row in `../screens.ts`, and every row is checked
 * in each state it can be in. A check runs only on a settled state: its own marker is visible and no
 * read is in flight, so a page that is still drawing is never judged. Rule R-1: stubs only.
 */

const NIL = '00000000-0000-4000-8000-000000000000';
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-/i;
/** The buttons that start a command, and the search. */
const ACTIONS = /^(Review and confirm: .+|Complete the review|Take|Send to review|Search)$/;
/** The browser's own message for a read the stub refuses. */
const NETWORK = /^Failed to load resource: the server responded with a status of/;
const failure: ApiAnswer = {
  status: 500,
  body: {
    error: { code: 'INTERNAL_ERROR', message: 'SERVER PROSE', retryable: true, details: {} },
    meta: { request_id: NIL, correlation_id: NIL },
  },
};

const strictPolicy = (nonce: string): string =>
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
  ].join('; ');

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

async function type(page: Page, { field, text }: Typed): Promise<void> {
  const control = page.locator(field);
  if ((await control.evaluate((el) => el.tagName)) === 'SELECT') await control.selectOption(text);
  else await control.fill(text);
}

/** What a screen needs before it reads or shows anything (the work order lookups, the search). */
async function typeFirst(page: Page, row: ScreenRow): Promise<void> {
  if (row.type === undefined) return;
  await type(page, row.type);
  const { press } = row.type;
  if (press !== undefined) {
    await page.locator('main').getByRole('button', { name: press, exact: true }).click();
  }
}

/** The record's own text (D-7). None would make every check for it pass on nothing. */
function recordOf(row: ScreenRow): { shown: readonly string[]; secret: readonly string[] } {
  expect(row.recordText, `${row.page} names text of its record`).not.toHaveLength(0);
  const pairs = row.recordText.map((text) =>
    typeof text === 'string' ? { sent: text, shown: text } : text,
  );
  return {
    shown: pairs.map(({ shown }) => shown),
    secret: [...new Set(pairs.flatMap(({ sent, shown }) => [sent, shown]))],
  };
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
    const asked =
      request.method === 'GET' &&
      read.match.test(request.path) &&
      (read.subjectType === undefined || request.query.subject_type === read.subjectType);
    if (!asked) return real(request);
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
  // the screen's own read is an alert; a section of the page may say it politely, or keep what
  // changes while it reads again (button, reference) beside its alert instead of in it
  const said = polite
    ? alert.and(page.locator('[role]')).or(alert.locator('[role="alert"]'))
    : alert;
  await expect(said).toHaveCount(1);
  await expect(said).toHaveAttribute('role', polite ? /^(alert|status)$/ : 'alert');
  await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
  const sent = () => seen.reports.filter((r) => r.kind === 'error' && r.name === read.report);
  await expect.poll(sent).toHaveLength(1);
  const reference = sent()[0]?.correlationId ?? '';
  expect(reference).toMatch(UUID);
  await expect(alert.getByTestId('support-reference')).toHaveText(reference);
}

/** Text no field accepts goes in every field: exactly `ids` refuse it, each with its reason in text. */
async function expectReasons(page: Page, ids: readonly string[]): Promise<void> {
  const fields = page.locator('main input:not([type="datetime-local"], [type="checkbox"]):enabled');
  for (let n = 0; n < (await fields.count()); n += 1) await fields.nth(n).fill('not valid !');
  const controls = await invalidControls(page);
  for (const [id, reason] of Object.entries(controls)) {
    expect(reason, `${id} gives its reason`).not.toBe('');
  }
  expect(Object.keys(controls).sort()).toEqual([...ids].sort());
  await expectAccessible(page, 'with values that cannot be used');
}

test('every page of the app has a row, and every row names a page that exists (D-3)', () => {
  const app = resolve(dirname(fileURLToPath(import.meta.url)), '../../src/app');
  const pages = readdirSync(app, { recursive: true, encoding: 'utf8' })
    .filter((file) => /(^|[\\/])page\.[jt]sx?$/.test(file))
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
    test('ready: accessible, reached by keyboard, and nothing of it leaves the page @second-browser', async ({
      page,
    }) => {
      const seen = record(page);
      const stubs = await openReady(page, row);
      // the test version is said once, under "About this app" (rule R-1; owner decision 2026-12-26)
      const mark = page.getByTestId('r1-notice');
      await expect(mark).toHaveCount(1);
      const about = page.getByRole('main').getByTestId('about-app');
      await expect(about.getByTestId('r1-notice')).toContainText('do not use with real data');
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
      const texts = recordOf(row);
      for (const text of texts.shown) expect(main, 'the record is on the page').toContain(text);
      const secrets = [
        ...stubs.issuedJwts,
        ...cookies,
        ...permissions,
        ...texts.secret,
        'session-token-test',
        'staff@example.test',
      ];
      expect(cookies.length).toBeGreaterThan(0);
      await Promise.all(seen.pending);
      for (const secret of secrets) {
        const { recordLink } = row;
        const urls = seen.urls.map((url) => {
          const { origin, pathname } = new URL(url);
          return secret === recordLink?.text && pathname === recordLink.path
            ? url.replace(`${origin}${pathname}`, '')
            : url;
        });
        expect(urls.join('\n').includes(secret), `${secret} in an address`).toBe(false);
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

    test('a field that cannot be used says why, in text tied to the field', async ({ page }) => {
      await openReady(page, row);
      await expectReasons(page, row.checkedFields ?? []);
    });

    test('signed out: the sign-in screen, a strict policy, no record, nothing asked of the API', async ({
      page,
    }) => {
      const stubs = await stub(page, row.me);
      stubs.handler = row.handler();
      const texts = recordOf(row);
      const nonces = new Set<string>();
      for (let visit = 0; visit < 2; visit += 1) {
        const response = await page.goto(row.path);
        const headers = response?.headers() ?? {};
        const policy = headers['content-security-policy'] ?? '';
        const nonce = /'nonce-([A-Za-z0-9+/=]+)'/.exec(policy)?.[1] ?? '';
        expect(nonce).not.toBe('');
        nonces.add(nonce);
        expect(policy).toBe(strictPolicy(nonce));
        expect(headers['cache-control']).toBe('no-store');
        expect(headers['x-content-type-options']).toBe('nosniff');
        expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
        expect(headers['permissions-policy']).toBe('camera=(), microphone=(), geolocation=()');
        expect(headers['x-robots-tag']).toBe('noindex, nofollow');
        const document = (await response?.text()) ?? '';
        expect(document).toContain('<html');
        for (const text of texts.secret) expect(document.includes(text), text).toBe(false);
        await expect(heading(page, 'Sign in to continue')).toBeVisible();
      }
      expect(nonces.size, 'a nonce of its own for every response').toBe(2);
      await expect(page.locator(row.ready)).toHaveCount(0);
      await expect(page.getByRole('navigation')).toHaveCount(0);
      expect(stubs.apiRequests).toEqual([]);
    });

    test('offline: says so, and every action is off', async ({ page, context }) => {
      expectConsoleErrors(DISCONNECTED);
      await openReady(page, row);
      for (const entry of row.fill ?? []) await type(page, entry);
      const on = page.locator('main button:enabled', { hasText: ACTIONS });
      // something was on before, or the row says why nothing can be: else the check proves nothing
      if (row.noAction === undefined) await expect(on, 'an action is on').not.toHaveCount(0);
      else await expect(page.locator('main button', { hasText: ACTIONS })).toHaveCount(0);
      await context.setOffline(true);
      await expect(page.getByTestId('offline')).toBeVisible();
      await expect(on).toHaveCount(0);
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
      const which = [other.match.source, other.subjectType].filter(Boolean).join(', ');
      test(`only ${other.report} (${which}): an alert with the reference of its report`, async ({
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

test('the gate states: sign in, the code, a refused code, no access, the server down, signed out @second-browser', async ({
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

test('the layout itself cannot be drawn: the last page says so, without the app around it', async ({
  page,
}) => {
  expectConsoleErrors(/./);
  await stub(page, STAFF_ME);
  await page.goto('/ops');
  await breakTheLayout(page);
  await signInWithEmailCode(page);
  await expect(page.getByText('Fixora operations could not be shown. Try again.')).toBeVisible();
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await expectAccessible(page, 'the layout cannot be drawn');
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

test('a refused command from a table row returns the focus to its button (D-5)', async ({
  page,
}) => {
  expectConsoleErrors(NETWORK);
  const press = async (label: string): Promise<void> => {
    await page.getByRole('button', { name: label }).first().focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('group', { name: `Confirm: ${label}` })).toBeFocused();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(page.locator('main [data-refusal]')).toHaveCount(1);
    await expect(page.getByRole('button', { name: label }).first()).toBeFocused();
  };

  // a failure keeps the row; the button is off until the answer arrives
  const reviewRow = SCREENS.find((row) => row.page === '/ops/ai-review');
  if (reviewRow === undefined) throw new Error('no AI review row');
  const real = reviewRow.handler();
  await enter(page, reviewRow, (request) =>
    request.method === 'POST' ? { ...failure, delayMs: 300 } : real(request),
  );
  await settled(page, reviewRow.ready);
  await press('Send to review');

  // a lost race reads the queue again; the button is off until that read answers too
  const queueRow = SCREENS.find((row) => row.page === '/ops/queues/[queueId]');
  if (queueRow === undefined) throw new Error('no queue row');
  const queue = new QueueStub();
  queue.cases = [stubCase(1, 0)];
  queue.takenByOtherFirst = queue.cases[0]?.id;
  await enter(page, queueRow, (request) => {
    const answer = queue.handler(request);
    return answer === undefined ? undefined : { ...answer, delayMs: 300 };
  });
  await settled(page, queueRow.ready);
  await press('Take');
  expect(queue.requestsTo(/^POST /)).toHaveLength(1);
});

/** One command of each record page, refused because somebody else changed the record first. */
const CONFLICTS: readonly {
  readonly page: string;
  readonly action: string;
  /** The words of its first button, when they are its own. */
  readonly review?: string;
  readonly fill?: readonly Typed[];
  readonly handler: () => Handler;
}[] = [
  {
    page: '/ops/cases/[caseId]',
    action: 'escalate',
    fill: [{ field: '[data-action="escalate"] select', text: 'SAFETY_CONCERN' }],
    handler: () => {
      const cases = new CaseStub();
      cases.changedByOtherFirst = true;
      return cases.handler;
    },
  },
  {
    page: '/ops/ai-review/[reviewId]',
    action: 'safety-close',
    review: 'Close the case for safety',
    fill: [
      { field: '[data-action="safety-close"] input >> nth=0', text: 'GUIDE_ONE' },
      { field: '[data-action="safety-close"] input >> nth=1', text: '1' },
    ],
    handler: () => {
      const reviews = new ReviewStub();
      reviews.reviews = [review(1, { escalation: true })];
      return changedBeforePost(reviews.handler, () => {
        const current = reviews.find(1);
        if (current !== undefined) current.case_version = 9;
      });
    },
  },
  {
    page: '/ops/credentials/[technicianId]',
    action: 'approve',
    handler: () => {
      const credentials = new CredentialStub();
      credentials.technicians = [technician(1, { status: 'REVIEW', version: 3 })];
      return changedBeforePost(credentials.handler, () => {
        const current = credentials.find(technicianId(1));
        if (current !== undefined) current.version = 4;
      });
    },
  },
  {
    page: '/ops/dispatch/[requestId]',
    action: 'take-over',
    fill: [{ field: '[data-action="take-over"] select', text: 'TECHNICIAN_UNAVAILABLE' }],
    handler: () => {
      const dispatch = new DispatchStub();
      dispatch.serviceRequests = [
        serviceRequest(1, { state: 'SCHEDULED', flagged: true, version: 7 }),
      ];
      return changedBeforePost(dispatch.handler, () => {
        const current = dispatch.find(requestId(1));
        if (current !== undefined) current.version = 8;
      });
    },
  },
  {
    page: '/ops/claims/[claimId]',
    action: 'claim-close',
    handler: () => {
      const claims = new ClaimStub();
      claims.claims = [stubClaim(1, { status: 'REMEDIATION', version: 5 })];
      return changedBeforePost(claims.handler, () => {
        const current = claims.find(claimId(1));
        if (current !== undefined) current.version = 6;
      });
    },
  },
  {
    page: '/ops/complaints/[complaintId]',
    action: 'complaint-resolve',
    handler: () => {
      const complaints = new ComplaintStub();
      complaints.complaints = [stubComplaint(1, { status: 'RESOLUTION_PENDING', version: 4 })];
      return changedBeforePost(complaints.handler, () => {
        const current = complaints.find(complaintId(1));
        if (current !== undefined) current.version = 5;
      });
    },
  },
];

/** `change` runs once, just before the first command arrives. */
function changedBeforePost(real: Handler, change: () => void): Handler {
  let done = false;
  return (request) => {
    if (request.method === 'POST' && !done) {
      done = true;
      change();
    }
    return real(request);
  };
}

for (const { page: name, action, review: words, fill, handler } of CONFLICTS) {
  test(`${name}: a version conflict returns the focus to the button of the panel (G-OPSW-015-6)`, async ({
    page,
  }) => {
    expectConsoleErrors(NETWORK);
    const row = SCREENS.find((screen) => screen.page === name);
    if (row === undefined) throw new Error(`no row for ${name}`);
    // every answer after the page has opened is slow, so the button is off while the record is read
    let slow = false;
    const real = handler();
    await enter(page, row, (request) => {
      const answer = real(request);
      return answer === undefined || !slow ? answer : { ...answer, delayMs: 300 };
    });
    const panel = page.locator(`[data-action="${action}"]`);
    await settled(page, `[data-action="${action}"]`);
    for (const field of fill ?? []) await type(page, field);
    slow = true;
    const button = panel.getByRole('button', { name: words ?? 'Review and confirm' });
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(panel.getByRole('group', { name: /^Confirm: / })).toBeFocused();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(page.locator('main [data-refusal="conflict"]')).toBeVisible();
    await settled(page, `[data-action="${action}"]`);
    await expect(button).toBeEnabled();
    await expect(button).toBeFocused();
  });
}

test('a person who has moved on while the record is read again keeps their place (G-OPSW-015-6)', async ({
  page,
}) => {
  expectConsoleErrors(NETWORK);
  const claim = CONFLICTS.find((conflict) => conflict.action === 'claim-close');
  const row = SCREENS.find((screen) => screen.page === claim?.page);
  if (claim === undefined || row === undefined) throw new Error('no claim row');
  let slow = false;
  const real = claim.handler();
  await enter(page, row, (request) => {
    const answer = real(request);
    return answer === undefined || !slow ? answer : { ...answer, delayMs: 700 };
  });
  const panel = page.locator('[data-action="claim-close"]');
  await settled(page, '[data-action="claim-close"]');
  slow = true;
  await panel.getByRole('button', { name: 'Review and confirm' }).click();
  await panel.getByRole('button', { name: /^Confirm: / }).click();
  const link = page.getByRole('link', { name: 'Back to the claims' });
  await link.focus();
  await expect(page.locator('main [data-refusal="conflict"]')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Review and confirm' })).toBeEnabled();
  await page.waitForTimeout(200);
  await expect(link).toBeFocused();
});

/** One open claim whose record somebody else changes just before the first command arrives. */
async function claimChangedByOther(
  page: Page,
  change: { readonly status?: 'REVIEW' },
): Promise<{ readonly answerSlowly: () => void }> {
  const row = SCREENS.find((screen) => screen.page === '/ops/claims/[claimId]');
  if (row === undefined) throw new Error('no claim row');
  const claims = new ClaimStub();
  claims.claims = [
    stubClaim(1, { status: 'EVIDENCE_GATHERING', version: 5, openedBy: 'someone' }),
    stubClaim(2, { status: 'EVIDENCE_GATHERING', version: 5, openedBy: 'someone' }),
  ];
  const real = changedBeforePost(claims.handler, () => {
    const current = claims.find(claimId(1));
    if (current === undefined) return;
    current.version = 6;
    if (change.status !== undefined) current.status = change.status;
  });
  let slow = false;
  await enter(page, row, (request) => {
    const answer = real(request);
    return answer === undefined || !slow ? answer : { ...answer, delayMs: 700 };
  });
  await settled(page, '[data-action="claim-review"]');
  return {
    answerSlowly: () => {
      slow = true;
    },
  };
}
const openStep = (page: Page, action: string) =>
  page.locator(`[data-action="${action}"]`).getByRole('button', { name: 'Review and confirm' });
const sendStep = (page: Page, action: string) =>
  page.locator(`[data-action="${action}"]`).getByRole('button', { name: /^Confirm: / });

for (const [sent, other] of [
  ['claim-review', 'claim-withdraw'],
  ['claim-withdraw', 'claim-review'],
] as const) {
  test(`${sent} is refused while the step of ${other} is open: the focus returns to ${sent} (G-OPSW-015-6)`, async ({
    page,
  }) => {
    expectConsoleErrors(NETWORK);
    const { answerSlowly } = await claimChangedByOther(page, {});
    answerSlowly();
    await openStep(page, other).click();
    await openStep(page, sent).click();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(page.locator('main [data-refusal="conflict"]')).toBeVisible();
    await expect(openStep(page, sent)).toBeEnabled();
    await expect(openStep(page, sent)).toBeFocused();
  });
}

for (const when of ['before the answer', 'while the record is read again'] as const) {
  test(`a person who types in another panel ${when} is not moved to the button (G-OPSW-015-6)`, async ({
    page,
  }) => {
    expectConsoleErrors(NETWORK);
    const { answerSlowly } = await claimChangedByOther(page, {});
    answerSlowly();
    await openStep(page, 'claim-review').click();
    await sendStep(page, 'claim-review').click();
    const refused = page.locator('main [data-refusal="conflict"]');
    if (when !== 'before the answer') await expect(refused).toBeVisible();
    await page.locator('#claim-evidence-reference').focus();
    await page.keyboard.type('abc');
    await expect(refused).toBeVisible();
    await expect(openStep(page, 'claim-review')).toBeEnabled();
    await page.waitForTimeout(200);
    await expect(openStep(page, 'claim-review')).not.toBeFocused();
  });
}

test('when the other change removes the action, the focus goes to the refusal and to no later page (G-OPSW-015-6)', async ({
  page,
}) => {
  expectConsoleErrors(NETWORK);
  const { answerSlowly } = await claimChangedByOther(page, { status: 'REVIEW' });
  answerSlowly();
  await openStep(page, 'claim-review').click();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  const refused = page.locator('main [data-refusal]').first();
  await expect(refused).toBeVisible();
  await expect(page.locator('[data-action="claim-review"]')).toHaveCount(0);
  await expect(refused).toBeFocused();

  // the panel of the same name on another record is not owed that focus
  await page.getByRole('link', { name: 'Back to the claims' }).click();
  await page
    .getByRole('form', { name: 'Open a claim by reference' })
    .getByRole('textbox')
    .fill(claimId(2));
  await page.getByTestId('open-by-id').click();
  await expect(openStep(page, 'claim-review')).toBeEnabled();
  await page.waitForTimeout(200);
  await expect(openStep(page, 'claim-review')).not.toBeFocused();
});

test('an accepted command that removes its panel moves the focus to no other refusal on the page (G-OPSW-015-6)', async ({
  page,
}) => {
  expectConsoleErrors(NETWORK);
  const row = SCREENS.find((screen) => screen.page === '/ops/cases/[caseId]');
  if (row === undefined) throw new Error('no case row');
  const real = new CaseStub().handler;
  await enter(page, row, (request) =>
    request.method === 'GET' && request.path.endsWith('/manual-actions') ? failure : real(request),
  );
  await settled(page, '[data-action="escalate"]');
  // a refusal that has nothing to do with the command
  const unread = page.getByTestId('actions-failed');
  await expect(unread).toBeVisible();
  await type(page, { field: '[data-action="escalate"] select', text: 'SAFETY_CONCERN' });
  await openStep(page, 'escalate').click();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('case-state')).toHaveText('Escalated');
  await expect(page.locator('[data-action="escalate"]')).toHaveCount(0);
  await expect(unread).toBeVisible();
  await page.waitForTimeout(200);
  await expect(unread).not.toBeFocused();
});

test('the app has an icon, so a browser does not ask for one that is missing (G-OPSW-015-7)', async ({
  page,
}) => {
  await stub(page, STAFF_ME);
  await page.goto('/ops');
  const href = await page.locator('head link[rel="icon"]').getAttribute('href');
  for (const path of [href ?? '', '/favicon.ico']) {
    const icon = await page.request.get(path);
    expect(icon.status(), path).toBe(200);
    expect(icon.headers()['content-type'], path).toBe('image/x-icon');
  }
});

test('the safety close, offered only for a refused case, says why its fields cannot be used', async ({
  page,
}) => {
  const workbench = SCREENS.find((row) => row.page === '/ops/ai-review/[reviewId]');
  if (workbench === undefined) throw new Error('no review workbench row');
  const refused = new ReviewStub();
  refused.reviews = [review(1, { hold_reasons: ['SAFETY_CHECK_REFUSED'] })];
  await enter(page, workbench, refused.handler);
  await settled(page, '[data-testid="safety-only"]');
  await expectReasons(page, ['guidance-id', 'guidance-version']);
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
  await panel.getByRole('button', { name: 'Complete the review' }).click();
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

test('moving between pages: the title follows, and a screen reader is told it (G-OPSW-015-3)', async ({
  page,
}) => {
  const claims = SCREENS.find((row) => row.page === '/ops/claims');
  if (claims === undefined) throw new Error('no claims row');
  const stubs = await stub(page, claims.me);
  stubs.handler = claims.handler();
  await page.goto('/ops/claims');
  await expect(page).toHaveTitle('Sign in to continue - Fixora operations');
  await signInWithEmailCode(page);
  await expect(page).toHaveTitle('Claims - Fixora operations');
  const told = page.locator('next-route-announcer');
  await page.locator('main a[href^="/ops/claims/"]').first().click();
  await expect(page).toHaveTitle(/^Claim [0-9a-f]{8} - Fixora operations$/);
  await expect(told).toHaveText(await page.title());
  await page.goBack();
  await expect(page).toHaveTitle('Claims - Fixora operations');
  await expect(told).toHaveText('Claims - Fixora operations');
});

test('from queue to queue: the new queue is named at the move, before its read answers (G-OPSW-015-3)', async ({
  page,
}) => {
  const queue = SCREENS.find((row) => row.page === '/ops/queues/[queueId]');
  if (queue === undefined) throw new Error('no queue row');
  const qs = new QueueStub();
  qs.cases = [stubCase(1, 0), stubCase(5, 1)];
  const stubs = await stub(page, queue.me);
  stubs.handler = (request) => {
    const answer = qs.handler(request);
    return answer !== undefined && /\/queues\/[0-9a-f-]+\/cases$/.test(request.path)
      ? { ...answer, delayMs: 1500 }
      : answer;
  };
  await page.goto('/ops');
  await signInWithEmailCode(page);
  const told = page.locator('next-route-announcer');
  const main = page.locator('main');
  const queues = page.getByTestId('queue-table');
  await queues.getByRole('link', { name: 'Dispatch' }).click();
  await expect(told).toHaveText('Dispatch queue - Fixora operations');
  await main.getByRole('link', { name: 'Back to the Operations home' }).click();
  await queues.getByRole('link', { name: 'Credentials' }).click();
  await expect(told).toHaveText('Credentials queue - Fixora operations');
  // straight from the one queue to the other
  await page.evaluate(() => {
    window.history.go(-2);
  });
  await expect(told).toHaveText('Dispatch queue - Fixora operations');
  await expect(main.locator('.loading')).toBeVisible();
  await expect(page).toHaveTitle('Dispatch queue - Fixora operations');
});
