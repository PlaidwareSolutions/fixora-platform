import { readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Page } from '@playwright/test';

import {
  DESKTOP,
  PHONE,
  axe,
  errorAssociation,
  keyboard,
  liveRegions,
  moving,
  reducedMotionGuard,
  structural,
} from '../harness/a11y-baseline.js';
import { transientContrast } from '../harness/a11y-contrast.js';
import {
  FIXTURE_SESSION_KEY,
  api,
  createHouseholdFor,
  createPropertyFor,
  data,
  ensureFixtureZone,
  expect,
  failProvider,
  mintPlatformAdmin,
  mintPrincipal,
  readyCase,
  registerFor,
  restoreProvider,
  scriptSafety,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-HO-020 AC-1: the agreed accessibility checks (plan D-2, A1 to A10) on the homeowner screens
 * that need no booked visit, against the REAL E2E composition: no `page.route` in this file. The
 * service screens (scope, scope change, completion with sign-off and feedback, the request page)
 * are `ho-020-a11y-service-live.spec.ts`, in the `technician` project for its visit fixtures.
 * Widths: 320 x 640 (the reflow floor; the homeowner app is phone first, CES section 23) and
 * 1280 x 800. Only what is tested here is claimed (plan G-HO-020-1 holds the manual pass).
 */

interface World {
  readonly owner: TestPrincipal;
  readonly householdId: string;
  readonly propertyId: string;
  readonly equipmentId: string;
  readonly draftCaseId: string;
  readonly reader: TestPrincipal;
  readonly readyCaseId: string;
  readonly readerPropertyId: string;
  readonly fresh: TestPrincipal;
  readonly unverified: TestPrincipal;
}

type Persona = 'none' | 'owner' | 'reader' | 'fresh' | 'unverified';

interface Screen {
  readonly page: string;
  readonly state: string;
  readonly persona: Persona;
  readonly path: (w: World) => string;
  /** The locator of the state this row audits: it must be visible before any check runs. */
  readonly marker: string;
  readonly after?: (page: Page) => Promise<void>;
  /**
   * A form the app validates itself (`noValidate`): its submit, pressed with nothing entered (A7,
   * A8). The code and password steps after sign-up and reset need the sign-in provider's stand-in:
   * their rows are in `ho-021-password.spec.ts`.
   */
  readonly submit?: string;
  /** A signed-in page of words only: it has no read that could fail. */
  readonly readsNothing?: true;
  /** The row shows a transient state (loading, empty, refused, an outcome): it must be live (A8). */
  readonly announces?: true;
}

const h1 = (text: string): string => `main h1:text-is("${text}")`;

const SCREENS: readonly Screen[] = [
  // signed out
  { page: '/', state: 'landing', persona: 'none', path: () => '/', marker: 'main h1' },
  {
    page: '/sign-in',
    state: 'sign-in methods',
    persona: 'none',
    path: () => '/sign-in',
    marker: h1('Sign in'),
    submit: 'main form button[type="submit"]',
  },
  {
    page: '/sign-up',
    state: 'email step',
    persona: 'none',
    path: () => '/sign-up',
    marker: h1('Create an account'),
    submit: 'main form button[type="submit"]',
  },
  {
    page: '/forgot-password',
    state: 'email step',
    persona: 'none',
    path: () => '/forgot-password',
    marker: h1('Reset your password'),
    submit: 'main form button[type="submit"]',
  },
  {
    page: '/reset-password',
    state: 'no token: the link no longer works',
    persona: 'none',
    path: () => '/reset-password',
    marker: 'main [data-state="code_expired"]',
    announces: true,
  },
  {
    page: '/support',
    state: 'support and "About this app"',
    persona: 'none',
    path: () => '/support',
    marker: h1('Support'),
  },
  {
    // the return of a provider sign-in, opened without one: the failure a person can be left on
    page: '/auth/callback',
    state: 'the sign-in could not be completed',
    persona: 'none',
    path: () => '/auth/callback?token=x',
    marker: 'main [role="alert"][data-state]',
    announces: true,
  },
  {
    // a static page: what a suspended or closed account is sent to
    page: '/account/restricted',
    state: 'the account is restricted',
    persona: 'none',
    path: () => '/account/restricted',
    marker: h1('Your account is restricted'),
  },
  // registered, nothing accepted yet; and not yet verified
  {
    page: '/onboarding/terms',
    state: 'the terms to accept',
    persona: 'fresh',
    path: () => '/onboarding/terms',
    marker: 'main h1',
  },
  {
    page: '/account/pending',
    state: 'verification pending',
    persona: 'unverified',
    path: () => '/account/pending',
    marker: 'main h1',
  },
  // a household with one home
  {
    page: '/home',
    state: 'household and home',
    persona: 'owner',
    path: () => '/home',
    marker: '[data-testid="household-role"]',
  },
  {
    page: '/calendar',
    state: 'no visit scheduled',
    persona: 'owner',
    path: () => '/calendar',
    marker: 'main [data-testid="calendar-empty"]',
    announces: true,
  },
  {
    page: '/welcome',
    state: 'the first step',
    persona: 'owner',
    path: () => '/welcome',
    marker: '[data-testid="tour"][data-step="1"]',
    readsNothing: true,
  },
  {
    page: '/services',
    state: 'an open case',
    persona: 'owner',
    path: () => '/services',
    marker: '[data-testid="service-row"]',
  },
  {
    page: '/households/[householdId]',
    state: 'household members',
    persona: 'owner',
    path: (w) => `/households/${w.householdId}`,
    marker: '[data-testid="member-count"]',
  },
  {
    page: '/onboarding/household',
    state: 'household already created: goes to home',
    persona: 'owner',
    path: () => '/onboarding/household',
    // the page draws its form for a moment, then replaces itself with /home: wait for where it settles
    marker: '[data-testid="household-role"]',
  },
  {
    page: '/property',
    state: 'dashboard with one system',
    persona: 'owner',
    path: (w) => `/property?property=${w.propertyId}`,
    marker: '[data-testid="history-link"]',
  },
  {
    page: '/property/equipment',
    state: 'equipment list',
    persona: 'owner',
    path: (w) => `/property/equipment?property=${w.propertyId}`,
    marker: h1('Equipment'),
  },
  {
    page: '/property/equipment/[equipmentId]',
    state: 'one equipment item',
    persona: 'owner',
    path: (w) => `/property/equipment/${w.equipmentId}?property=${w.propertyId}`,
    marker: 'main h1',
  },
  {
    page: '/property/equipment/[equipmentId]/edit',
    state: 'model and serial number form',
    persona: 'owner',
    path: (w) => `/property/equipment/${w.equipmentId}/edit?property=${w.propertyId}`,
    marker: h1('Correct model and serial number'),
  },
  {
    page: '/property/address',
    state: 'saved address in the form',
    persona: 'owner',
    path: (w) => `/property/address?property=${w.propertyId}`,
    marker: h1('Change the address'),
  },
  {
    page: '/property/onboard',
    state: 'address form',
    persona: 'owner',
    path: () => '/property/onboard',
    marker: h1('Add your home'),
    submit: 'main form button[type="submit"]',
  },
  {
    page: '/property/onboard/equipment',
    state: 'equipment step',
    persona: 'owner',
    path: (w) => `/property/onboard/equipment?property=${w.propertyId}`,
    marker: h1('Tell us about your equipment'),
  },
  {
    page: '/property/onboard/done',
    state: 'home added',
    persona: 'owner',
    path: (w) => `/property/onboard/done?property=${w.propertyId}`,
    marker: '[data-testid="done"]',
  },
  {
    page: '/waitlist',
    state: 'no entries',
    persona: 'owner',
    path: () => '/waitlist',
    marker: '[data-testid="no-entries"]',
  },
  {
    page: '/diagnose',
    state: 'start a diagnosis',
    persona: 'owner',
    path: (w) => `/diagnose?property=${w.propertyId}`,
    marker: h1('Start a diagnosis'),
  },
  {
    page: '/diagnose/intake',
    state: 'the questions of a draft case',
    persona: 'owner',
    path: (w) => `/diagnose/intake?case=${w.draftCaseId}`,
    marker: 'main form',
    submit: 'main form button[type="submit"]',
  },
  {
    page: '/diagnose/capture',
    state: 'capture of a draft case',
    persona: 'owner',
    path: (w) => `/diagnose/capture?case=${w.draftCaseId}`,
    marker: 'main h1',
  },
  {
    page: '/diagnose/status',
    state: 'a case not sent',
    persona: 'owner',
    path: (w) => `/diagnose/status?case=${w.draftCaseId}`,
    marker: 'main h1',
  },
  {
    page: '/diagnose/result',
    state: 'a reviewed result, ready',
    persona: 'reader',
    path: (w) => `/diagnose/result?case=${w.readyCaseId}`,
    marker: 'main h1',
  },
  {
    page: '/history',
    state: 'no completed work',
    persona: 'owner',
    path: (w) => `/history?property=${w.propertyId}`,
    marker: '[data-testid="history-empty"]',
  },
  {
    page: '/maintenance',
    state: 'no records, the add forms',
    persona: 'owner',
    path: (w) => `/maintenance?property=${w.propertyId}`,
    marker: '[data-testid="records-empty"]',
    announces: true,
  },
  {
    page: '/maintenance',
    state: 'the maintenance form open',
    persona: 'owner',
    path: (w) => `/maintenance?property=${w.propertyId}`,
    marker: '[data-testid="record-review"]',
    after: async (page) => {
      await page.getByTestId('record-open-form').first().click();
    },
    submit: '[data-testid="record-review"]',
  },
  {
    page: '/notifications',
    state: 'no notices',
    persona: 'owner',
    path: () => '/notifications',
    marker: '[data-testid="inbox-empty"]',
    announces: true,
  },
  {
    page: '/account',
    state: 'homes, household, appearance, sign out',
    persona: 'owner',
    path: () => '/account',
    marker: '[data-testid="account-passport"]',
  },
  {
    page: '/account/preferences',
    state: 'the choices the server states',
    persona: 'owner',
    path: () => '/account/preferences',
    marker: '[data-testid="preference-list"]',
  },
  {
    page: '/account/privacy',
    state: 'consents, export, deletion, close',
    persona: 'owner',
    path: () => '/account/privacy',
    marker: '[data-testid="consents"]',
  },
  {
    page: '/account/passkeys',
    state: 'no passkeys',
    persona: 'owner',
    path: () => '/account/passkeys',
    marker: 'main [data-state="empty"]',
    announces: true,
  },
  {
    page: '/property/equipment',
    state: 'no systems recorded',
    persona: 'reader',
    path: (w) => `/property/equipment?property=${w.readerPropertyId}`,
    marker: 'main [data-state="empty"]',
    announces: true,
  },
  // one refusal per family of read (the shared state view)
  {
    page: '/households/[householdId]',
    state: 'refused: not your household',
    persona: 'owner',
    path: () => `/households/${STRANGER}`,
    marker: 'main [role="alert"][data-state]',
    announces: true,
  },
  {
    page: '/property',
    state: 'refused: not your home',
    persona: 'owner',
    path: () => `/property?property=${STRANGER}`,
    marker: 'main [role="alert"][data-state]',
    announces: true,
  },
  {
    page: '/diagnose/status',
    state: 'refused: no such case',
    persona: 'owner',
    path: () => `/diagnose/status?case=${STRANGER}`,
    marker: 'main [role="alert"][data-state]',
    announces: true,
  },
  {
    page: '/property/equipment',
    state: 'refused: not your home',
    persona: 'owner',
    path: () => `/property/equipment?property=${STRANGER}`,
    marker: 'main [role="alert"][data-state]',
    announces: true,
  },
  {
    page: '/property/equipment/[equipmentId]',
    state: 'refused: not your home',
    persona: 'owner',
    path: () => `/property/equipment/${STRANGER}?property=${STRANGER}`,
    marker: 'main [role="alert"][data-state]',
    announces: true,
  },
  {
    page: '/property/address',
    state: 'refused: not your home',
    persona: 'owner',
    path: () => `/property/address?property=${STRANGER}`,
    marker: 'main [role="alert"][data-state]',
    announces: true,
  },
  {
    page: '/property/equipment/[equipmentId]/edit',
    state: 'refused: not your home',
    persona: 'owner',
    path: () => `/property/equipment/${STRANGER}/edit?property=${STRANGER}`,
    marker: 'main [role="alert"][data-state]',
    announces: true,
  },
  {
    page: '/property/onboard/equipment',
    state: 'refused: not your home',
    persona: 'owner',
    path: () => `/property/onboard/equipment?property=${STRANGER}`,
    marker: 'main [role="alert"][data-state]',
    announces: true,
  },
  {
    page: '/property/onboard/done',
    state: 'refused: not your home',
    persona: 'owner',
    path: () => `/property/onboard/done?property=${STRANGER}`,
    marker: 'main [role="alert"][data-state]',
    announces: true,
  },
  {
    page: '/diagnose/intake',
    state: 'refused: no such case',
    persona: 'owner',
    path: () => `/diagnose/intake?case=${STRANGER}`,
    marker: 'main [role="alert"][data-state]',
    announces: true,
  },
  {
    page: '/diagnose/capture',
    state: 'refused: no such case',
    persona: 'owner',
    path: () => `/diagnose/capture?case=${STRANGER}`,
    marker: 'main [role="alert"][data-state]',
    announces: true,
  },
  {
    page: '/diagnose/result',
    state: 'refused: no such case',
    persona: 'owner',
    path: () => `/diagnose/result?case=${STRANGER}`,
    marker: 'main [role="alert"][data-state]',
    announces: true,
  },
  {
    page: '/diagnose/book',
    state: 'refused: no such case',
    persona: 'owner',
    path: () => `/diagnose/book?case=${STRANGER}`,
    marker: 'main [role="alert"][data-state]',
    announces: true,
  },
  {
    page: '/maintenance',
    state: 'refused: not your home',
    persona: 'owner',
    path: () => `/maintenance?property=${STRANGER}`,
    marker: 'main [role="alert"][data-state]',
    announces: true,
  },
  {
    page: '/history',
    state: 'refused: not your home',
    persona: 'owner',
    path: () => `/history?property=${STRANGER}`,
    marker: 'main [role="alert"][data-state]',
    announces: true,
  },
  {
    // FIX-HO-013 D-15: the payment page; its other states are audited by ho-013-payment-states
    page: '/service/[requestId]/payment',
    state: 'refused: no such request',
    persona: 'owner',
    path: () => `/service/${STRANGER}/payment`,
    marker: 'main [role="alert"][data-state]',
    announces: true,
  },
];

const STRANGER = '0d0d0d0d-0000-4000-8000-00000000abcd';

/** With this spec's rows, every `page.tsx` of the app: none is left out (plan G-HO-020-3, closed). */
const SERVICE_PAGES = [
  '/diagnose/request',
  '/service/[requestId]/scope',
  '/service/[requestId]/scope-change',
  '/service/[requestId]/complete',
];

async function signIn(page: Page, token: string): Promise<void> {
  await page.goto('/health');
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, token] as const,
  );
}

async function seed(): Promise<World> {
  await ensureFixtureZone();
  const owner = await mintPrincipal('homeowner');
  const householdId = await createHouseholdFor(owner);
  const propertyId = await createPropertyFor(owner, householdId);
  const system = data<{ version: number; system: { system_id: string } }>(
    await api(owner, 'POST', `/properties/${propertyId}/systems`, {
      expected_version: 1,
      category_key: 'heating_cooling',
    }),
    201,
    'addPropertySystem',
  );
  const equipment = data<{ equipment: { equipment_id: string } }>(
    await api(owner, 'POST', `/properties/${propertyId}/equipment`, {
      expected_version: system.version,
      system_id: system.system.system_id,
      category_key: 'furnace',
    }),
    201,
    'addEquipment',
  );
  await scriptSafety('allow');
  const draft = data<{ diagnostic_case_id: string }>(
    await api(owner, 'POST', '/diagnostics', { property_id: propertyId }),
    201,
    'createDiagnosticCase',
  );
  const reader = await mintPrincipal('homeowner');
  const readyCaseId = await readyCase(reader, await mintPlatformAdmin());
  const readerCase = data<{ property_id: string }>(
    await api(reader, 'GET', `/diagnostics/${readyCaseId}`),
    200,
    'getDiagnosticCase',
  );
  const fresh = await mintPrincipal('homeowner');
  await registerFor(fresh);
  const unverified = await mintPrincipal('homeowner-unverified');
  await registerFor(unverified);
  return {
    owner,
    householdId,
    propertyId,
    equipmentId: equipment.equipment.equipment_id,
    draftCaseId: draft.diagnostic_case_id,
    reader,
    readyCaseId,
    readerPropertyId: readerCase.property_id,
    fresh,
    unverified,
  };
}

test.describe('FIX-HO-020 accessibility baseline of the homeowner screens (no visit needed)', () => {
  test.setTimeout(180_000);
  let world: World | undefined;

  test.beforeAll(async () => {
    test.setTimeout(240_000);
    world = await seed();
  });

  async function open(page: Page, screen: Screen): Promise<void> {
    const w = world;
    if (w === undefined) throw new Error('the world was not seeded');
    const person =
      screen.persona === 'owner'
        ? w.owner
        : screen.persona === 'reader'
          ? w.reader
          : screen.persona === 'fresh'
            ? w.fresh
            : screen.persona === 'unverified'
              ? w.unverified
              : undefined;
    if (person === undefined) {
      await page.goto('/health');
      await page.evaluate(() => {
        sessionStorage.clear();
      });
    } else {
      await signIn(page, person.token);
    }
    await page.goto(screen.path(w));
    // loaded: the page heading, or the state this row names (a page without an h1 then fails A4)
    await expect(page.locator(`main h1, ${screen.marker}`).first()).toBeVisible();
    await screen.after?.(page);
    // the row audits the state it names, never another one
    await expect(page.locator(screen.marker).first()).toBeVisible();
  }

  test('the tables of the two specs cover every page of the app', () => {
    const app = resolve(
      dirname(fileURLToPath(import.meta.url)),
      '../../../../apps/homeowner/src/app',
    );
    const pages = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) return pages(full);
        if (entry.name !== 'page.tsx') return [];
        return [`/${relative(app, dir).split(sep).filter(Boolean).join('/')}`];
      });
    const covered = new Set([...SCREENS.map((s) => s.page), ...SERVICE_PAGES]);
    expect([...covered].sort()).toEqual(pages(app).sort());
  });

  for (const screen of SCREENS) {
    for (const [width, viewport] of [
      ['320', PHONE],
      ['1280', DESKTOP],
    ] as const) {
      test(`A1 to A5, A10 at ${width}: ${screen.page} (${screen.state})`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await open(page, screen);
        expect(await axe(page)).toEqual([]);
        expect(await structural(page, viewport === PHONE)).toEqual([]);
      });
    }
  }

  for (const screen of SCREENS) {
    test(`A6 keyboard and focus at 1280: ${screen.page} (${screen.state})`, async ({ page }) => {
      await page.setViewportSize(DESKTOP);
      await open(page, screen);
      expect(await keyboard(page)).toEqual([]);
    });
  }

  for (const screen of SCREENS.filter((s) => s.submit !== undefined)) {
    test(`A7, A8 error association and announcement: ${screen.page} (${screen.state})`, async ({
      page,
    }) => {
      await page.setViewportSize(PHONE);
      await open(page, screen);
      await page
        .locator(screen.submit ?? '')
        .first()
        .click();
      expect(await errorAssociation(page)).toEqual([]);
      expect(await axe(page)).toEqual([]);
    });
  }

  test('A1 to A5, A8 when a screen cannot be read: every signed-in page keeps one heading and says so in a live region', async ({
    page,
  }) => {
    const w = world;
    if (w === undefined) throw new Error('the world was not seeded');
    // the real server, with its sign-in check unable to answer: every read of every page fails
    const problems: string[] = [];
    await signIn(page, w.owner.token);
    await failProvider();
    try {
      const paths = new Map([
        ...SCREENS.filter((s) => s.persona !== 'none' && s.readsNothing !== true).map(
          (s) => [s.page, s.path(w)] as const,
        ),
        ...SERVICE_PAGES.map(
          (template) =>
            [
              template,
              template === '/diagnose/request'
                ? `/diagnose/request?request=${STRANGER}`
                : template.replace('[requestId]', STRANGER),
            ] as const,
        ),
      ]);
      for (const [template, path] of paths) {
        for (const viewport of [PHONE, DESKTOP]) {
          await page.setViewportSize(viewport);
          await page.goto(path);
          await expect(page.locator('main [role="alert"][data-state]').first()).toBeVisible();
          for (const found of [
            ...(await axe(page)),
            ...(await structural(page, viewport === PHONE)),
            ...((await liveRegions(page)) === 0 ? ['A8 no live region'] : []),
          ])
            problems.push(`${template} at ${String(viewport.width)}: ${found}`);
        }
      }
    } finally {
      await restoreProvider();
    }
    expect(problems).toEqual([]);
  });

  test('A8 status regions: every transient state (empty, refused, expired) is drawn in a live region', async ({
    page,
  }) => {
    const missing: string[] = [];
    for (const screen of SCREENS.filter((s) => s.announces === true)) {
      await open(page, screen);
      if ((await liveRegions(page)) === 0) missing.push(`${screen.page} (${screen.state})`);
    }
    expect(missing).toEqual([]);
  });

  test('A9 reduced motion: nothing moves under prefers-reduced-motion, and the guard is in the stylesheet', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const screen of SCREENS) {
      await open(page, screen);
      expect(await moving(page), screen.page).toEqual([]);
    }
    expect(await reducedMotionGuard(page)).toBe(true);
  });

  test('A7, A8 an address that is not one is refused in words, and the words go once it is changed', async ({
    page,
  }) => {
    for (const [path, id] of [
      ['/sign-up', '#sign-up-email'],
      ['/forgot-password', '#forgot-email'],
    ] as const) {
      await page.goto(path);
      await page.locator(id).fill('name at example');
      await page.locator('main form button[type="submit"]').first().click();
      await expect(page.locator('main [data-testid="field-error"]')).toHaveText(
        'Enter a full email address, for example name@example.com.',
      );
      await expect(page.locator(id)).toBeFocused();
      expect(await errorAssociation(page)).toEqual([]);
      await page.locator(id).fill('name@example.com');
      await expect(page.locator('main [data-testid="field-error"]')).toHaveCount(0);
      await expect(page.locator(id)).not.toHaveAttribute('aria-invalid');
    }
  });

  for (const look of ['light', 'dark'] as const) {
    test(`A11 contrast of controls pointed at, pressed and focused, ${look} look`, async ({
      page,
    }) => {
      test.setTimeout(600_000);
      await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: look });
      await page.setViewportSize(PHONE);
      const problems: string[] = [];
      for (const screen of SCREENS) {
        await open(page, screen);
        for (const found of await transientContrast(page, look))
          problems.push(`${screen.page} (${screen.state}): ${found}`);
      }
      expect(problems).toEqual([]);
    });
  }
});
