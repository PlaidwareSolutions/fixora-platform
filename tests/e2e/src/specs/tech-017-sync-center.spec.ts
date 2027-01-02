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
 * FIX-TECH-017 against the REAL E2E composition (plan section 4): no `page.route` and no stub of the
 * API origin anywhere in this file (founder round 20). The job is seeded as in
 * `tech-016-offline-queue.spec.ts` (an accepted offer, the work order by the REAL staff route, accepted
 * through the REAL technician route). The device goes offline with `context.setOffline`; "nothing was
 * sent" is counted on the page's real requests.
 */

const QUEUE_KEY = 'fixora.technician.offline-queue.v1';
const ACTION_KEY = 'fixora.technician.action-intents.v1';

interface WorkOrder {
  readonly id: string;
  readonly version: number;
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

async function signIn(page: Page, token: string): Promise<void> {
  await page.goto('/health');
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, token] as const,
  );
}

/** Every request the page made to the API that is not a read (path and key). */
function writes(page: Page): { path: string; key: string | undefined }[] {
  const seen: { path: string; key: string | undefined }[] = [];
  page.on('request', (request) => {
    const method = request.method();
    if (
      method !== 'GET' &&
      method !== 'OPTIONS' &&
      request.url().startsWith(`${API_ORIGIN}/api/`)
    ) {
      seen.push({
        path: new URL(request.url()).pathname.replace('/api/v1', ''),
        key: request.headers()['idempotency-key'],
      });
    }
  });
  return seen;
}

async function queued(page: Page): Promise<{ operation_id: string }[]> {
  const raw = await keptText(page, QUEUE_KEY);
  return raw === null || raw === ''
    ? []
    : (JSON.parse(raw) as { operations: { operation_id: string }[] }).operations;
}

async function job(): Promise<Job> {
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
  workOrder = data<{ work_order: WorkOrder }>(
    await api(technician, 'POST', `/technician/work-orders/${workOrder.id}/accept`, {
      expected_version: workOrder.version,
    }),
    200,
    'acceptWorkOrder',
  ).work_order;
  return { requestId: world.requestId, technician, workOrder };
}

async function serverFindings(j: Job): Promise<Findings> {
  return data<Findings>(
    await api(j.technician, 'GET', `/technician/work-orders/${j.workOrder.id}/findings`),
    200,
    'getTechnicianFindings',
  );
}

/** Opens the findings screen, takes the device offline and saves a finding there (it is queued). */
async function queueOffline(context: BrowserContext, page: Page, j: Job, words: string) {
  await page.goto(`/jobs/${j.requestId}/findings`);
  await expect(page.getByTestId('finding-form')).toBeVisible();
  await context.setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
  await page.getByTestId('finding-input').fill(words);
  await page.getByTestId('save-finding').click();
  await expect(page.getByTestId('finding-result')).toHaveAttribute('data-finding-state', 'queued');
  expect(await queued(page)).toHaveLength(1);
}

test.describe.serial('FIX-TECH-017 Sync Center on the real server', () => {
  test.setTimeout(120_000);

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });

  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  test('AC-1: opening /sync sends nothing; a kept send is listed with its screen; a queued finding replayed at sign-in clears and is listed as confirmed', async ({
    page,
    context,
    checkAccessibility,
  }) => {
    const j = await job();
    await signIn(page, j.technician.token);
    const first = writes(page);
    // nothing held: the page says so and sends nothing
    await page.goto('/sync');
    await expect(page.getByRole('heading', { name: 'Sync', level: 1 })).toBeVisible();
    await expect(page.getByTestId('sync-empty')).toBeVisible();
    await expect(page.getByTestId('nav-sync')).toHaveText('Sync');
    await checkAccessibility();

    const words = `Loose flue joint ${String(Date.now())}`;
    await queueOffline(context, page, j, words);
    const key = (await queued(page))[0]?.operation_id;
    expect(first).toEqual([]);

    // the tab closes offline; the device comes back; a new tab signs in and opens /sync: the
    // app-level sign-in replay (FIX-TECH-016) sends it once; the Sync Center lists the answer
    await page.close();
    await context.setOffline(false);
    const next = await context.newPage();
    const sent = writes(next);
    await signIn(next, j.technician.token);
    await next.goto('/sync');
    await expect(next.getByTestId('sync-confirmed-item')).toContainText(
      'Finding saved. Fixora confirmed it.',
    );
    await expect(next.getByTestId('sync-waiting')).toHaveCount(0);
    expect(sent).toEqual([{ path: `/technician/work-orders/${j.workOrder.id}/findings`, key }]);
    expect(await queued(next)).toEqual([]);
    expect((await serverFindings(j)).findings.map((f) => f.description)).toEqual([words]);

    // an unresolved send another screen keeps (a reschedule whose answer was lost) is listed, and
    // opening the page sends nothing for it
    const appointment = '77777777-7777-4777-8777-777777777777';
    // the store is bound to the signed-in person (FIX-TECH-OWNER-BIND): the real user id
    const { user_id: me } = data<{ user_id: string }>(
      await api(j.technician, 'GET', '/me/organization-memberships'),
      200,
      'getOrganizationMemberships',
    );
    await next.evaluate(
      ([k, id, owner]) => {
        localStorage.setItem(
          k,
          JSON.stringify({
            version: 1,
            intents: [
              {
                subjectId: id,
                ownerId: owner,
                action: 'reschedule',
                idempotencyKey: 'dddddddd-dddd-4ddd-8ddd-000000000001',
                correlationId: 'dddddddd-dddd-4ddd-8ddd-000000000002',
                payload: {},
                createdAt: Date.now(),
              },
            ],
          }),
        );
      },
      [ACTION_KEY, appointment, me] as const,
    );
    await next.getByTestId('sync-check-again').click();
    const item = next.getByTestId('sync-unconfirmed-item');
    await expect(item).toContainText('Rescheduling an appointment');
    await expect(item.getByTestId('sync-unconfirmed-link')).toHaveAttribute(
      'href',
      `/schedule/${appointment}`,
    );
    await next.waitForTimeout(500);
    expect(sent).toHaveLength(1);
  });

  test('AC-2: a conflict shows Fixora’s record now, keeps the words, and the review puts them back on the job’s screen; nothing more is sent', async ({
    page,
    context,
  }) => {
    const j = await job();
    await signIn(page, j.technician.token);
    const words = `Cracked heat exchanger ${String(Date.now())}`;
    await queueOffline(context, page, j, words);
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

    await page.close();
    await context.setOffline(false);
    const next = await context.newPage();
    const sent = writes(next);
    await signIn(next, j.technician.token);
    await next.goto('/sync');
    const review = next.getByTestId('sync-review-item');
    await expect(review).toHaveAttribute('data-answer', 'changed');
    await expect(review).toContainText('The job changed before your finding was sent');
    await expect(review.getByTestId('sync-review-text')).toHaveText(words);
    await expect(review.getByTestId('sync-current-finding')).toHaveText([other]);
    await expect(review.getByTestId('sync-current-takes')).toHaveAttribute('data-takes', 'true');
    await expect(next.getByTestId('nav-sync')).toHaveText('Sync (1 to review)');
    // the device keeps nothing of it; the words are on the screen only
    expect(await queued(next)).toEqual([]);
    expect(sent).toHaveLength(1);

    // the job's screen opened from here takes the answer (FIX-TECH-016): it shows it once
    await review.getByTestId('sync-job-link').click();
    await expect(next.getByTestId('finding-input')).toHaveValue(words);
    // back on the Sync Center (in-app navigation: the tab's memory is kept) the conflict is still
    // listed, and the review hands the words to the job's screen once more
    await next.getByTestId('nav-sync').click();
    await expect(review.getByTestId('sync-review-text')).toHaveText(words);
    await review.getByTestId('sync-reapply').click();
    await expect(next.getByRole('heading', { name: 'Findings', level: 1 })).toBeVisible();
    await expect(next.getByTestId('finding-input')).toHaveValue(words);
    await expect(next.getByTestId('finding-result')).toContainText(
      'The job changed, so this request saved nothing',
    );
    // putting the words back sent nothing; Fixora still holds only the other finding
    await next.waitForTimeout(500);
    expect(sent).toHaveLength(1);
    expect((await serverFindings(j)).findings.map((f) => f.description)).toEqual([other]);
  });
});
