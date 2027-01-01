import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { OPERATIONS } from '@fixora/api-client';
import { type Locator, type Page, expect } from '@playwright/test';

import { expectAccessible, expectLargeTextFits, record, stored } from '../baseline-checks';
import {
  CredentialStub,
  ONBOARDING_ME,
  caseId,
  contractorId,
  credential,
  credentialId,
  newCompanyId,
  skillId,
  staffBlock,
  stubTrade,
  stubWindow,
  technician,
  technicianId,
} from '../credential-stub';
import {
  type MeAnswer,
  expectConsoleErrors,
  holdReads,
  signInWithEmailCode,
  stub,
  test,
} from '../fixtures';
import { CONTRACTOR_APP_ORIGIN } from '../playwright.config';

/**
 * The onboarding legs around the review (FIX-OPSW-007 Part 2), in a real browser against the stateful
 * stub: the whole staff side of the runbook from a new company to an active technician, the one-time
 * link and every way it must go, the company that may already exist, and the two new power actions.
 */
const REFUSED = /Failed to load resource/;
const QUEUE = '/ops/credentials';
const COMPANY = `/ops/credentials/companies/${contractorId(1)}`;
const workbench = (n: number): string => `/ops/credentials/${technicianId(n)}`;
const REASON = 'fixture reason for the block';

async function enter(page: Page, cs: CredentialStub, path: string, me: MeAnswer = ONBOARDING_ME) {
  const stubs = await stub(page, me);
  stubs.handler = cs.handler;
  await page.goto(path);
  await signInWithEmailCode(page);
  return stubs;
}

/** Runbook operations of this part that belong to other apps (the plan, P2-1). */
const ELSEWHERE = new Set([
  // the technician's own steps, on the technician app
  'createTechnicianProfile',
  'submitTechnicianProfile',
  'getMyTechnician',
  'listClaimableTechnicians',
  'getMyAvailability',
  'setMyAvailability',
  // trades, skills and policies, on the Management app
  'createTrade',
  'createSkill',
  'createPolicyVersion',
  'validatePolicyVersion',
  'approvePolicyVersion',
  'activatePolicyVersion',
  'retirePolicyVersion',
]);

/** Every operation the runbook names from Onboarding up to Dispatch, but for those of other apps. */
function staffLegs(): string[] {
  const file = join(import.meta.dirname, '../../../../docs/runbooks/staff-script.md');
  const runbook = readFileSync(file, 'utf8');
  const from = runbook.indexOf('**Onboarding (FIX-VS-003');
  const to = runbook.indexOf('**Dispatch (FIX-VS-004');
  expect(from).toBeGreaterThan(0);
  expect(to).toBeGreaterThan(from);
  const named = [...runbook.slice(from, to).matchAll(/`([a-zA-Z]+)`/g)].map((m) => m[1] ?? '');
  return [...new Set(named)].filter((name) => name in OPERATIONS && !ELSEWHERE.has(name));
}

/** Whether the stub received a call of the operation, by its method and path in the contract. */
function received(cs: CredentialStub, name: string): boolean {
  const { method, path } = OPERATIONS[name as keyof typeof OPERATIONS];
  const pattern = path.replace(/\{[^}]+\}/g, '[^/]+');
  return cs.requestsTo(new RegExp(`^${method} ${pattern}$`)).length > 0;
}

const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);
const link = (page: Page): Locator => page.getByTestId('invitation-link');
const refusal = (page: Page): Locator => page.locator('main [data-refusal]');

async function confirm(page: Page, id: string): Promise<void> {
  await panel(page, id).getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId(`${id}-statement`)).toBeVisible();
  await panel(page, id)
    .getByRole('button', { name: /^Confirm: / })
    .click();
}

/** Why staff change the times: the server refuses the change without it. */
const pickReason = async (page: Page, code = 'TECHNICIAN_REQUEST'): Promise<void> => {
  await panel(page, 'availability').getByLabel('Reason').selectOption(code);
};

const done = (page: Page) => expect(page.getByTestId('done'));
const token = (cs: CredentialStub, n = 0): string => {
  const secret = cs.invitations[n]?.token ?? '';
  expect(secret).toHaveLength(43);
  return secret;
};

test('onboarding (AC-1): every staff leg of the runbook, from a new company to an active technician', async ({
  page,
}) => {
  test.setTimeout(150_000);
  const cs = new CredentialStub();
  cs.trades = [stubTrade()];
  await enter(page, cs, QUEUE);

  // create the company
  await expect(page.getByTestId('company-may-exist')).toContainText('may already exist');
  await page.getByLabel('Legal name of the company').fill('  FIXTURE NEW COMPANY ');
  await panel(page, 'create-company').getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId('create-company-statement')).toContainText('FIXTURE NEW COMPANY');
  await expect(page.getByTestId('create-company-statement')).toContainText('may already exist');
  expect(cs.companies).toHaveLength(1);
  await page.getByRole('button', { name: 'Confirm: Create the company' }).click();
  const company = newCompanyId(1);
  await expect(page.getByTestId('company-created')).toContainText(company);
  await expect(page.getByLabel('Legal name of the company')).toHaveValue('');
  await expectAccessible(page, 'a created company');
  await page.getByTestId('company-created').getByRole('link').click();
  await expect(page.getByTestId('company-name')).toHaveText('FIXTURE NEW COMPANY');

  // invite its first administrator
  await confirm(page, 'invite-administrator');
  await expect(link(page)).toBeVisible();
  await expect(link(page)).toHaveValue(
    `${CONTRACTOR_APP_ORIGIN}/organization-invitations/accept#token=${token(cs)}`,
  );
  await expectAccessible(page, 'the one-time link');
  await page.getByRole('button', { name: 'Done, I have the link' }).click();
  // the pressed button is gone, so the focus goes to the text that replaced it
  await expect(page.getByTestId('invitation-done')).toBeFocused();

  // the company's and the technician's own steps, on their own apps
  cs.technicians = [
    technician(1, { contractor_id: company, status: 'IDENTITY_PENDING', version: 3 }),
  ];
  cs.credentials = [
    credential(1, { contractor_id: company }),
    credential(2, { contractor_id: company, technician_id: null, kind: 'INSURANCE' }),
  ];
  await page.getByRole('button', { name: 'Refresh' }).click();
  await page.getByRole('link', { name: /^Profile started .+ 00000501$/ }).click();
  await expect(page.getByTestId('technician-status')).toHaveText('Identity check pending');

  // the review
  for (const n of [1, 2]) {
    await confirm(page, `start-verification-${credentialId(n)}`);
    await done(page).toContainText('Verification of');
    await confirm(page, `verify-${credentialId(n)}`);
    await done(page).toContainText('is verified');
  }
  await confirm(page, 'step-identity');
  await done(page).toContainText('identity step');
  await confirm(page, 'step-documents');
  await done(page).toContainText('documents step');
  await panel(page, 'payment-readiness')
    .getByLabel('Reason')
    .selectOption('PAYEE_DETAILS_VERIFIED');
  await confirm(page, 'payment-readiness');
  await done(page).toContainText('Payment readiness');
  await confirm(page, 'step-training');
  await done(page).toContainText('training step');
  await expect(page.locator('[data-section="skills"]')).toHaveCount(0);
  await confirm(page, 'step-sandbox');
  await done(page).toContainText('sandbox test step');

  // the skills, in review
  await page.getByLabel('Fixture trade: Fixture skill one').check();
  const codes = page.getByTestId('skill-codes');
  await codes.getByText('Details for support').click();
  await expect(codes.getByText('FIXTURE_TRADE: FIXTURE_SKILL_ONE')).toBeVisible();
  await page.getByLabel('Reason code for the skills').fill('PILOT_TRADE_ONBOARDING');
  await confirm(page, 'skills');
  await done(page).toContainText('skills are changed');
  await confirm(page, 'approve');
  await done(page).toContainText('approved');

  // the times the technician can work, for a technician who cannot set them
  await expect(page.getByTestId('availability-none')).toContainText('offered no job');
  await page.getByLabel('New time: start (your time)').fill('2026-12-28T09:00');
  await page.getByLabel('New time: end (your time)').fill('2026-12-28T17:00');
  await page.getByRole('button', { name: 'Add the time to the list' }).click();
  await pickReason(page, 'TECHNICIAN_CANNOT_USE_APP');
  await confirm(page, 'availability');
  await done(page).toContainText('times are changed');
  await expect(page.getByTestId('availability-now')).toContainText('Dec 28, 2026, 9:00 AM CST to');

  // a staff block, then its clear
  await page.getByLabel(/^Your reason for blocking the technician/).fill(REASON);
  await confirm(page, 'place-block-technician');
  await done(page).toContainText('is placed on the technician');
  await expect(page.getByTestId('eligibility')).toContainText('Not eligible.');
  const placed = cs.blocks[0]?.eligibility_block_id ?? '';
  const clear = panel(page, `clear-${placed}`);
  await clear.getByLabel('Reason for clearing').selectOption('MANUAL_STAFF_CLEAR');
  await clear.getByLabel(/^Your reason/).fill('checked');
  await confirm(page, `clear-${placed}`);
  await done(page).toContainText('is cleared');
  await confirm(page, 'activate');
  await done(page).toContainText('active');
  await expect(page.getByTestId('technician-status')).toHaveText('Active');
  await expect(page.getByTestId('eligibility')).toContainText('Eligible.');

  const posts = cs.requests.filter((r) => r.method === 'POST');
  expect(posts[0]).toMatchObject({
    path: '/api/v1/manage/contractors',
    body: { legal_name: 'FIXTURE NEW COMPANY' },
  });
  expect(posts[1]).toMatchObject({
    path: `/api/v1/organizations/${company}/invitations`,
    body: { role_keys: ['contractor_admin'] },
  });
  expect(cs.requestsTo(/^POST .*\/skills$/)[0]?.body).toEqual({
    expected_version: 8,
    skill_ids: [skillId(1)],
    reason_code: 'PILOT_TRADE_ONBOARDING',
  });
  expect(cs.requestsTo(/^POST .*\/availability$/).map((r) => r.body)).toEqual([
    {
      expected_version: 10,
      windows: [stubWindow(28)],
      reason_code: 'TECHNICIAN_CANNOT_USE_APP',
    },
  ]);
  expect(posts.find((r) => r.path.endsWith('/eligibility-blocks'))?.body).toEqual({
    subject_type: 'technician',
    subject_id: technicianId(1),
    reason: REASON,
  });
  expect(new Set(posts.map((r) => r.key)).size).toBe(posts.length);
  // the whole runbook: a leg added there fails here until this journey takes it on the screen
  const legs = staffLegs();
  expect(legs.length).toBeGreaterThanOrEqual(18);
  expect(legs.filter((leg) => !received(cs, leg))).toEqual([]);
  expect(cs.violations).toEqual([]);
});

test('the one-time link: in the field only, never stored, reported, logged, addressed or cacheable', async ({
  page,
}) => {
  const cs = new CredentialStub();
  const seen = record(page);
  const answers: string[] = [];
  page.on('response', (response) => {
    if (response.url().endsWith('/invitations')) {
      answers.push(response.headers()['cache-control'] ?? 'none');
    }
  });
  await enter(page, cs, COMPANY);
  await confirm(page, 'invite-administrator');
  await expect(link(page)).toBeVisible();
  const secret = token(cs);
  const where = async (): Promise<string> => {
    await Promise.all(seen.pending);
    return JSON.stringify([
      seen.urls,
      seen.logs,
      seen.reports,
      await stored(page),
      page.url(),
      await page.context().cookies(),
      await page.evaluate(() => JSON.stringify(history.state)),
    ]);
  };
  expect(await where()).not.toContain(secret);
  expect(answers).toEqual(['no-store']);
  await page.getByRole('button', { name: 'Done, I have the link' }).click();
  await expect(link(page)).toHaveCount(0);
  expect(await page.content()).not.toContain(secret);
  expect(await where()).not.toContain(secret);
  // and it cannot be had again: the page can only cancel the invitation or make another
  await confirm(page, 'cancel-invitation');
  await expect(panel(page, 'invite-administrator')).toBeVisible();
  expect(cs.invitations[0]?.status).toBe('REVOKED');
  expect(cs.violations).toEqual([]);
});

test('the link goes on leaving the page, and coming back does not bring it', async ({ page }) => {
  const cs = new CredentialStub();
  await enter(page, cs, COMPANY);
  await confirm(page, 'invite-administrator');
  await expect(link(page)).toBeVisible();
  await page.getByRole('link', { name: 'Back to the queue' }).click();
  await expect(page.getByRole('heading', { name: 'Credential review', exact: true })).toBeVisible();
  expect(await page.content()).not.toContain(token(cs));
  await page.goBack();
  await expect(page.getByTestId('company-name')).toBeVisible();
  await expect(link(page)).toHaveCount(0);

  // a page the browser puts away whole: it is told, and puts the link away before it is kept
  await confirm(page, 'invite-administrator');
  await expect(link(page)).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
  await expect(link(page)).toHaveCount(0);
  await expect(page.getByTestId('invitation-done')).toBeVisible();
});

test('the link goes on sign-out, here and from another tab, and signing in again does not bring it', async ({
  page,
}) => {
  const cs = new CredentialStub();
  await enter(page, cs, COMPANY);
  await confirm(page, 'invite-administrator');
  await expect(link(page)).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByLabel('Work email')).toBeVisible();
  expect(await page.content()).not.toContain(token(cs));
  await page.goto(COMPANY);
  await signInWithEmailCode(page);
  await expect(page.getByTestId('company-name')).toBeVisible();
  await expect(link(page)).toHaveCount(0);

  await confirm(page, 'invite-administrator');
  await expect(link(page)).toBeVisible();
  const other = await page.context().newPage();
  await other.goto('/ops');
  await other.getByRole('button', { name: 'Sign out' }).click();
  await expect(link(page)).toHaveCount(0);
  await expect(page.getByLabel('Work email')).toBeVisible();
  expect(await page.content()).not.toContain(token(cs, 1));
  await signInWithEmailCode(page);
  await expect(page.getByTestId('company-name')).toBeVisible();
  await expect(link(page)).toHaveCount(0);
});

test('an answer lost on its way: the invitation exists, its link does not, and it is cancelled before a new one', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED);
  const cs = new CredentialStub();
  cs.loseAnswerTo = /\/invitations$/;
  await enter(page, cs, COMPANY);
  await confirm(page, 'invite-administrator');
  // the same request is sent again by itself or by the person; either way there is one invitation
  const lost = page.getByTestId('invitation-link-lost');
  await expect(lost.or(refusal(page))).toBeVisible({ timeout: 20_000 });
  if (!(await lost.isVisible())) await confirm(page, 'invite-administrator');
  await expect(lost).toBeVisible();
  await expect(link(page)).toHaveCount(0);
  expect(cs.invitations).toHaveLength(1);
  expect(new Set(cs.requestsTo(/\/invitations$/).map((r) => r.key)).size).toBe(1);
  await expectAccessible(page, 'a lost link');
  await confirm(page, 'cancel-invitation');
  await confirm(page, 'invite-administrator');
  await expect(link(page)).toBeVisible();
  await expect(link(page)).toHaveValue(new RegExp(`${token(cs, 1)}$`));
  expect(cs.invitations.map((i) => i.status)).toEqual(['REVOKED', 'PENDING']);
  expect(cs.violations).toEqual([]);
});

test('a company whose answer never arrived: the same name again is one company; after a reload the page warns first', async ({
  page,
}) => {
  test.setTimeout(60_000);
  expectConsoleErrors(REFUSED);
  const cs = new CredentialStub();
  const stubs = await enter(page, cs, QUEUE);
  let lose = true;
  stubs.handler = (request) => {
    const answer = cs.handler(request);
    return lose && request.path === '/api/v1/manage/contractors'
      ? {
          status: 503,
          body: { error: { code: 'DATABASE_COMMIT_UNKNOWN', message: 'x', retryable: true } },
        }
      : answer;
  };
  await page.getByLabel('Legal name of the company').fill('FIXTURE TWICE');
  await confirm(page, 'create-company');
  await expect(page.getByTestId('company-unanswered')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByLabel('Legal name of the company')).toHaveValue('FIXTURE TWICE');
  expect(cs.companies).toHaveLength(2);
  await expectAccessible(page, 'a company with no answer');
  lose = false;
  await confirm(page, 'create-company');
  await expect(page.getByTestId('company-created')).toContainText(newCompanyId(1));
  expect(cs.companies).toHaveLength(2);
  expect(new Set(cs.requestsTo(/\/manage\/contractors$/).map((r) => r.key)).size).toBe(1);

  // the reload loses the kept request, so the page says it before anything can be sent
  await page.reload();
  await expect(page.getByTestId('company-may-exist')).toContainText(
    'before this page was reloaded, the company may already exist',
  );
  await page.getByLabel('Legal name of the company').fill('FIXTURE TWICE');
  await panel(page, 'create-company').getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId('create-company-statement')).toContainText('may already exist');
  expect(cs.companies).toHaveLength(2);
});

test('a staff block needs a fresh sign-in: the reason is kept and the same request is sent once after', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED);
  const cs = new CredentialStub();
  cs.recentSignIn = false;
  await enter(page, cs, COMPANY);
  await page.getByLabel(/^Your reason for blocking the company/).fill(REASON);
  await panel(page, 'place-block-company')
    .getByRole('button', { name: 'Review and confirm' })
    .click();
  expect(cs.requests.filter((r) => r.method === 'POST')).toHaveLength(0);
  await page.getByRole('button', { name: 'Confirm: Place a staff block on the company' }).click();
  await expect(page.locator('[data-state="recent_sign_in_required"]')).toBeVisible();
  expect(cs.blocks).toHaveLength(0);
  cs.recentSignIn = true;
  await signInWithEmailCode(page);
  await expect(page.getByLabel(/^Your reason for blocking the company/)).toHaveValue(REASON);
  await confirm(page, 'place-block-company');
  await done(page).toContainText('is placed on the company');
  await expect(page.getByLabel(/^Your reason for blocking the company/)).toHaveValue('');
  const sent = cs.requestsTo(/^POST .*\/eligibility-blocks$/);
  expect(sent).toHaveLength(2);
  expect(sent[1]?.key).toBe(sent[0]?.key);
  expect(cs.blocks).toHaveLength(1);

  // one active staff block at a time: the server refuses a second and the text says so
  await page.getByLabel(/^Your reason for blocking the company/).fill('again');
  await confirm(page, 'place-block-company');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'block_already_active');
  expect(cs.blocks).toHaveLength(1);
  expect(cs.violations).toEqual([]);
});

/** The command runs and its answers are lost while `lost` is true; every other request is answered. */
async function losingBlockAnswers(page: Page, cs: CredentialStub) {
  const stubs = await enter(page, cs, COMPANY);
  const net = { lost: true };
  stubs.handler = (request) => {
    const answer = cs.handler(request);
    return net.lost && request.method === 'POST' && request.path.endsWith('/eligibility-blocks')
      ? {
          status: 503,
          body: { error: { code: 'DATABASE_COMMIT_UNKNOWN', message: 'x', retryable: true } },
        }
      : answer;
  };
  await page.getByLabel(/^Your reason for blocking the company/).fill(REASON);
  await confirm(page, 'place-block-company');
  await expect(refusal(page)).toBeVisible({ timeout: 30_000 });
  net.lost = false;
}

/** Another staff member clears the block, somewhere else. */
function clearedElsewhere(cs: CredentialStub): void {
  const block = cs.blocks[0];
  if (block === undefined) throw new Error('no block was placed');
  block.status = 'CLEARED';
  block.clear_reason_code = 'MANUAL_STAFF_CLEAR';
  block.cleared_at = new Date().toISOString();
}

test('a staff block whose answer was lost and that was cleared since: confirming again places one, and it is there', async ({
  page,
}) => {
  test.setTimeout(60_000);
  expectConsoleErrors(REFUSED);
  const cs = new CredentialStub();
  await losingBlockAnswers(page, cs);
  // the page was read again by itself: the block that was placed is on it
  await expect(page.getByTestId('blocks-company').locator('[data-block]')).toHaveCount(1);
  clearedElsewhere(cs);
  await confirm(page, 'place-block-company');
  await done(page).toContainText('is placed on the company');
  expect(cs.blocks.map((b) => b.status)).toEqual(['CLEARED', 'ACTIVE']);
  const placed = cs.blocks[1]?.eligibility_block_id ?? '';
  await expect(page.locator(`[data-block="${placed}"] .chip`)).toHaveText('Active');
  expect(cs.violations).toEqual([]);
});

test('a staff block whose answer was lost and that is still active: confirming again places no second one and says why', async ({
  page,
}) => {
  test.setTimeout(60_000);
  expectConsoleErrors(REFUSED);
  const cs = new CredentialStub();
  await losingBlockAnswers(page, cs);
  await confirm(page, 'place-block-company');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'block_already_active');
  expect(cs.blocks).toHaveLength(1);
  expect(cs.violations).toEqual([]);
});

test('a staff block cleared while the same press was tried again is not placed again, and the page does not say it is placed', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED);
  const cs = new CredentialStub();
  const stubs = await enter(page, cs, COMPANY);
  let first = true;
  stubs.handler = (request) => {
    const answer = cs.handler(request);
    if (!first || request.method !== 'POST') return answer;
    first = false;
    clearedElsewhere(cs);
    return {
      status: 503,
      body: { error: { code: 'DATABASE_COMMIT_UNKNOWN', message: 'x', retryable: true } },
    };
  };
  await page.getByLabel(/^Your reason for blocking the company/).fill(REASON);
  await confirm(page, 'place-block-company');
  await done(page).toContainText('go by what it shows', { timeout: 30_000 });
  await done(page).not.toContainText('is placed');
  await expect(page.getByTestId('blocks-company').locator('.chip')).toHaveText('Cleared');
  const sent = cs.requestsTo(/^POST .*\/eligibility-blocks$/);
  expect(sent.length).toBeGreaterThan(1);
  expect(new Set(sent.map((r) => r.key)).size).toBe(1);
  expect(cs.blocks.map((b) => b.status)).toEqual(['CLEARED']);
  await expectAccessible(page, 'a replayed block');
  expect(cs.violations).toEqual([]);
});

test('skills: a change made meanwhile by someone else is kept, and a person of the company is refused', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED);
  const cs = new CredentialStub();
  cs.trades = [stubTrade()];
  cs.technicians = [technician(1, { status: 'ACTIVE' })];
  cs.skills.set(technicianId(1), [skillId(3)]);
  await enter(page, cs, workbench(1));
  await expect(page.getByLabel(/Fixture skill old \(retired/)).toBeChecked();
  await page.getByLabel('Fixture trade: Fixture skill one').check();
  await page.getByLabel('Reason code for the skills').fill('FIXTURE_REASON');
  // someone else gives the technician another skill after this page read the set
  const row = cs.find(technicianId(1));
  if (row !== undefined) row.version = 4;
  cs.skills.set(technicianId(1), [skillId(3), skillId(2)]);
  await confirm(page, 'skills');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'conflict');
  await expect(page.getByLabel('Fixture trade: Fixture skill two')).toBeChecked();
  await expect(page.getByLabel('Fixture trade: Fixture skill one')).toBeChecked();

  cs.sameCompany = true;
  await confirm(page, 'skills');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'self_approval');
  expect(cs.skills.get(technicianId(1))).toEqual([skillId(3), skillId(2)]);
  cs.sameCompany = false;
  await confirm(page, 'skills');
  await done(page).toContainText('skills are changed');
  expect(cs.skills.get(technicianId(1))).toEqual([skillId(3), skillId(2), skillId(1)]);
  const sent = cs.requestsTo(/^POST .*\/skills$/).map((r) => r.body as Record<string, unknown>);
  expect(sent.map((body) => body.expected_version)).toEqual([3, 4, 4]);
  expect(cs.violations).toEqual([]);
});

test('availability: nothing is sent until Confirm, a typed time is not lost, and what the technician changed meanwhile is kept', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED);
  const cs = new CredentialStub();
  cs.technicians = [technician(1, { status: 'ACTIVE' })];
  const odd = { starts_at: '2026-12-27T15:00:30.000Z', ends_at: '2026-12-27T23:00:00.000Z' };
  cs.availability.set(technicianId(1), [odd, stubWindow(28)]);
  await enter(page, cs, workbench(1));
  const form = panel(page, 'availability');
  const review = form.getByRole('button', { name: 'Review and confirm' });
  await expect(review).toBeDisabled();
  await form.getByRole('checkbox', { name: /Dec 28, 2026, 9:00 AM/ }).uncheck();
  // changed, and still held back: the change needs a reason from the list
  await expect(review).toBeDisabled();
  await pickReason(page);
  await expect(review).toBeEnabled();
  // a time that is typed but not in the list holds the confirmation back
  await page.getByLabel('New time: start (your time)').fill('2026-12-30T09:00');
  await expect(review).toBeDisabled();
  await page.getByLabel('New time: end (your time)').fill('2026-12-30T08:00');
  await expect(form.getByText('The end must be after the start.')).toBeVisible();
  const add = form.getByRole('button', { name: 'Add the time to the list' });
  await expect(add).toBeDisabled();
  await page.getByLabel('New time: end (your time)').fill('2026-12-30T17:00');
  await add.click();
  await review.click();
  await expect(page.getByTestId('availability-statement')).toContainText(
    'Added: Dec 30, 2026, 9:00 AM CST to Dec 30, 2026, 5:00 PM CST. Taken away: Dec 28, 2026, 9:00 AM CST',
  );
  await expect(page.getByTestId('availability-statement')).toContainText(
    'Reason: Technician asked for it. The change is recorded with your account, the times before and after, and the reason.',
  );
  await expectAccessible(page, 'the times to confirm');
  expect(cs.requestsTo(/^POST /)).toHaveLength(0);

  // the technician adds a time after this page read the list
  const row = cs.find(technicianId(1));
  if (row !== undefined) row.version = 4;
  cs.availability.set(technicianId(1), [odd, stubWindow(28), stubWindow(29)]);
  await form.getByRole('button', { name: /^Confirm: / }).click();
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'conflict');
  await expect(form.getByRole('checkbox', { name: /Dec 29, 2026, 9:00 AM/ })).toBeChecked();
  // the reason is kept with what was changed
  await expect(form.getByLabel('Reason')).toHaveValue('TECHNICIAN_REQUEST');
  expect(cs.requestsTo(/^POST /)).toHaveLength(1);
  await confirm(page, 'availability');
  await done(page).toContainText('times are changed');
  // the next change needs its own reason
  await expect(form.getByLabel('Reason')).toHaveValue('');
  // the time with seconds goes back exactly as it came
  expect(cs.availability.get(technicianId(1))).toEqual([odd, stubWindow(29), stubWindow(30)]);
  const sent = cs.requestsTo(/^POST /).map((r) => r.body as Record<string, unknown>);
  expect(sent.map((body) => body.expected_version)).toEqual([3, 4]);
  expect(sent.map((body) => body.reason_code)).toEqual([
    'TECHNICIAN_REQUEST',
    'TECHNICIAN_REQUEST',
  ]);
  expect(cs.violations).toEqual([]);
});

for (const [id, path, title] of [
  ['skills', '/skills', 'Change the technician’s skills'],
  ['availability', '/availability', 'Change when the technician can work'],
] as const) {
  for (const read of ['answers', 'fails'] as const) {
    test(`${id}: after a change the person stays at the form, which reads its own list again later (that read ${read})`, async ({
      page,
    }) => {
      if (read === 'fails') expectConsoleErrors(REFUSED);
      const cs = new CredentialStub();
      cs.trades = [stubTrade()];
      cs.technicians = [technician(1, { status: 'ACTIVE' })];
      cs.availability.set(technicianId(1), [stubWindow(28), stubWindow(29)]);
      await page.setViewportSize({ width: 1280, height: 500 });
      await enter(page, cs, workbench(1));
      const form = panel(page, id);
      if (id === 'skills') {
        await page.getByLabel('Fixture trade: Fixture skill one').check();
        await page.getByLabel('Reason code for the skills').fill('FIXTURE_REASON');
      } else {
        await form.getByRole('checkbox', { name: /Dec 28, 2026, 9:00 AM/ }).uncheck();
        await pickReason(page);
      }
      await form.getByRole('button', { name: 'Review and confirm' }).click();
      const send = form.getByRole('button', { name: /^Confirm: / });
      await send.scrollIntoViewIfNeeded();
      const before = await page.evaluate(() => window.scrollY);
      expect(before).toBeGreaterThan(200);

      const letGo = await holdReads(page, path);
      const version = page.waitForResponse(
        (r) => r.request().method() === 'GET' && r.url().endsWith(technicianId(1)),
      );
      await send.press('Enter');
      await version;
      const message = page.getByTestId('done');
      await expect(message).toBeVisible();
      // the technician is read, the list of the form is not: the message waits, and says nothing yet
      await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled();
      await page.waitForTimeout(300);
      await expect(message.locator('span')).toHaveAttribute('aria-hidden', 'true');
      if (read === 'fails')
        cs.failNext = {
          match: new RegExp(`${path}$`),
          answer: {
            status: 503,
            body: {
              error: {
                code: 'DATABASE_UNAVAILABLE',
                message: 'x',
                retryable: true,
                details: {},
              },
            },
          },
          times: 5,
        };
      letGo();

      await expect(form.getByRole('heading', { name: title })).toBeFocused();
      await expect(message).toHaveRole('status');
      await expect(message.locator('span:not([aria-hidden])')).toHaveCount(1);
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(before - 100);
      expect(cs.violations).toEqual([]);
    });
  }
}

/** Reached with the keyboard: the focused button is pressed with Enter, as a person without a mouse does. */
const press = async (button: Locator): Promise<void> => {
  await button.focus();
  await expect(button).toBeFocused();
  await button.press('Enter');
};

/** The texts written into a live region from now on, in order: each is one announcement. */
async function watchText(region: Locator): Promise<() => Promise<string[]>> {
  await region.evaluate((el) => {
    const texts: string[] = [];
    Object.assign(window, { fixtureTexts: texts });
    new MutationObserver(() => {
      if (el.textContent !== '') texts.push(el.textContent);
    }).observe(el, { childList: true, characterData: true, subtree: true });
  });
  return () =>
    region.evaluate(() => (window as unknown as { fixtureTexts: string[] }).fixtureTexts.slice());
}

/** Fills both fields and leaves the last one: only then is the time judged. */
async function typeTime(page: Page, start: string, end: string): Promise<void> {
  await page.getByLabel('New time: start (your time)').fill(start);
  await page.getByLabel('New time: end (your time)').fill(end);
  await page.getByLabel('New time: end (your time)').blur();
}

test('availability: adding a time moves the focus to it in the list, and taking it out again to the next field', async ({
  page,
}) => {
  const cs = new CredentialStub();
  cs.technicians = [technician(1, { status: 'ACTIVE' })];
  cs.availability.set(technicianId(1), [stubWindow(28)]);
  await enter(page, cs, workbench(1));
  const form = panel(page, 'availability');
  const add = form.getByRole('button', { name: 'Add the time to the list' });
  await typeTime(page, '2090-01-02T09:00', '2090-01-02T17:00');
  await press(add);
  const added = form.getByRole('checkbox', { name: /Jan 2, 2090, 9:00 AM/ });
  await expect(added).toBeChecked();
  await expect(added).toBeFocused();
  // a time the list already holds is not added twice: the focus shows where it is
  await typeTime(page, '2026-12-28T09:00', '2026-12-28T17:00');
  await press(add);
  await expect(form.getByRole('checkbox')).toHaveCount(2);
  const held = form.getByRole('checkbox', { name: /Dec 28, 2026, 9:00 AM/ });
  await expect(held).toBeFocused();
  // a time the server holds stays in the list when it is taken away, and keeps the focus
  await held.press('Space');
  await expect(held).not.toBeChecked();
  await expect(held).toBeFocused();
  // one that was only added goes, and its checkbox with it
  await added.focus();
  await added.press('Space');
  await expect(added).toHaveCount(0);
  await expect(page.getByLabel('New time: start (your time)')).toBeFocused();
});

test('availability: a time that is past is named before it is added and before it is confirmed, and is not refused', async ({
  page,
}) => {
  const cs = new CredentialStub();
  cs.technicians = [technician(1, { status: 'ACTIVE' })];
  await enter(page, cs, workbench(1));
  const form = panel(page, 'availability');
  const warning = form.getByTestId('availability-past');
  const add = form.getByRole('button', { name: 'Add the time to the list' });
  await expect(warning).toBeEmpty();
  await typeTime(page, '2090-01-02T09:00', '2090-01-02T17:00');
  await expect(warning).toBeEmpty();
  await typeTime(page, '2020-01-02T09:00', '2090-01-02T17:00');
  await expect(warning).toHaveText('The start of this time is in the past.');
  await typeTime(page, '2020-01-02T09:00', '2020-01-02T17:00');
  await expect(warning).toHaveText('This time is already over.');
  await expectAccessible(page, 'a time that is over');
  await add.click();
  await expect(warning).toBeEmpty();
  await expect(
    form.getByRole('checkbox', { name: /Jan 2, 2020, 9:00 AM.* \(already over\)/ }),
  ).toBeChecked();
  await typeTime(page, '2090-01-02T09:00', '2090-01-02T17:00');
  await add.click();
  await pickReason(page);
  await form.getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId('availability-statement')).toContainText(
    'Already over: Jan 2, 2020, 9:00 AM CST to Jan 2, 2020, 5:00 PM CST. The list then has 2.',
  );
  await form.getByRole('button', { name: /^Confirm: / }).click();
  await done(page).toContainText('times are changed');
  expect(cs.availability.get(technicianId(1))).toHaveLength(2);
  expect(cs.violations).toEqual([]);
});

test('availability: a time is not judged while it is being typed', async ({ page }) => {
  const cs = new CredentialStub();
  cs.technicians = [technician(1, { status: 'ACTIVE' })];
  await enter(page, cs, workbench(1));
  const warning = panel(page, 'availability').getByTestId('availability-past');
  await typeTime(page, '2090-01-02T09:00', '2091-01-02T17:00');
  const said = await watchText(warning);
  // the year of the start is typed again, key by key: the field gives 0002, 0020, 0208 and 2089
  const start = page.getByLabel('New time: start (your time)');
  await start.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.type('208');
  await expect(start).toHaveValue('0208-01-02T09:00');
  await page.keyboard.type('9');
  await expect(start).toHaveValue('2089-01-02T09:00');
  await start.blur();
  expect(await said()).toEqual([]);
  // a time that is past is still said once the field is left
  await start.fill('2020-01-02T09:00');
  expect(await said()).toEqual([]);
  await start.blur();
  await expect(warning).toHaveText('The start of this time is in the past.');
  // coming back and leaving again changes nothing, so nothing is said again
  await start.focus();
  await start.blur();
  expect(await said()).toEqual(['The start of this time is in the past.']);
});

test('availability: a warning that is gone while the time is typed again does not come back before the field is left', async ({
  page,
}) => {
  const cs = new CredentialStub();
  cs.technicians = [technician(1, { status: 'ACTIVE' })];
  await enter(page, cs, workbench(1));
  const warning = panel(page, 'availability').getByTestId('availability-past');
  // the start is past; the month of the end, 01, is typed again as 01: "0" first, then the same date
  await typeTime(page, '2020-01-02T09:00', '2090-01-02T17:00');
  await expect(warning).toHaveText('The start of this time is in the past.');
  const said = await watchText(warning);
  const end = page.getByLabel('New time: end (your time)');
  await end.focus();
  await end.fill('2090-10-02T17:00');
  await expect(warning).toBeEmpty();
  await end.fill('2090-01-02T17:00');
  await expect(end).toHaveValue('2090-01-02T17:00');
  await expect(warning).toBeEmpty();
  expect(await said()).toEqual([]);
  await end.blur();
  await expect(warning).toHaveText('The start of this time is in the past.');
  expect(await said()).toEqual(['The start of this time is in the past.']);
});

test('availability: a time is not judged when the window loses the focus and the field keeps it', async ({
  page,
}) => {
  const cs = new CredentialStub();
  cs.technicians = [technician(1, { status: 'ACTIVE' })];
  await enter(page, cs, workbench(1));
  const warning = panel(page, 'availability').getByTestId('availability-past');
  await page.getByLabel('New time: start (your time)').fill('2020-01-02T09:00');
  const end = page.getByLabel('New time: end (your time)');
  await end.fill('2090-01-02T17:00');
  await expect(end).toBeFocused();
  // what a browser does when the person goes to another window: the field is told that the focus is
  // gone and is still the active element. The test browser never loses its window, so it is sent here
  const leaveWindow = (): Promise<void> =>
    end.evaluate((el) => {
      el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
  await leaveWindow();
  // the page has drawn whatever the event changed
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done))));
  await expect(end).toBeFocused();
  await expect(warning).toBeEmpty();
  await end.blur();
  await expect(warning).toHaveText('The start of this time is in the past.');
});

test('availability: a time that ends while the page is open is named, once, and again at the confirmation', async ({
  page,
}) => {
  const cs = new CredentialStub();
  cs.technicians = [technician(1, { status: 'ACTIVE' })];
  const at = (time: string): Date => new Date(`2090-01-02T${time}:00Z`);
  await page.clock.install({ time: at('15:00') });
  await enter(page, cs, workbench(1));
  const form = panel(page, 'availability');
  const warning = form.getByTestId('availability-past');
  await typeTime(page, '2090-01-02T09:30', '2090-01-02T09:40');
  await expect(warning).toBeEmpty();
  const said = await watchText(warning);
  // the page stays open: the text follows the clock, and is written only when it changes
  await page.clock.setSystemTime(at('15:35'));
  await page.clock.runFor(120_000);
  await expect(warning).toHaveText('The start of this time is in the past.');
  await page.clock.setSystemTime(at('15:45'));
  await page.clock.runFor(120_000);
  await expect(warning).toHaveText('This time is already over.');
  expect(await said()).toEqual([
    'The start of this time is in the past.',
    'This time is already over.',
  ]);

  // the clock moves and no timer has run yet: the press itself reads the clock
  await typeTime(page, '2090-01-02T10:00', '2090-01-02T10:10');
  await form.getByRole('button', { name: 'Add the time to the list' }).click();
  await page.clock.pauseAt(at('15:59'));
  await expect(form.getByRole('checkbox', { name: /10:10 AM CST$/ })).toBeChecked();
  await pickReason(page);
  await page.clock.setSystemTime(at('18:00'));
  await form.getByRole('button', { name: 'Review and confirm' }).click();
  await expect(page.getByTestId('availability-statement')).toContainText(
    'Already over: Jan 2, 2090, 10:00 AM CST to Jan 2, 2090, 10:10 AM CST.',
  );
});

test('availability: a staff member of the same company is refused in words, and nothing changes', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED);
  const cs = new CredentialStub();
  cs.technicians = [technician(1, { status: 'ACTIVE' })];
  cs.availability.set(technicianId(1), [stubWindow(28)]);
  cs.sameCompany = true;
  await enter(page, cs, workbench(1));
  await panel(page, 'availability').getByRole('checkbox').uncheck();
  await pickReason(page);
  await confirm(page, 'availability');
  await expect(refusal(page)).toHaveAttribute('data-refusal', 'self_approval');
  expect(cs.availability.get(technicianId(1))).toEqual([stubWindow(28)]);
  // what was changed stays on the screen
  await expect(panel(page, 'availability').getByRole('checkbox')).not.toBeChecked();
});

test('availability: without the key the times are shown and cannot be changed', async ({
  page,
}) => {
  const cs = new CredentialStub();
  cs.technicians = [technician(1, { status: 'ACTIVE' })];
  cs.availability.set(technicianId(1), [stubWindow(28)]);
  const me = structuredClone(ONBOARDING_ME) as { body: { data: { permissions: string[] } } };
  me.body.data.permissions = me.body.data.permissions.filter(
    (key) => key !== 'technician.availability.override',
  );
  await enter(page, cs, workbench(1), me as unknown as MeAnswer);
  await expect(page.getByTestId('availability-now')).toContainText('Dec 28, 2026, 9:00 AM CST');
  await expect(panel(page, 'availability')).toHaveCount(0);
});

test('availability: an old sign-in, if the server asks for a new one, keeps what was changed', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED);
  // the server asks for no recent sign-in here today; if it does, the screen shows it like the others
  const cs = new CredentialStub();
  cs.technicians = [technician(1, { status: 'ACTIVE' })];
  cs.availability.set(technicianId(1), [stubWindow(28)]);
  const stubs = await enter(page, cs, workbench(1));
  let old = true;
  stubs.handler = (request) =>
    old && request.method === 'POST' && request.path.endsWith('/availability')
      ? {
          status: 401,
          body: {
            error: {
              code: 'AUTH_RECENT_SIGN_IN_REQUIRED',
              message: 'x',
              retryable: false,
              details: {},
            },
          },
        }
      : cs.handler(request);
  await panel(page, 'availability').getByRole('checkbox').uncheck();
  await pickReason(page);
  await confirm(page, 'availability');
  await expect(page.locator('[data-state="recent_sign_in_required"]')).toBeVisible();
  expect(cs.availability.get(technicianId(1))).toHaveLength(1);
  old = false;
  await signInWithEmailCode(page);
  await expect(panel(page, 'availability').getByRole('checkbox')).not.toBeChecked();
  await confirm(page, 'availability');
  await expect(page.getByTestId('availability-none')).toBeVisible();
  expect(cs.availability.get(technicianId(1))).toEqual([]);
});

test('the case link: opened once, then the working case is the link', async ({ page }) => {
  expectConsoleErrors(REFUSED);
  const cs = new CredentialStub();
  cs.technicians = [technician(1)];
  await enter(page, cs, workbench(1));
  await confirm(page, 'open-case');
  await expect(page.getByTestId('case-linked')).toHaveAttribute('data-how', 'opened');
  await expect(page.getByTestId('case-link')).toHaveAttribute('href', `/ops/cases/${caseId(1)}`);
  await page.reload();
  await expect(page.getByTestId('technician-status')).toBeVisible();
  await confirm(page, 'open-case');
  await expect(page.getByTestId('case-linked')).toHaveAttribute('data-how', 'existing');
  await expect(refusal(page)).toHaveCount(0);
  await page.goto(COMPANY);
  await confirm(page, 'open-case');
  await expect(page.getByTestId('case-linked')).toHaveAttribute('data-how', 'opened');
  expect(cs.cases.map((c) => c.subject_type)).toEqual(['TECHNICIAN', 'CONTRACTOR']);
  expect(cs.violations).toEqual([]);
});

test('a company’s page: its technicians in every status, paged, its block, and an unknown company', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED);
  const cs = new CredentialStub();
  cs.pageSize = 2;
  cs.technicians = [
    technician(1, { status: 'ACTIVE' }),
    technician(2, { status: 'SUSPENDED' }),
    technician(3, { status: 'INVITED', profile_started_at: null }),
  ];
  cs.blocks = [staffBlock(1, { subject: { type: 'contractor', id: contractorId(1) } })];
  await enter(page, cs, QUEUE);
  await page.getByLabel('Company reference').fill(contractorId(1));
  await page.getByTestId('open-company-by-id').click();
  const rows = page.locator('[data-section="company-technicians"] tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Profile started Nov 2, 2026 00000501');
  await expect(rows.nth(1)).toContainText('Suspended');
  // the company by its legal name, its code behind it; the tab, and so the history, keeps the code
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('FIXTURE COMPANY ONE');
  await expect(page.locator('.page-head .ref')).toHaveText('00000601');
  await expect(page).toHaveTitle(/^Company 00000601/);
  await page.getByRole('button', { name: 'Show more' }).click();
  await expect(rows).toHaveCount(3);
  // nobody has this place: its day is said of the place
  await expect(rows.nth(2)).toContainText('Open place, made Nov 3, 2026 00000503');
  await expect(page.getByTestId('blocks-company')).toContainText('Placed by staff');
  await page.goto(`/ops/credentials/companies/${contractorId(9)}`);
  await expect(page.locator('[data-refusal="contractor_not_found"]')).toBeVisible();
  await page.goto('/ops/credentials/companies/not-an-id');
  await expect(page.getByTestId('not-found')).toHaveText('That is not a company reference.');
  expect(cs.requestsTo(/not-an-id/)).toHaveLength(0);
});

test('an account that may not read the company still gets its page, which says so (G-OPSW-007-7)', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED);
  const cs = new CredentialStub();
  cs.companyReadAllowed = false;
  cs.technicians = [technician(1, { status: 'ACTIVE' })];
  await enter(page, cs, COMPANY);
  await expect(page.getByTestId('company-not-permitted')).toContainText('its name is not shown');
  await expect(page.getByText('FIXTURE COMPANY ONE')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Company 00000601');
  await expect(page.locator('[data-section="company-technicians"] tbody tr')).toHaveCount(1);
  await expect(refusal(page)).toHaveCount(0);
  await expectAccessible(page, 'a company this account may not read');
  await confirm(page, 'open-case');
  await expect(page.getByTestId('case-linked')).toHaveAttribute('data-how', 'opened');
  // an unknown company still closes the page. The stub names it; the real server refuses it as not permitted
  await page.goto(`/ops/credentials/companies/${contractorId(9)}`);
  await expect(page.locator('[data-refusal="contractor_not_found"]')).toBeVisible();
  // the same account that may read it again sees the name
  cs.companyReadAllowed = true;
  await page.goto(COMPANY);
  await expect(page.getByTestId('company-name')).toHaveText('FIXTURE COMPANY ONE');
  expect(cs.violations).toEqual([]);
});

test('without the company key the company is never asked for, and the page says its record is hidden (G-OPSW-007-7)', async ({
  page,
}) => {
  const me = structuredClone(ONBOARDING_ME) as { body: { data: { permissions: string[] } } };
  me.body.data.permissions = me.body.data.permissions.filter((key) => key !== 'contractor.read');
  const cs = new CredentialStub();
  await enter(page, cs, COMPANY, me as unknown as MeAnswer);
  await expect(page.getByTestId('company-not-permitted')).toContainText('its name is not shown');
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled();
  // nor for the names behind the lists: the queue and the technician show the company's code
  cs.technicians = [technician(1, { status: 'REVIEW' })];
  await page.goto(QUEUE);
  await expect(page.getByRole('link', { name: 'Open company 00000601' })).toBeVisible();
  await page.getByRole('link', { name: /^Profile started .+ 00000501$/ }).click();
  await expect(page.getByTestId('technician-status')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open company 00000601' })).toBeVisible();
  expect(cs.requestsTo(/\/contractors\/[0-9a-f-]+$/)).toHaveLength(0);
});

test('the queue and the technician name the company; a name that cannot be read leaves the code and refuses nothing', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED);
  const long = 'FIXTURECOMPANYWITHONEVERYLONGWORDINITSLEGALNAMEANDNOSPACE AND SONS OF THE LAKE LLC';
  const cs = new CredentialStub();
  cs.companies = [{ id: contractorId(1), legal_name: long, version: 1 }];
  cs.technicians = [
    // the company of the first row is not there to be read
    technician(1, { contractor_id: contractorId(2), status: 'REVIEW' }),
    technician(2, { status: 'REVIEW' }),
    technician(3, { status: 'REVIEW' }),
  ];
  await enter(page, cs, QUEUE);
  const rows = page.locator('[data-section="credential-queue"] tbody tr');
  await expect(rows.nth(1)).toContainText(`${long} 00000601`);
  await expect(rows.nth(2)).toContainText(`${long} 00000601`);
  await expect(rows.nth(0).getByRole('link', { name: 'Open company 00000602' })).toBeVisible();
  await expect(refusal(page)).toHaveCount(0);
  // one read for one company, however many of its technicians are listed
  expect(cs.requestsTo(new RegExp(`/contractors/${contractorId(1)}$`))).toHaveLength(1);
  await expectAccessible(page, 'the queue with company names');
  await expectLargeTextFits(page);

  await page.getByRole('link', { name: 'Profile started Nov 3, 2026 00000502' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Profile started Nov 3, 2026');
  await expect(page).toHaveTitle(/^Technician 00000502/);
  await page.getByRole('link', { name: `${long} 00000601` }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(long);
  await expect(page).toHaveTitle(/^Company 00000601/);
  await expectLargeTextFits(page);
  expect(cs.violations).toEqual([]);
});
