import { type Page, expect } from '@playwright/test';

import { CASE_AGENT_ME, CASE_ID, CaseStub } from '../case-stub';
import { recordBrowserRequests, signInWithEmailCode, stub, test } from '../fixtures';
import { QUEUE_AGENT_ME, QueueStub, caseId, queueId, stubCase } from '../queue-stub';

/**
 * Live refresh in a real browser, through the application's own server (FIX-OPSW-014 D-6 to D-8,
 * D-11): a change by another person appears without a click; nothing a notice carried is shown; a
 * lost stream is opened again on Refresh and reads again; a stream the server ended is opened again
 * by itself; a server without streams leaves the screen as it was. The API is the stateful stub
 * (rule R-1); the stream travels browser to app server to stub as it does to the real API.
 */

const QUEUE_PATH = `/ops/queues/${queueId(0)}`;
const row = (page: Page, n: number) => page.locator(`[data-case="${caseId(n)}"]`);
const live = (page: Page) => page.getByTestId('live-status');
const pageReads = (qs: QueueStub): number =>
  qs.requestsTo(/^GET \/api\/v1\/manage\/ops\/queues\/[0-9a-f-]{36}\/cases$/).length;
const streamOpens = (qs: QueueStub): number =>
  qs.requestsTo(/^GET \/api\/v1\/manage\/ops\/queues\/[0-9a-f-]{36}\/events$/).length;

async function enterQueue(page: Page, qs: QueueStub): Promise<void> {
  const stubs = await stub(page, QUEUE_AGENT_ME);
  stubs.handler = qs.handler;
  await page.goto(QUEUE_PATH);
  await signInWithEmailCode(page);
  await expect(row(page, 1)).toBeVisible();
}

function seeded(streams: boolean): QueueStub {
  const qs = new QueueStub();
  qs.streams = streams;
  qs.cases = [stubCase(1, 0)];
  return qs;
}

test('a case another person opens appears in the queue without a click', async ({ page }) => {
  const qs = seeded(true);
  const browser = recordBrowserRequests(page);
  await enterQueue(page, qs);
  await expect(live(page)).toHaveAttribute('data-live', 'on');
  await expect.poll(() => qs.liveStreams().length).toBe(1);
  await expect(row(page, 2)).toHaveCount(0);

  qs.cases.push(stubCase(2, 0));
  // the notice claims a version and more; none of it may reach the screen
  qs.notifyQueue(0, { version: 987654, state: 'NEEDLE-notice-state' });
  await expect(row(page, 2)).toBeVisible();
  await expect(page.getByText('987654')).toHaveCount(0);
  await expect(page.getByText('NEEDLE-notice-state')).toHaveCount(0);

  // a notice for another queue reads nothing here
  const reads = pageReads(qs);
  qs.notifyQueue(1);
  qs.cases.push(stubCase(3, 0));
  qs.notifyQueue(0);
  await expect(row(page, 3)).toBeVisible();
  expect(pageReads(qs)).toBe(reads + 1);

  // the stream is this origin's own request: a cookie, no bearer, no token in a URL
  const stream = browser.filter((request) => request.url.endsWith('/events'));
  expect(stream).toHaveLength(1);
  expect(stream[0]?.url.startsWith(new URL(page.url()).origin)).toBe(true);
  expect(stream[0]?.headers.authorization).toBeUndefined();
  expect(stream[0]?.url).not.toMatch(/[?&](token|access_token|session|jwt)=/i);
  expect(qs.violations).toEqual([]);
});

test('a broken stream says so, and Refresh opens it again and reads again', async ({ page }) => {
  const qs = seeded(true);
  await enterQueue(page, qs);
  await expect(live(page)).toHaveAttribute('data-live', 'on');
  await expect.poll(() => qs.liveStreams().length).toBe(1);

  for (const connection of qs.liveStreams()) connection.destroy();
  await expect(live(page)).toHaveAttribute('data-live', 'lost');
  // not opened again by itself: nothing retries by time
  qs.cases.push(stubCase(2, 0));
  await page.waitForTimeout(1500);
  expect(streamOpens(qs)).toBe(1);
  await expect(row(page, 2)).toHaveCount(0);

  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(live(page)).toHaveAttribute('data-live', 'on');
  await expect(row(page, 2)).toBeVisible();
  expect(streamOpens(qs)).toBe(2);
  // and the new stream is heard
  qs.cases.push(stubCase(3, 0));
  qs.notifyQueue(0);
  await expect(row(page, 3)).toBeVisible();
});

test('a stream the server ends at its lifetime is opened again by itself, and its sync reads again', async ({
  page,
}) => {
  const qs = seeded(true);
  await enterQueue(page, qs);
  await expect(live(page)).toHaveAttribute('data-live', 'on');
  await expect.poll(() => qs.liveStreams().length).toBe(1);
  // longer than the bound under which an ended stream counts as failed
  await page.waitForTimeout(5200);
  // a change the stream never announced, then the server ends the stream
  qs.cases.push(stubCase(2, 0));
  for (const connection of qs.liveStreams()) connection.end();
  await expect(row(page, 2)).toBeVisible();
  await expect(live(page)).toHaveAttribute('data-live', 'on');
  expect(streamOpens(qs)).toBe(2);
});

test('a server without streams leaves the queue as it was: no status line, Refresh still reads', async ({
  page,
}) => {
  // no console error is expected: the app server answers "no stream" without a failed request
  const qs = seeded(false);
  await enterQueue(page, qs);
  await expect.poll(() => streamOpens(qs)).toBe(1);
  await expect(live(page)).toHaveCount(0);
  qs.cases.push(stubCase(2, 0));
  await page.waitForTimeout(500);
  await expect(row(page, 2)).toHaveCount(0);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(row(page, 2)).toBeVisible();
  // asked once per opening of the screen, never again
  expect(streamOpens(qs)).toBe(1);
  expect(qs.violations).toEqual([]);
});

test('a note another person adds appears in the open case, and what I typed is kept', async ({
  page,
}) => {
  const cs = new CaseStub();
  cs.streams = true;
  const stubs = await stub(page, CASE_AGENT_ME);
  stubs.handler = cs.handler;
  await page.goto(`/ops/cases/${CASE_ID}`);
  await signInWithEmailCode(page);
  await expect(page.getByTestId('case-state')).toBeVisible();
  await expect(live(page)).toHaveAttribute('data-live', 'on');
  await expect.poll(() => cs.openStreams.length).toBe(1);

  await page.getByLabel('Note (staff only)').fill('my half-written note');
  cs.noteByOther('Called the customer at ten.');
  await expect(page.getByText('Called the customer at ten.')).toBeVisible();
  await expect(page.getByLabel('Note (staff only)')).toHaveValue('my half-written note');
  expect(cs.violations).toEqual([]);
});
