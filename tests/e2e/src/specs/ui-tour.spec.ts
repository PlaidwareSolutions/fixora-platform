import type { Page } from '@playwright/test';

import { PHONE, axe, structural } from '../harness/a11y-baseline.js';
import {
  FIXTURE_SESSION_KEY,
  createHouseholdFor,
  expect,
  mintPrincipal,
  test,
} from '../harness/index.js';

/** The short tour: a card on the home page the person may open, refuse or walk past; never a gate. */
async function openHome(page: Page): Promise<void> {
  const person = await mintPrincipal('homeowner');
  await createHouseholdFor(person);
  await page.goto('/health');
  await page.evaluate(
    ([key, token]) => {
      sessionStorage.setItem(key, token);
    },
    [FIXTURE_SESSION_KEY, person.token] as const,
  );
  await page.goto('/home');
  await expect(page.getByTestId('household-role')).toBeVisible();
}

test('the tour is offered, not forced: refused once, it stays away and stays on the Account page', async ({
  page,
}) => {
  await openHome(page);
  const offer = page.getByTestId('tour-offer');
  await expect(offer).toBeVisible();
  // the page behind it is whole
  await expect(page.getByTestId('enroll-card')).toBeVisible();
  await page.setViewportSize(PHONE);
  expect(await structural(page, true)).toEqual([]);
  expect(await axe(page)).toEqual([]);
  await offer.getByRole('button', { name: 'No thanks' }).click();
  await expect(offer).toHaveCount(0);
  // the pressed button is gone: the focus is on the page's heading, not lost
  await expect(page.getByRole('heading', { name: 'Your home', level: 1 })).toBeFocused();
  await expect(page).toHaveURL(/\/home$/);
  await page.reload();
  await expect(page.getByTestId('enroll-card')).toBeVisible();
  await expect(offer).toHaveCount(0);
  await page.goto('/account');
  await page.getByRole('link', { name: 'How Fixora works' }).click();
  await expect(page.getByTestId('tour')).toHaveAttribute('data-step', '1');
});

test('the four steps go forward and back, each is announced by its name, and the end is the home page', async ({
  page,
}) => {
  await openHome(page);
  await page.setViewportSize(PHONE);
  await page.getByTestId('tour-offer').getByRole('link', { name: 'Take the tour' }).click();
  const tour = page.getByTestId('tour');
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText('Welcome to Fixora');
  for (const step of [2, 3, 4]) {
    await tour.getByRole('button', { name: 'Next' }).click();
    await expect(tour).toHaveAttribute('data-step', String(step));
    await expect(heading).toBeFocused();
    expect(await structural(page, true)).toEqual([]);
    expect(await axe(page)).toEqual([]);
  }
  await tour.getByRole('button', { name: 'Back' }).click();
  await expect(tour).toHaveAttribute('data-step', '3');
  await tour.getByRole('button', { name: 'Next' }).click();
  await tour.getByRole('button', { name: 'Go to your home page' }).click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByTestId('enroll-card')).toBeVisible();
  await expect(page.getByTestId('tour-offer')).toHaveCount(0);
});

test('a finger turns the page sideways only, and Skip leaves at once', async ({ page }) => {
  await openHome(page);
  await page.goto('/welcome');
  const tour = page.getByTestId('tour');
  await expect(tour).toHaveAttribute('data-step', '1');
  const drag = (x: number, y: number) =>
    tour.evaluate(
      (target, [toX, toY]) => {
        const touch = (clientX: number, clientY: number) =>
          new Touch({ identifier: 1, target, clientX, clientY });
        const start = touch(200, 200);
        const end = touch(200 + toX, 200 + toY);
        target.dispatchEvent(
          new TouchEvent('touchstart', {
            bubbles: true,
            touches: [start],
            changedTouches: [start],
          }),
        );
        target.dispatchEvent(
          new TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: [end] }),
        );
      },
      [x, y] as const,
    );
  await drag(120, 0);
  await expect(tour).toHaveAttribute('data-step', '1');
  await drag(-120, 0);
  await expect(tour).toHaveAttribute('data-step', '2');
  await drag(-60, 200);
  await expect(tour).toHaveAttribute('data-step', '2');
  await drag(120, 10);
  await expect(tour).toHaveAttribute('data-step', '1');
  await tour.getByRole('button', { name: 'Skip' }).click();
  await expect(page).toHaveURL(/\/home$/);
});
