import type { Page } from '@playwright/test';

import { withoutRandomIds } from '@fixora/test-utils/leak-check';

import { errorAssociation } from '../harness/a11y-baseline.js';
import { IDP_WEB_ORIGIN, rowsByCorrelation, serverLogs } from '../harness/index.js';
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

/** Step one of the email-first sign-up: the address; the code step follows. */
async function submitSignUp(page: Page, email: string): Promise<void> {
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Email me a code' }).click();
}

/** Steps two and three: the code, then the password. */
async function confirmCode(page: Page, code: string): Promise<void> {
  await page.getByLabel('The code we emailed you').fill(code);
  await page.getByRole('button', { name: 'Continue' }).click();
}

async function choosePassword(page: Page, password: string): Promise<void> {
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
}

async function passwordSignIn(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/');
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.getByLabel('Email').nth(1).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in with password' }).click();
}

test('AC-01, AC-02, AC-10: sign-up is email first (code, then password), the account becomes active through the Identity operation and reaches household entry', async ({
  page,
  idp,
  checkAccessibility,
}) => {
  await openSignUp(page);
  await checkAccessibility();
  await submitSignUp(page, EMAIL);
  // AC-01: a check-your-email state, never a signed-in screen; no password exists yet
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  await expect(page.getByTestId('sent-to')).toHaveText(EMAIL);
  await expect(page.getByLabel('Password', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  await checkAccessibility();
  expect(idp.isVerified(EMAIL)).toBe(false);
  expect(idp.hasPassword(EMAIL)).toBe(false);

  // a wrong code is a stable error and keeps the person here, still without a password
  await confirmCode(page, '000000');
  await expect(page.locator('section.state[role="alert"]')).toContainText('That code is not right');
  expect(idp.hasPassword(EMAIL)).toBe(false);
  await checkAccessibility();

  const correlations: string[] = [];
  page.on('response', (response) => {
    const id = response.headers()['x-correlation-id'];
    if (response.url().includes('/api/v1/') && id !== undefined) correlations.push(id);
  });
  await confirmCode(page, idp.lastCode(EMAIL));
  // the address is proven before any password is chosen (code before password)
  await expect(page.getByRole('heading', { name: 'Choose a password' })).toBeVisible();
  expect(idp.isVerified(EMAIL)).toBe(true);
  expect(idp.hasPassword(EMAIL)).toBe(false);
  await checkAccessibility();

  // the provider's reason for a weak password, beside the field
  await choosePassword(page, 'tiny');
  await expect(page.getByRole('alert').filter({ hasText: 'at least 12 characters' })).toBeVisible();
  await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute(
    'aria-invalid',
    'true',
  );
  await expect(page.getByLabel('Password', { exact: true })).not.toHaveAttribute('minlength', /.*/);
  expect(idp.hasPassword(EMAIL)).toBe(false);
  await checkAccessibility();

  await choosePassword(page, PASSWORD);
  // AC-02: the API verified the account on the next request as the system actor
  await expect(page.getByRole('heading', { name: 'Terms of service' })).toBeVisible();
  expect(idp.hasPassword(EMAIL)).toBe(true);
  await page.getByRole('button', { name: 'Accept and continue' }).click();
  await page.getByRole('button', { name: 'Create my household' }).click();
  await expect(page).toHaveURL(/\/home$/);
  const rows = await Promise.all(correlations.map((id) => rowsByCorrelation(id)));
  const audit = rows.flatMap((row) => row.audit);
  const verified = audit.find((entry) => entry.action.toLowerCase().includes('verify'));
  expect(verified, 'VerifyUser was audited').toBeDefined();
  expect(verified?.actor_type).toBe('system');
  // the actor row is the registry entry `identity.email-verification` (apps/api email-verification suite)
  expect(verified?.actor_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(audit.some((entry) => entry.action.toLowerCase().includes('role'))).toBe(true);

  // and the new password signs in
  await page.getByRole('button', { name: 'Sign out' }).click();
  await passwordSignIn(page, EMAIL, PASSWORD);
  await expect(page).toHaveURL(/\/home$/);
});

test('AC-01, M-2: a known and a new address see the same screens, and a weak password is refused the same way for both', async ({
  page,
  idp,
}) => {
  idp.seed('known@example.test', { password: PASSWORD, verified: true });
  const checks: string[] = [];
  const weak: string[] = [];
  for (const email of ['known@example.test', 'brand-new@example.test']) {
    await openSignUp(page);
    await submitSignUp(page, email);
    await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
    checks.push((await page.locator('main').innerText()).replace(email, 'X'));
    expect(idp.codesSentTo(email)).toBe(1);
    await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
    await confirmCode(page, idp.lastCode(email));
    await expect(page.getByRole('heading', { name: 'Choose a password' })).toBeVisible();
    await choosePassword(page, 'tiny');
    await expect(page.getByRole('alert').filter({ hasText: 'at least 12' })).toBeVisible();
    weak.push(await page.getByRole('alert').filter({ hasText: 'at least 12' }).innerText());
    await page.getByRole('button', { name: 'Sign out' }).click();
  }
  expect(checks[0]).toBe(checks[1]);
  expect(weak[0]).toBe(weak[1]);
});

test('AC-01 failures: a setting that is off fails closed, an outage and the wait state are stable, and nothing is half-created', async ({
  page,
  idp,
  checkAccessibility,
}) => {
  await openSignUp(page);
  idp.down = true;
  await submitSignUp(page, 'down@example.test');
  await expect(page.getByText('Sign-in is temporarily unavailable')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Contact support' }).first()).toBeVisible();
  idp.down = false;

  // "Manage user data" off: the code is accepted, setting the password fails closed
  idp.manageUserData = false;
  await submitSignUp(page, 'closed@example.test');
  await confirmCode(page, idp.lastCode('closed@example.test'));
  await choosePassword(page, PASSWORD);
  await expect(page.getByText('Sign-in is temporarily unavailable')).toBeVisible();
  expect(idp.hasPassword('closed@example.test')).toBe(false);
  await checkAccessibility();
  idp.manageUserData = true;

  // the code was accepted, so this person is signed in; a new sign-up starts signed out
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.goto('/sign-up');
  for (let i = 0; i < idp.sendLimit(); i += 1) {
    await submitSignUp(page, 'busy@example.test');
    await page.getByRole('button', { name: 'Use a different email' }).click();
  }
  await submitSignUp(page, 'busy@example.test');
  await expect(page.getByText('Too many attempts')).toBeVisible();
  await checkAccessibility();
});

test('AC-03, AC-04: an unverified password sign-in lands on pending; resend and sign-out work; a wrong password equals an unknown address', async ({
  page,
  idp,
  checkAccessibility,
}) => {
  idp.seed(EMAIL, { password: PASSWORD, verified: false });
  // AC-04: wrong password and unknown address look identical
  await passwordSignIn(page, EMAIL, 'wrong password entirely');
  const wrong = (await page.locator('section.state[role="alert"]').textContent()) ?? '';
  await page.getByLabel('Password', { exact: true }).fill('wrong password entirely');
  await page.getByLabel('Email').nth(1).fill('nobody@example.test');
  await page.getByRole('button', { name: 'Sign in with password' }).click();
  await expect(page.locator('section.state[role="alert"]')).toHaveText(wrong);

  await page.getByLabel('Email').nth(1).fill(EMAIL);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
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
  leaks,
}) => {
  idp.seed(EMAIL, { password: PASSWORD, verified: false });
  await passwordSignIn(page, EMAIL, PASSWORD);
  await page.getByRole('button', { name: 'Accept and continue' }).click();
  await expect(page).toHaveURL(/\/account\/pending$/);
  await page.getByRole('button', { name: 'Email me a code' }).click();
  const code = idp.lastCode(EMAIL);
  await page.getByLabel('The code we emailed you').fill(code);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Terms of service' })).toBeVisible();
  expect(idp.isVerified(EMAIL)).toBe(true);
  // AC-08: the code is nowhere in what the browser sent or wrote, nor in the server logs (a random
  // id can hold the same six digits by chance, so random ids are taken out first)
  const everything = `${leaks.all()}\n${await leaks.storage(page)}`;
  expect(withoutRandomIds(everything)).not.toContain(code);
  expect(withoutRandomIds(serverLogs())).not.toContain(code);
});

test('AC-04: a verified password account signs in and is taken on', async ({ page, idp }) => {
  idp.seed(EMAIL, { password: PASSWORD, verified: true });
  await passwordSignIn(page, EMAIL, PASSWORD);
  await expect(page.getByRole('heading', { name: 'Terms of service' })).toBeVisible();
});

test('AC-05, AC-08, AC-10: reset works end to end, answers alike for any address, strips the token and refuses a used or expired one', async ({
  page,
  idp,
  leaks,
  checkAccessibility,
}) => {
  idp.seed(EMAIL, { password: PASSWORD, verified: true });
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
  await expect(page.locator('section.state[role="alert"]')).toBeVisible();
  await page.getByLabel('Password', { exact: true }).fill(NEW_PASSWORD);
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

  // AC-08: the reset token appears in exactly one recorded URL (the navigation to the link, once per visit) and
  // nowhere else: no other URL, header, body, console line, referer, storage entry or server log
  const secondToken = idp.tokenOf(second);
  // (the first link was opened twice on purpose: once to use it, once to show it is spent)
  for (const [secret, navigations] of [
    [token, 2],
    [secondToken, 1],
  ] as const) {
    expect(leaks.urls.filter((url) => url.includes(secret))).toHaveLength(navigations);
    expect(leaks.headers.join('\n')).not.toContain(secret);
    expect(leaks.bodies.join('\n')).not.toContain(secret);
    expect(leaks.console.join('\n')).not.toContain(secret);
    expect(leaks.referers.join('\n')).not.toContain(secret);
    expect(await leaks.storage(page)).not.toContain(secret);
  }
  // the passwords and the codes sent along the way appear nowhere either
  const everything = `${leaks.all()}\n${await leaks.storage(page)}`;
  for (const secret of [PASSWORD, NEW_PASSWORD, 'yet another passphrase 77']) {
    expect(everything).not.toContain(secret);
  }
  const logs = serverLogs();
  for (const secret of [token, secondToken, PASSWORD, NEW_PASSWORD, 'yet another passphrase 77']) {
    expect(logs).not.toContain(secret);
  }
});

test('FIX-HO-020 A7, A8: an empty code or password is refused in words that belong to the field, and nothing is sent', async ({
  page,
  idp,
}) => {
  const refused = async (button: string, field: string, words: string): Promise<void> => {
    await page.getByRole('button', { name: button, exact: true }).click();
    await expect(page.getByTestId('field-error')).toHaveText(words);
    await expect(page.locator(field)).toBeFocused();
    expect(await errorAssociation(page)).toEqual([]);
  };
  await openSignUp(page);
  await submitSignUp(page, EMAIL);
  await refused('Continue', '#sign-up-code', 'Enter the code from the email.');
  // a new code starts again: the message of the empty field is gone
  await page.getByRole('button', { name: 'Send a new code' }).click();
  await expect(page.getByTestId('field-error')).toHaveCount(0);
  await expect(page.getByText('We sent a new code.')).toBeVisible();
  await confirmCode(page, idp.lastCode(EMAIL));
  await refused('Create account', '#sign-up-password', 'Enter a password.');
  // after a refused password the empty field says one thing, not two (review of #1058)
  await choosePassword(page, 'tiny');
  await expect(page.getByRole('alert').filter({ hasText: 'at least 12' })).toBeVisible();
  await refused('Create account', '#sign-up-password', 'Enter a password.');
  await expect(page.locator('main form [role="alert"]')).toHaveCount(1);
  expect(idp.hasPassword(EMAIL)).toBe(false);

  idp.seed('reset@example.test', { password: PASSWORD, verified: true });
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.goto('/forgot-password');
  await page.getByLabel('Email').fill('reset@example.test');
  await page.getByRole('button', { name: 'Email me a reset link' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  await page.goto(idp.lastResetLink('reset@example.test'));
  await refused('Set password', '#reset-password', 'Enter a password.');
  await page.getByLabel('New password').fill('tiny');
  await page.getByRole('button', { name: 'Set password' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'at least 12' })).toBeVisible();
  await refused('Set password', '#reset-password', 'Enter a password.');
  await expect(page.locator('main form [role="alert"]')).toHaveCount(1);
});

test('AC-05: the provider being down is a retryable state on reset', async ({ page, idp }) => {
  await page.goto('/forgot-password');
  idp.down = true;
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByRole('button', { name: 'Email me a reset link' }).click();
  await expect(page.getByText('Sign-in is temporarily unavailable')).toBeVisible();
});

test('AC-08: the sign-up flow leaves no password or code in the browser, the API log or the web log', async ({
  page,
  idp,
  leaks,
}) => {
  await openSignUp(page);
  await submitSignUp(page, EMAIL);
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  const code = idp.lastCode(EMAIL);
  await confirmCode(page, code);
  await choosePassword(page, PASSWORD);
  await expect(page.getByRole('heading', { name: 'Terms of service' })).toBeVisible();
  const everything = `${leaks.all()}\n${await leaks.storage(page)}`;
  expect(everything).not.toContain(PASSWORD);
  expect(withoutRandomIds(everything)).not.toContain(code);
  const logs = serverLogs();
  expect(logs).not.toContain(PASSWORD);
  expect(withoutRandomIds(logs)).not.toContain(code);
});

test('AC-08: a planted token is found by the browser capture (the URL search can fail)', async ({
  page,
  leaks,
}) => {
  // What this proves: the capture of requests would see a token in a URL, so its silence on the real
  // flows means something. The server-log search is best-effort: the logs are near-empty here
  // (startup output and request lines without query strings) and no planted secret reaches them, so
  // the log searches above are not claimed as proof of the logs' content.
  const planted = 'plantedTokenValue1234567890';
  await page.goto(`/health?token=${planted}`);
  expect(leaks.all()).toContain(planted);
});

test('a signed-in person who visits /sign-up is sent away (no code can be confirmed against their session)', async ({
  page,
  idp,
}) => {
  idp.seed(EMAIL, { password: PASSWORD, verified: true });
  await passwordSignIn(page, EMAIL, PASSWORD);
  await expect(page.getByRole('heading', { name: 'Terms of service' })).toBeVisible();
  await page.goto('/sign-up');
  await expect(page).not.toHaveURL(/\/sign-up$/);
  await expect(page.getByRole('heading', { name: 'Create an account' })).toHaveCount(0);
  expect(idp.calls).not.toContain('otp.send');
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
