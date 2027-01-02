import { type Page, expect } from '@playwright/test';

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
import { AUDIT_ME, AuditStub } from '../audit-stub';
import { ANALYTICS_ME, AnalyticsStub } from '../analytics-stub';
import { CAMPAIGNS_ME, CampaignsStub, SEEDED_CAMPAIGN } from '../campaigns-stub';
import { ADMIN_ME, GeographyStub } from '../geography-stub';
import { POLICY_ADMIN_ME, PoliciesStub, VETO } from '../policies-stub';
import { SCREENS } from '../screens';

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
  test('the home page, ready and offline @second-browser', async ({ page, context }) => {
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

  test('the policies list, ready and offline (its read is also the admission read, so it cannot fail alone) @second-browser', async ({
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

  test('the audit history while reading and when nothing matches @second-browser', async ({
    page,
  }) => {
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
    test(`${screen.name}: ready, offline, its read failing, and refused @second-browser`, async ({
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
