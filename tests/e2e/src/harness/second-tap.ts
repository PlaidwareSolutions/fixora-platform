import { expect, type Page } from '@playwright/test';

/**
 * While a screen waits for an answer, a mouse click on a link that has moved under the pointer is not
 * followed (`apps/technician/src/lib/second-tap.ts`). The page keeps its links away while it waits,
 * so this puts one at the place of the button just pressed: what a layout change would do.
 */
export async function expectStrayLinkHeld(page: Page, press: () => Promise<Point>): Promise<void> {
  const before = page.url();
  const point = await press();
  await page.evaluate(({ x, y }) => {
    const link = document.createElement('a');
    link.href = '/jobs';
    link.textContent = 'moved here';
    link.dataset.testid = 'stray-link';
    link.style.cssText = `position:fixed;z-index:99;left:${String(x - 60)}px;top:${String(y - 22)}px;width:120px;height:44px`;
    link.addEventListener('click', () => {
      document.documentElement.dataset.followed = 'yes';
    });
    document.querySelector('main')?.append(link);
  }, point);
  // a click of its own (not the second click of a counted double click), at once
  await page.mouse.click(point.x, point.y);
  // a held click never reaches the link; one that did would leave the page a moment later
  expect(await page.locator('html').getAttribute('data-followed')).toBeNull();
  expect(page.url()).toBe(before);
  // later the same link works, so what held it was the wait and not the link
  await page.waitForTimeout(700);
  await page.mouse.click(point.x, point.y);
  await expect(page).toHaveURL(/\/jobs$/);
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** Presses the button in its middle with the mouse and says where. */
export async function pressAt(page: Page, testId: string): Promise<Point> {
  const button = page.getByTestId(testId);
  await button.scrollIntoViewIfNeeded();
  const box = await button.boundingBox();
  if (box === null) throw new Error(`${testId} has no place on the page`);
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.click(point.x, point.y);
  return point;
}
