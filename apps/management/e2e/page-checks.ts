import { type Page, expect } from '@playwright/test';

/**
 * What a keyboard and a small window need of one settled screen (FIX-MGMT-015 D-6). Only what these
 * functions test is claimed: how a screen reader reads the screens is the recorded pass of Part 2.
 */

async function focusTop(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.body.tabIndex = -1;
    document.body.focus();
    document.body.removeAttribute('tabindex');
  });
}

/**
 * The skip link is the first stop and passes the header; every control the keyboard can reach is
 * reached and shows a focus ring (WCAG 2.1.1, 2.4.1, 2.4.7).
 */
export async function expectKeyboard(page: Page): Promise<void> {
  await focusTop(page);
  await page.keyboard.press('Tab');
  await expect(page.locator('a.skip'), 'the skip link is the first stop').toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  const past = await page.evaluate(() => {
    const at = document.activeElement;
    return at !== null && at !== document.body && at.closest('header, nav') === null;
  });
  expect(past, 'the skip link passes the header').toBe(true);

  await focusTop(page);
  const total = await page.evaluate(() => {
    let count = 0;
    for (const el of document.querySelectorAll<HTMLElement>('[data-stop]')) delete el.dataset.stop;
    for (const el of document.querySelectorAll<HTMLElement>(
      'a[href], button, input, select, textarea, summary',
    )) {
      // what a closed line hides has boxes in Chromium, so boxes do not say that it is shown
      if (el.matches(':disabled') || !el.checkVisibility()) continue;
      // one stop for a group of radio buttons: the chosen one, or the first
      if (el instanceof HTMLInputElement && el.type === 'radio') {
        const group = [
          ...document.querySelectorAll<HTMLInputElement>(
            `input[type="radio"][name="${CSS.escape(el.name)}"]:enabled`,
          ),
        ];
        if (el !== (group.find((radio) => radio.checked) ?? group[0])) continue;
      }
      el.dataset.stop = String(count);
      count += 1;
    }
    return count;
  });
  expect(total).toBeGreaterThan(1);
  const reached = new Set<string>();
  const noRing: string[] = [];
  // a date and time field has several stops of its own, so more presses than controls are allowed
  for (let press = 0; press < total + 60 && reached.size < total; press += 1) {
    await page.keyboard.press('Tab');
    const stop = await page.evaluate(() => {
      const el = document.activeElement;
      if (!(el instanceof HTMLElement) || el.dataset.stop === undefined) return undefined;
      // a row's link draws its ring around the whole row, on `::after`
      const ring = [getComputedStyle(el), getComputedStyle(el, '::after')].some(
        (style) => style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0,
      );
      return {
        id: el.dataset.stop,
        ring,
        what: el.outerHTML.slice(0, 80),
      };
    });
    if (stop === undefined) continue;
    reached.add(stop.id);
    if (!stop.ring) noRing.push(stop.what);
  }
  expect(noRing, 'a Tab stop with no visible focus').toEqual([]);
  const missed = await page.evaluate(
    (seen) =>
      [...document.querySelectorAll<HTMLElement>('[data-stop]')]
        .filter((el) => !seen.includes(el.dataset.stop ?? ''))
        .map((el) => el.outerHTML.slice(0, 80)),
    [...reached],
  );
  expect(missed, 'an enabled control that Tab does not reach').toEqual([]);
}

/**
 * At 400% zoom of a 1280 px window (320 px) nothing but a table is wider than the window
 * (WCAG 1.4.10; a data table is the criterion's own exception).
 */
export async function expectReflow(page: Page): Promise<void> {
  const before = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 800 });
  const wide = await page.evaluate(() =>
    [...document.querySelectorAll('body *')]
      .filter((el) => el.closest('table') === null && !el.matches('a.skip'))
      .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1)
      .map((el) => `${el.tagName.toLowerCase()} ${el.outerHTML.slice(0, 80)}`),
  );
  if (before !== null) await page.setViewportSize(before);
  expect(wide, 'wider than a 320 px window').toEqual([]);
}

/** Every field marked invalid names visible text as its reason (WCAG 3.3.1). Answers how many are. */
export async function expectReasons(page: Page): Promise<number> {
  const controls = await page.evaluate(() =>
    [...document.querySelectorAll('main [aria-invalid="true"]')].map((el) => ({
      what: el.outerHTML.slice(0, 80),
      reason: (el.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .map((id) => document.getElementById(id))
        // the hint that is there before anything is wrong is not a reason
        .filter(
          (message) =>
            message !== null &&
            !message.classList.contains('help') &&
            message.getClientRects().length > 0,
        )
        .map((message) => message?.textContent.trim() ?? '')
        .join(' '),
    })),
  );
  expect(
    controls.filter(({ reason }) => reason === '').map(({ what }) => what),
    'an invalid field with no reason in text',
  ).toEqual([]);
  return controls.length;
}
