import type { BrowserContext, Page, Response } from '@playwright/test';

import {
  API_ORIGIN,
  CONTRACTOR_ORIGIN,
  TECHNICIAN_WEB_ORIGIN,
  type Company,
  type TestPrincipal,
  activateFixturePolicy,
  api,
  confirmServiceZone,
  data,
  expect,
  mintPrincipal,
  renewPrincipal,
  placeBlock,
  rowsByCorrelation,
  seedContractorAdmin,
  setStepGateFixture,
  storedObjects,
  test,
  tokenOf,
} from '../harness/index.js';

/**
 * FIX-VS-003 part 2a: the technician onboarding journey in a real browser against the LOCAL stack.
 * Unlike the mocked contractor and technician specs, nothing here mocks the API: the E2E composition
 * now runs the REAL Marketplace Supply, Trust & Risk (versioned technician compliance policy, block
 * feed, override route) and Customer & Identity (real `Authorizer`, invitations, registration)
 * (FIX-CON-004 hand-off H-D closed). Two people use two browser contexts: the company's
 * administrator in the contractor app, and the invitee, who has NO Fixora account yet, in the
 * technician app. Platform staff decide through the real routes (there is no Operations screen
 * before Wave 8; the same decision routes Part 1 drove), as a signed-in staff principal.
 *
 * What stays outside the browser, stated once: the staff decisions have no screen (the Operations
 * queue is later work), so they are real API calls from the spec. The technician's own two steps
 * (start and submit the profile) run on the technician app's home screen since FIX-VS-003 section
 * 7.5. The email-code sign-in is the fixture provider's token
 * here (the Stytch email-code path is part 2b, on Staging). No founder value exists: OD-W3-02
 * (credential list), OD-W3-03 (insurance minimums) and OD-W3-09 (retention) are unset, so the
 * journey first proves the fail-closed state (no policy: not eligible, activation refused), then
 * uses a FIXTURE policy version with opaque codes, authored through Trust & Risk's own commands,
 * for the fallback leg. The interim agreement version INTERIM-2026-11 is the one the environment
 * serves outside production (OD-W3-01; production reads none).
 */
const LICENCE_CODE = 'FIXTURE_TRADE_LICENCE';
const INSURANCE_CODE = 'FIXTURE_LIABILITY_RECORD';
const AGREEMENT = 'INTERIM-2026-11';
const FILE = {
  name: 'evidence.pdf',
  mimeType: 'application/pdf',
  buffer: Buffer.from('%PDF-1.4 fixture'),
};

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly correlation: string | undefined;
  readonly key: string | undefined;
}

/** Every API response a page receives, in order (path only: no query, no body, no secret). */
function recordApi(page: Page): Seen[] {
  const seen: Seen[] = [];
  page.on('response', (response: Response) => {
    const url = new URL(response.url());
    if (url.origin !== API_ORIGIN) return;
    const request = response.request();
    if (request.method() === 'OPTIONS') return;
    seen.push({
      method: request.method(),
      path: url.pathname,
      status: response.status(),
      correlation: response.headers()['x-correlation-id'],
      key: request.headers()['idempotency-key'],
    });
  });
  return seen;
}

/**
 * A non-staff caller of a staff route, both ways round (recorded by running the suite once: a
 * single-factor sign-in is answered 401 AUTH_MULTI_FACTOR_REQUIRED, because the second-factor check
 * genuinely precedes the permission check on staff routes (SEC-004), so that answer proves nothing
 * about permissions). The SAME person signed in with a second factor reaches the real authoriser,
 * which must answer 403 AUTH_FORBIDDEN: that call is what pins the permission guard.
 */
async function expectNotStaff(
  who: TestPrincipal,
  path: string,
  body: Record<string, unknown>,
): Promise<void> {
  const single = await api(who, 'POST', path, body);
  expect([single.status, single.body.error?.code]).toEqual([401, 'AUTH_MULTI_FACTOR_REQUIRED']);
  const two = await renewPrincipal(who, { factors: ['email_code', 'totp'] });
  const forbidden = await api(two, 'POST', path, body);
  expect([forbidden.status, forbidden.body.error?.code]).toEqual([403, 'AUTH_FORBIDDEN']);
}

const found = (seen: readonly Seen[], method: string, pattern: RegExp, status?: number): Seen => {
  const hit = seen.find(
    (s) =>
      s.method === method && pattern.test(s.path) && (status === undefined || s.status === status),
  );
  if (hit === undefined) throw new Error(`no ${method} ${String(pattern)} ${String(status)} seen`);
  return hit;
};

async function signInContractor(page: Page, principal: TestPrincipal): Promise<void> {
  await page.goto(`${CONTRACTOR_ORIGIN}/sign-in`);
  await page.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('shell-role')).toHaveText('Administrator');
}

/** Audit and outbox rows one correlation identifier left, by action name and event type. */
async function hop(
  correlation: string | undefined,
): Promise<{ audit: string[]; events: string[] }> {
  expect(correlation, 'a correlation identifier was returned').toMatch(/^[0-9a-f-]{36}$/);
  const rows = await rowsByCorrelation(correlation ?? '');
  return {
    audit: rows.audit.map((r) => r.action),
    events: rows.outbox.map((r) => r.event_type),
  };
}

test.describe
  .serial('FIX-VS-003 part 2a: technician onboarding in the browser, local stack', () => {
  test.setTimeout(90_000);
  let company: Company;
  let adminContext: BrowserContext;
  let invitee: TestPrincipal;
  let technicianContext: BrowserContext;
  /** The invitee's tab: its sign-in lives in this tab's session storage. */
  let technicianPage: Page;
  let adminPage: Page;
  let adminApi: Seen[];
  let link = '';
  let technicianId = '';
  let version = 0;
  const correlations: Record<string, string | undefined> = {};

  test.beforeAll(async ({ browser }) => {
    // H-D fixture: a contractor administrator and (next test) an issued link, over the real API
    company = await seedContractorAdmin();
    adminContext = await browser.newContext();
    technicianContext = await browser.newContext();
    adminPage = await adminContext.newPage();
    adminApi = recordApi(adminPage);
    invitee = await mintPrincipal('homeowner'); // signed in at the provider, never registered
  });
  test.afterAll(async () => {
    await adminContext.close();
    await technicianContext.close();
  });

  const staffPost = async (path: string, body: unknown, what: string) =>
    data<{ version: number }>(await api(company.staff, 'POST', path, body), 200, what);
  const eligibility = async () =>
    data<{ eligible: boolean; reason_codes: string[] }>(
      await api(company.admin, 'GET', `/technicians/${technicianId}/eligibility`),
      200,
      'getTechnicianEligibility',
    );

  test('1. the administrator invites a technician in the contractor app and gets a one-time link', async () => {
    await signInContractor(adminPage, company.admin);
    await adminPage.goto(`${CONTRACTOR_ORIGIN}/technicians/invite`);
    await adminPage.getByRole('button', { name: 'Create invitation' }).click();
    const field = adminPage.getByTestId('invitation-link');
    await expect(field).toBeVisible();
    link = await field.inputValue();
    expect(link.startsWith(`${TECHNICIAN_WEB_ORIGIN}/organization-invitations/accept#token=`)).toBe(
      true,
    );
    await adminPage.getByRole('button', { name: 'Done, I have copied the link' }).click();
    await expect(adminPage.getByTestId('invitation-done')).toBeVisible();

    const slot = found(adminApi, 'POST', /\/contractors\/[^/]+\/technicians$/, 201);
    const invitation = found(adminApi, 'POST', /\/organizations\/[^/]+\/invitations$/, 201);
    correlations.slot = slot.correlation;
    correlations.invitation = invitation.correlation;
    expect((await hop(slot.correlation)).audit).toContain('technician.invite');
    expect((await hop(invitation.correlation)).audit.join(',')).toMatch(/invitation/);

    const roster = data<{ technicians: { id: string; status: string }[] }>(
      await api(company.admin, 'GET', `/contractors/${company.organizationId}/technicians`),
      200,
      'listTechnicians',
    );
    expect(roster.technicians).toHaveLength(1);
    technicianId = roster.technicians[0]?.id ?? '';
    await adminPage.goto(`${CONTRACTOR_ORIGIN}/technicians`);
    await expect(adminPage.getByTestId('roster-row')).toHaveCount(1);
    await expect(adminPage.getByTestId('technician-status')).toHaveText('Invited');
  });

  test('2. the unregistered invitee opens the link, signs in, registers and accepts on one click (real API)', async () => {
    const page = await technicianContext.newPage();
    technicianPage = page;
    const seen = recordApi(page);
    await page.goto(link);
    await page.getByLabel('Test sign-in token (development only)').fill(invitee.token);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.locator('[data-state="invitation_ready"]')).toContainText(
      'creates your Fixora account first',
    );
    expect(seen.filter((s) => s.method === 'POST')).toEqual([]); // nothing is sent before the click
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(page.locator('[data-state="invitation_joined"]')).toBeVisible();

    const posts = seen.filter((s) => s.method === 'POST');
    expect(posts.map((s) => [s.path.replace('/api/v1', ''), s.status])).toEqual([
      ['/organization-invitations/accept', 403], // API_ACTOR_NOT_REGISTERED: not an account yet
      ['/registrations', 201],
      ['/organization-invitations/accept', 200],
    ]);
    // one intent: the retried acceptance reuses its key, the registration is its own intent
    expect(posts[0]?.key).toBe(posts[2]?.key);
    expect(posts[1]?.key).not.toBe(posts[0]?.key);
    correlations.registration = posts[1]?.correlation;
    correlations.acceptance = posts[2]?.correlation;
    expect((await hop(posts[1]?.correlation)).audit.join(',')).toMatch(/regist/);
    expect((await hop(posts[2]?.correlation)).audit.join(',')).toMatch(/invitation/);

    // the server bound the technician role; the secret is in no URL, storage or request path
    const memberships = data<{ memberships: { role_keys: string[] }[] }>(
      await api(invitee, 'GET', '/me/organization-memberships'),
      200,
      'listOrganizationMemberships',
    );
    expect(memberships.memberships.flatMap((m) => m.role_keys)).toEqual(['technician']);
    const secret = tokenOf(link);
    expect(seen.filter((s) => s.path.includes(secret))).toEqual([]);
    expect(page.url()).not.toContain(secret);

    // the link is one-time: a second person who opens it is refused with the single calm state
    const stranger = await mintPrincipal('homeowner');
    const again = await (await technicianContext.browser()?.newContext())?.newPage();
    if (again === undefined) throw new Error('no second context');
    const replay = recordApi(again);
    await again.goto(link);
    await again.getByLabel('Test sign-in token (development only)').fill(stranger.token);
    await again.getByRole('button', { name: 'Sign in' }).click();
    await again.getByRole('button', { name: 'Accept invitation' }).click();
    await expect(again.locator('[data-state="invitation_not_valid"]')).toBeVisible();
    // the replay: the stranger is not registered, so the first accept is refused as such (403), the
    // page registers and retries once, and the retry gets the single not-valid answer (422)
    const replayPosts = replay.filter((s) => s.method === 'POST');
    expect(replayPosts.map((s) => [s.path.replace('/api/v1', ''), s.status])).toEqual([
      ['/organization-invitations/accept', 403],
      ['/registrations', 201],
      ['/organization-invitations/accept', 422],
    ]);
    // the secret is in no request path and not in the address bar of this context either
    expect(replay.filter((s) => s.path.includes(secret))).toEqual([]);
    expect(again.url()).not.toContain(secret);
    expect(again.url()).not.toContain('#');
    correlations.replayRefused = replayPosts[0]?.correlation;
    correlations.replay = replayPosts[2]?.correlation;
    await again.context().close();
  });

  test('3. the technician starts the profile and submits it on the home screen (real API)', async () => {
    const page = technicianPage;
    const seen = recordApi(page);
    await page.goto(`${TECHNICIAN_WEB_ORIGIN}/home`);
    const start = page.locator('[data-state="profile_claimable"]');
    await expect(
      start.getByRole('heading', { name: 'Start your technician profile' }),
    ).toBeVisible();
    await expect(start).toContainText('Fixture Heating LLC');
    // the screen learned the slot from the claimable read; nothing is sent before the click
    found(seen, 'GET', /\/contractors\/[^/]+\/technicians\/claimable$/, 200);
    expect(seen.filter((s) => s.method === 'POST')).toEqual([]);
    await start.getByRole('button', { name: 'Start your technician profile' }).click();

    const started = page.locator('[data-state="profile_started"]');
    await expect(started.getByRole('button', { name: 'Submit profile for review' })).toBeVisible();
    await expect(page.getByTestId('technician-status')).toHaveAttribute(
      'data-status',
      'PROFILE_STARTED',
    );
    await started.getByRole('button', { name: 'Submit profile for review' }).click();
    await expect(page.getByTestId('profile-submitted')).toHaveText(
      'You have nothing to do right now. Fixora checks it, and this page shows each step.',
    );
    await expect(page.getByTestId('technician-status')).toHaveAttribute(
      'data-status',
      'IDENTITY_PENDING',
    );

    const posts = seen.filter((s) => s.method === 'POST');
    expect(posts.map((s) => [s.path.replace('/api/v1', ''), s.status])).toEqual([
      [`/technicians/${technicianId}/profile`, 200],
      [`/technicians/${technicianId}/profile/submit`, 200],
    ]);
    // one intent per button: each POST carries its own idempotency key
    expect(posts[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(posts[1]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(posts[0]?.key).not.toBe(posts[1]?.key);
    expect((await hop(posts[0]?.correlation)).audit).toContain('technician.profile-start');
    expect((await hop(posts[1]?.correlation)).audit).toContain('technician.profile-submit');

    // the server holds what the screen said; the version the staff steps continue from
    const record = data<{ status: string; version: number }>(
      await api(invitee, 'GET', `/contractors/${company.organizationId}/technicians/me`),
      200,
      'getMyTechnician',
    );
    expect(record.status).toBe('IDENTITY_PENDING');
    version = record.version;
    // on a later visit the submitted record shows the existing card, with no start or submit
    await page.reload();
    await expect(page.getByTestId('technician-status')).toHaveAttribute(
      'data-status',
      'IDENTITY_PENDING',
    );
    await expect(page.locator('[data-state="profile_claimable"]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Submit profile for review' })).toHaveCount(0);
  });

  test('4. the administrator accepts the interim agreement INTERIM-2026-11 in the contractor app (real route)', async () => {
    await adminPage.goto(`${CONTRACTOR_ORIGIN}/profile`);
    const agreement = adminPage.getByTestId('agreement');
    await expect(agreement).toHaveAttribute('data-status', 'PENDING');
    await expect(adminPage.getByTestId('agreement-version')).toHaveText(AGREEMENT);
    await adminPage.getByRole('button', { name: `Accept version ${AGREEMENT}` }).click();
    await expect(agreement).toHaveAttribute('data-status', 'ACCEPTED');
    await expect(adminPage.getByTestId('agreement-acceptance')).toContainText(AGREEMENT);
    const accepted = found(adminApi, 'POST', /\/agreement\/acceptance$/, 201);
    correlations.agreement = accepted.correlation;
    expect((await hop(accepted.correlation)).audit.join(',')).toMatch(/agreement/);
  });

  test('5. the administrator submits the licence and insurance records and uploads their documents; uploaded is not approved', async () => {
    const before = (await storedObjects()).count;
    // the technician's licence, on the technician's own screen
    await adminPage.goto(`${CONTRACTOR_ORIGIN}/technicians/${technicianId}`);
    await expect(adminPage.getByTestId('eligibility')).toBeVisible();
    await adminPage.getByTestId('add-panel').locator('summary').click();
    await adminPage.getByLabel('Credential code').fill(LICENCE_CODE);
    await adminPage.getByLabel('License number').fill('FIXTURE-0001');
    await adminPage.getByLabel('Issued by').fill('Fixture Authority');
    await adminPage.getByLabel(/Country and state/).fill('US-TX');
    await adminPage.getByLabel('Expires on (optional)').fill('2035-01-01');
    await adminPage.getByRole('button', { name: 'Submit credential' }).click();
    await expect(adminPage.getByTestId('credential-row')).toHaveCount(1);
    await adminPage.getByLabel('Upload a document for Fixture trade license').setInputFiles(FILE);
    await expect(adminPage.getByTestId('upload-received')).toHaveText(
      'Document received. It has not been reviewed.',
    );
    correlations.credential = found(
      adminApi,
      'POST',
      /\/technicians\/[^/]+\/credentials$/,
      201,
    ).correlation;
    expect((await hop(correlations.credential)).audit.join(',')).toMatch(/credential/);

    // the company's insurance record
    await adminPage.goto(`${CONTRACTOR_ORIGIN}/insurance`);
    await adminPage.getByTestId('add-panel').locator('summary').click();
    await adminPage.getByLabel('Insurance code').fill(INSURANCE_CODE);
    await adminPage.getByLabel('Insurance company').fill('Fixture Carrier');
    await adminPage.getByLabel('Policy number').fill('FIXTURE-0001');
    await adminPage.getByLabel('Policy starts on').fill('2026-01-01');
    await adminPage.getByLabel('Expires on (optional)').fill('2035-01-01');
    await adminPage.getByRole('button', { name: 'Record insurance' }).click();
    await expect(adminPage.getByTestId('insurance-row')).toHaveCount(1);
    await adminPage
      .getByLabel('Upload a document for Fixture liability record')
      .setInputFiles(FILE);
    await expect(adminPage.getByTestId('upload-received')).toBeVisible();
    await expect(adminPage.getByTestId('insurance-status')).toHaveText('Waiting for review');
    correlations.insurance = found(
      adminApi,
      'POST',
      /\/contractors\/[^/]+\/insurance$/,
      201,
    ).correlation;
    expect((await hop(correlations.insurance)).audit.join(',')).toMatch(/insurance|credential/);
    // serial suite on one composition: the store's counter is global, so the count is a before/after
    // delta around this step (nothing else uploads between the two reads)
    // both documents reached the (loopback) private store through signed links, and nothing is verified
    expect((await storedObjects()).count - before).toBe(2);
    await expect(adminPage.getByTestId('insurance-status')).toHaveAttribute(
      'data-status',
      'SUBMITTED',
    );
    // the browser never saw a signed upload address in a page URL
    expect(adminPage.url()).not.toContain('upload');
  });

  test('6. staff verify both records, confirm the steps and approve; the administrator cannot decide', async () => {
    const list = async (path: string) =>
      data<{
        credentials: { id: string; version: number; status: string; credential_code: string }[];
      }>(await api(company.admin, 'GET', path), 200, 'list credentials').credentials;
    const licence = (await list(`/technicians/${technicianId}/credentials`)).find(
      (c) => c.credential_code === LICENCE_CODE,
    );
    const insurance = (await list(`/contractors/${company.organizationId}/credentials`)).find(
      (c) => c.credential_code === INSURANCE_CODE,
    );
    if (licence === undefined || insurance === undefined) throw new Error('records missing');
    // every decision route refuses the company's own administrator (invariant 4, real Authorizer)
    await expectNotStaff(company.admin, `/manage/credentials/${licence.id}/verify`, {
      expected_version: licence.version,
    });
    for (const record of [licence, insurance]) {
      const started = await staffPost(
        `/manage/credentials/${record.id}/start-verification`,
        { expected_version: record.version },
        'startCredentialVerification',
      );
      await staffPost(
        `/manage/credentials/${record.id}/verify`,
        { expected_version: started.version },
        'verifyCredential',
      );
    }
    // fail-closed first: the step policies are OD-W3-10 (undefined), so the real gate is undetermined
    const gated = await api(
      company.staff,
      'POST',
      `/manage/technicians/${technicianId}/steps/identity/confirm`,
      {
        expected_version: version,
      },
    );
    expect([gated.status, gated.body.error?.code]).toEqual([422, 'SUPPLY_STEP_GATE_UNDETERMINED']);
    await setStepGateFixture(true); // the fixture gate of Part 1; no step policy value is invented
    for (const step of ['identity', 'documents']) {
      version = (
        await staffPost(
          `/manage/technicians/${technicianId}/steps/${step}/confirm`,
          { expected_version: version },
          `confirm ${step}`,
        )
      ).version;
    }
    version = (
      await staffPost(
        `/manage/technicians/${technicianId}/payment-readiness/confirm`,
        { expected_version: version, reason_code: 'PAYEE_DETAILS_VERIFIED' },
        'confirmPaymentReadiness',
      )
    ).version;
    for (const step of ['training', 'sandbox']) {
      version = (
        await staffPost(
          `/manage/technicians/${technicianId}/steps/${step}/confirm`,
          { expected_version: version },
          `confirm ${step}`,
        )
      ).version;
    }
    version = (
      await staffPost(
        `/manage/technicians/${technicianId}/approve`,
        { expected_version: version },
        'approveTechnician',
      )
    ).version;
    await adminPage.goto(`${CONTRACTOR_ORIGIN}/technicians/${technicianId}`);
    await expect(adminPage.getByTestId('credential-row').first()).toContainText('Verified');
    await expect(adminPage.getByText(/Status:\s*Approved/)).toBeVisible();
  });

  test('7. fail-closed: with no policy values the technician is not eligible and activation is refused', async () => {
    await confirmServiceZone(company);
    await adminPage.goto(`${CONTRACTOR_ORIGIN}/technicians/${technicianId}`);
    const panel = adminPage.getByTestId('eligibility');
    await expect(panel).toHaveAttribute('data-eligible', 'false');
    await expect(panel.locator('[data-code="NO_ACTIVE_REQUIREMENTS"]')).toBeVisible();
    const refused = await api(
      company.staff,
      'POST',
      `/manage/technicians/${technicianId}/activate`,
      { expected_version: version },
    );
    expect([refused.status, refused.body.error?.code]).toEqual([422, 'SUPPLY_NOT_ELIGIBLE']);
    await expect(adminPage.getByText(/Status:\s*Approved/)).toBeVisible();
  });

  test('8. with a FIXTURE policy an independent reviewer activates; one correlation id traces the activation', async () => {
    await activateFixturePolicy([LICENCE_CODE, INSURANCE_CODE]);
    await adminPage.reload();
    // the requirements are now met; the only reason left is that the account is not yet ACTIVE
    const before = adminPage.getByTestId('eligibility');
    await expect(before.locator('[data-code="TECHNICIAN_NOT_ACTIVE"]')).toBeVisible();
    await expect(before.locator('[data-code="NO_ACTIVE_REQUIREMENTS"]')).toHaveCount(0);
    await expect(before.locator('[data-code="CREDENTIAL_NOT_CURRENT"]')).toHaveCount(0);
    const done = await api<{ version: number }>(
      company.staff,
      'POST',
      `/manage/technicians/${technicianId}/activate`,
      { expected_version: version },
    );
    expect(done.status).toBe(200);
    const meta = (done.body as { meta?: { correlation_id?: string } }).meta;
    const rows = await hop(meta?.correlation_id);
    expect(rows.audit).toContain('technician.activate');
    expect(rows.events).toContain('fixora.marketplace_supply.technician_activated');
    await adminPage.reload();
    await expect(adminPage.getByText(/Status:\s*Active/)).toBeVisible();
    await expect(adminPage.getByTestId('eligibility')).toHaveAttribute('data-eligible', 'true');
    expect((await eligibility()).eligible).toBe(true);
  });

  test('9. the manual fallback: a block removes eligibility, independent staff clear it, the screen follows', async () => {
    const blockId = await placeBlock(company.staff, technicianId);
    await adminPage.reload();
    const panel = adminPage.getByTestId('eligibility');
    await expect(panel).toHaveAttribute('data-eligible', 'false');
    await expect(panel.locator('[data-code="ELIGIBILITY_BLOCKED"]')).toBeVisible();
    // the account still says Active: eligibility is computed, not stored on the account
    await expect(adminPage.getByText(/Status:\s*Active/)).toBeVisible();
    // the company's administrator and the technician hold no override permission
    for (const who of [company.admin, invitee]) {
      await expectNotStaff(who, `/manage/eligibility-blocks/${blockId}/override`, {
        clear_reason_code: 'MANUAL_STAFF_CLEAR',
        reason: 'Checked by telephone',
      });
    }
    await expect(panel).toHaveAttribute('data-eligible', 'false');
    const cleared = await api(
      company.staff,
      'POST',
      `/manage/eligibility-blocks/${blockId}/override`,
      {
        clear_reason_code: 'MANUAL_STAFF_CLEAR',
        reason: 'Checked the renewal with the carrier by telephone',
      },
    );
    expect(cleared.status).toBe(200);
    await adminPage.reload();
    await expect(adminPage.getByTestId('eligibility')).toHaveAttribute('data-eligible', 'true');
  });

  test('10. one correlation id per hop left audit and outbox rows, and no secret sits in any of them', async () => {
    const expected: Record<string, { audit: string[]; events: string[] }> = {
      slot: {
        audit: ['technician.invite'],
        events: ['fixora.marketplace_supply.technician_invited'],
      },
      invitation: {
        audit: ['identity.organization_invitation.create'],
        events: ['fixora.customer_identity.organization_invitation_created'],
      },
      registration: {
        audit: ['identity.user.register', 'identity.role_assignment.assign'],
        events: [
          'fixora.customer_identity.user_registered',
          'fixora.customer_identity.role_assigned',
        ],
      },
      acceptance: {
        audit: [
          'identity.user.verify',
          'identity.organization_invitation.accept',
          'identity.organization_membership.start',
          'identity.role_assignment.assign',
        ],
        events: [
          'fixora.customer_identity.user_verified',
          'fixora.customer_identity.organization_membership_started',
          'fixora.customer_identity.organization_invitation_accepted',
          'fixora.customer_identity.role_assigned',
        ],
      },
      agreement: { audit: ['contractor.agreement.accept'], events: [] },
      credential: {
        audit: ['credential.submit'],
        events: ['fixora.marketplace_supply.credential_submitted'],
      },
      insurance: {
        audit: ['credential.insurance-record'],
        events: [
          'fixora.marketplace_supply.credential_submitted',
          'fixora.marketplace_supply.insurance_recorded',
        ],
      },
    };
    for (const [name, want] of Object.entries(expected)) {
      const rows = await hop(correlations[name]);
      expect([name, [...rows.audit].sort(), [...rows.events].sort()]).toEqual([
        name,
        [...want.audit].sort(),
        [...want.events].sort(),
      ]);
    }
    // the one-time invitation secret is in no audit or outbox row the run left (read-only evidence)
    const secret = tokenOf(link);
    for (const correlation of Object.values(correlations)) {
      const rows = JSON.stringify(await rowsByCorrelation(correlation ?? ''));
      expect(rows).not.toContain(secret);
    }
  });
});
