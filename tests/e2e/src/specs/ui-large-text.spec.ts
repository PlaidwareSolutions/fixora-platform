import { chromium } from '@playwright/test';

import { PHONE } from '../harness/a11y-baseline.js';
import { enlarge, wide } from '../harness/large-text.js';
import {
  FIXTURE_SESSION_KEY,
  api,
  createHouseholdFor,
  createPropertyFor,
  data,
  deliverNotice,
  ensureFixtureZone,
  ensureNoticeTemplate,
  expect,
  mintPlatformAdmin,
  mintPrincipal,
  switchNoticesOn,
  test,
} from '../harness/index.js';

test('text at 200%: the pages before signing in', async ({ page }) => {
  await page.setViewportSize(PHONE);
  for (const path of [
    '/',
    '/sign-in',
    '/sign-up',
    '/forgot-password',
    '/reset-password',
    '/support',
  ]) {
    await page.goto(path);
    await expect(page.locator('main h1').first(), path).toBeVisible();
    await enlarge(page);
    expect.soft(await wide(page), path).toEqual([]);
  }
});

// the page's own text doubled, and the browser's text setting doubled (then a phone is narrower in `rem`)
for (const how of ['page', 'browser'] as const) {
  test(`text at 200% by the ${how}: the signed-in pages`, async ({ page: usual, baseURL }) => {
    test.setTimeout(120_000);
    const large =
      how === 'page'
        ? undefined
        : await chromium.launch({ args: ['--blink-settings=defaultFontSize=32'] });
    const page = large === undefined ? usual : await large.newPage({ baseURL: baseURL ?? '' });

    await ensureFixtureZone();
    const person = await mintPrincipal('homeowner');
    const propertyId = await createPropertyFor(person, await createHouseholdFor(person));
    const { diagnostic_case_id: draft } = data<{ diagnostic_case_id: string }>(
      await api(person, 'POST', '/diagnostics', { property_id: propertyId }),
      201,
      'case',
    );
    // the header then carries a number beside the bell on every page
    await ensureNoticeTemplate(await mintPlatformAdmin(), 'WORK_COMPLETED');
    await switchNoticesOn(person, 'service_updates');
    await deliverNotice(person, 'WORK_COMPLETED');
    await page.setViewportSize(PHONE);
    await page.goto('/health');
    await page.evaluate(
      ([key, token]) => {
        sessionStorage.setItem(key, token);
      },
      [FIXTURE_SESSION_KEY, person.token] as const,
    );
    for (const path of [
      '/home',
      '/services',
      '/account',
      '/support',
      '/no-such-page',
      '/diagnose',
      `/diagnose/intake?case=${draft}`,
      `/diagnose/capture?case=${draft}`,
      `/diagnose/status?case=${draft}`,
      `/diagnose/result?case=${draft}`,
      `/diagnose/book?case=${draft}`,
      `/property?property=${propertyId}`,
      `/property/equipment?property=${propertyId}`,
      `/property/address?property=${propertyId}`,
      `/property/onboard`,
      `/property/onboard/equipment?property=${propertyId}`,
      `/property/onboard/done?property=${propertyId}`,
      `/maintenance?property=${propertyId}`,
      `/history?property=${propertyId}`,
      '/waitlist',
      '/calendar',
      '/welcome',
      '/notifications',
      '/account/privacy',
      '/account/preferences',
      '/account/passkeys',
    ]) {
      await page.goto(path);
      await expect(page.locator('main h1').first(), path).toBeAttached();
      await expect(page.getByTestId('notifications-link'), path).toHaveAttribute(
        'data-unread',
        '1',
      );
      await page.waitForLoadState('networkidle');
      if (how === 'page') await enlarge(page);
      expect.soft(await wide(page), path).toEqual([]);
    }
    await large?.close();
  });
}
