import AxeBuilder from '@axe-core/playwright';
import { type Locator, type Page, expect } from '@playwright/test';

import { expectLargeTextFits } from '../baseline-checks';
import { DISCONNECTED, expectConsoleErrors, signInWithEmailCode, stub, test } from '../fixtures';
import { STORAGE_ORIGIN } from '../playwright.config';
import {
  CREDENTIAL_REVIEWER_ME,
  CredentialStub,
  blockId,
  contractorId,
  credential,
  credentialId,
  staffBlock,
  technician,
  technicianId,
} from '../credential-stub';

/**
 * The credential review queue and workbench in a real browser (FIX-OPSW-007 D-14): sign in, the
 * queue, every review leg of the staff script, the audited document read, the independence refusal,
 * the block clear with its fresh sign-in, versions, offline and the server's refusals, driven as a
 * reviewer would. The API is a stateful, real-shaped stub that checks the bearer, the
 * `Idempotency-Key`, the closed body fields and the query; each test asserts what the server
 * received. A failing request logs a browser console error, which the suite fails on unless the
 * test declares it.
 */

const REFUSED_STATUS = /Failed to load resource/;

interface World {
  readonly cs: CredentialStub;
  readonly logs: string[];
  readonly stubs: Awaited<ReturnType<typeof stub>>;
}

async function enter(page: Page, cs: CredentialStub, path: string): Promise<World> {
  const logs: string[] = [];
  page.on('console', (message) => logs.push(message.text()));
  const stubs = await stub(page, CREDENTIAL_REVIEWER_ME);
  stubs.handler = cs.handler;
  await page.route(`${STORAGE_ORIGIN}/**`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/pdf', body: 'fixture' }),
  );
  await page.goto(path);
  await signInWithEmailCode(page);
  return { cs, logs, stubs };
}

const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);
const refusal = (page: Page): Locator => page.locator('[data-section="decisions"] [data-refusal]');
const workbench = (n: number): string => `/ops/credentials/${technicianId(n)}`;

async function confirm(page: Page, id: string): Promise<void> {
  const scope = panel(page, id);
  await scope.getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId(`${id}-statement`)).toBeVisible();
  await scope.getByRole('button', { name: /^Confirm: / }).click();
}

/** After a decision the screen says so and has read the record again. */
async function decided(page: Page, text: RegExp | string): Promise<void> {
  await expect(page.getByTestId('done')).toContainText(text);
}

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

const noViolations = (cs: CredentialStub): void => {
  expect(cs.violations, 'requests that broke the contract').toEqual([]);
};

test('queue: what the server listed, paged, with the navigation entry, rule R-1 and open by id', async ({
  page,
}) => {
  const cs = new CredentialStub();
  cs.pageSize = 2;
  cs.technicians = [
    technician(1, { status: 'IDENTITY_PENDING' }),
    technician(2, { status: 'REVIEW', background_check_recorded: true }),
    technician(3, { status: 'APPROVED' }),
    technician(4, { status: 'ACTIVE' }),
  ];
  cs.credentials = [credential(1, { status: 'VERIFYING' })];
  await enter(page, cs, '/ops/credentials');
  await expect(page.getByRole('heading', { name: 'Credential review', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' })).toContainText('Credential review');
  // the test version is said at the sign-in and under "About this app", not on the page itself
  await expect(page.getByTestId('r1-notice')).toBeHidden();
  const rows = page.locator('[data-section="credential-queue"] tbody tr');
  await expect(rows.first()).toBeVisible();
  await expectLargeTextFits(page);
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Identity check pending');
  await expect(rows.nth(0)).toContainText('1 of 1');
  await expect(rows.nth(1)).toContainText('Waiting for approval');
  await axe(page);
  await page.getByRole('button', { name: 'Show more' }).click();
  await expect(rows).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Show more' })).toHaveCount(0);
  const reads = cs.requestsTo(/technician-activation-reviews$/);
  expect(reads.at(-1)?.query).toEqual({ after: technicianId(2) });
  for (const read of reads) expect(read.authorization).toMatch(/^Bearer /);

  await page.getByLabel('Show technicians in').selectOption('APPROVED');
  await expect(rows).toHaveCount(1);
  expect(cs.requestsTo(/technician-activation-reviews$/).at(-1)?.query).toEqual({
    status: 'APPROVED',
  });

  // an active technician is not in any list: it is opened by its identifier (G-OPSW-007-2)
  await page.getByLabel(/Technician reference/).fill(technicianId(4));
  await page.getByTestId('open-by-id').click();
  await expect(page.getByTestId('technician-status')).toHaveText('Active');
  await expect(panel(page, 'suspend')).toBeVisible();
  noViolations(cs);
});

test('an empty queue says so and does not suggest a fault', async ({ page }) => {
  const cs = new CredentialStub();
  await enter(page, cs, '/ops/credentials');
  await expect(page.getByTestId('credential-queue-empty')).toHaveText('No technician is waiting.');
  await axe(page);
});

test('onboarding (AC-1): every review leg of the staff script from the screen, with the versions and keys the server received', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const cs = new CredentialStub();
  cs.technicians = [technician(1, { status: 'IDENTITY_PENDING', version: 3 })];
  cs.credentials = [
    credential(1, { status: 'SUBMITTED', version: 1 }),
    // the company's own insurance (runbook "Find the records": listContractorCredentials)
    credential(2, {
      technician_id: null,
      kind: 'INSURANCE',
      credential_code: 'FIXTURE_INSURANCE',
      status: 'SUBMITTED',
      typed: {
        license_number: null,
        issuing_authority: null,
        jurisdiction: null,
        carrier_name: 'FIXTURE CARRIER',
        policy_number: 'FIXTURE-PN-2',
      },
    }),
  ];
  await enter(page, cs, workbench(1));
  await expect(page.getByTestId('technician-status')).toHaveText('Identity check pending');
  await expect(page.getByTestId('eligibility')).toContainText('Not eligible.');
  // rule R-1 on the workbench (review round item 4)
  // the test version is said at the sign-in and under "About this app", not on the page itself
  await expect(page.getByTestId('r1-notice')).toBeHidden();
  await axe(page);

  // verify each record: start, then verify, for the technician's and the company's credential
  for (const n of [1, 2]) {
    await confirm(page, `start-verification-${credentialId(n)}`);
    await decided(page, 'Verification of');
    await confirm(page, `verify-${credentialId(n)}`);
    await decided(page, 'is verified');
  }
  // the four steps and payment readiness, each at the version the last read returned
  await confirm(page, 'step-identity');
  await decided(page, 'identity step is confirmed');
  await confirm(page, 'step-documents');
  await decided(page, 'documents step is confirmed');
  await panel(page, 'payment-readiness')
    .getByLabel('Reason')
    .selectOption('PAYEE_DETAILS_VERIFIED');
  await confirm(page, 'payment-readiness');
  await decided(page, 'Payment readiness is confirmed');
  await confirm(page, 'step-training');
  await decided(page, 'training step is confirmed');
  await confirm(page, 'step-sandbox');
  await decided(page, 'sandbox test step is confirmed');
  // approve, then activate; then the eligibility the server reads
  await confirm(page, 'approve');
  await decided(page, 'approved');
  await confirm(page, 'activate');
  await decided(page, 'active');
  await expect(page.getByTestId('technician-status')).toHaveText('Active');
  await expect(page.getByTestId('eligibility')).toContainText('Eligible.');

  const posts = cs.requests.filter((r) => r.method === 'POST');
  expect(posts.map((r) => r.path.replace(/[0-9a-f-]{36}/g, ':id'))).toEqual([
    '/api/v1/manage/credentials/:id/start-verification',
    '/api/v1/manage/credentials/:id/verify',
    '/api/v1/manage/credentials/:id/start-verification',
    '/api/v1/manage/credentials/:id/verify',
    '/api/v1/manage/technicians/:id/steps/identity/confirm',
    '/api/v1/manage/technicians/:id/steps/documents/confirm',
    '/api/v1/manage/technicians/:id/payment-readiness/confirm',
    '/api/v1/manage/technicians/:id/steps/training/confirm',
    '/api/v1/manage/technicians/:id/steps/sandbox/confirm',
    '/api/v1/manage/technicians/:id/approve',
    '/api/v1/manage/technicians/:id/activate',
  ]);
  expect(posts.map((r) => r.body)).toEqual([
    { expected_version: 1 },
    { expected_version: 2 },
    { expected_version: 1 },
    { expected_version: 2 },
    { expected_version: 3 },
    { expected_version: 4 },
    { expected_version: 5, reason_code: 'PAYEE_DETAILS_VERIFIED' },
    { expected_version: 6 },
    { expected_version: 7 },
    { expected_version: 8 },
    { expected_version: 9 },
  ]);
  // one key per submission, never reused for another
  expect(new Set(posts.map((r) => r.key)).size).toBe(posts.length);
  // the blocks and history of the technician and its company were read with the subject's query
  const blockReads = cs.requestsTo(/eligibility-blocks$/);
  expect(blockReads.map((r) => r.query)).toContainEqual({
    subject_type: 'contractor',
    subject_id: contractorId(1),
  });
  noViolations(cs);
});

test('nothing is sent until Confirm, and Go back sends nothing', async ({ page }) => {
  const cs = new CredentialStub();
  cs.technicians = [technician(1, { status: 'REVIEW' })];
  await enter(page, cs, workbench(1));
  const approve = panel(page, 'approve');
  await approve.getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId('approve-statement')).toContainText('if you belong to the company');
  await approve.getByRole('button', { name: 'Go back' }).click();
  // a reason from the approved list is required before reject can be confirmed; none is chosen
  const reject = panel(page, 'reject-technician');
  await expect(reject.getByLabel('Reason')).toHaveValue('');
  await expect(reject.getByRole('button', { name: 'Review and confirm' })).toBeDisabled();
  expect(cs.requests.filter((r) => r.method === 'POST')).toHaveLength(0);
  await axe(page);
});

test('a reviewer of the technician’s own company (AC-2): the server’s refusal is shown and nothing changes', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new CredentialStub();
  cs.sameCompany = true;
  cs.technicians = [technician(1, { status: 'REVIEW' })];
  cs.blocks = [staffBlock(1)];
  await enter(page, cs, workbench(1));
  await confirm(page, 'approve');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'self_approval');
  await expect(refusal(page)).toContainText('Someone independent of this company must do this');
  await expect(refusal(page)).not.toContainText('SERVER PROSE');
  await expect(page.getByTestId('technician-status')).toHaveText('Waiting for approval');
  expect(cs.find(technicianId(1))?.status).toBe('REVIEW');
  await axe(page);

  const clear = panel(page, `clear-${blockId(1)}`);
  await clear.getByLabel('Reason for clearing').selectOption('MANUAL_STAFF_CLEAR');
  await clear.getByLabel(/Your reason/).fill('checked with the company');
  await confirm(page, `clear-${blockId(1)}`);
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'override_company_person');
  expect(cs.blocks[0]?.status).toBe('ACTIVE');
  noViolations(cs);
});

test('documents and typed detail (AC-3): read on a click only, audited per read, dropped at expiry, never in the address, storage or logs', async ({
  page,
}) => {
  const cs = new CredentialStub();
  cs.linkLifetimeMs = 4_000;
  cs.technicians = [technician(1, { status: 'DOCUMENTS_PENDING' })];
  cs.credentials = [credential(1, { status: 'VERIFYING' }), credential(3, { status: 'VERIFIED' })];
  const { logs } = await enter(page, cs, workbench(1));
  await expect(page.getByTestId('technician-status')).toBeVisible();
  // nothing is read before the click, and a decided credential offers no read
  expect(cs.requestsTo(/\/evidence$/)).toHaveLength(0);
  await expect(page.locator(`[data-evidence="${credentialId(3)}"]`)).toHaveCount(0);
  await page.getByRole('button', { name: 'Show documents and typed detail' }).click();
  await expect(page.getByTestId('typed-detail')).toContainText('FIXTURE-LN-1');
  await expect(page.getByTestId('typed-detail')).toContainText('FIXTURE AUTHORITY');
  const link = page.getByRole('link', { name: /Download Document 1 \(application\/pdf/ });
  await expect(link).toHaveAttribute('href', new RegExp(`^${STORAGE_ORIGIN}/signed/`));
  await expect(link).toHaveAttribute('rel', 'noreferrer noopener');
  expect(cs.requestsTo(/\/evidence$/)).toHaveLength(1);
  expect(cs.audited.evidence).toBe(1);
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
    expect(text).not.toContain('FIXTURE-LN-1');
  }
  // at the expiry the server named, the links and the typed detail are dropped
  await expect(page.getByText('The links expired and were dropped.')).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByTestId('typed-detail')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Download Document/ })).toHaveCount(0);
  // another read is another audited request
  await page.getByRole('button', { name: 'Show documents and typed detail again' }).click();
  await expect(page.getByTestId('typed-detail')).toBeVisible();
  expect(cs.audited.evidence).toBe(2);
  noViolations(cs);
});

test('a credential with no confirmed document: no typed detail, verify refused by the server, the record read again', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new CredentialStub();
  cs.technicians = [technician(1, { status: 'DOCUMENTS_PENDING' })];
  cs.credentials = [credential(1, { status: 'VERIFYING', documents: [] })];
  await enter(page, cs, workbench(1));
  await page.getByRole('button', { name: 'Show documents and typed detail' }).click();
  await expect(page.getByTestId('typed-detail-none')).toBeVisible();
  await expect(page.getByTestId('documents-none')).toBeVisible();
  const before = cs.requestsTo(/^GET \/api\/v1\/technicians\/[0-9a-f-]{36}$/).length;
  await confirm(page, `verify-${credentialId(1)}`);
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'evidence_missing');
  await expect
    .poll(() => cs.requestsTo(/^GET \/api\/v1\/technicians\/[0-9a-f-]{36}$/).length)
    .toBeGreaterThan(before);
  noViolations(cs);
});

test('a version conflict whose new read fails: the page does not say that it was read again', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new CredentialStub();
  cs.technicians = [technician(1, { status: 'REVIEW', version: 3 })];
  await enter(page, cs, workbench(1));
  await expect(panel(page, 'approve')).toBeVisible();
  const record = cs.find(technicianId(1));
  if (record !== undefined) record.version = 4;
  cs.failNext = {
    match: /^\/api\/v1\/technicians\/[0-9a-f-]{36}$/,
    answer: {
      status: 503,
      body: { error: { code: 'DATABASE_UNAVAILABLE', message: 'x', retryable: true, details: {} } },
    },
  };
  await confirm(page, 'approve');
  const said = page.locator('[data-refusal="conflict"]');
  await expect(said).toContainText('could not be read again just now');
  await expect(said).not.toContainText('was read again');
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(said).toContainText('was read again');
});

test('a version conflict reads the record again; the next confirmation sends the new version and nothing is overwritten', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new CredentialStub();
  cs.technicians = [technician(1, { status: 'REVIEW', version: 3 })];
  await enter(page, cs, workbench(1));
  await expect(panel(page, 'approve')).toBeVisible();
  // another person changed the record after this screen read it
  const record = cs.find(technicianId(1));
  if (record !== undefined) record.version = 4;
  await confirm(page, 'approve');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'conflict');
  expect(record?.status).toBe('REVIEW');
  await confirm(page, 'approve');
  await decided(page, 'approved');
  const sent = cs.requestsTo(/\/approve$/);
  expect(sent.map((r) => r.body)).toEqual([{ expected_version: 3 }, { expected_version: 4 }]);
  expect(sent[0]?.key).not.toBe(sent[1]?.key);
  noViolations(cs);
});

test('clearing a block: without a fresh sign-in the screen asks for one, keeps the reason, and the same request is sent once after', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new CredentialStub();
  cs.recentSignIn = false;
  cs.technicians = [technician(1, { status: 'ACTIVE' })];
  cs.blocks = [staffBlock(1)];
  await enter(page, cs, workbench(1));
  await expect(page.getByTestId('eligibility-reasons')).toContainText('FIXTURE_BLOCKED');
  const clear = panel(page, `clear-${blockId(1)}`);
  await clear.getByLabel('Reason for clearing').selectOption('MANUAL_STAFF_CLEAR');
  await clear.getByLabel(/Your reason/).fill('issued for the wrong technician');
  await confirm(page, `clear-${blockId(1)}`);
  // the gate shows the sign-in form in place with the notice of the power action
  await expect(page.locator('[data-state="recent_sign_in_required"]')).toBeVisible();
  await expect(page.getByLabel('Work email')).toBeVisible();
  expect(cs.blocks[0]?.status).toBe('ACTIVE');
  cs.recentSignIn = true;
  await signInWithEmailCode(page);
  await expect(page.locator('[data-state="recent_sign_in_required"]')).toHaveCount(0);
  const again = panel(page, `clear-${blockId(1)}`);
  // what was typed is kept above the gate (amendment A-43)
  await expect(again.getByLabel(/Your reason/)).toHaveValue('issued for the wrong technician');
  await expect(again.getByLabel('Reason for clearing')).toHaveValue('MANUAL_STAFF_CLEAR');
  await confirm(page, `clear-${blockId(1)}`);
  await decided(page, 'is cleared');
  await expect(page.getByTestId('history-technician')).toContainText('Block cleared');
  await expect(page.getByTestId('history-technician')).toContainText('You');
  const sent = cs.requestsTo(/\/override$/);
  expect(sent).toHaveLength(2);
  expect(sent[0]?.body).toEqual({
    clear_reason_code: 'MANUAL_STAFF_CLEAR',
    reason: 'issued for the wrong technician',
  });
  expect(sent[1]?.key).toBe(sent[0]?.key);
  expect(cs.blocks[0]?.status).toBe('CLEARED');
  await axe(page);
  noViolations(cs);
});

test('the server’s policy refusals: the clear-reason mismatch, the step gate with its reasons, eligibility before activation, the background check', async ({
  page,
}) => {
  test.setTimeout(60_000);
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new CredentialStub();
  cs.technicians = [technician(1, { status: 'APPROVED' })];
  cs.blocks = [staffBlock(1)];
  await enter(page, cs, workbench(1));
  const clear = panel(page, `clear-${blockId(1)}`);
  await clear.getByLabel('Reason for clearing').selectOption('CREDENTIAL_RENEWED');
  await clear.getByLabel(/Your reason/).fill('renewed');
  await confirm(page, `clear-${blockId(1)}`);
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'clear_reason_mismatch');

  await confirm(page, 'activate');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'not_eligible');
  await expect(refusal(page).getByTestId('refusal-reasons')).toContainText('FIXTURE_BLOCKED');

  const record = cs.find(technicianId(1));
  if (record !== undefined) record.status = 'IDENTITY_PENDING';
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(panel(page, 'step-identity')).toBeVisible();
  cs.failNext = {
    match: /steps\/identity\/confirm$/,
    answer: {
      status: 422,
      body: {
        error: {
          code: 'SUPPLY_STEP_GATE_NOT_SATISFIED',
          message: 'x',
          retryable: false,
          details: { reason_codes: ['FIXTURE_IDENTITY_UNPROVEN'] },
        },
      },
    },
  };
  await confirm(page, 'step-identity');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'step_gate_not_met');
  await expect(refusal(page)).toContainText('FIXTURE_IDENTITY_UNPROVEN');

  const check = panel(page, 'background-check');
  await check.getByLabel(/Provider key/).fill('fixture-provider');
  await check.getByLabel(/reference of the check/).fill('ref-1');
  await confirm(page, 'background-check');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'background_check_unavailable', {
    timeout: 20_000,
  });
  const sent = cs.requestsTo(/background-checks$/);
  expect(sent.length).toBeGreaterThan(0);
  expect(new Set(sent.map((r) => r.key)).size).toBe(1);
  expect(sent[0]?.body).toEqual({ provider_key: 'fixture-provider', provider_reference: 'ref-1' });
  noViolations(cs);
});

test('a background check whose answer was lost, and a newer one since: confirming again records none twice and names no outcome', async ({
  page,
}) => {
  test.setTimeout(60_000);
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new CredentialStub();
  cs.technicians = [technician(1, { status: 'REVIEW' })];
  cs.checkOutcome = 'FIXTURE_CLEAR';
  const { stubs } = await enter(page, cs, workbench(1));
  let lost = true;
  stubs.handler = (request) => {
    const answer = cs.handler(request);
    return lost && request.path.endsWith('/background-checks')
      ? {
          status: 503,
          body: { error: { code: 'DATABASE_COMMIT_UNKNOWN', message: 'x', retryable: true } },
        }
      : answer;
  };
  const check = panel(page, 'background-check');
  await check.getByLabel(/Provider key/).fill('fixture-provider');
  await check.getByLabel(/reference of the check/).fill('ref-1');
  await confirm(page, 'background-check');
  await expect(refusal(page)).toBeVisible({ timeout: 30_000 });
  lost = false;
  // a newer check, recorded somewhere else, with another outcome
  cs.checkOutcome = 'FIXTURE_CONSIDER';
  const record = cs.find(technicianId(1));
  if (record !== undefined) record.status = 'APPROVED';
  const reads = () => cs.requestsTo(new RegExp(`^GET .*/technicians/${technicianId(1)}$`)).length;
  const before = reads();
  await confirm(page, 'background-check');
  const said = page.getByTestId('done');
  await expect(said).toContainText('This background check was already recorded');
  await expect(said).not.toContainText('FIXTURE_');
  // the technician is read again, and the page shows that state
  await expect.poll(reads).toBeGreaterThan(before);
  await expect(panel(page, 'activate')).toBeVisible();
  const sent = cs.requestsTo(/background-checks$/);
  expect(new Set(sent.map((r) => r.key)).size).toBe(1);
  noViolations(cs);
});

test('offline: actions are switched off, and coming back online reads again before they return', async ({
  page,
  context,
}) => {
  expectConsoleErrors(DISCONNECTED);
  const cs = new CredentialStub();
  cs.technicians = [technician(1, { status: 'REVIEW' })];
  await enter(page, cs, workbench(1));
  const button = panel(page, 'approve').getByRole('button', { name: 'Review and confirm' });
  await expect(button).toBeEnabled();
  await context.setOffline(true);
  await expect(page.getByTestId('offline')).toBeVisible();
  await expect(button).toBeDisabled();
  const reads = cs.requestsTo(/^GET \/api\/v1\/technicians\/[0-9a-f-]{36}$/).length;
  await context.setOffline(false);
  await expect(page.getByTestId('offline')).toHaveCount(0);
  await expect
    .poll(() => cs.requestsTo(/^GET \/api\/v1\/technicians\/[0-9a-f-]{36}$/).length)
    .toBeGreaterThan(reads);
  await expect(button).toBeEnabled();
  expect(cs.requests.filter((r) => r.method === 'POST')).toHaveLength(0);
});

test('a technician that does not exist, and an address that is not an identifier', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new CredentialStub();
  await enter(page, cs, workbench(9));
  await expect(page.locator('[data-refusal="technician_not_found"]')).toBeVisible();
  await page.goto('/ops/credentials/not-an-id');
  await expect(page.getByTestId('not-found')).toBeVisible();
  expect(cs.requestsTo(/not-an-id/)).toHaveLength(0);
});

test('a failed re-read keeps what is shown, says so and switches actions off until a read answers (review round item 2)', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED_STATUS);
  const cs = new CredentialStub();
  cs.technicians = [technician(1, { status: 'REVIEW' })];
  await enter(page, cs, workbench(1));
  const button = panel(page, 'approve').getByRole('button', { name: 'Review and confirm' });
  await expect(button).toBeEnabled();
  cs.failNext = {
    match: /^\/api\/v1\/technicians\/[0-9a-f-]{36}$/,
    answer: {
      status: 503,
      body: {
        error: { code: 'DATABASE_UNAVAILABLE', message: 'x', retryable: true, details: {} },
      },
    },
  };
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.locator('[data-refusal="unavailable"]')).toBeVisible();
  // what was shown stays, and no decision can be sent from it
  await expect(page.getByTestId('technician-status')).toHaveText('Waiting for approval');
  await expect(button).toBeDisabled();
  await expect(panel(page, 'approve')).toContainText('could not be read again');
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.locator('[data-refusal="unavailable"]')).toHaveCount(0);
  await expect(button).toBeEnabled();
  expect(cs.requests.filter((r) => r.method === 'POST')).toHaveLength(0);
  noViolations(cs);
});
