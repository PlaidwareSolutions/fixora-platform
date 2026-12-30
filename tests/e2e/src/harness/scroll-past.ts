import { type Locator, type Page, expect } from '@playwright/test';

/**
 * Scrolls with the wheel until `heading`, inside `panel`, is 40 px above the screen, and returns the
 * scroll position, proven to be exactly that one. Two things make it certain on every machine: the
 * photo is drawn first (before that the page is shorter, and the wheel stops at its end), and the test
 * adds room below, so neither the end of the page nor a shorter answer decides where it stands.
 */
export async function scrollPast(page: Page, panel: Locator, heading: Locator): Promise<number> {
  await expect
    .poll(() => panel.getByRole('img').evaluate((img) => (img as HTMLImageElement).naturalHeight))
    .toBeGreaterThan(0);
  await page.evaluate(() => {
    document.body.style.paddingBottom = '1500px';
  });
  const scrollY = (): Promise<number> => page.evaluate(() => Math.round(window.scrollY));
  const box = await heading.boundingBox();
  if (box === null) throw new Error('the heading is not drawn');
  const distance = Math.ceil(box.y + box.height) + 40;
  const target = (await scrollY()) + distance;
  await page.mouse.move(195, 300);
  await page.mouse.wheel(0, distance);
  await expect.poll(scrollY).toBe(target);
  await expect(heading).not.toBeInViewport();
  return target;
}
