import { type Page, expect } from '@playwright/test';

import { type MeAnswer, type Stubs, signInWithEmailCode, stub, test } from '../fixtures';
import {
  CREDENTIAL_REVIEWER_ME,
  CredentialStub,
  technician,
  technicianId,
} from '../credential-stub';
import { REVIEWER_ME, ReviewStub, review, reviewId } from '../review-stub';

/**
 * The Operations entry rule (founder round 32) in a real browser: a person enters with
 * `diagnostic.review.read` or `credential.review.read`, and each surface stays gated by its own key.
 * A credential-only reviewer never sends a diagnosis read and a diagnosis-only reviewer never sends a
 * credential read: the API stub counts what the app's server forwarded. The client rule is navigation
 * only; the routes still refuse on their own (ADR-0012 R19).
 */

const CREDENTIAL_ONLY_ME: MeAnswer = withPermissions(CREDENTIAL_REVIEWER_ME, [
  'credential.review.read',
  'credential.verify',
  'risk.eligibility-block.read',
  'risk.manual-override.read',
]);
const NEITHER_ME: MeAnswer = withPermissions(CREDENTIAL_REVIEWER_ME, [
  'credential.verify',
  'diagnostic.evidence.read',
  'policy-version.read',
]);

function withPermissions(me: MeAnswer, permissions: string[]): MeAnswer {
  const body = me.body as { data: Record<string, unknown>; meta: unknown };
  return { status: me.status, body: { ...body, data: { ...body.data, permissions } } };
}

const DIAGNOSIS_READ = /^GET \/api\/v1\/manage\/diagnos/;
const SUPPLY_READ = /technician|credential|eligibility|override/;
const PAGE_REFUSED = 'You do not have access to this page';

async function enter(page: Page, me: MeAnswer, path: string): Promise<Stubs> {
  const stubs = await stub(page, me);
  const cs = new CredentialStub();
  cs.technicians = [technician(1, { status: 'REVIEW' })];
  const rs = new ReviewStub();
  rs.reviews = [review(1)];
  // each stub answers its own surface; neither is reached unless the app sends that surface's read
  stubs.handler = (request) =>
    request.path.startsWith('/api/v1/manage/diagnos') ? rs.handler(request) : cs.handler(request);
  await page.goto(path);
  await signInWithEmailCode(page);
  return stubs;
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const sent = (stubs: Stubs, pattern: RegExp): string[] =>
  stubs.apiRequests.filter((r) => pattern.test(r));

async function refused(page: Page): Promise<void> {
  await expect(page.getByRole('heading', { name: PAGE_REFUSED })).toBeVisible();
  await expect(page.locator('main [data-state="forbidden"]')).toBeVisible();
}

test('credential-only reviewer: home and credential review, AI review refused, no diagnosis read sent', async ({
  page,
}) => {
  const stubs = await enter(page, CREDENTIAL_ONLY_ME, '/ops');
  await expect(page.getByRole('heading', { name: 'Operations', exact: true })).toBeVisible();
  await expect(nav(page).getByRole('link')).toHaveText(['Operations home', 'Credential review']);
  const main = page.locator('main');
  await expect(main.getByRole('link', { name: 'Credential review queue' })).toBeVisible();
  await expect(main).not.toContainText('AI review');

  await main.getByRole('link', { name: 'Credential review queue' }).click();
  await expect(page.getByRole('heading', { name: 'Credential review', exact: true })).toBeVisible();
  await expect(page.locator('[data-section="credential-queue"] tbody tr')).toHaveCount(1);

  await page.goto('/ops/ai-review');
  await refused(page);
  await expect(page.getByRole('heading', { name: 'AI review' })).toHaveCount(0);
  await page.goto(`/ops/ai-review/${reviewId(1)}`);
  await refused(page);

  // admission and the queue went through the credential queue; nothing of Diagnosis was asked
  expect(sent(stubs, DIAGNOSIS_READ)).toEqual([]);
  expect(sent(stubs, /technician-activation-reviews$/).length).toBeGreaterThanOrEqual(2);
});

test('diagnosis-only reviewer: home and AI review, credential review refused, no credential read sent', async ({
  page,
}) => {
  const stubs = await enter(page, REVIEWER_ME, '/ops');
  await expect(nav(page).getByRole('link')).toHaveText(['Operations home', 'AI review']);
  const main = page.locator('main');
  await expect(main.getByRole('link', { name: 'AI review queue' })).toBeVisible();
  await expect(main).not.toContainText('Credential');

  await main.getByRole('link', { name: 'AI review queue' }).click();
  await expect(page.getByRole('heading', { name: 'AI review', exact: true })).toBeVisible();

  await page.goto('/ops/credentials');
  await refused(page);
  await expect(page.getByRole('heading', { name: 'Credential review' })).toHaveCount(0);
  await page.goto(`/ops/credentials/${technicianId(1)}`);
  await refused(page);

  expect(sent(stubs, SUPPLY_READ)).toEqual([]);
  expect(sent(stubs, /diagnostic-reviews$/).length).toBeGreaterThanOrEqual(2);
});

test('a holder of both keys sees and opens both surfaces', async ({ page }) => {
  const stubs = await enter(page, CREDENTIAL_REVIEWER_ME, '/ops');
  await expect(nav(page).getByRole('link')).toHaveText([
    'Operations home',
    'AI review',
    'Credential review',
  ]);
  const main = page.locator('main');
  await expect(main.getByRole('link', { name: 'AI review queue' })).toBeVisible();
  await expect(main.getByRole('link', { name: 'Credential review queue' })).toBeVisible();

  await page.goto('/ops/ai-review');
  await expect(page.getByRole('heading', { name: 'AI review', exact: true })).toBeVisible();
  await page.goto('/ops/credentials');
  await expect(page.getByRole('heading', { name: 'Credential review', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: PAGE_REFUSED })).toHaveCount(0);
  // a holder of the diagnosis key is admitted through the diagnosis queue, as before
  // the queue read is sent after the heading renders: wait for it rather than race it
  await expect.poll(() => sent(stubs, /technician-activation-reviews$/).length).toBe(1);
});

test('a staff account with neither key is refused at the gate, and no staff read is sent', async ({
  page,
}) => {
  const stubs = await enter(page, NEITHER_ME, '/ops/credentials');
  await expect(
    page.getByRole('heading', { name: 'You do not have access', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
  await page.goto('/ops/ai-review');
  await expect(
    page.getByRole('heading', { name: 'You do not have access', exact: true }),
  ).toBeVisible();
  expect(sent(stubs, /\/api\/v1\/manage\//)).toEqual([]);
});
