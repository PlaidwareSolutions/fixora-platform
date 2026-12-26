import { type Page, expect } from '@playwright/test';

import { expectAccessible, expectReflow } from '../baseline-checks';
import { signInWithEmailCode, stub, test } from '../fixtures';
import { AGENT_ID, QUEUE_AGENT_ME, QueueStub, caseId, queueId, stubCase } from '../queue-stub';

/**
 * An open safety incident is the first thing staff see (G-OPS-004-10): the notice at the top of the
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
  await expect(notice(page)).toContainText('Urgent: safety incident');
  await expect(page.getByTestId('incident-waiting')).toHaveText(
    '1 incident case is open and nobody has taken it. The newest was opened 12 Nov 2026, 09:00 UTC.',
  );
  await expect(spoken(page)).toContainText('Urgent: safety incident.');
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
  await expect(page.getByTestId('incident-waiting')).toContainText('13 Nov 2026');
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
  await expect(rows.first().getByTestId('urgent-mark')).toHaveText('Urgent: safety incident');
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
