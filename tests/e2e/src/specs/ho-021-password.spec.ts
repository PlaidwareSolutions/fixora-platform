import type { Page } from '@playwright/test';

import { IDP_WEB_ORIGIN, SIM_MIN_PASSWORD, rowsByCorrelation } from '../harness/index.js';
import { expect, test } from '../harness/idp-fixtures.js';

/**
 * FIX-HO-021: password sign-up, email verification, password reset and sign-in, through the real
 * adapter over an SDK stand-in, the real API pipeline (ADR-0014 verification step) and PostgreSQL.
 * Every route is reached by clicking. The stand-in proves our adapter and screens, not the vendor.
 */
test.use({ baseURL: IDP_WEB_ORIGIN });

const PASSWORD = 'correct horse battery staple 99';
const NEW_PASSWORD = 'another long passphrase 2026!';
const EMAIL = 'neighbor@example.test';

async function openSignUp(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Create an account with a password' }).click();
  await expect(page.getByRole('heading', { name: 'Create an account' })).toBeVisible();
}

async function submitSignUp(page: Page, email: string, password: string): Promise<void> {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
}

async function passwordSignIn(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.getByLabel('Email').nth(1).fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in with password' }).click();
}

test('AC-01, AC-02, AC-10: sign-up ends at check your email, the code verifies, the account becomes active through the Identity operation and reaches household entry', async ({
  page,
  idp,
  checkAccessibility,
}) => {
  await openSignUp(page);
  await checkAccessibility();
  await submitSignUp(page, EMAIL, PASSWORD);
  // AC-01: a check-your-email state, never a signed-in screen
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  await expect(page.getByTestId('sent-to')).toHaveText(EMAIL);
  await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  await checkAccessibility();
  expect(idp.isVerified(EMAIL)).toBe(false);
  expect(idp.principalOf(EMAIL)?.profile).toBe('homeowner-unverified');

  // a wrong code is a stable error and keeps the person here
  await page.getByLabel('The code we emailed you').fill('000000');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await checkAccessibility();

  const correlations: string[] = [];
  page.on('response', (response) => {
    const id = response.headers()['x-correlation-id'];
    if (response.url().includes('/api/v1/') && id !== undefined) correlations.push(id);
  });
  await page.getByLabel('The code we emailed you').fill(idp.lastCode(EMAIL));
  await page.getByRole('button', { name: 'Continue' }).click();
  // AC-02: the provider verified the address; the API verified the account on the next request
  await expect(page.getByRole('heading', { name: 'Terms of service' })).toBeVisible();
  await page.getByRole('button', { name: 'Accept and continue' }).click();
  await page.getByRole('button', { name: 'Create my household' }).click();
  await expect(page).toHaveURL(/\/home$/);
  expect(idp.isVerified(EMAIL)).toBe(true);
  const rows = await Promise.all(correlations.map((id) => rowsByCorrelation(id)));
  const audit = rows.flatMap((row) => row.audit);
  const verified = audit.find((entry) => entry.action.toLowerCase().includes('verify'));
  expect(verified, 'VerifyUser was audited').toBeDefined();
  expect(verified?.actor_type).toBe('system');
  // the actor row is the registry entry `identity.email-verification` (apps/api email-verification suite)
  expect(verified?.actor_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(audit.some((entry) => entry.action.toLowerCase().includes('role'))).toBe(true);
});

test('AC-01: a known address and a new address are answered the same way', async ({
  page,
  idp,
}) => {
  await idp.seed('known@example.test', { password: PASSWORD, verified: true });
  const seen: string[] = [];
  for (const email of ['known@example.test', 'brand-new@example.test']) {
    await openSignUp(page);
    await submitSignUp(page, email, PASSWORD);
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
    seen.push(await page.locator('main').innerText());
    expect(idp.codesSentTo(email)).toBe(1);
    // neither is signed in
    await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  }
  expect(seen[0]?.replace('known@example.test', 'X')).toBe(
    seen[1]?.replace('brand-new@example.test', 'X'),
  );
});

test('AC-01 failures: the provider reason for a weak password, a setting that is off, an outage and the wait state', async ({
  page,
  idp,
  checkAccessibility,
}) => {
  await openSignUp(page);
  await submitSignUp(page, 'weak@example.test', 'tiny');
  await expect(page.getByRole('alert').filter({ hasText: 'at least 12 characters' })).toBeVisible();
  await expect(page.getByLabel('Password')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Password')).not.toHaveAttribute('minlength', /.*/);
  await checkAccessibility();

  idp.manageUserData = false; // "Manage user data" off: fails closed, nothing half-created
  await submitSignUp(page, 'closed@example.test', PASSWORD);
  await expect(page.getByText('Sign-in is temporarily unavailable')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Contact support' }).first()).toBeVisible();
  expect(idp.isVerified('closed@example.test')).toBeUndefined();
  expect(idp.codesSentTo('closed@example.test')).toBe(0);
  idp.manageUserData = true;

  idp.down = true;
  await submitSignUp(page, 'down@example.test', PASSWORD);
  await expect(page.getByText('Sign-in is temporarily unavailable')).toBeVisible();
  idp.down = false;

  for (let i = 0; i < idp.sendLimit(); i += 1) {
    await submitSignUp(page, 'busy@example.test', PASSWORD);
    await page.getByRole('button', { name: 'Use a different email' }).click();
  }
  await submitSignUp(page, 'busy@example.test', PASSWORD);
  await expect(page.getByText('Too many attempts')).toBeVisible();
  await checkAccessibility();
});

test('AC-03, AC-04: an unverified password sign-in lands on pending; resend and sign-out work; a wrong password equals an unknown address', async ({
  page,
  idp,
  checkAccessibility,
}) => {
  await idp.seed(EMAIL, { password: PASSWORD, verified: false });
  // AC-04: wrong password and unknown address look identical
  await passwordSignIn(page, EMAIL, 'wrong password entirely');
  const wrong = await page.getByRole('alert').innerText();
  await page.getByLabel('Password').fill('wrong password entirely');
  await page.getByLabel('Email').nth(1).fill('nobody@example.test');
  await page.getByRole('button', { name: 'Sign in with password' }).click();
  await expect(page.getByRole('alert')).toHaveText(wrong);

  await page.getByLabel('Email').nth(1).fill(EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in with password' }).click();
  // a first sign-in registers the account (terms), which stays pending until the address is verified
  await page.getByRole('button', { name: 'Accept and continue' }).click();
  await expect(page).toHaveURL(/\/account\/pending$/);
  await expect(page.getByRole('heading', { name: 'Your account is almost ready' })).toBeVisible();
  await expect(page.getByTestId('pending-email')).toHaveText(EMAIL);
  await checkAccessibility();

  await page.getByRole('button', { name: 'Email me a code' }).click();
  await expect(page.getByLabel('The code we emailed you')).toBeVisible();
  await checkAccessibility();
  await page.getByRole('button', { name: 'Send a new code' }).click();
  await expect(page.getByText('We sent a new code.')).toBeVisible();
  expect(idp.codesSentTo(EMAIL)).toBe(2);
  // the provider's limit answers a resend asked too often
  for (let i = 0; i < idp.sendLimit(); i += 1) {
    await page.getByRole('button', { name: 'Send a new code' }).click();
  }
  await expect(page.getByText('Too many attempts')).toBeVisible();

  // sign-out is always available
  await page.getByRole('button', { name: 'Sign out' }).last().click();
  await expect(page).toHaveURL(/\/$/);
});

test('AC-02, AC-03: confirming the code on the pending screen moves the account on without signing in again', async ({
  page,
  idp,
}) => {
  await idp.seed(EMAIL, { password: PASSWORD, verified: false });
  await passwordSignIn(page, EMAIL, PASSWORD);
  await page.getByRole('button', { name: 'Accept and continue' }).click();
  await expect(page).toHaveURL(/\/account\/pending$/);
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await page.getByLabel('The code we emailed you').fill(idp.lastCode(EMAIL));
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Terms of service' })).toBeVisible();
  expect(idp.isVerified(EMAIL)).toBe(true);
});

test('AC-04: a verified password account signs in and is taken on', async ({ page, idp }) => {
  await idp.seed(EMAIL, { password: PASSWORD, verified: true });
  await passwordSignIn(page, EMAIL, PASSWORD);
  await expect(page.getByRole('heading', { name: 'Terms of service' })).toBeVisible();
});

test('AC-05, AC-08, AC-10: reset works end to end, answers alike for any address, strips the token and refuses a used or expired one', async ({
  page,
  idp,
  leaks,
  checkAccessibility,
}) => {
  await idp.seed(EMAIL, { password: PASSWORD, verified: true });
  await page.goto('/');
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
  await checkAccessibility();

  const answers: string[] = [];
  for (const email of [EMAIL, 'nobody@example.test']) {
    await page.getByLabel('Email').fill(email);
    await page.getByRole('button', { name: 'Email me a reset link' }).click();
    await expect(page.getByRole('status')).toBeVisible();
    answers.push(await page.getByRole('status').innerText());
    await page.getByRole('button', { name: 'Use a different email' }).click();
  }
  expect(answers[0]).toBe(answers[1]);
  expect(idp.resetsSentTo(EMAIL)).toBe(1);
  expect(idp.resetsSentTo('nobody@example.test')).toBe(0);

  const link = idp.lastResetLink(EMAIL);
  const token = idp.tokenOf(link);
  const response = await page.goto(link);
  // AC-08: the address is replaced at once; the response is never cached and sends no referrer
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  expect(page.url()).toBe(`${IDP_WEB_ORIGIN}/reset-password`);
  expect(page.url()).not.toContain(token);
  expect(response?.headers()['cache-control']).toBe('no-store');
  expect(response?.headers()['referrer-policy']).toBe('no-referrer');
  await checkAccessibility();

  // a weak new password keeps the token and shows the provider's reason
  await page.getByLabel('New password').fill('tiny');
  await page.getByRole('button', { name: 'Set password' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'at least 12 characters' })).toBeVisible();
  await page.getByLabel('New password').fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Set password' }).click();
  await expect(page.getByRole('heading', { name: 'Terms of service' })).toBeVisible();

  // the old password no longer works, the new one does (after signing out)
  await page.getByRole('button', { name: 'Sign out' }).click();
  await passwordSignIn(page, EMAIL, PASSWORD);
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByLabel('Password').fill(NEW_PASSWORD);
  await page.getByRole('button', { name: 'Sign in with password' }).click();
  await expect(page.getByRole('heading', { name: 'Terms of service' })).toBeVisible();

  // a used token cannot be used again
  await page.goto(link);
  await page.getByLabel('New password').fill('yet another passphrase 77');
  await page.getByRole('button', { name: 'Set password' }).click();
  await expect(page.getByRole('heading', { name: 'This link no longer works' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ask for a new link' })).toBeVisible();
  await checkAccessibility();

  // an expired token cannot be used either
  await page
    .getByRole('button', { name: 'Sign out' })
    .click()
    .catch(() => undefined);
  await page.goto('/forgot-password');
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByRole('button', { name: 'Email me a reset link' }).click();
  await expect(page.getByRole('status')).toBeVisible();
  const second = idp.lastResetLink(EMAIL);
  idp.expireReset(idp.tokenOf(second));
  await page.goto(second);
  await page.getByLabel('New password').fill('yet another passphrase 77');
  await page.getByRole('button', { name: 'Set password' }).click();
  await expect(page.getByRole('heading', { name: 'This link no longer works' })).toBeVisible();

  // a reload of the bare address (the token already removed) is the same stable state
  await page.goto('/reset-password');
  await expect(page.getByRole('heading', { name: 'This link no longer works' })).toBeVisible();

  // AC-08: no password, code or token in any request, header, body, console line or storage
  const everything = `${leaks.all()}\n${await leaks.storage(page)}`;
  for (const secret of [PASSWORD, NEW_PASSWORD, 'tiny']) {
    if (secret.length > 5) expect(everything).not.toContain(secret);
  }
  expect(leaks.referers.join('\n')).not.toContain(token);
  expect(leaks.referers.join('\n')).not.toContain(idp.tokenOf(second));
  expect(await leaks.storage(page)).not.toContain(token);
});

test('AC-05: the provider being down is a retryable state on reset', async ({ page, idp }) => {
  await page.goto('/forgot-password');
  idp.down = true;
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByRole('button', { name: 'Email me a reset link' }).click();
  await expect(page.getByText('Sign-in is temporarily unavailable')).toBeVisible();
});

test('AC-08: the sign-up flow leaves no password or code anywhere in the browser', async ({
  page,
  idp,
  leaks,
}) => {
  await openSignUp(page);
  await submitSignUp(page, EMAIL, PASSWORD);
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  const code = idp.lastCode(EMAIL);
  await page.getByLabel('The code we emailed you').fill(code);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Terms of service' })).toBeVisible();
  const everything = `${leaks.all()}\n${await leaks.storage(page)}`;
  expect(everything).not.toContain(PASSWORD);
  expect(everything).not.toContain(code);
  expect(SIM_MIN_PASSWORD).toBeGreaterThan(0);
});

test('AC-07, AC-09: the sign-in screen offers email code, password and passkey, and no Google or Apple', async ({
  page,
}) => {
  await page.goto('/sign-in');
  await expect(page.getByRole('button', { name: 'Email me a code' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in with password' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in with a passkey' })).toBeVisible();
  await expect(page.getByText(/Google|Apple/)).toHaveCount(0);
});
