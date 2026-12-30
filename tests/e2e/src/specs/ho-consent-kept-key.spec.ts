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

/** Gives or withdraws a consent as another device does, and makes sure that the server holds it. */
async function elsewhere(
  principal: TestPrincipal,
  verb: 'grant' | 'withdraw',
  type: string,
): Promise<void> {
  expect((await api(principal, 'POST', `/me/consents/${type}/${verb}`, {})).status).toBe(200);
  expect(await consent(principal, type)).toBe(verb === 'grant' ? 'GRANTED' : 'WITHDRAWN');
}

/**
 * The first try of the next press works, `meanwhile` happens on another device, and no answer comes:
 * the page tries again by itself with the same key and gets the old answer.
 */
async function changeBetweenTries(
  page: Page,
  url: string,
  meanwhile: () => Promise<void>,
): Promise<() => number> {
  let tries = 0;
  await page.route(url, async (route) => {
    if (['GET', 'OPTIONS'].includes(route.request().method())) return route.fallback();
    tries += 1;
    if (tries > 1) return route.fallback();
    expect((await route.fetch()).ok()).toBe(true);
    await meanwhile();
    return route.abort('failed');
  });
  return () => tries;
}

const NOT_CONFIRMED = 'We could not confirm this change. This page shows what Fixora holds now.';

async function toWaitlistOffer(page: Page): Promise<void> {
  await page.goto('/property/onboard');
  await page.getByLabel('Street address').fill(FIXTURE_ADDRESS.line1);
  await page.getByLabel('City').fill(FIXTURE_ADDRESS.city);
  await page.getByLabel('State (two letters)').fill(FIXTURE_ADDRESS.region_code);
  await page.getByLabel('ZIP code').fill(FIXTURE_ZIPS.uncovered);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Contact me when Fixora serves my area').check();
}

test('privacy page: withdrawing again after the consent was given again elsewhere really withdraws', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  await elsewhere(principal, 'grant', 'media_capture');
  await page.goto('/account/privacy');
  await loseFirstAnswer(page, '**/me/consents/media_capture/withdraw');
  const withdraw = page.getByRole('button', { name: 'Withdraw Photos and video' });
  const state = page.getByTestId('consent-state-media_capture');
  await withdraw.click();
  // no readable answer, but the state read afterwards says that it worked
  await expect(page.getByText('The consent was withdrawn.')).toBeVisible();
  await expect(state).toHaveText('Withdrawn');
  expect(await consent(principal, 'media_capture')).toBe('WITHDRAWN');
  await elsewhere(principal, 'grant', 'media_capture');
  // another change on the page reads everything again
  await page.getByRole('button', { name: 'Give Marketing messages' }).click();
  await expect(state).toHaveText('Given');
  await withdraw.click();
  await expect(state).toHaveText('Withdrawn');
  expect(await consent(principal, 'media_capture')).toBe('WITHDRAWN');
});

test('privacy page: a consent given again between two tries of one press is not said to be withdrawn', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  await elsewhere(principal, 'grant', 'media_capture');
  await page.goto('/account/privacy');
  const tries = await changeBetweenTries(page, '**/me/consents/media_capture/withdraw', () =>
    elsewhere(principal, 'grant', 'media_capture'),
  );
  await page.getByRole('button', { name: 'Withdraw Photos and video' }).click();
  await expect(page.getByText(NOT_CONFIRMED)).toBeVisible();
  await expect(page.getByTestId('consent-state-media_capture')).toHaveText('Given');
  await expect(page.getByText('The consent was withdrawn.')).toHaveCount(0);
  expect(tries()).toBe(2);
  expect(await consent(principal, 'media_capture')).toBe('GRANTED');
});

test('privacy page: a deletion request cancelled between two tries of one press is not said to be recorded', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  await page.goto('/account/privacy');
  const tries = await changeBetweenTries(page, '**/me/deletion-request', async () => {
    expect((await api(principal, 'POST', '/me/deletion-request/cancel', {})).status).toBe(200);
  });
  await page.getByRole('button', { name: 'Request deletion' }).click();
  await expect(page.getByText(NOT_CONFIRMED)).toBeVisible();
  await expect(page.getByText('Your deletion request is recorded.')).toHaveCount(0);
  await expect(page.getByTestId('deletion-state')).toHaveCount(0);
  expect(tries()).toBe(2);
  // the next press is a request of its own
  await page.getByRole('button', { name: 'Request deletion' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Your deletion request is recorded.' }),
  ).toBeVisible();
  await expect(page.getByTestId('deletion-state')).toContainText('recorded');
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
  // no readable answer, but the state read afterwards says that it is recorded
  await expect(
    page.getByRole('status').filter({ hasText: 'Your deletion request is recorded.' }),
  ).toBeVisible();
  await expect(page.getByTestId('deletion-state')).toContainText('recorded');
  await page.getByRole('button', { name: 'Cancel the deletion request' }).click();
  await expect(page.getByTestId('deletion-state')).toHaveCount(0);
  await page.getByRole('button', { name: 'Request deletion' }).click();
  await expect(page.getByTestId('deletion-state')).toContainText('recorded');
});

test('privacy page: an account that was closed without a readable answer is shown closed, with no failure', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  await page.goto('/account/privacy');
  await loseFirstAnswer(page, '**/me/close');
  await page.getByRole('button', { name: 'Close my account' }).click();
  await expect(page.getByRole('heading', { name: 'Your account is closed' })).toBeVisible();
  await expect(page.getByTestId('deletion-state')).toContainText('Closing your account opened');
  await expect(page.getByText(/taking too long|Try again|went wrong/)).toHaveCount(0);
  await expect(page.locator('main .state')).toHaveCount(0);
});

test('waitlist page: withdrawing again after the consent was given again elsewhere really withdraws', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  await toWaitlistOffer(page);
  await page.getByRole('button', { name: 'Join the waitlist' }).click();
  await expect(page.getByTestId('waitlist-joined')).toBeVisible();
  await page.goto('/waitlist');
  await loseFirstAnswer(page, '**/me/consents/waitlist/withdraw');
  await page.getByRole('button', { name: /Withdraw/ }).click();
  await expect(page.getByTestId('withdraw-step')).toContainText('could not confirm');
  expect(await consent(principal, 'waitlist')).toBe('WITHDRAWN');
  await elsewhere(principal, 'grant', 'waitlist');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('withdraw-step')).toHaveCount(0);
  await expect.poll(() => consent(principal, 'waitlist')).toBe('WITHDRAWN');
});

test('joining the waitlist: an entry left between two tries of one press is not said to be there', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  const entries = async (): Promise<readonly { waitlist_entry_id: string }[]> =>
    (await api<{ entries: { waitlist_entry_id: string }[] }>(principal, 'GET', '/waitlist-entries'))
      .body.data?.entries ?? [];
  await toWaitlistOffer(page);
  const tries = await changeBetweenTries(page, '**/api/v1/waitlist-entries', async () => {
    const [entry] = await entries();
    await api(principal, 'POST', `/waitlist-entries/${entry?.waitlist_entry_id ?? ''}/leave`, {});
    expect(await entries()).toEqual([]);
  });
  const join = page.getByRole('button', { name: 'Join the waitlist' });
  await join.click();
  await expect(page.getByTestId('join-unconfirmed')).toBeVisible();
  await expect(page.getByTestId('waitlist-joined')).toHaveCount(0);
  expect(tries()).toBe(2);
  expect(await entries()).toEqual([]);
  await checkAccessibility();
  await join.click();
  await expect(page.getByTestId('waitlist-joined')).toBeVisible();
  expect(await entries()).toHaveLength(1);
});

test('joining the waitlist: a consent withdrawn between two tries of one press is not given again', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  await toWaitlistOffer(page);
  await changeBetweenTries(page, '**/me/consents/waitlist/grant', () =>
    elsewhere(principal, 'withdraw', 'waitlist'),
  );
  await page.getByRole('button', { name: 'Join the waitlist' }).click();
  await expect(page.getByTestId('join-unconfirmed')).toBeVisible();
  await expect(page.getByLabel('Contact me when Fixora serves my area')).not.toBeChecked();
  await expect(page.getByTestId('waitlist-joined')).toHaveCount(0);
  expect(await consent(principal, 'waitlist')).toBe('WITHDRAWN');
});

test('joining the waitlist: no answer and a consent that is not held clears the box', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  await toWaitlistOffer(page);
  const grant = '**/me/consents/waitlist/grant';
  await page.route(grant, (route) => route.abort('failed'));
  const join = page.getByRole('button', { name: 'Join the waitlist' });
  const box = page.getByLabel('Contact me when Fixora serves my area');
  await join.click();
  await expect(page.getByTestId('join-unconfirmed')).toBeVisible({ timeout: 20_000 });
  await expect(box).not.toBeChecked();
  expect(await consent(principal, 'waitlist')).not.toBe('GRANTED');
  await page.unroute(grant);
  await box.check();
  await join.click();
  await expect(page.getByTestId('waitlist-joined')).toBeVisible();
});

test('joining the waitlist: a consent withdrawn elsewhere after a failed join stays withdrawn when Join is pressed again', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  await toWaitlistOffer(page);
  let grants = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/me/consents/waitlist/grant'))
      grants += 1;
  });
  const entries = '**/api/v1/waitlist-entries';
  await page.route(entries, (route) =>
    route.request().method() === 'POST' ? route.abort('failed') : route.fallback(),
  );
  await page.getByRole('button', { name: 'Join the waitlist' }).click();
  // the consent is recorded and the join itself fails
  const again = page.getByRole('button', { name: 'Try again' });
  await expect(again).toBeVisible({ timeout: 20_000 });
  expect(await consent(principal, 'waitlist')).toBe('GRANTED');
  expect(grants).toBe(1);
  await elsewhere(principal, 'withdraw', 'waitlist');
  await page.unroute(entries);

  await again.click();
  const box = page.getByLabel('Contact me when Fixora serves my area');
  await expect(box).not.toBeChecked();
  await expect(page.getByTestId('waitlist-joined')).toHaveCount(0);
  expect(grants).toBe(1);
  expect(await consent(principal, 'waitlist')).toBe('WITHDRAWN');
  // only the person's own new choice gives it again
  await box.check();
  await page.getByRole('button', { name: 'Join the waitlist' }).click();
  await expect(page.getByTestId('waitlist-joined')).toBeVisible();
  expect(grants).toBe(2);
});

test('preferences page: a choice changed back between two tries of one press stays as it is', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  await createHouseholdFor(principal);
  await page.goto('/account/preferences');
  const choice = page
    .locator('[data-testid="preference-choice"][data-topic="service_updates"]')
    .first();
  const before = (await choice.getAttribute('data-enabled')) === 'true';
  const path = `/me/communication-preferences/${String(await choice.getAttribute('data-channel'))}/service_updates`;
  const tries = await changeBetweenTries(page, `**${path}`, async () => {
    expect((await api(principal, 'PUT', path, { enabled: before })).status).toBe(200);
  });
  await choice.getByTestId('preference-toggle').click();
  await choice.getByTestId('preference-confirm-send').click();
  await expect(page.getByTestId('preference-outcome')).toHaveText(
    'This app could not confirm your change. This page now shows what Fixora has on record.',
  );
  await expect(choice).toHaveAttribute('data-enabled', String(before));
  // the same press is not sent once more
  expect(tries()).toBe(2);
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
