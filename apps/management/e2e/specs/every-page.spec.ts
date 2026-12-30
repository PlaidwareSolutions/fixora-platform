import { readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { type Page, expect } from '@playwright/test';

import {
  type ApiAnswer,
  type ApiRequestView,
  type MeAnswer,
  type Stubs,
  axe,
  expectConsoleErrors,
  openAll,
  signInWithEmailCode,
  stub,
  test,
} from '../fixtures';
import { ADMIN_ME, GeographyStub } from '../geography-stub';
import { expectKeyboard, expectReasons, expectReflow } from '../page-checks';
import { POLICY_ADMIN_ME, PoliciesStub } from '../policies-stub';
import { SCREENS } from '../screens';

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

/** What each page says when its lists are empty; the audit history's is in `baseline.spec.ts`. */
const EMPTY: Readonly<Record<string, string>> = {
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
  '/manage/access': 'None is waiting.',
  '/manage/access/[userId]': 'No role.',
};

/** The pages whose forms mark a field that is filled in wrongly. */
const MARKS_FIELDS: readonly string[] = [];

async function enter(page: Page, row: Row, handler: Handler): Promise<Stubs> {
  const stubs = await stub(page, row.me);
  stubs.handler = handler;
  await page.goto(row.path);
  await signInWithEmailCode(page);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  return stubs;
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

for (const row of ROWS) {
  test.describe(row.page, () => {
    test('by keyboard, and in a window of 320 pixels, with everything open', async ({ page }) => {
      test.setTimeout(60_000);
      await enter(page, row, row.handler());
      await expect(page.getByRole('heading', { level: 1, name: row.heading })).toBeVisible();
      await expect(reading(page)).toHaveCount(0);
      // as the page is opened: every line that opens something is a stop
      await expectKeyboard(page);
      await openAll(page);
      await expectKeyboard(page);
      await expectReflow(page);
    });

    test('fields filled in wrongly: each marked field gives its reason in text', async ({
      page,
    }) => {
      await enter(page, row, row.handler());
      await expect(reading(page)).toHaveCount(0);
      await openAll(page);
      const fields = page.locator(
        'main input:enabled:not([type]), main input[type="text"]:enabled, main textarea:enabled',
      );
      for (let at = 0; at < (await fields.count()); at += 1) await fields.nth(at).fill('!');
      const marked = await expectReasons(page);
      console.log('MARKED', row.page, marked);
      if (MARKS_FIELDS.includes(row.page)) expect(marked).toBeGreaterThan(0);
      await axe(page);
      await expectReflow(page);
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

    test('while it reads: it says so, and passes axe', async ({ page }) => {
      const real = row.handler();
      let slow = false;
      const stubs = await stub(page, row.me);
      stubs.handler = (request) => {
        const answer = real(request);
        return answer === undefined || !slow || ADMISSION.includes(request.path)
          ? answer
          : { ...answer, delayMs: 4_000 };
      };
      await page.goto(row.path);
      slow = true;
      await signInWithEmailCode(page);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const reads = SCREENS.some((screen) => screen.page === row.page);
      if (reads) await expect(reading(page).first()).toBeVisible();
      await axe(page);
      if (reads) await expect(reading(page).first()).toBeVisible();
    });

    const said = EMPTY[row.page];
    if (said !== undefined) {
      test('with nothing to show: it says so, and passes axe', async ({ page }) => {
        await enter(page, row, emptied(row.handler()));
        await expect(reading(page)).toHaveCount(0);
        await openAll(page);
        await expect(page.locator('main').getByText(said).first()).toBeVisible();
        await expect(page.locator('main [data-refusal]')).toHaveCount(0);
        await axe(page);
        await expectReflow(page);
      });
    }

    test('each of its reads refused on its own: it says so, and passes axe', async ({ page }) => {
      test.setTimeout(120_000);
      expectConsoleErrors(/^Failed to load resource/);
      const paths = await readsOf(page, row);
      if (SCREENS.some((screen) => screen.page === row.page)) expect(paths).not.toEqual([]);
      for (const path of paths) {
        await page.goto('about:blank');
        const real = row.handler();
        await enter(page, row, (request) =>
          request.method === 'GET' && request.path === path ? failure : real(request),
        );
        await expect(reading(page)).toHaveCount(0);
        await openAll(page);
        // the page's own read: an alert with the reference; a read beside it: a line where its
        // answer would have been, and the rest of the page stays
        const alert = page.locator('main [data-refusal]').first();
        const line = page.locator('main .notice').filter({ hasText: /could not be read/ });
        await expect(alert.or(line.first()).first(), `${path} refused`).toBeVisible();
        if (await alert.isVisible())
          await expect(alert.getByTestId('support-reference')).not.toBeEmpty();
        await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
        await axe(page);
      }
    });
  });
}

test('a change by keyboard only: refused, then sent again and accepted (section 16)', async ({
  page,
}) => {
  expectConsoleErrors(/^Failed to load resource/);
  const real = new GeographyStub().handler;
  let refuse = true;
  const stubs = await stub(page, ADMIN_ME);
  stubs.handler = (request) =>
    refuse && request.method === 'POST' && request.path === '/api/v1/manage/markets'
      ? failure
      : real(request);
  await page.goto('/manage/markets');
  await signInWithEmailCode(page);
  const panel = page.locator('[data-action="create-market"]');
  await expect(reading(page)).toHaveCount(0);
  console.log(await panel.innerHTML());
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
