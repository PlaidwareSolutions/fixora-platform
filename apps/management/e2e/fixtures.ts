import AxeBuilder from '@axe-core/playwright';
import { type CDPSession, type Locator, type Page, expect, test as base } from '@playwright/test';
import {
  type MeAnswer,
  type StaffSessionStubOptions,
  type Stubs,
  resetStaffSessionStubs,
} from '@fixora/test-utils/staff-session-stubs';

import { API_PORT, PROVIDER_PORT, WEB_ORIGIN } from './playwright.config';

export { TOTP_CODE, TOTP_RECOVERY, TOTP_SECRET } from '@fixora/test-utils/staff-session-stubs';
export type {
  ApiAnswer,
  ApiRequestView,
  MeAnswer,
  Stubs,
} from '@fixora/test-utils/staff-session-stubs';

/**
 * Stubs of the identity provider's backend API and of the API (FIX-OPSW-001 review M2; FIX-SEC-005
 * M9; FIX-MGMT-001 D15; shared with the operations suite since Part 2, `@fixora/test-utils/staff-session-stubs`). With the backend-for-frontend both are called by the management app's Next.js server, not by
 * the browser, so the stubs are two HTTP servers on loopback ports inside the Playwright worker
 * process (one worker), which the server under test is configured with (`playwright.config.ts`).
 * Each test's `stub()` gives the servers that test's state. The provider's answers follow the shapes
 * its public reference documents for the calls the server adapter makes; they are unverified against
 * a live project, like the adapter itself (G-SEC-005-1).
 */

const ENTRY = 'policy-version.read';

export const STAFF_ME: MeAnswer = {
  status: 200,
  body: {
    data: {
      registered: true,
      user_id: '11111111-1111-4111-8111-111111111111',
      account_status: 'ACTIVE',
      version: 1,
      households: [],
      permissions: [ENTRY],
    },
    meta: {},
  },
};

export const HOMEOWNER_ME: MeAnswer = {
  status: 200,
  body: {
    data: {
      registered: true,
      user_id: '22222222-2222-4222-8222-222222222222',
      account_status: 'ACTIVE',
      version: 1,
      households: [
        { household_id: '33333333-3333-4333-8333-333333333333', household_role: 'owner' },
      ],
      permissions: ['account.read'],
    },
    meta: {},
  },
};

export const FORBIDDEN_ME: MeAnswer = {
  status: 403,
  body: { error: { code: 'AUTH_FORBIDDEN', message: 'x', retryable: false, details: {} } },
};

/**
 * `test` fails a test that logs a browser console error or throws a page error, unless the test
 * declares it expected (`expectConsoleErrors(pattern)`): a provider or API shape the stubs get wrong
 * shows up as a console error, not as a silent pass.
 */
export const test = base.extend<{ consoleErrors: string[] }>({
  consoleErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      page.on('pageerror', (error) => {
        errors.push(error.message);
      });
      await use(errors);
      const allowed = test
        .info()
        .annotations.filter((note) => note.type === 'expect-console-errors')
        .map((note) => new RegExp(note.description ?? '$^'));
      const unexpected = errors.filter((text) => !allowed.some((pattern) => pattern.test(text)));
      expect(unexpected, 'unexpected browser console errors').toEqual([]);
    },
    { auto: true },
  ],
});

/** Declares the console errors a test expects (the browser's own report of a 4xx or 5xx it was sent). */
export function expectConsoleErrors(pattern: RegExp): void {
  test.info().annotations.push({ type: 'expect-console-errors', description: pattern.source });
}

/** Requests the browser itself sent, for the transport checks (FIX-SEC-005 AC-11). */
export interface BrowserRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
}

/** Records every request the page sends from now on. */
export function recordBrowserRequests(page: Page): BrowserRequest[] {
  const seen: BrowserRequest[] = [];
  page.on('request', (request) => {
    seen.push({ url: request.url(), method: request.method(), headers: request.headers() });
  });
  return seen;
}

/** The application origin, for specs that address its own routes. */
export const APP_ORIGIN = WEB_ORIGIN;

/** The Management stubs (P2-D5): the API's second admission read is the policy list (FIX-MGMT-001 D4). */
const STUBS: StaffSessionStubOptions = Object.freeze({
  apiPort: API_PORT,
  providerPort: PROVIDER_PORT,
  admission: {
    path: '/api/v1/manage/policies',
    body: { data: { policies: [] }, meta: {} },
  },
});

export async function stub(page: Page, me: MeAnswer): Promise<Stubs> {
  const stubs = await resetStaffSessionStubs(STUBS, me);
  // each test starts with no session cookie of an earlier test (one browser context per test anyway)
  await page.context().clearCookies();
  return stubs;
}

/** Signs in through the real form: email, then the code. */
export async function signInWithEmailCode(page: Page): Promise<void> {
  await page.getByLabel('Work email').fill('staff@example.test');
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await page.getByLabel('The code we emailed you').fill('123456');
  await page.getByRole('button', { name: 'Continue' }).click();
}

/**
 * Opens every closed part of the screen as a person does, by its own line: the changes, the tools
 * and the notes. A screen shows its records first, and each change is one line until it is opened.
 */
export async function openAll(page: Page): Promise<void> {
  const closed = page.locator('main details:not([open]) > summary');
  while ((await closed.count()) > 0) await closed.first().click();
}

/** The panel of a command that a read has yet to offer: waits for it, then opens it like the rest. */
export async function openPanel(page: Page, id: string): Promise<void> {
  await page.locator(`[data-action="${id}"]`).waitFor({ state: 'attached' });
  await openAll(page);
}

/**
 * The browser's title names the screen that is shown: one title, the page's own h1 and the app
 * (G-OPSW-015-3). Two pages differ: the home, and a campaign, whose name is not kept in the history.
 */
export async function expectTitle(page: Page): Promise<void> {
  const shown = async (): Promise<string> => {
    const h1 = (await page.locator('h1').first().innerText()).replace(/\.$/, '');
    const kind = await page.locator('.page-head .kind').allInnerTexts();
    const name = h1 === 'Management' ? 'Home' : kind.includes('Campaign') ? 'Campaign' : h1;
    return `${name} - Fixora management`;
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
  await focusTop(page);
  await page.keyboard.press('Tab');
  await expect(page.locator('a.skip'), 'the skip link is the first stop').toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  const past = await page.evaluate(
    () => document.activeElement?.closest('main') !== null && document.activeElement !== null,
  );
  expect(past, 'the skip link passes the header').toBe(true);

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

/** axe with the WCAG 2.2 AA rule tags (OD-W8-26 A), on the page as it is now. */
export async function axe(page: Page): Promise<void> {
  await expectTitle(page);
  // for somebody who asked their computer for less motion, nothing moves
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const problems = await structure(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  expect(problems, 'headings, landmarks, names and motion').toEqual([]);
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
    'axe violations',
  ).toEqual([]);
}

/** Whether the picker button has a ring, which the page's own scripts cannot see: it is the browser's part. */
async function buttonRing(cdp: CDPSession, field: Locator): Promise<string> {
  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
  const id = await field.getAttribute('id');
  type Node = typeof root;
  const all = (node: Node): Node[] => [
    node,
    ...[...(node.children ?? []), ...(node.shadowRoots ?? [])].flatMap(all),
  ];
  const has = (node: Node, name: string, value: string | null): boolean =>
    (node.attributes ?? []).some(
      (a, i, list) => i % 2 === 0 && a === name && list[i + 1] === value,
    );
  const host = all(root).find((node) => has(node, 'id', id));
  const button = (host === undefined ? [] : all(host)).find((node) =>
    has(node, 'pseudo', '-webkit-calendar-picker-indicator'),
  );
  if (button === undefined) return 'not found';
  const { computedStyle } = await cdp.send('CSS.getComputedStyleForNode', {
    nodeId: button.nodeId,
  });
  const of = (name: string) => computedStyle.find((style) => style.name === name)?.value ?? '';
  return of('outline-style') !== 'none' && parseFloat(of('outline-width')) > 0 ? 'ring' : 'no ring';
}

/**
 * Tabs through a date or time field, whose parts and picker button are stops of their own: at each
 * one the field shows the focus ring, and the button its own as well, which the browser draws
 * (WCAG 2.4.7). On the button the field does not match `:focus`.
 */
export async function expectPickerFocus(field: Locator): Promise<void> {
  await field.focus();
  const cdp = await field.page().context().newCDPSession(field.page());
  const stops = new Set<string>();
  // a date and time field has the most: six parts and the button
  for (let press = 0; press < 10; press += 1) {
    const stop = await field.evaluate((el) => {
      if (document.activeElement !== el) return undefined;
      const { outlineStyle, outlineWidth } = getComputedStyle(el);
      const ring = outlineStyle !== 'none' && parseFloat(outlineWidth) > 0 ? 'ring' : 'no ring';
      return { part: el.matches(':focus'), ring };
    });
    if (stop === undefined) break;
    stops.add(
      stop.part
        ? `part: field ${stop.ring}`
        : `button: field ${stop.ring}, button ${await buttonRing(cdp, field)}`,
    );
    await field.page().keyboard.press('Tab');
  }
  await cdp.detach();
  expect([...stops]).toEqual(['part: field ring', 'button: field ring, button ring']);
}

/**
 * Signs the person out by clearing the cookies. The page is left first: a page still open can send
 * one more read, which would reach the stub with no credential. That is the test's doing, not the
 * screen's.
 */
export async function signOut(page: Page): Promise<void> {
  await page.goto('about:blank');
  await page.context().clearCookies();
}

/**
 * Holds the reads whose path ends so until the returned function lets them go; they are then answered
 * as the stub says at that moment. Later reads are not held.
 */
export async function holdReads(page: Page, end: string): Promise<() => void> {
  const waiting: (() => void)[] = [];
  let held = true;
  await page.route(
    (url) => url.pathname.endsWith(end),
    async (route) => {
      if (held && route.request().method() === 'GET')
        await new Promise<void>((resolve) => {
          waiting.push(resolve);
        });
      await route.fallback();
    },
  );
  return () => {
    held = false;
    for (const go of waiting) go();
  };
}
