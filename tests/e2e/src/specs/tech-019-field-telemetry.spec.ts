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
 * FIX-TECH-019 AC-2 and AC-3 against the REAL E2E composition: no `page.route` and no stub of the
 * API origin anywhere in this file (founder round 20). The job is seeded as in
 * `tech-016-offline-queue.spec.ts`. The app runs with the development sink (the console), so every
 * report the reporter lets through is read here from the page's console, exactly as the sink got it.
 * The server half of AC-2 in the browser is the API's `x-correlation-id` answer header (the E2E API
 * logs at `warn`, so its request log line is not in `api.log` for a 2xx or 4xx: plan F5; the line
 * itself is pinned by `apps/api/src/http/server.test.ts`).
 */

const ALLOWED = [
  'kind',
  'name',
  'route',
  'code',
  'state',
  'correlationId',
  'operation',
  'network',
  'app',
  'build',
];
/** A position the browser would give if the app ever asked (it never does: FIX-TECH-018). */
const POSITION = { latitude: 29.7604, longitude: -95.3698 };

interface WorkOrder {
  readonly id: string;
  readonly version: number;
}
interface Job {
  readonly requestId: string;
  readonly technician: TestPrincipal;
  readonly workOrder: WorkOrder;
}
type Report = Readonly<Record<string, string>>;

async function signIn(page: Page, token: string): Promise<void> {
  await page.goto('/health');
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, token] as const,
  );
}

/** The reads still running per page, and how many failed: a report nobody read proves nothing. */
const reads = new WeakMap<Report[], { pending: Promise<void>[]; failed: number }>();

/** Every report the development sink printed, as the sink received it. */
function reportsOf(page: Page): Report[] {
  const seen: Report[] = [];
  const state = { pending: [] as Promise<void>[], failed: 0 };
  reads.set(seen, state);
  page.on('console', (message) => {
    if (!message.text().startsWith('[fixora report]')) return;
    const argument = message.args()[1];
    if (argument === undefined) return;
    // a report printed as the test ends can no longer be read; `expectClean` waits for all before it
    state.pending.push(
      argument.jsonValue().then(
        (value: unknown) => {
          seen.push(value as Report);
        },
        () => {
          state.failed += 1;
        },
      ),
    );
  });
  return seen;
}

/** Every API exchange of the page: operation path, method, the id it sent, the id the API answered. */
interface Exchange {
  readonly path: string;
  readonly method: string;
  readonly sent: string;
  readonly answered: string | undefined;
  readonly status: number;
}
function exchanges(page: Page): Exchange[] {
  const seen: Exchange[] = [];
  page.on('response', (response) => {
    const request = response.request();
    if (!request.url().startsWith(`${API_ORIGIN}/api/`) || request.method() === 'OPTIONS') return;
    seen.push({
      path: new URL(request.url()).pathname.replace('/api/v1', ''),
      method: request.method(),
      sent: request.headers()['x-correlation-id'] ?? '',
      answered: response.headers()['x-correlation-id'],
      status: response.status(),
    });
  });
  return seen;
}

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

async function goOffline(context: BrowserContext, page: Page): Promise<void> {
  await context.setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
}

/** AC-3: nothing a report holds is customer content, a location or an identifier of the job. */
async function expectClean(reports: Report[], secrets: readonly string[]): Promise<void> {
  const state = reads.get(reports);
  await Promise.all(state?.pending ?? []);
  expect(state?.failed, 'every report printed so far was read').toBe(0);
  expect(reports.length).toBeGreaterThan(0);
  for (const report of reports) {
    for (const field of Object.keys(report))
      expect(ALLOWED, JSON.stringify(report)).toContain(field);
    const text = JSON.stringify(report);
    for (const secret of secrets) expect(text, `${secret} leaked in ${text}`).not.toContain(secret);
    // a random id can hold the same digits by chance, so ids are taken out first
    const withoutIds = text.replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      '<id>',
    );
    for (const digits of ['297604', '953698']) {
      expect(withoutIds.replace(/\D/g, ''), text).not.toContain(digits);
    }
    expect(report.app).toBe('technician');
    expect(report.build).toMatch(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/);
    expect(['online', 'offline']).toContain(report.network);
    expect(report.route).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
  }
}

test.describe.serial('FIX-TECH-019 field telemetry on the real server', () => {
  test.setTimeout(120_000);
  test.use({ geolocation: POSITION, permissions: ['geolocation'] });

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });

  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  test('AC-2, AC-3: one correlation id joins the queued finding report, the replayed request, the server answer and the committed report; no report carries the words, the ids or the position', async ({
    page,
    context,
  }) => {
    const job = await acceptedJob();
    await signIn(page, job.technician.token);
    const reports = reportsOf(page);
    const seen = exchanges(page);
    await page.goto(`/jobs/${job.requestId}/findings`);
    await expect(page.getByRole('heading', { name: 'Findings', level: 1 })).toBeVisible();
    await expect(page.getByTestId('finding-form')).toBeVisible();
    await expect.poll(() => reports.some((r) => r.name === 'findings_viewed')).toBe(true);

    await goOffline(context, page);
    const words = `Water stain behind the heater, Mrs Alvarez ${String(Date.now())}`;
    await page.getByTestId('finding-input').fill(words);
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-result')).toHaveAttribute(
      'data-finding-state',
      'queued',
    );

    const queued = await expect
      .poll(() => reports.find((r) => r.name === 'offline_operation_queued')?.correlationId)
      .toMatch(/^[0-9a-f-]{36}$/)
      .then(() => reports.find((r) => r.name === 'offline_operation_queued'));
    const id = queued?.correlationId ?? '';
    expect(queued).toMatchObject({
      kind: 'funnel',
      route: '/jobs/[requestId]/findings',
      network: 'offline',
    });
    await expect.poll(() => reports.some((r) => r.name === 'offline_entered')).toBe(true);
    // the stored envelope holds the same id (the replay will send it)
    const stored = await keptText(page, 'fixora.technician.offline-queue.v1');
    expect(stored).toContain(id);

    // online: the app replays the kept finding on the browser's own `online` event
    await context.setOffline(false);
    await expect(page.getByTestId('finding-result')).toContainText(
      'Finding saved. Fixora confirmed it.',
    );
    const replay = seen.find(
      (e) =>
        e.method === 'POST' && e.path === `/technician/work-orders/${job.workOrder.id}/findings`,
    );
    // the replayed request SENT the id, and the real server ANSWERED with it
    expect(replay).toMatchObject({ sent: id, answered: id, status: 200 });
    await expect
      .poll(() => reports.find((r) => r.name === 'offline_operation_committed')?.correlationId)
      .toBe(id);
    await expect
      .poll(() => reports.find((r) => r.name === 'technician_finding_saved')?.correlationId)
      .toBe(id);
    await expect.poll(() => reports.some((r) => r.name === 'online_restored')).toBe(true);
    expect(reports.find((r) => r.name === 'feature_flag_exposed')?.code).toBe('service_worker_on');

    await expectClean(reports, [
      words,
      'Water stain',
      'Alvarez',
      job.requestId,
      job.workOrder.id,
      job.technician.token,
    ]);
    // the browser was never asked for the position (FIX-TECH-018), and nothing carried it
    // (the values are scanned above; a random build id may hold any letters, so only keys here)
    const keys = reports.flatMap((r) => Object.keys(r));
    expect(
      keys.filter((k) =>
        /^(lat|lng|lon|latitude|longitude|coords?|coordinates|position|location|eta|accuracy)$/i.test(
          k,
        ),
      ),
    ).toEqual([]);
  });

  test('AC-2: a real refused read reports api_failed and load_failed with the id its request sent and the server answered', async ({
    page,
  }) => {
    const job = await acceptedJob();
    await signIn(page, job.technician.token);
    const reports = reportsOf(page);
    const seen = exchanges(page);
    const stranger = '0d0d0d0d-0000-4000-8000-00000000abcd';
    await page.goto(`/offers/${stranger}`);
    const refused = await expect
      .poll(() => seen.find((e) => e.path.includes(stranger) && e.status >= 400)?.sent)
      .toMatch(/^[0-9a-f-]{36}$/)
      .then(() => seen.find((e) => e.path.includes(stranger) && e.status >= 400));
    expect(refused?.answered).toBe(refused?.sent);
    const id = refused?.sent ?? '';
    await expect
      .poll(() => reports.find((r) => r.name === 'api_failed' && r.correlationId === id))
      .toMatchObject({ kind: 'error', route: '/offers/[offerId]', correlationId: id });
    const failed = reports.find((r) => r.name === 'api_failed' && r.correlationId === id);
    expect(failed?.operation).toMatch(/^[a-z][A-Za-z]+$/);
    expect(failed?.code).toMatch(/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/);
    await expect.poll(() => reports.find((r) => r.name === 'load_failed')?.correlationId).toBe(id);
    await expectClean(reports, [stranger, job.requestId, job.technician.token]);
  });
});
