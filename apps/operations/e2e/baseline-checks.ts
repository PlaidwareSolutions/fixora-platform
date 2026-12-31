import AxeBuilder from '@axe-core/playwright';
import { type Page, expect } from '@playwright/test';

/**
 * The checks the Operations baseline runs on one settled state of one screen (FIX-OPSW-015 D-4, D-5,
 * D-7). Only what these functions test is claimed: how a screen reader reads the screens is the
 * recorded pass of Part 2.
 */

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** axe with the WCAG 2.2 AA tags (OD-W8-26 A) and the structure rules, every problem named. */
export async function expectAccessible(page: Page, state: string): Promise<void> {
  await expectTitle(page);
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const problems = results.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`,
  );
  expect([...problems, ...(await structure(page))], `accessibility problems: ${state}`).toEqual([]);
}

/**
 * The browser's title names the screen that is shown: one title, the page's own h1 and the app
 * (G-OPSW-015-3), or its code where the h1 is what the record is called. The home
 * is called "Home", as its heading only repeats the app's name.
 */
export async function expectTitle(page: Page): Promise<void> {
  const shown = async (): Promise<string> => {
    const h1 = (await page.locator('h1').first().innerText()).replace(/\.$/, '');
    // a record called by its name has its code behind it: the tab, and so the history, keeps the code
    const code = page.locator('.title-line .ref');
    if ((await code.count()) > 0) {
      const kind = new URL(page.url()).pathname.includes('/companies/') ? 'Company' : 'Technician';
      return `${kind} ${await code.innerText()} - Fixora operations`;
    }
    return `${h1 === 'Operations' ? 'Home' : h1} - Fixora operations`;
  };
  await expect
    .poll(async () => (await page.title()) === (await shown()), 'the title names this screen')
    .toBe(true);
  await expect(page.locator('title')).toHaveCount(1);
}

/** One visible h1, no skipped heading level, one main, named navigation, named controls. */
async function structure(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = [];
    const visible = (el: Element): boolean => el.getClientRects().length > 0;
    const headings = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter(visible);
    const first = headings.filter((h) => h.tagName === 'H1').length;
    if (first !== 1) problems.push(`h1 count ${String(first)}`);
    let last = 0;
    for (const heading of headings) {
      const level = Number(heading.tagName.slice(1));
      if (level > last + 1) {
        problems.push(`heading ${String(last)} to ${String(level)}: ${heading.textContent}`);
      }
      last = level;
    }
    if (document.querySelectorAll('main').length !== 1) problems.push('not exactly one main');
    for (const nav of document.querySelectorAll('nav')) {
      if ((nav.getAttribute('aria-label') ?? '') === '') problems.push('navigation with no name');
    }
    for (const el of document.querySelectorAll<HTMLInputElement>('input, select, textarea')) {
      if (!visible(el)) continue;
      const named =
        (el.labels?.length ?? 0) > 0 ||
        el.hasAttribute('aria-label') ||
        el.hasAttribute('aria-labelledby');
      if (!named) problems.push(`control with no name: ${el.outerHTML.slice(0, 80)}`);
    }
    for (const el of document.querySelectorAll('[tabindex]')) {
      if (Number(el.getAttribute('tabindex')) > 0) problems.push('positive tabindex');
    }
    for (const el of document.querySelectorAll('*')) {
      const { transitionDuration, animationDuration } = getComputedStyle(el);
      if (/[1-9]/.test(`${transitionDuration} ${animationDuration}`)) {
        problems.push(`moves, with no reduced-motion rule: ${el.tagName}`);
      }
    }
    return problems;
  });
}

async function focusTop(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.body.tabIndex = -1;
    document.body.focus();
    document.body.removeAttribute('tabindex');
  });
}

/**
 * The keyboard on one ready screen: the skip link is the first stop and passes the header, and every
 * control the keyboard can reach is reached and shows a focus ring.
 */
export async function expectKeyboard(page: Page): Promise<void> {
  // the folded support details are opened first: a control in one is reached and measured too
  await page.evaluate(() => {
    for (const fold of document.querySelectorAll<HTMLDetailsElement>('details.support'))
      fold.open = true;
  });
  await focusTop(page);
  await page.keyboard.press('Tab');
  await expect(page.locator('a.skip'), 'the skip link is the first stop').toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  const past = await page.evaluate(
    () => document.activeElement?.closest('main') !== null && document.activeElement !== null,
  );
  expect(past, 'the skip link passes the header').toBe(true);

  // an action folded away is opened first, so its controls are reached and measured too
  await page.evaluate(() => {
    for (const fold of document.querySelectorAll<HTMLDetailsElement>('details.fold'))
      fold.open = true;
  });
  await focusTop(page);
  const total = await page.evaluate(() => {
    const controls = document.querySelectorAll<HTMLElement>(
      'a[href], button, input, select, textarea, summary',
    );
    let count = 0;
    for (const el of controls) {
      if (el.matches(':disabled') || el.getClientRects().length === 0) continue;
      el.dataset.baselineStop = String(count);
      count += 1;
    }
    return count;
  });
  expect(total).toBeGreaterThan(1);
  const reached = new Set<string>();
  const noRing: string[] = [];
  // a date and time field has several stops of its own, so allow more presses than controls
  for (let press = 0; press < total + 20 && reached.size < total; press += 1) {
    await page.keyboard.press('Tab');
    const stop = await page.evaluate(() => {
      const el = document.activeElement;
      if (!(el instanceof HTMLElement) || el.dataset.baselineStop === undefined) return undefined;
      const style = getComputedStyle(el);
      return {
        id: el.dataset.baselineStop,
        ring: style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0,
        what: el.outerHTML.slice(0, 80),
      };
    });
    if (stop === undefined) continue;
    reached.add(stop.id);
    if (!stop.ring) noRing.push(stop.what);
  }
  expect(noRing, 'a Tab stop with no visible focus').toEqual([]);
  expect(reached.size, 'every enabled control is reached by Tab').toBe(total);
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

/** The controls marked invalid, each with the visible text it names as its reason. */
export async function invalidControls(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll('main [aria-invalid="true"]')].map((el) => [
        el.id,
        (el.getAttribute('aria-describedby') ?? '')
          .split(' ')
          .map((id) => document.getElementById(id))
          .filter((message) => message !== null && message.getClientRects().length > 0)
          .map((message) => message?.textContent.trim() ?? '')
          .join(' '),
      ]),
    ),
  );
}

export interface SeenReport {
  readonly kind?: string;
  readonly name?: string;
  readonly route?: string;
  readonly state?: string;
  readonly correlationId?: string;
}

export interface Seen {
  readonly reports: SeenReport[];
  readonly urls: string[];
  readonly logs: string[];
  /** The policy violations the browser reported. */
  readonly policy: string[];
  /** The console's arguments still being read as values; await them before judging `logs`. */
  readonly pending: Promise<void>[];
}

/** Records what leaves the page from now on: request URLs, the console, and the app's reports. */
export function record(page: Page): Seen {
  const seen: Seen = { reports: [], urls: [], logs: [], policy: [], pending: [] };
  page.on('request', (request) => seen.urls.push(request.url()));
  page.on('console', (message) => {
    const text = message.text();
    seen.logs.push(text);
    // the text of a logged object is a short preview of it: its whole value is kept as well
    for (const arg of message.args()) {
      const whole = arg.jsonValue().then(
        (value: unknown) => {
          seen.logs.push(JSON.stringify(value));
        },
        () => undefined,
      );
      seen.pending.push(whole);
    }
    if (/Content Security Policy/i.test(text)) seen.policy.push(text);
    if (!text.startsWith('[fixora report]')) return;
    const value = message.args()[1];
    // a later navigation destroys the context a pending read belongs to: that report is not needed
    void value?.jsonValue().then(
      (report: SeenReport) => {
        seen.reports.push(report);
      },
      () => undefined,
    );
  });
  return seen;
}

/** Every storage entry, database name and script-readable cookie of the page, as text. */
export async function stored(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const dump = (store: Storage): string[] =>
      Array.from({ length: store.length }, (_, i) => {
        const key = store.key(i) ?? '';
        return `${key}=${store.getItem(key) ?? ''}`;
      });
    const databases = (await indexedDB.databases()).map((db) => db.name ?? '');
    return [
      ...dump(window.localStorage),
      ...dump(window.sessionStorage),
      ...databases,
      document.cookie,
    ]
      .filter((entry) => entry !== '')
      .join('\n');
  });
}

/** At 320 px with the text doubled (WCAG 1.4.4) the page itself never scrolls sideways. */
export async function expectLargeTextFits(page: Page): Promise<void> {
  const before = page.viewportSize();
  await page.setViewportSize({ width: 320, height: 800 });
  const wide = await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
    const past =
      document.documentElement.scrollWidth <= window.innerWidth
        ? []
        : [...document.querySelectorAll('body *')]
            .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1)
            .map((el) => el.outerHTML.slice(0, 80));
    document.documentElement.style.fontSize = '';
    return past;
  });
  if (before !== null) await page.setViewportSize(before);
  expect(wide, 'wider than a 320 px window with text at 200%').toEqual([]);
}
