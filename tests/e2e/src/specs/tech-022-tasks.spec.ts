import type { Page } from '@playwright/test';

import {
  API_ORIGIN,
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
  seedVisit,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-TECH-022 against the REAL E2E composition (plan section 5, AC-1 to AC-5): no `page.route` and
 * no stub of the API origin anywhere in this file. The visit arrives through the real Fulfillment
 * routes, the work order is created by the real staff route, the scope is confirmed and work started
 * on the scope SCREEN (first test), then a task is recorded on the tasks SCREEN; the real
 * `getWorkTasksAsTechnician` read is the oracle of every assertion.
 */

interface WorkOrder {
  readonly id: string;
  readonly version: number;
  readonly state: string;
}
interface Task {
  readonly id: string;
  readonly scope_version_id: string;
  readonly description: string;
  readonly completed_at: string;
}
interface Tasks {
  readonly tasks: Task[];
  readonly work_order_version: number;
  readonly can_record_task: boolean;
  readonly scope_version_id: string | null;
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

/** Every POST the page made to the API (path and key); a stub would answer without the real routes, none is installed. */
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

interface Job {
  readonly requestId: string;
  readonly technician: TestPrincipal;
  readonly workOrder: WorkOrder;
}

/** A scheduled visit (real routes), the work order of its assignment created by staff, then on site. */
async function arrivedJob(): Promise<Job> {
  await ensureFixtureZone();
  const owner = await mintPrincipal('homeowner');
  const householdId = await createHouseholdFor(owner);
  const propertyId = await createPropertyFor(owner, householdId);
  const visit = await seedVisit({ requester: owner, propertyId });
  const assignments = data<{ assignments: { id: string; service_request_id: string }[] }>(
    await api(visit.technician, 'GET', '/technician/assignments'),
    200,
    'listMyAssignments',
  ).assignments;
  const assignment = assignments.find((a) => a.service_request_id === visit.requestId);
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
  return { requestId: visit.requestId, technician: visit.technician, workOrder: made };
}

const base = (job: Job) => `/technician/work-orders/${job.workOrder.id}`;

async function serverTasks(job: Job): Promise<Tasks> {
  return data<Tasks>(
    await api(job.technician, 'GET', `${base(job)}/tasks`),
    200,
    'getWorkTasksAsTechnician',
  );
}

/** Accepted, the scope confirmed and work started, all through the real routes. */
async function inProgressByApi(job: Job): Promise<void> {
  let version = job.workOrder.version;
  const step = async (operation: string, path: string, body: Record<string, unknown> = {}) => {
    const answer = data<{ work_order: WorkOrder }>(
      await api(job.technician, 'POST', `${base(job)}${path}`, {
        expected_version: version,
        ...body,
      }),
      200,
      operation,
    );
    version = answer.work_order.version;
  };
  await step('acceptWorkOrder', '/accept');
  // FIX-TECH-021 D-1, D-2: every scope carries a price (TEST DATA)
  await step('confirmScopeV2', '/scope/confirm/v2', {
    work_description: `Replace the trap ${String(Date.now())}`,
    price: {
      lines: [{ kind: 'LABOR', amount: { amount_minor: 12550, currency: 'USD' } }],
      total: { amount_minor: 12550, currency: 'USD' },
    },
  });
  await step('startWork', '/start');
}

const TASK_INTENTS = 'fixora.technician.task-intents.v1';
const taskPosts = (sent: { path: string; key: string | undefined }[]) =>
  sent.filter((p) => p.path.endsWith('/tasks'));

test.describe.serial('FIX-TECH-022 Recording a work task on the real server', () => {
  test.setTimeout(180_000);

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });

  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  test('AC-1, AC-2, AC-5: from started work a task is recorded on the screen (one POST) under the approved scope version and listed as the server holds it', async ({
    page,
    checkAccessibility,
  }) => {
    const job = await arrivedJob();
    data(
      await api(job.technician, 'POST', `${base(job)}/accept`, {
        expected_version: job.workOrder.version,
      }),
      200,
      'acceptWorkOrder',
    );
    await signIn(page, job.technician.token);
    const sent = posts(page);

    // FIX-TECH-008's journey on the scope SCREEN: confirm the scope, start work
    await page.goto(`/jobs/${job.requestId}/scope`);
    await page.getByTestId('scope-input').fill(`Replace the trap ${String(Date.now())}`);
    // FIX-TECH-021 D-6, D-7: the price, the review, then "Yes" (TEST DATA)
    await page.getByTestId('scope-labor').fill('125.50');
    await page.getByTestId('confirm-scope').click();
    await page.getByTestId('scope-confirm-yes').click();
    await expect(page.getByTestId('scope-result')).toContainText('Scope confirmed.');
    await page.getByTestId('start-work').click();
    await expect(page.getByTestId('scope-result')).toContainText('Work started.');

    // AC-5: from the scope to the tasks screen
    await page.getByTestId('scope-tasks-link').click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${job.requestId}/tasks$`));
    await expect(page.getByRole('heading', { name: 'Tasks', level: 1 })).toBeVisible();
    const open = await serverTasks(job);
    expect(open).toMatchObject({ tasks: [], can_record_task: true });
    expect(open.scope_version_id).toMatch(/^[0-9a-f-]{36}$/);
    await expect(page.getByTestId('tasks-empty')).toHaveText('No tasks are recorded on this job.');
    await expect(page.getByTestId('task-form')).toBeVisible();
    await checkAccessibility();

    // an empty task is refused on the page, the field marked and focused, nothing sent
    await page.getByTestId('record-task').click();
    await expect(page.getByTestId('task-description')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByTestId('task-description')).toBeFocused();
    expect(taskPosts(sent)).toHaveLength(0);
    await checkAccessibility();

    // AC-1: a double tap records ONE task with one key; it round-trips and is listed
    const words = `Cleared the trap and tested the flow ${String(Date.now())}`;
    await page.getByTestId('task-description').fill(words);
    await page.getByTestId('record-task').dblclick();
    const result = page.getByTestId('task-result');
    await expect(result).toContainText('Task recorded. Fixora confirmed it.');
    await expect(result).toBeFocused();
    expect(taskPosts(sent)).toHaveLength(1);
    expect(taskPosts(sent)[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    const one = await serverTasks(job);
    expect(one.tasks).toHaveLength(1);
    // recorded under the version the read named (invariant 3)
    expect(one.tasks[0]).toMatchObject({
      description: words,
      scope_version_id: open.scope_version_id,
    });
    await expect(page.getByTestId('task')).toHaveCount(1);
    await expect(page.getByTestId('task-text')).toHaveText(words);
    // the form is empty again; nothing stays on the device once the server answered
    await expect(page.getByTestId('task-description')).toHaveValue('');
    expect(await page.evaluate((key) => localStorage.getItem(key), TASK_INTENTS)).toBe(
      JSON.stringify({ version: 1, intents: [] }),
    );
    // no money word anywhere on the screen (OD-W5-04)
    await expect(page.locator('main')).not.toContainText(/price|amount|cost|\$|USD/i);
    await checkAccessibility();

    // a reload shows the same history from the server
    await page.reload();
    await expect(page.getByTestId('task')).toHaveCount(1);
  });

  test('AC-3: before work starts the server offers no task; the screen says so and links to the scope screen', async ({
    page,
  }) => {
    const job = await arrivedJob();
    data(
      await api(job.technician, 'POST', `${base(job)}/accept`, {
        expected_version: job.workOrder.version,
      }),
      200,
      'acceptWorkOrder',
    );
    expect(await serverTasks(job)).toMatchObject({
      tasks: [],
      can_record_task: false,
      scope_version_id: null,
    });
    await signIn(page, job.technician.token);
    await page.goto(`/jobs/${job.requestId}/tasks`);
    await expect(page.getByTestId('tasks-closed')).toContainText(
      'Fixora does not offer recording a task on this job right now.',
    );
    await expect(page.getByTestId('task-form')).toHaveCount(0);
    await page.getByTestId('tasks-scope-link').click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${job.requestId}/scope$`));
  });

  test('AC-4: another technician sees no task of the job; the real read refuses them', async ({
    page,
  }) => {
    const job = await arrivedJob();
    await inProgressByApi(job);
    const other = await arrivedJob();
    await signIn(page, other.technician.token);
    await page.goto(`/jobs/${job.requestId}/tasks`);
    await expect(page.getByTestId('tasks-absent')).toBeVisible();
    await expect(page.getByTestId('task-form')).toHaveCount(0);
    const answer = await api(other.technician, 'GET', `${base(job)}/tasks`);
    expect(answer.status).toBe(403);
  });
});
