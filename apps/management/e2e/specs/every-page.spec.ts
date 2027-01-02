import { readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { type Locator, type Page, expect } from '@playwright/test';

import {
  type ApiAnswer,
  type ApiRequestView,
  type MeAnswer,
  type Stubs,
  axe,
  breakTheLayout,
  expectConsoleErrors,
  holdReads,
  signInWithEmailCode,
  stub,
  test,
} from '../fixtures';
import { ConfigStub } from '../config-stub';
import { ADMIN_ME, GeographyStub } from '../geography-stub';
import { expectKeyboard, expectReasons, expectReflow } from '../page-checks';
import { POLICY_ADMIN_ME, PoliciesStub } from '../policies-stub';
import { SCREENS } from '../screens';
import { TRADES_ME, TradesStub } from '../trades-stub';

/**
 * Every page of Management by keyboard, in a small window, signed out, while it reads, with each of
 * its reads refused on its own, and with nothing to show (FIX-MGMT-015 D-6; specification sections 16
 * and 22 items 2, 4, 7 and 9). `baseline.spec.ts` keeps ready, offline and refused with axe.
 * Rule R-1: stubs only.
 */
type Handler = (request: ApiRequestView) => ApiAnswer | undefined;

interface Row {
  readonly page: string;
  readonly path: string;
  readonly heading: string | RegExp;
  readonly me: MeAnswer;
  readonly handler: () => Handler;
}

const ROWS: readonly Row[] = [
  {
    page: '/manage',
    path: '/manage',
    heading: 'Management',
    me: ADMIN_ME,
    handler: () => new GeographyStub().handler,
  },
  {
    page: '/manage/policies',
    path: '/manage/policies',
    heading: 'Policies',
    me: POLICY_ADMIN_ME,
    handler: () => new PoliciesStub().handler,
  },
  ...SCREENS,
];

const NIL = '00000000-0000-4000-8000-000000000000';
const failure: ApiAnswer = {
  status: 500,
  body: {
    error: { code: 'INTERNAL_ERROR', message: 'SERVER PROSE', retryable: true, details: {} },
    meta: { request_id: NIL, correlation_id: NIL },
  },
};
/** The access check's own reads: refused, they close the shell (`shell.spec.ts`). */
const ADMISSION = ['/api/v1/me', '/api/v1/manage/policies'];

const reading = (page: Page) =>
  page.locator('main [role="status"]').filter({ hasText: /^(Reading|Checking)/ });

/** The page's own answers with every list in them empty: a platform on its first day. */
const emptied =
  (real: Handler): Handler =>
  (request) => {
    const answer = real(request);
    if (answer === undefined || request.method !== 'GET' || ADMISSION.includes(request.path))
      return answer;
    const body = answer.body as { readonly data?: unknown };
    if (typeof body.data !== 'object' || body.data === null) return answer;
    const data = Object.fromEntries(
      Object.entries(body.data).map(([key, value]) => [key, Array.isArray(value) ? [] : value]),
    );
    return { ...answer, body: { ...body, data } };
  };

/** Why a page has no check of one kind. Every row has the check or this reason, never neither. */
interface NotHere {
  readonly notHere: string;
}

/** The pages with no read of their own: none can be slow or refused beside the access check. */
const NO_READ: Readonly<Record<string, string>> = {
  '/manage': 'links only; what it shows came with the access check',
  '/manage/policies':
    'its list is the read the access check makes (`shell.spec.ts` refuses that one)',
};

/** A page with nothing to show. A setting nobody has set is an entry with no value, not a missing one. */
function nothing(row: Row): Handler {
  if (row.page === '/manage/policies') {
    const real = row.handler();
    return (request) =>
      request.path === row.path.replace('/manage', '/api/v1/manage')
        ? { status: 200, body: { data: { policies: [] }, meta: {} } }
        : real(request);
  }
  if (row.page.startsWith('/manage/analytics')) {
    // the list of what is measured is part of the program: on the first day only the figures miss
    const real = row.handler();
    const none = emptied(real);
    return (request) =>
      request.path === '/api/v1/manage/analytics/catalog' ? real(request) : none(request);
  }
  if (row.page !== '/manage/config') return emptied(row.handler());
  const config = new ConfigStub();
  config.versions.length = 0;
  return config.handler;
}

/** What each page says when its lists are empty. */
const EMPTY: Readonly<Record<string, string | NotHere>> = {
  '/manage': { notHere: 'it holds no list' },
  '/manage/policies': 'No policies.',
  '/manage/markets': 'No market yet.',
  '/manage/trades': 'No trades yet.',
  '/manage/policies/[policyName]': 'No versions yet.',
  '/manage/pricing': 'No trades yet.',
  '/manage/config': 'No contact yet.',
  '/manage/partners': 'No partner yet.',
  '/manage/flags': 'No feature flag yet.',
  '/manage/ai': 'No rollout is recorded for this environment.',
  '/manage/campaigns': 'No campaign exists yet.',
  '/manage/campaigns/[campaignId]': 'No run is scheduled.',
  '/manage/analytics': 'No figure is stored.',
  '/manage/analytics/[metricKey]': 'No figure is stored.',
  '/manage/access': 'None is waiting.',
  '/manage/access/[userId]': 'No role.',
  '/manage/audit': 'No entry matches.',
};

/** The length limit is held by the field itself, and a field of one line takes no line break. */
const FREE_REASON = {
  notHere: 'its only text fields are reasons in free words, and any words are right',
} as const;

/** Whether the forms of each page mark a field that is filled in with "!". */
const MARKS_FIELDS: Readonly<Record<string, true | NotHere>> = {
  '/manage': { notHere: 'no form' },
  '/manage/policies': {
    notHere: 'its one field keeps the button off until it holds an identifier, and marks nothing',
  },
  '/manage/markets': true,
  '/manage/trades': true,
  '/manage/policies/[policyName]': true,
  '/manage/pricing': true,
  '/manage/config': true,
  '/manage/partners': true,
  '/manage/flags': true,
  '/manage/ai': true,
  '/manage/campaigns': true,
  '/manage/campaigns/[campaignId]': FREE_REASON,
  '/manage/analytics': FREE_REASON,
  '/manage/analytics/[metricKey]': FREE_REASON,
  '/manage/access': FREE_REASON,
  '/manage/access/[userId]': FREE_REASON,
  '/manage/audit': true,
};

async function enter(page: Page, row: Row, handler: Handler): Promise<Stubs> {
  const stubs = await stub(page, row.me);
  stubs.handler = handler;
  await page.goto(row.path);
  await signInWithEmailCode(page);
  // the sign-in screen has a heading too: the menu is there once the access check has admitted
  await expect(page.getByRole('navigation').first()).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  return stubs;
}

/**
 * Opens the first record of a list that shows one, then every closed line once, and checks the page.
 * Some pages keep one change open at a time, so a change that closed again is opened, and the page
 * checked, once more for each.
 */
async function opened(
  page: Page,
  check: () => Promise<void> = () => Promise.resolve(),
): Promise<void> {
  const open = async (): Promise<void> => {
    const next = page.locator('main details:not([open]):not([data-seen]) > summary');
    while ((await next.filter({ visible: true }).count()) > 0) {
      const line = next.filter({ visible: true }).first();
      // held as it is: once marked, the search above no longer finds it
      const handle = await line.elementHandle();
      await handle.evaluate((el) => {
        el.parentElement?.setAttribute('data-seen', '');
      });
      await handle.click();
    }
  };
  const record = page.locator('main button[aria-expanded="false"]').first();
  if (await record.isVisible()) await record.click();
  await open();
  await check();
  const closed = await page.locator('main details:not([open]) > summary').elementHandles();
  for (const line of closed) {
    await line.click();
    await open();
    await check();
  }
}

/** Opens the page and answers the reads it makes by itself, each path once, without the admission. */
async function readsOf(page: Page, row: Row): Promise<string[]> {
  const stubs = await enter(page, row, row.handler());
  await expect(page.getByRole('heading', { level: 1, name: row.heading })).toBeVisible();
  await expect(reading(page)).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  const paths = stubs.apiRequests
    .filter((request) => request.startsWith('GET '))
    .map((request) => request.slice('GET '.length));
  return [...new Set(paths)].filter((path) => !ADMISSION.includes(path));
}

test('every page of the app has a row, and every row names a page that exists (D-6)', () => {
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
  expect(ROWS.map((row) => row.page).sort()).toEqual(pages.sort());
});

test('every row says what its empty page and its wrong fields show, or why there is nothing to check', () => {
  const rows = ROWS.map((row) => row.page).sort();
  expect(Object.keys(EMPTY).sort()).toEqual(rows);
  expect(Object.keys(MARKS_FIELDS).sort()).toEqual(rows);
  // a page has a read of its own, or a reason why it has none
  const reads = SCREENS.map((screen) => screen.page);
  expect([...reads, ...Object.keys(NO_READ)].sort()).toEqual(rows);
  const reasons = [...Object.values(EMPTY), ...Object.values(MARKS_FIELDS)].flatMap((entry) =>
    typeof entry === 'object' ? [entry.notHere] : [],
  );
  expect([...reasons, ...Object.values(NO_READ)].filter((why) => why.trim() === '')).toEqual([]);
});

for (const row of ROWS) {
  test.describe(row.page, () => {
    test('by keyboard, and in a window of 320 pixels, with everything open @second-browser', async ({
      page,
    }) => {
      test.setTimeout(60_000);
      await enter(page, row, row.handler());
      await expect(page.getByRole('heading', { level: 1, name: row.heading })).toBeVisible();
      await expect(reading(page)).toHaveCount(0);
      // as the page is opened: every line that opens something is a stop
      await expectKeyboard(page);
      await opened(page, async () => {
        await expectKeyboard(page);
        await expectReflow(page);
      });
    });

    test('fields filled in wrongly: each marked field gives its reason in text', async ({
      page,
    }) => {
      test.setTimeout(60_000);
      await enter(page, row, row.handler());
      await expect(reading(page)).toHaveCount(0);
      let marked = 0;
      await opened(page, async () => {
        const fields = page
          .locator('main')
          .locator('input:enabled:not([type]), input[type="text"]:enabled, textarea:enabled')
          .filter({ visible: true });
        for (let at = 0; at < (await fields.count()); at += 1) await fields.nth(at).fill('!');
        marked += await expectReasons(page);
        await axe(page);
        await expectReflow(page);
      });
      // the reason why a page marks nothing has to stay true as well
      if (MARKS_FIELDS[row.page] === true) expect(marked).toBeGreaterThan(0);
      else expect(marked).toBe(0);
    });

    test('signed out: the sign-in screen, and nothing asked of the API', async ({ page }) => {
      const stubs = await stub(page, row.me);
      stubs.handler = row.handler();
      const response = await page.goto(row.path);
      expect(response?.headers()['content-security-policy']).toContain("object-src 'none'");
      expect(response?.headers()['cache-control']).toContain('no-store');
      await expect(page.getByRole('heading', { name: 'Sign in to continue' })).toBeVisible();
      await expect(page.getByRole('navigation')).toHaveCount(0);
      expect(stubs.apiRequests).toEqual([]);
    });

    const noRead = NO_READ[row.page];
    if (noRead !== undefined) {
      test(`reads nothing of its own: ${noRead}`, async ({ page }) => {
        expect(await readsOf(page, row)).toEqual([]);
      });
    } else {
      test('while it reads: it says so, and passes axe', async ({ page }) => {
        const paths = await readsOf(page, row);
        expect(paths).not.toEqual([]);
        await page.goto('about:blank');
        const letGo = await Promise.all(paths.map((path) => holdReads(page, path)));
        await enter(page, row, row.handler());
        await expect(reading(page).first()).toBeVisible();
        await axe(page);
        await expect(reading(page).first()).toBeVisible();
        for (const go of letGo) go();
        await expect(reading(page)).toHaveCount(0);
      });
    }

    const said = EMPTY[row.page];
    if (typeof said === 'string') {
      test('with nothing to show: it says so, and passes axe', async ({ page }) => {
        await enter(page, row, nothing(row));
        await expect(reading(page)).toHaveCount(0);
        await opened(page);
        await expect(page.locator('main').getByText(said).first()).toBeVisible();
        await expect(page.locator('main [data-refusal]')).toHaveCount(0);
        await axe(page);
        await expectReflow(page);
      });
    }

    if (noRead !== undefined) return;
    test('each of its reads refused on its own: it says so, and passes axe', async ({ page }) => {
      test.setTimeout(120_000);
      expectConsoleErrors(/^Failed to load resource/);
      const paths = await readsOf(page, row);
      expect(paths).not.toEqual([]);
      for (const path of paths) {
        await page.goto('about:blank');
        const real = row.handler();
        await enter(page, row, (request) =>
          request.method === 'GET' && request.path === path ? failure : real(request),
        );
        await expect(reading(page)).toHaveCount(0);
        await opened(page);
        // the page's own read: an alert with the reference; a read beside it: a line where its
        // answer would have been, and the rest of the page stays
        const alert = page.locator('main [data-refusal]').first();
        const line = page
          .locator('main')
          .getByText(/could not be (read|shown)/)
          .filter({ visible: true });
        await expect(alert.or(line).first(), `${path} refused`).toBeVisible();
        if (await alert.isVisible())
          await expect(alert.getByTestId('support-reference')).not.toBeEmpty();
        await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
        await axe(page);
      }
    });
  });
}

/** Presses Tab until `target` has the focus, as a person who uses no mouse does. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let press = 0; press < 80; press += 1) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
}

test('a change by keyboard only: refused, then sent again and accepted (section 16)', async ({
  page,
}) => {
  expectConsoleErrors(/^Failed to load resource/);
  const trades = new TradesStub();
  let refuse = true;
  const stubs = await stub(page, TRADES_ME);
  stubs.handler = (request) =>
    refuse && request.method === 'POST' ? failure : trades.handler(request);
  await page.goto('/manage/trades');
  await signInWithEmailCode(page);
  const panel = page.locator('[data-action="create-trade"]');
  await expect(panel).toBeVisible();
  await expect(reading(page)).toHaveCount(0);

  await tabTo(page, panel.locator('summary'));
  await page.keyboard.press('Enter');
  await tabTo(page, page.getByLabel('New trade code'));
  await page.keyboard.type('ROOFING');
  const review = panel.getByRole('button', { name: /^Review and confirm/ });
  const confirm = panel.getByRole('button', { name: /^Confirm: / });
  await tabTo(page, review);
  await page.keyboard.press('Enter');
  // the statement takes the focus, so what will change is read before it is confirmed
  await expect(page.getByTestId('create-trade-statement')).toBeFocused();
  await tabTo(page, confirm);
  await page.keyboard.press('Enter');
  const refusal = page.locator('main [data-refusal]').first();
  await expect(refusal).toBeVisible();
  await expect(refusal.getByTestId('support-reference')).not.toBeEmpty();
  // what was typed is kept, and the same keys send it again
  await expect(page.getByLabel('New trade code')).toHaveValue('ROOFING');
  await axe(page);

  refuse = false;
  await tabTo(page, review);
  await page.keyboard.press('Enter');
  await tabTo(page, confirm);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('outcome')).toContainText('The trade was created');
  await expect(page.locator('[data-trade="ROOFING"]')).toBeVisible();
  expect(trades.violations).toEqual([]);
});

test('a page that cannot be drawn, and an address that is no page', async ({ page }) => {
  expectConsoleErrors(/./);
  const stubs = await stub(page, ADMIN_ME);
  stubs.handler = (request) =>
    request.path === '/api/v1/manage/markets'
      ? { status: 200, body: { data: { markets: [null] }, meta: {} } }
      : undefined;
  await page.goto('/manage/markets');
  await signInWithEmailCode(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Something went wrong' })).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'Something went wrong' })).toBeVisible();
  await expectKeyboard(page);
  await expectReflow(page);
  await axe(page);
  // trying again draws the page once the answer is right
  stubs.handler = new GeographyStub().handler;
  await page.getByRole('button', { name: 'Try again' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Markets' })).toBeVisible();

  await page.goto('/manage/no-such-page');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expectKeyboard(page);
  await expectReflow(page);
  await axe(page);
});

test('the layout itself cannot be drawn: the last page says so, without the app around it', async ({
  page,
}) => {
  expectConsoleErrors(/./);
  await stub(page, ADMIN_ME);
  await page.goto('/manage');
  await breakTheLayout(page);
  await signInWithEmailCode(page);
  await expect(page.getByText('Fixora management could not be shown. Try again.')).toBeVisible();
  await expect(page.getByRole('navigation')).toHaveCount(0);
  await axe(page);
});
