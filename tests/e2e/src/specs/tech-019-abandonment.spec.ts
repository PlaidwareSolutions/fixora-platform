import type { BrowserContext, Page } from '@playwright/test';

import {
  activateFulfillmentPolicies,
  activateSchedulingFixture,
  api,
  createHouseholdFor,
  createPropertyFor,
  data,
  expect,
  FIXTURE_SESSION_KEY,
  mintPlatformAdmin,
  mintPrincipal,
  retireSchedulingFixture,
  seedOffers,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-TECH-019 Part 2 (plan `docs/implementation/FIX-TECH-019-part2-plan.md` section 3) against the
 * REAL E2E composition: no `page.route` and no stub of the API origin anywhere in this file (founder
 * round 20). The job is seeded as in `tech-019-field-telemetry.spec.ts`. Every report is read from
 * the development sink (the console) and `workflow_abandoned` reports are COUNTED, so "nothing was
 * reported" is a count of zero after a report of the next page has arrived.
 */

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

const KEPT = 'e2e.fixora-reports';

/**
 * Every report the development sink printed, as the sink received it (read as JSON text). A report
 * printed while the document is being left (`pagehide`) never reaches Playwright's console listener
 * (found by this lane: the app does print it, the unloading document's console is not delivered), so
 * the same init script also appends every report to this tab's sessionStorage, read back after the
 * reload by `keptReports`. Test-side observation of the development sink only; the app is unchanged.
 */
async function reportsOf(page: Page): Promise<Report[]> {
  await page.addInitScript((key: string) => {
    /* eslint-disable no-console -- observing the development sink, which is the console */
    const print = console.info.bind(console);
    console.info = (...args: unknown[]) => {
      if (args[0] === '[fixora report]') {
        const text = JSON.stringify(args[1]);
        print(`[fixora report json] ${text}`);
        sessionStorage.setItem(key, `${sessionStorage.getItem(key) ?? ''}${text}\n`);
      }
      print(...args);
    };
    /* eslint-enable no-console */
  }, KEPT);
  const seen: Report[] = [];
  page.on('console', (message) => {
    const text = message.text();
    if (!text.startsWith('[fixora report json] ')) return;
    seen.push(JSON.parse(text.slice('[fixora report json] '.length)) as Report);
  });
  return seen;
}

/** Every report this tab's sink received, across documents (a reload included). */
async function keptReports(page: Page): Promise<Report[]> {
  const text = await page.evaluate((key) => sessionStorage.getItem(key) ?? '', KEPT);
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Report);
}

const abandoned = (reports: readonly Report[]): Report[] =>
  reports.filter((r) => r.name === 'workflow_abandoned');

async function acceptedJob(): Promise<Job & { readonly offerId: string }> {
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
  return { requestId: world.requestId, technician, workOrder, offerId: seeded.offerId };
}

async function openFindings(page: Page, job: Job, reports: readonly Report[]): Promise<void> {
  await page.goto(`/jobs/${job.requestId}/findings`);
  await expect(page.getByTestId('finding-form')).toBeVisible();
  await expect.poll(() => reports.some((r) => r.name === 'findings_viewed')).toBe(true);
}

/** Leaves the findings by its own link (a client route change) and waits for My jobs to report. */
async function leaveToJobs(page: Page, reports: readonly Report[]): Promise<void> {
  await page.getByTestId('back-to-jobs').click();
  await expect(page).toHaveURL(/\/jobs$/);
  await expect.poll(() => reports.some((r) => r.name === 'jobs_viewed')).toBe(true);
}

function expectOnly(
  report: Report | undefined,
  route: string,
  code: string,
  secrets: readonly string[],
): void {
  expect(Object.keys(report ?? {}).sort()).toEqual(
    ['app', 'build', 'code', 'kind', 'name', 'network', 'route'].sort(),
  );
  expect(report).toMatchObject({ kind: 'funnel', name: 'workflow_abandoned', route, code });
  const text = JSON.stringify(report);
  for (const secret of secrets) expect(text, secret).not.toContain(secret);
}

async function goOffline(context: BrowserContext, page: Page): Promise<void> {
  await context.setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
}

test.describe.serial('FIX-TECH-019 Part 2: workflow abandonment on the real server', () => {
  test.setTimeout(120_000);

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });

  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  test('R1: leaving the findings with nothing typed reports nothing', async ({ page }) => {
    const job = await acceptedJob();
    await signIn(page, job.technician.token);
    const reports = await reportsOf(page);
    await openFindings(page, job, reports);
    await leaveToJobs(page, reports);
    expect(abandoned(reports)).toEqual([]);
  });

  test('R2: leaving the findings with words typed reports entry_unsent once, with the route template and the stage only', async ({
    page,
  }) => {
    const job = await acceptedJob();
    await signIn(page, job.technician.token);
    const reports = await reportsOf(page);
    await openFindings(page, job, reports);
    const words = `Water stain behind the heater, Mrs Alvarez ${String(Date.now())}`;
    await page.getByTestId('finding-input').fill(words);
    await leaveToJobs(page, reports);
    await expect.poll(() => abandoned(reports).length).toBe(1);
    expectOnly(abandoned(reports)[0], '/jobs/[requestId]/findings', 'entry_unsent', [
      words,
      'Alvarez',
      job.requestId,
      job.workOrder.id,
    ]);
    // a second route change from My jobs reports nothing more
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Schedule' })
      .click();
    await expect.poll(() => reports.some((r) => r.name === 'schedule_viewed')).toBe(true);
    expect(abandoned(reports)).toHaveLength(1);
  });

  test('R2: a reload with words typed (pagehide) reports entry_unsent once', async ({ page }) => {
    const job = await acceptedJob();
    await signIn(page, job.technician.token);
    const reports = await reportsOf(page);
    await openFindings(page, job, reports);
    await page.getByTestId('finding-input').fill('Water stain behind the heater');
    await page.reload();
    await expect(page.getByTestId('finding-form')).toBeVisible();
    // the report of the left document, as its sink received it (see reportsOf)
    const kept = abandoned(await keptReports(page));
    expect(kept).toHaveLength(1);
    expectOnly(kept[0], '/jobs/[requestId]/findings', 'entry_unsent', [
      'Water stain',
      job.requestId,
    ]);
  });

  test('R4: after a finding Fixora saved, leaving reports nothing', async ({ page }) => {
    const job = await acceptedJob();
    await signIn(page, job.technician.token);
    const reports = await reportsOf(page);
    await openFindings(page, job, reports);
    await page.getByTestId('finding-input').fill('Water stain behind the heater');
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-result')).toContainText(
      'Finding saved. Fixora confirmed it.',
    );
    await leaveToJobs(page, reports);
    expect(abandoned(reports)).toEqual([]);
  });

  test('R4: after Forget it on a kept finding (its words put back in the form), leaving reports nothing; a new edit re-arms', async ({
    page,
    context,
  }) => {
    const job = await acceptedJob();
    await signIn(page, job.technician.token);
    const reports = await reportsOf(page);
    await openFindings(page, job, reports);
    await goOffline(context, page);
    await page.getByTestId('finding-input').fill('Water stain behind the heater');
    await page.getByTestId('save-finding').click();
    await expect(page.getByTestId('finding-result')).toHaveAttribute(
      'data-finding-state',
      'queued',
    );
    await page.getByTestId('finding-forget').click();
    // the forget re-reads the findings, which fails offline; online, Try again reads them, and the
    // words of the forgotten finding are back in the form (in memory, never sent)
    await context.setOffline(false);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
    const retry = page.getByRole('button', { name: 'Try again' });
    await expect(retry).toBeVisible();
    await retry.click();
    await expect(page.getByTestId('finding-input')).toHaveValue('Water stain behind the heater');
    await leaveToJobs(page, reports);
    expect(abandoned(reports)).toEqual([]);

    // the same screen again: words put back by a Forget it, then edited, are held again
    await openFindings(page, job, reports);
    await page.getByTestId('finding-input').fill('Water stain, edited');
    await leaveToJobs(page, reports);
    await expect.poll(() => abandoned(reports).length).toBe(1);
  });

  test('R2: leaving an offer with the decline confirmation open reports confirm_open; with it closed, nothing', async ({
    page,
  }) => {
    const owner = await mintPrincipal('homeowner');
    const householdId = await createHouseholdFor(owner);
    const propertyId = await createPropertyFor(owner, householdId);
    const world = await seedOffers(1, { requester: owner, propertyId });
    const seeded = world.offers[0];
    if (seeded === undefined) throw new Error('no offer was seeded');
    await signIn(page, seeded.technician.token);
    const reports = await reportsOf(page);
    const leaveToOffers = async (): Promise<void> => {
      await page.getByTestId('back-to-offers').click();
      await expect(page).toHaveURL(/\/offers$/);
      await expect.poll(() => reports.some((r) => r.name === 'job_offers_viewed')).toBe(true);
    };

    await page.goto(`/offers/${seeded.offerId}`);
    await expect(page.getByTestId('decline')).toBeVisible();
    await page.getByTestId('decline').click();
    await expect(page.locator('[data-state="confirm_decline"]')).toBeVisible();
    await page.getByRole('button', { name: 'Keep the offer' }).click();
    await expect(page.locator('[data-state="confirm_decline"]')).toHaveCount(0);
    await leaveToOffers();
    expect(abandoned(reports)).toEqual([]);

    await page.goto(`/offers/${seeded.offerId}`);
    await page.getByTestId('decline').click();
    await expect(page.locator('[data-state="confirm_decline"]')).toBeVisible();
    await leaveToOffers();
    await expect.poll(() => abandoned(reports).length).toBe(1);
    expectOnly(abandoned(reports)[0], '/offers/[offerId]', 'confirm_open', [seeded.offerId]);
  });
});
