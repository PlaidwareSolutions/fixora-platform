import type { Page } from '@playwright/test';

import {
  FIXTURE_SESSION_KEY,
  TECHNICIAN_WEB_ORIGIN,
  api,
  createHouseholdFor,
  createPropertyFor,
  data,
  deliverNotice,
  ensureFixtureZone,
  ensureNoticeTemplate,
  expect,
  mintPlatformAdmin,
  mintPrincipal,
  switchNoticesOn,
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
    // the letters of the reader's own device can be wider than the ones this test ran with
    await page.addStyleTag({ content: 'header.shell * { letter-spacing: 0.04em !important; }' });
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      expect(await overlaps(page), `${path} at ${String(width)}, wider letters`).toEqual([]);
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

test('the raised button shows its picture, dark and centred, and the current tab has no fill', async ({
  page,
  baseURL,
}) => {
  const person = await mintPrincipal('homeowner');
  await createHouseholdFor(person);
  await page.setViewportSize({ width: 390, height: 800 });
  await open(page, baseURL ?? '', '/account', person.token);
  const looks = await page.evaluate(() => {
    const raised = document.querySelector('.has-dock li.dock[data-slot="3"]');
    const link = raised?.querySelector('a');
    const current = document.querySelector('.has-dock li.dock > a[aria-current="page"]');
    const other = document.querySelector('.has-dock li.dock[data-slot="1"] > a');
    if (raised === null || !link || current === null || other === null) return undefined;
    const picture = getComputedStyle(link, '::before');
    const disc = getComputedStyle(raised, '::before');
    const middle = (of: CSSStyleDeclaration, box: DOMRect) =>
      box.left + parseFloat(of.left) + parseFloat(of.width) / 2;
    return {
      colour: picture.backgroundColor,
      mask: picture.maskImage.startsWith('url('),
      size: [picture.width, picture.height],
      same: Math.abs(
        middle(picture, link.getBoundingClientRect()) -
          middle(disc, raised.getBoundingClientRect()),
      ),
      top: [picture.top, disc.top],
      current: getComputedStyle(current).backgroundColor,
      other: getComputedStyle(other).backgroundColor,
    };
  });
  expect(looks?.colour).toBe('rgb(6, 63, 56)');
  expect(looks?.mask).toBe(true);
  expect(looks?.size).toEqual(['48px', '48px']);
  expect(looks?.same).toBeLessThanOrEqual(1);
  expect(looks?.top[0]).toBe(looks?.top[1]);
  expect(looks?.current).toBe(looks?.other);
});

test('between a phone and the side menu, a button opens every entry inside the window', async ({
  page,
  baseURL,
}) => {
  const person = await mintPrincipal('homeowner');
  await createHouseholdFor(person);
  await page.setViewportSize({ width: 800, height: 900 });
  await open(page, baseURL ?? '', '/account', person.token);
  const menu = page.getByRole('navigation', { name: 'Main' });
  const button = page.getByRole('button', { name: 'Menu' });
  await expect(menu).toBeHidden();
  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  for (const link of await menu.getByRole('link').all()) await expect(link).toBeInViewport();
  // the focus is inside the menu when it closes, so that it has to be given back
  await page.keyboard.press('Tab');
  await expect(menu.getByRole('link').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(button).toBeFocused();
  await button.click();
  await menu.getByRole('link', { name: 'Services' }).click();
  await expect(page).toHaveURL(/\/services$/);
  await expect(menu).toBeHidden();
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(menu).toBeVisible();
    await expect(button).toBeHidden();
  }
});

test('the closed Menu button says how many services are open and notices unread', async ({
  page,
  baseURL,
}) => {
  await ensureFixtureZone();
  const person = await mintPrincipal('homeowner');
  const propertyId = await createPropertyFor(person, await createHouseholdFor(person));
  data(await api(person, 'POST', '/diagnostics', { property_id: propertyId }), 201, 'case');
  await page.setViewportSize({ width: 800, height: 900 });
  await open(page, baseURL ?? '', '/services', person.token);
  const button = page.getByRole('button', { name: /^Menu/ });
  await expect(button).toHaveAccessibleName('Menu , 1 open service');
  await expect(button.locator('.badge')).toHaveText('1');
  await expect(button.locator('.badge')).toBeVisible();

  // two notices the server delivers and counts; a page change reads the number again
  const staff = await mintPlatformAdmin();
  await ensureNoticeTemplate(staff, 'WORK_COMPLETED');
  await switchNoticesOn(person, 'service_updates');
  await deliverNotice(person, 'WORK_COMPLETED');
  await deliverNotice(person, 'WORK_COMPLETED');
  await page.reload();
  await expect(button).toHaveAccessibleName('Menu , 2 unread notifications, 1 open service');
  await expect(button.locator('.badge')).toHaveText('3');
});

test('a page that fails while it is drawn is reported once, by its code only', async ({
  page,
  baseURL,
}) => {
  const person = await mintPrincipal('homeowner');
  const household = await createHouseholdFor(person);
  const reports: Record<string, unknown>[] = [];
  page.on('console', (message) => {
    if (!message.text().startsWith('[fixora report]')) return;
    void message
      .args()[1]
      ?.jsonValue()
      .then((report: Record<string, unknown>) => {
        if (report.name === 'runtime_error') reports.push(report);
      });
  });
  await open(page, baseURL ?? '', '/account', person.token);
  await page.route('**/api/v1/households/*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { data: null } });
  });
  await page.goto(`${baseURL ?? ''}/households/${household}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This page could not be shown');
  await expect(page.locator('main')).not.toContainText('reference');
  await expect.poll(() => reports.length).toBe(1);
  expect(reports[0]).toMatchObject({
    kind: 'error',
    code: 'uncaught_error',
    route: '/households/[householdId]',
  });
  expect(JSON.stringify(reports[0])).not.toMatch(/null|undefined|TypeError|stack|message/i);
  await page.unroute('**/api/v1/households/*');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your household');
});

test('a date typed key by key stays in the field, and the calendar moves only to a date that can be meant', async ({
  page,
  baseURL,
}) => {
  const person = await mintPrincipal('homeowner');
  await createHouseholdFor(person);
  await open(page, baseURL ?? '', '/calendar', person.token);
  const field = page.getByLabel('Go to a date');
  const month = page.getByTestId('calendar-month');
  const thisYear = (await field.inputValue()).slice(0, 4);
  const year = String(Number(thisYear) + 1);
  // the month is the first part of the field
  await field.click({ position: { x: 20, y: 20 } });
  // month and day over the date that was there: a whole date of the same year
  await page.keyboard.type('0305');
  await expect(month).toHaveText(`March ${thisYear}`);
  // three figures of a year are a date long ago: it stays in the field and moves nothing
  await page.keyboard.type(year.slice(0, 3));
  await expect(field).toHaveValue(`0${year.slice(0, 3)}-03-05`);
  await expect(month).toHaveText(`March ${thisYear}`);
  await page.keyboard.type(year.slice(3));
  await expect(field).toHaveValue(`${year}-03-05`);
  await expect(month).toHaveText(`March ${year}`);
  // a date nobody means is not kept once the field is left
  await field.fill('1200-01-01');
  await field.blur();
  await expect(field).toHaveValue(`${year}-03-05`);
});

test('every day of the calendar is wide enough to tap on every phone, in one row from 360 px', async ({
  page,
  baseURL,
}) => {
  const person = await mintPrincipal('homeowner');
  await createHouseholdFor(person);
  await open(page, baseURL ?? '', '/calendar', person.token);
  const days = page.locator('.calendar-week button');
  await expect(days).toHaveCount(7);
  for (const width of [320, 340, 351, 352, 360, 375, 390, 412]) {
    await page.setViewportSize({ width, height: 800 });
    const boxes = await days.evaluateAll((all) =>
      all.map((one) => {
        const box = one.getBoundingClientRect();
        return { width: box.width, top: Math.round(box.top) };
      }),
    );
    expect(Math.min(...boxes.map((box) => box.width)), String(width)).toBeGreaterThanOrEqual(44);
    expect(new Set(boxes.map((box) => box.top)).size, String(width)).toBe(width < 352 ? 2 : 1);
  }
});
