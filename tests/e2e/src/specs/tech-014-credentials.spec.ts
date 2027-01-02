import type { Page, Response } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  FULFILLMENT_CREDENTIAL,
  type TestPrincipal,
  activateFixturePolicy,
  api,
  confirmServiceZone,
  data,
  expect,
  mintPrincipal,
  placeBlock,
  registerFor,
  seedActiveTechnicians,
  seedContractorAdmin,
  test,
} from '../harness/index.js';

/**
 * FIX-TECH-014: credential alerts on Today (`/home`) and `/credentials` against the REAL server of
 * the E2E composition (no `page.route` anywhere in this file: the owner's no-mocked-server rule for
 * journey specs). Every state shown is what the real `GET /technicians/{id}/my-credential-status`
 * answered, through the real pipeline, the real Customer & Identity `Authorizer` with the migrated
 * seeds (migration 0080), the real Marketplace Supply and the real Trust & Risk block.
 *
 * Fixtures: staff create the company through the real routes; the technicians are FIX-VS-004's named
 * stand-in (`seedActiveTechnicians`: an ACTIVE record and one VERIFIED credential of the fixture
 * code; the onboarding itself is vs-003's proof); the FIXTURE compliance version (opaque code, no
 * founder value) and the company's service zone go through the real routes; the block is recorded
 * by staff through Trust & Risk's own command (the control helper); the suspension is the real staff
 * route. The states the real server cannot be driven to on demand (an expired credential, a failed
 * read) are `tech-014-credentials-states.spec.ts`, held to the contract.
 */

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly status: number;
}

function recordApi(page: Page): Seen[] {
  const seen: Seen[] = [];
  page.on('response', (response: Response) => {
    const url = new URL(response.url());
    if (url.origin !== API_ORIGIN || response.request().method() === 'OPTIONS') return;
    seen.push({
      method: response.request().method(),
      path: url.pathname.replace('/api/v1', ''),
      status: response.status(),
    });
  });
  return seen;
}

async function signIn(page: Page, principal: TestPrincipal): Promise<void> {
  await page.goto('/health');
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, principal.token] as const,
  );
}

const statusPath = (technicianId: string) => `/technicians/${technicianId}/my-credential-status`;

test.describe.serial('FIX-TECH-014: credential alerts against the real server', () => {
  test.setTimeout(120_000);
  let company: Awaited<ReturnType<typeof seedContractorAdmin>>;
  let blocked: { person: TestPrincipal; technicianId: string };
  let suspended: { person: TestPrincipal; technicianId: string };

  test.beforeAll(async () => {
    company = await seedContractorAdmin('Fixture Credentials LLC');
    await confirmServiceZone(company);
    await activateFixturePolicy([FULFILLMENT_CREDENTIAL]);
    const people = [await mintPrincipal('homeowner'), await mintPrincipal('homeowner')];
    for (const person of people) await registerFor(person);
    const ids = await seedActiveTechnicians(company.organizationId, people);
    const [first, second] = people;
    const [firstId, secondId] = ids;
    if (
      first === undefined ||
      second === undefined ||
      firstId === undefined ||
      secondId === undefined
    )
      throw new Error('two technicians were not seeded');
    blocked = { person: first, technicianId: firstId };
    suspended = { person: second, technicianId: secondId };
  });

  test('a clear record: Today and /credentials say Yes with no alert, from the real read only', async ({
    page,
    checkAccessibility,
  }) => {
    const truth = data<{
      eligibility: { eligible: boolean; reason_codes: string[] };
      credentials: { status: string }[];
    }>(
      await api(blocked.person, 'GET', statusPath(blocked.technicianId)),
      200,
      'getMyCredentialStatus',
    );
    expect([truth.eligibility.eligible, truth.eligibility.reason_codes]).toEqual([true, []]);

    const seen = recordApi(page);
    await signIn(page, blocked.person);
    await page.goto('/home');
    const today = page.getByTestId('credential-status');
    await expect(today).toHaveAttribute('data-phase', 'success');
    await expect(today.getByTestId('eligibility-answer')).toHaveAttribute('data-eligible', 'true');
    await expect(today.getByTestId('credential-alerts')).toHaveCount(0);
    await expect(today.getByTestId('credential-list')).toHaveCount(0);
    await checkAccessibility();

    await today.getByRole('link', { name: 'See your credentials' }).click();
    await expect(page).toHaveURL(/\/credentials$/);
    await expect(page.getByRole('heading', { name: 'Credentials', level: 1 })).toBeVisible();
    const full = page.getByTestId('credential-status');
    await expect(full.getByTestId('eligibility-answer')).toHaveAttribute('data-eligible', 'true');
    await expect(full.getByTestId('credential-row')).toHaveCount(1);
    await expect(full.getByTestId('credential-row')).toContainText('Fixture trade licence');
    await expect(full.getByTestId('credential-state')).toHaveText('Verified');
    await expect(full.getByTestId('credential-alerts')).toHaveCount(0);
    await checkAccessibility();

    // the screens read the technician's own route and wrote nothing
    expect(seen.filter((s) => s.method !== 'GET')).toEqual([]);
    expect(
      seen.filter((s) => s.path === statusPath(blocked.technicianId)).map((s) => s.status),
    ).toEqual([200, 200]);
    expect(
      seen.filter((s) => /\/technicians\/[^/]+\/(credentials|eligibility)$/.test(s.path)),
    ).toEqual([]);
  });

  test('AC-1 blocked: a staff block in Trust & Risk shows the blocked alert and No on both screens', async ({
    page,
    checkAccessibility,
  }) => {
    await placeBlock(company.staff, blocked.technicianId);
    const truth = data<{ eligibility: { eligible: boolean; reason_codes: string[] } }>(
      await api(blocked.person, 'GET', statusPath(blocked.technicianId)),
      200,
      'getMyCredentialStatus',
    );
    expect(truth.eligibility.reason_codes).toContain('ELIGIBILITY_BLOCKED');

    await signIn(page, blocked.person);
    for (const route of ['/home', '/credentials']) {
      await page.goto(route);
      const panel = page.getByTestId('credential-status');
      await expect(panel).toHaveAttribute('data-phase', 'success');
      await expect(panel.getByTestId('credential-alert')).toHaveCount(1);
      await expect(panel.getByTestId('credential-alert')).toHaveAttribute('data-alert', 'blocked');
      await expect(panel.getByTestId('credential-alert')).toContainText(
        'Fixora has placed a block on your profile',
      );
      await expect(panel.getByTestId('eligibility-answer')).toHaveAttribute(
        'data-eligible',
        'false',
      );
      await expect(
        panel.locator('[data-testid="eligibility-reason"][data-reason="ELIGIBILITY_BLOCKED"]'),
      ).toHaveCount(1);
      await checkAccessibility();
    }
  });

  test('AC-1 suspended: a staff suspension through the real route shows the suspended alert', async ({
    page,
    checkAccessibility,
  }) => {
    const before = data<{ version: number }>(
      await api(company.staff, 'GET', `/technicians/${suspended.technicianId}`),
      200,
      'getTechnician',
    );
    await signIn(page, suspended.person);
    await page.goto('/credentials');
    const panel = page.getByTestId('credential-status');
    await expect(panel.getByTestId('eligibility-answer')).toHaveAttribute('data-eligible', 'true');
    await expect(panel.getByTestId('credential-alerts')).toHaveCount(0);

    data(
      await api(company.staff, 'POST', `/manage/technicians/${suspended.technicianId}/suspend`, {
        expected_version: before.version,
        reason_code: 'SAFETY_INCIDENT_UNDER_REVIEW',
      }),
      200,
      'suspendTechnician',
    );
    // "Check with Fixora again" reads the server again; the new state is the server's
    await panel.getByTestId('credential-refresh').click();
    await expect(panel.getByTestId('credential-alert')).toHaveAttribute('data-alert', 'suspended');
    await expect(panel.getByTestId('credential-alert')).toContainText('Your profile is suspended');
    await expect(panel.getByTestId('eligibility-answer')).toHaveAttribute('data-eligible', 'false');
    await expect(page.getByTestId('credential-live')).toContainText('Fixora says not now.');
    await checkAccessibility();

    await page.goto('/home');
    await expect(page.getByTestId('credential-alert')).toHaveAttribute('data-alert', 'suspended');
    // the profile card says the same, from its own read
    await expect(page.getByTestId('technician-status')).toHaveAttribute('data-status', 'SUSPENDED');
  });

  test("another technician's record is refused like an unknown one; the administrator route still refuses a technician", async () => {
    const theirs = await api(blocked.person, 'GET', statusPath(suspended.technicianId));
    const unknown = await api(
      blocked.person,
      'GET',
      statusPath('0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f'),
    );
    expect([theirs.status, theirs.body.error?.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    expect([unknown.status, unknown.body.error?.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    const adminRoute = await api(
      blocked.person,
      'GET',
      `/technicians/${blocked.technicianId}/credentials`,
    );
    expect([adminRoute.status, adminRoute.body.error?.code]).toEqual([403, 'AUTH_FORBIDDEN']);
  });
});
