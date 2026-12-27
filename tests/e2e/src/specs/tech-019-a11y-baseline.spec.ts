import type { Page } from '@playwright/test';

import {
  FIXTURE_SESSION_KEY,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  api,
  concludedCase,
  confirmServiceZone,
  createHouseholdFor,
  createPropertyFor,
  data,
  ensureFixtureZone,
  expirePrincipal,
  expect,
  mintPlatformAdmin,
  mintPrincipal,
  placeBlock,
  registerFor,
  retireSchedulingFixture,
  seedActiveTechnicians,
  seedContractorAdmin,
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
  // FIX-TECH-022 D-10: the tasks screen joins the baseline
  '/jobs/[requestId]/tasks',
  '/jobs/[requestId]/complete',
  '/credentials',
  '/home',
  '/sync',
  '/schedule/[appointmentId]',
  // the pages every technician can open from the menu and the profile
  '/notifications',
  '/welcome',
];

type Persona = 'accepted' | 'started' | 'fresh' | 'blocked' | 'expired' | 'fitted';

interface Screen {
  /** The page template (plan D-1). */
  readonly page: string;
  /** What state of the screen this row shows. */
  readonly state: string;
  /**
   * Whose screen: the accepted job, the started job, a fresh accepted job made for this row, a
   * technician with a staff block (credential alerts), or a session that has ended. FIX-SVC-008
   * Part B: `fitted` is a started job on a home with two equipment items and a published case
   * naming one, with one part already recorded on that item through the real route.
   */
  readonly job: Persona;
  readonly path: (job: Job) => string;
  /** A locator that is visible once the screen has loaded its server read. */
  readonly ready: string;
  /**
   * Review M-2: the locator of the state this row claims to audit; it must be on the screen before
   * any check runs, so a row cannot silently audit another state.
   */
  readonly marker: string;
  /** Device state written before the page loads (on `/health`, signed in). */
  readonly before?: (page: Page) => Promise<void>;
  /** Steps that bring the loaded screen to the row's state. */
  readonly after?: (page: Page, job: Job) => Promise<void>;
  /** A form screen: its submit button, pressed with nothing typed (A7). */
  readonly submit?: string;
}

const STRANGER = '0d0d0d0d-0000-4000-8000-00000000abcd';

/** Takes the device offline and waits until the page itself says so. */
async function offline(page: Page): Promise<void> {
  await page.context().setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
}

/** A finding kept on the device: typed and saved offline on the findings screen. */
async function queueFinding(page: Page): Promise<void> {
  await expect(page.getByTestId('finding-form')).toBeVisible();
  await offline(page);
  await page
    .getByTestId('finding-input')
    .fill(`Water stain behind the heater ${String(Date.now())}`);
  await page.getByTestId('save-finding').click();
  await expect(page.getByTestId('finding-result')).toHaveAttribute('data-finding-state', 'queued');
}

/** A queued finding whose job moved on at Fixora meanwhile: the replay is a real conflict. */
async function conflict(page: Page, job: Job): Promise<void> {
  await queueFinding(page);
  const at = data<{ work_order_version: number }>(
    await api(job.technician, 'GET', `/technician/work-orders/${job.workOrder.id}/findings`),
    200,
    'getTechnicianFindings',
  );
  data(
    await api(job.technician, 'POST', `/technician/work-orders/${job.workOrder.id}/findings`, {
      expected_version: at.work_order_version,
      description: `Recorded elsewhere ${String(Date.now())}`,
      observed_at: new Date().toISOString(),
      supersedes_finding_id: null,
    }),
    200,
    'recordTechnicianFinding',
  );
  await page.context().setOffline(false);
  await page.goto('/sync');
  await expect(page.getByTestId('sync-review-item')).toBeVisible();
}

const PHOTO = {
  name: 'site.jpg',
  mimeType: 'image/jpeg',
  buffer: Buffer.alloc(2048, 0xff),
};

const SCREENS: readonly Screen[] = [
  {
    page: '/jobs/[requestId]/findings',
    state: 'form, no finding yet',
    job: 'accepted',
    path: (j) => `/jobs/${j.requestId}/findings`,
    ready: '[data-testid="finding-form"]',
    marker: '[data-testid="finding-input"]',
    submit: '[data-testid="save-finding"]',
  },
  {
    page: '/jobs/[requestId]/scope',
    state: 'scope form with price',
    job: 'accepted',
    path: (j) => `/jobs/${j.requestId}/scope`,
    ready: '[data-testid="scope-form"]',
    marker: '[data-testid="scope-input"]',
    submit: '[data-testid="confirm-scope"]',
  },
  {
    page: '/jobs/[requestId]/scope',
    state: 'scope confirmed, work started',
    job: 'started',
    path: (j) => `/jobs/${j.requestId}/scope`,
    ready: '[data-testid="scope-current"]',
    marker: '[data-testid="scope-current"]',
  },
  {
    page: '/jobs/[requestId]/scope-change',
    state: 'proposal form',
    job: 'started',
    path: (j) => `/jobs/${j.requestId}/scope-change`,
    ready: 'main form',
    submit: '[data-testid="change-form"] button[type="submit"]',
    marker: '[data-testid="change-form"] textarea',
  },
  {
    page: '/jobs/[requestId]/evidence',
    state: 'evidence rows and the add controls',
    job: 'started',
    path: (j) => `/jobs/${j.requestId}/evidence`,
    ready: 'main h1',
    marker: '[data-testid="evidence-form"]',
  },
  {
    page: '/jobs/[requestId]/parts',
    state: 'parts form',
    job: 'started',
    path: (j) => `/jobs/${j.requestId}/parts`,
    ready: 'main form',
    submit: '[data-testid="part-form"] button[type="submit"]',
    marker: '[data-testid="part-form"]',
  },
  {
    page: '/jobs/[requestId]/tasks',
    state: 'task form',
    job: 'started',
    path: (j) => `/jobs/${j.requestId}/tasks`,
    ready: 'main form',
    submit: '[data-testid="task-form"] button[type="submit"]',
    marker: '[data-testid="task-form"]',
  },
  // FIX-SVC-008 Part B (T-A-1 to T-A-3): the "Fitted to" states of the parts form
  {
    page: '/jobs/[requestId]/parts',
    state: '"Fitted to" with nothing offered',
    job: 'started',
    path: (j) => `/jobs/${j.requestId}/parts`,
    ready: '[data-testid="part-form"]',
    marker:
      '[data-testid="part-equipment-choice"]:has([data-testid="part-equipment-empty"]):has([data-testid="part-equipment-none"]:checked)',
  },
  {
    page: '/jobs/[requestId]/parts',
    state: 'a stored "Fitted to" reference shown',
    job: 'fitted',
    path: (j) => `/jobs/${j.requestId}/parts`,
    ready: '[data-testid="part-form"]',
    marker: '[data-testid="part-equipment"]',
  },
  {
    page: '/jobs/[requestId]/parts',
    state: 'an offered equipment item chosen',
    job: 'fitted',
    path: (j) => `/jobs/${j.requestId}/parts`,
    ready: '[data-testid="part-form"]',
    marker: '[data-testid="part-equipment-2"]:checked',
    after: async (page) => {
      await page.getByTestId('part-equipment-2').check();
    },
    submit: '[data-testid="part-form"] button[type="submit"]',
  },
  {
    page: '/jobs/[requestId]/complete',
    state: 'completion check (conditions as configured)',
    job: 'started',
    path: (j) => `/jobs/${j.requestId}/complete`,
    ready: '[data-testid="completion-status-text"]',
    marker: '[data-testid="completion-status-text"]',
  },
  {
    page: '/schedule/[appointmentId]',
    state: 'arrived visit',
    job: 'started',
    path: (j) => `/schedule/${j.appointmentId ?? ''}`,
    ready: 'main h1',
    marker:
      '[data-testid="appointment"] [data-testid="appointment-state"]:has-text("Marked arrived.")',
  },
  {
    page: '/credentials',
    state: 'credential status',
    job: 'started',
    path: () => '/credentials',
    ready: 'main h1',
    marker: '[data-testid="credential-status"][data-phase="success"]',
  },
  {
    page: '/home',
    state: 'profile and credential status, no alert',
    job: 'started',
    path: () => '/home',
    ready: 'main h1',
    marker: '[data-testid="credential-status"][data-phase="success"]',
  },
  {
    page: '/sync',
    state: 'nothing waiting',
    job: 'started',
    path: () => '/sync',
    ready: 'main h1',
    marker: '[data-testid="sync-empty"]',
  },
  {
    page: '/notifications',
    state: 'nothing received yet',
    job: 'started',
    path: () => '/notifications',
    ready: 'main h1',
    marker: '[data-testid="notices-empty"], [data-testid="notices"]',
  },
  {
    page: '/welcome',
    state: 'the second page of the tour',
    job: 'started',
    path: () => '/welcome',
    ready: 'main h1',
    marker: '[data-testid="tour"][data-page="2"]',
    after: async (page) => {
      await page.getByTestId('tour-next').click();
    },
  },
  // review M-2: the states the first round claimed but did not render
  {
    page: '/jobs/[requestId]/findings',
    state: 'a finding kept offline (FIX-TECH-016)',
    job: 'accepted',
    path: (j) => `/jobs/${j.requestId}/findings`,
    ready: '[data-testid="finding-form"]',
    marker: '[data-finding-state="queued"]',
    after: queueFinding,
  },
  {
    page: '/sync',
    state: 'a conflict to review (reapply and remove)',
    job: 'fresh',
    path: (j) => `/jobs/${j.requestId}/findings`,
    ready: '[data-testid="finding-form"]',
    marker: '[data-testid="sync-review-item"] [data-testid="sync-reapply"]',
    after: conflict,
  },
  {
    page: '/sync',
    state: 'the in-place remove confirmation',
    job: 'fresh',
    path: (j) => `/jobs/${j.requestId}/findings`,
    ready: '[data-testid="finding-form"]',
    marker: '[data-testid="sync-remove-confirm"]',
    after: async (page, job) => {
      await conflict(page, job);
      await page.getByTestId('sync-remove').first().click();
    },
  },
  {
    page: '/jobs/[requestId]/evidence',
    state: 'a photo picked, not sent',
    job: 'started',
    path: (j) => `/jobs/${j.requestId}/evidence`,
    ready: '[data-testid="evidence-form"]',
    marker: '#evidence-picked-heading',
    after: async (page) => {
      await page.getByTestId('evidence-file').setInputFiles(PHOTO);
    },
    submit: '[data-testid="evidence-send"]',
  },
  {
    page: '/sync',
    state: 'the local-state notice (FIX-TECH-015: a record of another build removed)',
    job: 'started',
    path: () => '/sync',
    ready: 'main h1',
    marker: '[data-pwa="local-state"]',
    before: async (page) => {
      await page.evaluate(() => {
        localStorage.setItem('fixora.technician.unknown-store.v9', '{"version":9}');
      });
    },
  },
  {
    page: '/home',
    state: 'credential alert (a staff block)',
    job: 'blocked',
    path: () => '/home',
    ready: 'main h1',
    marker: '[data-testid="credential-alert"][data-alert="blocked"]',
  },
  {
    page: '/credentials',
    state: 'credential alert (a staff block)',
    job: 'blocked',
    path: () => '/credentials',
    ready: 'main h1',
    marker: '[data-testid="credential-alert"][data-alert="blocked"]',
  },
  // one load error or refusal per family
  {
    page: '/jobs/[requestId]/findings',
    state: "refused: not this technician's job",
    job: 'started',
    path: () => `/jobs/${STRANGER}/findings`,
    ready: 'main h1',
    marker: 'main section:has-text("The findings of this job are not available to you")',
  },
  {
    page: '/schedule/[appointmentId]',
    state: 'refused: no such appointment',
    job: 'started',
    path: () => `/schedule/${STRANGER}`,
    ready: 'main h1',
    marker: 'main section:has-text("This is not available to you")',
  },
  {
    page: '/credentials',
    state: 'load error: the session has ended',
    job: 'expired',
    path: () => '/credentials',
    ready: 'main h1',
    marker: 'main [data-state="session_expired"]',
  },
  {
    page: '/jobs/[requestId]/scope',
    state: 'load error: the session has ended',
    job: 'expired',
    path: () => `/jobs/${STRANGER}/scope`,
    ready: 'main h1',
    marker: 'main [data-state="session_expired"]',
  },
  {
    page: '/sync',
    state: 'load error: the session has ended',
    job: 'expired',
    path: () => '/sync',
    ready: 'main h1',
    marker: 'main [data-state="session_expired"]',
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

/**
 * FIX-SVC-008 Part B: two equipment items on the property (real Home routes) and a case naming the
 * second, concluded through the real review routes; the request of the visit names that case.
 */
async function fittedCase(owner: TestPrincipal, propertyId: string): Promise<string[]> {
  const system = data<{ version: number; system: { system_id: string } }>(
    await api(owner, 'POST', `/properties/${propertyId}/systems`, {
      expected_version: 1,
      category_key: 'heating_cooling',
    }),
    201,
    'addPropertySystem',
  );
  const ids: string[] = [];
  let version = system.version;
  for (const category of ['air_conditioner', 'furnace']) {
    const made = data<{ version: number; equipment: { equipment_id: string } }>(
      await api(owner, 'POST', `/properties/${propertyId}/equipment`, {
        expected_version: version,
        system_id: system.system.system_id,
        category_key: category,
      }),
      201,
      'addEquipment',
    );
    version = made.version;
    ids.push(made.equipment.equipment_id);
  }
  const equipmentId = ids[1];
  if (equipmentId === undefined) throw new Error('two items were not added');
  const caseId = await concludedCase(owner, await mintPlatformAdmin(), undefined, {
    propertyId,
    equipmentId,
  });
  return [caseId, equipmentId];
}

/** An arrived visit, its work order accepted, the scope confirmed and the work started (tech-012's seeding). */
async function startedJob(fitted = false): Promise<Job> {
  await ensureFixtureZone();
  const owner = await mintPrincipal('homeowner');
  const householdId = await createHouseholdFor(owner);
  const propertyId = await createPropertyFor(owner, householdId);
  const [caseId, equipmentId] = fitted ? await fittedCase(owner, propertyId) : [];
  const visit = await seedVisit({
    requester: owner,
    propertyId,
    ...(caseId === undefined ? {} : { diagnosticCaseId: caseId }),
  });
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
  if (equipmentId !== undefined) {
    // T-A-2: one part recorded on the case's item through the real route
    await step('recordInstalledPart', '/parts', {
      description: `Inducer motor ${String(Date.now())}`,
      quantity: 1,
      installed_at: new Date().toISOString(),
      equipment_id: equipmentId,
    });
  }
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
    // review minor 1: a disclosure keeps its marker (the "About this app" summary)
    for (const summary of document.querySelectorAll('summary')) {
      const style = getComputedStyle(summary);
      if (style.display !== 'list-item' || style.listStyleType === 'none') {
        problems.push(
          `A4 summary without its disclosure marker: ${style.display} ${style.listStyleType}`,
        );
      }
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
  const jobs: {
    accepted?: Job;
    started?: Job;
    fitted?: Job;
    blocked?: TestPrincipal;
    expired?: TestPrincipal;
  } = {};

  test.beforeAll(async () => {
    test.setTimeout(240_000);
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
    jobs.accepted = await acceptedJob();
    jobs.started = await startedJob();
    jobs.fitted = await startedJob(true);
    // review M-2: a technician with a staff block (tech-014's real-server seeding), and an ended session
    const company = await seedContractorAdmin(`Fixture A11y ${String(Date.now())} LLC`);
    await confirmServiceZone(company);
    const person = await mintPrincipal('homeowner');
    await registerFor(person);
    const [technicianId] = await seedActiveTechnicians(company.organizationId, [person]);
    if (technicianId === undefined) throw new Error('no technician was seeded');
    await placeBlock(company.staff, technicianId);
    jobs.blocked = person;
    const ended = await mintPrincipal('homeowner');
    await registerFor(ended);
    await expirePrincipal(ended);
    jobs.expired = ended;
  });

  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  async function jobOf(screen: Screen): Promise<Job> {
    const started = jobs.started;
    if (started === undefined) throw new Error('the jobs were not seeded');
    if (screen.job === 'fresh') return acceptedJob();
    if (screen.job === 'accepted') return jobs.accepted ?? started;
    if (screen.job === 'fitted') return jobs.fitted ?? started;
    const person =
      screen.job === 'blocked' ? jobs.blocked : screen.job === 'expired' ? jobs.expired : undefined;
    return person === undefined ? started : { ...started, technician: person };
  }

  async function open(page: Page, screen: Screen): Promise<void> {
    const job = await jobOf(screen);
    await page.context().setOffline(false);
    await signIn(page, job.technician.token);
    // each row starts from an empty device (a loop test opens several rows in one page)
    await page.evaluate(() => {
      localStorage.clear();
    });
    await screen.before?.(page);
    await page.goto(screen.path(job));
    await expect(page.locator(screen.ready).first()).toBeVisible();
    await screen.after?.(page, job);
    // the row audits the state it names, never another one
    await expect(page.locator(screen.marker).first()).toBeVisible();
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
      // start the sequential focus at the top of the document, whatever the row's steps focused
      await page.evaluate(() => {
        document.body.tabIndex = -1;
        document.body.focus();
        document.body.removeAttribute('tabindex');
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
        document.body.tabIndex = -1;
        document.body.focus();
        document.body.removeAttribute('tabindex');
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
      const invalid = page.locator(
        'main [aria-invalid="true"], main fieldset[aria-describedby$="-problem"]',
      );
      await expect(invalid.first()).toBeVisible();
      const problems = await page.evaluate(() => {
        const found: string[] = [];
        const describedBy = (control: Element): string[] =>
          [control, control.closest('fieldset')]
            .flatMap((el) => (el?.getAttribute('aria-describedby') ?? '').split(/\s+/))
            .filter(Boolean);
        // an invalid control, or a group (a fieldset of radios) that names its problem
        const controls = [
          ...document.querySelectorAll(
            'main [aria-invalid="true"], main fieldset[aria-describedby$="-problem"]',
          ),
        ];
        for (const control of controls) {
          // a control is described by itself, or by the group (fieldset) it is in
          const ids = describedBy(control);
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
        const described = controls.flatMap(describedBy);
        for (const message of document.querySelectorAll('main [id$="-problem"]')) {
          if (message.getBoundingClientRect().height > 0 && !described.includes(message.id)) {
            found.push(`A7 message ${message.id} is not named by an invalid control`);
          }
        }
        for (const control of controls) {
          if (!describedBy(control).some((id) => id.endsWith('-problem'))) {
            found.push(`A7 ${control.id}: names no problem message`);
          }
        }
        // A8: the problem is announced: focus moves to an invalid control, or the message is in a live region
        const active = document.activeElement;
        const focused = active !== null && controls.some((c) => c === active || c.contains(active));
        const live = controls.some((control) =>
          describedBy(control).some(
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
      // the screen's own regions: the FIX-TECH-015 notices (`data-pwa`), always present, do not count
      const live = await page.evaluate(
        () =>
          [
            ...document.querySelectorAll(
              'main [role="status"], main [role="alert"], main [aria-live]',
            ),
          ].filter((el) => el.closest('[data-pwa]') === null).length,
      );
      expect(live, `${screen.page} (${screen.state})`).toBeGreaterThan(0);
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
