import { readdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import AxeBuilder from '@axe-core/playwright';
import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  CONTRACTOR_ORIGIN,
  STORAGE_ORIGIN,
  expect,
  mintPrincipal,
  test,
} from '../harness/index.js';

/**
 * FIX-CON-012: the responsive and accessibility baseline of every contractor screen, in a browser,
 * at the two standard widths of the plan (D1): 320 px (WCAG reflow, the phone case) and 1280 px.
 *
 * Limitation, stated once (as `con-003-roster.spec.ts`): the E2E API composition has no control to
 * seed Supply data, so every screen, signed in or out, runs against a MOCKED API origin (`mockApi` is
 * installed for all of them); only the fixture sign-in token is real. The baseline is a property
 * of what the app draws from those answers; the server's answers are proven by the API suites.
 */
test.use({ baseURL: CONTRACTOR_ORIGIN });

const CORS = {
  'access-control-allow-origin': CONTRACTOR_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id',
};
const ORG = '33333333-3333-4333-8333-333333333333';
const USER = '55555555-5555-4555-8555-555555555555';
const OTHER = 'abcdef01-2222-4222-8222-222222222222';
const M1 = '77777777-7777-4777-8777-777777777777';
const M2 = '99999999-9999-4999-8999-999999999999';
const T1 = '0a1b2c3d-1111-4111-8111-111111111111';
const T2 = '9f8e7d6c-2222-4222-8222-222222222222';
const C1 = '88888888-8888-4888-8888-888888888888';
const C2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const REGION = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const meta = { request_id: '66666666-6666-4666-8666-666666666666' };

const PHONE = { width: 320, height: 640 } as const;
const DESKTOP = { width: 1280, height: 800 } as const;

async function answer(route: Route, status: number, body: unknown): Promise<void> {
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}

const technician = (id: string, status: string) => ({
  id,
  contractor_id: ORG,
  status,
  created_at: '2026-10-28T18:00:00.000Z',
  profile_started_at: '2026-10-30T18:00:00.000Z',
  status_changed_at: '2026-11-02T10:00:00.000Z',
  version: 2,
  service_profile_approved: status === 'ACTIVE',
});

const credential = (id: string, kind: string, over: Record<string, unknown> = {}) => ({
  id,
  contractor_id: ORG,
  technician_id: null,
  kind,
  credential_code: kind === 'INSURANCE' ? 'FIXTURE_POLICY' : 'TRADE_LICENSE',
  status: 'SUBMITTED',
  expires_at: '2031-02-03T00:00:00.000Z',
  decision_reason_code: null,
  version: 1,
  ...over,
});

/** Every Supply and Identity answer the contractor screens read, populated (the busiest state). */
function dispatch(path: string, refused: boolean): { status: number; body: unknown } {
  const ok = (data: unknown) => ({ status: 200, body: { data, meta } });
  if (path === '/me/organization-memberships') {
    return ok({
      user_id: USER,
      memberships: [
        {
          organization_membership_id: M1,
          organization_id: ORG,
          started_at: '2026-11-01T00:00:00.000Z',
          role_keys: ['contractor_admin'],
        },
      ],
    });
  }
  // FIX-MGMT-008 Part 2: the example support contact, so the support page is on screen with one
  if (path === '/support-contact') {
    return ok({
      support_contact: {
        phone: '+12025550142',
        email: 'support@fixora.example',
        hours: 'Monday to Friday, 8 am to 6 pm Central',
        placeholder: true,
      },
    });
  }
  if (path === `/contractors/${ORG}`) {
    return ok({ id: ORG, legal_name: 'Acme Plumbing & Heating Contractors LLC', version: 1 });
  }
  if (refused) {
    return {
      status: 403,
      body: {
        error: { code: 'AUTH_FORBIDDEN', message: 'x', retryable: false, details: {} },
        meta,
      },
    };
  }
  if (path === `/contractors/${ORG}/agreement`) {
    return ok({
      contractor_id: ORG,
      status: 'ACCEPTED',
      active_version_label: 'v1',
      acceptance: { version_label: 'v1', accepted_at: '2026-11-09T15:30:00.000Z' },
    });
  }
  if (path === `/contractors/${ORG}/technicians`) {
    return ok({
      contractor_id: ORG,
      technicians: [technician(T1, 'ACTIVE'), technician(T2, 'REVIEW')],
      next_after: T2,
    });
  }
  if (path === `/contractors/${ORG}/credentials`) {
    return ok({
      contractor_id: ORG,
      credentials: [
        credential(C1, 'INSURANCE'),
        credential(C2, 'LICENSE', { status: 'REJECTED', decision_reason_code: 'ILLEGIBLE' }),
      ],
    });
  }
  if (path === `/contractors/${ORG}/insurance`) return ok({ contractor_id: ORG, insurance: [] });
  if (path === `/contractors/${ORG}/job-report`) {
    const counts = (keys: readonly string[]) =>
      Object.fromEntries(keys.map((key, i) => [key, i % 3]));
    return ok({
      contractor_id: ORG,
      as_of: '2026-11-27T14:05:00.000Z',
      assignments: {
        live: 4,
        ended_by_reason: counts([
          'REQUEST_CANCELLED',
          'STAFF_TAKEOVER',
          'WORK_COMPLETED',
          'UNRECORDED',
        ]),
      },
      work_orders: {
        by_state: counts([
          'CREATED',
          'ACCEPTED',
          'TECH_REVIEW',
          'SCOPE_CONFIRMED',
          'SCHEDULED',
          'EN_ROUTE',
          'ARRIVED',
          'IN_PROGRESS',
          'COMPLETED',
          'CUSTOMER_REVIEW',
          'CLOSED',
          'SCOPE_CHANGE_PENDING',
          'CUSTOMER_APPROVED',
          'CUSTOMER_REJECTED',
          'CANCELLED',
        ]),
      },
    });
  }
  // FIX-CON-013: the state with the most on the card
  if (path === `/contractors/${ORG}/payment-setup`) {
    return ok({
      contractor_id: ORG,
      state: 'DETAILS_NEEDED',
      provider_answered_at: '2026-12-01T13:00:00.000Z',
      next_step: 'ADDRESS',
    });
  }
  // FIX-CON-013 Part 3: one unread notice of the company and one that is not about it
  if (path === '/notifications/unread-count') return ok({ unread_count: 2 });
  if (path === '/notifications') {
    const notice = (n: number, type: string, record: string, body: string) => ({
      id: `44444444-4444-4444-8444-10000000000${String(n)}`,
      notification_type: type,
      message_class: 'TRANSACTIONAL',
      topic: 'account_notices',
      related_record: { type: record, id: ORG },
      subject: 'An update from Fixora',
      body,
      created_at: '2026-12-01T12:59:00.000Z',
      delivered_at: '2026-12-01T13:00:00.000Z',
      read_at: null,
      version: 3,
    });
    return ok({
      notifications: [
        notice(1, 'PAYEE_SETUP_REQUESTED', 'ORGANIZATION', 'Somebody asked about your company.'),
        notice(2, 'APPOINTMENT_SCHEDULED', 'APPOINTMENT', 'Your visit is booked.'),
      ],
      next_after: '44444444-4444-4444-8444-100000000002',
    });
  }
  // FIX-CON-010: two payouts, so the table and the export are on screen
  if (path === `/contractors/${ORG}/payouts/v2`) {
    const row = (n: number, status: string) => ({
      payout_id: `44444444-4444-4444-8444-00000000000${String(n)}`,
      work_order_id: `66666666-6666-4666-8666-00000000000${String(n)}`,
      status,
      status_changed_at: '2026-11-30T10:00:00.000Z',
      recorded_at: '2026-11-29T09:00:00.000Z',
      amount: { amount_minor: 8200 + n, currency: 'USD' },
    });
    return ok({
      contractor_id: ORG,
      as_of: '2026-12-01T14:05:00.000Z',
      has_more: false,
      payouts: [row(1, 'HOLD'), row(2, 'PAID')],
      unfinished_jobs: [],
      pay_waiting: [],
    });
  }
  if (path === `/contractors/${ORG}/service-zone-options`) {
    return ok({
      regions: [
        { id: REGION, display_name: 'Fixture region', status: 'OPEN', postal_codes: ['55501'] },
      ],
      trades: [],
      held_retired_trades: [],
    });
  }
  if (path === `/contractors/${ORG}/service-zones`) {
    return ok({ contractor_id: ORG, technician_id: null, version: 1, zones: [] });
  }
  if (path === `/organizations/${ORG}/members`) {
    return ok({
      organization_id: ORG,
      members: [
        {
          organization_membership_id: M1,
          user_id: USER,
          role_keys: ['contractor_admin'],
          started_at: '2026-11-01T00:00:00.000Z',
        },
        {
          organization_membership_id: M2,
          user_id: OTHER,
          role_keys: ['technician'],
          started_at: '2026-11-01T00:00:00.000Z',
        },
      ],
    });
  }
  const tech = /^\/technicians\/([0-9a-f-]+)(\/[a-z-]+)?$/.exec(path);
  if (tech !== null) {
    const id = tech[1] ?? T1;
    switch (tech[2]) {
      case undefined:
        return ok(technician(id, 'ACTIVE'));
      case '/eligibility':
        return ok({
          technician_id: id,
          eligible: false,
          reason_codes: ['NO_ACTIVE_POLICY'],
          policy_name: null,
          policy_version: null,
        });
      case '/credentials':
        return ok({
          technician_id: id,
          credentials: [credential(C1, 'LICENSE', { technician_id: id })],
        });
      case '/skills':
        return ok({ technician_id: id, skill_ids: [] });
      case '/availability':
        return ok({
          technician_id: id,
          version: 1,
          windows: [{ starts_at: '2026-11-12T14:00:00.000Z', ends_at: '2026-11-12T22:00:00.000Z' }],
        });
      case '/service-zones':
        return ok({ contractor_id: ORG, technician_id: id, version: 1, zones: [] });
      default:
        break;
    }
  }
  return {
    status: 404,
    body: { error: { code: 'NOT_FOUND', message: 'x', retryable: false, details: {} }, meta },
  };
}

async function mockApi(page: Page, refused = false): Promise<void> {
  await page.route(`${STORAGE_ORIGIN}/**`, (route) => route.fulfill({ status: 200, body: '' }));
  await page.route(`${API_ORIGIN}/api/v1/**`, (route) => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
    const result = dispatch(path, refused);
    return answer(route, result.status, result.body);
  });
}

async function signIn(page: Page): Promise<void> {
  const principal = await mintPrincipal('homeowner');
  await page.goto('/sign-in');
  await page.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/dashboard$/);
}

async function axe(page: Page, where: string): Promise<void> {
  // a client-side navigation re-renders the head: wait for the title, so a scan in that gap does
  // not report `document-title` (a page with no title still fails here)
  await expect(page).toHaveTitle(/\S/);
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
    `axe violations ${where}`,
  ).toEqual([]);
}

/** Sizes of every visible interactive control that is not an inline link in running text. */
async function smallTargets(page: Page, minimum: number): Promise<string[]> {
  return page.evaluate((min) => {
    const found: string[] = [];
    const selector = 'a[href], button, input, select, textarea, summary, [role="button"]';
    for (const element of document.querySelectorAll<HTMLElement>(selector)) {
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue; // not rendered
      if (element.classList.contains('skip')) continue; // off-screen until focused (own test)
      if (element instanceof HTMLInputElement && ['checkbox', 'radio'].includes(element.type)) {
        const label = element.closest('label');
        const area = (label ?? element).getBoundingClientRect();
        if (area.height >= min) continue;
      }
      // an inline link inside a sentence is exempt (WCAG 2.5.8 inline exception)
      if (element.tagName === 'A' && element.closest('p, li, dd') !== null) {
        const parent = element.parentElement;
        // separator-only siblings ("|", dots, whitespace) are not running text
        const text = (parent?.textContent ?? '')
          .replace(element.textContent, '')
          .replace(/[\s|/\\,.·•–—-]+/g, '');
        // a link that carries the stand-alone class is always measured
        const standAlone = element.classList.contains('action-link');
        if (text.length > 0 && !standAlone && element.closest('nav') === null) continue;
      }
      if (box.height < min || box.width < min) {
        const name = (element.getAttribute('aria-label') ?? element.textContent).trim();
        found.push(
          `${element.tagName.toLowerCase()} "${name.slice(0, 30)}" ${String(Math.round(box.width))}x${String(Math.round(box.height))}`,
        );
      }
    }
    return found;
  }, minimum);
}

async function overflow(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const wide: string[] = [];
    if (document.documentElement.scrollWidth > width) {
      for (const element of document.body.querySelectorAll<HTMLElement>('*')) {
        const right = element.getBoundingClientRect().right;
        if (right > width + 1 && element.closest('[data-scroll-region]') === null) {
          wide.push(
            `${element.tagName.toLowerCase()}.${element.className} right=${String(Math.round(right))}`,
          );
        }
      }
      wide.unshift(
        `scrollWidth ${String(document.documentElement.scrollWidth)} > ${String(width)}`,
      );
    }
    return wide.slice(0, 6);
  });
}

async function structure(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = [];
    const headings = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].map((h) =>
      Number(h.tagName.slice(1)),
    );
    if (headings.filter((level) => level === 1).length !== 1) problems.push('not exactly one h1');
    headings.forEach((level, index) => {
      if (index > 0 && level > (headings[index - 1] ?? 0) + 1)
        problems.push(`heading skips to h${String(level)}`);
    });
    if (document.querySelectorAll('main').length !== 1) problems.push('not exactly one main');
    for (const nav of document.querySelectorAll('nav')) {
      if (!nav.hasAttribute('aria-label') && !nav.hasAttribute('aria-labelledby')) {
        problems.push('nav without a name');
      }
    }
    if (document.documentElement.lang === '') problems.push('html lang missing');
    return problems;
  });
}

interface Screen {
  readonly name: string;
  readonly path: string;
  readonly signedIn: boolean;
  /** Wait for the screen's data, so the busiest state is the one scanned. */
  readonly ready: (page: Page) => Promise<void>;
  /** Data the busiest state must show, so a mock drift cannot pass the scan on a thin error state. */
  readonly marker?: { readonly selector: string; readonly min: number };
}

const heading = (name: string | RegExp) => async (page: Page) => {
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  await expect(page.getByText(/^Loading/)).toHaveCount(0);
};

const SCREENS: readonly Screen[] = [
  { name: 'entry', path: '/', signedIn: false, ready: heading(/./) },
  { name: 'sign-in', path: '/sign-in', signedIn: false, ready: heading(/./) },
  {
    name: 'invitation hand-off',
    path: '/organization-invitations/accept',
    signedIn: false,
    ready: heading(/./),
  },
  {
    name: 'dashboard',
    path: '/dashboard',
    signedIn: true,
    ready: async (page) => {
      await heading(/./)(page);
      await expect(page.getByTestId('to-do')).not.toHaveAttribute('data-phase', 'loading');
    },
    // the license that was not accepted and the technician who is not active yet
    marker: { selector: '[data-testid="to-do-item"]', min: 2 },
  },
  { name: 'profile', path: '/profile', signedIn: true, ready: heading(/./) },
  { name: 'team', path: '/team', signedIn: true, ready: heading(/./) },
  {
    name: 'roster',
    path: '/technicians',
    signedIn: true,
    ready: heading(/./),
    marker: { selector: 'ul.roster > li', min: 2 },
  },
  {
    name: 'technician detail',
    path: `/technicians/${T1}`,
    signedIn: true,
    ready: heading(/^Profile started /),
    marker: { selector: '[data-testid="eligibility"]', min: 1 },
  },
  { name: 'invite technician', path: '/technicians/invite', signedIn: true, ready: heading(/./) },
  { name: 'members', path: '/technicians/members', signedIn: true, ready: heading(/./) },
  { name: 'availability', path: '/availability', signedIn: true, ready: heading(/./) },
  { name: 'service areas', path: '/service-zones', signedIn: true, ready: heading(/./) },
  {
    name: 'credentials',
    path: '/credentials',
    signedIn: true,
    ready: heading(/./),
    marker: { selector: 'ul[aria-label="Credentials"] > li', min: 2 },
  },
  { name: 'insurance', path: '/insurance', signedIn: true, ready: heading(/./) },
  { name: 'support', path: '/support', signedIn: true, ready: heading('Support') },
  {
    name: 'job report',
    path: '/jobs',
    signedIn: true,
    ready: heading('Jobs'),
    marker: { selector: 'table.counts tbody tr', min: 20 },
  },
  {
    name: 'payout report',
    path: '/payouts',
    signedIn: true,
    ready: heading('Payouts'),
    marker: { selector: '[data-testid="payout-row"]', min: 2 },
  },
  {
    name: 'notifications',
    path: '/notifications',
    signedIn: true,
    ready: heading('Notifications'),
    marker: { selector: '[data-testid="notification"]', min: 2 },
  },
];

/** The route table must name every page the app serves (a new screen cannot skip the baseline). */
test('every contractor page is in the baseline table', () => {
  const root = resolve(
    fileURLToPath(new URL('.', import.meta.url)),
    '../../../../apps/contractor/src/app',
  );
  const pages: string[] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = resolve(dir, entry);
      if (statSync(full).isDirectory()) {
        if (entry === 'health') continue; // the probe, not a screen
        walk(full, `${prefix}/${entry}`);
      } else if (entry === 'page.tsx') {
        pages.push(prefix === '' ? '/' : prefix);
      }
    }
  };
  walk(root, '');
  const listed = SCREENS.map((s) => s.path.replace(T1, '[technicianId]'));
  expect([...pages].sort()).toEqual([...new Set(listed)].sort());
});

for (const viewport of [PHONE, DESKTOP]) {
  for (const screen of SCREENS) {
    test(`baseline at ${String(viewport.width)}px: ${screen.name}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await mockApi(page);
      if (screen.signedIn) await signIn(page);
      await page.goto(screen.path);
      await screen.ready(page);
      if (screen.marker !== undefined) {
        expect(
          await page.locator(screen.marker.selector).count(),
          `${screen.name}: data rows shown`,
        ).toBeGreaterThanOrEqual(screen.marker.min);
      }
      const scan = async (state: string) => {
        await axe(page, `${screen.name}${state} @${String(viewport.width)}`);
        expect.soft(await overflow(page), `horizontal overflow${state}`).toEqual([]);
        expect.soft(await structure(page), `document structure${state}`).toEqual([]);
        if (viewport.width === PHONE.width) {
          expect.soft(await smallTargets(page, 44), `targets under 44 px${state}`).toEqual([]);
        }
      };
      await scan('');
      // a form or an explanation that is closed until asked for is held to the same baseline
      const closed = page.locator('main details:not([open]) > summary');
      const collapsed = page.locator('main button[aria-expanded="false"]');
      if ((await closed.count()) + (await collapsed.count()) > 0) {
        for (const button of await collapsed.all()) await button.click();
        await page.locator('main details').evaluateAll((panels) => {
          for (const panel of panels) (panel as HTMLDetailsElement).open = true;
        });
        await expect(closed).toHaveCount(0);
        await scan(' (opened)');
      }
    });
  }
}

test('baseline at 320px: a refused company screen (error state)', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await mockApi(page, true);
  await signIn(page);
  for (const path of ['/technicians', '/credentials', '/availability', '/jobs', '/payouts']) {
    await page.goto(path);
    await expect(page.getByRole('alert').or(page.getByRole('status')).first()).toBeVisible();
    await axe(page, `refused ${path}`);
    expect(await overflow(page), 'horizontal overflow').toEqual([]);
    expect(await structure(page), 'document structure').toEqual([]);
  }
});

test('keyboard: the skip link is the first stop and lands in the main landmark', async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  await mockApi(page);
  await signIn(page);
  await page.goto('/profile');
  await page.getByRole('heading', { level: 1 }).waitFor();
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
  });
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeVisible();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  const inMain = await page.evaluate(() =>
    document.querySelector('main')?.contains(document.activeElement),
  );
  expect(inMain, 'focus after the skip link is inside main').toBe(true);
});

test('keyboard: Tab visits the navigation links in their reading order', async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await mockApi(page);
  await signIn(page);
  await page.goto('/dashboard');
  await page.getByRole('heading', { level: 1 }).waitFor();
  const expected = await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link')
    .allTextContents();
  expect(expected.length).toBeGreaterThan(3);
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
  });
  await page.keyboard.press('Tab'); // the skip link
  await page.keyboard.press('Tab'); // the brand link
  const visited: string[] = [];
  await expected.reduce(async (previous) => {
    await previous;
    await page.keyboard.press('Tab');
    visited.push(await page.evaluate(() => document.activeElement?.textContent.trim() ?? ''));
  }, Promise.resolve());
  expect(visited).toEqual(expected.map((text) => text.trim()));
});

test('keyboard: every stop on the dashboard and roster shows a focus indicator', async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  await mockApi(page);
  await signIn(page);
  for (const path of ['/dashboard', '/technicians', '/service-zones']) {
    await page.goto(path);
    await page.getByRole('heading', { level: 1 }).waitFor();
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });
    const lacking: string[] = [];
    for (let stop = 0; stop < 40; stop += 1) {
      await page.keyboard.press('Tab');
      const state = await page.evaluate(() => {
        const element = document.activeElement;
        if (element === null || element === document.body) return null;
        const style = getComputedStyle(element);
        const visible =
          (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0) ||
          style.boxShadow !== 'none';
        return {
          label: `${element.tagName.toLowerCase()} ${element.textContent.trim().slice(0, 24)}`,
          visible,
        };
      });
      if (state === null) break;
      if (!state.visible) lacking.push(state.label);
    }
    expect(lacking, `${path}: stops without a focus indicator`).toEqual([]);
  }
});

test('keyboard: after a client-side navigation focus is placed on the new page', async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  await mockApi(page);
  await signIn(page);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Service areas' })
    .click();
  await expect(page).toHaveURL(/\/service-zones$/);
  await page.getByRole('heading', { name: 'Service areas', level: 1 }).waitFor();
  const placed = await page.evaluate(() => {
    const element = document.activeElement;
    return element !== null && (element.tagName === 'H1' || element.tagName === 'MAIN');
  });
  expect(placed, 'focus moved to the new heading or main').toBe(true);
});

test('status and failure regions are announced, not only drawn', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await mockApi(page, true);
  await signIn(page);
  await page.goto('/technicians');
  const live = page.locator(
    '[role="alert"]:not(#__next-route-announcer__), [role="status"], [aria-live]:not(#__next-route-announcer__)',
  );
  await expect(live.first()).toBeVisible();
  await expect(live.first()).not.toBeEmpty();
});

test('reduced motion: nothing animates or transitions under the user preference', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize(PHONE);
  await mockApi(page);
  await signIn(page);
  await page.goto('/technicians');
  await page.getByRole('heading', { level: 1 }).waitFor();
  const moving = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('body *')]
      .filter((element) => {
        const style = getComputedStyle(element);
        const animated =
          style.animationName !== 'none' && parseFloat(style.animationDuration) > 0.01;
        const transitioned = parseFloat(style.transitionDuration) > 0.01;
        return animated || transitioned;
      })
      .map((element) => element.tagName.toLowerCase()),
  );
  expect(moving).toEqual([]);
});
