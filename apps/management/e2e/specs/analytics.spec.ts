import { type Locator, type Page, expect } from '@playwright/test';

import {
  ANALYTICS_ME,
  ANALYTICS_READER_ME,
  AnalyticsStub,
  NO_ANALYTICS_ME,
  PROJECTION,
  analyticsMe,
} from '../analytics-stub';
import {
  type MeAnswer,
  type Stubs,
  axe,
  expectConsoleErrors,
  signInWithEmailCode,
  signOut,
  stub,
  test,
  openAll,
  openPanel,
} from '../fixtures';
import { comesBack } from '../place-checks';

/**
 * The analytics screens in a real browser (FIX-MGMT-011): what is measured and the state of the
 * counts, with every figure withheld as main composes it (AC-1); a figure shown only when the
 * server shows it, and nothing worked out from the figures (AC-2); the next listed version recorded
 * with nothing typed but a reason, and nothing asked about a metric with no recorded version
 * (AC-3); the rebuild, its loss stated, under the version read (AC-4); counts that moved, offline
 * and a stale read (AC-5); the power-action refusal answered with the sign-in in place; the gates,
 * and no read of a person or a model evaluation (AC-6); axe throughout (AC-7). The API is a
 * stateful, real-shaped stub that checks the bearer, the `Idempotency-Key`, the closed body fields
 * and the query names and applies the server's rules; each test asserts what the server received.
 * Rule R-1: stubs only.
 */

const REFUSED_STATUS = /Failed to load resource/;
const BASE = '/api/v1/manage/analytics';
const HOME = '/manage/analytics';
const READ_ALL = 'Refresh the analytics';
const READ_ONE = 'Refresh the metric';
/** Every count the stub stores: none may reach the page while it is withheld. */
const STORED = ['4711', '812', '137', '9043', '5120'];

async function enter(
  page: Page,
  analytics: AnalyticsStub,
  path: string = HOME,
  me: MeAnswer = ANALYTICS_ME,
): Promise<Stubs> {
  const stubs = await stub(page, me);
  stubs.handler = analytics.handler;
  await page.goto(path);
  await signInWithEmailCode(page);
  return stubs;
}

/** The screen's read has answered. */
const settled = (page: Page, button: string): Promise<void> =>
  expect(page.getByRole('button', { name: button })).toBeEnabled();

const homeReady = async (page: Page, state: string): Promise<void> => {
  await expect(page.getByRole('heading', { level: 1, name: 'Analytics' })).toBeVisible();
  await expect(page.getByTestId('counts')).toHaveAttribute('data-state', state);
  await settled(page, READ_ALL);
  await openAll(page);
};

const metricReady = async (page: Page, name: string): Promise<void> => {
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  await expect(page.getByTestId('versions')).toBeVisible();
  await settled(page, READ_ONE);
  await openAll(page);
};

const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);
const trigger = (page: Page, id: string): Locator =>
  panel(page, id).getByRole('button', { name: 'Review and confirm' });

async function review(page: Page, id: string, reason: string): Promise<Locator> {
  await openPanel(page, id);
  await page.locator(`#${id}-reason`).fill(reason);
  await trigger(page, id).click();
  const statement = page.getByTestId(`${id}-statement`);
  await expect(statement).toBeVisible();
  return statement;
}

const press = (page: Page, id: string) =>
  panel(page, id)
    .getByRole('button', { name: /^Confirm: / })
    .click();

async function confirm(page: Page, id: string, outcome: string | RegExp): Promise<void> {
  await press(page, id);
  await expect(page.getByTestId('outcome')).toContainText(outcome);
}

const figures = (page: Page, table: string): Promise<string[]> =>
  page.getByTestId(table).getByTestId('figure').allTextContents();

/** The text and every attribute: a withheld count in a title or a data attribute is a leak too. */
const mainText = async (page: Page): Promise<string> => {
  const main = page.locator('main');
  return `${(await main.textContent()) ?? ''}\n${await main.innerHTML()}`;
};

test.describe('the analytics screens (FIX-MGMT-011)', () => {
  test('as main composes it every figure is withheld: the list, the state of the counts and no number (AC-1); axe', async ({
    page,
  }) => {
    const analytics = new AnalyticsStub();
    await enter(page, analytics);
    await homeReady(page, 'CURRENT');
    await expect(page.getByTestId('minimum')).toContainText(
      'Every count, rate and density is withheld while the server gives no',
    );
    await expect(page.getByTestId('counts-state')).toHaveText('Up to date');
    const rows = page.getByTestId('metrics').locator('li');
    await expect(rows).toHaveCount(5);
    await expect(page.locator('[data-metric][data-recorded="yes"]')).toHaveCount(2);
    await expect(page.locator('[data-metric="MANUAL_DISPATCHES"]')).toContainText(
      'Not in use yet, so it has no figures',
    );
    await expect(page.locator('[data-metric="HUMAN_REVIEW_RATE"]')).toContainText(
      'Compares: human review requested, with: AI analysis completed.',
    );
    const shown = await figures(page, 'newest-figures');
    expect(shown).toHaveLength(5);
    for (const figure of shown) {
      expect(figure).toBe('Withheld: no smallest group is set');
    }
    await expect(page.locator('[data-shown="yes"]')).toHaveCount(0);
    const text = await mainText(page);
    for (const number of STORED) expect(text, number).not.toContain(number);
    expect((await page.locator('main').textContent()) ?? '').not.toMatch(/%|average|total/i);
    // the only control is the reason of the rebuild
    expect(
      await page
        .locator('main input, main select, main textarea')
        .evaluateAll((els) => els.map((el) => el.id)),
    ).toEqual(['rebuild-projection-reason']);
    await axe(page);

    await page.getByRole('link', { name: 'Safety escalations' }).click();
    await metricReady(page, 'Safety escalations');
    expect(await figures(page, 'figures')).toHaveLength(3);
    expect(await figures(page, 'regions')).toHaveLength(2);
    for (const figure of [
      ...(await figures(page, 'figures')),
      ...(await figures(page, 'regions')),
    ]) {
      expect(figure).toMatch(/^Withheld: /);
    }
    const detail = await mainText(page);
    for (const number of STORED) expect(detail, number).not.toContain(number);
    // every listed version is recorded: nothing to record
    await expect(panel(page, 'define-metric')).toHaveCount(0);
    await axe(page);
    expect(analytics.reads()).toEqual([
      `${BASE}/catalog`,
      `${BASE}/projections/${PROJECTION}`,
      `${BASE}/catalog`,
      `${BASE}/metrics/SAFETY_ESCALATIONS`,
      `${BASE}/metrics/SAFETY_ESCALATIONS/geo-density`,
    ]);
    expect(analytics.violations).toEqual([]);
  });

  test('with a named minimum a figure is shown only when the server shows it, as the counts sent and never a percentage (AC-2)', async ({
    page,
  }) => {
    const analytics = new AnalyticsStub();
    analytics.minimum = 5;
    await enter(page, analytics);
    await homeReady(page, 'CURRENT');
    await expect(page.getByTestId('minimum')).toContainText('at least 5');
    expect(await figures(page, 'newest-figures')).toEqual([
      '4711',
      'Withheld: too few to show',
      '137 of 9043',
      '812',
      'Withheld: too few to show',
    ]);
    await expect(page.locator('[data-shown="yes"]')).toHaveCount(3);
    const text = await mainText(page);
    // the counts below the minimum (3; 2 of 5120) are nowhere, and nothing is worked out
    expect(text).not.toContain('5120');
    expect((await page.locator('main').textContent()) ?? '').not.toMatch(/%|average|total/i);
    const places = await page
      .getByTestId('newest-figures')
      .locator('tbody tr td:nth-child(3)')
      .allTextContents();
    expect(new Set(places)).toEqual(
      new Set(['Market bbbbbbbb', 'Service region aaaaaaaa', 'All markets']),
    );

    await page.goto(`${HOME}/HUMAN_REVIEW_RATE`);
    await metricReady(page, 'Human review rate');
    expect(await figures(page, 'figures')).toEqual(['137 of 9043', 'Withheld: too few to show']);
    // no value of this metric is of a service region
    await expect(page.getByTestId('regions-none')).toBeVisible();

    // counts that are not up to date: the server shows nothing, and neither does the screen
    analytics.moveBehind('STALE');
    await page.getByRole('button', { name: READ_ONE }).click();
    await expect(page.getByTestId('figures').getByTestId('figure').first()).toHaveText(
      'Withheld: the counts are not up to date',
    );
    await page.goto(HOME);
    await homeReady(page, 'STALE');
    await expect(page.getByTestId('counts-not-current')).toContainText(
      'No figure is shown while the counts are out of date. They stay out of date until they are rebuilt',
    );
    await expect(page.getByTestId('newest-figures')).toHaveCount(0);
    await axe(page);
    expect(analytics.violations).toEqual([]);
  });

  test('a metric with no recorded version is not asked for; its next listed version is recorded with a reason only (AC-3)', async ({
    page,
  }) => {
    const analytics = new AnalyticsStub();
    await enter(page, analytics, `${HOME}/MANUAL_DISPATCHES`);
    await metricReady(page, 'Manual dispatches');
    await expect(page.getByTestId('metric-not-recorded')).toBeVisible();
    expect(analytics.reads()).toEqual([`${BASE}/catalog`]);
    // nothing is typed but the reason: no key, event, kind, target or threshold
    expect(
      await page
        .locator('main input, main select, main textarea')
        .evaluateAll((els) => els.map((el) => el.id)),
    ).toEqual(['define-metric-reason']);
    await expect(trigger(page, 'define-metric')).toBeDisabled();
    const statement = await review(page, 'define-metric', 'On the reviewed list');
    await expect(statement).toContainText('This puts into use version 1 of');
    await expect(statement).toContainText(
      'fixora.marketplace_fulfillment.manual_dispatch_required',
    );
    await expect(statement).toContainText('A version in use is never edited or removed');
    await confirm(page, 'define-metric', 'The version is in use');
    await expect(page.getByTestId('figures-none')).toBeVisible();
    await expect(page.getByTestId('metric-not-recorded')).toHaveCount(0);
    await expect(panel(page, 'define-metric')).toHaveCount(0);
    const [first] = analytics.commands();
    expect(first?.path).toBe(`${BASE}/metrics/MANUAL_DISPATCHES/versions`);
    expect(first?.body).toEqual({ reason: 'On the reviewed list' });
    expect(first?.key).toMatch(/^[0-9a-f-]{36}$/);

    // a newer listed version of a recorded metric names the version that was read
    analytics.listSecondVersion('MANUAL_DISPATCHES');
    await page.getByRole('button', { name: READ_ONE }).click();
    await expect(page.getByTestId('versions').locator('tbody tr')).toHaveCount(2);
    await settled(page, READ_ONE);
    await expect(page.locator('#define-metric-reason')).toHaveValue('');
    const second = await review(page, 'define-metric', 'Meaning changed in review');
    await expect(second).toContainText('This puts into use version 2 of');
    await expect(second).toContainText('The figures of version 1 are kept');
    await confirm(page, 'define-metric', 'Version 2 of Manual dispatches is in use');
    expect(analytics.commands()[1]?.body).toEqual({
      expected_version: 1,
      reason: 'Meaning changed in review',
    });
    await axe(page);
    expect(analytics.violations).toEqual([]);
  });

  test('another next version of a metric starts its own step', async ({ page }) => {
    const analytics = new AnalyticsStub();
    await enter(page, analytics, `${HOME}/MANUAL_DISPATCHES`);
    await metricReady(page, 'Manual dispatches');
    const statement = await review(page, 'define-metric', 'On the reviewed list');
    await expect(statement).toContainText('This puts into use version 1 of');
    const reads = analytics.requests.length;
    await comesBack(page);
    await expect.poll(() => analytics.requests.length).toBeGreaterThan(reads);
    await settled(page, READ_ONE);
    await expect(statement).toBeVisible();
    await expect(page.locator('#define-metric-reason')).toHaveValue('On the reviewed list');
    // away from the tab: a colleague put version 1 into use, and version 2 is listed
    const [first] =
      analytics.metrics.find((m) => m.metric_key === 'MANUAL_DISPATCHES')?.versions ?? [];
    if (first === undefined) throw new Error('no version');
    first.defined_at = '2026-12-02T08:00:00.000Z';
    analytics.listSecondVersion('MANUAL_DISPATCHES');
    await comesBack(page);
    await expect(page.getByTestId('versions').locator('tbody tr')).toHaveCount(2);
    await expect(statement).toHaveCount(0);
    await openPanel(page, 'define-metric');
    await expect(page.locator('#define-metric-reason')).toHaveValue('');
    expect(analytics.commands()).toEqual([]);
    expect(analytics.violations).toEqual([]);
  });

  test('a rebuild states what is lost, names the version read, and leaves no figure shown; counts that moved are refused and read again (AC-4, AC-5)', async ({
    page,
    context,
  }) => {
    expectConsoleErrors(/Failed to load resource|ERR_INTERNET_DISCONNECTED/);
    const analytics = new AnalyticsStub();
    analytics.minimum = 5;
    const stubs = await enter(page, analytics);
    await homeReady(page, 'CURRENT');
    await expect(page.locator('[data-shown="yes"]')).toHaveCount(3);
    const statement = await review(page, 'rebuild-projection', 'Counts looked wrong');
    await expect(statement).toContainText('which are now up to date');
    await expect(statement).toContainText(
      'Events are held for 30 days, so any figure for an earlier period is gone for good',
    );
    await expect(statement).toContainText('It cannot be stopped from here');
    // the counts move behind the screen: the command is refused, nothing is cleared
    analytics.moveBehind('CURRENT');
    await press(page, 'rebuild-projection');
    const conflict = page.locator('[data-refusal="conflict"]');
    await expect(conflict).toBeVisible();
    await expect(conflict).toHaveAttribute('role', 'alert');
    await expect(conflict).not.toContainText('SERVER PROSE');
    expect(analytics.values).toHaveLength(5);
    await expect(page.locator('#rebuild-projection-reason')).toHaveValue('Counts looked wrong');
    // read again: the same command now names the version the server holds
    await settled(page, READ_ALL);

    // offline: no command can be confirmed
    await context.setOffline(true);
    await expect(page.getByTestId('offline')).toBeVisible();
    await expect(page.locator('button:enabled', { hasText: 'Review and confirm' })).toHaveCount(0);
    await context.setOffline(false);
    await expect(page.getByTestId('offline')).toHaveCount(0);
    await settled(page, READ_ALL);

    // a failed re-read keeps what is shown, says so, and switches the change off
    const answer = analytics.handler;
    stubs.handler = (request) =>
      request.method === 'GET' && request.path.startsWith(`${BASE}/catalog`)
        ? {
            status: 503,
            body: {
              error: {
                code: 'DATABASE_UNAVAILABLE',
                message: 'SERVER PROSE',
                retryable: true,
                details: {},
              },
            },
          }
        : answer(request);
    await page.getByRole('button', { name: READ_ALL }).click();
    await expect(page.getByText('The analytics could not be read again')).toBeVisible();
    await expect(page.getByTestId('metrics').locator('li')).toHaveCount(5);
    await expect(trigger(page, 'rebuild-projection')).toBeDisabled();
    await axe(page);
    stubs.handler = answer;
    await page.getByRole('button', { name: READ_ALL }).click();
    await expect(page.getByText('The analytics could not be read again')).toHaveCount(0);
    await expect(trigger(page, 'rebuild-projection')).toBeEnabled();

    // the re-read after the rebuild fails: the figures read before it are still not shown (m-5)
    stubs.handler = (request) =>
      request.method === 'GET'
        ? {
            status: 503,
            body: {
              error: {
                code: 'DATABASE_UNAVAILABLE',
                message: 'SERVER PROSE',
                retryable: true,
                details: {},
              },
            },
          }
        : answer(request);
    await trigger(page, 'rebuild-projection').click();
    await confirm(page, 'rebuild-projection', 'The rebuild was started');
    await expect(page.getByText('The analytics could not be read again')).toBeVisible();
    await expect(page.getByTestId('counts-cleared')).toBeVisible();
    await expect(page.getByTestId('newest-figures')).toHaveCount(0);
    await expect(panel(page, 'rebuild-projection')).toHaveCount(0);
    stubs.handler = answer;
    await page.getByRole('button', { name: READ_ALL }).click();
    await homeReady(page, 'REBUILDING');
    await expect(page.getByTestId('counts-cleared')).toHaveCount(0);
    await expect(page.getByTestId('counts-state')).toHaveText('Being rebuilt');
    await expect(page.getByTestId('counts-not-current')).toBeVisible();
    await expect(page.getByTestId('newest-figures')).toHaveCount(0);
    // a rebuild that is running cannot be started again
    await expect(panel(page, 'rebuild-projection')).toHaveCount(0);
    expect(
      analytics.commands().map((c) => (c.body as { expected_version: number }).expected_version),
    ).toEqual([3, 4]);
    expect(analytics.commands()[1]?.key).not.toBe(analytics.commands()[0]?.key);
    expect(analytics.commands()[1]?.path).toBe(`${BASE}/projections/${PROJECTION}/rebuild`);
    await axe(page);
    expect(analytics.violations).toEqual([]);
  });

  test('without a recent sign-in the sign-in opens in place, what was typed is kept, and the same rebuild is sent after', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const analytics = new AnalyticsStub();
    // the counts move between the screen's two reads: the rebuild names the version of the later
    // one, the read of the counts themselves (review m-7c)
    let moved = false;
    const stubs = await stub(page, ANALYTICS_ME);
    stubs.handler = (request) => {
      const answer = analytics.handler(request);
      if (!moved && request.path.startsWith(`${BASE}/catalog`)) {
        moved = true;
        analytics.moveBehind('CURRENT');
      }
      return answer;
    };
    await page.goto(HOME);
    await signInWithEmailCode(page);
    await homeReady(page, 'CURRENT');
    stubs.handler = analytics.handler;
    analytics.recentSignIn = false;
    await review(page, 'rebuild-projection', 'After the incident');
    await press(page, 'rebuild-projection');
    await expect(page.getByLabel('Work email')).toBeVisible();
    expect(analytics.commands()).toHaveLength(1);
    expect(analytics.values).toHaveLength(5);
    analytics.recentSignIn = true;
    await signInWithEmailCode(page);
    await homeReady(page, 'CURRENT');
    await expect(page.locator('#rebuild-projection-reason')).toHaveValue('After the incident');
    await trigger(page, 'rebuild-projection').click();
    await confirm(page, 'rebuild-projection', 'The rebuild was started');
    const [first, second] = analytics.commands();
    expect(second?.key).toBe(first?.key);
    expect(second?.body).toEqual(first?.body);
    expect(first?.body).toEqual({ expected_version: 4, reason: 'After the incident' });
    expect(analytics.projection?.state).toBe('REBUILDING');
    expect(analytics.violations).toEqual([]);
  });

  test('counts with no row are not asked for; a reader sees no command; a path that is not a listed metric reads nothing more; without analytics.read the pages are refused (AC-6)', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const analytics = new AnalyticsStub();
    analytics.projection = undefined;
    const stubs = await enter(page, analytics, HOME, ANALYTICS_READER_ME);
    await homeReady(page, 'NONE');
    await expect(page.getByTestId('counts-state')).toContainText('Not created yet');
    expect(analytics.reads()).toEqual([`${BASE}/catalog`]);
    await expect(page.locator('[data-action]')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Analytics', exact: true })).toBeVisible();
    await page.goto(`${HOME}/MANUAL_DISPATCHES`);
    await metricReady(page, 'Manual dispatches');
    await expect(page.locator('[data-action]')).toHaveCount(0);

    // each command is offered to the holder of its own key only (review m-7a)
    for (const [key, onHome, onMetric] of [
      ['analytics-metric.define', 0, 1],
      ['analytics-projection.rebuild', 1, 0],
    ] as const) {
      const own = new AnalyticsStub();
      stubs.handler = own.handler;
      stubs.me = analyticsMe(['policy-version.read', 'analytics.read', key]);
      await settled(page, READ_ONE);
      await signOut(page);
      await page.goto(HOME);
      await signInWithEmailCode(page);
      await homeReady(page, 'CURRENT');
      await expect(panel(page, 'rebuild-projection')).toHaveCount(onHome);
      await page.goto(`${HOME}/MANUAL_DISPATCHES`);
      await metricReady(page, 'Manual dispatches');
      await expect(panel(page, 'define-metric')).toHaveCount(onMetric);
      expect(own.violations).toEqual([]);
    }
    stubs.handler = analytics.handler;
    stubs.me = ANALYTICS_READER_ME;
    await settled(page, READ_ONE);
    await signOut(page);
    await page.goto(HOME);
    await signInWithEmailCode(page);
    await homeReady(page, 'NONE');

    // not a key: nothing is read; a key the list does not hold: only the list is read
    const before = analytics.requests.length;
    await page.goto(`${HOME}/not-a-metric`);
    await expect(page.getByRole('heading', { name: 'That is not a metric link' })).toBeVisible();
    expect(analytics.requests.slice(before)).toEqual([]);
    await page.goto(`${HOME}/REPEAT_RATE`);
    await expect(page.getByTestId('metric-not-listed')).toBeVisible();
    await settled(page, READ_ONE);
    expect(analytics.reads().slice(before)).toEqual([`${BASE}/catalog`]);
    // nothing about a person or a model evaluation was read anywhere on the way
    for (const request of analytics.requests) {
      expect(request.path).not.toMatch(/model-evaluation|users|household/);
    }

    const refused = new AnalyticsStub();
    stubs.handler = refused.handler;
    stubs.me = NO_ANALYTICS_ME;
    await signOut(page);
    for (const path of [HOME, `${HOME}/SAFETY_ESCALATIONS`]) {
      await page.goto(path);
      if (path === HOME) await signInWithEmailCode(page);
      await expect(
        page.getByRole('heading', { name: 'You do not have access to this page' }),
      ).toBeVisible();
    }
    await expect(page.getByRole('link', { name: 'Analytics', exact: true })).toHaveCount(0);
    expect(refused.requests).toEqual([]);
    expect(analytics.violations).toEqual([]);
  });
});
