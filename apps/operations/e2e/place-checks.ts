import { type Locator, type Page, expect } from '@playwright/test';

/**
 * "Place kept, told once" (FIX-OPSW-015 and FIX-MGMT-015, section 22 item 7; WCAG 2.4.3 and 4.1.3): a
 * button that reads keeps the focus while it does, or its successor takes it, and a screen reader is
 * told once what became of it. Both staff suites hold this file, word for word.
 */

/** What a refresh that ended well says. */
export const READ_AGAIN = 'This page was read again.';

/**
 * Writes down from now on what a screen reader says by itself: the text of a live region each time it
 * changes, and of one that comes with its text in it.
 */
export async function listen(page: Page): Promise<{ readonly said: () => Promise<string[]> }> {
  await page.evaluate(() => {
    const LIVE = '[aria-live="polite"], [aria-live="assertive"], [role="status"], [role="alert"]';
    const target = window as Window & { heard?: string[] };
    const heard: string[] = [];
    target.heard = heard;
    const text = (region: Element) => region.textContent.replace(/\s+/g, ' ').trim();
    const last = new Map<Element, string>();
    for (const region of document.querySelectorAll(LIVE)) last.set(region, text(region));
    new MutationObserver(() => {
      for (const region of document.querySelectorAll(LIVE)) {
        const now = text(region);
        if (now === (last.get(region) ?? '')) continue;
        last.set(region, now);
        if (now !== '') heard.push(now);
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  return {
    said: () => page.evaluate(() => (window as Window & { heard?: string[] }).heard ?? []),
  };
}

/** Holds every read of the page until let go; `asked` counts all that came, held or not. */
export async function holdAll(
  page: Page,
): Promise<{ readonly asked: () => number; readonly letGo: () => Promise<void> }> {
  const waiting: (() => void)[] = [];
  let held = true;
  let asked = 0;
  const reads = (url: URL) => url.pathname.startsWith('/api/') && !url.pathname.endsWith('/events');
  await page.route(reads, async (route) => {
    asked += 1;
    if (held)
      await new Promise<void>((resolve) => {
        waiting.push(resolve);
      });
    await route.fallback();
  });
  return {
    asked: () => asked,
    letGo: async () => {
      held = false;
      for (const go of waiting) go();
      await page.waitForLoadState('networkidle');
    },
  };
}

/** Long enough for the words that are given 100 ms after an answer, and for any second ones. */
export const quiet = (page: Page): Promise<void> => page.waitForTimeout(400);

/**
 * Presses `button` by keyboard while the reads it starts are held: it keeps the focus and says that it
 * waits, and a second press asks nothing. Then lets the reads go.
 */
export async function pressHeld(page: Page, button: Locator): Promise<void> {
  const reads = await holdAll(page);
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(button).toHaveAttribute('aria-disabled', 'true');
  await expect(button).toBeFocused();
  await expect.poll(reads.asked).toBeGreaterThan(0);
  // reads that start together have started
  await page.waitForTimeout(100);
  const asked = reads.asked();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(100);
  expect(reads.asked(), 'a press while it reads asks nothing').toBe(asked);
  await expect(button).toBeFocused();
  await reads.letGo();
}
