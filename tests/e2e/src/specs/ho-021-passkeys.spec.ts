import { IDP_WEB_ORIGIN, api } from '../harness/index.js';
import { expect, test } from '../harness/idp-fixtures.js';

/**
 * FIX-HO-021 AC-06: passkey registration, sign-in and removal with a virtual authenticator, behind
 * the server's recent sign-in check. Reached by clicking.
 */
test.use({ baseURL: IDP_WEB_ORIGIN });

const PASSWORD = 'correct horse battery staple 99';
const EMAIL = 'keys@example.test';

test('AC-06, AC-10: a stale sign-in shows the step-up first, then a passkey is added, used to sign in and removed', async ({
  page,
  idp,
  authenticator,
  checkAccessibility,
}) => {
  await authenticator();
  idp.seed(EMAIL, { password: PASSWORD, verified: true });
  await page.goto('/');
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.getByLabel('Email').nth(1).fill(EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in with password' }).click();
  await page.getByRole('button', { name: 'Accept and continue' }).click();
  await page.getByRole('button', { name: 'Create my household' }).click();
  await expect(page).toHaveURL(/\/home$/);

  // reached by clicking
  await page.getByRole('link', { name: 'Passkeys' }).click();
  await expect(page.getByRole('heading', { name: 'Your passkeys' })).toBeVisible();
  await expect(page.getByTestId('no-passkeys')).toBeVisible();
  await checkAccessibility();

  // the sign-in is 20 minutes old: the server refuses and the step-up appears before anything changes
  await idp.ageSignIn(EMAIL, 20);
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in again to continue' })).toBeVisible();
  expect(idp.passkeyCount(EMAIL)).toBe(0);
  expect(idp.calls).not.toContain('passkey.add');
  await checkAccessibility();

  // signing in again (in place) makes the sign-in recent; asking once more works
  await page.getByLabel('Email').first().fill(EMAIL);
  await page.locator('#reauth-password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in with password' }).click();
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  await expect(page.getByText('The passkey was added.')).toBeVisible();
  expect(idp.passkeyCount(EMAIL)).toBe(1);
  await expect(page.getByRole('listitem').filter({ hasText: 'Passkey 1' })).toBeVisible();
  await checkAccessibility();

  // sign out, then sign in with the passkey
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page).toHaveURL(/\/home$/);

  // removal needs a recent sign-in too, and asks for a confirmation
  await page.getByRole('link', { name: 'Passkeys' }).click();
  await idp.ageSignIn(EMAIL, 30);
  await page.getByRole('button', { name: 'Remove Passkey 1' }).click();
  await page.getByRole('button', { name: 'Confirm remove Passkey 1' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in again to continue' })).toBeVisible();
  expect(idp.passkeyCount(EMAIL)).toBe(1);
});

test('AC-06: removing a passkey with a recent sign-in', async ({ page, idp, authenticator }) => {
  await authenticator();
  idp.seed(EMAIL, { password: PASSWORD, verified: true });
  await page.goto('/sign-in');
  await page.getByLabel('Email').nth(1).fill(EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in with password' }).click();
  await page.getByRole('button', { name: 'Accept and continue' }).click();
  await page.getByRole('button', { name: 'Create my household' }).click();
  await page.getByRole('link', { name: 'Passkeys' }).click();
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  await expect(page.getByText('The passkey was added.')).toBeVisible();
  await page.getByRole('button', { name: 'Remove Passkey 1' }).click();
  await page.getByRole('button', { name: 'Keep it' }).click();
  expect(idp.passkeyCount(EMAIL)).toBe(1);
  await page.getByRole('button', { name: 'Remove Passkey 1' }).click();
  await page.getByRole('button', { name: 'Confirm remove Passkey 1' }).click();
  await expect(page.getByText('The passkey was removed.')).toBeVisible();
  expect(idp.passkeyCount(EMAIL)).toBe(0);
});

test('D8: a browser without passkey support shows no passkey control and nothing else changes', async ({
  page,
  idp,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'PublicKeyCredential', { value: undefined });
  });
  idp.seed(EMAIL, { password: PASSWORD, verified: true });
  await page.goto('/sign-in');
  await expect(page.getByRole('button', { name: 'Sign in with a passkey' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sign in with password' })).toBeVisible();
});

test('B1: an account whose address is not proven cannot reach passkey management, in the screen or at the server', async ({
  page,
  idp,
  authenticator,
}) => {
  await authenticator();
  idp.seed(EMAIL, { password: PASSWORD, verified: false });
  await page.goto('/sign-in');
  await page.getByLabel('Email').nth(1).fill(EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in with password' }).click();
  await page.getByRole('button', { name: 'Accept and continue' }).click();
  await expect(page).toHaveURL(/\/account\/pending$/);
  // no navigation entry offers passkeys while pending
  await expect(page.getByRole('link', { name: 'Passkeys' })).toHaveCount(0);
  // the screen, reached by its address, refuses and offers no add control
  await page.goto('/account/passkeys');
  await expect(
    page.getByRole('heading', { name: 'Passkeys come after your email is confirmed' }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add a passkey' })).toHaveCount(0);
  expect(idp.passkeyCount(EMAIL)).toBe(0);
  // the server refuses the recent sign-in check for the same account
  const principal = idp.principalOf(EMAIL);
  expect(principal).toBeDefined();
  if (principal !== undefined) {
    const answer = await api(principal, 'GET', '/me/recent-sign-in');
    expect(answer.status).toBe(422);
    expect(JSON.stringify(answer.body)).toContain('IDENTITY_ACCOUNT_RESTRICTED');
  }
});
