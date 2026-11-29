import type { Page } from '@playwright/test';

import {
  FIXTURE_SESSION_KEY,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  api,
  createHouseholdFor,
  createPropertyFor,
  data,
  ensureFixtureZone,
  expect,
  mintPlatformAdmin,
  mintPrincipal,
  retireSchedulingFixture,
  seedOffers,
  seedVisit,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-TECH-019 AC-1: the agreed accessibility checks (plan D-2, A1 to A10) on every Wave 5 technician
 * screen (plan D-1), against the REAL E2E composition: no `page.route` and no stub of the API origin
 * in this file (founder round 20). Two jobs are seeded through the real routes: one whose work order
 * is accepted (findings and the scope form), one at an arrived visit with the scope confirmed and the
 * work started (scope change, evidence, parts, completion, the appointment). Widths: 320 x 640 (the
 * reflow floor; the technician app is phone first) and 1280 x 800.
 *
 * Only what is tested here is claimed. What a browser cannot prove (a real screen reader, real
 * touch, the browser's own text resize, contrast of transient states) is G-TECH-019-1.
 */

const PHONE = { width: 320, height: 640 } as const;
const DESKTOP = { width: 1280, height: 800 } as const;
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

interface WorkOrder {
  readonly id: string;
  readonly version: number;
}
interface Job {
  readonly requestId: string;
  readonly technician: TestPrincipal;
  readonly workOrder: WorkOrder;
  readonly appointmentId?: string;
}

/** The Wave 5 pages of plan D-1, each of which the table below must visit. */
const WAVE_5_PAGES = [
  '/jobs/[requestId]/findings',
  '/jobs/[requestId]/scope',
  '/jobs/[requestId]/scope-change',
  '/jobs/[requestId]/evidence',
  '/jobs/[requestId]/parts',
  '/jobs/[requestId]/complete',
  '/credentials',
  '/home',
  '/sync',
  '/schedule/[appointmentId]',
];

interface Screen {
  /** The page template (plan D-1). */
  readonly page: string;
  /** What state of the screen this row shows. */
  readonly state: string;
  /** Which job, and the path. */
  readonly job: 'accepted' | 'started' | 'none';
  readonly path: (job: Job) => string;
  /** A locator that is visible once the screen has loaded its server read. */
  readonly ready: string;
  /** A form screen: its submit button, pressed with nothing typed (A7). */
  readonly submit?: string;
}

const SCREENS: readonly Screen[] = [
  {
    page: '/jobs/[requestId]/findings',
    state: 'form, no finding yet',
    job: 'accepted',
    path: (j) => `/jobs/${j.requestId}/findings`,
    ready: '[data-testid="finding-form"]',
    submit: '[data-testid="save-finding"]',
  },
  {
    page: '/jobs/[requestId]/scope',
    state: 'scope form with price',
    job: 'accepted',
    path: (j) => `/jobs/${j.requestId}/scope`,
    ready: '[data-testid="scope-form"]',
    submit: '[data-testid="confirm-scope"]',
  },
  {
    page: '/jobs/[requestId]/scope',
    state: 'scope confirmed, work started',
    job: 'started',
    path: (j) => `/jobs/${j.requestId}/scope`,
    ready: '[data-testid="scope-current"]',
  },
  {
    page: '/jobs/[requestId]/scope-change',
    state: 'proposal form',
    job: 'started',
    path: (j) => `/jobs/${j.requestId}/scope-change`,
    ready: 'main form',
    submit: 'main form button[type="submit"]',
  },
  {
    page: '/jobs/[requestId]/evidence',
    state: 'evidence rows and the add controls',
    job: 'started',
    path: (j) => `/jobs/${j.requestId}/evidence`,
    ready: 'main h1',
  },
  {
    page: '/jobs/[requestId]/parts',
    state: 'parts form',
    job: 'started',
    path: (j) => `/jobs/${j.requestId}/parts`,
    ready: 'main form',
    submit: 'main form button[type="submit"]',
  },
  {
    page: '/jobs/[requestId]/complete',
    state: 'completion check (conditions as configured)',
    job: 'started',
    path: (j) => `/jobs/${j.requestId}/complete`,
    ready: '[data-testid="completion-status-text"]',
  },
  {
    page: '/schedule/[appointmentId]',
    state: 'arrived visit',
    job: 'started',
    path: (j) => `/schedule/${j.appointmentId ?? ''}`,
    ready: 'main h1',
  },
  {
    page: '/credentials',
    state: 'credential status',
    job: 'started',
    path: () => '/credentials',
    ready: 'main h1',
  },
  {
    page: '/home',
    state: 'profile with credential alerts',
    job: 'started',
    path: () => '/home',
    ready: 'main h1',
  },
  {
    page: '/sync',
    state: 'nothing waiting',
    job: 'started',
    path: () => '/sync',
    ready: 'main h1',
  },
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

/** An accepted offer whose work order is accepted through the real route (tech-016's seeding). */
async function acceptedJob(): Promise<Job> {
  const owner = await mintPrincipal('homeowner');
  const householdId = await createHouseholdFor(owner);
  const propertyId = await createPropertyFor(owner, householdId);
  const world = await seedOffers(1, { requester: owner, propertyId });
  const seeded = world.offers[0];
  if (seeded === undefined) throw new Error('no offer was seeded');
  const { technician } = seeded;
  data(
    await api(technician, 'POST', `/technician/job-offers/${seeded.offerId}/accept`, {}),
    200,
    'acceptJobOffer',
  );
  const assignment = data<{ assignments: { id: string; service_request_id: string }[] }>(
    await api(technician, 'GET', '/technician/assignments'),
    200,
    'listMyAssignments',
  ).assignments.find((a) => a.service_request_id === world.requestId);
  if (assignment === undefined) throw new Error('the accepted job is not listed');
  const staff = await mintPlatformAdmin();
  const created = data<{ work_order: WorkOrder }>(
    await api(staff, 'POST', '/manage/work-orders', { assignment_id: assignment.id }),
    201,
    'createWorkOrder',
  ).work_order;
  const workOrder = data<{ work_order: WorkOrder }>(
    await api(technician, 'POST', `/technician/work-orders/${created.id}/accept`, {
      expected_version: created.version,
    }),
    200,
    'acceptWorkOrder',
  ).work_order;
  return { requestId: world.requestId, technician, workOrder };
}

/** An arrived visit, its work order accepted, the scope confirmed and the work started (tech-012's seeding). */
async function startedJob(): Promise<Job> {
  await ensureFixtureZone();
  const owner = await mintPrincipal('homeowner');
  const householdId = await createHouseholdFor(owner);
  const propertyId = await createPropertyFor(owner, householdId);
  const visit = await seedVisit({ requester: owner, propertyId });
  const assignment = data<{ assignments: { id: string; service_request_id: string }[] }>(
    await api(visit.technician, 'GET', '/technician/assignments'),
    200,
    'listMyAssignments',
  ).assignments.find((a) => a.service_request_id === visit.requestId);
  if (assignment === undefined) throw new Error('the accepted job is not listed');
  const staff = await mintPlatformAdmin();
  const made = data<{ work_order: WorkOrder }>(
    await api(staff, 'POST', '/manage/work-orders', { assignment_id: assignment.id }),
    201,
    'createWorkOrder',
  ).work_order;
  for (const step of ['en-route', 'arrived']) {
    data(
      await api(
        visit.technician,
        'POST',
        `/technician/appointments/${visit.appointmentId}/${step}`,
        {},
      ),
      200,
      step,
    );
  }
  const base = `/technician/work-orders/${made.id}`;
  let version = made.version;
  const step = async (operation: string, path: string, body: Record<string, unknown> = {}) => {
    version = data<{ work_order: WorkOrder }>(
      await api(visit.technician, 'POST', `${base}${path}`, { expected_version: version, ...body }),
      200,
      operation,
    ).work_order.version;
  };
  await step('acceptWorkOrder', '/accept');
  // FIX-TECH-021: every scope carries a price (TEST DATA)
  await step('confirmScopeV2', '/scope/confirm/v2', {
    work_description: `Replace the trap ${String(Date.now())}`,
    price: {
      lines: [{ kind: 'LABOR', amount: { amount_minor: 12550, currency: 'USD' } }],
      total: { amount_minor: 12550, currency: 'USD' },
    },
  });
  await step('startWork', '/start');
  return {
    requestId: visit.requestId,
    technician: visit.technician,
    workOrder: { id: made.id, version },
    appointmentId: visit.appointmentId,
  };
}

/** A1: axe, WCAG 2.0 to 2.2 A and AA, every violation named with its rule and its first target. */
async function axe(page: Page): Promise<string[]> {
  const { default: AxeBuilder } = await import('@axe-core/playwright');
  await expect(page).toHaveTitle(/\S/);
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  return results.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
  );
}

/** A2 to A5 and A10 in the page: problems found, as text (empty when the screen passes). */
async function structural(page: Page, phone: boolean): Promise<string[]> {
  return page.evaluate((isPhone) => {
    const problems: string[] = [];
    const visible = (el: Element): boolean => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        style.visibility !== 'hidden' &&
        style.display !== 'none'
      );
    };
    const describe = (el: Element): string =>
      `${el.tagName.toLowerCase()}${el.id === '' ? '' : `#${el.id}`}[${el.textContent.trim().slice(0, 30)}]`;
    // A2 reflow
    if (isPhone && document.documentElement.scrollWidth > window.innerWidth) {
      problems.push(
        `A2 horizontal scroll: ${String(document.documentElement.scrollWidth)} > ${String(window.innerWidth)}`,
      );
    }
    // A3 touch targets (phone): stand-alone controls at least 44 x 44; a link inside a sentence is exempt
    if (isPhone) {
      const controls = document.querySelectorAll(
        'a[href], button, select, textarea, summary, input:not([type="radio"]):not([type="checkbox"]):not([type="hidden"])',
      );
      for (const el of controls) {
        if (!visible(el) || el.classList.contains('skip')) continue;
        if (el.tagName === 'A') {
          const parent = el.parentElement;
          const own = el.textContent.trim();
          const around = (parent?.textContent ?? '').trim();
          if (parent !== null && around !== own) continue; // inside a sentence (WCAG 2.5.8 inline exception)
        }
        const rect = el.getBoundingClientRect();
        if (rect.height < 44 || rect.width < 44) {
          problems.push(
            `A3 target ${describe(el)} ${String(Math.round(rect.width))}x${String(Math.round(rect.height))}`,
          );
        }
      }
    }
    // A4 structure
    const h1 = [...document.querySelectorAll('h1')].filter(visible);
    if (h1.length !== 1) problems.push(`A4 h1 count ${String(h1.length)}`);
    let last = 0;
    for (const heading of document.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
      if (!visible(heading)) continue;
      const level = Number(heading.tagName.slice(1));
      if (last !== 0 && level > last + 1)
        problems.push(`A4 heading skips ${String(last)} to ${String(level)}: ${describe(heading)}`);
      last = level;
    }
    if (document.querySelectorAll('main').length !== 1) problems.push('A4 main count');
    const nav = document.querySelector('nav');
    if (nav?.getAttribute('aria-label') === null || nav === null)
      problems.push('A4 nav without a name');
    if ((document.documentElement.getAttribute('lang') ?? '') === '') problems.push('A4 html lang');
    // A5 labels: every visible control has an accessible name (its label, aria-label or aria-labelledby)
    for (const el of document.querySelectorAll('input:not([type="hidden"]), select, textarea')) {
      if (!visible(el)) continue;
      const input = el as HTMLInputElement;
      const named =
        (input.labels !== null && input.labels.length > 0) ||
        (el.getAttribute('aria-label') ?? '') !== '' ||
        (el.getAttribute('aria-labelledby') ?? '') !== '';
      if (!named) problems.push(`A5 unnamed control ${describe(el)}`);
    }
    // A6 (static half): no positive tabindex
    for (const el of document.querySelectorAll('[tabindex]')) {
      if (Number(el.getAttribute('tabindex')) > 0)
        problems.push(`A6 positive tabindex ${describe(el)}`);
    }
    // A10 media alternatives
    for (const img of document.querySelectorAll('img')) {
      if ((img.getAttribute('alt') ?? '').trim() === '') problems.push('A10 img without alt');
    }
    for (const video of document.querySelectorAll('video')) {
      if (video.querySelector('track[kind="captions"]') === null)
        problems.push('A10 video without captions track');
    }
    return problems;
  }, phone);
}

test.describe('FIX-TECH-019 accessibility baseline of the Wave 5 technician screens', () => {
  test.setTimeout(240_000);
  const jobs: { accepted?: Job; started?: Job } = {};

  test.beforeAll(async () => {
    test.setTimeout(240_000);
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
    jobs.accepted = await acceptedJob();
    jobs.started = await startedJob();
  });

  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  const jobOf = (screen: Screen): Job => {
    const job = screen.job === 'accepted' ? jobs.accepted : jobs.started;
    if (job === undefined) throw new Error('the jobs were not seeded');
    return job;
  };

  async function open(page: Page, screen: Screen): Promise<void> {
    const job = jobOf(screen);
    await signIn(page, job.technician.token);
    await page.goto(screen.path(job));
    await expect(page.locator(screen.ready).first()).toBeVisible();
  }

  test('the table visits every Wave 5 page of plan D-1', () => {
    expect([...new Set(SCREENS.map((s) => s.page))].sort()).toEqual([...WAVE_5_PAGES].sort());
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
      await page.locator('body').focus();
      await page.evaluate(() => {
        (document.activeElement as HTMLElement | null)?.blur();
      });
      // the skip link is the first Tab stop and moves on into main
      await page.keyboard.press('Tab');
      await expect(page.locator('a.skip')).toBeFocused();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Tab');
      // past the header: the first control of main, or the footer when main has none
      expect(
        await page.evaluate(() => {
          const el = document.activeElement;
          return (
            el !== null && el.closest('header') === null && el.closest('main, footer') !== null
          );
        }),
      ).toBe(true);
      // every Tab stop shows a visible focus indicator
      const missing: string[] = [];
      await page.evaluate(() => {
        (document.activeElement as HTMLElement | null)?.blur();
      });
      for (let n = 0; n < 40; n += 1) {
        await page.keyboard.press('Tab');
        const stop = await page.evaluate(() => {
          const el = document.activeElement;
          if (el === null || el === document.body) return null;
          const style = getComputedStyle(el);
          const ring =
            (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0) ||
            style.boxShadow !== 'none';
          return {
            ring,
            what: `${el.tagName.toLowerCase()}[${el.textContent.trim().slice(0, 30)}]`,
          };
        });
        if (stop === null) break;
        if (!stop.ring) missing.push(stop.what);
      }
      expect(missing).toEqual([]);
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
      const invalid = page.locator('main [aria-invalid="true"]');
      await expect(invalid.first()).toBeVisible();
      const problems = await page.evaluate(() => {
        const found: string[] = [];
        const controls = [...document.querySelectorAll('main [aria-invalid="true"]')];
        for (const control of controls) {
          const ids = (control.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
          const messages = ids
            .map((id) => document.getElementById(id))
            .filter(
              (el): el is HTMLElement => el !== null && el.getBoundingClientRect().height > 0,
            );
          if (ids.length === 0 || messages.length !== ids.length) {
            found.push(
              `A7 ${control.id}: describedby ${ids.join(' ')} not all present and visible`,
            );
          }
          if (!messages.some((m) => m.textContent.trim().length > 0)) {
            found.push(`A7 ${control.id}: no message text`);
          }
        }
        // the message itself is what the control names: every visible problem message (`*-problem`)
        // is in the description of an invalid control, and every invalid control names one
        const described = controls.flatMap((control) =>
          (control.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean),
        );
        for (const message of document.querySelectorAll('main [id$="-problem"]')) {
          if (message.getBoundingClientRect().height > 0 && !described.includes(message.id)) {
            found.push(`A7 message ${message.id} is not named by an invalid control`);
          }
        }
        for (const control of controls) {
          const ids = (control.getAttribute('aria-describedby') ?? '').split(/\s+/);
          if (!ids.some((id) => id.endsWith('-problem'))) {
            found.push(`A7 ${control.id}: names no problem message`);
          }
        }
        // A8: the problem is announced: focus moves to an invalid control, or the message is in a live region
        const active = document.activeElement;
        const focused = active !== null && controls.includes(active);
        const live = controls.some((control) =>
          (control.getAttribute('aria-describedby') ?? '')
            .split(/\s+/)
            .some(
              (id) =>
                document
                  .getElementById(id)
                  ?.closest('[role="alert"], [role="status"], [aria-live]') !== null &&
                document.getElementById(id) !== null,
            ),
        );
        if (!focused && !live) found.push('A8 the problem is neither focused nor in a live region');
        return found;
      });
      expect(problems).toEqual([]);
      expect(await axe(page)).toEqual([]);
    });
  }

  test('A8 status regions: every screen draws its read state in a live region, never colour alone', async ({
    page,
  }) => {
    for (const screen of SCREENS) {
      await open(page, screen);
      const live = await page.evaluate(
        () =>
          document.querySelectorAll('main [role="status"], main [role="alert"], main [aria-live]')
            .length,
      );
      expect(live, screen.page).toBeGreaterThan(0);
    }
  });

  test('A9 reduced motion: nothing moves under prefers-reduced-motion, and the guard is in the stylesheet', async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const screen of SCREENS) {
      await open(page, screen);
      const moving = await page.evaluate(() =>
        [...document.querySelectorAll('*')]
          .filter((el) => {
            const style = getComputedStyle(el);
            const durations = `${style.transitionDuration},${style.animationDuration}`.split(',');
            return durations.some((d) => parseFloat(d) > 0);
          })
          .map((el) => el.tagName.toLowerCase()),
      );
      expect(moving, screen.page).toEqual([]);
    }
    const guarded = await page.evaluate(() =>
      [...document.styleSheets].some((sheet) => {
        try {
          return [...sheet.cssRules].some(
            (rule) =>
              rule instanceof CSSMediaRule &&
              rule.conditionText.includes('prefers-reduced-motion: reduce'),
          );
        } catch {
          return false;
        }
      }),
    );
    expect(guarded).toBe(true);
  });
});
