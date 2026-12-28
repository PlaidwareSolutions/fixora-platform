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
    data: { reviews: Array.from({ length: count }, () => ({})) },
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

interface Home {
  /** What the home's own read of the reviews answers now; the access check's read always passes. */
  answer: ApiAnswer;
  asked: number;
}

async function openHome(page: Page, answer: ApiAnswer, me = QUEUE_AGENT_ME): Promise<Home> {
  expectConsoleErrors(NETWORK);
  const queues = new QueueStub();
  queues.cases = [stubCase(1, 0), stubCase(2, 0, { state: 'ASSIGNED', assignee: AGENT_ID })];
  const home: Home = { answer, asked: 0 };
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
  await expect(notice(page)).toHaveAttribute('role', 'alert');
  await expect(page.getByTestId('review-tile')).toContainText('Number not known');
  await expect(count(page)).toHaveCount(0);
  await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
  await expect(page.getByTestId('open-count').first()).toHaveText('2');
  await expect(page.getByTestId('my-cases')).toContainText('Dispatch: 1');
  await expect(page.getByRole('link', { name: 'AI review queue' })).toHaveAttribute(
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

test('a person who sees only the reviews is told too', async ({ page }) => {
  await openHome(page, refused, REVIEWER_ONLY);
  await expect(notice(page)).toBeVisible();
  await expect(again(page)).toBeVisible();
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`the notice on a phone and wide, ${colorScheme}: readable, nothing cut off, the button in reach`, async ({
    page,
  }, info) => {
    await page.emulateMedia({ colorScheme });
    await openHome(page, refused);
    await expect(notice(page)).toBeVisible();
    await expectReflow(page);
    for (const [name, width] of [
      ['phone', 375],
      ['desktop', 1280],
    ] as const) {
      await page.setViewportSize({ width, height: 800 });
      await expectAccessible(page, `the count notice, ${name}, ${colorScheme}`);
      expect((await again(page).boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      await page.screenshot({ path: info.outputPath(`count-${name}-${colorScheme}.png`) });
    }
  });
}
