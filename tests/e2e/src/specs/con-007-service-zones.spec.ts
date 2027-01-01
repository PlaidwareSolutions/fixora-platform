import type { Page, Route } from '@playwright/test';

import { API_ORIGIN, CONTRACTOR_ORIGIN, expect, mintPrincipal, test } from '../harness/index.js';

/**
 * FIX-CON-007 in a browser: the service areas of the contractor app.
 *
 * Limitation, stated once (the precedent of `con-002-profile.spec.ts`): the E2E composition of the
 * API stubs every Marketplace Supply route and has no control to seed a membership, a company or a
 * region, so the screens run against a MOCKED API origin that keeps the zone sets and the contractor
 * version between calls. Only the signed-out redirect runs on the real API. The regions, ZIP codes and
 * trades below are FIXTURES the mock answers: the app holds none of its own (a source scan proves it).
 * The server's authorization, region/trade confirmation and version check are proven by
 * `supply-matrix.integration.test.ts` and `supply-routes.integration.test.ts`.
 */
test.use({ baseURL: CONTRACTOR_ORIGIN });

const CORS = {
  'access-control-allow-origin': CONTRACTOR_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id',
};
const ORG = '33333333-3333-4333-8333-333333333333';
const USER = '55555555-5555-4555-8555-555555555555';
const REGION = '11111111-1111-4111-8111-111111111111';
const TECH = 'abcdef12-1111-4111-8111-111111111111';
const TRADE = '99999999-9999-4999-8999-999999999999';
const meta = { request_id: '66666666-6666-4666-8666-666666666666' };

async function answer(route: Route, status: number, body: unknown): Promise<void> {
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}
const refusal = (code: string, details: Record<string, unknown> = {}) => ({
  error: { code, message: 'x', retryable: false, details },
  meta,
});

interface Zone {
  trade_id: string | null;
  service_region_id: string | null;
  postal_code: string | null;
}
interface World {
  regions: {
    id: string;
    display_name: string;
    status: 'OPEN' | 'CLOSED';
    postal_codes: string[];
  }[];
  trades: { id: string; trade_code: string }[];
  /** FIX-SUP-007: the retired trades the company's zones still name (never a choice). */
  heldRetired: { id: string; trade_code: string }[];
  /** The contractor's version: a zone write compares and bumps it, also for a technician's zones. */
  version: number;
  company: Zone[];
  technician: Zone[];
  saves: { scope: 'company' | 'technician'; body: unknown; key: string | undefined }[];
  optionReads: number;
  /** Refused before anything is looked at or kept. */
  refuseSave?: { status: number; body: unknown } | undefined;
  /** The next save is carried out, and its answer is lost. */
  loseAnswer?: boolean;
  /** What each `Idempotency-Key` was first used for, and the answer kept for it. */
  readonly kept: Map<string, { readonly sent: string; readonly answer: unknown }>;
}

function newWorld(): World {
  return {
    regions: [
      {
        id: REGION,
        display_name: 'Fixture region',
        status: 'OPEN',
        postal_codes: ['55501', '55502'],
      },
    ],
    trades: [],
    heldRetired: [],
    version: 4,
    company: [],
    technician: [],
    saves: [],
    optionReads: 0,
    kept: new Map(),
  };
}

async function mockServer(page: Page, world: World, role: string): Promise<void> {
  await page.route(`${API_ORIGIN}/api/v1/me/organization-memberships`, (route) =>
    answer(route, 200, {
      data: {
        user_id: USER,
        memberships: [
          {
            organization_membership_id: '77777777-7777-4777-8777-777777777777',
            organization_id: ORG,
            started_at: '2026-11-01T00:00:00.000Z',
            role_keys: [role],
          },
        ],
      },
      meta,
    }),
  );
  const apply = async (
    route: Route,
    scope: 'company' | 'technician',
    technicianId: string | null,
  ) => {
    const request = route.request();
    const zones = () => (scope === 'company' ? world.company : world.technician);
    if (request.method() === 'GET') {
      return answer(route, 200, {
        data: {
          contractor_id: ORG,
          technician_id: technicianId,
          version: world.version,
          zones: zones(),
        },
        meta,
      });
    }
    const body = request.postDataJSON() as { expected_version: number; zones: Zone[] };
    const key = request.headers()['idempotency-key'] ?? '';
    world.saves.push({ scope, body, key });
    if (world.refuseSave !== undefined) {
      const refused = world.refuseSave;
      world.refuseSave = undefined;
      return answer(route, refused.status, refused.body);
    }
    // as the server does: a known key is looked at before the version
    const known = world.kept.get(key);
    const sent = `${scope}:${JSON.stringify(body)}`;
    if (known !== undefined) {
      return known.sent === sent
        ? answer(route, 200, known.answer)
        : answer(route, 409, refusal('IDEMPOTENCY_KEY_REUSED'));
    }
    if (body.expected_version !== world.version) {
      return answer(route, 409, refusal('VERSION_CONFLICT', { current_version: world.version }));
    }
    if (scope === 'company') world.company = body.zones;
    else world.technician = body.zones;
    world.version += 1;
    const done = {
      data: {
        contractor_id: ORG,
        technician_id: technicianId,
        version: world.version,
        zones: body.zones,
      },
      meta,
    };
    world.kept.set(key, { sent, answer: done });
    if (world.loseAnswer === true) {
      world.loseAnswer = false;
      return answer(route, 500, refusal('INTERNAL_UNEXPECTED'));
    }
    return answer(route, 200, done);
  };
  await page.route(
    new RegExp(`${API_ORIGIN}/api/v1/contractors/${ORG}(/.*)?(\\?.*)?$`),
    (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname.replace(`/api/v1/contractors/${ORG}`, '');
      if (request.method() === 'GET' && path === '') {
        return answer(route, 200, {
          data: { id: ORG, legal_name: 'Acme Plumbing LLC', version: world.version },
          meta,
        });
      }
      if (request.method() === 'GET' && path === '/service-zone-options') {
        world.optionReads += 1;
        return answer(route, 200, {
          data: {
            regions: world.regions,
            trades: world.trades,
            held_retired_trades: world.heldRetired,
          },
          meta,
        });
      }
      if (path === '/service-zones') return apply(route, 'company', null);
      if (request.method() === 'GET' && path === '/technicians') {
        return answer(route, 200, {
          data: {
            contractor_id: ORG,
            technicians: [
              {
                id: TECH,
                contractor_id: ORG,
                status: 'ACTIVE',
                created_at: '2026-10-28T18:00:00.000Z',
                profile_started_at: '2026-10-30T18:00:00.000Z',
                status_changed_at: '2026-11-01T00:00:00.000Z',
                version: 1,
                service_profile_approved: true,
              },
            ],
            next_after: null,
          },
          meta,
        });
      }
      return route.continue();
    },
  );
  await page.route(`${API_ORIGIN}/api/v1/technicians/${TECH}/service-zones`, (route) =>
    apply(route, 'technician', TECH),
  );
}

async function signIn(page: Page): Promise<void> {
  const principal = await mintPrincipal('homeowner');
  await page.goto('/sign-in');
  await page.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

async function openZones(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Service areas' })
    .click();
  await expect(page).toHaveURL(/\/service-zones$/);
  await expect(page.getByRole('heading', { name: 'Service areas', level: 1 })).toBeVisible();
}

async function addArea(page: Page, zip: string): Promise<void> {
  await page.getByLabel('Region', { exact: true }).selectOption({ label: 'Fixture region' });
  await page.getByLabel('ZIP code', { exact: true }).selectOption(zip);
  await page.getByRole('button', { name: 'Add area' }).click();
}

test('AC: signed out, the service areas redirect to sign-in and call nothing (real API)', async ({
  page,
}) => {
  const apiCalls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(API_ORIGIN)) apiCalls.push(new URL(request.url()).pathname);
  });
  await page.goto('/service-zones');
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(apiCalls).toEqual([]);
});

test('AC: a saved zone appears after reload', async ({ page, checkAccessibility }) => {
  const world = newWorld();
  await mockServer(page, world, 'contractor_admin');
  await signIn(page);
  await openZones(page);
  await expect(page.getByTestId('zones-empty')).toBeVisible();
  await checkAccessibility();
  await addArea(page, '55501');
  await expect(page.getByTestId('zone-row')).toHaveCount(1);
  // the screen says the change is not saved, until it is
  const unsaved = page.getByText('Your changes are not saved yet.');
  await expect(unsaved).toBeVisible();
  await page.getByRole('button', { name: 'Save service areas' }).click();
  await expect(page.getByTestId('zones-saved')).toBeVisible();
  await expect(unsaved).toHaveCount(0);
  // the write names the version the person read and carries an idempotency key
  expect(world.saves).toHaveLength(1);
  expect(world.saves[0]?.body).toEqual({
    expected_version: 4,
    zones: [{ trade_id: null, service_region_id: REGION, postal_code: '55501' }],
  });
  expect(world.saves[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
  await page.reload();
  const row = page.getByTestId('zone-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Fixture region');
  await expect(row).toContainText('ZIP 55501');
  await expect(row).toHaveAttribute('data-coverage', 'covered');
  await checkAccessibility();
});

test('AC: a zone outside coverage is shown as such', async ({ page, checkAccessibility }) => {
  const world = newWorld();
  world.company = [
    { trade_id: null, service_region_id: REGION, postal_code: '55501' },
    { trade_id: null, service_region_id: null, postal_code: '99999' },
  ];
  await mockServer(page, world, 'contractor_admin');
  await signIn(page);
  await openZones(page);
  const rows = page.getByTestId('zone-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toHaveAttribute('data-coverage', 'covered');
  await expect(rows.nth(1)).toHaveAttribute('data-coverage', 'outside');
  await expect(rows.nth(1).getByTestId('zone-coverage')).toHaveText(
    'Fixora does not work here yet',
  );
  await checkAccessibility();
});

test('AC: a stale version is not overwritten; the latest set is shown with a conflict notice', async ({
  page,
  checkAccessibility,
}) => {
  const world = newWorld();
  await mockServer(page, world, 'contractor_admin');
  await signIn(page);
  await openZones(page);
  // The heading shows before the options and the zone set have loaded; the editor carries the
  // version it read. Wait for it, or the change below can land before the app's own read and the
  // app would then hold the new version (no conflict). Flaked in CI runs 43656353659 (PR #336) and
  // 43675631063 (main f9d24183); reproduced by delaying the zone read.
  await expect(page.locator('[data-version="4"]')).toBeVisible();
  // someone else (or a technician's zone write, which bumps the same version) changed things
  world.company = [{ trade_id: null, service_region_id: REGION, postal_code: '55502' }];
  world.version = 6;
  await addArea(page, '55501');
  await page.getByRole('button', { name: 'Save service areas' }).click();
  await expect(page.locator('[data-state="conflict"]')).toBeVisible();
  await checkAccessibility();
  const rows = page.getByTestId('zone-row');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('ZIP 55502');
  expect(world.company).toEqual([
    { trade_id: null, service_region_id: REGION, postal_code: '55502' },
  ]);
  expect(world.version).toBe(6);
});

test('AC: with no trade list the trade choice is absent and names its register entry (fails closed)', async ({
  page,
  checkAccessibility,
}) => {
  const world = newWorld();
  await mockServer(page, world, 'contractor_admin');
  await signIn(page);
  await openZones(page);
  await expect(page.getByTestId('no-trades')).toHaveAttribute('data-register', 'OD-W2-03');
  await expect(page.getByLabel('Trade')).toHaveCount(0);
  await checkAccessibility();
});

test('AC: listed trades are offered by their code and a chosen one is submitted', async ({
  page,
  checkAccessibility,
}) => {
  const world = newWorld();
  world.trades = [{ id: TRADE, trade_code: 'FIXTURE_TRADE' }];
  await mockServer(page, world, 'contractor_admin');
  await signIn(page);
  await openZones(page);
  await page.getByLabel('Trade').selectOption({ label: 'Fixture trade' });
  await addArea(page, '55502');
  await checkAccessibility();
  await page.getByRole('button', { name: 'Save service areas' }).click();
  await expect(page.getByTestId('zones-saved')).toBeVisible();
  expect(world.saves[0]?.body).toEqual({
    expected_version: 4,
    zones: [{ trade_id: TRADE, service_region_id: REGION, postal_code: '55502' }],
  });
});

test('FIX-SUP-007: a zone on a retired trade names it as no longer offered, it is never offered, and a save keeps it', async ({
  page,
  checkAccessibility,
}) => {
  const world = newWorld();
  world.heldRetired = [{ id: TRADE, trade_code: 'FIXTURE_RETIRED' }];
  world.company = [{ trade_id: TRADE, service_region_id: REGION, postal_code: '55501' }];
  await mockServer(page, world, 'contractor_admin');
  await signIn(page);
  await openZones(page);
  await expect(page.getByTestId('zone-trade-retired')).toHaveText(
    'Fixture retired (no longer offered)',
  );
  // the retired trade is no choice: no trade is active, so the picker offers none at all
  await expect(page.getByLabel('Trade')).toHaveCount(0);
  await checkAccessibility();
  // another area is added and the whole set saved: the held zone is sent back as it was
  await addArea(page, '55502');
  await page.getByRole('button', { name: 'Save service areas' }).click();
  await expect(page.getByTestId('zones-saved')).toBeVisible();
  expect(world.saves[0]?.body).toEqual({
    expected_version: 4,
    zones: [
      { trade_id: TRADE, service_region_id: REGION, postal_code: '55501' },
      { trade_id: null, service_region_id: REGION, postal_code: '55502' },
    ],
  });
});

test("AC: a technician's areas are saved at the contractor version", async ({ page }) => {
  const world = newWorld();
  await mockServer(page, world, 'contractor_admin');
  await signIn(page);
  await openZones(page);
  // a notice from the company's save does not carry over to another scope
  await addArea(page, '55502');
  await page.getByRole('button', { name: 'Save service areas' }).click();
  await expect(page.getByTestId('zones-saved')).toBeVisible();
  world.saves.length = 0;
  await page.getByLabel('Show service areas for').selectOption({ value: TECH });
  await expect(page.getByTestId('zones-empty')).toBeVisible();
  await expect(page.getByTestId('zones-saved')).toHaveCount(0);
  await addArea(page, '55501');
  await page.getByRole('button', { name: 'Save service areas' }).click();
  await expect(page.getByTestId('zones-saved')).toBeVisible();
  expect(world.saves.map((save) => save.scope)).toEqual(['technician']);
  expect((world.saves[0]?.body as { expected_version: number }).expected_version).toBe(5);
  expect(world.technician).toHaveLength(1);
  expect(world.company).toHaveLength(1);
});

test('AC: with no regions set up the screen says so and offers no form', async ({
  page,
  checkAccessibility,
}) => {
  const world = newWorld();
  world.regions = [];
  await mockServer(page, world, 'contractor_admin');
  await signIn(page);
  await openZones(page);
  await expect(page.getByTestId('no-regions')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add area' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save service areas' })).toHaveCount(0);
  await checkAccessibility();
});

test('AC: the server refusing the save shows the forbidden state and nothing as saved', async ({
  page,
  checkAccessibility,
}) => {
  const world = newWorld();
  world.refuseSave = { status: 403, body: refusal('AUTH_FORBIDDEN') };
  await mockServer(page, world, 'contractor_admin');
  await signIn(page);
  await openZones(page);
  await addArea(page, '55501');
  await page.getByRole('button', { name: 'Save service areas' }).click();
  await expect(page.locator('[data-state="forbidden"]')).toBeVisible();
  await expect(page.getByTestId('zones-saved')).toHaveCount(0);
  await checkAccessibility();
});

test('AC: a technician has no entry and the page shows the forbidden state without reading the options', async ({
  page,
  checkAccessibility,
}) => {
  const world = newWorld();
  await mockServer(page, world, 'technician');
  await signIn(page);
  await expect(page.getByTestId('shell-role')).toHaveText('Technician');
  await expect(page.getByRole('link', { name: 'Service areas' })).toHaveCount(0);
  await page.goto('/service-zones');
  await expect(page.locator('[data-state="forbidden"]')).toBeVisible();
  expect(world.optionReads).toBe(0);
  await checkAccessibility();
});

test('on a phone the answer to a save is on the screen, not above it', async ({ page }) => {
  const world = newWorld();
  world.company = ['55501', '55502'].map((postal_code) => ({
    trade_id: null,
    service_region_id: REGION,
    postal_code,
  }));
  world.refuseSave = { status: 403, body: refusal('AUTH_FORBIDDEN') };
  await mockServer(page, world, 'contractor_admin');
  await signIn(page);
  await openZones(page);
  await page.setViewportSize({ width: 390, height: 700 });
  const save = page.getByRole('button', { name: 'Save service areas' });
  await page
    .getByRole('button', { name: /^Remove / })
    .first()
    .click();
  await save.click();
  await expect(page.getByTestId('command-failure')).toBeInViewport();
  await save.click();
  await expect(page.getByTestId('zones-saved')).toBeInViewport();
  await expect(page.getByTestId('zones-saved')).toBeFocused();
});

test('changes that are not saved are not dropped without a question', async ({
  page,
  checkAccessibility,
}) => {
  const world = newWorld();
  await mockServer(page, world, 'contractor_admin');
  await signIn(page);
  await openZones(page);
  const picker = page.getByLabel('Show service areas for');
  const area = page.getByRole('button', { name: 'Remove Fixture region ZIP 55501' });
  await addArea(page, '55501');
  await picker.selectOption({ value: TECH });
  await expect(page.getByTestId('leave-unsaved')).toBeFocused();
  await checkAccessibility();
  await page.getByRole('button', { name: 'Keep my changes' }).click();
  await expect(picker).toHaveValue('company');
  await expect(area).toBeVisible();
  await picker.selectOption({ value: TECH });
  await page.getByRole('button', { name: 'Drop them' }).click();
  await expect(picker).toHaveValue(TECH);
  await expect(picker).toBeFocused();
  await expect(area).toHaveCount(0);
  expect(world.saves).toEqual([]);
});

test('while a save is on its way nothing is offered to be dropped, and an answer that is not clear is not called "not saved"', async ({
  page,
  checkAccessibility,
}) => {
  const world = newWorld();
  await mockServer(page, world, 'contractor_admin');
  let arrive = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  await page.route(`${API_ORIGIN}/api/v1/contractors/${ORG}/service-zones`, async (route) => {
    if (route.request().method() === 'GET') return route.fallback();
    world.saves.push({ scope: 'company', body: route.request().postDataJSON(), key: undefined });
    await held;
    return answer(route, 500, refusal('INTERNAL_UNEXPECTED'));
  });
  await signIn(page);
  await openZones(page);
  const picker = page.getByLabel('Show service areas for');
  const question = page.getByTestId('leave-unsaved');
  const wait = page.getByTestId('leave-wait');
  await addArea(page, '55501');
  await page.getByRole('button', { name: 'Save service areas' }).click();
  await expect.poll(() => world.saves.length).toBeGreaterThan(0);
  await picker.selectOption({ value: TECH });
  await expect(wait).toContainText('being saved');
  await expect(question).toHaveCount(0);
  await expect(picker).toHaveValue('company');
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Support' })
    .click();
  await expect(wait).toBeVisible();
  await expect(question).toHaveCount(0);
  await expect(page).toHaveURL(/\/service-zones$/);
  arrive();
  await expect(page.getByTestId('command-failure')).toBeVisible();
  await expect(wait).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText('not saved');
  await expect(
    page.getByText('We could not confirm whether your changes were saved.'),
  ).toBeVisible();
  await picker.selectOption({ value: TECH });
  await expect(question).toContainText('We could not confirm whether');
  await expect(page.locator('main')).not.toContainText('not saved');
  await checkAccessibility();
  await page.getByRole('button', { name: 'Go on' }).click();
  await expect(picker).toHaveValue(TECH);
  await expect(picker).toBeFocused();
});

test('areas changed after a save without a clear answer: the page says both, and the next save shows what holds', async ({
  page,
}) => {
  const world = newWorld();
  world.loseAnswer = true;
  await mockServer(page, world, 'contractor_admin');
  await signIn(page);
  await openZones(page);
  const picker = page.getByLabel('Show service areas for');
  const question = page.getByTestId('leave-unsaved');
  const save = page.getByRole('button', { name: 'Save service areas' });
  await addArea(page, '55501');
  await save.click();
  await expect(
    page.getByText('We could not confirm whether your changes were saved.'),
  ).toBeVisible();
  await addArea(page, '55502');
  await expect(
    page.getByText(
      'We could not confirm an earlier save. What you changed after it is not saved yet.',
    ),
  ).toBeVisible();
  await picker.selectOption({ value: TECH });
  await expect(question).toContainText(
    'We could not confirm an earlier save. What you changed after it is not saved and will be lost.',
  );
  await page.getByRole('button', { name: 'Keep my changes' }).click();
  await expect(page.getByTestId('zone-row')).toHaveCount(2);
  // the first save was carried out after all: this one is another request, and meets its version
  await save.click();
  await expect(page.locator('[data-state="conflict"]')).toBeVisible();
  await expect(page.getByTestId('zone-row')).toHaveCount(1);
  await expect(page.locator('main')).not.toContainText('We could not confirm');
  expect(world.saves.map((one) => one.key)).toHaveLength(2);
  expect(world.saves[0]?.key).not.toBe(world.saves[1]?.key);
  await picker.selectOption({ value: TECH });
  await expect(question).toHaveCount(0);
  await expect(picker).toHaveValue(TECH);
});

test('the same areas saved again after a save without a clear answer are the same request', async ({
  page,
}) => {
  const world = newWorld();
  world.loseAnswer = true;
  await mockServer(page, world, 'contractor_admin');
  await signIn(page);
  await openZones(page);
  const save = page.getByRole('button', { name: 'Save service areas' });
  await addArea(page, '55501');
  await save.click();
  await expect(
    page.getByText('We could not confirm whether your changes were saved.'),
  ).toBeVisible();
  await save.click();
  await expect(page.getByTestId('zones-saved')).toBeVisible();
  await expect(page.getByTestId('zone-row')).toHaveCount(1);
  expect(world.saves).toHaveLength(2);
  expect(world.saves[0]?.key).toBe(world.saves[1]?.key);
  expect(world.version).toBe(5); // carried out once
});

test('the areas as they were loaded can be saved after a save without a clear answer, and are waited for like any other', async ({
  page,
}) => {
  const world = newWorld();
  world.refuseSave = { status: 500, body: refusal('INTERNAL_UNEXPECTED') };
  await mockServer(page, world, 'contractor_admin');
  let hold: (() => void) | undefined;
  let holding = false;
  await page.route(`${API_ORIGIN}/api/v1/contractors/${ORG}/service-zones`, async (route) => {
    if (route.request().method() !== 'GET' && holding) {
      await new Promise<void>((resolve) => {
        hold = resolve;
      });
    }
    await route.fallback();
  });
  await signIn(page);
  await openZones(page);
  const picker = page.getByLabel('Show service areas for');
  const save = page.getByRole('button', { name: 'Save service areas' });
  await addArea(page, '55501');
  await save.click();
  await expect(
    page.getByText('We could not confirm whether your changes were saved.'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Remove Fixture region ZIP 55501' }).click();
  holding = true;
  world.refuseSave = { status: 500, body: refusal('INTERNAL_UNEXPECTED') };
  await save.click();
  await expect(page.getByText('Saving your changes.')).toBeVisible();
  await picker.selectOption({ value: TECH });
  await expect(page.getByTestId('leave-wait')).toBeVisible();
  await expect(picker).toHaveValue('company');
  holding = false;
  await expect.poll(() => hold !== undefined).toBe(true);
  hold?.();
  // unclear too: it can be sent again, and it is not left without a word
  await expect(
    page.getByText('We could not confirm whether your changes were saved.'),
  ).toBeVisible();
  await expect(save).toBeEnabled();
  await picker.selectOption({ value: TECH });
  await expect(page.getByTestId('leave-unsaved')).toBeVisible();
  await page.getByRole('button', { name: 'Stay here' }).click();
  await save.click();
  await expect(page.getByTestId('zones-saved')).toBeVisible();
  expect(world.company).toEqual([]);
});

test('a refused save says nothing of an earlier one without a clear answer', async ({ page }) => {
  const world = newWorld();
  world.loseAnswer = true;
  await mockServer(page, world, 'contractor_admin');
  await signIn(page);
  await openZones(page);
  const save = page.getByRole('button', { name: 'Save service areas' });
  await addArea(page, '55501');
  await save.click();
  await expect(
    page.getByText('We could not confirm whether your changes were saved.'),
  ).toBeVisible();
  await addArea(page, '55502');
  world.refuseSave = { status: 403, body: refusal('AUTH_FORBIDDEN') };
  await save.click();
  await expect(page.locator('[data-state="forbidden"]')).toBeVisible();
  await expect(
    page.getByText(
      'We could not confirm an earlier save. What you changed after it is not saved yet.',
    ),
  ).toBeVisible();
  await page.getByLabel('Show service areas for').selectOption({ value: TECH });
  await expect(page.getByTestId('leave-unsaved')).toContainText(
    'What you changed after it is not saved and will be lost.',
  );
});

test('on a phone, another page pressed while a save is on its way: the answer is on the screen', async ({
  page,
}) => {
  const world = newWorld();
  await mockServer(page, world, 'contractor_admin');
  await page.route(`${API_ORIGIN}/api/v1/contractors/${ORG}/service-zones`, async (route) => {
    if (route.request().method() === 'GET') await route.fallback();
  });
  await signIn(page);
  await openZones(page);
  await page.setViewportSize({ width: 390, height: 700 });
  await addArea(page, '55501');
  await page.getByRole('button', { name: 'Save service areas' }).click();
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('link', { name: 'Support', exact: true }).click();
  await expect(page.getByTestId('leave-wait')).toBeInViewport({ ratio: 0.9 });
  await expect(page).toHaveURL(/\/service-zones$/);
});

test('another page of the menu asks first while areas are not saved', async ({ page }) => {
  const world = newWorld();
  await mockServer(page, world, 'contractor_admin');
  await signIn(page);
  await openZones(page);
  await addArea(page, '55501');
  const area = page.getByRole('button', { name: 'Remove Fixture region ZIP 55501' });
  const support = page.getByRole('navigation', { name: 'Main' }).getByRole('link', {
    name: 'Support',
  });
  await support.click();
  const question = page.getByTestId('leave-unsaved');
  await expect(question).toBeFocused();
  await expect(question).toContainText('Leaving this page drops them.');
  await expect(page).toHaveURL(/\/service-zones$/);
  await page.getByRole('button', { name: 'Keep my changes' }).click();
  await expect(question).toHaveCount(0);
  await expect(area).toBeVisible();
  const save = page.getByRole('button', { name: 'Save service areas' });
  await expect(save).toBeFocused();
  await support.click();
  await page.getByRole('button', { name: 'Drop them' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Support' })).toBeVisible();
  // an administrator is offered what they can look up
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(3);
  expect(world.saves).toEqual([]);
  // once saved, nothing is asked
  await page.goBack();
  await addArea(page, '55502');
  await save.click();
  await expect(page.getByTestId('zones-saved')).toBeVisible();
  await support.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Support' })).toBeVisible();
});

test('technicians on a later page of the list can be chosen too', async ({ page }) => {
  await mockServer(page, newWorld(), 'contractor_admin');
  const other = '12345678-1111-4111-8111-111111111111';
  await page.route(`${API_ORIGIN}/api/v1/contractors/${ORG}/technicians*`, async (route) => {
    if (new URL(route.request().url()).searchParams.get('after') === other) return route.fallback();
    return answer(route, 200, {
      data: {
        contractor_id: ORG,
        technicians: [
          {
            id: other,
            contractor_id: ORG,
            version: 1,
            status: 'ACTIVE',
            status_changed_at: '2026-11-01T00:00:00.000Z',
            service_profile_approved: true,
          },
        ],
        next_after: other,
      },
      meta,
    });
  });
  await signIn(page);
  await openZones(page);
  await expect(page.getByLabel('Show service areas for').getByRole('option')).toHaveText([
    'The company',
    // the first answer is one from before the days were part of it
    'Technician, 12345678',
    'Profile started Oct 30, 2026, abcdef12',
  ]);
});

test('technicians that cannot be listed are said to be missing, and can be read again', async ({
  page,
}) => {
  const world = newWorld();
  await mockServer(page, world, 'contractor_admin');
  let down = true;
  await page.route(`${API_ORIGIN}/api/v1/contractors/${ORG}/technicians*`, (route) =>
    down ? answer(route, 503, refusal('SERVICE_UNAVAILABLE')) : route.fallback(),
  );
  await signIn(page);
  await openZones(page);
  await expect(page.getByTestId('scope-unread')).toBeVisible();
  down = false;
  await page.getByTestId('scope-unread').getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('scope-unread')).toHaveCount(0);
  await expect(page.getByLabel('Show service areas for').getByRole('option')).toHaveCount(2);
});
