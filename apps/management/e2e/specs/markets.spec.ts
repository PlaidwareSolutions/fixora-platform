import { type Locator, type Page, expect } from '@playwright/test';

import {
  axe,
  expectConsoleErrors,
  signInWithEmailCode,
  stub,
  test,
  openAll,
  openPanel,
} from '../fixtures';
import {
  ADMIN_ME,
  COMMUNITY_ID,
  GeographyStub,
  MARKET_ID,
  NO_GEOGRAPHY_ME,
  READ_ONLY_ME,
  REGION_ID,
} from '../geography-stub';

/**
 * The markets screen in a real browser (FIX-MGMT-002 D-10): sign in, the markets with their regions
 * and communities, every geography command, the coverage change shown before and after, versions,
 * offline and the server's refusals. The API is a stateful, real-shaped stub that checks the bearer,
 * the `Idempotency-Key` and the closed body fields; each test asserts what the server received. A
 * failing request logs a browser console error, which the suite fails on unless the test declares
 * it. Rule R-1: stubs only.
 */

const REFUSED_STATUS = /Failed to load resource/;

async function enter(page: Page, gs: GeographyStub, me = ADMIN_ME): Promise<void> {
  const stubs = await stub(page, me);
  stubs.handler = gs.handler;
  await page.goto('/manage/markets');
  await signInWithEmailCode(page);
}

const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);
const posts = (gs: GeographyStub) => gs.requests.filter((r) => r.method === 'POST');
const listReads = (gs: GeographyStub): number =>
  gs.requestsTo(/^GET \/api\/v1\/manage\/markets$/).length;

async function review(page: Page, id: string): Promise<Locator> {
  await openPanel(page, id);
  await panel(page, id).getByRole('button', { name: 'Review and confirm' }).click();
  const statement = page.getByTestId(`${id}-statement`);
  await expect(statement).toBeVisible();
  return statement;
}

async function confirm(page: Page, id: string): Promise<void> {
  await panel(page, id)
    .getByRole('button', { name: /^Confirm: / })
    .click();
}

const ready = async (page: Page): Promise<void> => {
  await expect(page.getByRole('heading', { level: 1, name: 'Markets' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Fixture market' })).toBeVisible();
  await openAll(page);
};

test.describe('the markets screen (FIX-MGMT-002)', () => {
  test('lists the markets, regions, coverage and communities; no create, activate or demand control (AC-3); axe', async ({
    page,
  }) => {
    const gs = new GeographyStub();
    await enter(page, gs);
    await ready(page);
    await expect(page.getByRole('heading', { level: 3, name: 'Fixture region' })).toBeVisible();
    await expect(
      page.locator(`[data-region="${REGION_ID}"] [data-zips="zip codes covered"]`),
    ).toHaveText('ZIP codes covered (2): 00001, 00002');
    await expect(
      page
        .getByRole('list', { name: 'Communities of Fixture region' })
        .getByText('Fixture community'),
    ).toBeVisible();
    // the identifier a campaign's audience asks for
    const region = page.locator(`[data-region="${REGION_ID}"]`);
    await expect(region.getByText(`Region identifier: ${REGION_ID}`)).toBeVisible();
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await region.getByRole('button', { name: 'Copy the region identifier' }).click();
    await expect(region.getByRole('status')).toHaveText('Copied.');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(REGION_ID);
    await expect(page.getByTestId('no-create')).toBeVisible();
    await expect(page.getByTestId('no-demand')).toBeVisible();
    await expect(page.getByRole('button', { name: /create|activate/i })).toHaveCount(0);
    expect(gs.requestsTo(/waitlist-demand/)).toEqual([]);
    await expect(page.getByRole('link', { name: 'Markets' })).toBeVisible();
    await axe(page);
    expect(gs.violations).toEqual([]);
  });

  test('every geography operation can be done from the screen (AC-1)', async ({ page }) => {
    const gs = new GeographyStub();
    await enter(page, gs);
    await ready(page);

    // the market: name and time zone
    await page.getByLabel('Name of market "Fixture market"').fill('Renamed market');
    await page.getByLabel('Time zone of market "Fixture market"').selectOption('America/Denver');
    const marketStatement = await review(page, `market-${MARKET_ID}`);
    await expect(marketStatement).toContainText('"Fixture market" to "Renamed market"');
    await expect(marketStatement).toContainText('from America/Phoenix to America/Denver');
    await confirm(page, `market-${MARKET_ID}`);
    await expect(page.getByTestId('outcome')).toContainText('The market was saved');
    await expect(page.getByRole('heading', { level: 2, name: 'Renamed market' })).toBeVisible();

    // the region: rename, open
    const region = page.locator(`[data-region="${REGION_ID}"]`);
    await region.getByLabel('Name of region "Fixture region"').fill('Renamed region');
    await review(page, `region-name-${REGION_ID}`);
    await confirm(page, `region-name-${REGION_ID}`);
    await expect(page.getByTestId('outcome')).toContainText('It is now "Renamed region"');
    await expect(region.getByTestId('region-status')).toHaveText('Closed');
    await review(page, `region-state-${REGION_ID}`);
    await confirm(page, `region-state-${REGION_ID}`);
    await expect(page.getByTestId('outcome')).toContainText('The region is open');
    await expect(region.getByTestId('region-status')).toHaveText('Open');
    // and close it again
    await review(page, `region-state-${REGION_ID}`);
    await confirm(page, `region-state-${REGION_ID}`);
    await expect(region.getByTestId('region-status')).toHaveText('Closed');

    // the community
    await region.getByLabel('Name of community "Fixture community"').fill('Renamed community');
    await review(page, `community-${COMMUNITY_ID}`);
    await confirm(page, `community-${COMMUNITY_ID}`);
    await expect(
      page
        .getByRole('list', { name: 'Communities of Renamed region' })
        .getByText('Renamed community'),
    ).toBeVisible();

    expect(posts(gs).map((r) => [r.path, r.body])).toEqual([
      [
        `/api/v1/manage/markets/${MARKET_ID}`,
        { expected_version: 2, display_name: 'Renamed market', time_zone: 'America/Denver' },
      ],
      [
        `/api/v1/manage/service-regions/${REGION_ID}`,
        { expected_version: 3, display_name: 'Renamed region' },
      ],
      [`/api/v1/manage/service-regions/${REGION_ID}/open`, { expected_version: 4 }],
      [`/api/v1/manage/service-regions/${REGION_ID}/close`, { expected_version: 5 }],
      [
        `/api/v1/manage/communities/${COMMUNITY_ID}`,
        { expected_version: 1, display_name: 'Renamed community' },
      ],
    ]);
    // one key per submission
    expect(new Set(posts(gs).map((r) => r.key)).size).toBe(5);
    expect(gs.violations).toEqual([]);
  });

  test('a coverage change shows the added and removed ZIPs before it is sent and the answer after (AC-2); re-apply (M5)', async ({
    page,
  }) => {
    const gs = new GeographyStub();
    await enter(page, gs);
    await ready(page);
    const region = page.locator(`[data-region="${REGION_ID}"]`);
    const zips = region.getByLabel(/ZIP codes of "Fixture region"/);
    await expect(zips).toHaveValue('00001\n00002');
    await zips.fill('00002, 00003 00004');
    const id = `coverage-${REGION_ID}`;
    const statement = await review(page, id);
    await expect(statement.locator('[data-zips="added"]')).toHaveText('Added (2): 00003, 00004');
    await expect(statement.locator('[data-zips="removed"]')).toHaveText('Removed (1): 00001');
    // nothing is sent before "Confirm"
    expect(posts(gs)).toEqual([]);
    await confirm(page, id);
    const outcome = page.getByTestId('outcome');
    await expect(outcome).toContainText('now covers 3 ZIP codes (coverage version 2)');
    await expect(outcome.locator('[data-zips="added"]')).toHaveText('Added (2): 00003, 00004');
    await expect(outcome.locator('[data-zips="removed"]')).toHaveText('Removed (1): 00001');
    await expect(region.getByLabel(/ZIP codes of "Fixture region"/)).toHaveValue(
      '00002\n00003\n00004',
    );

    // the shared confirmation: no geography command records a reason, and none is a power action
    await review(page, `reapply-${REGION_ID}`);
    const facts = page.getByTestId(`reapply-${REGION_ID}-facts`);
    await expect(facts.locator('[data-fact="no-reason"]')).toBeVisible();
    await expect(facts.locator('[data-fact="power"]')).toHaveCount(0);
    await panel(page, `reapply-${REGION_ID}`).getByRole('button', { name: 'Go back' }).click();

    // re-applying the current list: the same list, the next coverage version
    const reapply = `reapply-${REGION_ID}`;
    await expect(await review(page, reapply)).toContainText(
      'homes created before their ZIP was covered',
    );
    await confirm(page, reapply);
    await expect(outcome).toContainText('The current list was applied again');
    await expect(outcome).toContainText('coverage version 3');
    expect(posts(gs).map((r) => r.body)).toEqual([
      { expected_version: 3, postal_codes: ['00002', '00003', '00004'] },
      { expected_version: 4, postal_codes: ['00002', '00003', '00004'] },
    ]);
    expect(gs.violations).toEqual([]);
  });

  test('after a replace, the list it replaced can be put back as a new change (FIX-MGMT-014 D-6)', async ({
    page,
  }) => {
    const gs = new GeographyStub();
    await enter(page, gs);
    await ready(page);
    const region = page.locator(`[data-region="${REGION_ID}"]`);
    const zips = region.getByLabel(/ZIP codes of "Fixture region"/);
    const id = `coverage-${REGION_ID}`;
    // nothing to put back before a change
    await expect(page.getByTestId(`${id}-put-back`)).toHaveCount(0);
    await zips.fill('00002 00003');
    await review(page, id);
    await confirm(page, id);
    await expect(page.getByTestId('outcome')).toContainText('now covers 2 ZIP codes');
    await expect(zips).toHaveValue('00002\n00003');

    // put back: the field is filled, and nothing is sent before review and "Confirm"
    await page.getByTestId(`${id}-put-back`).click();
    await expect(zips).toHaveValue('00001\n00002');
    expect(posts(gs)).toHaveLength(1);
    const statement = await review(page, id);
    await expect(statement.locator('[data-zips="added"]')).toHaveText('Added (1): 00001');
    await expect(statement.locator('[data-zips="removed"]')).toHaveText('Removed (1): 00003');
    await confirm(page, id);
    await expect(page.getByTestId('outcome')).toContainText('now covers 2 ZIP codes');
    await expect(zips).toHaveValue('00001\n00002');
    // the change put back is itself offered back
    await expect(page.getByTestId(`${id}-put-back`)).toContainText('(2 codes)');
    expect(posts(gs).map((r) => r.body)).toEqual([
      { expected_version: 3, postal_codes: ['00002', '00003'] },
      { expected_version: 4, postal_codes: ['00001', '00002'] },
    ]);
    expect(gs.violations).toEqual([]);
  });

  test('a ZIP that is not five digits is named and never sent', async ({ page }) => {
    const gs = new GeographyStub();
    await enter(page, gs);
    await ready(page);
    const region = page.locator(`[data-region="${REGION_ID}"]`);
    await region.getByLabel(/ZIP codes of "Fixture region"/).fill('00001 0002');
    await expect(region.getByText('Not a five-digit ZIP code: 0002')).toBeVisible();
    await expect(
      panel(page, `coverage-${REGION_ID}`).getByRole('button', { name: 'Review and confirm' }),
    ).toBeDisabled();
    expect(posts(gs)).toEqual([]);
  });

  test("a ZIP of another region is the server's refusal; what was typed is kept", async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const gs = new GeographyStub();
    await enter(page, gs);
    await ready(page);
    const region = page.locator(`[data-region="${REGION_ID}"]`);
    await region.getByLabel(/ZIP codes of "Fixture region"/).fill('00001 00002 00009');
    await review(page, `coverage-${REGION_ID}`);
    await confirm(page, `coverage-${REGION_ID}`);
    await expect(page.locator('[data-refusal="postal_code_covered"]')).toBeVisible();
    await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
    await expect(region.getByLabel(/ZIP codes of "Fixture region"/)).toHaveValue(
      '00001 00002 00009',
    );
    expect(gs.region(REGION_ID)?.postal_codes).toEqual(['00001', '00002']);
  });

  test('a version conflict reads the markets again, shows the current state and resends nothing', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const gs = new GeographyStub();
    await enter(page, gs);
    await ready(page);
    // another administrator renames the region under the screen
    gs.bumpRegion(REGION_ID, { display_name: 'Changed elsewhere' });
    const reads = listReads(gs);
    await review(page, `region-state-${REGION_ID}`);
    await confirm(page, `region-state-${REGION_ID}`);
    await expect(page.locator('[data-refusal="conflict"]')).toBeVisible();
    await expect(page.getByRole('heading', { level: 3, name: 'Changed elsewhere' })).toBeVisible();
    expect(listReads(gs)).toBeGreaterThan(reads);
    expect(gs.requestsTo(/\/open$/)).toHaveLength(1);
    expect(gs.region(REGION_ID)?.status).toBe('CLOSED');
  });

  test('offline: no change control is offered; back online the markets are read again first', async ({
    page,
    context,
  }) => {
    // the browser's own report of a request it could not send while offline
    expectConsoleErrors(/ERR_INTERNET_DISCONNECTED/);
    const gs = new GeographyStub();
    await enter(page, gs);
    await ready(page);
    await expect(page.getByRole('button', { name: 'Review and confirm' }).first()).toBeVisible();
    await context.setOffline(true);
    await expect(page.getByTestId('offline')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Review and confirm' })).toHaveCount(0);
    const reads = listReads(gs);
    // hold the re-read: the controls come back switched off until it answers
    gs.listDelayMs = 1500;
    await context.setOffline(false);
    const first = page.getByRole('button', { name: 'Review and confirm' }).first();
    await expect(first).toBeVisible();
    await expect(page.getByRole('button', { name: 'Refresh the markets' })).toBeDisabled();
    await expect(panel(page, `region-state-${REGION_ID}`).getByRole('button')).toBeDisabled();
    await expect(panel(page, `region-state-${REGION_ID}`).getByRole('button')).toBeEnabled({
      timeout: 10_000,
    });
    expect(listReads(gs)).toBeGreaterThan(reads);
  });

  test('a holder of geography.read without geography.manage sees the markets and no change control', async ({
    page,
  }) => {
    const gs = new GeographyStub();
    await enter(page, gs, READ_ONLY_ME);
    await ready(page);
    await expect(page.locator('[data-action]')).toHaveCount(0);
    expect(posts(gs)).toEqual([]);
  });

  test('after a change the focus stays in the form, and a person who moved on is not moved', async ({
    page,
  }) => {
    const gs = new GeographyStub();
    await enter(page, gs);
    await ready(page);
    const region = page.locator(`[data-region="${REGION_ID}"]`);
    const form = panel(page, `region-name-${REGION_ID}`);
    gs.listDelayMs = 700;

    // the name is saved, so the button has nothing to change: the line of the form has the focus
    await region.getByLabel('Name of region "Fixture region"').fill('Renamed region');
    await review(page, `region-name-${REGION_ID}`);
    await form.getByRole('button', { name: /^Confirm: / }).press('Enter');
    await expect(page.getByTestId('outcome')).toContainText('It is now "Renamed region"');
    await expect(region.getByRole('heading', { level: 3, name: 'Renamed region' })).toBeVisible();
    await expect(form.locator('summary').first()).toBeFocused();
    await expect(page.getByTestId('outcome')).toBeInViewport();

    // the button of the next form can be used again: it has the focus
    const state = panel(page, `region-state-${REGION_ID}`);
    await review(page, `region-state-${REGION_ID}`);
    await state.getByRole('button', { name: /^Confirm: / }).press('Enter');
    await expect(region.getByTestId('region-status')).toHaveText('Open');
    await expect(state.getByRole('button', { name: 'Review and confirm' })).toBeFocused();

    // typed on in another form, which is a new one once the region is read again
    await review(page, `region-state-${REGION_ID}`);
    await state.getByRole('button', { name: /^Confirm: / }).press('Enter');
    const name = region.getByLabel('Name of region "Renamed region"');
    await name.fill('Next name');
    await expect(region.getByTestId('region-status')).toHaveText('Closed');
    await expect(name).toBeFocused();
    await expect(name).toHaveValue('Next name');

    // lower on the page the answer at the top does not pull the person away from their field
    await page.setViewportSize({ width: 1280, height: 500 });
    await review(page, `region-state-${REGION_ID}`);
    await state.getByRole('button', { name: /^Confirm: / }).press('Enter');
    await name.focus();
    const top = () => name.evaluate((el) => el.getBoundingClientRect().top);
    const before = await top();
    await expect(region.getByTestId('region-status')).toHaveText('Open');
    await expect(page.getByTestId('outcome')).toContainText('The region is open');
    await expect(name).toBeFocused();
    // longer than a smooth scroll takes
    await page.waitForTimeout(600);
    expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(2);
    await expect(page.getByTestId('outcome')).not.toBeInViewport();
    expect(gs.violations).toEqual([]);
  });

  for (const after of [0, 20, 60, undefined]) {
    const when =
      after === undefined ? 'nobody enters a field' : `a field entered ${String(after)} ms`;
    test(`${when} after the answer: the page does not go on moving`, async ({ page }) => {
      const gs = new GeographyStub();
      await enter(page, gs);
      await ready(page);
      // the region is read again, and its forms built anew, while the page is watched
      gs.listDelayMs = 700;
      await page.setViewportSize({ width: 1280, height: 500 });
      await openPanel(page, `region-name-${REGION_ID}`);
      await review(page, `region-state-${REGION_ID}`);
      const field = page.getByLabel('Name of region "Fixture region"');
      const seen = await field.evaluate(
        async ({ id: name }, [id, wait]) => {
          // looked up each time: the form is a new one after the read
          const top = (): number =>
            document.getElementById(name)?.getBoundingClientRect().top ?? NaN;
          const frame = (): Promise<unknown> => new Promise((next) => requestAnimationFrame(next));
          const confirm = [...document.querySelectorAll('button')].find(
            (one) =>
              one.closest('[data-action]')?.getAttribute('data-action') === id &&
              one.textContent.startsWith('Confirm: '),
          );
          // the moment of the answer itself, not the next look at the page
          const answered = new Promise<void>((resolve) => {
            const watch = new MutationObserver(() => {
              if (document.querySelector('[data-testid="outcome"]') === null) return;
              watch.disconnect();
              resolve();
            });
            watch.observe(document.body, { childList: true, subtree: true });
          });
          confirm?.click();
          await answered;
          if (wait === undefined) {
            for (let n = 0; n < 4; n += 1) await frame();
          } else {
            if (wait > 0) await new Promise((next) => setTimeout(next, wait));
            document.getElementById(name)?.focus();
            await frame();
          }
          const before = top();
          let most = 0;
          // longer than a smooth scroll and the read take
          for (const end = performance.now() + 1_500; performance.now() < end; await frame())
            most = Math.max(most, Math.abs(top() - before));
          return most;
        },
        [`region-state-${REGION_ID}`, after] as const,
      );
      // at rest: nothing is left to pull at a mouse, a finger, a key or the person's own scroll
      expect(seen).toBeLessThanOrEqual(2);
      const outcome = page.getByTestId('outcome');
      await expect(outcome).toHaveAttribute('role', 'status');
      await expect(outcome).toContainText('The region is open');
      if (after === undefined) {
        await expect(outcome).toBeInViewport();
      } else {
        await expect(field).toBeFocused();
        await expect(field).toBeInViewport();
        // still there for the person who goes up to it
        await outcome.scrollIntoViewIfNeeded();
        await expect(outcome).toBeInViewport();
      }
      expect(gs.violations).toEqual([]);
    });
  }

  test('a person admitted to the shell without geography.read sees the refusal and no read is sent', async ({
    page,
  }) => {
    const gs = new GeographyStub();
    await enter(page, gs, NO_GEOGRAPHY_ME);
    await expect(
      page.getByRole('heading', { name: 'You do not have access to this page' }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Markets' })).toHaveCount(0);
    expect(gs.requestsTo(/markets/)).toEqual([]);
  });
});
