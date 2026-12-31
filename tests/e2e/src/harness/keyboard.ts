import { expect, type Locator, type Page } from '@playwright/test';

/** Tab (or Shift+Tab), and nothing else, until this element has the focus; the person has to be able to see that it has. */
export async function tabTo(
  page: Page,
  target: Locator,
  most = 12,
  key: 'Tab' | 'Shift+Tab' = 'Tab',
): Promise<void> {
  for (let presses = 0; presses < most; presses += 1) {
    await page.keyboard.press(key);
    if (await target.evaluate((element) => element === document.activeElement)) {
      const { outlineStyle, outlineWidth } = await target.evaluate((element) => {
        const style = getComputedStyle(element);
        return { outlineStyle: style.outlineStyle, outlineWidth: parseFloat(style.outlineWidth) };
      });
      expect(outlineStyle, 'the focus can be seen').not.toBe('none');
      expect(outlineWidth, 'the focus can be seen').toBeGreaterThan(0);
      return;
    }
  }
  const at = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 200));
  throw new Error(
    `not reached with ${String(most)} presses of ${key}; the focus is on ${String(at)}`,
  );
}
