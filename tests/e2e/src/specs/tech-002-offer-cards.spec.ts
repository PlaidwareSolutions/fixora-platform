import type { Page } from '@playwright/test';

import {
  FIXTURE_SESSION_KEY,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  createHouseholdFor,
  createPropertyFor,
  expect,
  fulfillmentRows,
  mintPrincipal,
  retireSchedulingFixture,
  seedOffers,
  test,
} from '../harness/index.js';
import { PHONE, axe, structural } from '../harness/a11y-baseline.js';

/**
 * The offer cards of the phone design against the REAL E2E composition (no `page.route` in this
 * file): the whole card opens the offer, the decline step is the design's dialog, and accepting
 * leads to My jobs. The states a real server cannot be driven to are `tech-002-offers` and
 * `tech-003-accept-decline`.
 */
async function openOffers(page: Page): Promise<{ requestId: string; offerId: string }> {
  const owner = await mintPrincipal('homeowner');
  const propertyId = await createPropertyFor(owner, await createHouseholdFor(owner));
  const world = await seedOffers(1, { requester: owner, propertyId });
  const offer = world.offers[0];
  if (offer === undefined) throw new Error('no offer was seeded');
  await page.setViewportSize(PHONE);
  await page.goto('/health');
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, offer.technician.token] as const,
  );
  await page.goto('/offers');
  await expect(page.getByTestId('offer-list').getByRole('article')).toHaveCount(1);
  return { requestId: world.requestId, offerId: offer.offerId };
}

const focusIsIn = (page: Page, selector: string): Promise<boolean> =>
  page.evaluate((s) => document.activeElement?.closest(s) !== null, selector);

test.describe('offer cards', () => {
  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });

  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`${colorScheme}: the list, the offer and the decline dialog pass the phone checks`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme });
      await openOffers(page);
      expect(await axe(page)).toEqual([]);
      expect(await structural(page, true)).toEqual([]);
      await page.getByRole('link', { name: 'Open this offer' }).click();
      await expect(page.getByTestId('accept')).toBeVisible();
      expect(await axe(page)).toEqual([]);
      expect(await structural(page, true)).toEqual([]);
      await page.getByTestId('decline').click();
      await expect(page.getByRole('dialog', { name: 'Decline this offer?' })).toBeVisible();
      expect(await axe(page)).toEqual([]);
      expect(await structural(page, true)).toEqual([]);
    });
  }

  test('a tap anywhere on the card opens the offer', async ({ page }) => {
    const { offerId } = await openOffers(page);
    const card = page.getByTestId('offer-list').getByRole('article');
    // the left edge, on the words: nowhere near the arrow
    await card.click({ position: { x: 24, y: 28 } });
    await expect(page).toHaveURL(new RegExp(`/offers/${offerId}$`));
  });

  test('the decline dialog keeps the keyboard inside, Escape keeps the offer, and only the confirm declines', async ({
    page,
  }) => {
    const { requestId, offerId } = await openOffers(page);
    await page.goto(`/offers/${offerId}`);
    await page.getByTestId('decline').click();
    const dialog = page.getByRole('dialog', { name: 'Decline this offer?' });
    await expect(dialog).toBeFocused();
    for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab']) {
      await page.keyboard.press(key);
      expect(await focusIsIn(page, '[role="dialog"]'), key).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId('accept')).toBeVisible();
    // the focus goes back to the button that opened it, by Escape and by the "keep" button
    await expect(page.getByTestId('decline')).toBeFocused();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Keep the offer' }).click();
    await expect(page.getByTestId('decline')).toBeFocused();
    // a tap beside the dialog moves the focus out of it: Tab comes back in and Escape still closes
    await page.getByTestId('decline').click();
    await page.mouse.click(4, 4);
    await page.keyboard.press('Tab');
    expect(await focusIsIn(page, '[role="dialog"]')).toBe(true);
    await page.mouse.click(4, 4);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect((await fulfillmentRows(requestId)).offers.find((o) => o.id === offerId)?.state).toBe(
      'OFFERED',
    );
    await page.getByTestId('decline').click();
    await page.getByRole('button', { name: 'Confirm decline' }).click();
    await expect(page.locator('[data-state="declined"]')).toBeVisible();
    expect((await fulfillmentRows(requestId)).offers.find((o) => o.id === offerId)?.state).toBe(
      'DECLINED',
    );
  });

  test('accepting shows the assignment and leads to My jobs', async ({ page }) => {
    const { requestId } = await openOffers(page);
    await page.getByRole('link', { name: 'Open this offer' }).click();
    await page.getByTestId('accept').click();
    await expect(page.getByTestId('assignment')).toBeVisible();
    expect((await fulfillmentRows(requestId)).live_assignments).toBe(1);
    await page.getByTestId('to-my-jobs').click();
    await expect(page.getByTestId('job')).toHaveCount(1);
  });
});
