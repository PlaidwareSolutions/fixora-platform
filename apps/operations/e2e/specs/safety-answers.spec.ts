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
import { QUEUE_AGENT_ME, QueueStub, stubCase } from '../queue-stub';
import { REVIEWER_ME, ReviewStub, caseId, review, reviewId, stubAnswer } from '../review-stub';

/**
 * A safety question answered yes (G-HO-004-1) on the staff pages: the notice at the top of the home,
 * the mark in the lists and the answers first on the page of the review. Stubs only (rule R-1); the
 * order and the counts are the server's and are proved in its suites.
 */

const REVIEWS = '/api/v1/manage/diagnostic-reviews';
const SENT = '2026-11-20T08:30:00.000Z';
const MINUTE = 60_000;
const down: ApiAnswer = {
  status: 503,
  body: {
    error: { code: 'DATABASE_UNAVAILABLE', message: 'PROSE', retryable: true, details: {} },
  },
};
const yes = stubAnswer({
  question_key: 'question_one',
  prompt: 'Is question one so?',
  kind: 'question',
  attention: 'YES',
});
const notice = (page: Page) => page.locator('[data-section="safety-answer-notice"]');
const spoken = (page: Page) => page.getByTestId('safety-answer-spoken');
const unchecked = (page: Page) => page.getByTestId('safety-answers-unchecked');
const panel = (page: Page) => page.locator('[data-section="safety-answers"]');

const REVIEWS_ONLY: MeAnswer = {
  ...QUEUE_AGENT_ME,
  body: {
    data: {
      ...(QUEUE_AGENT_ME.body as { data: Record<string, unknown> }).data,
      permissions: ['diagnostic.review.read'],
    },
    meta: {},
  },
};

/** The home, with the reviews the stub holds; `refuse` is asked before each read after the first. */
async function openHome(page: Page, rs: ReviewStub, me = QUEUE_AGENT_ME) {
  await page.clock.install({ time: new Date('2026-11-20T09:00:00Z') });
  const queues = new QueueStub();
  queues.cases = [stubCase(1, 0)];
  const world = { answer: undefined as ApiAnswer | undefined, reads: 0 };
  const stubs = await stub(page, me);
  stubs.handler = (request) => {
    if (request.path !== REVIEWS) return queues.handler(request);
    world.reads += 1;
    return (world.reads > 1 ? world.answer : undefined) ?? rs.handler(request);
  };
  await page.goto('/ops');
  await signInWithEmailCode(page);
  await expect(page.getByTestId('review-count')).toBeVisible();
  return world;
}

for (const [who, me] of [
  ['with the queues', QUEUE_AGENT_ME],
  ['who sees the reviews only', REVIEWS_ONLY],
] as const) {
  test(`a new yes appears on the open home of a person ${who} within a minute, is spoken once and leaves when it is taken`, async ({
    page,
  }) => {
    const rs = new ReviewStub();
    const world = await openHome(page, rs, me);
    await expect(notice(page)).toHaveCount(0);
    await expect(unchecked(page)).toHaveCount(0);

    rs.waiting = { waiting_count: 1, not_ready_count: 0, newest_submitted_at: SENT };
    await page.clock.runFor(MINUTE);
    await expect(notice(page)).toContainText('Urgent: safety answer');
    await expect(page.getByTestId('safety-answers-waiting')).toHaveText(
      '1 case has a yes to a safety question and no reviewer has taken it. Look at it first. The newest was sent Nov 20, 2026, 2:30 AM CST.',
    );
    await expect(spoken(page)).toContainText('Urgent: safety answer. 1 case');
    const said = await spoken(page).elementHandle({ timeout: 5_000 });
    const text = await spoken(page).textContent();
    const before = world.reads;
    await page.clock.runFor(MINUTE);
    await expect.poll(() => world.reads).toBeGreaterThan(before);
    // the same answer changes nothing in the line a screen reader reads
    expect(await said.textContent()).toBe(text);
    // it stands before everything else on the page
    const first = page.locator('main section').first();
    await expect(first).toHaveAttribute('data-section', 'safety-answer-notice');
    await expectAccessible(page, 'the safety answers');
    await expect(notice(page).getByRole('link')).toHaveAttribute('href', '/ops/ai-review');

    rs.waiting = { waiting_count: 0, not_ready_count: 0, newest_submitted_at: null };
    await page.clock.runFor(MINUTE);
    await expect(notice(page)).toHaveCount(0);
    await expect(spoken(page)).toHaveText('');
  });
}

test('a known yes stays with its age when the read fails; an unknown one is never "none"', async ({
  page,
}) => {
  expectConsoleErrors(/^Failed to load resource/);
  const rs = new ReviewStub();
  rs.waiting = { waiting_count: 2, not_ready_count: 0, newest_submitted_at: SENT };
  const world = await openHome(page, rs);
  await expect(notice(page)).toContainText('2 cases have a yes to a safety question');
  world.answer = down;
  await page.clock.runFor(MINUTE);
  await expect(page.getByTestId('safety-answers-age')).toContainText('It could not be read again');
  await expect(notice(page)).toContainText('2 cases');
  await expect(unchecked(page)).toHaveCount(0);

  // the other way round: nothing was known, then the read fails
  rs.waiting = { waiting_count: 0, not_ready_count: 0, newest_submitted_at: null };
  world.answer = undefined;
  await page.getByRole('button', { name: 'Read the number again' }).click();
  await expect(notice(page)).toHaveCount(0);
  world.answer = down;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(unchecked(page)).toContainText('There may be a case that is not shown here');
});

test('a case that cannot be opened yet is said to be so, without an order to look at it', async ({
  page,
}) => {
  const rs = new ReviewStub();
  rs.waiting = { waiting_count: 1, not_ready_count: 1, newest_submitted_at: SENT };
  await openHome(page, rs);
  const line = page.getByTestId('safety-answers-waiting');
  await expect(line).toContainText('You cannot open it yet: Fixora is still taking it in.');
  await expect(line).not.toContainText('first');

  rs.waiting = { waiting_count: 3, not_ready_count: 1, newest_submitted_at: SENT };
  await page.clock.runFor(MINUTE);
  await expect(line).toContainText('3 cases have a yes');
  await expect(line).toContainText('Look at them first. 1 cannot be opened yet');
  await expectAccessible(page, 'the safety answers');
  await expectReflow(page);
});

test('an API that does not count the answers is "not checked", never "none"', async ({ page }) => {
  const rs = new ReviewStub();
  const world = await openHome(page, rs);
  world.answer = { status: 200, body: { data: { reviews: [] }, meta: {} } };
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(unchecked(page)).toBeVisible();
  await expect(page.getByTestId('review-count')).toHaveText('0 open');
});

async function openReviews(page: Page, rs: ReviewStub, path = '/ops/ai-review'): Promise<void> {
  const stubs = await stub(page, REVIEWER_ME);
  stubs.handler = rs.handler;
  await page.goto(path);
  await signInWithEmailCode(page);
}

test('the lists mark each case in words, and a case that cannot be routed yet offers nothing', async ({
  page,
}) => {
  const rs = new ReviewStub();
  rs.reviews = [
    review(1, { attention: 'YES', hold_reasons: ['SAFETY_POLICY_REVIEW_REQUIRED'] }),
    review(2, { attention: 'UNCLEAR', hold_reasons: ['SAFETY_POLICY_REVIEW_REQUIRED'] }),
    review(3, { hold_reasons: ['SAFETY_POLICY_REVIEW_REQUIRED'] }),
  ];
  const held = (n: number, status: string) => ({
    diagnostic_case_id: caseId(n),
    version: 5,
    status,
    attention: 'YES' as const,
    hold_reasons: ['SAFETY_POLICY_REVIEW_REQUIRED' as const],
    usable: 1,
    arriving: 0,
    updated_at: SENT,
  });
  rs.held = ['SUBMITTED', 'ANALYZING', 'MEDIA_PROCESSING', 'PRELIMINARY_RESULT_READY'].map(
    (status, index) => held(index + 4, status),
  );
  await openReviews(page, rs);
  const rows = page.locator('[data-section="queue"] tbody tr');
  await expect(rows.nth(0)).toContainText('Safety: yes');
  await expect(rows.nth(0)).toContainText('A safety question was answered yes; Held for a person');
  await expect(rows.nth(1)).toContainText('Safety: unclear');
  await expect(rows.nth(2).getByTestId('safety-answer-mark')).toHaveCount(0);
  await expect(rows.nth(2)).toContainText('The safety policy asked for a person');
  const heldRows = page.locator('[data-section="held"] tbody tr');
  for (const [index, offered] of [false, false, true, true].entries()) {
    await expect(heldRows.nth(index).getByRole('button', { name: 'Send to review' })).toHaveCount(
      offered ? 1 : 0,
    );
    await expect(heldRows.nth(index).getByTestId('not-routable')).toHaveCount(offered ? 0 : 1);
  }
  await expectAccessible(page, 'the safety answers');
  await expectReflow(page);
});

test('the answers are the first thing on the page of the review, with the set they belong to', async ({
  page,
}) => {
  const rs = new ReviewStub();
  rs.reviews = [review(1, { attention: 'YES', hold_reasons: ['SAFETY_POLICY_REVIEW_REQUIRED'] })];
  rs.answers = [
    yes,
    stubAnswer({ question_key: 'old_one', prompt: null, kind: 'unknown', attention: 'YES' }),
    stubAnswer({
      question_key: 'question_two',
      prompt: 'Is question two so?',
      kind: 'question',
      answer: 'unanswered',
      attention: 'UNCLEAR',
      answered_at: null,
      answered_under: null,
    }),
    stubAnswer({ answered_under: { question_set_id: 'set-one', question_set_version: 1 } }),
    stubAnswer({
      question_key: 'question_three',
      prompt: 'Is question three so?',
      kind: 'question',
      answer: 'no',
      earlier_answers: ['yes'],
      attention: 'YES',
    }),
  ];
  await openReviews(page, rs, `/ops/ai-review/${reviewId(1)}`);
  await expect(page.getByTestId('safety-answers-line')).toContainText(
    'A safety question was answered yes.',
  );
  await expect(page.locator('main section').first()).toHaveAttribute(
    'data-section',
    'safety-answers',
  );
  const items = page.getByTestId('safety-answers').locator('li');
  await expect(items).toHaveCount(5);
  await expect(page.getByTestId('changed-answer')).toHaveCount(1);
  await expect(items.nth(4).getByTestId('changed-answer')).toHaveText(
    'Changed after the case was first sent. Before: Yes. The change takes nothing back.',
  );
  await expect(items.nth(4)).toContainText('Needs a person');
  await expect(items.nth(0)).toContainText('Is question one so?');
  await expect(items.nth(0)).toContainText('Yes');
  await expect(items.nth(0)).toContainText('Needs a person');
  await expect(items.nth(0)).toContainText('question set set-one, version 2');
  await expect(items.nth(1)).toContainText('A question that is no longer asked (old_one)');
  await expect(items.nth(2)).toContainText('No answer');
  await expect(items.nth(3)).toContainText('Something to read and confirm, not a danger');
  await expect(items.nth(3)).toContainText('may differ');
  await expect(items.nth(3)).not.toContainText('Needs a person');
  // read once, although the page reads the queue again
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled();
  expect(rs.requestsTo(/safety-answers$/)).toHaveLength(1);
  await expectAccessible(page, 'the safety answers');
  await expectReflow(page);
});

test('the answers cannot be read: a yes is still said, nothing looks well, and they can be read again', async ({
  page,
}) => {
  expectConsoleErrors(/^Failed to load resource/);
  const rs = new ReviewStub();
  rs.reviews = [review(1, { attention: 'YES', hold_reasons: ['SAFETY_POLICY_REVIEW_REQUIRED'] })];
  rs.answers = [yes];
  rs.failNext = { match: /safety-answers$/, answer: down };
  await openReviews(page, rs, `/ops/ai-review/${reviewId(1)}`);
  await expect(panel(page).getByRole('alert')).toBeVisible();
  await expect(page.getByTestId('safety-answers-line')).toContainText('was answered yes');
  await expect(panel(page)).toContainText('Do not take that as a sign that all is well.');
  await expect(page.locator('[data-section="actions"]')).toBeVisible();
  await page.getByRole('button', { name: 'Read the answers again' }).click();
  await expect(page.getByTestId('safety-answers')).toContainText('Is question one so?');
  await expect(panel(page).getByRole('alert')).toHaveCount(0);
});

for (const [where, colorScheme] of [
  ['home', 'light'],
  ['home', 'dark'],
  ['review', 'light'],
  ['review', 'dark'],
] as const) {
  const what = where === 'home' ? 'the notice on the home' : 'the answers on the review page';
  test(`${what} on a phone and wide, ${colorScheme}: readable, nothing cut off`, async ({
    page,
  }, info) => {
    await page.emulateMedia({ colorScheme });
    const rs = new ReviewStub();
    rs.waiting = { waiting_count: 1, not_ready_count: 0, newest_submitted_at: SENT };
    rs.reviews = [review(1, { attention: 'YES', hold_reasons: ['SAFETY_POLICY_REVIEW_REQUIRED'] })];
    rs.answers = [yes, stubAnswer({})];
    if (where === 'home') await openHome(page, rs);
    else await openReviews(page, rs, `/ops/ai-review/${reviewId(1)}`);
    await expect(
      where === 'home' ? notice(page) : page.getByTestId('safety-answers'),
    ).toBeVisible();
    await expectReflow(page);
    for (const [name, width] of [
      ['phone', 375],
      ['desktop', 1280],
    ] as const) {
      await page.setViewportSize({ width, height: 800 });
      await expectAccessible(page, `the safety answers, ${where}, ${name}, ${colorScheme}`);
      await page.screenshot({
        path: info.outputPath(`answers-${where}-${name}-${colorScheme}.png`),
      });
    }
  });
}
