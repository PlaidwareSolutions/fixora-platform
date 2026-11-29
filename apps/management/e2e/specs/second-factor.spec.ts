import { type Page, expect } from '@playwright/test';

import {
  STAFF_ME,
  type Stubs,
  TOTP_CODE,
  TOTP_RECOVERY,
  TOTP_SECRET,
  axe,
  expectConsoleErrors,
  signInWithEmailCode,
  stub,
  test,
} from '../fixtures';

/**
 * FIX-MGMT-001 AC-1b and AC-1c in a real browser (the FIX-SEC-004 Part 3 screens, reused under
 * OD-W8-28): the gate learns the missing second factor from the staff read (D4), the administrator
 * enrols an authenticator or enters its code, and only then reaches the shell; a session past the
 * staff limit is signed out (FIX-SEC-004 D16); the staff form never creates a provider user; axe on
 * every state.
 *
 * The provider is the real SDK against a real-shaped stub of its documented endpoints, and the API
 * a stub that refuses every `/manage` call without a session JWT the provider issued after a TOTP
 * code. They prove this application, not the provider or the API: the API end is
 * `apps/api/src/mgmt-admission.integration.test.ts`; live proof is FIX-SEC-005's AC-14 (rule R-1).
 */

const REFUSED_STATUS = /Failed to load resource/;

/** Opens a deep link with the API requiring a second factor, then signs in. */
async function enter(page: Page, setup: (stubs: Stubs) => void = () => undefined): Promise<Stubs> {
  const stubs = await stub(page, STAFF_ME);
  stubs.requireSecondFactor = true;
  setup(stubs);
  await page.goto('/manage');
  await signInWithEmailCode(page);
  return stubs;
}

const heading = (page: Page, name: string | RegExp) => page.getByRole('heading', { name });
const home = (page: Page) => page.getByRole('heading', { name: 'Management', exact: true });
const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const codeField = (page: Page) => page.getByLabel('Six-digit code from your authenticator app');

test('AC-1b: one factor: the second-factor screen, never the shell', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const stubs = await enter(page);
  await expect(heading(page, 'A second sign-in step is required')).toBeVisible();
  await expect(heading(page, 'Set up an authenticator app')).toBeVisible();
  await expect(nav(page)).toHaveCount(0);
  await expect(home(page)).toHaveCount(0);
  // the context, then the one staff read that answered the missing factor; nothing else
  expect(stubs.apiRequests).toEqual(['GET /api/v1/me', 'GET /api/v1/manage/policies']);
  await axe(page);
});

test('AC-1b: enrol an authenticator, survive a wrong code, then reach the shell', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const stubs = await enter(page);
  await page.getByRole('button', { name: 'Set up an authenticator app' }).click();
  await expect(heading(page, 'Add Fixora to your authenticator app')).toBeVisible();
  await expect(page.getByTestId('second-factor-secret')).toHaveText(TOTP_SECRET);
  for (const code of TOTP_RECOVERY) {
    await expect(page.getByTestId('second-factor-recovery')).toContainText(code);
  }
  await axe(page);
  await codeField(page).fill('135791');
  await page.getByRole('button', { name: 'Confirm and continue' }).click();
  await expect(page.getByTestId('second-factor-error')).toContainText('That code was not accepted');
  await expect(codeField(page)).toHaveAttribute('aria-invalid', 'true');
  await expect(codeField(page)).toHaveValue('');
  await expect(nav(page)).toHaveCount(0);
  await codeField(page).fill(TOTP_CODE);
  await page.getByRole('button', { name: 'Confirm and continue' }).click();
  await expect(home(page)).toBeVisible();
  await expect(nav(page).getByText('Management home')).toBeVisible();
  await expect(page.getByText(TOTP_SECRET)).toHaveCount(0);
  expect(stubs.providerRequests).toContain('POST /totps');
  expect(stubs.providerRequests).toContain('POST /totps/authenticate');
  await axe(page);
});

test('AC-1b: an administrator with an authenticator enters its code by keyboard', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const stubs = await enter(page, (s) => {
    s.totpEnrolled = true;
  });
  await expect(heading(page, 'Enter the code from your authenticator app')).toBeVisible();
  await axe(page);
  await codeField(page).fill('000000');
  await codeField(page).press('Enter');
  await expect(page.getByTestId('second-factor-error')).toContainText('not accepted');
  await expect(nav(page)).toHaveCount(0);
  await codeField(page).fill(TOTP_CODE);
  await codeField(page).press('Enter');
  await expect(home(page)).toBeVisible();
  expect(stubs.providerRequests).not.toContain('POST /totps');
});

test('TOTP not enabled in the provider project: fails closed with a support path', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const stubs = await enter(page, (s) => {
    s.totpEnabled = false;
  });
  await page.getByRole('button', { name: 'Set up an authenticator app' }).click();
  await expect(page.getByTestId('second-factor-not-supported')).toContainText('not available yet');
  await expect(page.getByTestId('second-factor-support')).toBeVisible();
  expect(stubs.providerRequests).not.toContain('POST /totps/authenticate');
  await expect(nav(page)).toHaveCount(0);
  await axe(page);
});

test('AC-1c: a session past the staff limit is signed out, says why and starts a new session', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const stubs = await enter(page, (s) => {
    s.sessionTooOld = true;
  });
  await expect(page.locator('[data-state="staff_session_limit"]')).toContainText(
    'reached its 8-hour limit',
  );
  await expect(page.getByLabel('Work email')).toBeVisible();
  await expect(nav(page)).toHaveCount(0);
  await expect(home(page)).toHaveCount(0);
  expect(stubs.providerRequests).toContain('POST /sessions/revoke');
  await axe(page);
  // a new sign-in is a new session; the server accepts it
  stubs.sessionTooOld = false;
  stubs.requireSecondFactor = false;
  await signInWithEmailCode(page);
  await expect(home(page)).toBeVisible();
});

test('AC-1c: a session that reaches the limit while the shell is shown removes the shell', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const stubs = await enter(page, (s) => {
    s.requireSecondFactor = false;
  });
  await expect(home(page)).toBeVisible();
  stubs.sessionTooOld = true;
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.locator('[data-state="staff_session_limit"]')).toBeVisible();
  await expect(home(page)).toHaveCount(0);
  await expect(nav(page)).toHaveCount(0);
});

test('the staff form never creates a provider user and does not reveal an unknown address', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const stubs = await stub(page, STAFF_ME);
  stubs.unknownAddress = true;
  await page.goto('/manage');
  await page.getByLabel('Work email').fill('nobody@example.test');
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await expect(page.getByLabel('The code we emailed you')).toBeVisible();
  await page.getByLabel('The code we emailed you').fill('123456');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('alert').first()).toBeVisible();
  expect(stubs.providerRequests).toContain('POST /otps/email/send/primary');
  expect(stubs.providerRequests.some((r) => r.includes('login_or_create'))).toBe(false);
  expect(stubs.apiRequests).toEqual([]);
  await axe(page);
});
