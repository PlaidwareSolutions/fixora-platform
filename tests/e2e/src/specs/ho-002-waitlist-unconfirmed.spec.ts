import {
  FIXTURE_ADDRESS,
  FIXTURE_ZIPS,
  createHouseholdFor,
  ensureFixtureZone,
  expect,
  test,
} from '../harness/index.js';

/**
 * FIX-HO-002: a waitlist entry whose removal has no readable answer, against the real API. The page
 * never says that it failed, and trying again sends the same key.
 */
test.beforeAll(async () => {
  await ensureFixtureZone();
});

test('leaving the waitlist without a readable answer is not confirmed; trying again uses the same key', async ({
  page,
  signInAs,
  checkAccessibility,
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
  const keys: (string | undefined)[] = [];
  await page.route('**/api/v1/waitlist-entries/**', async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    keys.push(route.request().headers()['idempotency-key']);
    const response = await route.fetch();
    return keys.length === 1
      ? route.fulfill({ response, status: 200, body: '<html>' })
      : route.fulfill({ response });
  });
  await page.goto('/waitlist');
  await page.getByRole('button', { name: /Leave the waitlist/ }).click();
  await expect(page.getByTestId('withdraw-step')).toHaveText(
    'We could not confirm whether that waitlist entry was removed.',
  );
  await checkAccessibility();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('withdraw-step')).toHaveCount(0);
  await expect(page.getByTestId('no-entries')).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(new Set(keys).size).toBe(1);
});
