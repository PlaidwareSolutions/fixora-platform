import type { Page } from '@playwright/test';

import {
  FIXTURE_SESSION_KEY,
  TECHNICIAN_WEB_ORIGIN,
  createHouseholdFor,
  expect,
  mintPrincipal,
  test,
} from '../harness/index.js';

/** The shared theme on narrow windows (review of #935): nothing in the frame covers a control. */
const WIDTHS = [290, 320, 328, 390, 488, 568, 640, 760] as const;

async function open(page: Page, origin: string, path: string, token: string): Promise<void> {
  await page.goto(`${origin}/health`);
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, token] as const,
  );
  await page.goto(`${origin}${path}`);
  await expect(page.locator('.has-dock main')).toBeVisible();
}

/** Every pair of header controls and the name of the app that lie over each other. */
const overlaps = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const boxes = [...document.querySelectorAll('header.shell .brand, header.shell li > *')].map(
      (el) => ({ name: el.textContent.trim(), at: el.getBoundingClientRect() }),
    );
    return boxes.flatMap((a, i) =>
      boxes
        .slice(i + 1)
        .filter(
          (b) =>
            Math.min(a.at.right, b.at.right) - Math.max(a.at.left, b.at.left) > 1 &&
            Math.min(a.at.bottom, b.at.bottom) - Math.max(a.at.top, b.at.top) > 1,
        )
        .map((b) => `${a.name} / ${b.name}`),
    );
  });

test('the sign-out button covers no other link of the header, at any narrow width', async ({
  page,
  baseURL,
}) => {
  const person = await mintPrincipal('homeowner');
  await createHouseholdFor(person);
  for (const [origin, path] of [
    [baseURL ?? '', '/home'],
    [TECHNICIAN_WEB_ORIGIN, '/offers'],
  ] as const) {
    await open(page, origin, path, person.token);
    // on a homeowner's phone it is on the Account page instead (`ui-account`)
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      expect(await overlaps(page), `${path} at ${String(width)}`).toEqual([]);
    }
  }
});

test('the control that has the keyboard focus is never behind the bottom bar', async ({
  page,
  baseURL,
}) => {
  const person = await mintPrincipal('homeowner');
  await createHouseholdFor(person);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 700 });
    await open(page, baseURL ?? '', '/account/privacy', person.token);
    await expect(page.getByRole('button', { name: 'Close my account' })).toBeVisible();
    const hidden: string[] = [];
    let stops = 0;
    for (; stops < 60; stops += 1) {
      await page.keyboard.press('Tab');
      const stop = await page.evaluate(() => {
        const el = document.activeElement;
        if (el === null || el === document.body) return undefined;
        const box = el.getBoundingClientRect();
        const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        const free = top !== null && (el.contains(top) || top.contains(el));
        return { name: el.textContent.trim().slice(0, 40), free };
      });
      if (stop === undefined) break;
      if (!stop.free) hidden.push(stop.name);
    }
    expect(stops).toBeGreaterThan(8);
    expect(hidden, `at ${String(width)}`).toEqual([]);
  }
});
