import { type Page, expect } from '@playwright/test';

import { ACCESS_ME, AccessStub, NO_ACCESS_ME, PERSON } from '../access-stub';
import { AUDIT_ME, AuditStub, NO_AUDIT_ME } from '../audit-stub';
import {
  type ApiAnswer,
  type ApiRequestView,
  type MeAnswer,
  axe,
  expectConsoleErrors,
  signInWithEmailCode,
  stub,
  test,
} from '../fixtures';
import { ADMIN_ME, GeographyStub, NO_GEOGRAPHY_ME } from '../geography-stub';
import { POLICY_ADMIN_ME, PoliciesStub, VETO } from '../policies-stub';
import { NO_TRADES_ME, TRADES_ME, TradesStub } from '../trades-stub';

/**
 * The privileged baseline (FIX-MGMT-015 Part 1, D-3; specification sections 16 and 22 items 2, 4,
 * 6 and 7): every Management screen, in each state it can be in, passes axe (WCAG 2.2 AA tags,
 * OD-W8-26 A). For each screen: ready; its own read failing (the refusal is an alert carrying the
 * support reference, the correlation id); the page refused to an account without its key; and
 * offline (actions off, a notice). The stubs are the screens' own. Rule R-1: stubs only.
 */

const NIL = '00000000-0000-4000-8000-000000000000';
const failure: ApiAnswer = {
  status: 500,
  body: {
    error: { code: 'INTERNAL_ERROR', message: 'SERVER PROSE', retryable: true, details: {} },
    meta: { request_id: NIL, correlation_id: NIL },
  },
};

interface Screen {
  readonly name: string;
  readonly path: string;
  readonly heading: string | RegExp;
  readonly me: MeAnswer;
  /** An account admitted to the shell without this screen's key; none when the entry key opens it. */
  readonly refusedMe: MeAnswer | undefined;
  readonly handler: () => (request: ApiRequestView) => ApiAnswer | undefined;
  /** The screen's own read (never the admission reads). */
  readonly read: RegExp;
}

const SCREENS: readonly Screen[] = [
  {
    name: 'markets',
    path: '/manage/markets',
    heading: 'Markets',
    me: ADMIN_ME,
    refusedMe: NO_GEOGRAPHY_ME,
    handler: () => new GeographyStub().handler,
    read: /^\/api\/v1\/manage\/markets$/,
  },
  {
    name: 'trades',
    path: '/manage/trades',
    heading: 'Trades and skills',
    me: TRADES_ME,
    refusedMe: NO_TRADES_ME,
    handler: () => new TradesStub().handler,
    read: /^\/api\/v1\/manage\/trades$/,
  },
  {
    name: 'policy',
    path: `/manage/policies/${encodeURIComponent(VETO)}`,
    heading: `Policy ${VETO}`,
    me: POLICY_ADMIN_ME,
    // the policy pages need only the entry key: an account in the shell can always read them
    refusedMe: undefined,
    handler: () => new PoliciesStub().handler,
    read: /^\/api\/v1\/manage\/policies\/[^/]+\/versions$/,
  },
  {
    name: 'access',
    path: '/manage/access',
    heading: 'Accounts and access',
    me: ACCESS_ME,
    refusedMe: NO_ACCESS_ME,
    handler: () => new AccessStub().handler,
    read: /^\/api\/v1\/manage\/users$/,
  },
  {
    name: 'account',
    path: `/manage/access/${PERSON}`,
    heading: /./,
    me: ACCESS_ME,
    refusedMe: NO_ACCESS_ME,
    handler: () => new AccessStub().handler,
    read: new RegExp(`^/api/v1/manage/users/${PERSON}$`),
  },
  {
    name: 'audit',
    path: '/manage/audit',
    heading: 'Audit history',
    me: AUDIT_ME,
    refusedMe: NO_AUDIT_ME,
    handler: () => new AuditStub().handler,
    read: /^\/api\/v1\/manage\/audit$/,
  },
];

async function enter(
  page: Page,
  path: string,
  me: MeAnswer,
  handler: (request: ApiRequestView) => ApiAnswer | undefined,
): Promise<void> {
  const stubs = await stub(page, me);
  stubs.handler = handler;
  await page.goto(path);
  await signInWithEmailCode(page);
}

const h1 = (page: Page, name: string | RegExp) => page.getByRole('heading', { level: 1, name });

test.describe('every Management screen in every state passes axe (FIX-MGMT-015 D-3)', () => {
  test('the home page, ready and offline', async ({ page, context }) => {
    expectConsoleErrors(/ERR_INTERNET_DISCONNECTED/);
    await enter(page, '/manage', ADMIN_ME, new GeographyStub().handler);
    await expect(h1(page, 'Management')).toBeVisible();
    await axe(page);
    await context.setOffline(true);
    await expect(page.getByRole('status').or(page.getByRole('alert')).first()).toBeVisible();
    await axe(page);
    await context.setOffline(false);
  });

  for (const screen of SCREENS) {
    test(`${screen.name}: ready, offline, its read failing, and refused`, async ({
      page,
      context,
    }) => {
      expectConsoleErrors(/Failed to load resource|ERR_INTERNET_DISCONNECTED/);
      // ready
      await enter(page, screen.path, screen.me, screen.handler());
      await expect(h1(page, screen.heading)).toBeVisible();
      await expect(page.getByRole('status', { name: /Reading/ })).toHaveCount(0);
      await axe(page);

      // offline: actions off, a notice
      await context.setOffline(true);
      await expect(page.locator('button:enabled', { hasText: 'Review and confirm' })).toHaveCount(
        0,
      );
      await axe(page);
      await context.setOffline(false);

      // its own read failing: an alert with the support reference (the correlation id)
      const ready = screen.handler();
      await enter(page, screen.path, screen.me, (request) =>
        request.method === 'GET' && screen.read.test(request.path) ? failure : ready(request),
      );
      const alert = page.locator('[data-refusal]').first();
      await expect(alert).toBeVisible();
      await expect(alert).toHaveAttribute('role', 'alert');
      await expect(alert.getByTestId('support-reference')).not.toBeEmpty();
      await axe(page);

      // refused: an account admitted to the shell without the screen's key
      if (screen.refusedMe === undefined) return;
      await enter(page, screen.path, screen.refusedMe, screen.handler());
      await expect(page.getByText('You do not have access to this page')).toBeVisible();
      await axe(page);
    });
  }
});
