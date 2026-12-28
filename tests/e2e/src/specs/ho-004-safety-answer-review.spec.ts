import type { Page } from '@playwright/test';

import {
  OPERATIONS_ORIGIN,
  SAFETY_QUESTION,
  type StaffProvider,
  type TestPrincipal,
  advanceCase,
  api,
  askSafetyQuestion,
  createHouseholdFor,
  createPropertyFor,
  ensureFixtureZone,
  expect,
  mintPlatformAdmin,
  mintPrincipal,
  scriptSafety,
  sentCase,
  startStaffProvider,
  test,
} from '../harness/index.js';

/**
 * G-HO-004-1, from the household to the reviewer: the built homeowner and Operations apps, one real
 * API and PostgreSQL. No request is intercepted and no answer is stubbed; only the identity
 * provider's backend is a stand-in, and the safety question is a test question, because which hazard
 * questions are asked is not decided (OD-W2-04). The policy allows every case here, so only the
 * answer can bring this one to a person.
 */
const EMERGENCY = /leave the home and call 911 or the gas company.*\(Placeholder\)$/;

async function signIn(page: Page, provider: StaffProvider, staff: TestPrincipal, path: string) {
  await page.goto(`${OPERATIONS_ORIGIN}${path}`);
  const account = provider.accountOf(staff);
  await page.getByLabel('Work email').fill(account.email);
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await page.getByLabel('The code we emailed you').fill(account.code);
  await page.getByRole('button', { name: 'Continue' }).click();
}

test.describe.serial('G-HO-004-1 a yes to a safety question reaches the reviewer', () => {
  test.setTimeout(120_000);
  let provider: StaffProvider;

  test.beforeAll(async () => {
    await ensureFixtureZone();
    provider = await startStaffProvider();
    const other = await mintPrincipal('homeowner');
    await askSafetyQuestion(await sentCase(other, 'allow'));
  });
  test.afterAll(async () => {
    await askSafetyQuestion(null);
    await scriptSafety('unresolved');
    await provider.close();
  });

  test('the household reads the safety notice at once; staff see the case first and read the answer', async ({
    page,
    signInAs,
    browser,
    checkAccessibility,
  }) => {
    // an ordinary case of another household, sent before: a no brings nobody
    const calmCase = await sentCase(await mintPrincipal('homeowner'), 'allow');

    const owner = await signInAs('homeowner');
    await createPropertyFor(owner, await createHouseholdFor(owner));
    await page.goto('/diagnose');
    await page.getByRole('button', { name: 'Start' }).click();
    await page.getByLabel(/What is the problem\?/).fill('Something is wrong');
    await page.getByRole('button', { name: 'Save and continue' }).click();
    for (const statement of [/If there is danger right now/, /Your answers here are saved/]) {
      await page.getByRole('group', { name: statement }).getByLabel('Yes').check();
    }
    await page.getByRole('group', { name: SAFETY_QUESTION }).getByLabel('Yes').check();
    await page.getByRole('button', { name: 'Save and continue' }).click();

    // at once, before a photo and before the case is sent; no all-clear and no promise of help
    await expect(page.getByTestId('outcome-held')).toBeVisible();
    await expect(page.getByTestId('outcome-notice')).toContainText(EMERGENCY);
    await expect(page.getByTestId('outcome-notice')).toContainText('does not send anybody');
    await expect(page.getByTestId('outcome-proceed')).toHaveCount(0);
    await checkAccessibility();

    await page.getByRole('link', { name: 'Continue to add photos or video' }).click();
    const caseId = new URL(page.url()).searchParams.get('case') ?? '';
    await expect(page.getByTestId('safety-notice').getByTestId('outcome-notice')).toContainText(
      EMERGENCY,
    );
    await page.getByLabel(/Allow Fixora to take in photos and video/).check();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('heading', { name: 'People in the picture' })).toBeVisible();
    await page.getByLabel('I confirm').check();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('heading', { name: 'Add photos or video' })).toBeVisible();
    await page.getByLabel('I confirm').check();
    await page.getByRole('button', { name: 'Send my case' }).click();
    await expect(page.getByTestId('capture-sent')).toHaveAttribute('data-outcome', 'review');

    // staff: the notice on the home, although nobody has routed the case and no worker has touched it
    const staff = await (await browser.newContext()).newPage();
    await signIn(staff, provider, await mintPlatformAdmin(), '/ops');
    const notice = staff.locator('[data-section="safety-answer-notice"]');
    await expect(notice).toContainText('Urgent: safety answer');
    await expect(staff.getByTestId('safety-answers-waiting')).toContainText(
      '1 case has a yes to a safety question',
    );
    // it was sent a moment ago: there is nothing to open yet, and the notice says so
    await expect(staff.getByTestId('safety-answers-waiting')).toContainText(
      'You cannot open it yet',
    );
    await notice.getByRole('link').click();
    const held = staff.locator('[data-section="held"] tbody tr');
    await expect(held.first()).toContainText(caseId.slice(0, 8));
    await expect(held.first()).toContainText('Safety: yes');
    await expect(staff.locator('main')).not.toContainText(calmCase.slice(0, 8));

    // the worker's first step; then the reviewer takes the case and reads the answer first
    await advanceCase(caseId, 'processing');
    await staff.getByRole('button', { name: 'Refresh' }).click();
    await held.first().getByRole('button', { name: 'Send to review' }).click();
    await staff.getByRole('button', { name: /^Confirm/ }).click();
    const queue = staff.locator('[data-section="queue"] tbody tr');
    await expect(queue.first()).toContainText('Safety: yes');
    await staff.getByTestId('routed').getByRole('link', { name: 'Open the review' }).click();
    await expect(staff.locator('main section').first()).toHaveAttribute(
      'data-section',
      'safety-answers',
    );
    const first = staff.getByTestId('safety-answers').locator('li').first();
    await expect(first).toContainText(SAFETY_QUESTION);
    await expect(first).toContainText('Yes');
    await expect(first).toContainText('Needs a person');

    // the household cannot read the staff's page of the answers
    const refused = await api(owner, 'GET', `/manage/diagnostics/${caseId}/safety-answers`);
    expect(refused.status).toBeGreaterThanOrEqual(401);
    expect(refused.status).toBeLessThanOrEqual(404);
    expect(JSON.stringify(refused.body)).not.toContain(SAFETY_QUESTION);
    expect((await api(owner, 'GET', `/diagnostics/${caseId}`)).status).toBe(200);
    await staff.context().close();
  });
});
