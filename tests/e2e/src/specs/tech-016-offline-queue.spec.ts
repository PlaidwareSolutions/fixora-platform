import type { BrowserContext, Page } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  api,
  createHouseholdFor,
  createPropertyFor,
  data,
  expect,
  mintPlatformAdmin,
  mintPrincipal,
  retireSchedulingFixture,
  seedOffers,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';
import { keptText } from '../harness/other-tab.js';

/**
 * FIX-TECH-016 Part 1 against the REAL E2E composition (plan section 4, AC-1 to AC-4): no
 * `page.route` and no stub of the API origin anywhere in this file (founder round 20). The device
 * is taken offline with Playwright's `context.setOffline`, which sets the browser's own online flag
 * and fails every request, so "nothing was sent" is counted on the page's real requests. The job is
 * seeded as in `tech-007-findings.spec.ts`: an accepted offer, the work order by the REAL staff
 * route, accepted through the REAL technician route where a finding is to be recorded.
 */

const QUEUE_KEY = 'fixora.technician.offline-queue.v1';
const INTENTS_KEY = 'fixora.technician.finding-intents.v1';

interface WorkOrder {
  readonly id: string;
  readonly version: number;
  readonly state: string;
}
interface Findings {
  readonly findings: { id: string; description: string }[];
  readonly work_order_version: number;
}
interface Job {
  readonly requestId: string;
  readonly technician: TestPrincipal;
  readonly workOrder: WorkOrder;
}
interface Stored {
  readonly operations: {
    operation_id: string;
    operation_type: string;
    expected_entity_version: number;
    status: string;
    payload: { description: string; expected_version: number };
  }[];
}

async function signIn(page: Page, token: string): Promise<void> {
  await page.goto('/health');
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, token] as const,
  );
}

/** Every POST the page made to the API (path and key). */
function posts(page: Page): { path: string; key: string | undefined }[] {
  const seen: { path: string; key: string | undefined }[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().startsWith(`${API_ORIGIN}/api/`)) {
      seen.push({
        path: new URL(request.url()).pathname.replace('/api/v1', ''),
        key: request.headers()['idempotency-key'],
      });
    }
  });
  return seen;
}

/**
 * The stored queue, or UNREADABLE while the page is between documents: right after a sign-out the
 * browser can be on a document whose storage is not readable yet (a SecurityError), and a caller
 * polling for "nothing stored" must keep polling, never read that moment as an answer.
 */
const UNREADABLE = '\u0000unreadable';
async function stored(page: Page, key = QUEUE_KEY): Promise<string | null> {
  try {
    return await keptText(page, key);
  } catch {
    // The page may stay on a document whose storage is never readable: a sign-out made offline
    // navigates to a page the browser cannot load, so it rests on its own error document. The
    // browser context still holds every origin's storage; read the key there instead of waiting
    // for a document that will not come.
    try {
      const state = await page.context().storageState();
      for (const origin of state.origins) {
        const item = origin.localStorage.find(
          (entry) => entry.name === key || entry.name.includes(`/${key}/`),
        );
        if (item === undefined) continue;
        return item.name === key
          ? item.value
          : JSON.stringify({ version: 1, operations: [JSON.parse(item.value)] });
      }
      return null;
    } catch {
      return UNREADABLE;
    }
  }
}
async function queued(page: Page): Promise<Stored['operations']> {
  const raw = await stored(page);
  if (raw === UNREADABLE) throw new Error('the stored queue could not be read on this document');
  return raw === null || raw === '' ? [] : (JSON.parse(raw) as Stored).operations;
}

/** An accepted offer, the work order of its assignment created by staff, accepted when asked. */
async function job(accepted: boolean): Promise<Job> {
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
  let workOrder = data<{ work_order: WorkOrder }>(
    await api(staff, 'POST', '/manage/work-orders', { assignment_id: assignment.id }),
    201,
    'createWorkOrder',
  ).work_order;
  if (accepted) {
    workOrder = data<{ work_order: WorkOrder }>(
      await api(technician, 'POST', `/technician/work-orders/${workOrder.id}/accept`, {
        expected_version: workOrder.version,
      }),
      200,
      'acceptWorkOrder',
    ).work_order;
  }
  return { requestId: world.requestId, technician, workOrder };
}

async function serverFindings(j: Job): Promise<Findings> {
  return data<Findings>(
    await api(j.technician, 'GET', `/technician/work-orders/${j.workOrder.id}/findings`),
    200,
    'getTechnicianFindings',
  );
}

async function openFindings(page: Page, j: Job): Promise<void> {
  await page.goto(`/jobs/${j.requestId}/findings`);
  await expect(page.getByRole('heading', { name: 'Findings', level: 1 })).toBeVisible();
}

/** Takes the device offline and waits until the page itself says so. */
async function goOffline(context: BrowserContext, page: Page): Promise<void> {
  await context.setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
}

test.describe.serial('FIX-TECH-016 Offline queue on the real server', () => {
  test.setTimeout(120_000);

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });

  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  test('AC-1, AC-4: offline Save queues and sends NOTHING; the entry survives the tab; signed in and online, ONE replay with the stored key records ONE finding', async ({
    page,
    context,
    checkAccessibility,
  }) => {
    const j = await job(true);
    await signIn(page, j.technician.token);
    const sent = posts(page);
    await openFindings(page, j);
    await expect(page.getByTestId('finding-form')).toBeVisible();

    await goOffline(context, page);
    const words = `Water stain behind the heater ${String(Date.now())}`;
    await page.getByTestId('finding-input').fill(words);
    await page.getByTestId('save-finding').dblclick();
    const result = page.getByTestId('finding-result');
    await expect(result).toHaveAttribute('data-finding-state', 'queued');
    await expect(result).toContainText('Kept on this device, not sent yet');
    await expect(result).toContainText('It is not a finding until Fixora confirms it.');
    await expect(page.getByTestId('finding-queued-text')).toHaveText(words);
    await expect(page.getByTestId('finding-form')).toHaveCount(0);
    // nothing was sent: no request reached the API, and one envelope is kept (a double tap keeps one)
    expect(sent.filter((p) => p.path.endsWith('/findings'))).toEqual([]);
    const kept = await queued(page);
    expect(kept).toHaveLength(1);
    const before = await serverFindings(j);
    expect(kept[0]).toMatchObject({
      operation_type: 'service.record_finding',
      status: 'QUEUED',
      expected_entity_version: before.work_order_version,
      payload: { description: words, expected_version: before.work_order_version },
    });
    const key = kept[0]?.operation_id;
    expect(key).toMatch(/^[0-9a-f-]{36}$/);
    // the finding intent store holds nothing: the queued tap is the only thing kept
    expect(await stored(page, INTENTS_KEY)).toBeNull();
    expect(before.findings).toEqual([]);
    await checkAccessibility();

    // the tab is closed while offline; the device comes back; a new tab is not signed in yet: nothing is sent
    await page.close();
    await context.setOffline(false);
    const next = await context.newPage();
    const later = posts(next);
    await next.goto('/health');
    expect(await queued(next)).toHaveLength(1);
    expect(later).toEqual([]);

    // signed in: the app replays the entry once, with the key written before the tab closed
    await signIn(next, j.technician.token);
    await openFindings(next, j);
    await expect(next.getByTestId('finding-result')).toContainText(
      'Finding saved. Fixora confirmed it.',
    );
    await expect(next.getByTestId('finding-was-queued')).toBeVisible();
    await expect(next.getByTestId('findings-list').getByTestId('finding-text')).toHaveText([words]);
    const replays = later.filter((p) => p.path.endsWith('/findings'));
    expect(replays).toEqual([{ path: `/technician/work-orders/${j.workOrder.id}/findings`, key }]);
    const after = await serverFindings(j);
    expect(after.findings.map((f) => f.description)).toEqual([words]);
    // committed: the device keeps nothing of it
    expect(await queued(next)).toEqual([]);
    // a later reload sends nothing again
    await next.reload();
    await expect(next.getByTestId('findings-list').getByTestId('finding-text')).toHaveText([words]);
    // (the accessibility fixture is bound to the first tab, closed above; the saved state is scanned by FIX-TECH-007)
    expect(later.filter((p) => p.path.endsWith('/findings'))).toHaveLength(1);
  });

  test('AC-3: the job changed while offline: the ONE replay is the real conflict; nothing is saved, the words go back to the form, nothing stays on the device, and it is never resent', async ({
    page,
    context,
    checkAccessibility,
  }) => {
    const j = await job(true);
    await signIn(page, j.technician.token);
    const sent = posts(page);
    await openFindings(page, j);
    await expect(page.getByTestId('finding-form')).toBeVisible();
    await goOffline(context, page);
    const words = `Cracked flue collar ${String(Date.now())}`;
    await page.getByTestId('finding-input').fill(words);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-result')).toHaveAttribute(
      'data-finding-state',
      'queued',
    );

    // meanwhile the job moves on at Fixora (another device of the technician records a finding)
    const at = await serverFindings(j);
    const other = `Recorded elsewhere ${String(Date.now())}`;
    data(
      await api(j.technician, 'POST', `/technician/work-orders/${j.workOrder.id}/findings`, {
        expected_version: at.work_order_version,
        description: other,
        observed_at: new Date().toISOString(),
        supersedes_finding_id: null,
      }),
      200,
      'recordTechnicianFinding',
    );

    // back online: the browser's online event replays it once, with its OLD version
    await context.setOffline(false);
    const result = page.getByTestId('finding-result');
    await expect(result).toContainText('The job changed, so this request saved nothing');
    await expect(result).toContainText('the app will not send it again');
    await expect(page.getByTestId('finding-queued-text')).toHaveText(words);
    await expect(page.getByTestId('finding-input')).toHaveValue(words);
    await expect(page.getByTestId('findings-list').getByTestId('finding-text')).toHaveText([other]);
    const replays = sent.filter((p) => p.path.endsWith('/findings'));
    expect(replays).toHaveLength(1);
    expect((await serverFindings(j)).findings.map((f) => f.description)).toEqual([other]);
    // review MAJOR-1: nothing of a conflicted finding stays on the device; the words are on the screen only
    expect(await queued(page)).toEqual([]);
    expect(await stored(page, INTENTS_KEY)).toBeNull();
    await expect(page.getByTestId('finding-words-memory-only')).toContainText(
      'This device no longer keeps these words',
    );
    await checkAccessibility();

    // never resent: another online event and a reload send nothing more; after the reload the
    // words are gone (accepted: the screen said so), and the device holds nothing of them
    await context.setOffline(true);
    await context.setOffline(false);
    await page.reload();
    await expect(page.getByTestId('finding-form')).toBeVisible();
    await expect(page.getByTestId('finding-input')).toHaveValue('');
    await expect(page.locator('main')).not.toContainText(words);
    expect(sent.filter((p) => p.path.endsWith('/findings'))).toHaveLength(1);
    expect(await queued(page)).toEqual([]);
  });

  test('AC-2: accepting the job is not allowlisted: offline it sends nothing and keeps nothing', async ({
    page,
    context,
  }) => {
    const j = await job(false);
    await signIn(page, j.technician.token);
    const sent = posts(page);
    await openFindings(page, j);
    await expect(page.getByTestId('accept-work-order')).toBeVisible();
    await goOffline(context, page);
    await page.getByTestId('accept-work-order').click();
    await expect(page.getByTestId('finding-result')).toContainText(
      'This device is offline, so the job was not accepted',
    );
    expect(sent).toEqual([]);
    expect(await stored(page)).toBeNull();
    expect(await stored(page, INTENTS_KEY)).toBeNull();
    await context.setOffline(false);
    // nothing replays: the device kept nothing
    await page.waitForTimeout(500);
    expect(sent).toEqual([]);
    const { state } = data<WorkOrder>(
      await api(j.technician, 'GET', `/technician/work-orders/${j.workOrder.id}`),
      200,
      'getWorkOrderAsTechnician',
    );
    expect(state).toBe('CREATED');
  });

  test('AC-4: a sign-out empties the queue; the next person signed in on the device sends nothing of it', async ({
    page,
    context,
  }) => {
    const j = await job(true);
    await signIn(page, j.technician.token);
    const sent = posts(page);
    await openFindings(page, j);
    await expect(page.getByTestId('finding-form')).toBeVisible();
    await goOffline(context, page);
    await page.getByTestId('finding-input').fill('Kept until sign-out');
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-result')).toHaveAttribute(
      'data-finding-state',
      'queued',
    );
    expect(await queued(page)).toHaveLength(1);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect.poll(() => stored(page)).toBeNull();
    await context.setOffline(false);
    await page.waitForTimeout(500);
    expect(sent.filter((p) => p.path.endsWith('/findings'))).toEqual([]);
    expect((await serverFindings(j)).findings).toEqual([]);
  });
});
