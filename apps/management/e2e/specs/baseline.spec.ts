import { type Page, expect } from '@playwright/test';

import { ACCESS_ME, AccessStub, NO_ACCESS_ME, PERSON } from '../access-stub';
import { AUDIT_ME, AuditStub, NO_AUDIT_ME } from '../audit-stub';
import {
  type ApiAnswer,
  type ApiRequestView,
  type MeAnswer,
  axe,
  expectConsoleErrors,
  openAll,
  signInWithEmailCode,
  stub,
  test,
} from '../fixtures';
import { EcosystemStub, NO_PARTNERS_ME, PARTNERS_ME } from '../ecosystem-stub';
import { AI_ME, AiStub, NO_AI_ME } from '../ai-stub';
import { ANALYTICS_ME, AnalyticsStub, NO_ANALYTICS_ME } from '../analytics-stub';
import { CAMPAIGNS_ME, CampaignsStub, NO_CAMPAIGNS_ME, SEEDED_CAMPAIGN } from '../campaigns-stub';
import { CONFIG_ME, ConfigStub, NO_CONFIG_ME } from '../config-stub';
import { FLAGS_ME, FlagsStub, NO_FLAGS_ME } from '../flags-stub';
import { ADMIN_ME, GeographyStub, NO_GEOGRAPHY_ME } from '../geography-stub';
import { POLICY_ADMIN_ME, PRICING_ME, PoliciesStub, VETO, pricingStub } from '../policies-stub';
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
  /** A warning that protects someone: seen with nothing opened. */
  readonly guard?: string;
  readonly me: MeAnswer;
  /** An account admitted to the shell without this screen's key; none when the entry key opens it. */
  readonly refusedMe: MeAnswer | undefined;
  readonly handler: () => (request: ApiRequestView) => ApiAnswer | undefined;
  /** The screen's own read (never the admission reads). */
  readonly read: RegExp;
  /** The error report its failing read sends (the README's analytics catalogue). */
  readonly failedReport: string;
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
    failedReport: 'markets_load_failed',
  },
  {
    name: 'trades',
    path: '/manage/trades',
    guard: 'can only be retired, never renamed or deleted',
    heading: 'Trades and skills',
    me: TRADES_ME,
    refusedMe: NO_TRADES_ME,
    handler: () => new TradesStub().handler,
    read: /^\/api\/v1\/manage\/trades$/,
    failedReport: 'trades_load_failed',
  },
  {
    name: 'policy',
    path: `/manage/policies/${encodeURIComponent(VETO)}`,
    heading: 'Deletion veto window',
    me: POLICY_ADMIN_ME,
    // the policy pages need only the entry key: an account in the shell can always read them
    refusedMe: undefined,
    handler: () => new PoliciesStub().handler,
    read: /^\/api\/v1\/manage\/policies\/[^/]+\/versions$/,
    failedReport: 'policy_versions_load_failed',
  },
  {
    name: 'pricing',
    path: '/manage/pricing',
    guard: 'Nobody has approved a real price yet',
    heading: 'Lowest job prices',
    me: PRICING_ME,
    refusedMe: NO_TRADES_ME,
    handler: () => pricingStub().handler,
    read: /^\/api\/v1\/manage\/policies\/[^/]+\/versions$/,
    failedReport: 'price_list_load_failed',
  },
  {
    name: 'config',
    path: '/manage/config',
    guard: 'Only example contacts can be entered here',
    heading: 'Support contact',
    me: CONFIG_ME,
    refusedMe: NO_CONFIG_ME,
    handler: () => new ConfigStub().handler,
    read: /^\/api\/v1\/manage\/business-settings$/,
    failedReport: 'config_load_failed',
  },
  {
    name: 'partners',
    path: '/manage/partners',
    guard: 'No secret is entered or shown here',
    heading: 'Partners and integrations',
    me: PARTNERS_ME,
    refusedMe: NO_PARTNERS_ME,
    handler: () => new EcosystemStub().handler,
    read: /^\/api\/v1\/manage\/partners$/,
    failedReport: 'partners_load_failed',
  },
  {
    name: 'flags',
    path: '/manage/flags',
    guard: 'never grants a permission, records consent or replaces a safety',
    heading: 'Feature flags',
    me: FLAGS_ME,
    refusedMe: NO_FLAGS_ME,
    handler: () => new FlagsStub().handler,
    read: /^\/api\/v1\/manage\/feature-flags$/,
    failedReport: 'flags_load_failed',
  },
  {
    name: 'ai',
    path: '/manage/ai',
    guard: 'a person still reviews the result where review is required',
    heading: 'AI versions',
    me: AI_ME,
    refusedMe: NO_AI_ME,
    handler: () => new AiStub().handler,
    read: /^\/api\/v1\/manage\/ai-rollouts(\?|$)/,
    failedReport: 'ai_load_failed',
  },
  {
    name: 'campaigns',
    path: '/manage/campaigns',
    guard: 'against their consent, only when a campaign run starts',
    heading: 'Campaigns',
    me: CAMPAIGNS_ME,
    refusedMe: NO_CAMPAIGNS_ME,
    handler: () => CampaignsStub.seeded().handler,
    read: /^\/api\/v1\/manage\/growth\/campaigns(\?|$)/,
    failedReport: 'campaigns_load_failed',
  },
  {
    name: 'campaign',
    path: `/manage/campaigns/${SEEDED_CAMPAIGN}`,
    heading: 'Autumn heating check',
    me: CAMPAIGNS_ME,
    refusedMe: NO_CAMPAIGNS_ME,
    handler: () => CampaignsStub.seeded().handler,
    read: new RegExp(`^/api/v1/manage/growth/campaigns/${SEEDED_CAMPAIGN}$`),
    failedReport: 'campaign_load_failed',
  },
  {
    name: 'analytics',
    path: '/manage/analytics',
    heading: 'Analytics',
    me: ANALYTICS_ME,
    refusedMe: NO_ANALYTICS_ME,
    handler: () => new AnalyticsStub().handler,
    read: /^\/api\/v1\/manage\/analytics\/catalog$/,
    failedReport: 'analytics_load_failed',
  },
  {
    name: 'analytics metric',
    path: '/manage/analytics/SAFETY_ESCALATIONS',
    heading: 'Safety escalations',
    me: ANALYTICS_ME,
    refusedMe: NO_ANALYTICS_ME,
    handler: () => new AnalyticsStub().handler,
    read: /^\/api\/v1\/manage\/analytics\/metrics\/SAFETY_ESCALATIONS$/,
    failedReport: 'analytics_metric_load_failed',
  },
  {
    name: 'access',
    path: '/manage/access',
    guard: 'every reveal of contact addresses is recorded',
    heading: 'Accounts and access',
    me: ACCESS_ME,
    refusedMe: NO_ACCESS_ME,
    handler: () => new AccessStub().handler,
    read: /^\/api\/v1\/manage\/users$/,
    failedReport: 'access_read',
  },
  {
    name: 'account',
    path: `/manage/access/${PERSON}`,
    heading: /./,
    me: ACCESS_ME,
    refusedMe: NO_ACCESS_ME,
    handler: () => new AccessStub().handler,
    read: new RegExp(`^/api/v1/manage/users/${PERSON}$`),
    failedReport: 'account_read',
  },
  {
    name: 'audit',
    path: '/manage/audit',
    guard: 'Reading this history is recorded',
    heading: 'Audit history',
    me: AUDIT_ME,
    refusedMe: NO_AUDIT_ME,
    handler: () => new AuditStub().handler,
    read: /^\/api\/v1\/manage\/audit$/,
    failedReport: 'audit_load_failed',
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
const reading = (page: Page) => page.getByRole('status').filter({ hasText: /^Reading/ });

interface SeenReport {
  readonly kind?: string;
  readonly name?: string;
  readonly correlationId?: string;
}

/** The reports the development sink writes to the console (`consoleSink`, `@fixora/staff-shell`). */
function recordReports(page: Page): SeenReport[] {
  const seen: SeenReport[] = [];
  page.on('console', (message) => {
    if (!message.text().startsWith('[fixora report]')) return;
    const value = message.args()[1];
    if (value !== undefined) {
      // a later navigation destroys the context a pending read belongs to: that report is not needed
      void value.jsonValue().then(
        (report: SeenReport) => {
          seen.push(report);
        },
        () => undefined,
      );
    }
  });
  return seen;
}

/** Offline as the shell shows it: the notice, and no action that can be confirmed. */
async function offline(page: Page): Promise<void> {
  await expect(page.getByTestId('offline')).toBeVisible();
  await expect(page.locator('button:enabled', { hasText: 'Review and confirm' })).toHaveCount(0);
}

test.describe('every Management screen in every state passes axe (FIX-MGMT-015 D-3)', () => {
  test('the home page, ready and offline', async ({ page, context }) => {
    expectConsoleErrors(/ERR_INTERNET_DISCONNECTED/);
    await enter(page, '/manage', ADMIN_ME, new GeographyStub().handler);
    await expect(h1(page, 'Management')).toBeVisible();
    await openAll(page);
    await axe(page);
    await context.setOffline(true);
    await offline(page);
    await axe(page);
    await context.setOffline(false);
  });

  test('the policies list, ready and offline (its read is also the admission read, so it cannot fail alone)', async ({
    page,
    context,
  }) => {
    expectConsoleErrors(/ERR_INTERNET_DISCONNECTED/);
    await enter(page, '/manage/policies', POLICY_ADMIN_ME, new PoliciesStub().handler);
    await expect(h1(page, 'Policies')).toBeVisible();
    await expect(page.locator(`[data-policy="${VETO}"]`)).toBeVisible();
    await openAll(page);
    await axe(page);
    await context.setOffline(true);
    await offline(page);
    await axe(page);
    await context.setOffline(false);
  });

  test('the audit history while reading and when nothing matches', async ({ page }) => {
    const as = new AuditStub();
    as.rows.splice(0, as.rows.length);
    const answer = as.handler;
    let first = true;
    await enter(page, '/manage/audit', AUDIT_ME, (request) => {
      if (first && request.method === 'GET' && request.path === '/api/v1/manage/audit') {
        first = false;
        const list = answer(request);
        return list === undefined ? list : { ...list, delayMs: 1500 };
      }
      return answer(request);
    });
    // loading: the status is shown while the read is in flight
    await expect(reading(page)).toBeVisible();
    await axe(page);
    // empty
    await expect(page.getByTestId('no-entries')).toHaveText('No entry matches.');
    await axe(page);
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
      await expect(reading(page)).toHaveCount(0);
      if (screen.guard !== undefined)
        await expect(page.getByText(screen.guard).first()).toBeVisible();
      // axe skips what is closed: the forms and the notes are scanned open
      await openAll(page);
      await axe(page);

      // offline: actions off, a notice
      await context.setOffline(true);
      await offline(page);
      await axe(page);
      await context.setOffline(false);

      // its own read failing: an alert with the support reference (the correlation id)
      // back online the page reads again: leave it first, so that no read of it meets the next stub
      await page.goto('about:blank');
      const ready = screen.handler();
      const reports = recordReports(page);
      await enter(page, screen.path, screen.me, (request) =>
        request.method === 'GET' && screen.read.test(request.path) ? failure : ready(request),
      );
      const alert = page.locator('[data-refusal]').first();
      await expect(alert).toBeVisible();
      await expect(alert).toHaveAttribute('role', 'alert');
      // a page was read: nothing is said of something sent
      await expect(alert).not.toContainText('sending');
      const reference = alert.getByTestId('support-reference');
      await expect(reference).not.toBeEmpty();
      // the failure is reported under its catalogue name, with the same correlation id
      await expect
        .poll(() => reports.filter((r) => r.kind === 'error' && r.name === screen.failedReport))
        .toHaveLength(1);
      const [report] = reports.filter((r) => r.name === screen.failedReport);
      await expect(reference).toHaveText(report?.correlationId ?? 'missing');
      await axe(page);

      // refused: an account admitted to the shell without the screen's key
      if (screen.refusedMe === undefined) return;
      await enter(page, screen.path, screen.refusedMe, screen.handler());
      await expect(page.getByText('You do not have access to this page')).toBeVisible();
      await axe(page);
    });
  }
});

test('moving between pages: the title follows, and a screen reader is told it (G-OPSW-015-3)', async ({
  page,
}) => {
  const stubs = await stub(page, CAMPAIGNS_ME);
  stubs.handler = CampaignsStub.seeded().handler;
  await page.goto('/manage/campaigns');
  await expect(page).toHaveTitle('Sign in to continue - Fixora management');
  await signInWithEmailCode(page);
  await expect(page).toHaveTitle('Campaigns - Fixora management');
  const told = page.locator('next-route-announcer');
  await page.locator(`main a[href="/manage/campaigns/${SEEDED_CAMPAIGN}"]`).first().click();
  await expect(h1(page, 'Autumn heating check')).toBeVisible();
  // the campaign's own name is a record's text: it is on the page and not in the browser's history
  await expect(page).toHaveTitle('Campaign - Fixora management');
  await expect(told).toHaveText('Campaign - Fixora management');
  await page.goBack();
  await expect(page).toHaveTitle('Campaigns - Fixora management');
  await expect(told).toHaveText('Campaigns - Fixora management');
});

test('from metric to metric: the new metric is named at the move, before its read answers (G-OPSW-015-3)', async ({
  page,
}) => {
  const answer = new AnalyticsStub().handler;
  let slow = false;
  await enter(page, '/manage/analytics', ANALYTICS_ME, (request) => {
    const given = answer(request);
    return given === undefined || !slow ? given : { ...given, delayMs: 1500 };
  });
  const told = page.locator('next-route-announcer');
  const metric = (key: string) => page.locator(`main a[href="/manage/analytics/${key}"]`).first();
  await expect(metric('HUMAN_REVIEW_RATE')).toBeVisible();
  await metric('SAFETY_ESCALATIONS').click();
  await expect(told).toHaveText('Safety escalations - Fixora management');
  await page.getByRole('link', { name: 'All analytics' }).click();
  await expect(metric('HUMAN_REVIEW_RATE')).toBeVisible();
  slow = true;
  await metric('HUMAN_REVIEW_RATE').click();
  await expect(told).toHaveText('Human review rate - Fixora management');
  // straight from the one metric to the other
  await page.evaluate(() => {
    window.history.go(-2);
  });
  await expect(told).toHaveText('Safety escalations - Fixora management');
  await expect(page.getByText('Reading the metric.')).toBeVisible();
  // a key this app has no words for: the neutral name, and nothing of the address
  await page.goto('/manage/analytics/SOME_NEW_METRIC');
  await expect(page).toHaveTitle('Metric - Fixora management');
});
