import type { Page } from '@playwright/test';

import {
  FIXTURE_ADDRESS,
  FIXTURE_ZIPS,
  api,
  createHouseholdFor,
  ensureFixtureZone,
  expect,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * A choice that can go both ways, against the real API: the first press works but its answer is lost,
 * the choice is changed back on another device, and the same press comes again. The server answers a
 * known key with the old answer and does nothing, so the page must not say or show that it worked.
 */
test.beforeAll(async () => {
  await ensureFixtureZone();
});

/** The first answer arrives without its content; the server has done the work. */
async function loseFirstAnswer(page: Page, url: string): Promise<void> {
  let answers = 0;
  await page.route(url, async (route) => {
    if (['GET', 'OPTIONS'].includes(route.request().method())) return route.fallback();
    answers += 1;
    const response = await route.fetch();
    return answers === 1
      ? route.fulfill({ response, status: 200, body: '<html>' })
      : route.fulfill({ response });
  });
}

const consent = async (principal: TestPrincipal, type: string): Promise<string | undefined> => {
  const answer = await api<{ consents: { consent_type: string; status: string }[] }>(
    principal,
    'GET',
    '/me/consents',
  );
  return answer.body.data?.consents.find((row) => row.consent_type === type)?.status;
};

const grant = (principal: TestPrincipal, type: string) =>
  api(principal, 'POST', `/me/consents/${type}/grant`, {});

test('privacy page: withdrawing again after the consent was given again elsewhere really withdraws', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  await grant(principal, 'media_capture');
  await page.goto('/account/privacy');
  await loseFirstAnswer(page, '**/me/consents/media_capture/withdraw');
  const withdraw = page.getByRole('button', { name: 'Withdraw Photos and video' });
  await withdraw.click();
  await expect(page.locator('.state')).toBeVisible();
  expect(await consent(principal, 'media_capture')).toBe('WITHDRAWN');
  await grant(principal, 'media_capture');
  await withdraw.click();
  await expect(page.getByTestId('consent-state-media_capture')).toHaveText('Withdrawn');
  expect(await consent(principal, 'media_capture')).toBe('WITHDRAWN');
});

test('privacy page: a deletion request asked, cancelled and asked again is really recorded', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  await page.goto('/account/privacy');
  await loseFirstAnswer(page, '**/me/deletion-request*');
  await page.getByRole('button', { name: 'Request deletion' }).click();
  await expect(page.locator('.state')).toBeVisible();
  // another change on the page reads everything again, and the request is there
  await page.getByRole('button', { name: 'Give Photos and video' }).click();
  await expect(page.getByTestId('deletion-state')).toContainText('recorded');
  await page.getByRole('button', { name: 'Cancel the deletion request' }).click();
  await expect(page.getByTestId('deletion-state')).toHaveCount(0);
  await page.getByRole('button', { name: 'Request deletion' }).click();
  await expect(page.getByTestId('deletion-state')).toContainText('recorded');
});

test('waitlist page: withdrawing again after the consent was given again elsewhere really withdraws', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  await page.goto('/property/onboard');
  await page.getByLabel('Street address').fill(FIXTURE_ADDRESS.line1);
  await page.getByLabel('City').fill(FIXTURE_ADDRESS.city);
  await page.getByLabel('State (two letters)').fill(FIXTURE_ADDRESS.region_code);
  await page.getByLabel('ZIP code').fill(FIXTURE_ZIPS.uncovered);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Contact me when Fixora serves my area').check();
  await page.getByRole('button', { name: 'Join the waitlist' }).click();
  await expect(page.getByTestId('waitlist-joined')).toBeVisible();
  await page.goto('/waitlist');
  await loseFirstAnswer(page, '**/me/consents/waitlist/withdraw');
  await page.getByRole('button', { name: /Withdraw/ }).click();
  await expect(page.getByTestId('withdraw-step')).toContainText('could not confirm');
  expect(await consent(principal, 'waitlist')).toBe('WITHDRAWN');
  await grant(principal, 'waitlist');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('withdraw-step')).toHaveCount(0);
  await expect.poll(() => consent(principal, 'waitlist')).toBe('WITHDRAWN');
});

test('preferences page: a choice changed back elsewhere is really changed by the next press', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  await page.goto('/account/preferences');
  const choice = page
    .locator('[data-testid="preference-choice"][data-topic="service_updates"]')
    .first();
  const before = await choice.getAttribute('data-enabled');
  const channel = await choice.getAttribute('data-channel');
  const wanted = before !== 'true';
  const path = `/me/communication-preferences/${String(channel)}/service_updates`;
  const enabled = async (): Promise<boolean | undefined> => {
    const held = await api<{ choices: { channel: string; topic: string; enabled: boolean }[] }>(
      principal,
      'GET',
      '/me/communication-preferences',
    );
    return held.body.data?.choices.find(
      (row) => row.channel === channel && row.topic === 'service_updates',
    )?.enabled;
  };
  const press = async (): Promise<void> => {
    await choice.getByTestId('preference-toggle').click();
    await choice.getByTestId('preference-confirm-send').click();
  };
  await page.route(`**${path}`, async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    // the server did the work; no answer arrives
    await route.fetch();
    return route.abort('failed');
  });
  await press();
  await expect(choice.locator('.state')).toBeVisible();
  await page.unroute(`**${path}`);
  expect(await enabled()).toBe(wanted);
  expect((await api(principal, 'PUT', path, { enabled: !wanted })).status).toBe(200);
  expect(await enabled()).toBe(!wanted);
  await press();
  await expect(choice).toHaveAttribute('data-enabled', String(wanted));
  expect(await enabled()).toBe(wanted);
});
