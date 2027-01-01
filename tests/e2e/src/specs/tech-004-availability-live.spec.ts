import type { Page, Response } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  type TestPrincipal,
  api,
  data,
  expect,
  mintPrincipal,
  registerFor,
  seedContractorAdmin,
  test,
  tokenOf,
} from '../harness/index.js';

/**
 * FIX-SUP-006 (OD-W4-11 A): the technician app's availability page against the REAL server of the
 * E2E composition, not a mocked one (the owner's no-mocked-server rule for exit-journey specs,
 * founder round 20 D-12). Nothing here calls `page.route`: the page reads and saves through the real
 * pipeline, the real Customer & Identity `Authorizer` with the migrated seeds, and the real Marketplace
 * Supply. The mocked states of the same page (a lost response, a conflict, an outage) stay in
 * `tech-004-schedule.spec.ts`, which cannot be driven to them on a real server.
 *
 * Fixtures go through the real API with each person's own token: staff creates the company, the
 * administrator adds two technician slots and two technician invitations, each invitee registers,
 * accepts and claims a slot. No row is written by hand.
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

/** A registered technician of the company holding a claimed slot (PROFILE_STARTED). */
async function technicianOf(
  company: Awaited<ReturnType<typeof seedContractorAdmin>>,
): Promise<{ person: TestPrincipal; technicianId: string }> {
  const slot = data<{ id: string; version: number }>(
    await api(company.admin, 'POST', `/contractors/${company.organizationId}/technicians`),
    201,
    'inviteTechnician',
  );
  const issued = data<{ acceptance_link: string }>(
    await api(company.admin, 'POST', `/organizations/${company.organizationId}/invitations`, {
      role_keys: ['technician'],
    }),
    201,
    'inviteToOrganization',
  );
  const person = await mintPrincipal('homeowner');
  await registerFor(person);
  data(
    await api(person, 'POST', '/organization-invitations/accept', {
      token: tokenOf(issued.acceptance_link),
    }),
    200,
    'acceptOrganizationInvitation',
  );
  data(
    await api(person, 'POST', `/technicians/${slot.id}/profile`, {
      expected_version: slot.version,
    }),
    200,
    'createTechnicianProfile',
  );
  return { person, technicianId: slot.id };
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

// the zone of the technician's device, which is said where the server states none
test.use({ timezoneId: 'America/Indiana/Knox' });

test.describe.serial('FIX-SUP-006: the availability page against the real server', () => {
  let company: Awaited<ReturnType<typeof seedContractorAdmin>>;
  let me: { person: TestPrincipal; technicianId: string };
  let colleague: { person: TestPrincipal; technicianId: string };

  test.beforeAll(async () => {
    company = await seedContractorAdmin('Fixture Availability LLC');
    me = await technicianOf(company);
    colleague = await technicianOf(company);
  });

  test('the technician reads, saves and re-reads their own availability through the self routes', async ({
    page,
    checkAccessibility,
  }) => {
    const seen = recordApi(page);
    await signIn(page, me.person);
    await page.goto('/availability');
    await expect(page.getByRole('heading', { name: 'Availability', level: 1 })).toBeVisible();
    await expect(page.getByTestId('availability-intent-note')).toContainText(
      'does not assign you a job',
    );
    await expect(page.getByTestId('held-window')).toHaveCount(0);
    await page.getByTestId('add-window').click();
    await page.getByLabel('Window 1 starts').fill('2030-01-06T09:00');
    await page.getByLabel('Window 1 ends').fill('2030-01-06T13:00');
    await page.getByTestId('save').click();
    await expect(page.getByTestId('save-notice')).toContainText('Fixora confirmed it');
    await expect(page.getByTestId('held-window')).toHaveCount(1);
    await checkAccessibility();

    // the page used the technician's own routes, and the real server answered them
    const own = `/technicians/${me.technicianId}/my-availability`;
    expect(seen.filter((s) => s.path === own).map((s) => [s.method, s.status])).toEqual(
      expect.arrayContaining([
        ['GET', 200],
        ['POST', 200],
      ]),
    );
    expect(seen.filter((s) => /\/technicians\/[^/]+\/availability$/.test(s.path))).toEqual([]);

    // the server holds it: a reload shows it, and the API answers the same window
    await page.reload();
    await expect(page.getByTestId('held-window')).toHaveCount(1);
    await expect(page.getByLabel('Window 1 starts')).toHaveValue('2030-01-06T09:00');
    const held = data<{ windows: { starts_at: string; ends_at: string }[] }>(
      await api(me.person, 'GET', own),
      200,
      'getMyAvailability',
    );
    expect(held.windows).toEqual([
      { starts_at: '2030-01-06T15:00:00.000Z', ends_at: '2030-01-06T19:00:00.000Z' },
    ]);
  });

  test("another technician's record is refused exactly like an unknown one, and nothing changes", async () => {
    const theirs = `/technicians/${colleague.technicianId}/my-availability`;
    const unknown = '/technicians/0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f/my-availability';
    const refusals = [];
    for (const path of [theirs, unknown]) {
      const read = await api(me.person, 'GET', path);
      const write = await api(me.person, 'POST', path, { expected_version: 2, windows: [] });
      refusals.push([read.status, read.body.error?.code, write.status, write.body.error?.code]);
    }
    expect(refusals).toEqual([
      [403, 'AUTH_FORBIDDEN', 403, 'AUTH_FORBIDDEN'],
      [403, 'AUTH_FORBIDDEN', 403, 'AUTH_FORBIDDEN'],
    ]);
    // the colleague's own record is untouched and readable by the colleague only
    const theirsHeld = data<{ windows: unknown[] }>(
      await api(colleague.person, 'GET', theirs),
      200,
      'getMyAvailability',
    );
    expect(theirsHeld.windows).toEqual([]);
    // the administrator routes still refuse a technician, even on their own record
    const adminRoute = await api(me.person, 'GET', `/technicians/${me.technicianId}/availability`);
    expect([adminRoute.status, adminRoute.body.error?.code]).toEqual([403, 'AUTH_FORBIDDEN']);
  });
});
