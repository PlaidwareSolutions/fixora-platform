import { type Page, expect, test } from '@playwright/test';

import { readStagingGate, stagingStorageHostSuffix } from './staging-gate.js';
import { readStoredZip } from './stored-zip.js';

/**
 * FIX-VS-002 Part 2, Primary Flow step 2 and the Staging halves of step 4: the whole homeowner
 * diagnosis journey on a mobile viewport against Staging, with the real private object store (R2)
 * and the real API, worker and database behind it; then the export of the case and a deletion
 * request that stays pending.
 *
 * WHAT IT IS NOT. It does not call any AI provider: `DIAGNOSIS_AI_PROVIDER` is `none` on Staging
 * unless the lead has flipped it, and this spec never asserts or needs the flip. With no active
 * safety policy (Staging as shipped) the case is held for a person: the reviewer leg is the
 * OD-W2-05 script in `docs/runbooks/diagnosis-slice.md`, not a browser step. Synthetic data only:
 * the account, the home and the recorded clip (the browser's fake camera) are invented. Nothing is
 * deleted by this spec: deletion stays pending (OD-0011-2's activation is the owner's) and the
 * stored clip is removed by the runbook's cleanup step, so the run evidence names the case id.
 *
 * GATE. Skips cleanly unless `FIXORA_STAGING_E2E` carries its exact opt-in value and the synthetic
 * homeowner's credentials are in the environment (see `staging-gate.ts`). It is in no CI job.
 *
 * PRECONDITION the spec cannot create: the synthetic homeowner already has a household and a saved
 * home in the open pilot zone (the runbook says how). It walks the terms and household screens if
 * they appear, and fails with a named reason if the start screen has no home.
 *
 * First executed on Staging on 2026-11-22 (run record in `docs/runbooks/diagnosis-slice.md`). It
 * waits for the server's answer before any reload or second press: on a real network a reload
 * cancels a request that is still in flight.
 */
const gate = readStagingGate();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SYNTHETIC_ANSWER = 'SYNTHETIC test case: the kitchen tap drips (no real household).';

test.describe.configure({ mode: 'serial' });
test.skip(gate === undefined, 'FIXORA_STAGING_E2E is not set: the Staging proof is opt-in');

interface Seen {
  readonly url: string;
  readonly method: string;
  readonly body: string;
  readonly status: number | undefined;
  readonly correlation: string | undefined;
}

let page: Page;
let caseId = '';
let submitCorrelation = '';
const requests: { url: string; body: string }[] = [];
const consoleLines: string[] = [];
const answers: Seen[] = [];

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({
    ...(gate === undefined ? {} : { baseURL: gate.origin }),
    permissions: ['camera', 'microphone'],
  });
  page = await context.newPage();
  page.on('request', (request) => {
    requests.push({ url: request.url(), body: request.postData() ?? '' });
  });
  page.on('console', (message) => consoleLines.push(message.text()));
  page.on('response', (response) => {
    const request = response.request();
    answers.push({
      url: response.url(),
      method: request.method(),
      body: request.postData() ?? '',
      status: response.status(),
      correlation: response.headers()['x-correlation-id'],
    });
  });
});

test.afterAll(async () => {
  await page.context().close();
});

const apiOf = (url: string): boolean => url.includes('/api/v1/');

async function stepUpIfAsked(): Promise<void> {
  if (gate === undefined) return;
  const heading = page.getByRole('heading', { name: 'Sign in again to continue' });
  if (await heading.isVisible()) {
    await page.getByLabel('Email').first().fill(gate.email);
    await page.locator('#reauth-password').fill(gate.password);
    await page.getByRole('button', { name: 'Sign in with password' }).click();
  }
}

test('S1: sign in with the synthetic homeowner on a mobile viewport', async () => {
  if (gate === undefined) return;
  const viewport = page.viewportSize();
  expect(viewport === null || viewport.width <= 600).toBe(true);
  await page.goto('/');
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.getByLabel('Email').nth(1).fill(gate.email);
  await page.getByLabel('Password', { exact: true }).fill(gate.password);
  await page.getByRole('button', { name: 'Sign in with password' }).click();
  // a new account walks the terms and household screens; an existing one lands on the home screen
  await page.waitForURL(/\/(onboarding\/terms|onboarding\/household|home)(\?.*)?$/);
  if (page.url().includes('/onboarding/terms')) {
    await page.getByRole('button', { name: 'Accept and continue' }).click();
  }
  if (page.url().includes('/onboarding/household')) {
    await page.getByRole('button', { name: 'Create my household' }).click();
  }
  await expect(page).toHaveURL(/\/home$/);
});

test('S2: intake and the safety questions; the server decides the outcome', async () => {
  await page.goto('/diagnose');
  await expect(page.getByRole('heading', { name: 'Start a diagnosis' })).toBeVisible();
  const start = page.getByRole('button', { name: 'Start' });
  expect(
    await start.count(),
    'the synthetic homeowner has no saved home: add one in the pilot zone first (runbook)',
  ).toBeGreaterThan(0);
  await start.click();
  await expect(page).toHaveURL(/\/diagnose\/intake\?case=[0-9a-f-]{36}$/);
  caseId = new URL(page.url()).searchParams.get('case') ?? '';
  expect(caseId).toMatch(UUID);

  await page.getByLabel(/what is the problem|describe the issue/i).fill(SYNTHETIC_ANSWER);
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page.getByRole('heading', { name: 'Safety questions' })).toBeVisible();
  for (const group of await page
    .getByRole('group')
    .filter({ has: page.getByRole('radio') })
    .all()) {
    await group.getByLabel('Yes').check();
  }
  await page.getByRole('button', { name: 'Save and continue' }).click();

  // Staging as shipped has no active safety policy: a held "review" outcome, never a stop. If the
  // owner activated the interim policy the answers may proceed; a stop is always a failure.
  const held = page.getByTestId('outcome-held');
  const proceed = page.getByTestId('outcome-proceed');
  await expect(held.or(proceed)).toBeVisible();
  await expect(page.getByTestId('outcome-stop')).toHaveCount(0);
  test.info().annotations.push({
    type: 'safety-outcome',
    description: (await held.count()) > 0 ? 'review (no active policy)' : 'proceed',
  });
  // the household's own words are in no URL and no console line
  expect(requests.filter((r) => r.url.includes(SYNTHETIC_ANSWER))).toEqual([]);
  expect(consoleLines.filter((l) => l.includes(SYNTHETIC_ANSWER))).toEqual([]);
});

test('S3: consent, people check, a recording on the fake camera, upload to the private store, send', async () => {
  await page.getByRole('link', { name: 'Continue to add photos or video' }).click();
  await expect(page).toHaveURL(/\/diagnose\/capture\?case=[0-9a-f-]{36}$/);

  await page.getByLabel(/Allow Fixora to take in photos and video/).check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'People in the picture' })).toBeVisible();
  await page.getByLabel('I confirm').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Add photos or video' })).toBeVisible();

  await page.getByRole('button', { name: 'Open the camera' }).click();
  await expect(page.getByTestId('viewfinder')).toBeVisible();
  await page.getByRole('button', { name: 'Start recording' }).click();
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: 'Stop recording' }).click();
  // the clip stays on the device until the case is sent, or until this
  await page.getByRole('button', { name: 'Upload now' }).click();

  const received = page.getByTestId('asset-state').filter({ hasText: 'Received' });
  try {
    await expect(received).toHaveCount(1, { timeout: 90_000 });
  } catch (error) {
    // name the gate that most likely stopped the upload rather than only timing out
    const refused = answers.find(
      (a) => a.url.includes('/media/upload-requests') && (a.status ?? 200) >= 400,
    );
    if (refused !== undefined) {
      throw new Error(
        `the upload request was refused with status ${String(refused.status)}: the DIAGNOSIS_MEDIA_* variables (OD-W2-02) not live on fixora-api, or consent, or no object store composed (DIAGNOSIS_STORAGE_UNAVAILABLE) on Staging; see the runbook`,
        { cause: error },
      );
    }
    throw error;
  }

  const send = page.getByRole('button', { name: 'Send my case' });
  await send.dblclick();
  await expect(page.getByTestId('capture-sent')).toBeVisible();
  // submit happened once, even on a double press
  const submits = answers.filter((a) => a.method === 'POST' && a.url.endsWith('/submit'));
  expect(submits).toHaveLength(1);
  submitCorrelation = submits[0]?.correlation ?? '';
  expect(submitCorrelation).toMatch(UUID);
  test.info().annotations.push({ type: 'case-id', description: caseId });
  test.info().annotations.push({ type: 'submit-correlation-id', description: submitCorrelation });
});

test('S4: the progress screen reads the server state, with no unsafe automation visible', async () => {
  await page.getByRole('link', { name: 'See progress' }).click();
  await expect(page.getByTestId('status-live')).toBeVisible();
  const step = await page.getByTestId('status-live').getAttribute('data-step');
  test.info().annotations.push({ type: 'status-step', description: String(step) });
  // no result exists for a case that is held or still waiting: the result screen refuses to show one
  await page.goto(`/diagnose/result?case=${caseId}`);
  await expect(page.getByTestId('result-label')).toHaveCount(0);
});

test('S5: no storage link, object key or recorded file name reached a URL, a console line or an API body', () => {
  // pinned to Staging's private store host from deploy/cloudflare/r2/staging.json
  const suffix = stagingStorageHostSuffix();
  const onStore = (url: string): boolean => new URL(url).hostname.endsWith(suffix);
  const storage = requests.filter((r) => onStore(r.url));
  expect(storage.length, `the upload went to the private store (${suffix})`).toBeGreaterThan(0);
  const storageOrigins = [...new Set(storage.map((r) => new URL(r.url).origin))];
  for (const request of requests.filter((r) => apiOf(r.url))) {
    for (const origin of storageOrigins) {
      expect(request.url).not.toContain(origin);
      expect(request.body).not.toContain(origin);
    }
    expect(request.body).not.toContain(suffix);
  }
  for (const line of consoleLines) {
    expect(line).not.toContain(suffix);
    expect(line).not.toContain('/upload/');
  }
  expect(page.url()).not.toContain('upload');
  expect(page.url()).not.toContain(suffix);
});

test('S6: export includes the case; deletion stays pending', async () => {
  await page.goto('/account/privacy');
  await expect(page.getByRole('heading', { name: 'Privacy', level: 1 })).toBeVisible();
  await expect(page.getByTestId('consent-state-media_capture')).toHaveText('Given');

  // export: request, wait for the archive (the worker prepares it), download
  await page.getByRole('button', { name: /Request a (new )?copy/ }).click();
  await stepUpIfAsked();
  // the request must be recorded before the first reload: a reload cancels a request in flight
  await expect(page.getByText('Your request for a copy of your data is recorded.')).toBeVisible({
    timeout: 30_000,
  });
  const ready = page.getByTestId('export-state').filter({ hasText: 'Your copy is ready.' });
  await expect(async () => {
    await page.reload();
    await expect(ready).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 120_000, intervals: [5_000] });
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download my copy' }).click();
  await stepUpIfAsked();
  const file = await (await download).createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of file) chunks.push(Buffer.from(chunk as Uint8Array));
  const archive = Buffer.concat(chunks);
  expect(archive.length).toBeGreaterThan(0);
  // the archive's own directory is read: the Diagnosis section holds THIS case
  const entries = readStoredZip(new Uint8Array(archive));
  const section = entries.find((e) => e.name === 'diagnosis-ai.json');
  expect(section, 'the archive has a Diagnosis section').toBeDefined();
  expect(section?.text).toContain(caseId);

  // deletion: recorded and pending; nothing is deleted (OD-0011-2 activation is the owner's)
  await page.getByRole('button', { name: 'Request deletion' }).click();
  // wait for the server's answer (recorded, or a fresh sign-in asked) before acting again
  const recorded = page.getByTestId('deletion-state');
  const signInAgain = page.getByRole('heading', { name: 'Sign in again to continue' });
  await expect(recorded.or(signInAgain)).toBeVisible({ timeout: 30_000 });
  if (await signInAgain.isVisible()) {
    await stepUpIfAsked();
    await page.getByRole('button', { name: 'Request deletion' }).click();
  }
  await expect(recorded).toContainText('recorded');
  await page.reload();
  await expect(page.getByTestId('deletion-state')).toContainText('recorded');
  // the case is still there: a pending request deletes nothing
  await page.goto(`/diagnose/status?case=${caseId}`);
  await expect(page.getByTestId('status-live')).toBeVisible();
});

test('S7: leave the synthetic account as found: cancel the request, withdraw the consent', async () => {
  await page.goto('/account/privacy');
  const cancel = page.getByRole('button', { name: 'Cancel the deletion request' });
  if ((await cancel.count()) > 0) await cancel.click();
  await expect(page.getByTestId('deletion-state')).toHaveCount(0);
  await page.getByRole('button', { name: 'Withdraw Photos and video' }).click();
  await expect(page.getByTestId('consent-state-media_capture')).toHaveText('Withdrawn');
});
