import type { Page } from '@playwright/test';

import {
  advanceCase,
  answerSafetyQuestions,
  api,
  createHouseholdFor,
  createPropertyFor,
  ensureFixtureZone,
  expect,
  expirePrincipal,
  mintPlatformAdmin,
  mintPrincipal,
  registerFor,
  scriptSafety,
  setMaxWait,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-HO-006 against the real API composition, PostgreSQL and the real commands. The server states
 * come from the scripted pipeline (`advanceCase`: the real application commands as the AI worker,
 * because nothing else moves a case past "submitted" yet) and from the reviewer's own public routes
 * with a platform admin. Every text on the screen is the server's governed draft. The screen
 * is reached the way a person reaches it: from the start screen's open cases, from the capture
 * screen's send, and from the progress screen onward to capture.
 */
const GUIDANCE = { guidance_id: 'TEST_GUIDANCE', guidance_version: 1 };

interface CaseData {
  readonly diagnostic_case_id: string;
  readonly version: number;
}
interface ReviewData {
  readonly review_id: string;
  readonly diagnostic_case_id: string;
  readonly case_version: number;
}

// some tests wait for the screen's own timer or for a stale notice; CI machines are slower than this one
test.describe.configure({ timeout: 60_000 });

test.beforeAll(async () => {
  await ensureFixtureZone();
});
test.afterEach(async () => {
  await scriptSafety('unresolved');
  await setMaxWait(null);
});

async function newCase(principal: TestPrincipal): Promise<string> {
  const householdId = await createHouseholdFor(principal);
  const propertyId = await createPropertyFor(principal, householdId);
  return (await openCase(principal, propertyId)).diagnostic_case_id;
}
async function openCase(principal: TestPrincipal, propertyId: string): Promise<CaseData> {
  const made = await api<CaseData>(principal, 'POST', '/diagnostics', { property_id: propertyId });
  if (made.status !== 201 || made.body.data === undefined) throw new Error('create case failed');
  return made.body.data;
}
async function submit(principal: TestPrincipal, caseId: string): Promise<void> {
  const read = await api<CaseData>(principal, 'GET', `/diagnostics/${caseId}`);
  const sent = await api(principal, 'POST', `/diagnostics/${caseId}/submit`, {
    expected_version: read.body.data?.version,
  });
  if (sent.status !== 202) throw new Error(`submit answered ${String(sent.status)}`);
}
/** A case sent under `policy` ("unresolved" is the default: no active policy). */
async function sentCase(
  principal: TestPrincipal,
  policy: 'unresolved' | 'allow' | 'deny' = 'unresolved',
): Promise<string> {
  await scriptSafety(policy);
  const caseId = await newCase(principal);
  await answerSafetyQuestions(principal, caseId);
  await submit(principal, caseId);
  return caseId;
}
async function reviewOf(reviewer: TestPrincipal, caseId: string): Promise<ReviewData> {
  const queue = await api<{ reviews: ReviewData[] }>(reviewer, 'GET', '/manage/diagnostic-reviews');
  const found = queue.body.data?.reviews.find((r) => r.diagnostic_case_id === caseId);
  if (found === undefined) throw new Error('the case has no review in the queue');
  return found;
}
async function startReview(reviewer: TestPrincipal, caseId: string): Promise<ReviewData> {
  const review = await reviewOf(reviewer, caseId);
  const done = await api<{ case_version: number }>(
    reviewer,
    'POST',
    `/manage/diagnostic-reviews/${review.review_id}/start`,
    { expected_version: review.case_version },
  );
  if (done.status !== 200) throw new Error(`start review answered ${String(done.status)}`);
  return { ...review, case_version: done.body.data?.case_version ?? review.case_version };
}
async function finishReview(
  reviewer: TestPrincipal,
  review: ReviewData,
  how: { outcome: string } | { close: true },
): Promise<void> {
  const done =
    'close' in how
      ? await api(
          reviewer,
          'POST',
          `/manage/diagnostic-reviews/${review.review_id}/close-with-safety-guidance`,
          { expected_version: review.case_version, ...GUIDANCE },
        )
      : await api(reviewer, 'POST', `/manage/diagnostic-reviews/${review.review_id}/complete`, {
          expected_version: review.case_version,
          outcome: how.outcome,
        });
  if (done.status !== 200) throw new Error(`finish review answered ${String(done.status)}`);
}

/** The person's own way in: the start screen lists the open cases of the home. */
async function openFromStartScreen(page: Page): Promise<void> {
  await page.goto('/diagnose');
  await page.getByTestId('resume-link').first().click();
  await expect(page).toHaveURL(/\/diagnose\/status\?case=/);
}
const step = (page: Page, key: string) =>
  expect(page.getByTestId('status-live')).toHaveAttribute('data-step', key);
const refresh = (page: Page) => page.getByTestId('status-refresh').click();

/** Presses "Refresh" until the page shows `key`: the screen's own timer is proved in its own test. */
async function reaches(page: Page, key: string): Promise<void> {
  await expect(async () => {
    // an idle or final step has no refresh button: then there is nothing to press
    if ((await page.getByTestId('status-refresh').count()) > 0) await refresh(page);
    await step(page, key);
  }).toPass({ timeout: 15_000 });
}

test('AC-01, AC-07: the steps of a case with no active policy, from the start screen to the safety close', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const principal = await signInAs('homeowner');
  const reviewer = await mintPlatformAdmin();
  const caseId = await sentCase(principal);

  await openFromStartScreen(page);
  // received: the server's draft text; the stored `review` as the server's wording, no stop
  await step(page, 'RECEIVED');
  await expect(page.getByTestId('status-title')).toHaveText('We have your case');
  // one mark on the card: the step's sentence carries it, the notice beside it does not
  await expect(page.getByTestId('status-text')).toContainText('(Placeholder)');
  await expect(page.getByTestId('safety-notice')).toContainText('No result is shown for this case');
  await expect(page.getByTestId('safety-notice')).not.toContainText('(Placeholder)');
  await expect(page.getByTestId('status-page').getByRole('alert')).toHaveCount(0);
  await expect(page.getByTestId('status-turnaround')).toHaveCount(0);
  await checkAccessibility();

  await advanceCase(caseId, 'processing');
  await reaches(page, 'PROCESSING');
  await advanceCase(caseId, 'route');
  await reaches(page, 'WAITING_FOR_PERSON');
  await expect(page.getByTestId('status-text')).toContainText('waiting for a person');
  await checkAccessibility();

  const review = await startReview(reviewer, caseId);
  await reaches(page, 'WITH_A_PERSON');
  await expect(page.getByTestId('status-text')).toContainText('A person on our team is reviewing');
  // no time is promised and no estimate shown while a person has it (OD-W2-05)
  await expect(page.getByTestId('status-turnaround')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(/\$|minutes?\b|hours?\b|within/);

  await finishReview(reviewer, review, { close: true });
  await refresh(page);
  const stop = page.getByTestId('status-stop');
  await expect(stop).toBeVisible();
  await expect(stop).toHaveAttribute('role', 'alert');
  await expect(stop).toBeFocused();
  await expect(stop.getByTestId('safety-notice')).toContainText('We cannot continue');
  await expect(page.getByTestId('status-live')).toHaveCount(0);
  await expect(page.getByTestId('status-refresh')).toHaveCount(0);
  await checkAccessibility();
  // the result read does not answer for a stopped case
  expect((await api(principal, 'GET', `/diagnostics/${caseId}/result`)).status).toBe(409);
});

test('AC-04: a case the safety check denied opens as the stop at once, with no progress', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const principal = await signInAs('homeowner');
  await sentCase(principal, 'deny');
  await openFromStartScreen(page);
  const stop = page.getByTestId('status-stop');
  await expect(stop).toBeVisible();
  await expect(stop.getByTestId('safety-notice')).toContainText(
    'We cannot continue an online assessment for this problem.',
  );
  await expect(page.getByTestId('status-live')).toHaveCount(0);
  await expect(page.getByTestId('status-updated')).toHaveCount(0);
  await checkAccessibility();
});

test('AC-01, AC-03: an allowed case is analysed, goes to a person, comes back for more evidence and the way back to capture is a click', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  const principal = await signInAs('homeowner');
  const reviewer = await mintPlatformAdmin();
  const caseId = await sentCase(principal, 'allow');
  // an allow is never shown as an all-clear
  await openFromStartScreen(page);
  await step(page, 'RECEIVED');
  await expect(page.getByTestId('safety-notice')).toHaveCount(0);

  await advanceCase(caseId, 'processing');
  await advanceCase(caseId, 'analyse');
  await reaches(page, 'ANALYSING');
  await advanceCase(caseId, 'analysis-failed');
  await reaches(page, 'WAITING_FOR_PERSON');
  const review = await startReview(reviewer, caseId);
  await reaches(page, 'WITH_A_PERSON');
  await finishReview(reviewer, review, { outcome: 'MORE_EVIDENCE_REQUIRED' });

  await reaches(page, 'MORE_EVIDENCE');
  // an idle step has nothing to refresh by itself
  await expect(page.getByTestId('status-refresh')).toHaveCount(0);
  await checkAccessibility();
  // the way back is a click on the server-worded step, to capture with the case
  await page.getByTestId('status-action').click();
  await expect(page).toHaveURL(new RegExp(`/diagnose/capture\\?case=${caseId}$`));
  await expect(page.getByRole('heading', { name: 'Before you add photos or video' })).toBeVisible();
});

test('AC-01: a reviewer result is "being prepared" until the result read answers, then ready, and only then linked', async ({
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
  const review = await startReview(reviewer, caseId);
  await finishReview(reviewer, review, { outcome: 'RESULT_READY' });

  await openFromStartScreen(page);
  await step(page, 'PREPARING_RESULT');
  // the status never claims a result while the result read refuses
  expect((await api(principal, 'GET', `/diagnostics/${caseId}/result`)).status).toBe(409);
  await expect(page.locator('a[href*="result"]')).toHaveCount(0);
  await checkAccessibility();

  await advanceCase(caseId, 'publish');
  await reaches(page, 'READY');
  expect((await api(principal, 'GET', `/diagnostics/${caseId}/result`)).status).toBe(200);
  await expect(page.getByTestId('status-refresh')).toHaveCount(0);
  // FIX-HO-007: ready is the one step that links to the result
  await expect(page.locator('a[href*="result"]')).toHaveCount(1);
  await checkAccessibility();
});

test('AC-02, AC-06: a failed refresh keeps the last status marked stale, offline too, and the next one shows the current state', async ({
  page,
  context,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  const caseId = await sentCase(principal);
  await openFromStartScreen(page);
  await step(page, 'RECEIVED');
  await expect(page.getByTestId('status-stale')).toHaveCount(0);

  // the read fails (the dropped stream of the requirement, as a polling client meets it)
  await page.route('**/analysis-status', (route) => route.abort('failed'));
  await refresh(page);
  await expect(page.getByTestId('status-stale')).toBeVisible();
  await step(page, 'RECEIVED'); // the last status stays, marked
  // the case moves while the screen could not ask
  await advanceCase(caseId, 'processing');
  await page.unroute('**/analysis-status');
  await page.getByTestId('status-stale').getByRole('button', { name: 'Try again' }).click();
  await step(page, 'PROCESSING');
  await expect(page.getByTestId('status-stale')).toHaveCount(0);

  // offline: the same, from the device
  await context.setOffline(true);
  await refresh(page);
  await expect(page.getByTestId('status-stale')).toBeVisible();
  await step(page, 'PROCESSING');
  // back online: the screen asks again by itself
  await advanceCase(caseId, 'route');
  await context.setOffline(false);
  await expect(page.getByTestId('status-live')).toHaveAttribute('data-step', 'WAITING_FOR_PERSON', {
    timeout: 20_000,
  });
  await expect(page.getByTestId('status-stale')).toHaveCount(0);
});

test('AC-05: the screen asks again by itself, each read is short, no stream is opened', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  const caseId = await sentCase(principal);
  const begun = new Map<unknown, number>();
  const finished: number[] = [];
  let ended = 0;
  let stream = false;
  const isStatus = (url: string) => url.includes('/analysis-status');
  page.on('request', (request) => {
    if (isStatus(request.url())) begun.set(request, Date.now());
  });
  const done = (request: unknown) => {
    const at = begun.get(request);
    if (at !== undefined) {
      finished.push(Date.now() - at);
      ended += 1;
    }
  };
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  page.on('response', (response) => {
    if ((response.headers()['content-type'] ?? '').includes('text/event-stream')) stream = true;
  });
  await openFromStartScreen(page);
  await step(page, 'RECEIVED');
  const first = begun.size;

  // no click: the first timer fires on its own and finds the new state
  await advanceCase(caseId, 'processing');
  await expect(page.getByTestId('status-live')).toHaveAttribute('data-step', 'PROCESSING', {
    timeout: 30_000,
  });
  expect(begun.size).toBeGreaterThan(first);
  expect(stream).toBe(false);
  // every read finished, and none took long: nothing is held open for the analysis (the bound is
  // far above a read and far below an analysis)
  await expect.poll(() => begun.size - ended).toBe(0);
  expect(Math.max(...finished)).toBeLessThan(10_000);
});

test('AC-05: no timer runs once the step is final', async ({ page, signInAs }) => {
  const principal = await signInAs('homeowner');
  await sentCase(principal, 'deny');
  let reads = 0;
  page.on('request', (request) => {
    if (request.url().includes('/analysis-status')) reads += 1;
  });
  await openFromStartScreen(page);
  await expect(page.getByTestId('status-stop')).toBeVisible();
  const settled = reads;
  // longer than the first timer of the in-progress steps; nothing asks again
  await page.waitForTimeout(8_000);
  expect(reads).toBe(settled);
});

test("the waiting age is the server's: stuck shows the governed sentence and the support path, and only then", async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  const caseId = await sentCase(principal);
  await openFromStartScreen(page);
  await step(page, 'RECEIVED');
  await refresh(page);
  await expect(page.getByTestId('status-stuck')).toHaveCount(0);
  await setMaxWait(1);
  await expect(async () => {
    await refresh(page);
    await expect(page.getByTestId('status-stuck')).toBeVisible();
  }).toPass({ timeout: 15_000 });
  await expect(page.getByTestId('status-stuck')).toContainText('longer than we expected');
  await expect(
    page.getByTestId('status-stuck').getByRole('link', { name: 'Get help' }),
  ).toHaveAttribute('href', '/support');
  // a person's wait is never "stuck"
  await advanceCase(caseId, 'processing');
  await advanceCase(caseId, 'route');
  await reaches(page, 'WAITING_FOR_PERSON');
  await expect(page.getByTestId('status-stuck')).toHaveCount(0);
});

test("failures: an unknown case, someone else's case, a bad address and an ended session", async ({
  page,
  signInAs,
}) => {
  const owner = await signInAs('homeowner');
  const caseId = await sentCase(owner);

  // another person's case is the same not-found as an unknown one, and shows no data
  const stranger = await mintStranger();
  await page.goto('/health');
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    ['fixora.fixture-session', stranger.token] as const,
  );
  await page.goto(`/diagnose/status?case=${caseId}`);
  await expect(page.locator('[data-state="not_found"]')).toBeVisible();
  await expect(page.getByTestId('status-live')).toHaveCount(0);
  await page.goto(`/diagnose/status?case=${crypto.randomUUID()}`);
  await expect(page.locator('[data-state="not_found"]')).toBeVisible();
  await page.goto('/diagnose/status?case=not-an-id');
  await expect(page.locator('[data-state="not_found"]')).toBeVisible();
  await page.goto('/diagnose/status');
  await expect(page.locator('[data-state="not_found"]')).toBeVisible();

  // an ended session: the screen stays and asks the person to sign in again in place
  await page.goto('/health');
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    ['fixora.fixture-session', owner.token] as const,
  );
  await openFromStartScreen(page);
  await step(page, 'RECEIVED');
  await expirePrincipal(owner);
  await refresh(page);
  await expect(page.getByRole('region', { name: 'Your session has ended' })).toBeVisible();
});

test('AC-07 of the reporter: events carry the step and nothing else; no case content reaches a URL or a log', async ({
  page,
  signInAs,
}) => {
  const principal = await signInAs('homeowner');
  const caseId = await sentCase(principal);
  const lines: string[] = [];
  page.on('console', (message) => lines.push(message.text()));
  const urls: string[] = [];
  page.on('request', (request) => urls.push(request.url()));
  await openFromStartScreen(page);
  await step(page, 'RECEIVED');
  await advanceCase(caseId, 'processing');
  await reaches(page, 'PROCESSING');

  const reports = lines.filter((l) => l.startsWith('[fixora report]'));
  const viewed = reports.filter((l) => l.includes('diagnostic_status_viewed'));
  expect(viewed.length).toBeGreaterThanOrEqual(2);
  expect(viewed.some((l) => l.includes('RECEIVED'))).toBe(true);
  expect(viewed.some((l) => l.includes('PROCESSING'))).toBe(true);
  for (const line of lines) {
    expect(line).not.toContain(caseId);
    expect(line).not.toContain('(Placeholder)');
    expect(line).not.toContain(principal.token);
  }
  // the case id is the one identifier in an address, and nothing else about the case is
  for (const url of urls.filter(
    (u) => u.includes('/analysis-status') || u.includes('/diagnose/'),
  )) {
    expect(url.replace(caseId, '<case>')).not.toMatch(/PLACEHOLDER|safety|step=|notice/i);
  }
});

async function mintStranger(): Promise<TestPrincipal> {
  const stranger = await mintPrincipal('homeowner');
  await registerFor(stranger);
  return stranger;
}
