import { type Locator, type Page, expect } from '@playwright/test';

import {
  ACCESS_ME,
  ADMIN_B,
  AGENT,
  AccessStub,
  NO_ACCESS_ME,
  PERSON,
  PERSON_EMAIL,
  PERSON_PHONE,
  READ_ONLY_ACCESS_ME,
  SUSPENDED,
  meAs,
} from '../access-stub';
import {
  type MeAnswer,
  type Stubs,
  axe,
  expectConsoleErrors,
  signInWithEmailCode,
  signOut,
  stub,
  test,
  openAll,
  openPanel,
} from '../fixtures';
import { ME_ID } from '../geography-stub';

/**
 * The access screens in a real browser (FIX-MGMT-012 D-9): sign in, find and list accounts by
 * identifier, status and roles only; give and take a role, only from the roles the server lists
 * (AC-3); a staff role proposed by one administrator and approved by another (OD-W8-04 B); suspend,
 * reinstate and close at the version read; the recorded reveal; every command a power action whose
 * refusal is answered with the sign-in in place (AC-2); offline and the gates. The API is a stateful,
 * real-shaped stub that checks the bearer, the keys and the closed body fields; each test asserts
 * what the server received. Rule R-1: stubs only.
 */

const REFUSED_STATUS = /Failed to load resource/;
/** What the server did is done; its answer is not told. */
const NO_ANSWER = {
  status: 503,
  body: { error: { code: 'DATABASE_COMMIT_UNKNOWN', message: 'x', retryable: true } },
};

async function enter(
  page: Page,
  as: AccessStub,
  path = '/manage/access',
  me: MeAnswer = ACCESS_ME,
): Promise<Stubs> {
  const stubs = await stub(page, me);
  stubs.handler = as.handler;
  await page.goto(path);
  await signInWithEmailCode(page);
  return stubs;
}

const account = (id: string): string => `/manage/access/${id}`;

async function openAccount(page: Page, id: string): Promise<void> {
  await expect(
    page.getByRole('heading', { level: 1, name: `Account ${id.slice(0, 8)}` }),
  ).toBeVisible();
  await expect(page.locator('.page-head code')).toHaveText(id);
  await expect(page.getByTestId('account-status')).toBeVisible();
  await openAll(page);
}

/** Signs out and in again as another staff member (the stub's actor and the server's list). */
async function switchPerson(
  page: Page,
  as: AccessStub,
  stubs: Stubs,
  userId: string,
  path: string,
): Promise<void> {
  as.actor = userId;
  stubs.me = meAs(userId);
  await signOut(page);
  await page.goto(path);
  await signInWithEmailCode(page);
}

const panel = (page: Page, id: string): Locator => page.locator(`[data-action="${id}"]`);
const commands = (as: AccessStub) =>
  as.requests.filter((r) => r.method === 'POST' && r.key !== undefined);

async function review(page: Page, id: string, reason: string): Promise<Locator> {
  await openPanel(page, id);
  await page.locator(`#${id}-reason`).fill(reason);
  await panel(page, id).getByRole('button', { name: 'Review and confirm' }).click();
  const statement = page.getByTestId(`${id}-statement`);
  await expect(statement).toBeVisible();
  return statement;
}

async function confirm(page: Page, id: string): Promise<void> {
  await panel(page, id)
    .getByRole('button', { name: /^Confirm: / })
    .click();
}

const roleOptions = (page: Page, userId: string) =>
  page
    .locator(`#assign-${userId}-role option`)
    .evaluateAll((options) => options.map((o) => (o as HTMLOptionElement).value));

test.describe('the access screens (FIX-MGMT-012)', () => {
  test('lists, filters and finds accounts by identifier, status and roles only; the address only in a body; axe', async ({
    page,
  }) => {
    const as = new AccessStub();
    as.pageSize = 3;
    await enter(page, as);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Accounts and access' }),
    ).toBeVisible();
    await openAll(page);
    await expect(page.getByTestId('identifiers-only')).toBeVisible();
    const list = page.getByTestId('user-list');
    await expect(list.locator('[data-user]')).toHaveCount(3);
    await list.getByRole('button', { name: 'Show more accounts' }).click();
    await expect(list.locator('[data-user]')).toHaveCount(5);
    await expect(page.getByText(PERSON_EMAIL)).toHaveCount(0);
    await axe(page);

    await page.getByLabel('Status').selectOption('SUSPENDED');
    await expect(list.locator('[data-user]')).toHaveCount(1);
    await expect(list.locator(`[data-user="${SUSPENDED}"]`)).toContainText('suspended');
    await page.getByLabel('Status').selectOption('');
    await page.getByLabel('Holding the role').selectOption('ops_agent');
    await expect(list.locator('[data-user]')).toHaveCount(1);
    await expect(list.locator(`[data-user="${AGENT}"]`)).toContainText('Ops agent');

    await page.getByLabel('Email address').fill(PERSON_EMAIL);
    await page.getByRole('button', { name: 'Find', exact: true }).click();
    const found = page.getByRole('list', { name: 'Accounts with this exact address' });
    await expect(found.locator(`[data-user="${PERSON}"]`)).toBeVisible();
    const lookup = as.requestsTo(/user-lookups\/email/);
    expect(lookup.map((r) => r.body)).toEqual([{ email: PERSON_EMAIL }]);
    await expect(page.getByTestId('no-account-help')).toHaveCount(0);

    // an administrator who wants to add a colleague: the steps, and what no match means
    const steps = page.getByTestId('add-colleague');
    await expect(steps.getByRole('listitem')).toHaveCount(4);
    await expect(steps).toContainText('Propose giving a staff role');
    // the search may not know the sign-in email, so the steps do not promise that it does
    await expect(steps).not.toContainText('Find their account here by the work email');
    await axe(page);
    await page.getByLabel('Email address').fill('nobody@example.test');
    await page.getByRole('button', { name: 'Find', exact: true }).click();
    await expect(page.getByTestId('no-users')).toHaveText('No account found with this email.');
    const wayOn = page.getByTestId('no-account-help');
    await expect(wayOn).toContainText('The person can still have an account');
    await expect(wayOn).not.toContainText('no Fixora account yet');
    await expect(wayOn.getByRole('listitem')).toHaveCount(3);
    await axe(page);
    await expect(wayOn).toContainText('choose “Any status” and “Any role or none”');
    await expect(
      page.getByText('Only an address that the person saved and that is verified'),
    ).toBeVisible();
    // the way it names, filters first: the list starts each account with the first eight characters, and the
    // account's page shows the whole number to compare
    await page.getByLabel('Holding the role').selectOption('');
    await list.getByRole('button', { name: 'Show more accounts' }).click();
    const row = list.locator(`[data-user="${PERSON}"]`).getByRole('link');
    await expect(row).toHaveText(`Account ${PERSON.slice(0, 8)}`);
    await row.click();
    await openAccount(page, PERSON);
    expect(as.requests.filter((r) => r.path.includes('example'))).toEqual([]);
    expect(as.violations).toEqual([]);
  });

  test('gives and takes a role directly, offering only the roles the server lists (AC-1, AC-3); axe', async ({
    page,
  }) => {
    const as = new AccessStub();
    await enter(page, as, account(PERSON));
    await openAccount(page, PERSON);
    // the catalog less the organization role and the platform role already held
    expect(await roleOptions(page, PERSON)).toEqual(['', 'ops_agent', 'platform_admin']);
    await axe(page);

    const homeowner = as.active(PERSON).find((a) => a.role_key === 'homeowner');
    const revokeId = `revoke-${homeowner?.id ?? ''}`;
    const taken = await review(page, revokeId, 'Asked by the person');
    await expect(taken).toContainText('takes homeowner');
    await expect(taken).toContainText('sign-in from the last 15 minutes');
    await confirm(page, revokeId);
    await expect(page.getByTestId('outcome')).toContainText('The role was taken away');
    // the screen is read again: homeowner can be given back now
    await expect
      .poll(() => roleOptions(page, PERSON))
      .toEqual(['', 'homeowner', 'ops_agent', 'platform_admin']);

    await page.locator(`#assign-${PERSON}-role`).selectOption('homeowner');
    const given = await review(page, `assign-${PERSON}`, 'Restored after review');
    await expect(given).toContainText('gives homeowner');
    await expect(given.getByTestId(`assign-${PERSON}-reason-text`)).toHaveText(
      'Restored after review',
    );
    await confirm(page, `assign-${PERSON}`);
    await expect(page.getByTestId('outcome')).toContainText('The role was given');
    expect(commands(as).map((r) => [r.path, r.body])).toEqual([
      [
        `/api/v1/manage/role-assignments/${homeowner?.id ?? ''}/revoke`,
        { reason: 'Asked by the person' },
      ],
      [
        `/api/v1/manage/users/${PERSON}/role-assignments`,
        { role_key: 'homeowner', scope: { type: 'platform' }, reason: 'Restored after review' },
      ],
    ]);
    await expect(page.getByTestId('history')).toContainText('Homeowner');
    expect(as.violations).toEqual([]);
  });

  test('a role whose answer was lost and that was taken away since: confirming again gives it, and the account holds it', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    expectConsoleErrors(REFUSED_STATUS);
    const as = new AccessStub();
    const stubs = await enter(page, as, account(AGENT));
    let lost = true;
    stubs.handler = (request) => {
      const answer = as.handler(request);
      return lost && request.path.endsWith(`${AGENT}/role-assignments`) ? NO_ANSWER : answer;
    };
    await openAccount(page, AGENT);
    const id = `assign-${AGENT}`;
    await page.locator(`#${id}-role`).selectOption('homeowner');
    await review(page, id, 'Asked by the person');
    await confirm(page, id);
    // the page was read again by itself: the role is held
    await expect(page.getByTestId('history')).toContainText('Homeowner', { timeout: 30_000 });
    lost = false;
    const given = as.active(AGENT).find((a) => a.role_key === 'homeowner');
    if (given === undefined) throw new Error('the role was not given');
    given.revoked_at = new Date().toISOString();
    await page.getByRole('button', { name: /^Refresh/ }).click();
    await expect.poll(() => roleOptions(page, AGENT)).toContain('homeowner');
    await page.locator(`#${id}-role`).selectOption('homeowner');
    await review(page, id, 'Asked by the person');
    await confirm(page, id);
    await expect(page.getByTestId('outcome')).toContainText('The role was given');
    expect(as.active(AGENT).map((a) => a.role_key)).toEqual(['ops_agent', 'homeowner']);
    expect(as.violations).toEqual([]);
  });

  test('a lost answer and then an old sign-in: the sign-in opens in place, and the role can be given after it', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    expectConsoleErrors(REFUSED_STATUS);
    const as = new AccessStub();
    const stubs = await enter(page, as, account(AGENT));
    let lost = true;
    // the request never reached the server, so the role is not held
    stubs.handler = (request) =>
      lost && request.path.endsWith(`${AGENT}/role-assignments`) ? NO_ANSWER : as.handler(request);
    await openAccount(page, AGENT);
    const id = `assign-${AGENT}`;
    await page.locator(`#${id}-role`).selectOption('homeowner');
    await review(page, id, 'Asked by the person');
    await confirm(page, id);
    await expect(page.locator('[data-refusal="unavailable"]')).toBeVisible({ timeout: 30_000 });
    lost = false;
    as.recentSignIn = false;
    await panel(page, id).getByRole('button', { name: 'Review and confirm' }).click();
    await confirm(page, id);
    await expect(page.getByLabel('Work email')).toBeVisible();
    as.recentSignIn = true;
    await signInWithEmailCode(page);
    await openAccount(page, AGENT);
    await expect(page.locator(`#${id}-reason`)).toHaveValue('Asked by the person');
    await page.locator(`#${id}-role`).selectOption('homeowner');
    await panel(page, id).getByRole('button', { name: 'Review and confirm' }).click();
    await confirm(page, id);
    await expect(page.getByTestId('outcome')).toContainText('The role was given');
    expect(as.active(AGENT).map((a) => a.role_key)).toEqual(['ops_agent', 'homeowner']);
    expect(as.violations).toEqual([]);
  });

  test('a role taken away while the same press was tried again is not given again, and the page does not say it was given', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const as = new AccessStub();
    const stubs = await enter(page, as, account(AGENT));
    let first = true;
    stubs.handler = (request) => {
      const answer = as.handler(request);
      if (!first || !request.path.endsWith(`${AGENT}/role-assignments`)) return answer;
      first = false;
      const given = as.active(AGENT).find((a) => a.role_key === 'homeowner');
      if (given !== undefined) given.revoked_at = new Date().toISOString();
      return NO_ANSWER;
    };
    await openAccount(page, AGENT);
    const id = `assign-${AGENT}`;
    await page.locator(`#${id}-role`).selectOption('homeowner');
    await review(page, id, 'Asked by the person');
    await confirm(page, id);
    const outcome = page.getByTestId('outcome');
    await expect(outcome).toContainText('go by what it shows', { timeout: 30_000 });
    await expect(outcome).not.toContainText('was given');
    expect(as.active(AGENT).map((a) => a.role_key)).toEqual(['ops_agent']);
    const sent = commands(as);
    expect(sent.length).toBeGreaterThan(1);
    expect(new Set(sent.map((r) => r.key)).size).toBe(1);
    await axe(page);
    expect(as.violations).toEqual([]);
  });

  test('a staff role is proposed by one administrator and approved by another; the proposer cannot approve (OD-W8-04 B)', async ({
    page,
  }) => {
    const as = new AccessStub();
    const stubs = await enter(page, as, account(PERSON));
    await openAccount(page, PERSON);
    await page.locator(`#assign-${PERSON}-role`).selectOption('ops_agent');
    const proposed = await review(page, `assign-${PERSON}`, 'New operations hire');
    await expect(proposed).toContainText('proposes giving ops_agent');
    await expect(proposed).toContainText('nothing changes until another administrator');
    await confirm(page, `assign-${PERSON}`);
    await expect(page.getByTestId('outcome')).toContainText('The change was proposed');
    await expect(page.getByTestId('pending')).toContainText('Give Ops agent');
    expect(as.active(PERSON).map((a) => a.role_key)).toEqual(['homeowner']);
    const request = as.proposals[0]?.id ?? '';

    await page.getByRole('link', { name: 'All accounts' }).click();
    const waiting = page.locator(`[data-request="${request}"]`);
    await expect(waiting).toContainText('Proposed by');
    await expect(waiting).toContainText('you');
    await expect(page.getByTestId(`approve-${request}-not-offered`)).toBeVisible();
    await expect(panel(page, `approve-${request}`)).toHaveCount(0);
    await expect(panel(page, `decline-${request}`)).toHaveCount(1);
    // the shared confirmation (FIX-MGMT-014 D-1): a decline records its reason and is no power action
    const declined = await review(page, `decline-${request}`, 'Not needed');
    await expect(declined.getByTestId(`decline-${request}-facts-reason`)).toHaveText('Not needed');
    await expect(declined.locator('[data-fact="power"]')).toHaveCount(0);
    await panel(page, `decline-${request}`).getByRole('button', { name: 'Go back' }).click();
    await axe(page);

    await switchPerson(page, as, stubs, ADMIN_B, '/manage/access');
    const approved = await review(page, `approve-${request}`, 'Hire confirmed');
    await expect(approved).toContainText(`giving ops_agent to the account ${PERSON}`);
    await confirm(page, `approve-${request}`);
    await expect(page.getByTestId('outcome')).toContainText('approved and applied');
    expect(
      as
        .active(PERSON)
        .map((a) => a.role_key)
        .sort(),
    ).toEqual(['homeowner', 'ops_agent']);
    expect(as.proposals[0]).toMatchObject({
      status: 'APPROVED',
      proposed_by: ME_ID,
      decided_by: ADMIN_B,
    });
    await expect(page.locator(`[data-request="${request}"]`)).toHaveCount(0);
    expect(as.violations).toEqual([]);
  });

  test('suspends, reinstates and closes at the version read; a change made elsewhere reads again (AC-1)', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const as = new AccessStub();
    await enter(page, as, account(PERSON));
    await openAccount(page, PERSON);
    await expect(panel(page, `reinstate-${PERSON}`)).toHaveCount(0);
    const suspend = await review(page, `suspend-${PERSON}`, 'Abuse report');
    await expect(suspend).toContainText('becomes suspended');
    await confirm(page, `suspend-${PERSON}`);
    await expect(page.getByTestId('outcome')).toContainText('The account was suspended');
    await expect(page.getByTestId('account-status')).toHaveText('suspended');
    await expect(panel(page, `suspend-${PERSON}`)).toHaveCount(0);

    // someone else reinstates it meanwhile: the screen's version is old
    const person = as.user(PERSON);
    if (person !== undefined) {
      person.status = 'ACTIVE';
      person.version += 1;
    }
    await review(page, `reinstate-${PERSON}`, 'Resolved');
    await confirm(page, `reinstate-${PERSON}`);
    await expect(page.locator('[data-refusal="conflict"]')).toBeVisible();
    await expect(page.getByTestId('account-status')).toHaveText('active');

    const close = await review(page, `close-${PERSON}`, 'Asked by the person');
    await expect(close).toContainText('closed for good');
    await expect(close).toContainText('opens a request to delete');
    await expect(close).toContainText('platform and market role assignments stay on record');
    await confirm(page, `close-${PERSON}`);
    await expect(page.getByTestId('outcome')).toContainText('The account was closed');
    await expect(page.getByTestId('account-status')).toHaveText('closed');
    // a platform role stays on record after closure and can still be taken away; nothing is given
    await expect(page.locator('[data-assignment="homeowner"]')).toBeVisible();
    const kept = as.active(PERSON).find((a) => a.role_key === 'homeowner');
    await expect(panel(page, `revoke-${kept?.id ?? ''}`)).toBeVisible();
    await expect(panel(page, `assign-${PERSON}`)).toHaveCount(0);
    expect(commands(as).map((r) => [r.path, r.body])).toEqual([
      [`/api/v1/manage/users/${PERSON}/suspend`, { expected_version: 2, reason: 'Abuse report' }],
      [`/api/v1/manage/users/${PERSON}/reinstate`, { expected_version: 3, reason: 'Resolved' }],
      [
        `/api/v1/manage/users/${PERSON}/close`,
        { expected_version: 4, reason: 'Asked by the person' },
      ],
    ]);
    expect(as.violations).toEqual([]);
  });

  test('each power action without a recent sign-in opens the sign-in in place, keeps the reason, and sends the same request after (AC-2)', async ({
    page,
  }) => {
    expectConsoleErrors(REFUSED_STATUS);
    const as = new AccessStub();
    as.recentSignIn = false;
    await enter(page, as, account(SUSPENDED));
    await openAccount(page, SUSPENDED);
    await review(page, `reinstate-${SUSPENDED}`, 'Appeal upheld');
    await confirm(page, `reinstate-${SUSPENDED}`);
    await expect(page.getByLabel('Work email')).toBeVisible();
    as.recentSignIn = true;
    await signInWithEmailCode(page);
    await openAccount(page, SUSPENDED);
    await expect(page.locator(`#reinstate-${SUSPENDED}-reason`)).toHaveValue('Appeal upheld');
    await panel(page, `reinstate-${SUSPENDED}`)
      .getByRole('button', { name: 'Review and confirm' })
      .click();
    await confirm(page, `reinstate-${SUSPENDED}`);
    await expect(page.getByTestId('outcome')).toContainText('The account was reinstated');
    const [first, second] = commands(as);
    expect(second?.body).toEqual({ expected_version: 4, reason: 'Appeal upheld' });
    expect(second?.key).toBe(first?.key);
    expect(as.user(SUSPENDED)?.status).toBe('ACTIVE');

    // the reveal, a power action read: refused once, sent once, then again after the sign-in
    as.recentSignIn = false;
    await review(page, `reveal-${SUSPENDED}`, 'Appeal contact');
    await confirm(page, `reveal-${SUSPENDED}`);
    await expect(page.getByLabel('Work email')).toBeVisible();
    expect(as.requestsTo(/contact-details\/reveal/)).toHaveLength(1);
    as.recentSignIn = true;
    await signInWithEmailCode(page);
    await openAccount(page, SUSPENDED);
    await expect(page.locator(`#reveal-${SUSPENDED}-reason`)).toHaveValue('Appeal contact');
    await panel(page, `reveal-${SUSPENDED}`)
      .getByRole('button', { name: 'Review and confirm' })
      .click();
    await confirm(page, `reveal-${SUSPENDED}`);
    await expect(page.getByTestId('outcome')).toContainText('Contact addresses');
    expect(as.requestsTo(/contact-details\/reveal/)).toHaveLength(2);
    expect(as.violations).toEqual([]);
  });

  test('the reveal is a power action with a reason; the addresses are shown once and the request has no key', async ({
    page,
  }) => {
    const as = new AccessStub();
    await enter(page, as, account(PERSON));
    await openAccount(page, PERSON);
    await expect(page.getByText(PERSON_EMAIL)).toHaveCount(0);
    const statement = await review(page, `reveal-${PERSON}`, 'Case follow-up');
    await expect(statement).toContainText('recorded with your name and the reason');
    await confirm(page, `reveal-${PERSON}`);
    const shown = page.getByTestId('revealed');
    await expect(shown).toContainText(PERSON_EMAIL);
    await expect(shown).toContainText(PERSON_PHONE);
    const reveal = as.requestsTo(/contact-details\/reveal/);
    expect(reveal.map((r) => [r.key, r.body])).toEqual([[undefined, { reason: 'Case follow-up' }]]);
    expect(as.violations).toEqual([]);
  });

  test('offline: no command is offered; back online the account is read again', async ({
    page,
    context,
  }) => {
    expectConsoleErrors(/ERR_INTERNET_DISCONNECTED/);
    const as = new AccessStub();
    await enter(page, as, account(PERSON));
    await openAccount(page, PERSON);
    await expect(page.locator('[data-action]').first()).toBeVisible();
    await context.setOffline(true);
    await expect(page.getByTestId('offline')).toBeVisible();
    await expect(page.locator('[data-action]')).toHaveCount(0);
    const reads = as.requestsTo(new RegExp(`^GET /api/v1/manage/users/${PERSON}$`)).length;
    await context.setOffline(false);
    await expect(page.locator('[data-action]').first()).toBeVisible();
    await expect
      .poll(() => as.requestsTo(new RegExp(`^GET /api/v1/manage/users/${PERSON}$`)).length)
      .toBeGreaterThan(reads);
  });

  test('gates: a reader sees accounts and no command; a person without user.read sees the refusal and no read is sent', async ({
    page,
  }) => {
    const as = new AccessStub();
    await enter(page, as, account(PERSON), READ_ONLY_ACCESS_ME);
    await openAccount(page, PERSON);
    await expect(page.locator('[data-action]')).toHaveCount(0);
    expect(as.requestsTo(/roles|role-assignments|role-change-requests/)).toEqual([]);

    const other = new AccessStub();
    await enter(page, other, '/manage/access', NO_ACCESS_ME);
    await expect(
      page.getByRole('heading', { name: 'You do not have access to this page' }),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Accounts and access' })).toHaveCount(0);
    expect(other.requests).toEqual([]);
  });
});
