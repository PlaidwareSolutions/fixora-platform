import { type Page, chromium } from '@playwright/test';

import { enlarge } from '../harness/large-text.js';
import {
  CONTRACTOR_ORIGIN,
  FIXTURE_SESSION_KEY,
  MANAGEMENT_ORIGIN,
  OPERATIONS_ORIGIN,
  TECHNICIAN_WEB_ORIGIN,
  createHouseholdFor,
  expect,
  mintPlatformAdmin,
  mintPrincipal,
  startStaffProvider,
  test,
} from '../harness/index.js';

/**
 * G-TECH-023-1: with text at 200% on a phone (WCAG 1.4.4) the frame of each app stays inside the
 * window: no entry of the header or of the bottom bar lies over another one or runs out of its place.
 */
const frame = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const boxes = [
      ...document.querySelectorAll(
        'header.shell .brand, header.shell li > *, header.shell .menu-button',
      ),
    ]
      .map((el) => {
        const words = document.createRange();
        words.selectNodeContents(el);
        return { name: el.textContent.trim(), box: el.getBoundingClientRect(), words };
      })
      .filter(({ box }) => box.width > 0);
    const found: string[] = [];
    if (document.documentElement.scrollWidth > window.innerWidth) {
      const past = [...document.querySelectorAll('body *')].filter(
        (one) => one.getBoundingClientRect().right > window.innerWidth + 1,
      );
      found.push(
        `the page scrolls sideways: ${past.map((one) => one.outerHTML.slice(0, 80)).join(' ')}`,
      );
    }
    for (const { name, box, words } of boxes) {
      const text = words.getBoundingClientRect();
      if (text.width > 0 && (text.left < box.left - 1 || text.right > box.right + 1))
        found.push(`${name} runs out of its place`);
      if (box.right > window.innerWidth + 1) found.push(`${name} leaves the window`);
    }
    boxes.forEach((a, i) => {
      for (const b of boxes.slice(i + 1))
        if (
          Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left) > 1 &&
          Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top) > 1
        )
          found.push(`${a.name} / ${b.name}`);
    });
    return found;
  });

/** At both phone widths, with the text as it is and doubled. */
async function check(page: Page, name: string): Promise<void> {
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 });
    for (const large of [false, true]) {
      if (large) await enlarge(page);
      const at = `${name}, ${String(width)} px, text ${large ? '200%' : '100%'}`;
      expect.soft(await frame(page), at).toEqual([]);
    }
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '';
    });
  }
}

for (const [name, origin, path] of [
  ['homeowner', '', '/home'],
  ['technician', TECHNICIAN_WEB_ORIGIN, '/offers'],
  ['contractor', CONTRACTOR_ORIGIN, '/'],
] as const) {
  test(`text at 200%: the frame of the ${name} app fits a phone`, async ({ page, baseURL }) => {
    const at = origin === '' ? (baseURL ?? '') : origin;
    await page.goto(`${at}/sign-in`);
    await expect(page.locator('main h1').first()).toBeVisible();
    await check(page, `${name} sign-in`);
    const person = await mintPrincipal('homeowner');
    await createHouseholdFor(person);
    await page.evaluate(
      ([key, token]) => {
        sessionStorage.setItem(key, token);
      },
      [FIXTURE_SESSION_KEY, person.token] as const,
    );
    await page.goto(`${at}${path}`);
    await expect(
      page.getByRole('button', { name: 'Sign out', includeHidden: true }),
    ).toBeAttached();
    // the page itself, not its loading state
    await expect(page.locator('main')).not.toContainText('Loading');
    await check(page, name);
  });
}

// the text setting of the browser itself: a phone is then narrower in `rem`, and the entries of the
// bottom bar stand in the header at their full size instead
test('the text setting of the browser at 200%: every entry is in the header, large and in its place', async ({
  baseURL,
}) => {
  const large = await chromium.launch({ args: ['--blink-settings=defaultFontSize=32'] });
  try {
    const person = await mintPrincipal('homeowner');
    await createHouseholdFor(person);
    for (const [name, at, path] of [
      ['homeowner', baseURL ?? '', '/home'],
      ['technician', TECHNICIAN_WEB_ORIGIN, '/offers'],
    ] as const) {
      const page = await large.newPage({ viewport: { width: 390, height: 800 } });
      await page.goto(`${at}/health`);
      await page.evaluate(
        ([key, token]) => {
          sessionStorage.setItem(key, token);
        },
        [FIXTURE_SESSION_KEY, person.token] as const,
      );
      await page.goto(`${at}${path}`);
      const entry = page.locator('header.shell li.dock > a').first();
      await expect(entry).toBeVisible();
      const look = await entry.evaluate((el) => ({
        size: parseFloat(getComputedStyle(el).fontSize),
        place: getComputedStyle(el.parentElement ?? el).position,
      }));
      expect(look.size, name).toBeGreaterThanOrEqual(22);
      expect(look.place, name).not.toBe('fixed');
      expect(await frame(page), name).toEqual([]);
    }
  } finally {
    await large.close();
  }
});

test('text at 200%: the frames of the two staff apps fit a phone', async ({ page }) => {
  const provider = await startStaffProvider();
  try {
    const staff = await mintPlatformAdmin();
    for (const [name, origin] of [
      ['operations', OPERATIONS_ORIGIN],
      ['management', MANAGEMENT_ORIGIN],
    ] as const) {
      await page.goto(origin);
      const account = provider.accountOf(staff);
      await page.getByLabel('Work email').fill(account.email);
      await check(page, `${name} sign-in`);
      await page.getByRole('button', { name: 'Email me a code' }).click();
      await page.getByLabel('The code we emailed you').fill(account.code);
      await page.getByRole('button', { name: 'Continue' }).click();
      const menu = page.getByRole('button', { name: /^Menu/ });
      await expect(menu).toBeVisible();
      await check(page, name);
      await menu.click();
      await check(page, `${name} menu`);
    }
  } finally {
    await provider.close();
  }
});
