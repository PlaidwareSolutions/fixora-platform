import type { Page } from '@playwright/test';

import { PHONE, axe, keyboard, structural } from '../harness/a11y-baseline.js';
import {
  FIXTURE_SESSION_KEY,
  createHouseholdFor,
  createPropertyFor,
  ensureFixtureZone,
  expect,
  mintPrincipal,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * The Account page and the appearance of the device (founder's mobile design), on the real server.
 */
const LIGHT_SURFACE = 'rgb(250, 249, 245)';
const DARK_SURFACE = 'rgb(16, 32, 30)';

async function signIn(page: Page, principal: TestPrincipal): Promise<void> {
  await page.goto('/health');
  await page.evaluate(
    ([key, token]) => {
      sessionStorage.setItem(key, token);
    },
    [FIXTURE_SESSION_KEY, principal.token] as const,
  );
}
const surface = (page: Page): Promise<string> =>
  page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);

let owner: TestPrincipal;
let householdId = '';

test.beforeAll(async () => {
  await ensureFixtureZone();
  owner = await mintPrincipal('homeowner');
  householdId = await createHouseholdFor(owner);
  await createPropertyFor(owner, householdId);
  await createPropertyFor(owner, householdId);
});

test('every row opens its real page, and signing out ends the session', async ({ page }) => {
  await signIn(page, owner);
  const main = page.locator('main');
  for (const [name, url] of [
    ['Home passport', /\/property\?property=/],
    ['My homes', /\/property$/],
    ['Add another home', /\/property\/onboard$/],
    ['Household', new RegExp(`/households/${householdId}$`)],
    ['Notification choices', /\/account\/preferences$/],
    ['Passkeys', /\/account\/passkeys$/],
    ['Privacy', /\/account\/privacy$/],
    ['Maintenance', /\/maintenance$/],
    ['Support', /\/support$/],
  ] as const) {
    await page.goto('/account');
    await main.getByRole('link', { name }).click();
    await expect(page, name).toHaveURL(url);
    await expect(main.getByRole('heading', { level: 1 })).toBeVisible();
  }
  await page.goto('/account');
  await expect(main.getByRole('link', { name: 'My homes' })).toContainText('2');
  await expect(main.getByRole('link', { name: 'Household' })).toContainText('owner');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/account');
  await expect(page).toHaveURL(/\/$|\/sign-in$/);
});

test('the appearance follows the device until one is chosen; the choice is in the first frame after a reload', async ({
  page,
}) => {
  const refused: string[] = [];
  page.on('console', (message) => {
    if (/content security policy/i.test(message.text())) refused.push(message.text());
  });
  await page.emulateMedia({ colorScheme: 'dark' });
  await signIn(page, owner);
  await page.goto('/account');
  const choice = (name: string) => page.getByRole('radio', { name });
  await expect(choice('System')).toBeChecked();
  expect(await surface(page)).toBe(DARK_SURFACE);

  await choice('Light').check();
  expect(await surface(page)).toBe(LIGHT_SURFACE);
  // the server draws the page in it: the HTML itself carries it, before any script runs
  const answer = await page.reload();
  expect(await answer?.text()).toMatch(/<html[^>]* data-theme="light"/);
  await expect(choice('Light')).toBeChecked();
  expect(await surface(page)).toBe(LIGHT_SURFACE);

  // and the other way round, on every page, signed in or not
  await choice('Dark').check();
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/support');
  expect(await surface(page)).toBe(DARK_SURFACE);
  await page.goto('/account');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/$/);
  expect(await surface(page)).toBe(DARK_SURFACE);

  await signIn(page, owner);
  await page.goto('/account');
  await choice('System').check();
  expect(await surface(page)).toBe(LIGHT_SURFACE);
  expect((await page.context().cookies()).filter((one) => one.name.includes('theme'))).toEqual([]);
  expect(refused).toEqual([]);
});

test('on a phone the header is the logo, the bell and the person; what left it is on the Account page', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, owner);
  await page.goto('/account');
  await expect(page.getByTestId('account-passport')).toBeVisible();
  const hidden = await page
    .locator('header nav a')
    .evaluateAll((links) =>
      links
        .filter((link) => link.getClientRects().length === 0)
        .map((link) => link.getAttribute('href')),
    );
  expect(hidden.length).toBeGreaterThan(1);
  const rows = await page
    .locator('main a')
    .evaluateAll((links) => links.map((link) => link.getAttribute('href')));
  expect(rows).toEqual(expect.arrayContaining(hidden));
  await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(1);

  await page.goto('/support');
  await expect(page.getByTestId('notifications-link')).toBeVisible();
  await page.getByRole('link', { name: 'Open account' }).click();
  await expect(page).toHaveURL(/\/account$/);
});

for (const chosen of ['Light', 'Dark'] as const) {
  test(`the Account page is accessible on a small phone, ${chosen} chosen against the device`, async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    await page.emulateMedia({ colorScheme: chosen === 'Light' ? 'dark' : 'light' });
    await signIn(page, owner);
    await page.goto('/account');
    await page.getByRole('radio', { name: chosen }).check();
    await expect(page.getByTestId('account-passport')).toBeVisible();
    expect(await axe(page)).toEqual([]);
    expect(await structural(page, true)).toEqual([]);
    expect(await keyboard(page)).toEqual([]);
    await page.goto('/home');
    await expect(page.getByTestId('passport-card')).toContainText('saved');
    expect(await axe(page)).toEqual([]);
  });
}
