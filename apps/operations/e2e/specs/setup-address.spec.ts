import { type Locator, type Page, expect } from '@playwright/test';

import { expectAccessible, expectReflow } from '../baseline-checks';
import { CredentialStub, ONBOARDING_ME, contractorId } from '../credential-stub';
import {
  DISCONNECTED,
  type MeAnswer,
  expectConsoleErrors,
  recordBrowserRequests,
  signInWithEmailCode,
  stub,
  test,
} from '../fixtures';
import { PaymentStub, meWith } from '../payment-stub';

/**
 * A new setup address for a company that has its account (G-COM-002-11 a), on the company's page, in a
 * real browser against stubs. Rule R-1: no provider.
 */
const COMPANY = contractorId(1);
const PAGE = `/ops/credentials/companies/${COMPANY}`;
const PATH = `/api/v1/manage/payees/${COMPANY}/onboarding-address`;
const ADDRESS = 'https://setup.example.test/s/ONE-TIME-SECRET';
const SECOND = 'https://setup.example.test/s/ONE-TIME-OTHER';
const REASON = 'The company lost the address';
const REFUSED = /Failed to load resource/;
const { permissions } = (ONBOARDING_ME.body as { data: { permissions: string[] } }).data;
const LEAD = meWith([...permissions, 'payee.onboard']);

const section = (page: Page): Locator => page.locator('[data-section="setup-address"]');
const address = (page: Page): Locator => page.getByTestId('setup-address');
const refusal = (page: Page): Locator => section(page).locator('[data-refusal]');
const confirmButton = (page: Page) => section(page).getByRole('button', { name: /^Confirm: / });

async function enter(
  page: Page,
  answers: string[],
  me: MeAnswer = LEAD,
): Promise<{ ps: PaymentStub; cs: CredentialStub }> {
  const ps = new PaymentStub();
  ps.setupAddresses = answers;
  const cs = new CredentialStub();
  const stubs = await stub(page, me);
  stubs.handler = (request) =>
    request.path.startsWith('/api/v1/manage/payees/') ? ps.handler(request) : cs.handler(request);
  await page.goto(PAGE);
  await signInWithEmailCode(page);
  await expect(page.getByTestId('company-name')).toBeVisible();
  return { ps, cs };
}

async function press(page: Page): Promise<void> {
  await section(page).getByLabel('Reason (required)').fill(REASON);
  await section(page).getByRole('button', { name: 'Review and confirm' }).click();
  await confirmButton(page).click();
}

test('a new address: asked for with a reason, shown once and nowhere else', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const logs: string[] = [];
  page.on('console', (message) => logs.push(message.text()));
  const seen = recordBrowserRequests(page);
  const { ps } = await enter(page, [ADDRESS, SECOND]);
  await expect(section(page)).toContainText('only if the company has its account');
  await expect(section(page).getByRole('button', { name: 'Review and confirm' })).toBeDisabled();
  await section(page).getByLabel('Reason (required)').fill(REASON);
  await section(page).getByRole('button', { name: 'Review and confirm' }).click();
  const statement = page.getByTestId('new-setup-address-statement');
  await expect(statement).toContainText('It is shown once, on this page');
  await expect(statement).toContainText('An earlier address may still work until its own end');
  await expect(statement).toContainText('another staff member must');
  await expect(statement).toContainText('stay on this page until the answer is here');
  await expect(statement).toContainText('This moves no money');
  await expectAccessible(page, 'the confirmation');
  await confirmButton(page).click();
  await expect(address(page)).toHaveValue(ADDRESS);
  await expect(page.getByTestId('setup-address-panel')).toContainText('Dec 25, 2026, 5:00 AM CST');
  await expect(section(page).getByLabel('Reason (required)')).toHaveValue('');
  await expect(page.locator('a[href*="ONE-TIME"]')).toHaveCount(0);
  await expectAccessible(page, 'the address');
  await expectReflow(page);
  await page.getByRole('button', { name: 'Copy the address' }).click();
  await expect(page.getByText('Copied.')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(ADDRESS);

  // a read of the company again leaves it
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled();
  await expect(address(page)).toHaveValue(ADDRESS);
  const stored = await page.evaluate(() =>
    JSON.stringify([
      Object.entries(window.localStorage),
      Object.entries(window.sessionStorage),
      document.cookie,
      window.location.href,
      window.history.state,
    ]),
  );
  expect(stored).not.toContain('ONE-TIME');

  // a second press asks anew, and its address replaces the first
  await press(page);
  await expect(address(page)).toHaveValue(SECOND);
  await expect(address(page)).toHaveCount(1);
  await page.getByRole('button', { name: 'Done, I have the address' }).click();
  await expect(address(page)).toHaveCount(0);
  await expect(page.getByTestId('setup-address-away')).toBeFocused();
  expect(await page.content()).not.toContain('ONE-TIME');

  expect(logs.join('\n')).toContain('new_setup_address:ok');
  expect(logs.join('\n')).not.toMatch(/ONE-TIME|00000601|lost the address/);
  expect(seen.map((r) => r.url).join('\n')).not.toContain('ONE-TIME');
  expect(ps.requests.map((r) => [r.method, r.path, r.body, r.key])).toEqual([
    ['POST', PATH, { reason: REASON }, undefined],
    ['POST', PATH, { reason: REASON }, undefined],
  ]);
  expect(ps.violations).toEqual([]);
});

for (const [code, text] of [
  ['COMMERCE_PAYEE_SETUP_FINISHED', 'has finished its setup'],
  ['COMMERCE_PAYEE_PAYOUTS_NOT_HELD', 'waits for Fixora'],
  ['COMMERCE_PAYEE_NOT_ONBOARDED', 'has no account'],
  ['COMMERCE_PAYEE_ONBOARDING_HELD', 'open item'],
  ['COMMERCE_PAYEE_SETUP_ADDRESS_UNAVAILABLE', 'gave no setup address'],
  ['COMMERCE_PAYEE_SETUP_ADDRESS_REFUSED', 'Trying again will not help'],
  ['AUTH_FORBIDDEN', 'you belong to this company'],
] as const) {
  test(`${code}: said in words, no address, and the reason is kept`, async ({ page }) => {
    expectConsoleErrors(REFUSED);
    const { ps } = await enter(page, [code]);
    await press(page);
    await expect(refusal(page)).toContainText(text);
    await expect(refusal(page)).not.toContainText('SERVER PROSE');
    await expect(address(page)).toHaveCount(0);
    await expect(section(page).getByLabel('Reason (required)')).toHaveValue(REASON);
    await expectAccessible(page, code);
    expect(ps.requests).toHaveLength(1);
    expect(ps.violations).toEqual([]);
  });
}

test('a lost answer: not sent again by itself, and the page says that another can be asked for', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED);
  const { ps } = await enter(page, [ADDRESS, SECOND]);
  ps.loseAnswers = 1;
  await press(page);
  await expect(refusal(page)).toContainText('may have been made');
  await expect(address(page)).toHaveCount(0);
  expect(ps.requests).toHaveLength(1);
  await press(page);
  await expect(address(page)).toHaveValue(SECOND);
  await expect(refusal(page)).toHaveCount(0);
});

test('an old sign-in: asked for once, the reason is kept, and an address shown before is gone', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED);
  const { ps } = await enter(page, [ADDRESS, SECOND]);
  await press(page);
  await expect(address(page)).toHaveValue(ADDRESS);
  ps.recentSignIn = false;
  await press(page);
  await expect(page.getByLabel('Work email')).toBeVisible();
  expect(await page.content()).not.toContain('ONE-TIME');
  ps.recentSignIn = true;
  await signInWithEmailCode(page);
  await expect(section(page).getByLabel('Reason (required)')).toHaveValue(REASON);
  await expect(address(page)).toHaveCount(0);
  await press(page);
  await expect(address(page)).toHaveValue(SECOND);
});

test('a session without its second factor is sent to it, and sees no address', async ({ page }) => {
  expectConsoleErrors(REFUSED);
  const { ps } = await enter(page, [ADDRESS]);
  ps.failAll = {
    match: /onboarding-address/,
    answer: {
      status: 401,
      body: {
        error: {
          code: 'AUTH_MULTI_FACTOR_REQUIRED',
          message: 'SERVER PROSE',
          retryable: false,
          details: {},
        },
      },
    },
  };
  await press(page);
  await expect(section(page).getByRole('button', { name: 'Enter the code' })).toBeVisible();
  await expect(address(page)).toHaveCount(0);
});

test('without the key the panel is not there', async ({ page }) => {
  await enter(page, [], ONBOARDING_ME);
  await expect(section(page)).toHaveCount(0);
});

test('leaving the page takes the address away; offline the action is off and the reason is kept', async ({
  page,
  context,
}) => {
  expectConsoleErrors(DISCONNECTED);
  await enter(page, [ADDRESS]);
  await press(page);
  await expect(address(page)).toHaveValue(ADDRESS);
  await page.getByRole('link', { name: 'Back to the queue' }).click();
  await expect(page.getByTestId('company-name')).toHaveCount(0);
  await page.goBack();
  await expect(page.getByTestId('company-name')).toBeVisible();
  await expect(address(page)).toHaveCount(0);

  await section(page).getByLabel('Reason (required)').fill(REASON);
  await context.setOffline(true);
  await expect(page.getByTestId('offline')).toBeVisible();
  await expect(section(page).getByRole('button', { name: 'Review and confirm' })).toBeDisabled();
  await context.setOffline(false);
  await expect(section(page).getByRole('button', { name: 'Review and confirm' })).toBeEnabled();
  await expect(section(page).getByLabel('Reason (required)')).toHaveValue(REASON);
});
