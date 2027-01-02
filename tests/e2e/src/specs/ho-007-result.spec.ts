import type { Page } from '@playwright/test';

import {
  advanceCase,
  allowedInReview,
  expect,
  finishReview,
  mintPlatformAdmin,
  mintPrincipal,
  readyCase,
  registerFor,
  scriptSafety,
  sentCase,
  startReview,
  test,
  ensureFixtureZone,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-HO-007 against the real API composition, PostgreSQL and the real commands. A ready result is
 * reached the way a person reaches it: from the start screen's open case to the progress screen
 * and then by clicking the link of the READY step (no `goto` on that route). The other outcomes
 * have no link by design (a result that does not exist is not linked), so they open the address
 * directly, which is stated here. Every sentence on the screen is the server's governed
 * placeholder. axe runs on every state.
 */
test.describe.configure({ timeout: 60_000 });

test.beforeAll(async () => {
  await ensureFixtureZone();
});
test.afterEach(async () => {
  await scriptSafety('unresolved');
});

const MARK = '(Placeholder)';
const SAFETY_TEXT = 'If something feels unsafe';

async function openStatusFromStartScreen(page: Page): Promise<void> {
  await page.goto('/diagnose');
  await page.getByTestId('resume-link').first().click();
  await expect(page).toHaveURL(/\/diagnose\/status\?case=/);
}

// The status screen polls and re-renders, and a render can detach the result link between
// Playwright's actionability check and the click, so one retry is allowed before failing.
async function openResultFromStatus(page: Page): Promise<void> {
  const link = page.getByTestId('status-result-link');
  await expect(link).toBeVisible();
  try {
    await link.click({ timeout: 10_000 });
  } catch {
    await link.click();
  }
  await expect(page).toHaveURL(/\/diagnose\/result\?case=/);
}
const step = (page: Page, key: string) =>
  expect(page.getByTestId('status-live')).toHaveAttribute('data-step', key);

test('AC-01, AC-03, AC-07: a ready result, reached by clicking from the progress screen, with the safety instruction first and no price', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const principal = await signInAs('homeowner');
  const reviewer = await mintPlatformAdmin();
  const caseId = await readyCase(principal, reviewer);

  await page.goto('/diagnose');
  await expect(page.getByTestId('resume-link').first()).toContainText('Result ready');
  await openStatusFromStartScreen(page);
  await step(page, 'READY');
  await checkAccessibility();
  // the click, not a goto
  await openResultFromStatus(page);
  await expect(page).toHaveURL(new RegExp(`/diagnose/result\\?case=${caseId}$`));

  const safety = page.getByTestId('result-safety');
  await expect(safety).toBeVisible();
  await expect(safety).toBeFocused();
  await expect(page.getByTestId('result-safety-text')).toContainText(MARK);
  await expect(page.getByTestId('result-label')).toContainText('preliminary');
  await expect(page.getByTestId('result-recommendations')).toContainText('We have a result');
  await expect(page.getByTestId('result-confidence')).toContainText('incomplete or wrong');
  await expect(page.getByTestId('result-limitations')).toContainText(MARK);
  await expect(page.getByTestId('result-next-step')).toContainText('Read the whole result');
  await expect(page.getByTestId('result-booking')).toContainText('can be booked');
  await expect(page.getByTestId('result-reviewed')).toContainText('A person on our team');
  // the safety instruction is the first content after the heading, in document order
  const order = await page
    .getByTestId('result-page')
    .evaluate((root) =>
      [...root.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid')),
    );
  expect(order.indexOf('result-safety')).toBeLessThan(order.indexOf('result-label'));
  expect(order.indexOf('result-safety')).toBeLessThan(order.indexOf('result-recommendations'));
  // no price, range or estimate; no booking or close or do-it-yourself control
  // the emergency number is the one figure the draft holds
  const text = (await page.getByTestId('result-page').innerText())
    .replace(/Last updated.*\n?/, '')
    .replace('call 911', 'call');
  expect(text).not.toMatch(/[$€£]|\d|\b(price|estimate|quote|cost)\b/i);
  await expect(page.getByTestId('result-page').getByRole('button')).toHaveCount(0);
  await checkAccessibility();

  // the way back is a click too
  await page.getByTestId('result-progress').click();
  await expect(page).toHaveURL(/\/diagnose\/status\?case=/);
});

test('AC-02: a case closed with safety guidance shows the stop alone, with no link from progress and no result beside it', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const principal = await signInAs('homeowner');
  const reviewer = await mintPlatformAdmin();
  const caseId = await sentCase(principal);
  await advanceCase(caseId, 'processing');
  await advanceCase(caseId, 'route');
  const review = await startReview(reviewer, caseId);
  await finishReview(reviewer, review, { close: true });

  // a closed case is no longer an open case, so the start screen does not list it: open the address
  await page.goto(`/diagnose/status?case=${caseId}`);
  await expect(page.getByTestId('status-stop')).toBeVisible();
  await expect(page.getByTestId('status-result-link')).toHaveCount(0);
  // the address can still be opened: the stop is shown, never a result
  await page.goto(`/diagnose/result?case=${caseId}`);
  const stop = page.getByTestId('status-stop');
  await expect(stop).toBeVisible();
  await expect(stop).toHaveAttribute('role', 'alert');
  await expect(stop).toBeFocused();
  await expect(stop.getByTestId('safety-notice')).toContainText('We cannot continue');
  for (const absent of ['result-page', 'result-safety', 'result-booking', 'result-next-step']) {
    await expect(page.getByTestId(absent)).toHaveCount(0);
  }
  await checkAccessibility();
});

test('AC-02: a case the safety check denied shows the stop alone on the result address', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const principal = await signInAs('homeowner');
  const caseId = await sentCase(principal, 'deny');
  await page.goto(`/diagnose/result?case=${caseId}`);
  const stop = page.getByTestId('status-stop');
  await expect(stop).toBeVisible();
  await expect(stop.getByTestId('safety-notice')).toContainText(
    'We cannot continue an online assessment for this problem.',
  );
  await expect(page.getByTestId('result-page')).toHaveCount(0);
  await checkAccessibility();
});

test('AC-04: insufficient evidence is a normal page with the way back to capture, by a click', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const principal = await signInAs('homeowner');
  const reviewer = await mintPlatformAdmin();
  const { caseId, review } = await allowedInReview(principal, reviewer);
  await finishReview(reviewer, review, { outcome: 'MORE_EVIDENCE_REQUIRED' });

  await page.goto(`/diagnose/result?case=${caseId}`);
  const notReady = page.getByTestId('result-not-ready');
  await expect(notReady).toHaveAttribute('data-step', 'MORE_EVIDENCE');
  await expect(page.getByTestId('result-not-ready-text')).toContainText(MARK);
  await expect(page.getByTestId('result-not-ready').getByRole('alert')).toHaveCount(0);
  await expect(page.getByTestId('result-page')).toHaveCount(0);
  await checkAccessibility();
  await page.getByTestId('result-action').click();
  await expect(page).toHaveURL(new RegExp(`/diagnose/capture\\?case=${caseId}$`));
});

test('AC-04: a case with a person (waiting, then reviewing) is a normal page; a result being prepared has no link from progress', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const principal = await signInAs('homeowner');
  const reviewer = await mintPlatformAdmin();
  const caseId = await sentCase(principal, 'allow');
  await advanceCase(caseId, 'processing');
  await advanceCase(caseId, 'analyse');
  await advanceCase(caseId, 'analysis-failed');

  await page.goto(`/diagnose/result?case=${caseId}`);
  await expect(page.getByTestId('result-not-ready')).toHaveAttribute(
    'data-step',
    'WAITING_FOR_PERSON',
  );
  await expect(page.getByTestId('result-not-ready-text')).toContainText('waiting for a person');
  await expect(page.getByTestId('result-not-ready').getByRole('alert')).toHaveCount(0);
  await checkAccessibility();

  const review = await startReview(reviewer, caseId);
  await page.reload();
  await expect(page.getByTestId('result-not-ready')).toHaveAttribute('data-step', 'WITH_A_PERSON');
  await checkAccessibility();

  // reviewed but not yet published: being prepared, and the progress screen links to nothing
  await finishReview(reviewer, review, { outcome: 'RESULT_READY' });
  await openStatusFromStartScreen(page);
  await step(page, 'PREPARING_RESULT');
  await expect(page.getByTestId('status-result-link')).toHaveCount(0);
  await page.goto(`/diagnose/result?case=${caseId}`);
  await expect(page.getByTestId('result-not-ready')).toHaveAttribute(
    'data-step',
    'PREPARING_RESULT',
  );
  await expect(page.getByTestId('result-page')).toHaveCount(0);
  await checkAccessibility();
});

test('AC-05, AC-06: another household reads nothing; offline keeps the last result and its safety text, marked stale', async ({
  page,
  context,
  signInAs,
  checkAccessibility,
}) => {
  const owner = await signInAs('homeowner');
  const reviewer = await mintPlatformAdmin();
  const caseId = await readyCase(owner, reviewer);

  // someone else's address is the same not-found as an unknown case, and shows no data
  const stranger = await mintStranger();
  await page.goto('/health');
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    ['fixora.fixture-session', stranger.token] as const,
  );
  await page.goto(`/diagnose/result?case=${caseId}`);
  await expect(page.locator('[data-state="not_found"]')).toBeVisible();
  await expect(page.getByTestId('result-page')).toHaveCount(0);
  await page.goto(`/diagnose/result?case=${crypto.randomUUID()}`);
  await expect(page.locator('[data-state="not_found"]')).toBeVisible();
  await page.goto('/diagnose/result?case=not-an-id');
  await expect(page.locator('[data-state="not_found"]')).toBeVisible();
  await page.goto('/diagnose/result');
  await expect(page.locator('[data-state="not_found"]')).toBeVisible();

  // the owner, then offline: the last result stays, labelled, with its safety text
  await page.goto('/health');
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    ['fixora.fixture-session', owner.token] as const,
  );
  await openStatusFromStartScreen(page);
  await openResultFromStatus(page);
  await expect(page.getByTestId('result-page')).toBeVisible();
  await expect(page.getByTestId('status-stale')).toHaveCount(0);
  await context.setOffline(true);
  // the screen asks again on return to the app and on `online`; here the request has no network
  await page.evaluate(() => {
    window.dispatchEvent(new Event('online'));
  });
  await expect(page.getByTestId('status-stale')).toBeVisible();
  await expect(page.getByTestId('result-safety-text')).toContainText(MARK);
  await expect(page.getByTestId('result-label')).toContainText('preliminary');
  await checkAccessibility();
  // Back online, the screen re-reads on `online` by itself, so the refresh can remove the
  // Try again button between Playwright's actionability check and the click; the click is a
  // best-effort user action and the refreshed state is what the test asserts.
  await context.setOffline(false);
  await page
    .getByTestId('status-stale')
    .getByRole('button', { name: 'Try again' })
    .click({ timeout: 5_000 })
    .catch(() => undefined);
  await expect(page.getByTestId('status-stale')).toHaveCount(0);
  await expect(page.getByTestId('result-page')).toBeVisible();
});

test('M3: a stop recorded while a result is on screen replaces it at the next revalidation; no timer runs after the stop', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const principal = await signInAs('homeowner');
  const reviewer = await mintPlatformAdmin();
  await readyCase(principal, reviewer);
  await page.clock.install();
  await openStatusFromStartScreen(page);
  await openResultFromStatus(page);
  await expect(page.getByTestId('result-page')).toBeVisible();

  // the server records a stop: the status read now answers it (the stored fact is served by the
  // real read for a case with a stop; here the real answer is patched, as no control records one)
  let reads = 0;
  await page.route('**/analysis-status', async (route) => {
    reads += 1;
    const real = await route.fetch();
    const body = (await real.json()) as { data: Record<string, unknown> };
    body.data = {
      ...body.data,
      step: 'STOPPED',
      status: 'CLOSED',
      safety_notice: 'SERVER STOP NOTICE',
    };
    await route.fulfill({ response: real, json: body });
  });
  await page.route('**/result', (route) =>
    route.fulfill({ status: 409, json: { error: { code: 'DIAGNOSIS_RESULT_NOT_READY' } } }),
  );
  // nothing yet: the interval has not passed
  await expect(page.getByTestId('result-page')).toBeVisible();
  await page.clock.fastForward(61_000);
  const stop = page.getByTestId('status-stop');
  await expect(stop).toBeVisible();
  await expect(stop).toHaveAttribute('role', 'alert');
  await expect(page.getByTestId('result-page')).toHaveCount(0);
  await expect(page.getByTestId('result-safety')).toHaveCount(0);
  await checkAccessibility();
  // no timer after a stop
  const settled = reads;
  await page.clock.fastForward(180_000);
  await page.waitForTimeout(500);
  expect(reads).toBe(settled);
});

test('observability: events carry a closed state and nothing else; no result content reaches a URL or a log', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  const reviewer = await mintPlatformAdmin();
  const caseId = await readyCase(principal, reviewer);
  const lines: string[] = [];
  page.on('console', (message) => lines.push(message.text()));
  const urls: string[] = [];
  page.on('request', (request) => urls.push(request.url()));

  await openStatusFromStartScreen(page);
  await openResultFromStatus(page);
  await expect(page.getByTestId('result-page')).toBeVisible();
  // "this does not look right" is the placeholder support page
  await page.getByTestId('result-support').click();
  await expect(page).toHaveURL(/\/support$/);

  const reports = lines.filter((l) => l.startsWith('[fixora report]'));
  const has = (name: string, state: string) =>
    reports.some((l) => l.includes(name) && l.includes(state));
  expect(has('diagnostic_result_viewed', 'ready')).toBe(true);
  expect(has('diagnostic_result_safety_shown', 'standing')).toBe(true);
  expect(has('diagnostic_result_next_step', 'support')).toBe(true);
  for (const line of lines) {
    expect(line).not.toContain(caseId);
    expect(line).not.toContain(MARK);
    expect(line).not.toContain(SAFETY_TEXT);
    expect(line).not.toContain(principal.token);
  }
  // the case id is the one identifier in an address; nothing about the result is
  for (const url of urls.filter((u) => u.includes('/diagnose/') || u.includes('/result'))) {
    expect(url.replace(caseId, '<case>')).not.toMatch(/PLACEHOLDER|safety|notice|text=/i);
  }
});

async function mintStranger(): Promise<TestPrincipal> {
  const stranger = await mintPrincipal('homeowner');
  await registerFor(stranger);
  return stranger;
}
