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

const reads = (url: URL): boolean =>
  url.pathname.startsWith('/api/') && !url.pathname.endsWith('/events');

/** Holds every read of the page, or `which`, until let go; `asked` counts all, held or not. */
export async function holdAll(
  page: Page,
  which = reads,
): Promise<{ readonly asked: () => number; readonly letGo: () => Promise<void> }> {
  const waiting: (() => void)[] = [];
  let held = true;
  let asked = 0;
  await page.route(which, async (route) => {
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

/** The person comes back to the browser tab, and the screen reads again. */
export const comesBack = (page: Page): Promise<void> =>
  page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });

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

/** Notes each address that is read from now on, once, until `take` is called; then it starts anew. */
export function readsOf(page: Page): { readonly take: () => string[] } {
  let read = new Set<string>();
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (request.method() === 'GET' && reads(url)) read.add(url.pathname + url.search);
  });
  return {
    take: () => {
      const all = [...read];
      read = new Set();
      return all;
    },
  };
}

/** A read of a page that its "Refresh" leaves out, and why. */
export interface LeftOut {
  readonly match: RegExp;
  readonly why: string;
}

/**
 * Every read of the page that "Refresh" repeats fails once, alone: then the page is not said to be read
 * again, and something else is said. As soon as that read answers again, so does "Refresh". What it does
 * not repeat must be named, with its reason, in `leftOut`. `access` are the reads of the access check,
 * which has its own words.
 */
export async function eachReadCounts(
  page: Page,
  button: Locator,
  opened: readonly string[],
  leftOut: readonly LeftOut[],
  access: RegExp,
): Promise<void> {
  const seen = readsOf(page);
  const { said } = await listen(page);
  const press = async (): Promise<string[]> => {
    const before = (await said()).length;
    await button.focus();
    await page.keyboard.press('Enter');
    await page.waitForLoadState('networkidle');
    await expect(button).not.toHaveAttribute('aria-disabled');
    await quiet(page);
    return (await said()).slice(before);
  };

  expect(await press()).toEqual([READ_AGAIN]);
  const repeated = seen.take();
  expect(repeated).not.toEqual([]);
  // a page whose own read is one of the access check: that it counts is the test of its failed Refresh
  const again = repeated.filter((read) => !access.test(read));
  const missing = opened.filter((read) => !access.test(read) && !again.includes(read));
  expect(
    missing.filter((read) => !leftOut.some(({ match }) => match.test(read))),
    'read when the page opens, not by Refresh, and no reason is given',
  ).toEqual([]);
  for (const { match, why } of leftOut)
    expect(
      missing.some((read) => match.test(read)),
      `left out (${why}): ${match.source}`,
    ).toBe(true);

  for (const read of again) {
    const its = (url: URL) => url.pathname + url.search === read;
    await page.route(its, (route) =>
      route.fulfill({
        status: 503,
        json: {
          error: {
            code: 'DATABASE_UNAVAILABLE',
            message: 'SERVER PROSE',
            retryable: true,
            details: {},
          },
          meta: {
            request_id: '00000000-0000-4000-8000-000000000000',
            correlation_id: '00000000-0000-4000-8000-000000000000',
          },
        },
      }),
    );
    const words = await press();
    expect(words, `${read} failed`).not.toContain(READ_AGAIN);
    expect(words, `${read} failed, and nothing says so`).not.toEqual([]);
    await page.unroute(its);
    expect(await press(), `${read} answers again`).toContain(READ_AGAIN);
  }
}

/** A key held down: pressed, then pressed again and again by the keyboard, then let go. */
export async function holdKey(page: Page, key: 'Enter' | 'Space'): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    await page.keyboard.down(key);
    await page.waitForTimeout(40);
  }
  await page.keyboard.up(key);
  await page.waitForLoadState('networkidle');
  await quiet(page);
}
