import type { Page } from '@playwright/test';

import { PHONE } from './a11y-baseline.js';

/** Text at 200% on the smallest phone (WCAG 1.4.4, 1.4.10): nothing wider than the window or cut off. */
export const enlarge = (page: Page): Promise<void> =>
  page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
/** What is wider than the window or cut off, as text (empty when it fits). */
export const wide = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const found: string[] = [];
    if (document.documentElement.scrollWidth > window.innerWidth) {
      const widest = [...document.querySelectorAll('body *')].filter(
        (one) => one.getBoundingClientRect().right > window.innerWidth + 0.5,
      );
      found.push(
        `the page scrolls: ${widest.map((one) => `${one.tagName}.${one.className}`).join(' ')}`,
      );
    }
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (texts.nextNode() !== null) {
      const text = texts.currentNode;
      const parent = text.parentElement;
      if (parent === null || (text.textContent ?? '').trim() === '') continue;
      if (parent.closest('.unseen, .skip, script, style, option') !== null) continue;
      const range = document.createRange();
      range.selectNodeContents(text);
      const box = range.getBoundingClientRect();
      if (box.width === 0) continue;
      let edge = window.innerWidth;
      for (let one: Element | null = parent; one !== null; one = one.parentElement)
        if (getComputedStyle(one).overflowX !== 'visible')
          edge = Math.min(edge, one.getBoundingClientRect().right);
      if (box.right > edge + 1) found.push((text.textContent ?? '').trim().slice(0, 40));
    }
    return found;
  });

/** The page as it stands, at the smallest phone with its text doubled. */
export async function largeTextProblems(page: Page): Promise<string[]> {
  const before = page.viewportSize();
  await page.setViewportSize(PHONE);
  await enlarge(page);
  const found = await wide(page);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '';
  });
  if (before !== null) await page.setViewportSize(before);
  return found;
}
