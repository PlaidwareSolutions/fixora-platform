import { IDP_WEB_ORIGIN } from '../harness/index.js';
import { expect, test } from '../harness/idp-fixtures.js';

/**
 * FIX-ID-006 Part A: the Account / Privacy screen reached by clicking. Consent toggles with their
 * history (AC-01), the deletion request behind a recent sign-in with a cancel (AC-02, AC-03), and
 * closing the account behind the same step-up (AC-02). Wording is the governed placeholder (AC-11).
 */
test.use({ baseURL: IDP_WEB_ORIGIN });

const PASSWORD = 'correct horse battery staple 99';
const EMAIL = 'privacy@example.test';

test('AC-01, AC-02, AC-03, AC-10, AC-11: consents, a deletion request with step-up and cancel, then closure', async ({
  page,
  idp,
  checkAccessibility,
}) => {
  idp.seed(EMAIL, { password: PASSWORD, verified: true });
  await page.goto('/');
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.getByLabel('Email').nth(1).fill(EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in with password' }).click();
  await page.getByRole('button', { name: 'Accept and continue' }).click();
  await page.getByRole('button', { name: 'Create my household' }).click();
  await expect(page).toHaveURL(/\/home$/);

  await page.getByRole('link', { name: 'Privacy' }).click();
  await expect(page.getByRole('heading', { name: 'Privacy', level: 1 })).toBeVisible();
  await expect(page.getByTestId('not-for-release').first()).toHaveText('(Placeholder)');
  for (const type of [
    'media_capture',
    'audio_narration',
    'ai_training_evaluation',
    'marketing',
    'waitlist',
  ]) {
    await expect(page.getByTestId(`consent-state-${type}`)).toHaveText('Not given');
  }
  await checkAccessibility();

  // AC-01: each consent changes on its own, and its history grows
  // (the record names the words it was given under: the history the server returns holds them)
  const recorded = page.waitForResponse(
    async (response) =>
      response.request().method() === 'GET' &&
      response.url().includes('/consents') &&
      (await response.text()).includes('privacy-placeholder-not-for-release/1'),
  );
  await page.getByRole('button', { name: 'Give Photos and video' }).click();
  await recorded;
  await expect(page.getByTestId('consent-state-media_capture')).toHaveText('Given');
  await expect(page.getByTestId('consent-state-marketing')).toHaveText('Not given');
  await page.getByRole('button', { name: 'Withdraw Photos and video' }).click();
  await expect(page.getByTestId('consent-state-media_capture')).toHaveText('Withdrawn');
  await page.getByText('History of Photos and video').click();
  await expect(page.getByRole('list', { name: 'History of Photos and video' })).toContainText(
    'Withdrawn on',
  );
  await expect(page.getByRole('list', { name: 'History of Photos and video' })).toContainText(
    'Given on',
  );

  // AC-02: a sign-in 20 minutes old: the server refuses and nothing is requested
  await idp.ageSignIn(EMAIL, 20);
  await page.getByRole('button', { name: 'Request deletion' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in again to continue' })).toBeVisible();
  await expect(page.getByTestId('deletion-state')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Confirm it is you' })).toBeVisible();
  await checkAccessibility();

  // signing in again in place, then the request goes through and can be cancelled (AC-03)
  await page.getByLabel('Email').first().fill(EMAIL);
  await page.locator('#reauth-password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in with password' }).click();
  await page.getByRole('button', { name: 'Request deletion' }).click();
  await expect(page.getByTestId('deletion-state')).toContainText('recorded');
  await page.getByRole('button', { name: 'Cancel the deletion request' }).click();
  await expect(page.getByTestId('deletion-state')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Request deletion' })).toBeVisible();

  // closure needs the same recent sign-in
  await idp.ageSignIn(EMAIL, 20);
  await page.getByRole('button', { name: 'Close my account' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in again to continue' })).toBeVisible();
  await page.getByLabel('Email').first().fill(EMAIL);
  await page.locator('#reauth-password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in with password' }).click();
  await page.getByRole('button', { name: 'Close my account' }).click();
  await expect(page.getByRole('heading', { name: 'Your account is closed' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Close my account' })).toHaveCount(0);
  // counsel round 14: closing opened a deletion request, shown with its cancel; cancelling keeps it closed
  await expect(page.getByTestId('deletion-state')).toContainText('Closing your account opened');
  await page.getByRole('button', { name: 'Cancel the deletion request' }).click();
  await expect(page.getByTestId('deletion-state')).toContainText('was cancelled');
  // HIGH review finding 2: no dead end, a closed holder can ask again
  await page.getByRole('button', { name: 'Request deletion' }).click();
  await expect(page.getByTestId('deletion-state')).toContainText('Closing your account opened');
  await expect(page.getByRole('heading', { name: 'Your account is closed' })).toBeVisible();
  await checkAccessibility();
});
