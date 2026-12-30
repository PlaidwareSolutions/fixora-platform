import { type Page, expect } from '@playwright/test';

import { expectAccessible, expectReflow } from '../baseline-checks';
import { expectConsoleErrors, signInWithEmailCode, stub, test } from '../fixtures';
import { AGENT_ID, QUEUE_AGENT_ME, QueueStub, caseId, queueId, stubCase } from '../queue-stub';

/**
 * An open incident is the first thing staff see (G-OPS-004-10): the notice at the top of the
 * Operations home, arriving live, spoken once and gone when the case is taken; the mark on the case and
 * first in its queue; nothing for a person without the queue key; 320 px and dark. Rule R-1: stubs
 * only; the server's own order and counts are proved in its suites.
 */

/** The stub's third queue is SAFETY. */
const SAFETY = 2;
const incident = (n: number, change: Parameters<typeof stubCase>[2] = {}) =>
  stubCase(n, SAFETY, { subject_type: 'INCIDENT', ...change });
const notice = (page: Page) => page.locator('[data-section="incident-notice"]');
const spoken = (page: Page) => page.getByTestId('incident-spoken');
const queueReads = (qs: QueueStub): number =>
  qs.requestsTo(/^GET \/api\/v1\/manage\/ops\/queues$/).length;

async function enter(page: Page, qs: QueueStub, path = '/ops', me = QUEUE_AGENT_ME): Promise<void> {
  const stubs = await stub(page, me);
  stubs.handler = qs.handler;
  await page.goto(path);
  await signInWithEmailCode(page);
}

/** Every text the speaking line holds from now on, one entry for each change. */
async function listen(page: Page): Promise<() => Promise<string[]>> {
  await spoken(page).evaluate((el) => {
    const said: string[] = [];
    Object.assign(window, { incidentSaid: said });
    new MutationObserver(() => said.push(el.textContent)).observe(el, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  });
  return () =>
    page.evaluate(() => (window as unknown as { incidentSaid: string[] }).incidentSaid.slice());
}

test('an incident appears on the home without a click, is spoken once, and leaves when somebody takes it', async ({
  page,
}) => {
  const qs = new QueueStub();
  qs.streams = true;
  qs.cases = [stubCase(1, SAFETY)];
  await enter(page, qs);
  await expect(page.getByTestId('queue-table')).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
  await expect.poll(() => qs.liveStreams().length).toBe(1);
  expect(qs.openStreams[0]?.queue).toBe(SAFETY);
  const said = await listen(page);

  qs.cases.push(incident(2));
  qs.notifyQueue(SAFETY);
  await expect(notice(page)).toContainText('Urgent: incident');
  await expect(page.getByTestId('incident-waiting')).toHaveText(
    '1 incident is open and nobody has taken it. It may involve an injury, so look at it first. The newest was opened Nov 12, 2026, 3:00 AM CST.',
  );
  await expect(spoken(page)).toContainText('Urgent: incident.');
  expect(await said()).toHaveLength(1);

  // read again, live and by hand: the same answer is not spoken again
  let reads = queueReads(qs);
  qs.notifyQueue(SAFETY);
  await expect.poll(() => queueReads(qs)).toBeGreaterThan(reads);
  reads = queueReads(qs);
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled();
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect.poll(() => queueReads(qs)).toBeGreaterThan(reads);
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled();
  expect(await said()).toHaveLength(1);

  // a colleague takes it while another arrives: one still waits, and the new one is spoken
  qs.cases[1] = incident(2, { state: 'ASSIGNED', assignee: AGENT_ID, version: 3 });
  qs.cases.push(incident(3));
  qs.notifyQueue(SAFETY);
  await expect(page.getByTestId('incident-waiting')).toContainText('Nov 13, 2026');
  expect(await said()).toHaveLength(2);

  // taken and closed cases leave the notice, silently
  qs.cases[1] = incident(2, { state: 'CLOSED' });
  qs.cases[2] = incident(3, { state: 'ASSIGNED', assignee: AGENT_ID, version: 3 });
  qs.notifyQueue(SAFETY);
  await expect(notice(page)).toHaveCount(0);
  await expect(spoken(page)).toHaveText('');
  expect((await said()).filter((text) => text !== '')).toHaveLength(2);
  expect(qs.violations).toEqual([]);
});

const QUEUES_PATH = '/api/v1/manage/ops/queues';
const MINUTE = 60_000;

/** The home of an API without streams, on a clock the test moves. */
async function onClock(page: Page, qs: QueueStub): Promise<void> {
  await page.clock.install();
  await enter(page, qs);
  await expect(page.getByTestId('last-read')).toBeVisible();
}
/** Moves the clock and gives a read it may have started the time to arrive, so "none" means none. */
async function pass(page: Page, ms: number): Promise<void> {
  await page.clock.runFor(ms);
  await page.waitForTimeout(400);
}
/** The tab goes out of view or comes back. */
async function setHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate(
    (state) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      document.dispatchEvent(new Event('visibilitychange'));
    },
    hidden ? 'hidden' : 'visible',
  );
}

test('without a stream the open home finds a new incident by itself within about a minute, spoken once, focus unmoved', async ({
  page,
}) => {
  const qs = new QueueStub();
  qs.cases = [stubCase(1, SAFETY)];
  await onClock(page, qs);
  await expect(page.getByTestId('last-read')).toContainText(
    'New incidents appear here within about a minute while this page is in view.',
  );
  const said = await listen(page);
  const focus = page.getByRole('link', { name: 'Safety' });
  await focus.focus();
  const before = queueReads(qs);
  qs.cases.push(incident(2));
  await pass(page, MINUTE - 5_000);
  expect(queueReads(qs)).toBe(before);
  await expect(notice(page)).toHaveCount(0);
  await page.clock.runFor(5_000);
  await expect(notice(page)).toContainText('1 incident is open and nobody has taken it.');
  expect(queueReads(qs)).toBe(before + 1);
  await expect(focus).toBeFocused();
  // the next reads are made and say nothing more
  for (const reads of [2, 3]) {
    await page.clock.runFor(MINUTE);
    await expect.poll(() => queueReads(qs)).toBe(before + reads);
  }
  expect(await said()).toHaveLength(1);
  expect(qs.violations).toEqual([]);
});

test('a hidden tab reads nothing; coming back reads at once; signing out ends it', async ({
  page,
}) => {
  const qs = new QueueStub();
  await onClock(page, qs);
  const before = queueReads(qs);
  await setHidden(page, true);
  await pass(page, 5 * MINUTE);
  expect(queueReads(qs)).toBe(before);
  qs.cases.push(incident(2));
  await setHidden(page, false);
  await expect(notice(page)).toBeVisible();
  expect(queueReads(qs)).toBe(before + 1);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByLabel('Work email')).toBeVisible();
  await pass(page, 10 * MINUTE);
  expect(queueReads(qs)).toBe(before + 1);
});

test('one read at a time: while an answer is owed neither the clock nor coming back asks again', async ({
  page,
}) => {
  const qs = new QueueStub();
  await onClock(page, qs);
  let asked = 0;
  let answer: () => void = () => undefined;
  await page.route(`**${QUEUES_PATH}`, async (route) => {
    asked += 1;
    await new Promise<void>((resolve) => {
      answer = resolve;
    });
    await route.continue();
  });
  await page.clock.runFor(MINUTE);
  await expect.poll(() => asked).toBe(1);
  await setHidden(page, true);
  await setHidden(page, false);
  await pass(page, 2_000);
  expect(asked).toBe(1);
  answer();
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled();
  await page.clock.runFor(MINUTE);
  await expect.poll(() => asked).toBe(2);
  answer();
});

test('focus stays on Refresh through a timed read and a pressed one; a press during a read asks nothing', async ({
  page,
}) => {
  const qs = new QueueStub();
  await onClock(page, qs);
  let asked = 0;
  let answer: () => void = () => undefined;
  await page.route(`**${QUEUES_PATH}`, async (route) => {
    asked += 1;
    await new Promise<void>((resolve) => {
      answer = resolve;
    });
    await route.continue();
  });
  const refresh = page.getByRole('button', { name: 'Refresh' });
  await refresh.focus();
  const reads: [string, () => Promise<void>][] = [
    ['timed', () => page.clock.runFor(MINUTE)],
    ['pressed', () => page.keyboard.press('Enter')],
  ];
  for (const [index, [name, start]] of reads.entries()) {
    await start();
    await expect.poll(() => asked, name).toBe(index + 1);
    await expect(refresh, name).toHaveAttribute('aria-disabled', 'true');
    await expect(refresh, name).toBeFocused();
    await page.keyboard.press('Enter');
    await pass(page, 1_000);
    expect(asked, name).toBe(index + 1);
    answer();
    await expect(refresh, name).toHaveAttribute('aria-disabled', 'false');
    await expect(refresh, name).toBeFocused();
  }
});

test('after failed reads the notice stays and says how old it is; the next tries come later; one good read ends it', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource/);
  const qs = new QueueStub();
  qs.cases = [incident(2)];
  await onClock(page, qs);
  await expect(notice(page)).toBeVisible();
  let failing = true;
  let tries = 0;
  await page.route(`**${QUEUES_PATH}`, async (route) => {
    tries += 1;
    if (!failing) return route.continue();
    return route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'SERVICE_UNAVAILABLE', message: 'x', retryable: true, details: {} },
      }),
    });
  });
  await page.clock.runFor(MINUTE);
  await expect(page.locator('[data-refusal]')).toBeVisible();
  await expect(notice(page)).toContainText('1 incident is open and nobody has taken it.');
  await expect(page.getByTestId('incident-age')).toContainText('It could not be read again since.');
  await expect(page.getByTestId('last-read')).not.toContainText('minute');
  const failedOnce = tries;
  // the wait has doubled
  await pass(page, MINUTE);
  expect(tries).toBe(failedOnce);
  failing = false;
  await page.clock.runFor(MINUTE);
  await expect(page.locator('[data-refusal]')).toHaveCount(0);
  await expect(page.getByTestId('incident-age')).toHaveCount(0);
  await expect(page.getByTestId('last-read')).toContainText('minute');
});

test('an API that does not count incidents yet: the home says it could not check, and promises nothing', async ({
  page,
}) => {
  const qs = new QueueStub();
  qs.cases = [incident(2)];
  const stubs = await stub(page, QUEUE_AGENT_ME);
  stubs.handler = (request) => {
    const answer = qs.handler(request);
    if (request.path !== QUEUES_PATH || answer === undefined) return answer;
    const body = JSON.parse(
      JSON.stringify(answer.body, (key, value: unknown) =>
        key.includes('untaken') ? undefined : value,
      ),
    ) as unknown;
    return { ...answer, body };
  };
  await page.goto('/ops');
  await signInWithEmailCode(page);
  await expect(page.getByTestId('incidents-unchecked')).toContainText(
    'Fixora could not check for open incidents.',
  );
  await expect(page.getByTestId('last-read')).not.toContainText('minute');
  await expect(notice(page)).toHaveCount(0);
  await expectAccessible(page, 'the home that could not check');
  await page.getByRole('link', { name: 'Look in the Safety queue' }).click();
  await expect(page).toHaveURL(new RegExp(`/ops/queues/${queueId(SAFETY)}$`));
});

test('the notice stands above everything else and leads to the untaken cases, the incident first and marked', async ({
  page,
}) => {
  const qs = new QueueStub();
  qs.cases = [stubCase(1, SAFETY), incident(5), stubCase(7, SAFETY)];
  await enter(page, qs);
  await expect(notice(page)).toBeVisible();
  const top = await notice(page).boundingBox();
  for (const other of ['my-cases', 'queues']) {
    const box = await page.locator(`[data-section="${other}"]`).boundingBox();
    expect((top?.y ?? Infinity) + (top?.height ?? 0), other).toBeLessThanOrEqual(box?.y ?? 0);
  }
  await notice(page).getByRole('link', { name: 'See what is waiting' }).click();
  await expect(page).toHaveURL(new RegExp(`/ops/queues/${queueId(SAFETY)}\\?assignee=unassigned$`));
  const rows = page.locator('[data-case]');
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toHaveAttribute('data-case', caseId(5));
  await expect(rows.first().getByTestId('urgent-mark')).toHaveText('Urgent: incident');
  await expect(page.getByTestId('urgent-mark')).toHaveCount(1);
  await expectAccessible(page, 'the queue with an incident');
  await expectReflow(page);
  expect(qs.violations).toEqual([]);
});

test('a person without the queue key is shown nothing, and nothing is asked for', async ({
  page,
}) => {
  const qs = new QueueStub();
  qs.streams = true;
  qs.cases = [incident(2)];
  await enter(page, qs, '/ops', {
    ...QUEUE_AGENT_ME,
    body: {
      data: {
        registered: true,
        user_id: AGENT_ID,
        account_status: 'ACTIVE',
        version: 1,
        households: [],
        permissions: ['diagnostic.review.read'],
      },
      meta: {},
    },
  });
  await expect(page.getByTestId('review-tile')).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
  await expect(spoken(page)).toHaveCount(0);
  await expect(page.getByText(/incident/i)).toHaveCount(0);
  expect(queueReads(qs)).toBe(0);
  expect(qs.openStreams).toHaveLength(0);
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`the notice at 320 px and wide, ${colorScheme}: readable, nothing cut off, the link in reach`, async ({
    page,
  }, info) => {
    await page.emulateMedia({ colorScheme });
    const qs = new QueueStub();
    qs.cases = [incident(2), incident(3)];
    await enter(page, qs);
    await expect(notice(page)).toBeVisible();
    await expectAccessible(page, `the notice, ${colorScheme}`);
    await expectReflow(page);
    await page.setViewportSize({ width: 320, height: 800 });
    await expectAccessible(page, `the notice at 320 px, ${colorScheme}`);
    const link = await notice(page).getByRole('link').boundingBox();
    expect(link?.height ?? 0).toBeGreaterThanOrEqual(44);
    // the notice is on the first screen of a phone, before any scrolling
    expect((link?.y ?? Infinity) + (link?.height ?? 0)).toBeLessThanOrEqual(800);
    await page.screenshot({ path: info.outputPath(`notice-320-${colorScheme}.png`) });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.screenshot({ path: info.outputPath(`notice-1280-${colorScheme}.png`) });
  });
}
