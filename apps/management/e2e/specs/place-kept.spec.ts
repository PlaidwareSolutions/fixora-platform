import { type Locator, type Page, expect } from '@playwright/test';

import { ACCESS_ME, AccessStub, PERSON_EMAIL } from '../access-stub';
import {
  type ApiAnswer,
  type ApiRequestView,
  FORBIDDEN_ME,
  type MeAnswer,
  type Stubs,
  TOTP_CODE,
  expectConsoleErrors,
  signInWithEmailCode,
  stub,
  test,
} from '../fixtures';
import { ADMIN_ME, GeographyStub } from '../geography-stub';
import {
  type LeftOut,
  READ_AGAIN,
  eachReadCounts,
  holdAll,
  holdKey,
  listen,
  pressHeld,
  quiet,
  readsOf,
} from '../place-checks';
import { POLICY_ADMIN_ME, PoliciesStub } from '../policies-stub';
import { SCREENS } from '../screens';

/**
 * Place kept, told once (FIX-MGMT-015, section 22 item 7): on every page that has "Refresh", and with
 * every other button that reads, the focus stays where it is or goes on to what took its place, and a
 * screen reader is told once. Then the steps of the sign-in. Rule R-1: stubs only.
 */
type Handler = (request: ApiRequestView) => ApiAnswer | undefined;

interface Row {
  readonly page: string;
  readonly path: string;
  readonly me: MeAnswer;
  readonly handler: () => Handler;
  /** The page's own read. */
  readonly read: RegExp;
}

/** With the policies list, whose read is the one the access check makes too. */
const ROWS: readonly Row[] = [
  {
    page: '/manage/policies',
    path: '/manage/policies',
    me: POLICY_ADMIN_ME,
    handler: () => new PoliciesStub().handler,
    read: /^\/api\/v1\/manage\/policies$/,
  },
  ...SCREENS.map((screen) =>
    screen.page === '/manage/access'
      ? // its "Refresh" is of the role changes that wait; the list of accounts has its own reads
        { ...screen, read: /^\/api\/v1\/manage\/role-change-requests$/ }
      : screen,
  ),
];

/** Pages with no "Refresh", and why. */
const NO_REFRESH: Readonly<Record<string, string>> = {
  '/manage/audit': 'its history is read again by "Show the history"',
};

/** What the access check reads: "Refresh" may ask that again, and its answer has its own words. */
const ACCESS = /^\/api\/v1\/(me|manage\/policies)$/;

/** Reads that "Refresh" leaves out, and why. */
const LEFT_OUT: Readonly<Record<string, readonly LeftOut[]>> = {
  '/manage/policies/[policyName]': [
    {
      match: /\/manage\/markets$/,
      why: 'only the names of the places; read again when that failed before',
    },
  ],
  '/manage/access': [
    {
      match: /\/manage\/users$/,
      why: 'the button is of the role changes; the list of accounts has its own reads and words',
    },
  ],
};

const NIL = '00000000-0000-4000-8000-000000000000';
const failure: ApiAnswer = {
  status: 503,
  body: {
    error: { code: 'DATABASE_UNAVAILABLE', message: 'SERVER PROSE', retryable: true, details: {} },
    meta: { request_id: NIL, correlation_id: NIL },
  },
};

/** The page's own read fails; the access check, which a page may ask again after that, does not. */
const failing =
  (read: RegExp, real: Handler): Handler =>
  (request) =>
    request.method === 'GET' && read.test(request.path) ? failure : real(request);

const refresh = (page: Page) => page.locator('main').getByRole('button', { name: /^Refresh\b/ });

async function enter(page: Page, path: string, me: MeAnswer, handler: Handler): Promise<Stubs> {
  const stubs = await stub(page, me);
  stubs.handler = handler;
  await page.goto(path);
  await signInWithEmailCode(page);
  await expect(page.getByRole('navigation').first()).toBeVisible();
  await expect(
    page.locator('main [role="status"]').filter({ hasText: /^(Reading|Checking)/ }),
  ).toHaveCount(0);
  await page.waitForLoadState('networkidle');
  return stubs;
}

test('the home has no Refresh: what it shows came with the access check', async ({ page }) => {
  await enter(page, '/manage', ADMIN_ME, new GeographyStub().handler);
  await expect(refresh(page)).toHaveCount(0);
});

for (const row of ROWS) {
  const why = NO_REFRESH[row.page];
  if (why !== undefined) {
    test(`${row.page}: no Refresh, because ${why}`, async ({ page }) => {
      await enter(page, row.path, row.me, row.handler());
      await expect(refresh(page)).toHaveCount(0);
    });
    continue;
  }

  test(`${row.page}: Refresh keeps its place and is told once`, async ({ page }) => {
    await enter(page, row.path, row.me, row.handler());
    const button = refresh(page);
    const { said } = await listen(page);

    await pressHeld(page, button);
    await expect(button).not.toHaveAttribute('aria-disabled');
    await expect.poll(said).toContain(READ_AGAIN);
    await quiet(page);
    expect(await said(), 'told once, and nothing else').toEqual([READ_AGAIN]);
    await expect(button).toBeFocused();

    // each press is told, not only the first
    await page.keyboard.press('Enter');
    await expect.poll(said).toEqual([READ_AGAIN, READ_AGAIN]);
    await quiet(page);
    expect(await said()).toHaveLength(2);
    await expect(button).toBeFocused();
  });

  test(`${row.page}: a person who has moved on during Refresh stays where they are`, async ({
    page,
  }) => {
    await enter(page, row.path, row.me, row.handler());
    const reads = await holdAll(page);
    await refresh(page).focus();
    await page.keyboard.press('Enter');
    await expect.poll(reads.asked).toBeGreaterThan(0);
    const elsewhere = page.getByRole('link', { name: /^Skip to/ });
    await elsewhere.focus();
    await reads.letGo();
    await expect(refresh(page)).not.toHaveAttribute('aria-disabled');
    await quiet(page);
    await expect(elsewhere).toBeFocused();
  });

  test(`${row.page}: a Refresh that fails says so, not that the page was read`, async ({
    page,
  }) => {
    expectConsoleErrors(/^Failed to load resource/);
    const stubs = await enter(page, row.path, row.me, row.handler());
    const { said } = await listen(page);
    stubs.handler = failing(row.read, row.handler());
    await refresh(page).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('main [data-refusal]').first()).toBeVisible();
    await expect(refresh(page)).not.toHaveAttribute('aria-disabled');
    await quiet(page);
    const words = await said();
    expect(words).not.toEqual([]);
    expect(words).not.toContain(READ_AGAIN);
    await expect(refresh(page)).toBeFocused();
  });

  // the policies list reads only what the access check reads too; the test above fails it
  if (row.page === '/manage/policies') continue;
  test(`${row.page}: each read that Refresh repeats counts, and what it leaves out has a reason`, async ({
    page,
  }) => {
    test.slow();
    expectConsoleErrors(/^Failed to load resource/);
    const reads = readsOf(page);
    await enter(page, row.path, row.me, row.handler());
    await eachReadCounts(page, refresh(page), reads.take(), LEFT_OUT[row.page] ?? [], ACCESS);
  });
}

/** Presses by keyboard and lets every read end. */
async function press(page: Page, control: Locator): Promise<void> {
  await control.focus();
  await page.keyboard.press('Enter');
  await page.waitForLoadState('networkidle');
  await quiet(page);
}

test('Find an account by email: keeps its place, and says how many match, none too', async ({
  page,
}) => {
  const as = new AccessStub();
  await enter(page, '/manage/access', ACCESS_ME, as.handler);
  const { said } = await listen(page);
  const find = page.getByRole('button', { name: /^Find(ing)?$/ });
  const lookups = () => as.requestsTo(/user-lookups\/email/).length;

  await page.getByLabel('Email address').fill('nobody@example.test');
  const reads = await holdAll(page);
  await find.focus();
  await page.keyboard.press('Enter');
  await expect(find).toHaveAttribute('aria-disabled', 'true');
  await expect(find).toBeFocused();
  await page.keyboard.press('Enter');
  await reads.letGo();
  await expect(page.getByTestId('no-account-help')).toBeVisible();
  await quiet(page);
  await expect(find).toBeFocused();
  expect(
    (await said()).filter((text) => text === 'No account found with this email.'),
  ).toHaveLength(1);
  expect(lookups(), 'one lookup for one search').toBe(1);

  await page.getByLabel('Email address').fill(PERSON_EMAIL);
  await press(page, find);
  await expect(find).toBeFocused();
  expect((await said()).filter((text) => text === '1 account found.')).toHaveLength(1);
  // the address itself is not read out
  expect((await said()).join(' ')).not.toContain('@');
});

test('a key that is held down is one press: Refresh, and Find an account by email', async ({
  page,
}) => {
  const as = new AccessStub();
  await enter(page, '/manage/access', ACCESS_ME, as.handler);
  const roles = () => as.requestsTo(/role-change-requests/).length;
  const lookups = () => as.requestsTo(/user-lookups\/email/).length;
  for (const key of ['Enter', 'Space'] as const) {
    const before = roles();
    await refresh(page).focus();
    await holdKey(page, key);
    expect(roles(), `${key} held`).toBe(before + 1);
  }
  // each lookup is recorded
  await page.getByLabel('Email address').fill(PERSON_EMAIL);
  await holdKey(page, 'Enter');
  expect(lookups(), 'held in the field').toBe(1);
  await page.getByLabel('Email address').fill(PERSON_EMAIL);
  await page.getByRole('button', { name: 'Find', exact: true }).focus();
  await holdKey(page, 'Enter');
  expect(lookups(), 'held on the button').toBe(2);
});

test('Show more accounts: keeps its place, and at the end the last line takes the focus', async ({
  page,
}) => {
  const as = new AccessStub();
  as.pageSize = 2;
  await enter(page, '/manage/access', ACCESS_ME, as.handler);
  const rows = page.getByTestId('user-list').locator('[data-user]');
  const more = page.getByRole('button', { name: 'Show more accounts' });
  await expect(rows).toHaveCount(2);
  await pressHeld(page, more);
  await expect(rows).toHaveCount(4);
  await expect(more).toBeFocused();
  await press(page, more);
  await expect(rows).toHaveCount(5);
  await expect(more).toHaveCount(0);
  await expect(page.locator('main :focus')).toHaveText(/^(Everything is shown|End of the list)\.$/);
});

const codeField = (page: Page) => page.getByLabel('The code we emailed you');
const appCode = (page: Page) => page.getByLabel('Six-digit code from your authenticator app');

test.describe('signing in by keyboard', () => {
  test('each step puts the person where it goes on: the code field, then the page', async ({
    page,
  }) => {
    const stubs = await stub(page, ADMIN_ME);
    stubs.handler = new GeographyStub().handler;
    await page.goto('/manage');
    const email = page.getByLabel('Work email');
    await expect(email).toBeVisible();
    // nobody has pressed anything yet, so nobody is moved
    await quiet(page);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await email.focus();
    await page.keyboard.type('staff@example.test');
    await page.keyboard.press('Enter');
    await expect(codeField(page)).toBeFocused();
    await page.keyboard.type('123456');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Management' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('main :focus')).toHaveCount(1);
  });

  test('an address without an account goes the same way, in the same words', async ({ page }) => {
    await stub(page, ADMIN_ME);
    const after = async (address: string) => {
      await page.goto('/manage');
      await page.getByLabel('Work email').fill(address);
      const { said } = await listen(page);
      await page.keyboard.press('Enter');
      await expect(codeField(page)).toBeFocused();
      await quiet(page);
      return { said: await said(), shown: await page.locator('main').innerText() };
    };
    const known = await after('staff@example.test');
    expect(await after('nobody@example.test')).toEqual(known);
  });

  test('the authenticator: its field, again after a refused code, and then the page', async ({
    page,
  }) => {
    expectConsoleErrors(/^Failed to load resource/);
    const stubs = await stub(page, ADMIN_ME);
    stubs.handler = new GeographyStub().handler;
    stubs.requireSecondFactor = true;
    stubs.totpEnrolled = true;
    await page.goto('/manage');
    await signInWithEmailCode(page);
    await expect(appCode(page)).toBeFocused();
    const { said } = await listen(page);
    await page.keyboard.type('000000');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('second-factor-error')).toBeVisible();
    await expect(appCode(page)).toBeFocused();
    // the field says it as it takes the focus, so no alert says it a second time
    await expect(appCode(page)).toHaveAccessibleDescription(/not accepted/);
    await quiet(page);
    expect((await said()).filter((text) => text.includes('not accepted'))).toEqual([]);
    await page.keyboard.type(TOTP_CODE);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Management' })).toBeFocused();
  });

  test('a key that is held down sends a code once', async ({ page }) => {
    expectConsoleErrors(/^Failed to load resource/);
    const stubs = await stub(page, ADMIN_ME);
    stubs.handler = new GeographyStub().handler;
    stubs.requireSecondFactor = true;
    stubs.totpEnrolled = true;
    await page.goto('/manage');
    const asked = (what: string) =>
      stubs.providerRequests.filter((request) => request.includes(what)).length;
    await page.getByLabel('Work email').fill('staff@example.test');
    await holdKey(page, 'Enter');
    await expect(codeField(page)).toBeFocused();
    const sent = [...stubs.providerRequests];
    expect(new Set(sent).size, 'one email').toBe(sent.length);
    const tries = () => asked('POST /otps/authenticate');
    stubs.codeFails = true;
    const triedBefore = tries();
    await codeField(page).fill('123456');
    await holdKey(page, 'Enter');
    await expect(page.locator('main p.error[role="alert"]').first()).toBeVisible();
    expect(tries(), 'one try of the emailed code').toBe(triedBefore + 1);
    stubs.codeFails = false;
    await codeField(page).fill('123456');
    await page.keyboard.press('Enter');
    await expect(appCode(page)).toBeFocused();
    const before = asked('POST /totps/authenticate');
    await page.keyboard.type('000000');
    await holdKey(page, 'Enter');
    await expect(page.getByTestId('second-factor-error')).toBeVisible();
    expect(asked('POST /totps/authenticate'), 'one try').toBe(before + 1);
  });

  test('no authenticator can be set up: whoever is led there hears it by the focus, others by an alert', async ({
    page,
  }) => {
    expectConsoleErrors(/^Failed to load resource/);
    const stubs = await stub(page, ADMIN_ME);
    stubs.handler = new GeographyStub().handler;
    stubs.requireSecondFactor = true;
    stubs.totpEnabled = false;
    await page.goto('/manage');
    await signInWithEmailCode(page);
    const start = page.getByRole('button', { name: 'Set up an authenticator app' });
    const answer = page.getByTestId('second-factor-not-supported');
    await start.focus();
    await page.keyboard.press('Enter');
    await expect(answer).toBeFocused();
    await expect(answer).toHaveAttribute('role', 'group');

    await page.reload();
    await expect(start).toBeVisible();
    const { said } = await listen(page);
    const reads = await holdAll(page, (url) => url.pathname.startsWith('/session'));
    await start.focus();
    await page.keyboard.press('Enter');
    await expect.poll(reads.asked).toBeGreaterThan(0);
    const elsewhere = page.getByRole('link', { name: /^Skip to/ });
    await elsewhere.focus();
    await reads.letGo();
    await expect(answer).toHaveAttribute('role', 'alert');
    await expect(elsewhere).toBeFocused();
    expect((await said()).filter((text) => text.includes('not available yet'))).toHaveLength(1);
  });

  test('no screen of it speaks of a placeholder that is not for release', async ({ page }) => {
    expectConsoleErrors(/^Failed to load resource/);
    const stubs = await stub(page, ADMIN_ME);
    stubs.handler = new GeographyStub().handler;
    stubs.requireSecondFactor = true;
    await page.goto('/manage');
    await signInWithEmailCode(page);
    await expect(page.getByTestId('second-factor-support')).toContainText(
      'Who to contact: the Fixora administrator of your team. (Placeholder)',
    );
    await expect(page.getByText(/not for release/i)).toHaveCount(0);

    await page.goto('about:blank');
    await stub(page, FORBIDDEN_ME);
    await page.goto('/manage');
    await signInWithEmailCode(page);
    await expect(page.getByText('You do not have access')).toBeVisible();
    await expect(page.getByText(/not for release/i)).toHaveCount(0);
  });
});
