import AxeBuilder from '@axe-core/playwright';
import { type Locator, type Page, type Route, expect } from '@playwright/test';

import { type Stubs, expectConsoleErrors, signInWithEmailCode, stub, test } from '../fixtures';
import { STORAGE_ORIGIN, WEB_ORIGIN } from '../playwright.config';
import {
  ME_ID,
  OTHER_ID,
  REVIEWER_ME,
  ReviewStub,
  assetId,
  caseId,
  review,
  reviewId,
} from '../review-stub';

/**
 * The AI review queue and workbench in a real browser (FIX-OPSW-005 D17): sign in, queue, route,
 * start, evidence, conclude, send back, safety close, and each refusal, driven as a reviewer would.
 * The API is a stateful, real-shaped stub that checks the bearer, the `Idempotency-Key`, the body and
 * the closed set of body fields; each test asserts what the server received. A failing request logs
 * a browser console error, which the suite fails on unless the test declares it.
 */

const REFUSED_STATUS = /Failed to load resource/;
/** A 1x1 transparent PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

interface World {
  readonly rs: ReviewStub;
  readonly stubs: Stubs;
  readonly logs: string[];
}

async function enter(page: Page, rs: ReviewStub, path = '/ops/ai-review'): Promise<World> {
  const logs: string[] = [];
  page.on('console', (message) => logs.push(message.text()));
  const stubs = await stub(page, REVIEWER_ME);
  stubs.handler = rs.handler;
  await page.route(`${STORAGE_ORIGIN}/**`, (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: PNG }),
  );
  await page.goto(path);
  await signInWithEmailCode(page);
  return { rs, stubs, logs };
}

const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);
const open = (n: number) => `/ops/ai-review/${reviewId(n)}`;
/** The server's last refusal, shown once at the top of the actions. */
const refusal = (page: Page): Locator => page.locator('[data-refusal]');
const press = (scope: Locator, name: string | RegExp) => scope.getByRole('button', { name });

/** The words of the button that shows what an action does, each its own. */
const REVIEW = {
  start: 'Review and confirm: Start review',
  'take-over': 'Review and confirm: Take over from a reviewer who may not review this case',
  conclude: 'Review the result',
  'send-back': 'Send back to the household',
  'safety-close': 'Close the case for safety',
  complete: 'Complete the review',
} as const;

/** Opens the line that folds an action away, as a person does. */
async function unfold(page: Page, line: string): Promise<void> {
  await page.locator('details:not([open]) > summary', { hasText: line }).click();
}
const MORE_EVIDENCE = 'Not enough evidence? Ask the household for more';
const CLOSE_INSTEAD = 'Close the case instead';

async function confirm(page: Page, id: keyof typeof REVIEW, title: string): Promise<void> {
  await press(panel(page, id), REVIEW[id]).click();
  await expect(page.getByTestId(`${id}-statement`)).toBeVisible();
  await press(panel(page, id), `Confirm: ${title}`).click();
}

const TAKE_OVER = 'Take over from a reviewer who may not review this case';

async function axe(page: Page): Promise<void> {
  // a client-side navigation re-renders the head: wait for the title, so a scan in that gap does
  // not report `document-title` (a page with no title still fails here)
  await expect(page).toHaveTitle(/\S/);
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
    'axe violations',
  ).toEqual([]);
}

const HELD_PERSON = ['NO_ACTIVE_SAFETY_POLICY' as const];
const noViolations = (rs: ReviewStub): void => {
  expect(rs.violations, 'requests that broke the contract').toEqual([]);
};

test('queue: the lists the server returned, who started each, and rule R-1 on the page', async ({
  page,
}) => {
  const rs = new ReviewStub();
  rs.reviews = [
    review(1, { hold_reasons: HELD_PERSON }),
    review(2, { status: 'REQUESTED', reviewer: null, case_version: 3 }),
    review(3, { reviewer: OTHER_ID, escalation: true }),
  ];
  rs.held = [
    {
      diagnostic_case_id: caseId(9),
      version: 5,
      hold_reasons: ['SAFETY_CHECK_REFUSED', 'MEDIA_FAILED'],
      usable: 0,
      arriving: 1,
      updated_at: '2026-11-05T09:00:00.000Z',
    },
  ];
  const world = await enter(page, rs);
  await expect(page.getByRole('heading', { name: 'AI review', exact: true })).toBeVisible();
  // the test version is said at the sign-in and under "About this app", not on the page itself
  await expect(page.getByTestId('r1-notice')).toBeHidden();
  const queue = page.locator('[data-section="queue"] tbody tr');
  await expect(queue).toHaveCount(3);
  await expect(queue.nth(0)).toContainText('No active safety policy (held for a person)');
  await expect(queue.nth(0)).toContainText('You');
  await expect(queue.nth(1)).toContainText('Waiting');
  await expect(queue.nth(1)).toContainText('Not started');
  await expect(queue.nth(2)).toContainText('Another reviewer');
  await expect(queue.nth(2)).toContainText('Yes');
  const held = page.locator('[data-section="held"] tbody tr');
  await expect(held).toHaveCount(1);
  await expect(held).toContainText('Safety check refused; An upload failed');
  await axe(page);
  const reads = rs.requestsTo(/^GET \/api\/v1\/manage\/(diagnostic-reviews|diagnostics\/held)$/);
  expect(reads.length).toBeGreaterThanOrEqual(2);
  for (const read of reads) expect(read.authorization).toMatch(/^Bearer /);
  expect(world.stubs.apiRequests).toContain('GET /api/v1/me');
  noViolations(rs);
});

test('an empty queue says so and does not suggest a fault', async ({ page }) => {
  const rs = new ReviewStub();
  await enter(page, rs);
  await expect(page.getByTestId('queue-empty')).toHaveText('Nothing is waiting.');
  await expect(page.getByTestId('held-empty')).toBeVisible();
  await axe(page);
});

test('route a held case, open it, start it: the versions and keys the server received', async ({
  page,
}) => {
  const rs = new ReviewStub();
  rs.held = [
    {
      diagnostic_case_id: caseId(5),
      version: 5,
      hold_reasons: HELD_PERSON,
      usable: 1,
      arriving: 0,
      updated_at: '2026-11-05T09:00:00.000Z',
    },
  ];
  await enter(page, rs);
  const row = page.locator('[data-section="held"] tbody tr');
  await row.getByRole('button', { name: 'Send to review' }).click();
  await expect(row).toContainText('does not clear a refusal');
  await row.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByTestId('routed')).toContainText('Routing does not clear a refusal');
  const routed = rs.requestsTo(/route-to-review$/);
  expect(routed).toHaveLength(1);
  expect(routed[0]?.path).toBe(`/api/v1/manage/diagnostics/${caseId(5)}/route-to-review`);
  expect(routed[0]?.body).toEqual({ expected_version: 5 });
  expect(routed[0]?.key).toMatch(/^[0-9a-f-]{36}$/);

  await page.getByRole('link', { name: 'Open the review' }).click();
  await expect(page.getByRole('heading', { name: /^AI review/ })).toBeVisible();
  await expect(page.getByTestId('read-only')).toHaveCount(0);
  await axe(page);
  await confirm(page, 'start', 'Start review');
  await expect(page.getByText('You', { exact: true })).toBeVisible();
  // the held-for-person actions appear once the server says the reviewer is the signed-in user
  await expect(panel(page, 'conclude')).toBeVisible();
  const started = rs.requestsTo(/\/start$/);
  expect(started).toHaveLength(1);
  expect(started[0]?.body).toEqual({ expected_version: 6 });
  expect(started[0]?.key).not.toBe(routed[0]?.key);
  noViolations(rs);
});

test('evidence is read on a click only; the links stay in memory and out of the address, storage and logs', async ({
  page,
}) => {
  const rs = new ReviewStub();
  rs.reviews = [review(1, { hold_reasons: HELD_PERSON })];
  rs.evidence.set(caseId(1), [{ asset_id: assetId(1), content_type: 'image/png' }]);
  const { logs } = await enter(page, rs, open(1));
  await expect(panel(page, 'conclude')).toBeVisible();
  expect(rs.requestsTo(/evidence$/)).toHaveLength(0);
  await page.getByRole('button', { name: 'Show evidence' }).click();
  const image = page.getByRole('img', { name: 'Evidence item 1 (image/png)' });
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth))
    .toBeGreaterThan(0);
  expect(rs.requestsTo(/evidence$/)).toHaveLength(1);
  await axe(page);
  const traces = await page.evaluate(() => ({
    url: location.href,
    storage: JSON.stringify(
      [localStorage, sessionStorage].map((area) =>
        Array.from({ length: area.length }, (_, i) => area.key(i)).map((k) => [
          k,
          k === null ? null : area.getItem(k),
        ]),
      ),
    ),
    cookie: document.cookie,
  }));
  for (const text of [traces.url, traces.storage, traces.cookie, ...logs]) {
    expect(text).not.toContain('secret-signature');
    expect(text).not.toContain('/signed/');
  }
  noViolations(rs);
});

/** Twenty seconds of silence: 8-bit mono PCM at 8 kHz, a format every browser build can play. */
function silence(): Buffer {
  const samples = 160_000;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + samples, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // one channel
  header.writeUInt32LE(8_000, 24);
  header.writeUInt32LE(8_000, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write('data', 36);
  header.writeUInt32LE(samples, 40);
  return Buffer.concat([header, Buffer.alloc(samples, 128)]);
}

test('AC-04 (FIX-OPSW-015): a video and an audio element play from the storage origin, and both are dropped at the expiry the server named', async ({
  page,
}) => {
  const rs = new ReviewStub();
  rs.reviews = [review(1, { hold_reasons: HELD_PERSON })];
  rs.evidence.set(caseId(1), [
    { asset_id: assetId(1), content_type: 'video/mp4' },
    { asset_id: assetId(2), content_type: 'audio/wav' },
  ]);
  rs.evidenceLifeMs = 8_000;
  await enter(page, rs, open(1));
  // the media element is what is proved, not a codec: both links answer with the same sound
  await page.route(`${STORAGE_ORIGIN}/**`, (route) =>
    route.fulfill({ status: 200, contentType: 'audio/wav', body: silence() }),
  );
  await page.getByRole('button', { name: 'Show evidence' }).click();
  const media = page.locator('main video, main audio');
  await expect(media).toHaveCount(2);
  for (const element of [page.locator('main video'), page.locator('main audio')]) {
    await element.evaluate((el: HTMLMediaElement) => el.play());
    await expect
      .poll(() => element.evaluate((el: HTMLMediaElement) => el.currentTime))
      .toBeGreaterThan(0);
  }
  await axe(page);
  await expect(page.getByText('The links expired and were dropped.')).toBeVisible({
    timeout: 15_000,
  });
  await expect(media).toHaveCount(0);
  expect(await page.content()).not.toContain('secret-signature');
  noViolations(rs);
});

test('a case that leaves the review while a person looks at it: said once for the page, with the way on; axe', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.reviews = [review(1, { hold_reasons: HELD_PERSON })];
  // the answers to the safety questions are still being read when the case leaves
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/safety-answers', async (route) => {
    if (route.request().method() === 'GET') await held;
    await route.fallback();
  });
  await enter(page, rs, open(1));
  await expect(panel(page, 'conclude')).toBeVisible();
  rs.reviews = [];
  const second = page.waitForResponse(
    (r) => r.url().endsWith('/safety-answers') && r.request().method() === 'GET',
  );
  await page.getByRole('button', { name: 'Show evidence' }).click();
  const said = page.locator('main [data-refusal="not_under_review"]');
  await expect(said).toHaveCount(1);
  await expect(said).toHaveAttribute('role', 'alert');
  release();
  await second;
  await expect(said).toHaveCount(1);
  await expect(page.locator('main').getByRole('alert')).toHaveCount(1);
  // the parts of the page are gone without a word of their own, and nothing can be decided any more
  await expect(page.locator('main [data-section]')).toHaveCount(0);
  await expect(page.locator('main [data-action]')).toHaveCount(0);
  await expect(page.getByTestId('not-in-queue')).toHaveCount(0);
  await expect(page.getByTestId('typed-not-shown')).toHaveCount(0);
  await axe(page);
  const wayOn = page.getByTestId('left-review-way-on');
  await expect(wayOn).toBeFocused();
  await wayOn.press('Enter');
  await expect(page.getByTestId('queue-empty')).toBeVisible();
});

/** The page cannot know whether typed text was sent or recorded, so it says neither. */
async function claimsNothingOfTheText(page: Page): Promise<void> {
  await expect(page.locator('main')).not.toContainText(/typed was not (sent|recorded)/);
}

/** Fills the result of review 1, confirms it, and lets the case leave while the answer is held back. */
async function leaveWhileSending(page: Page, rs: ReviewStub) {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  rs.reviews = [review(1, { hold_reasons: HELD_PERSON })];
  await page.route('**/conclude-with-result', async (route) => {
    if (route.request().method() === 'POST') await held;
    await route.fallback();
  });
  const { stubs } = await enter(page, rs, open(1));
  const form = panel(page, 'conclude');
  await form.getByLabel('Recommendation code').fill('CODE_ONE');
  await form.getByLabel('Trade the household can book').selectOption('PLUMBING');
  await form.getByLabel(/Private note/).fill('my private note');
  await press(form, REVIEW.conclude).click();
  await press(form, 'Confirm: Write the result').click();
  await expect(page.getByText('Sending.')).toBeVisible();
  const kept = rs.reviews;
  rs.leavesAtEvidence = true;
  await page.getByRole('button', { name: 'Show evidence' }).click();
  await expect(page.locator('main [data-refusal="not_under_review"]')).toHaveCount(1);
  return { release, kept, stubs };
}

test('a result under way when the case leaves: the page waits for its answer, says when there is none, and the same can be sent again', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  const { release, kept } = await leaveWhileSending(page, rs);
  const waiting = page.getByText('What you confirmed was sent. Waiting for the answer.');
  await expect(waiting).toBeVisible();
  await claimsNothingOfTheText(page);

  // no answer: whether the result was recorded is not known, with a reference, also after a Refresh
  rs.failNext = { match: /\/conclude-with-result$/, answer: unavailable, times: 3 };
  release();
  const answer = page.locator('main [data-refusal="unavailable"]');
  await expect(answer).toContainText('its result is not known');
  await expect(answer.getByTestId('support-reference')).toBeVisible();
  await expect(page.locator('main [data-refusal="not_under_review"]')).toHaveCount(1);
  // no form is on the page, so nothing is said of one
  await expect(answer).not.toContainText(/is kept|send it again only|read the record/);
  await claimsNothingOfTheText(page);
  await axe(page);
  const reads = queueReads(rs);
  await page.getByRole('button', { name: 'Refresh' }).click();
  // the list is read without the case before the case is put back below
  await expect.poll(() => queueReads(rs)).toBeGreaterThan(reads);
  await expect(page.getByTestId('not-in-queue')).toBeVisible();
  await expect(answer).toBeVisible();
  await claimsNothingOfTheText(page);

  // the same request under the same key says what became of it
  rs.reviews = kept;
  let answerIt: () => void = () => undefined;
  const again = new Promise<void>((resolve) => {
    answerIt = resolve;
  });
  await page.route('**/conclude-with-result', async (route) => {
    if (route.request().method() === 'POST') await again;
    await route.fallback();
  });
  await page.getByRole('button', { name: 'Send the same again' }).press('Enter');
  // the button is gone, and the focus is on the part that waits for the answer
  await expect(waiting).toBeVisible();
  await expect(page.getByTestId('last-step')).toBeFocused();
  answerIt();
  await expect(page.getByTestId('done')).toContainText(
    'The result was recorded. The case now waits for the household to decide.',
  );
  // the part that waited is gone, and the focus is on what became of it, not at the top of the page
  await expect(page.getByRole('group', { name: 'The result was recorded' })).toBeFocused();
  const sent = rs.requestsTo(/conclude-with-result$/);
  expect(sent).toHaveLength(4);
  expect(new Set(sent.map((r) => r.key)).size).toBe(1);
  expect(new Set(sent.map((r) => JSON.stringify(r.body))).size).toBe(1);
  noViolations(rs);
});

for (const [when, answered] of [
  ['got no answer', true],
  ['is still under way', false],
] as const) {
  test(`a result that ${when}, then the queue and the browser's Back: the page does not say that it was not sent`, async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const rs = new ReviewStub();
    const { release } = await leaveWhileSending(page, rs);
    if (answered) {
      rs.failNext = { match: /\/conclude-with-result$/, answer: unavailable, times: 3 };
      release();
      await expect(page.locator('main [data-refusal="unavailable"]')).toBeVisible();
    }
    await page.getByTestId('left-review-way-on').click();
    await expect(page.getByTestId('queue-empty')).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId('not-in-queue')).toBeVisible();
    await expect(page.getByTestId('typed-not-shown')).toBeVisible();
    await claimsNothingOfTheText(page);
    release();
  });
}

test('a result whose first try got no answer and whose retries were too many: the page does not say that it was not recorded', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  const { release, stubs } = await leaveWhileSending(page, rs);
  let tries = 0;
  stubs.handler = (request) => {
    if (request.method !== 'POST' || !request.path.endsWith('/conclude-with-result'))
      return rs.handler(request);
    tries += 1;
    return tries === 1 ? unavailable : tooMany;
  };
  release();
  const answer = page.locator('main [data-refusal="rate_limited"]');
  await expect(answer).toBeVisible({ timeout: 20_000 });
  await expect(answer).not.toContainText('is kept');
  expect(tries).toBeGreaterThan(1);
  await claimsNothingOfTheText(page);
});

test('two commands under way, and the last one is refused: the page does not say that the text was not recorded', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.reviews = [review(1, { hold_reasons: HELD_PERSON })];
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let refuse: () => void = () => undefined;
  const second = new Promise<void>((resolve) => {
    refuse = resolve;
  });
  await page.route('**/conclude-with-result', async (route) => {
    if (route.request().method() === 'POST') await held;
    await route.fallback();
  });
  await page.route('**/complete', async (route) => {
    if (route.request().method() === 'POST') await second;
    await route.fallback();
  });
  await enter(page, rs, open(1));
  const form = panel(page, 'conclude');
  await form.getByLabel('Recommendation code').fill('CODE_ONE');
  await form.getByLabel('Trade the household can book').selectOption('PLUMBING');
  await confirm(page, 'conclude', 'Write the result');
  await unfold(page, MORE_EVIDENCE);
  await confirm(page, 'send-back', 'Send back for more evidence');
  rs.leavesAtEvidence = true;
  await page.getByRole('button', { name: 'Show evidence' }).click();
  await expect(page.locator('main [data-refusal="not_under_review"]')).toHaveCount(1);
  rs.failNext = { match: /\/complete$/, answer: unroutable };
  refuse();
  await expect(page.locator('main [data-refusal="return_unroutable"]')).toBeVisible();
  const other = page.getByText('Something else you confirmed was sent too.');
  await expect(other).toBeVisible();
  await expect(page.getByTestId('typed-not-shown')).toBeVisible();
  await claimsNothingOfTheText(page);
  release();
  await expect(other).toHaveCount(0);
});

test('a result that is recorded after the case left the page: the page says so', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  const { release, kept } = await leaveWhileSending(page, rs);
  rs.reviews = kept;
  release();
  await expect(page.getByTestId('done')).toContainText('The result was recorded');
});

test('a case that leaves while something is typed: the page says that it is no longer shown', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.reviews = [review(1, { hold_reasons: HELD_PERSON })];
  await enter(page, rs, open(1));
  await panel(page, 'conclude').getByLabel('Scope note for the household').fill('inspect the fan');
  rs.leavesAtEvidence = true;
  await page.getByRole('button', { name: 'Show evidence' }).click();
  await expect(page.locator('main [data-refusal="not_under_review"]')).toHaveCount(1);
  await expect(page.getByTestId('typed-not-shown')).toHaveText(
    'What you typed is no longer shown here.',
  );
  await claimsNothingOfTheText(page);
  expect(rs.requests.filter((r) => r.method === 'POST')).toHaveLength(0);
});

test('evidence refused once the case is no longer under review', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.reviews = [review(1, { hold_reasons: HELD_PERSON })];
  await enter(page, rs, open(1));
  await expect(panel(page, 'conclude')).toBeVisible();
  rs.leavesAtEvidence = true;
  // the safety questions read again at any moment and may say the same, so the proof is the answer to
  // the evidence itself; the page then says it once for all its parts
  const evidence = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/evidence'));
  await page.getByRole('button', { name: 'Show evidence' }).click();
  const answer = await evidence;
  expect(answer.status()).toBe(409);
  expect(await answer.json()).toMatchObject({ error: { code: 'DIAGNOSIS_CASE_NOT_UNDER_REVIEW' } });
  await expect(page.locator('main').getByRole('alert')).toHaveCount(1);
  await expect(page.locator('main').getByRole('alert')).toContainText('no longer under review');
  await expect(page.locator('main img, main video, main audio')).toHaveCount(0);
});

test('Refresh after the case left the review reads the queue again, and shows the review when it is back', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  const held = review(1, { hold_reasons: HELD_PERSON });
  rs.reviews = [held];
  await enter(page, rs, open(1));
  await expect(panel(page, 'conclude')).toBeVisible();
  rs.leavesAtEvidence = true;
  await page.getByRole('button', { name: 'Show evidence' }).click();
  await expect(page.locator('main [data-refusal="not_under_review"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByTestId('not-in-queue')).toBeVisible();
  await expect(page.locator('main [data-refusal]')).toHaveCount(0);
  rs.reviews = [held];
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(panel(page, 'conclude')).toBeVisible();
});

test('a written result for a case held for a person: the exact request, then the review leaves the queue', async ({
  page,
}) => {
  const rs = new ReviewStub();
  rs.reviews = [review(1, { hold_reasons: HELD_PERSON })];
  await enter(page, rs, open(1));
  const form = panel(page, 'conclude');
  await expect(page.getByTestId('result-duty')).toContainText('do the repair themselves');
  await expect(page.getByTestId('usable-count')).toHaveText('1');
  const trade = form.getByLabel('Trade the household can book');
  await form.getByLabel('Recommendation code').fill('CODE_ONE');
  // the reviewer must answer: nothing is chosen for them, and a retired trade is not offered
  await expect(trade.locator('option')).toHaveText([
    'Choose one',
    'HVAC',
    'Plumbing',
    'No trade fits (the household cannot book)',
  ]);
  await expect(press(form, REVIEW.conclude)).toBeDisabled();
  await trade.selectOption('PLUMBING');
  await form.getByLabel('Scope note for the household').fill('inspect the blower');
  await form.getByLabel(/Private note/).fill('my private note');
  await axe(page);
  await press(form, REVIEW.conclude).click();
  // the statement is shown and the fields are locked while it is
  await expect(page.getByTestId('conclude-statement')).toContainText(
    'preliminary result that a person wrote',
  );
  await expect(page.getByTestId('conclude-statement')).toContainText('can book a Plumbing visit');
  await expect(form.getByLabel('Recommendation code')).toBeDisabled();
  await axe(page);
  await press(form, 'Confirm: Write the result').click();
  await expect(page.getByTestId('done')).toContainText('The result was recorded');
  const sent = rs.requestsTo(/conclude-with-result$/);
  expect(sent).toHaveLength(1);
  expect(sent[0]?.body).toEqual({
    expected_version: 7,
    recommendation_code: 'CODE_ONE',
    trade_code: 'PLUMBING',
    scope_content: { summary: 'inspect the blower' },
    notes: 'my private note',
  });
  expect(sent[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
  await page.getByRole('link', { name: 'Back to the queue' }).click();
  await expect(page.getByTestId('queue-empty')).toBeVisible();
  noViolations(rs);
});

test('the floor: no result is offered without a usable upload or while one is arriving', async ({
  page,
}) => {
  const rs = new ReviewStub();
  rs.reviews = [
    review(1, { hold_reasons: HELD_PERSON, usable: 0 }),
    review(2, { hold_reasons: HELD_PERSON, usable: 3, arriving: 1 }),
  ];
  await enter(page, rs, open(1));
  await expect(page.getByTestId('result-not-offered')).toContainText(
    'no verified, processed upload',
  );
  await expect(panel(page, 'conclude')).toHaveCount(0);
  await expect(panel(page, 'send-back')).toBeVisible();
  await axe(page);
  await page.goto(open(2));
  await expect(page.getByTestId('result-not-offered')).toContainText('an upload is still arriving');
  await expect(panel(page, 'conclude')).toHaveCount(0);
  await expect(page.getByTestId('arriving-count')).toHaveText('1');
  // waiting is the way on here, so the send-back is not a button to press by mistake
  await expect(panel(page, 'send-back')).toBeHidden();
  await unfold(page, MORE_EVIDENCE);
  await expect(panel(page, 'send-back')).toBeVisible();
  expect(rs.requestsTo(/conclude-with-result$/)).toHaveLength(0);
});

test('conclude refusals keep the typed text; the same body reuses its key and an edit renews it', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.reviews = [review(1, { hold_reasons: HELD_PERSON })];
  rs.approvedCodes = ['APPROVED_CODE'];
  await enter(page, rs, open(1));
  const form = panel(page, 'conclude');
  const code = form.getByLabel('Recommendation code');
  await expect(code).toBeVisible();
  await form.getByLabel('Trade the household can book').selectOption('HVAC');
  const attempt = async (value: string): Promise<void> => {
    await code.fill(value);
    await press(form, REVIEW.conclude).click();
    await press(form, 'Confirm: Write the result').click();
  };

  await attempt('PRICE_450');
  await expect(refusal(page)).toContainText('A price, range or estimate figure is not allowed');
  await expect(code).toHaveValue('PRICE_450');
  await attempt('DO_IT_YOURSELF');
  await expect(refusal(page)).toContainText('A do-it-yourself outcome is not allowed');
  await expect(code).toHaveValue('DO_IT_YOURSELF');
  await attempt('OTHER_CODE');
  await expect(refusal(page)).toContainText('not on the approved list');
  await expect(code).toHaveValue('OTHER_CODE');
  await expect(refusal(page).getByTestId('support-reference')).toBeVisible();
  // the same body sent again is the same submission: the same key
  await press(form, REVIEW.conclude).click();
  await press(form, 'Confirm: Write the result').click();
  // the request reaches the stub through the app's server, so it is awaited, not assumed
  await expect.poll(() => rs.requestsTo(/conclude-with-result$/).length).toBe(4);
  const sent = rs.requestsTo(/conclude-with-result$/);
  expect(sent.map((r) => (r.body as { recommendation_code: string }).recommendation_code)).toEqual([
    'PRICE_450',
    'DO_IT_YOURSELF',
    'OTHER_CODE',
    'OTHER_CODE',
  ]);
  expect(sent[3]?.key).toBe(sent[2]?.key);
  expect(new Set(sent.map((r) => r.key)).size).toBe(3);
  // nothing the server refused reached the household: the review is still in the queue
  expect(rs.reviews).toHaveLength(1);
  await axe(page);
  // an approved code goes through
  await code.fill('APPROVED_CODE');
  await press(form, REVIEW.conclude).click();
  await press(form, 'Confirm: Write the result').click();
  await expect(page.getByTestId('done')).toBeVisible();
  noViolations(rs);
});

test('the send-back is folded below the result, its button has its own words, and the result says what it waits for', async ({
  page,
}) => {
  const rs = new ReviewStub();
  rs.reviews = [review(1, { hold_reasons: HELD_PERSON })];
  await enter(page, rs, open(1));
  const form = panel(page, 'conclude');
  const missing = page.getByTestId('conclude-missing');
  await expect(press(form, REVIEW.conclude)).toBeDisabled();
  await expect(press(form, REVIEW.conclude)).toHaveAccessibleDescription(
    'To go on, fill in: the recommendation code and the trade the household can book.',
  );
  // the one other button that ends the review cannot be pressed before its line is opened
  const actions = page.locator('[data-section="actions"]');
  await expect(actions.getByRole('button')).toHaveText([REVIEW.conclude]);
  await form.getByLabel('Recommendation code').fill('CODE_ONE');
  await expect(missing).toHaveText('To go on, fill in: the trade the household can book.');
  await form.getByLabel('Trade the household can book').selectOption('HVAC');
  await expect(missing).toHaveCount(0);
  await expect(press(form, REVIEW.conclude)).toBeEnabled();
  await unfold(page, MORE_EVIDENCE);
  await expect(actions.getByRole('button')).toHaveText([REVIEW.conclude, REVIEW['send-back']]);
  await axe(page);
  // a line that holds something typed is open when the review comes back
  await panel(page, 'send-back')
    .getByLabel(/Private note/)
    .fill('begun');
  await page.getByRole('link', { name: 'Back to the queue' }).click();
  await page
    .locator(`a[href="${open(1)}"]`)
    .first()
    .click();
  await expect(panel(page, 'send-back').getByLabel(/Private note/)).toHaveValue('begun');
  await expect(panel(page, 'send-back')).toBeVisible();
  expect(rs.requestsTo(/\/(complete|conclude-with-result)$/)).toHaveLength(0);
  noViolations(rs);
});

test('free text is refused for invited users: the scope refusal is shown and the field stays', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.release = true;
  rs.reviews = [review(1, { hold_reasons: HELD_PERSON })];
  await enter(page, rs, open(1));
  const form = panel(page, 'conclude');
  await form.getByLabel('Recommendation code').fill('CODE_ONE');
  await form.getByLabel('Trade the household can book').selectOption('none');
  await form.getByLabel('Scope note for the household').fill('some words');
  await press(form, REVIEW.conclude).click();
  await press(form, 'Confirm: Write the result').click();
  await expect(refusal(page)).toContainText('Free text for the household is not accepted here');
  await expect(form.getByLabel('Scope note for the household')).toHaveValue('some words');
  // removing it lets the approved code go through
  await form.getByLabel('Scope note for the household').fill('');
  await press(form, REVIEW.conclude).click();
  await press(form, 'Confirm: Write the result').click();
  await expect(page.getByTestId('done')).toBeVisible();
  expect(
    (rs.requestsTo(/conclude-with-result$/)[1]?.body as Record<string, unknown>).scope_content,
  ).toBeUndefined();
});

test('a reviewer who may not read the trades types the code; an unknown one is refused and kept; none is an answer', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.trades = null;
  rs.reviews = [review(1, { hold_reasons: HELD_PERSON })];
  await enter(page, rs, open(1));
  const form = panel(page, 'conclude');
  const trade = form.getByLabel(/^Trade the household can book/);
  await form.getByLabel('Recommendation code').fill('CODE_ONE');
  await expect(press(form, REVIEW.conclude)).toBeDisabled();
  await trade.fill('ROOFING');
  await axe(page);
  await press(form, REVIEW.conclude).click();
  await press(form, 'Confirm: Write the result').click();
  await expect(refusal(page)).toContainText('Fixora does not know that trade');
  await expect(trade).toHaveValue('ROOFING');
  await form.getByLabel(/No trade fits/).check();
  await press(form, REVIEW.conclude).click();
  await expect(page.getByTestId('conclude-statement')).toContainText('cannot book');
  await press(form, 'Confirm: Write the result').click();
  await expect(page.getByTestId('done')).toBeVisible();
  expect(rs.requestsTo(/conclude-with-result$/).map((r) => r.body)).toEqual([
    { expected_version: 7, recommendation_code: 'CODE_ONE', trade_code: 'ROOFING' },
    { expected_version: 7, recommendation_code: 'CODE_ONE' },
  ]);
  noViolations(rs);
});

test('a refused case: the safety close is the only action, an unapproved reference is refused, an approved one closes it', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.reviews = [
    review(1, { hold_reasons: ['SAFETY_CHECK_REFUSED'] }),
    review(2, { escalation: true }),
  ];
  await enter(page, rs, open(1));
  await expect(page.getByTestId('safety-only')).toContainText('never sent to AI');
  for (const other of ['conclude', 'send-back', 'complete', 'start']) {
    await expect(panel(page, other), other).toHaveCount(0);
  }
  await expect(page.getByRole('button', { name: /more evidence|result/i })).toHaveCount(0);
  const form = panel(page, 'safety-close');
  await form.getByLabel('Guidance reference').fill('NOT_APPROVED');
  await form.getByLabel('Guidance version').fill('1');
  await axe(page);
  await press(form, REVIEW['safety-close']).click();
  await expect(page.getByTestId('safety-close-statement')).toContainText(
    'The household receives no result',
  );
  await press(form, 'Confirm: Close with safety guidance').click();
  await expect(refusal(page)).toContainText('not on the approved list');
  await expect(form.getByLabel('Guidance reference')).toHaveValue('NOT_APPROVED');
  await form.getByLabel('Guidance reference').fill('GUIDE_ONE');
  await press(form, REVIEW['safety-close']).click();
  await press(form, 'Confirm: Close with safety guidance').click();
  await expect(page.getByTestId('done')).toContainText('The case is closed');
  const sent = rs.requestsTo(/close-with-safety-guidance$/);
  expect(sent.map((r) => r.body)).toEqual([
    { expected_version: 7, guidance_id: 'NOT_APPROVED', guidance_version: 1 },
    { expected_version: 7, guidance_id: 'GUIDE_ONE', guidance_version: 1 },
  ]);
  expect(sent[1]?.key).not.toBe(sent[0]?.key);
  // an escalated case is the same: the safety close only
  await page.goto(open(2));
  await expect(page.getByTestId('safety-only')).toContainText('safety escalation is recorded');
  await expect(panel(page, 'send-back')).toHaveCount(0);
  await expect(panel(page, 'conclude')).toHaveCount(0);
  // a refused case, whatever is sent to the other routes, nothing but the close was ever sent
  expect(rs.requestsTo(/\/(complete|conclude-with-result)$/)).toHaveLength(0);
  noViolations(rs);
});

test('send back for more evidence: the request, and the server refusing it at its limit', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.reviews = [
    review(1, { hold_reasons: HELD_PERSON, returns: 0 }),
    review(2, { hold_reasons: HELD_PERSON, returns: 2 }),
  ];
  await enter(page, rs, open(1));
  await expect(panel(page, 'send-back')).toContainText('It has not been sent back yet.');
  await unfold(page, MORE_EVIDENCE);
  await confirm(page, 'send-back', 'Send back for more evidence');
  await expect(page.getByTestId('done')).toContainText('sent back for more evidence');
  const first = rs.requestsTo(/\/complete$/);
  expect(first[0]?.body).toEqual({ expected_version: 7, outcome: 'MORE_EVIDENCE_REQUIRED' });
  await page.goto(open(2));
  await expect(panel(page, 'send-back')).toContainText('It has been sent back 2 times already.');
  const form = panel(page, 'send-back');
  await unfold(page, MORE_EVIDENCE);
  await form.getByLabel(/Private note/).fill('kept note');
  await press(form, REVIEW['send-back']).click();
  await press(form, 'Confirm: Send back for more evidence').click();
  await expect(refusal(page)).toContainText('cannot go back for more evidence');
  await expect(form.getByLabel(/Private note/)).toHaveValue('kept note');
  await axe(page);
  noViolations(rs);
});

for (const [name, before, after] of [
  ['an upload became usable', { hold_reasons: HELD_PERSON, usable: 0 }, { usable: 1 }],
  ['the case was held for a person', {}, { hold_reasons: HELD_PERSON }],
] as const) {
  test(`a send-back refused because ${name}: its line stays open, and the focus returns to its button`, async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const rs = new ReviewStub();
    rs.reviews = [review(1, before)];
    const { stubs } = await enter(page, rs, open(1));
    const form = panel(page, 'send-back');
    await expect(form).toHaveCount(1);
    if (!(await form.isVisible())) await unfold(page, MORE_EVIDENCE);
    stubs.handler = (request) => {
      const current = rs.find(1);
      if (request.method === 'POST' && current?.case_version === 7)
        Object.assign(current, after, { case_version: 8 });
      const answer = rs.handler(request);
      return answer === undefined ? answer : { ...answer, delayMs: 300 };
    };
    await press(form, REVIEW['send-back']).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(refusal(page)).toBeVisible();
    await expect(panel(page, 'conclude')).toBeVisible();
    await expect(press(form, REVIEW['send-back'])).toBeEnabled();
    await expect(press(form, REVIEW['send-back'])).toBeFocused();
  });
}

test('a send-back that needed the code: its line is open again after the code, with nothing typed in it', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.reviews = [review(1, { hold_reasons: HELD_PERSON })];
  await enter(page, rs, open(1));
  await unfold(page, MORE_EVIDENCE);
  rs.failNext = {
    match: /\/complete$/,
    answer: {
      status: 403,
      body: {
        error: {
          code: 'AUTH_MULTI_FACTOR_REQUIRED',
          message: 'SERVER PROSE',
          retryable: false,
          details: {},
        },
      },
    },
  };
  await confirm(page, 'send-back', 'Send back for more evidence');
  await page.getByRole('button', { name: 'Enter the code' }).click();
  await expect(press(panel(page, 'send-back'), REVIEW['send-back'])).toBeFocused();
  await confirm(page, 'send-back', 'Send back for more evidence');
  await expect(page.getByTestId('done')).toContainText('sent back for more evidence');
  noViolations(rs);
});

test('an open step ends when the case changed meanwhile, and what was typed stays', async ({
  page,
}) => {
  const rs = new ReviewStub();
  rs.reviews = [review(1, { hold_reasons: HELD_PERSON })];
  await enter(page, rs, open(1));
  const form = panel(page, 'send-back');
  await unfold(page, MORE_EVIDENCE);
  await form.getByLabel(/Private note/).fill('one photo is not enough');
  await press(form, REVIEW['send-back']).click();
  const statement = page.getByTestId('send-back-statement');
  await expect(statement).toBeVisible();
  const comesBack = (): Promise<unknown> =>
    page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const reads = rs.requestsTo(/^GET \/api\/v1\/manage\/diagnostic-reviews$/).length;
  await comesBack();
  await expect
    .poll(() => rs.requestsTo(/^GET \/api\/v1\/manage\/diagnostic-reviews$/).length)
    .toBeGreaterThan(reads);
  await expect(statement).toBeVisible();
  // away from the tab: another upload became usable
  Object.assign(rs.find(1) ?? {}, { usable: 2, case_version: 8 });
  await comesBack();
  await expect(page.getByTestId('usable-count')).toHaveText('2');
  await expect(statement).toHaveCount(0);
  await expect(form.getByLabel(/Private note/)).toHaveValue('one photo is not enough');
  expect(rs.requestsTo(/^POST /)).toHaveLength(0);
  noViolations(rs);
});

test('an ordinary review is completed as result ready; nothing else is offered', async ({
  page,
}) => {
  const rs = new ReviewStub();
  rs.reviews = [review(1)];
  await enter(page, rs, open(1));
  await expect(panel(page, 'complete')).toBeVisible();
  await expect(panel(page, 'conclude')).toHaveCount(0);
  await expect(panel(page, 'safety-close')).toHaveCount(0);
  await confirm(page, 'complete', 'Complete as result ready');
  await expect(page.getByTestId('done')).toContainText('completed as result ready');
  expect(rs.requestsTo(/\/complete$/)[0]?.body).toEqual({
    expected_version: 7,
    outcome: 'RESULT_READY',
  });
});

test('another reviewer sees the review read only; losing it between the read and the click is handled', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.reviews = [review(1, { reviewer: OTHER_ID }), review(2, { hold_reasons: HELD_PERSON })];
  await enter(page, rs, open(1));
  await expect(page.getByTestId('read-only')).toContainText('Another reviewer started this review');
  for (const id of ['start', 'conclude', 'send-back', 'complete', 'safety-close']) {
    await expect(panel(page, id), id).toHaveCount(0);
  }
  await axe(page);
  // mine in the queue read; another administrator takes it before the click
  await page.goto(open(2));
  const form = panel(page, 'conclude');
  await form.getByLabel('Recommendation code').fill('CODE_ONE');
  await form.getByLabel('Trade the household can book').selectOption('PLUMBING');
  await press(form, REVIEW.conclude).click();
  rs.steal(2);
  await press(form, 'Confirm: Write the result').click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Only the reviewer who started this review' }),
  ).toBeVisible();
  // the list was read again, so the actions are gone
  await expect(page.getByTestId('read-only')).toBeVisible();
  await expect(panel(page, 'conclude')).toHaveCount(0);
});

test('a review is taken over only when its reviewer may not review the case; then it can be ended', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.reviews = [review(1, { reviewer: OTHER_ID, escalation: true })];
  await enter(page, rs, open(1));
  // the named reviewer may review it: refused, and nothing changes
  await confirm(page, 'take-over', TAKE_OVER);
  await expect(
    page.getByRole('alert').filter({ hasText: 'This review stays with its reviewer' }),
  ).toBeVisible();
  await expect(page.getByTestId('read-only')).toBeVisible();
  expect(rs.find(1)?.reviewer).toBe(OTHER_ID);
  // the named reviewer may not
  rs.namedReviewerMayNotReview = true;
  await confirm(page, 'take-over', TAKE_OVER);
  await expect(panel(page, 'safety-close')).toBeVisible();
  await expect(panel(page, 'take-over')).toHaveCount(0);
  expect(rs.requestsTo(/\/start$/).at(-1)?.body).toEqual({ expected_version: 7 });
  await axe(page);
});

test('a safety close refused for the reviewer sends them to another reviewer at once; what they typed stays', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.reviews = [review(1, { escalation: true })];
  await enter(page, rs, open(1));
  const form = panel(page, 'safety-close');
  await form.getByLabel('Guidance reference').fill('GUIDE_ONE');
  await form.getByLabel('Guidance version').fill('1');
  rs.failNext = {
    match: /close-with-safety-guidance$/,
    answer: {
      status: 403,
      body: { error: { code: 'AUTH_FORBIDDEN', message: 'x', retryable: false, details: {} } },
    },
  };
  await confirm(page, 'safety-close', 'Close with safety guidance');
  const notice = page.getByRole('alert').filter({ hasText: 'The case is still open' });
  await expect(notice).toContainText('contact another reviewer now');
  await expect(form.getByLabel('Guidance reference')).toHaveValue('GUIDE_ONE');
  await expect(page.getByTestId('done')).toHaveCount(0);
  await axe(page);
});

test('a version conflict whose new read fails: the page does not say that it was read again', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.reviews = [review(1, { escalation: true })];
  await enter(page, rs, open(1));
  const form = panel(page, 'safety-close');
  await form.getByLabel('Guidance reference').fill('GUIDE_ONE');
  await form.getByLabel('Guidance version').fill('1');
  const current = rs.find(1);
  if (current !== undefined) current.case_version = 9;
  await press(form, REVIEW['safety-close']).click();
  rs.failNext = { match: /\/manage\/diagnostic-reviews$/, answer: unavailable };
  await press(form, 'Confirm: Close with safety guidance').click();
  const said = page.locator('[data-refusal="conflict"]');
  await expect(said).toContainText('could not be read again just now');
  await expect(said).not.toContainText('was read again');
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(said).toContainText('was read again');
});

test('a version conflict reads the lists again, keeps the text and sends the new version under a new key', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.reviews = [review(1, { escalation: true })];
  await enter(page, rs, open(1));
  const form = panel(page, 'safety-close');
  await form.getByLabel('Guidance reference').fill('GUIDE_ONE');
  await form.getByLabel('Guidance version').fill('1');
  await press(form, REVIEW['safety-close']).click();
  const reads = rs.requestsTo(/^GET \/api\/v1\/manage\/diagnostic-reviews$/).length;
  const current = rs.find(1);
  if (current !== undefined) current.case_version = 9;
  await press(form, 'Confirm: Close with safety guidance').click();
  await expect(refusal(page)).toContainText('The case changed since you opened it');
  await expect(form.getByLabel('Guidance reference')).toHaveValue('GUIDE_ONE');
  await expect
    .poll(() => rs.requestsTo(/^GET \/api\/v1\/manage\/diagnostic-reviews$/).length)
    .toBeGreaterThan(reads);
  await press(form, REVIEW['safety-close']).click();
  await press(form, 'Confirm: Close with safety guidance').click();
  await expect(page.getByTestId('done')).toBeVisible();
  const sent = rs.requestsTo(/close-with-safety-guidance$/);
  expect(sent.map((r) => (r.body as { expected_version: number }).expected_version)).toEqual([
    7, 9,
  ]);
  expect(sent[1]?.key).not.toBe(sent[0]?.key);
});

test('M-2: typed text survives a 503 on tab focus, and the actions come back with the server', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.reviews = [review(1)];
  const { stubs } = await enter(page, rs, open(1));
  const form = panel(page, 'complete');
  await form.getByLabel(/Private note/).fill('a note typed before the outage');
  const good = stubs.me;
  stubs.me = {
    status: 503,
    body: {
      error: { code: 'AUTH_AUTHORIZER_UNAVAILABLE', message: 'x', retryable: true, details: {} },
    },
  };
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByTestId('degraded')).toContainText('actions are switched off');
  // the shell, the page and the text are still there; the action is off
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await expect(form.getByLabel(/Private note/)).toHaveValue('a note typed before the outage');
  await expect(press(form, REVIEW.complete)).toBeDisabled();
  await axe(page);
  // the server answers again on the next focus
  stubs.me = good;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByTestId('degraded')).toHaveCount(0);
  await expect(form.getByLabel(/Private note/)).toHaveValue('a note typed before the outage');
  await expect(press(form, REVIEW.complete)).toBeEnabled();
  // a refusal of the person is not kept: the shell goes
  stubs.me = {
    status: 403,
    body: { error: { code: 'AUTH_FORBIDDEN', message: 'x', retryable: false, details: {} } },
  };
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByRole('heading', { name: 'You do not have access' })).toBeVisible();
  await expect(page.getByLabel(/Private note/)).toHaveCount(0);
});

test('M-2: going offline keeps the shell and the text; coming back restores the actions', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource|net::ERR/);
  const rs = new ReviewStub();
  rs.reviews = [review(1)];
  await enter(page, rs, open(1));
  const form = panel(page, 'complete');
  await form.getByLabel(/Private note/).fill('typed while online');
  // the network fails for the browser's API requests (to this app's own origin, FIX-SEC-005)
  const dropAll = (route: Route): Promise<void> => route.abort('internetdisconnected');
  await page.route(`${WEB_ORIGIN}/api/v1/**`, dropAll);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByTestId('degraded')).toBeVisible();
  await expect(form.getByLabel(/Private note/)).toHaveValue('typed while online');
  await page.unroute(`${WEB_ORIGIN}/api/v1/**`, dropAll);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByTestId('degraded')).toHaveCount(0);
  await expect(form.getByLabel(/Private note/)).toHaveValue('typed while online');
});

test('M-2: an ended session removes the shell, and the typed text is back after signing in again', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.reviews = [review(1)];
  const { stubs } = await enter(page, rs, open(1));
  const form = panel(page, 'complete');
  await form.getByLabel(/Private note/).fill('survives the session');
  const good = stubs.me;
  stubs.me = {
    status: 401,
    body: {
      error: { code: 'AUTH_CREDENTIAL_EXPIRED', message: 'x', retryable: false, details: {} },
    },
  };
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByRole('heading', { name: 'Your session has ended' })).toBeVisible();
  await expect(page.getByLabel(/Private note/)).toHaveCount(0);
  stubs.me = good;
  await signInWithEmailCode(page);
  await expect(panel(page, 'complete').getByLabel(/Private note/)).toHaveValue(
    'survives the session',
  );
});

test('signing out drops what was typed', async ({ page }) => {
  const rs = new ReviewStub();
  rs.reviews = [review(1)];
  await enter(page, rs, open(1));
  await panel(page, 'complete')
    .getByLabel(/Private note/)
    .fill('must not outlive the sign-out');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'You are signed out' })).toBeVisible();
  await signInWithEmailCode(page);
  await expect(panel(page, 'complete').getByLabel(/Private note/)).toHaveValue('');
});

test('the missing second factor from the queue read is its own screen, with no sign-in loop', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.failNext = {
    match: /diagnostic-reviews$/,
    answer: {
      status: 401,
      body: {
        error: { code: 'AUTH_MULTI_FACTOR_REQUIRED', message: 'x', retryable: false, details: {} },
      },
    },
  };
  const { stubs } = await enter(page, rs);
  await expect(
    page.getByRole('heading', { name: 'A second sign-in step is required' }),
  ).toBeVisible();
  await expect(page.getByLabel('Work email')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /sign in again/i })).toHaveCount(0);
  // the admission check's queue read learned it (FIX-SEC-004 D7): no shell, no second read
  expect(
    stubs.apiRequests.filter((r) => r === 'GET /api/v1/manage/diagnostic-reviews'),
  ).toHaveLength(1);
  await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
  await axe(page);
});

test('an unexpected failure of the queue read is no refusal and has a reference, and the lists can be read again', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.failNext = {
    match: /diagnostic-reviews$/,
    after: 1, // the admission check's read passes; the queue screen's own read fails
    answer: {
      status: 500,
      body: {
        error: { code: 'SOMETHING_NEW', message: 'SERVER PROSE', retryable: false, details: {} },
      },
    },
  };
  await enter(page, rs);
  await expect(refusal(page)).toContainText('Fixora did not answer as expected');
  await expect(refusal(page)).not.toContainText('refused');
  await expect(page.getByTestId('support-reference')).toBeVisible();
  await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByTestId('queue-empty')).toBeVisible();
});

test('a review that is not in the queue is closed or does not exist', async ({ page }) => {
  const rs = new ReviewStub();
  await enter(page, rs, open(7));
  await expect(page.getByTestId('not-in-queue')).toContainText('closed, or it does not exist');
  await axe(page);
});

test('the navigation reaches the queue from the home page', async ({ page }) => {
  const rs = new ReviewStub();
  await enter(page, rs, '/ops');
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'AI review' })
    .click();
  await expect(page.getByRole('heading', { name: 'AI review', exact: true })).toBeVisible();
  expect(ME_ID).toBeTruthy();
});

// ---- review fixes: M1, M2, M3 and the minors -----------------------------------------------------

const unavailable = {
  status: 503,
  body: {
    error: { code: 'AUTH_AUTHORIZER_UNAVAILABLE', message: 'x', retryable: true, details: {} },
  },
} as const;
const tooMany = {
  status: 429,
  body: { error: { code: 'RATE_LIMITED', message: 'x', retryable: true, details: {} } },
} as const;
const unroutable = {
  status: 409,
  body: {
    error: {
      code: 'DIAGNOSIS_REVIEW_OUTCOME_UNROUTABLE',
      message: 'x',
      retryable: false,
      details: {},
    },
  },
} as const;
const mfa = {
  status: 401,
  body: {
    error: { code: 'AUTH_MULTI_FACTOR_REQUIRED', message: 'x', retryable: false, details: {} },
  },
} as const;
const focus = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
const reconnect = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('online')));
const queueReads = (rs: ReviewStub) =>
  rs.requestsTo(/^GET \/api\/v1\/manage\/diagnostic-reviews$/).length;
const heldReads = (rs: ReviewStub) =>
  rs.requestsTo(/^GET \/api\/v1\/manage\/diagnostics\/held$/).length;

test('M1: with nothing usable the safety close is offered beside the send-back, and it ends the case', async ({
  page,
}) => {
  const rs = new ReviewStub();
  rs.reviews = [
    review(1, { hold_reasons: HELD_PERSON, usable: 0 }),
    review(2, { hold_reasons: HELD_PERSON, usable: 2 }),
    review(3, { hold_reasons: HELD_PERSON, usable: 0, arriving: 1 }),
  ];
  await enter(page, rs, open(1));
  await expect(panel(page, 'send-back')).toBeVisible();
  await expect(panel(page, 'safety-close')).toBeHidden();
  await unfold(page, CLOSE_INSTEAD);
  await expect(panel(page, 'safety-close')).toBeVisible();
  // the way on is drawn as a button to press, the other end of the case is not
  const colour = (id: keyof typeof REVIEW) =>
    press(panel(page, id), REVIEW[id]).evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(await colour('send-back')).not.toBe(await colour('safety-close'));
  await expect(panel(page, 'conclude')).toHaveCount(0);
  await expect(page.getByTestId('result-not-offered')).toContainText(
    'Fixora refuses it once its limit is reached',
  );
  await axe(page);
  const form = panel(page, 'safety-close');
  await form.getByLabel('Guidance reference').fill('GUIDE_ONE');
  await form.getByLabel('Guidance version').fill('1');
  await press(form, REVIEW['safety-close']).click();
  const statement = page.getByTestId('safety-close-statement');
  await expect(statement).toContainText('held for a person; it was not refused');
  await expect(statement).toContainText('safety-stop notice');
  await expect(statement).toContainText('outcome safety escalation');
  await press(form, 'Confirm: Close with safety guidance').click();
  await expect(page.getByTestId('done')).toContainText('The case is closed');
  expect(rs.requestsTo(/close-with-safety-guidance$/)[0]?.body).toEqual({
    expected_version: 7,
    guidance_id: 'GUIDE_ONE',
    guidance_version: 1,
  });
  // while a result is allowed, or an upload is arriving, no close
  await page.goto(open(2));
  await expect(panel(page, 'conclude')).toBeVisible();
  await expect(panel(page, 'safety-close')).toHaveCount(0);
  await page.goto(open(3));
  await expect(page.getByTestId('result-not-offered')).toBeVisible();
  await expect(panel(page, 'safety-close')).toHaveCount(0);
  noViolations(rs);
});

test('AC-01: the queue is read again on focus, on reconnect and on the button, and not otherwise', async ({
  page,
}) => {
  const rs = new ReviewStub();
  rs.reviews = [review(1)];
  await enter(page, rs);
  // FIX-SEC-004 D7: on entry, focus and reconnect the gate's admission check reads the queue as
  // well as the screen; the Refresh button is the screen's alone. The held list is the screen's only.
  await expect(page.locator('[data-section="queue"] tbody tr')).toHaveCount(1);
  await expect.poll(() => queueReads(rs)).toBe(2);
  expect(heldReads(rs)).toBe(1);
  rs.reviews.push(review(2, { status: 'REQUESTED', reviewer: null }));
  await focus(page);
  await expect(page.locator('[data-section="queue"] tbody tr')).toHaveCount(2);
  await expect.poll(() => queueReads(rs)).toBe(4);
  rs.reviews.push(review(3));
  await reconnect(page);
  await expect(page.locator('[data-section="queue"] tbody tr')).toHaveCount(3);
  await expect.poll(() => queueReads(rs)).toBe(6);
  rs.reviews.push(review(4));
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.locator('[data-section="queue"] tbody tr')).toHaveCount(4);
  await expect.poll(() => queueReads(rs)).toBe(7);
  expect(heldReads(rs)).toBe(4);
});

test('AC-13: the missing second factor on a re-read of the queue or the workbench is its own screen', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.reviews = [review(1)];
  await enter(page, rs);
  await expect(page.locator('[data-section="queue"] tbody tr')).toHaveCount(1);
  rs.failNext = { match: /diagnostic-reviews$/, answer: mfa };
  await focus(page);
  await expect(
    page.getByRole('heading', { name: 'A second sign-in step is required' }),
  ).toBeVisible();
  await expect(page.getByLabel('Work email')).toHaveCount(0);
  await axe(page);
  await page.goto(open(1));
  await expect(panel(page, 'complete')).toBeVisible();
  rs.failNext = { match: /diagnostic-reviews$/, answer: mfa };
  await focus(page);
  await expect(
    page.getByRole('heading', { name: 'A second sign-in step is required' }),
  ).toBeVisible();
  await expect(panel(page, 'complete')).toHaveCount(0);
});

test('a failed re-read keeps the lists, says so, switches the actions off and comes back on refresh', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.reviews = [review(1)];
  await enter(page, rs, open(1));
  const form = panel(page, 'complete');
  await form.getByLabel(/Private note/).fill('kept through a failed re-read');
  rs.failNext = { match: /diagnostic-reviews$/, answer: unavailable };
  await focus(page);
  await expect(refusal(page)).toContainText('Fixora is temporarily unavailable');
  await expect(form.getByLabel(/Private note/)).toHaveValue('kept through a failed re-read');
  await expect(press(form, REVIEW.complete)).toBeDisabled();
  await expect(form).toContainText('The list could not be read again');
  await axe(page);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(refusal(page)).toHaveCount(0);
  await expect(press(form, REVIEW.complete)).toBeEnabled();
  await expect(form.getByLabel(/Private note/)).toHaveValue('kept through a failed re-read');
});

test('the whole API down at the first read: a refusal, then the queue on refresh', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.reviews = [review(1)];
  rs.down = unavailable;
  await enter(page, rs);
  // FIX-SEC-004 D7: the admission check's staff read fails first, so the gate (not the queue screen)
  // says so and offers a retry; access is never granted without that read
  await expect(page.locator('[data-state="unavailable"]')).toContainText(
    'Fixora is temporarily unavailable',
  );
  await expect(page.locator('[data-section="queue"]')).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
  await axe(page);
  rs.down = undefined;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('[data-section="queue"] tbody tr')).toHaveCount(1);
});

test('the workbench refreshes after a failed first read, and does not wait for the held list', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.reviews = [review(1)];
  rs.failNext = { match: /diagnostic-reviews$/, answer: unavailable, after: 1 };
  await enter(page, rs, open(1));
  await expect(refusal(page)).toBeVisible();
  await expect(panel(page, 'complete')).toHaveCount(0);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(panel(page, 'complete')).toBeVisible();
  // a broken held list could not have blocked it: the workbench never asks for it
  expect(heldReads(rs)).toBe(0);
});

test('a degraded shell offers a retry that asks the server again', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.reviews = [review(1)];
  const { stubs } = await enter(page, rs, open(1));
  await expect(panel(page, 'complete')).toBeVisible();
  const good = stubs.me;
  stubs.me = { status: 503, body: unavailable.body };
  await focus(page);
  await expect(page.getByTestId('degraded')).toBeVisible();
  stubs.me = good;
  await page.getByTestId('degraded').getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('degraded')).toHaveCount(0);
});

test('a command that meets a 503, a 429 or a deadline keeps the text and reuses its key', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.reviews = [review(1), review(2), review(3)];
  await enter(page, rs, open(1));
  const form = panel(page, 'complete');
  await form.getByLabel(/Private note/).fill('a note for a flaky server');
  // 503 on all three attempts of the runner: the refusal, the same key each time, the text kept
  rs.failNext = { match: /\/complete$/, answer: unavailable, times: 3 };
  await press(form, REVIEW.complete).click();
  await press(form, 'Confirm: Complete as result ready').click();
  await expect(refusal(page)).toContainText('Fixora is temporarily unavailable');
  await expect(refusal(page)).toContainText('read the record again first');
  await expect(form.getByLabel(/Private note/)).toHaveValue('a note for a flaky server');
  const attempts = rs.requestsTo(/\/complete$/);
  expect(attempts).toHaveLength(3);
  expect(new Set(attempts.map((r) => r.key)).size).toBe(1);
  // pressing again is the same submission: the same key, and now it goes through
  await press(form, REVIEW.complete).click();
  await press(form, 'Confirm: Complete as result ready').click();
  await expect(page.getByTestId('done')).toBeVisible();
  const all = rs.requestsTo(/\/complete$/);
  expect(all).toHaveLength(4);
  expect(all[3]?.key).toBe(all[0]?.key);

  // 429 with a short Retry-After: waited out, retried with the same key, one success
  await page.goto(open(2));
  rs.failNext = {
    match: /\/complete$/,
    answer: {
      status: 429,
      headers: { 'retry-after': '1' },
      body: { error: { code: 'RATE_LIMITED', message: 'x', retryable: true, details: {} } },
    },
  };
  const form2 = panel(page, 'complete');
  await press(form2, REVIEW.complete).click();
  await press(form2, 'Confirm: Complete as result ready').click();
  await expect(page.getByTestId('done')).toBeVisible();
  const limited = rs.requestsTo(/\/complete$/).slice(4);
  expect(limited).toHaveLength(2);
  expect(limited[1]?.key).toBe(limited[0]?.key);

  // the server's own deadline: the timeout refusal, the text kept
  await page.goto(open(3));
  rs.failNext = {
    match: /\/complete$/,
    answer: {
      status: 504,
      body: { error: { code: 'API_REQUEST_TIMEOUT', message: 'x', retryable: true, details: {} } },
    },
    times: 3,
  };
  const form3 = panel(page, 'complete');
  await form3.getByLabel(/Private note/).fill('kept after a deadline');
  await press(form3, REVIEW.complete).click();
  await press(form3, 'Confirm: Complete as result ready').click();
  await expect(refusal(page)).toContainText('This is taking too long');
  await expect(form3.getByLabel(/Private note/)).toHaveValue('kept after a deadline');
  noViolations(rs);
});

test('G-CMD-RETRY-PERSON-1: a 503, then a sign-out and a sign-in during the wait: the command is never retried for the next person (exactly one POST)', async ({
  page,
}) => {
  // review MINOR 1: the run must end by the runner's own check (aborted), not by a rejected send
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.reviews = [review(1)];
  await enter(page, rs, open(1));
  rs.failNext = {
    match: /\/complete$/,
    answer: { status: 503, headers: { 'retry-after': '6' }, body: unavailable.body },
  };
  const form = panel(page, 'complete');
  await press(form, REVIEW.complete).click();
  await press(form, 'Confirm: Complete as result ready').click();
  await expect.poll(() => rs.requestsTo(/\/complete$/).length).toBe(1);
  const startedAt = Date.now();
  // within the wait and without a page load: the reviewer signs out, then someone signs in
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'You are signed out' })).toBeVisible();
  await signInWithEmailCode(page);
  await page.waitForTimeout(Math.max(0, 8_000 - (Date.now() - startedAt)));
  // the earlier runner sent attempt 2 when the wait ended, whoever was signed in by then
  expect(rs.requestsTo(/\/complete$/)).toHaveLength(1);
  expect(pageErrors).toEqual([]);
  noViolations(rs);
});

test('a refusal of routing survives the row leaving the held list', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.held = [
    {
      diagnostic_case_id: caseId(5),
      version: 5,
      hold_reasons: HELD_PERSON,
      usable: 1,
      arriving: 0,
      updated_at: '2026-11-05T09:00:00.000Z',
    },
  ];
  await enter(page, rs);
  const row = page.locator('[data-section="held"] tbody tr');
  await row.getByRole('button', { name: 'Send to review' }).click();
  // someone else routes it first: the held list no longer has it
  rs.held = [];
  await row.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByTestId('held-empty')).toBeVisible();
  await expect(refusal(page)).toContainText('That case is not held any more');
  await axe(page);
});

test('access refused for the person drops what was typed (use-access)', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const rs = new ReviewStub();
  rs.reviews = [review(1)];
  const { stubs } = await enter(page, rs, open(1));
  await panel(page, 'complete')
    .getByLabel(/Private note/)
    .fill('must go with the refusal');
  const good = stubs.me;
  stubs.me = {
    status: 403,
    body: { error: { code: 'AUTH_FORBIDDEN', message: 'x', retryable: false, details: {} } },
  };
  await focus(page);
  await expect(page.getByRole('heading', { name: 'You do not have access' })).toBeVisible();
  stubs.me = good;
  await focus(page);
  await expect(panel(page, 'complete').getByLabel(/Private note/)).toHaveValue('');
});
