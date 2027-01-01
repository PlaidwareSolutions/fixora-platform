import AxeBuilder from '@axe-core/playwright';
import { type Locator, type Page, expect } from '@playwright/test';

import { expectLargeTextFits } from '../baseline-checks';
import {
  DISCONNECTED,
  type MeAnswer,
  expectConsoleErrors,
  holdReads,
  signInWithEmailCode,
  stub,
  test,
} from '../fixtures';
import {
  CLAIMS_ME,
  ClaimStub,
  ME_ID,
  claimId,
  incidentId,
  meWith,
  stubClaim,
  workOrderId,
} from '../claim-stub';

/**
 * The claims list and the claim workbench in a real browser (FIX-OPSW-009 D-12): sign in, the claims
 * in one state, opening a claim, every step of the chain, the withdrawal of a claim opened in error,
 * the fresh sign-in of the power actions, the opener's separation, versions, the payout-hold
 * statement and the server's refusals. The API is a stateful, real-shaped stub that checks the
 * bearer, the `Idempotency-Key`, the closed body fields and the query; each test asserts what the
 * server received. A failing request logs a browser console error, which the suite fails on unless
 * the test declares it. Rule R-1: stubs only.
 */

const REFUSED_STATUS = /Failed to load resource/;

async function enter(page: Page, cs: ClaimStub, path: string, me: MeAnswer = CLAIMS_ME) {
  const stubs = await stub(page, me);
  stubs.handler = cs.handler;
  await page.goto(path);
  await signInWithEmailCode(page);
}

const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);
const refusal = (page: Page): Locator => page.locator('[data-section="actions"] [data-refusal]');
const workbench = (n: number): string => `/ops/claims/${claimId(n)}`;
const posts = (cs: ClaimStub) => cs.requests.filter((r) => r.method === 'POST');
const claimReads = (cs: ClaimStub, n: number): number =>
  cs.requestsTo(new RegExp(`^GET /api/v1/manage/claims/${claimId(n)}$`)).length;

async function confirm(page: Page, id: string): Promise<void> {
  const scope = panel(page, id);
  await scope.getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId(`${id}-statement`)).toBeVisible();
  await scope.getByRole('button', { name: /^Confirm: / }).click();
}

async function decided(page: Page, text: RegExp | string): Promise<void> {
  await expect(page.getByTestId('done')).toContainText(text);
}

async function axe(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
    'axe violations',
  ).toEqual([]);
}

const noViolations = (cs: ClaimStub): void => {
  expect(cs.violations, 'requests that broke the contract').toEqual([]);
};

const status = (page: Page): Locator => page.getByTestId('claim-status');

test('the claims in one state: what the server listed, the navigation entry and rule R-1', async ({
  page,
}) => {
  const cs = new ClaimStub();
  cs.claims = [
    stubClaim(1),
    stubClaim(2),
    stubClaim(3, { status: 'REVIEW', version: 3 }),
    stubClaim(4, { status: 'CLOSED', version: 2 }),
  ];
  cs.truncated = true;
  await enter(page, cs, '/ops/claims');
  await expect(page.getByRole('heading', { name: 'Claims', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' })).toContainText('Claims');
  // the test version is said at the sign-in and under "About this app", not on the page itself
  await expect(page.getByTestId('r1-notice')).toBeHidden();
  const rows = page.locator('[data-section="claim-list"] tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(page.getByTestId('claim-list-truncated')).toBeVisible();
  await axe(page);
  await expectLargeTextFits(page);
  await page.getByLabel('Show claims that are').selectOption('REVIEW');
  await expect(rows).toHaveCount(1);
  await expect(rows.nth(0)).toContainText('In review');
  expect(cs.requestsTo(/^GET \/api\/v1\/manage\/claims$/).map((r) => r.query)).toEqual([
    { status: 'OPEN' },
    { status: 'REVIEW' },
  ]);
  await page.getByRole('link', { name: `Open claim ${claimId(3).slice(0, 8)}` }).click();
  await expect(status(page)).toHaveText('In review');
  await expect(panel(page, 'claim-decide')).toBeVisible();
  expect(posts(cs)).toHaveLength(0);
  noViolations(cs);
});

test('a person without risk.claim.read sees no entry, and the page is refused with no read sent', async ({
  page,
}) => {
  const cs = new ClaimStub();
  await enter(page, cs, '/ops/claims', meWith(['risk.claim.decide']));
  await expect(
    page.getByRole('heading', { name: 'You do not have access to this page' }),
  ).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' })).not.toContainText('Claims');
  expect(cs.requests).toHaveLength(0);
});

test('a claim from open to closed through every step (AC-1): each request is what the contract allows', async ({
  page,
}) => {
  const cs = new ClaimStub();
  cs.workOrders.set(workOrderId(1), [incidentId(1)]);
  await enter(page, cs, '/ops/claims');
  // open: the work order and one of its incidents, nothing else
  const open = panel(page, 'claim-open');
  await open.getByLabel('Work order reference').fill(workOrderId(1));
  await open.getByLabel(/Incident reference/).fill(incidentId(1));
  await confirm(page, 'claim-open');
  await expect(page.getByTestId('opened-claim')).toBeVisible();
  const opened = cs.claims[0];
  expect(opened?.status).toBe('OPEN');
  expect(posts(cs)[0]?.body).toEqual({ work_order_id: workOrderId(1), incident_id: incidentId(1) });
  // another staff member works the claim (the opener may not decide it: separation)
  if (opened !== undefined) opened.openedBy = '55555555-5555-4555-8555-555555555555';
  await page.getByTestId('opened-claim').getByRole('link').click();
  await expect(status(page)).toHaveText('Open');
  await expect(page.getByTestId('payout-hold')).toHaveAttribute('data-holds', 'true');
  await axe(page);

  const evidence = panel(page, 'claim-evidence');
  await evidence.getByLabel('Kind of record').selectOption('INCIDENT');
  await evidence.getByLabel('Reference of that record').fill(incidentId(1));
  await confirm(page, 'claim-evidence');
  await decided(page, 'evidence reference is recorded');
  await expect(status(page)).toHaveText('Gathering evidence');

  await confirm(page, 'claim-review');
  await decided(page, 'submitted for review');
  await expect(status(page)).toHaveText('In review');

  await panel(page, 'claim-decide')
    .getByLabel(/Outcome code/)
    .fill('FIXTURE_UPHELD');
  await confirm(page, 'claim-decide');
  await decided(page, 'decided (outcome FIXTURE_UPHELD)');
  await expect(status(page)).toHaveText('Decided');

  await panel(page, 'claim-remediation')
    .getByRole('button', { name: 'Review and confirm' })
    .click();
  await expect(page.getByTestId('claim-remediation-statement')).toContainText(
    'No rework, refund, credit or insurance action exists on this screen',
  );
  await panel(page, 'claim-remediation')
    .getByRole('button', { name: /^Confirm: / })
    .click();
  await decided(page, 'remediation step');
  await expect(status(page)).toHaveText('In its remediation step');
  await expect(page.getByTestId('payout-hold')).toHaveAttribute('data-holds', 'true');

  await confirm(page, 'claim-close');
  await decided(page, 'closed');
  await expect(status(page)).toHaveText('Closed');
  await expect(page.getByTestId('payout-hold')).toHaveAttribute('data-holds', 'false');
  await expect(page.getByTestId('no-action')).toBeVisible();
  await axe(page);

  const id = opened?.claim_id ?? '';
  const sent = posts(cs).map((r) => [r.path.replace(id, ':id'), r.body]);
  expect(sent).toEqual([
    ['/api/v1/manage/claims', { work_order_id: workOrderId(1), incident_id: incidentId(1) }],
    ['/api/v1/manage/claims/:id/evidence', { kind: 'INCIDENT', reference_id: incidentId(1) }],
    ['/api/v1/manage/claims/:id/review', { expected_version: 2 }],
    ['/api/v1/manage/claims/:id/decision', { expected_version: 3, outcome_code: 'FIXTURE_UPHELD' }],
    ['/api/v1/manage/claims/:id/remediation', { expected_version: 4 }],
    ['/api/v1/manage/claims/:id/close', { expected_version: 5 }],
  ]);
  // one key per submission
  expect(new Set(posts(cs).map((r) => r.key)).size).toBe(6);
  noViolations(cs);
});

test('withdraw a claim opened in error: closed with no outcome', async ({ page }) => {
  const cs = new ClaimStub();
  cs.claims = [stubClaim(1, { status: 'EVIDENCE_GATHERING', version: 2 })];
  await enter(page, cs, workbench(1));
  await expect(status(page)).toHaveText('Gathering evidence');
  await confirm(page, 'claim-withdraw');
  await decided(page, 'withdrawn');
  await expect(status(page)).toHaveText('Closed');
  await expect(page.getByTestId('claim-outcome')).toHaveText('Not decided');
  expect(cs.requestsTo(/\/withdrawal$/).map((r) => r.body)).toEqual([{ expected_version: 2 }]);
  noViolations(cs);
});

test('after the last step the message is heard, and a person on the keyboard is left at it', async ({
  page,
}) => {
  const cs = new ClaimStub();
  cs.claims = [stubClaim(1, { status: 'EVIDENCE_GATHERING', version: 2 })];
  await enter(page, cs, workbench(1));
  await expect(status(page)).toHaveText('Gathering evidence');
  const review = panel(page, 'claim-withdraw').getByRole('button', {
    name: 'Review and confirm: Withdraw the claim (opened in error)',
    exact: true,
  });
  await expect(review).toHaveText('Review and confirm: Withdraw the claim (opened in error)');
  // said once: the status keeps its words until it is known whether the focus will say them
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { seen });
    new MutationObserver(() => {
      const words = document.querySelector('[data-testid="done"] > *');
      const live = words?.parentElement?.role === 'status';
      if (words !== null)
        seen.push(`${live ? 'status' : 'text'}, ${words.ariaHidden === 'true' ? 'kept' : 'given'}`);
    }).observe(document.body, { childList: true, subtree: true, attributes: true });
  });
  await review.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(status(page)).toHaveText('Closed');
  const seen = () => page.evaluate(() => (window as unknown as { seen: string[] }).seen);
  await expect.poll(async () => (await seen()).at(-1)).toBe('text, given');
  expect((await seen())[0]).toBe('status, kept');
  expect(await seen()).not.toContain('status, given');
  // the closed claim has no action left, so the pressed button is gone
  await expect(panel(page, 'claim-withdraw')).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'withdrawn' })).toBeFocused();
  noViolations(cs);
});

test('the payout hold is stated while open and no money control exists (AC-2)', async ({
  page,
}) => {
  const cs = new ClaimStub();
  cs.claims = [
    stubClaim(1, {
      status: 'DECISION',
      version: 4,
      outcome_code: 'FIXTURE_UPHELD',
      outcome_policy_version: 'v1',
    }),
  ];
  await enter(page, cs, workbench(1));
  await expect(page.getByTestId('payout-hold')).toContainText('Any open claim holds it back.');
  await expect(page.getByTestId('payout-hold')).toContainText('moves no money');
  const actions = page.locator('[data-section="actions"] [data-action]');
  await expect(actions).toHaveCount(1);
  await expect(actions.first()).toHaveAttribute('data-action', 'claim-remediation');
  await expect(
    page.getByRole('button', { name: /refund|credit|pay|insurance|rework/i }),
  ).toHaveCount(0);
  await axe(page);
  noViolations(cs);
});

test('the opener’s decision is refused and shown; nothing changes', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new ClaimStub();
  cs.claims = [stubClaim(1, { status: 'REVIEW', version: 3, openedBy: ME_ID })];
  await enter(page, cs, workbench(1));
  await panel(page, 'claim-decide')
    .getByLabel(/Outcome code/)
    .fill('FIXTURE_UPHELD');
  await confirm(page, 'claim-decide');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'decision_separation');
  await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
  expect(cs.find(claimId(1))?.status).toBe('REVIEW');
  await axe(page);
  noViolations(cs);
});

test('no approved outcome list: the decision is refused and shown (G-OPSW-009-1)', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new ClaimStub();
  cs.outcomes = null;
  cs.claims = [stubClaim(1, { status: 'REVIEW', version: 3 })];
  await enter(page, cs, workbench(1));
  const decide = panel(page, 'claim-decide');
  // a lower-case code is not sent at all
  await decide.getByLabel(/Outcome code/).fill('upheld');
  await expect(decide.getByRole('button', { name: 'Review and confirm' })).toBeDisabled();
  await decide.getByLabel(/Outcome code/).fill('FIXTURE_UPHELD');
  await confirm(page, 'claim-decide');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'outcomes_not_approved');
  await expect(decide.getByLabel(/Outcome code/)).toHaveValue('FIXTURE_UPHELD');
  expect(cs.find(claimId(1))?.status).toBe('REVIEW');
  noViolations(cs);
});

test('a decision without a fresh sign-in asks for it and sends once after, with the same key', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new ClaimStub();
  cs.recentSignIn = false;
  cs.claims = [stubClaim(1, { status: 'REVIEW', version: 3 })];
  await enter(page, cs, workbench(1));
  await panel(page, 'claim-decide')
    .getByLabel(/Outcome code/)
    .fill('FIXTURE_UPHELD');
  await confirm(page, 'claim-decide');
  await expect(page.locator('[data-state="recent_sign_in_required"]')).toBeVisible();
  await expect(page.getByLabel('Work email')).toBeVisible();
  expect(cs.find(claimId(1))?.status).toBe('REVIEW');
  cs.recentSignIn = true;
  await signInWithEmailCode(page);
  await expect(page.locator('[data-state="recent_sign_in_required"]')).toHaveCount(0);
  const again = panel(page, 'claim-decide');
  await expect(again.getByLabel(/Outcome code/)).toHaveValue('FIXTURE_UPHELD');
  await confirm(page, 'claim-decide');
  await decided(page, 'decided');
  const sent = cs.requestsTo(/\/decision$/);
  expect(sent).toHaveLength(2);
  expect(sent[1]?.key).toBe(sent[0]?.key);
  expect(sent[1]?.body).toEqual(sent[0]?.body);
  expect(cs.find(claimId(1))?.status).toBe('DECISION');
  await axe(page);
  noViolations(cs);
});

test('a version conflict whose new read fails: the page does not say that it was read again', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new ClaimStub();
  cs.claims = [stubClaim(1, { status: 'REMEDIATION', version: 5 })];
  await enter(page, cs, workbench(1));
  await expect(status(page)).toHaveText('In its remediation step');
  const record = cs.find(claimId(1));
  if (record !== undefined) record.version = 6;
  cs.failNext = {
    match: /^\/api\/v1\/manage\/claims\/[0-9a-f-]{36}$/,
    answer: {
      status: 503,
      body: { error: { code: 'DATABASE_UNAVAILABLE', message: 'x', retryable: true, details: {} } },
    },
  };
  await confirm(page, 'claim-close');
  const said = page.locator('[data-refusal="conflict"]');
  await expect(said).toContainText(
    'What is shown could not be read again just now. Refresh before you act.',
  );
  await expect(said).not.toContainText('was read again');
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(said).toContainText('was read again');
});

test('a version conflict: the claim is read again and nothing is resent until confirmed again', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new ClaimStub();
  cs.claims = [stubClaim(1, { status: 'REMEDIATION', version: 5 })];
  await enter(page, cs, workbench(1));
  await expect(status(page)).toHaveText('In its remediation step');
  const record = cs.find(claimId(1));
  if (record !== undefined) record.version = 6;
  const reads = claimReads(cs, 1);
  await confirm(page, 'claim-close');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'conflict');
  await expect.poll(() => claimReads(cs, 1)).toBeGreaterThan(reads);
  await page.waitForTimeout(500);
  expect(cs.requestsTo(/\/close$/)).toHaveLength(1);
  await confirm(page, 'claim-close');
  await decided(page, 'closed');
  expect(cs.requestsTo(/\/close$/).map((r) => r.body)).toEqual([
    { expected_version: 5 },
    { expected_version: 6 },
  ]);
  noViolations(cs);
});

test('nothing is sent before Confirm, and offline switches actions off', async ({ page }) => {
  expectConsoleErrors(DISCONNECTED);
  const cs = new ClaimStub();
  cs.claims = [stubClaim(1, { status: 'EVIDENCE_GATHERING', version: 2 })];
  await enter(page, cs, workbench(1));
  await panel(page, 'claim-review').getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId('claim-review-statement')).toBeVisible();
  await panel(page, 'claim-review').getByRole('button', { name: 'Go back' }).click();
  expect(posts(cs)).toHaveLength(0);
  await page.context().setOffline(true);
  await expect(page.getByTestId('offline')).toBeVisible();
  await expect(
    panel(page, 'claim-review').getByRole('button', { name: 'Review and confirm' }),
  ).toBeDisabled();
  await page.context().setOffline(false);
  await expect(
    panel(page, 'claim-review').getByRole('button', { name: 'Review and confirm' }),
  ).toBeEnabled();
  expect(posts(cs)).toHaveLength(0);
  noViolations(cs);
});

test('a version conflict on a slow connection: read again is said only of a newer read, and offline does not take it back', async ({
  page,
}) => {
  expectConsoleErrors(DISCONNECTED);
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new ClaimStub();
  cs.claims = [stubClaim(1, { status: 'REMEDIATION', version: 5 })];
  await enter(page, cs, workbench(1));
  await expect(status(page)).toHaveText('In its remediation step');
  const record = cs.find(claimId(1));
  if (record !== undefined) record.version = 6;
  const letGo = await holdReads(page, `/manage/claims/${claimId(1)}`);
  await confirm(page, 'claim-close');
  const said = page.locator('[data-refusal="conflict"]');
  await expect(said).toContainText('This changed since you opened it');
  await expect(said).toContainText('What is shown is being read again.');
  await expect(said).not.toContainText(/was read again|Check what you see/);
  letGo();
  await expect(said).toContainText('What is shown was read again. Check what you see');
  await page.context().setOffline(true);
  await expect(page.getByText('Actions are switched off')).toBeVisible();
  await expect(said).toContainText('What is shown was read again.');
});

test('an unknown claim says so, from the server’s code', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new ClaimStub();
  await enter(page, cs, workbench(9));
  const unknown = page.locator('[data-refusal="claim_not_found"]');
  await expect(unknown).toContainText('Check the claim reference.');
  // the read itself was refused: nothing was read again
  await expect(unknown).not.toContainText('read again');
  await expect(page.getByText('SERVER PROSE')).toHaveCount(0);
  await axe(page);
  noViolations(cs);
});

test('open a claim with no incident: incident_id is null and the list shows the new claim', async ({
  page,
}) => {
  const cs = new ClaimStub();
  cs.workOrders.set(workOrderId(2), []);
  await enter(page, cs, '/ops/claims');
  await expect(page.getByTestId('claim-list-empty')).toBeVisible();
  await panel(page, 'claim-open').getByLabel('Work order reference').fill(workOrderId(2));
  await confirm(page, 'claim-open');
  await expect(page.getByTestId('opened-claim')).toBeVisible();
  await expect(page.locator('[data-section="claim-list"] tbody tr')).toHaveCount(1);
  expect(posts(cs).map((r) => r.body)).toEqual([
    { work_order_id: workOrderId(2), incident_id: null },
  ]);
  noViolations(cs);
});

test('a claim whose answer was lost and that was closed since: the page says closed, and only confirming again opens a new one', async ({
  page,
}) => {
  test.setTimeout(60_000);
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new ClaimStub();
  cs.workOrders.set(workOrderId(2), []);
  const stubs = await stub(page, CLAIMS_ME);
  let lost = true;
  stubs.handler = (request) => {
    const answer = cs.handler(request);
    return lost && request.method === 'POST'
      ? {
          status: 503,
          body: { error: { code: 'DATABASE_COMMIT_UNKNOWN', message: 'x', retryable: true } },
        }
      : answer;
  };
  await page.goto('/ops/claims');
  await signInWithEmailCode(page);
  await panel(page, 'claim-open').getByLabel('Work order reference').fill(workOrderId(2));
  await confirm(page, 'claim-open');
  // the list was read again by itself: the claim is on it
  const rows = page.locator('[data-section="claim-list"] tbody tr');
  await expect(rows).toHaveCount(1, { timeout: 30_000 });
  lost = false;
  const first = cs.claims[0];
  if (first === undefined) throw new Error('no claim was opened');
  first.status = 'CLOSED';
  await confirm(page, 'claim-open');
  const opened = page.getByTestId('opened-claim');
  await expect(opened).toContainText('No new claim was opened');
  await expect(opened).toContainText('It is read as: Closed.');
  await expect(rows).toHaveCount(0);
  expect(cs.claims).toHaveLength(1);
  expect(new Set(posts(cs).map((r) => r.key)).size).toBe(1);
  await axe(page);

  await confirm(page, 'claim-open');
  await expect(opened).toContainText('Open the new claim');
  await expect(opened).not.toContainText('No new claim');
  await expect(rows).toHaveCount(1);
  expect(cs.claims.map((c) => c.status)).toEqual(['CLOSED', 'OPEN']);
  noViolations(cs);
});

test('a reader alone is not offered the open form or any claim action', async ({ page }) => {
  const cs = new ClaimStub();
  cs.claims = [stubClaim(1, { status: 'REVIEW', version: 3 })];
  await enter(page, cs, '/ops/claims', meWith(['risk.claim.read']));
  // the page is there before anything is said to be absent, and before leaving it
  await expect(page.getByRole('heading', { level: 1, name: 'Claims' })).toBeVisible();
  await expect(page.locator('[data-section="claim-list"] tbody tr')).toHaveCount(0);
  await expect(panel(page, 'claim-open')).toHaveCount(0);
  await page.goto(workbench(1));
  await expect(status(page)).toHaveText('In review');
  await expect(page.getByTestId('not-your-action')).toBeVisible();
  await expect(page.locator('[data-section="actions"] [data-action]')).toHaveCount(0);
  await axe(page);
  expect(posts(cs)).toHaveLength(0);
  noViolations(cs);
});

test('the opener’s withdrawal is refused and shown; a withdrawal without a fresh sign-in is sent again with the same key', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new ClaimStub();
  cs.claims = [stubClaim(1, { status: 'OPEN', openedBy: ME_ID }), stubClaim(2, { status: 'OPEN' })];
  await enter(page, cs, workbench(1));
  await confirm(page, 'claim-withdraw');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'withdrawal_separation');
  expect(cs.find(claimId(1))?.status).toBe('OPEN');

  cs.recentSignIn = false;
  await page.goto(workbench(2));
  await expect(status(page)).toHaveText('Open');
  await confirm(page, 'claim-withdraw');
  await expect(page.locator('[data-state="recent_sign_in_required"]')).toBeVisible();
  cs.recentSignIn = true;
  await signInWithEmailCode(page);
  await confirm(page, 'claim-withdraw');
  await decided(page, 'withdrawn');
  const sent = cs.requestsTo(new RegExp(`${claimId(2)}/withdrawal$`));
  expect(sent).toHaveLength(2);
  expect(sent[1]?.key).toBe(sent[0]?.key);
  expect(cs.find(claimId(2))?.status).toBe('CLOSED');
  noViolations(cs);
});

test('an unknown incident reference is refused with its own text', async ({ page }) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new ClaimStub();
  cs.workOrders.set(workOrderId(1), []);
  cs.claims = [stubClaim(1, { status: 'EVIDENCE_GATHERING', version: 2 })];
  await enter(page, cs, workbench(1));
  const evidence = panel(page, 'claim-evidence');
  await evidence.getByLabel('Kind of record').selectOption('INCIDENT');
  await evidence.getByLabel('Reference of that record').fill(incidentId(9));
  await confirm(page, 'claim-evidence');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'evidence_reference_unknown');
  await expect(refusal(page)).toContainText('no record of that kind');
  await expect(evidence.getByLabel('Reference of that record')).toHaveValue(incidentId(9));
  noViolations(cs);
});
