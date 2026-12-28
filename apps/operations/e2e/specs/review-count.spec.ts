import { type Page, expect } from '@playwright/test';

import { expectAccessible, expectReflow } from '../baseline-checks';
import {
  type ApiAnswer,
  type MeAnswer,
  expectConsoleErrors,
  signInWithEmailCode,
  stub,
  test,
} from '../fixtures';
import { AGENT_ID, QUEUE_AGENT_ME, QueueStub, stubCase } from '../queue-stub';

/**
 * The AI review count of the staff home when it cannot be read (G-OPSW-015-5): the page says so,
 * offers to read it again and keeps every other count. Stubs only (rule R-1).
 */

const REVIEWS = '/api/v1/manage/diagnostic-reviews';
const NETWORK = /^Failed to load resource/;
const refused: ApiAnswer = {
  status: 503,
  body: {
    error: {
      code: 'DATABASE_UNAVAILABLE',
      message: 'SERVER PROSE THAT MUST NOT BE SHOWN',
      retryable: true,
      details: {},
    },
  },
};
const reviews = (count: number): ApiAnswer => ({
  status: 200,
  body: {
    data: {
      reviews: Array.from({ length: count }, () => ({})),
      safety_answers: { waiting_count: 0, not_ready_count: 0, newest_submitted_at: null },
    },
    meta: { request_id: AGENT_ID, correlation_id: AGENT_ID },
  },
});
const REVIEWER_ONLY: MeAnswer = {
  ...QUEUE_AGENT_ME,
  body: {
    data: {
      ...(QUEUE_AGENT_ME.body as { data: Record<string, unknown> }).data,
      permissions: ['diagnostic.review.read'],
    },
    meta: {},
  },
};

const OPENED = new Date('2026-12-28T11:27:00Z');
const MINUTE = 60_000;

interface Home {
  /** What the home's own read of the reviews answers now; the access check's read always passes. */
  answer: ApiAnswer;
  asked: number;
  /** The reads of the queues so far. */
  readonly queueReads: () => number;
}

async function openHome(page: Page, answer: ApiAnswer, me = QUEUE_AGENT_ME): Promise<Home> {
  await page.clock.install({ time: OPENED });
  expectConsoleErrors(NETWORK);
  const queues = new QueueStub();
  queues.cases = [stubCase(1, 0), stubCase(2, 0, { state: 'ASSIGNED', assignee: AGENT_ID })];
  const home: Home = {
    answer,
    asked: 0,
    queueReads: () => queues.requestsTo(/^GET \/api\/v1\/manage\/ops\/queues$/).length,
  };
  let admitted = false;
  const stubs = await stub(page, me);
  stubs.handler = (request) => {
    if (request.path !== REVIEWS) return queues.handler(request);
    if (!admitted) {
      admitted = true;
      return undefined;
    }
    home.asked += 1;
    return home.answer;
  };
  await page.goto('/ops');
  await signInWithEmailCode(page);
  await expect(page.getByTestId('review-tile')).toBeVisible();
  return home;
}

const count = (page: Page) => page.getByTestId('review-count');
const notice = (page: Page) => page.getByTestId('review-count-notice');
const again = (page: Page) => page.getByRole('button', { name: 'Read the number again' });

test('the count cannot be read: said, never a number, and the other counts stay; reading again shows it', async ({
  page,
}) => {
  const home = await openHome(page, refused);
  await expect(notice(page)).toContainText('The number of open AI reviews is not known');
  await expect(notice(page).getByRole('alert')).toContainText('is not known');
  await expect(page.getByTestId('review-tile')).toContainText('Number not known');
  await expect(count(page)).toHaveCount(0);
  await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
  await expect(page.getByTestId('open-count').first()).toHaveText('2');
  await expect(page.getByTestId('my-cases')).toContainText('Dispatch: 1');
  const tile = page.getByTestId('review-tile');
  await expect(tile.getByRole('link', { name: 'AI review queue' })).toHaveAttribute(
    'href',
    '/ops/ai-review',
  );

  // refused again: it still says so, and the keyboard stays on the button
  const before = home.asked;
  await again(page).focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => home.asked).toBe(before + 1);
  await expect(again(page)).toBeFocused();

  home.answer = reviews(3);
  await page.keyboard.press('Enter');
  await expect(count(page)).toHaveText('3 open');
  await expect(notice(page)).toHaveCount(0);
  await expect(count(page)).toBeFocused();
});

test('a count read before and not since is shown as old, not as the number now', async ({
  page,
}) => {
  const home = await openHome(page, reviews(4));
  await expect(count(page)).toHaveText('4 open');
  home.answer = refused;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(count(page)).toHaveText('4 open when last read');
  await expect(notice(page)).toContainText('may be out of date');
  await expect(page.getByTestId('open-count').first()).toHaveText('2');
  home.answer = reviews(0);
  await again(page).click();
  await expect(count(page)).toHaveText('0 open');
  await expect(notice(page)).toHaveCount(0);
});

const readTime = (page: Page) => page.getByTestId('review-count-read');

test('the count is read with the queues, once for each read of them, and is as old as they are', async ({
  page,
}) => {
  const home = await openHome(page, reviews(4));
  await expect(count(page)).toHaveText('4 open');
  expect([home.asked, home.queueReads()]).toEqual([1, 1]);
  for (const [reads, open] of [
    [2, 6],
    [3, 5],
  ] as const) {
    home.answer = reviews(open);
    await page.clock.runFor(MINUTE);
    await expect(count(page)).toHaveText(`${String(open)} open`);
    expect([home.asked, home.queueReads()]).toEqual([reads, reads]);
  }
  await expect(page.getByTestId('last-read')).toContainText('11:29');
  // the page's own "Last read" is true of the count too
  await expect(readTime(page)).toHaveCount(0);

  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect.poll(() => [home.asked, home.queueReads()]).toEqual([4, 4]);
});

test('while it cannot be read the count keeps its own time beside the newer one of the queues, and the alert is said once', async ({
  page,
}) => {
  const home = await openHome(page, reviews(4));
  await expect(count(page)).toHaveText('4 open');
  home.answer = refused;
  await page.clock.runFor(MINUTE);
  await expect(count(page)).toHaveText('4 open when last read');
  await expect(readTime(page)).toContainText('Read 28 Dec 2026, 11:27:');
  await notice(page).evaluate((box) => {
    const said: string[] = [];
    Object.assign(window, { countSaid: said });
    const alert = box.querySelector('[role="alert"]');
    if (alert === null) throw new Error('no alert');
    new MutationObserver(() => said.push('changed')).observe(alert, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
    });
  });
  const reference = await notice(page).getByTestId('support-reference').textContent();
  for (let minute = 2; minute <= 5; minute += 1) {
    await page.clock.runFor(MINUTE);
    await expect.poll(() => home.asked).toBe(minute + 1);
  }
  await expect(page.getByTestId('last-read')).toContainText('11:32');
  await expect(readTime(page)).toContainText('11:27:');
  await expect(notice(page).getByTestId('support-reference')).toHaveText(reference ?? '');
  expect(
    await page.evaluate(() => (window as unknown as { countSaid: string[] }).countSaid),
  ).toEqual([]);

  // it can be read again by itself: the focus was on the button that goes, and moves to the number
  await again(page).focus();
  home.answer = reviews(7);
  await page.clock.runFor(MINUTE);
  await expect(count(page)).toHaveText('7 open');
  await expect(count(page)).toBeFocused();
  await expect(readTime(page)).toHaveCount(0);
});

test('an answer without the list of reviews is a failed read, not an endless one', async ({
  page,
}) => {
  const home = await openHome(page, {
    status: 200,
    body: { data: {}, meta: { request_id: AGENT_ID, correlation_id: AGENT_ID } },
  });
  await expect(page.getByTestId('review-tile')).toContainText('Number not known');
  await expect(notice(page)).toContainText('is not known');
  home.answer = reviews(1);
  await again(page).click();
  await expect(count(page)).toHaveText('1 open');
});

test('without the queues the count is read again by itself and says when', async ({ page }) => {
  const home = await openHome(page, reviews(4), REVIEWER_ONLY);
  await expect(readTime(page)).toContainText('11:27:');
  home.answer = reviews(5);
  await page.clock.runFor(MINUTE);
  await expect(count(page)).toHaveText('5 open');
  await expect(readTime(page)).toContainText('11:28:');
  expect([home.asked, home.queueReads()]).toEqual([2, 0]);
});

test('a person who sees only the reviews is told too', async ({ page }) => {
  await openHome(page, refused, REVIEWER_ONLY);
  await expect(notice(page)).toBeVisible();
  await expect(again(page)).toBeVisible();
});

for (const [colorScheme, known] of [
  ['light', false],
  ['dark', false],
  ['light', true],
  ['dark', true],
] as const) {
  const what = known ? 'an old number' : 'no number';
  test(`the notice on a phone and wide, ${colorScheme}, ${what}: readable, nothing cut off, the button in reach`, async ({
    page,
  }, info) => {
    await page.emulateMedia({ colorScheme });
    const home = await openHome(page, known ? reviews(4) : refused);
    if (known) {
      await expect(count(page)).toHaveText('4 open');
      home.answer = refused;
      await page.clock.runFor(MINUTE);
      await expect(readTime(page)).toBeVisible();
    }
    await expect(notice(page)).toBeVisible();
    await expectReflow(page);
    for (const [name, width] of [
      ['phone', 375],
      ['desktop', 1280],
    ] as const) {
      await page.setViewportSize({ width, height: 800 });
      await expectAccessible(page, `the count notice, ${name}, ${colorScheme}`);
      expect((await again(page).boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      await page.screenshot({
        path: info.outputPath(`count-${name}-${colorScheme}${known ? '-old' : ''}.png`),
      });
    }
  });
}
