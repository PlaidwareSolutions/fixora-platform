import type { Page } from '@playwright/test';

import {
  API_ORIGIN,
  CONTRACTOR_ORIGIN,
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
  seedContractorAdmin,
  seedVisit,
  test,
} from '../harness/index.js';
import type { Company, TestPrincipal } from '../harness/index.js';

/**
 * FIX-CON-009 Part 2 against the REAL E2E composition: no `page.route` and no stub of the API
 * origin anywhere in this file. The company's administrator is seeded over the real API
 * (`seedContractorAdmin`); a technician of that company accepts an offer and sets the visit time
 * through the real Fulfillment routes (`seedVisit`), and staff create the work order through the
 * real route. The real `getContractorJobReport` answer is the oracle: the screen must show exactly
 * its counts. Runs in the `technician` project because `seedVisit` needs the scheduling fixture,
 * which the `chromium` project's fail-closed specs need absent.
 */
test.use({ baseURL: CONTRACTOR_ORIGIN });

/** The contract's order of the closed lists (`ContractorJobReportResponse`), as the screen lists them. */
const REASONS = ['REQUEST_CANCELLED', 'STAFF_TAKEOVER', 'WORK_COMPLETED', 'UNRECORDED'] as const;
const STATES = [
  'CREATED',
  'ACCEPTED',
  'TECH_REVIEW',
  'SCOPE_CONFIRMED',
  'SCHEDULED',
  'EN_ROUTE',
  'ARRIVED',
  'IN_PROGRESS',
  'COMPLETED',
  'CUSTOMER_REVIEW',
  'CLOSED',
  'SCOPE_CHANGE_PENDING',
  'CUSTOMER_APPROVED',
  'CUSTOMER_REJECTED',
  'CANCELLED',
] as const;

interface Report {
  readonly contractor_id: string;
  readonly as_of: string;
  readonly assignments: {
    readonly live: number;
    readonly ended_by_reason: Record<(typeof REASONS)[number], number>;
  };
  readonly work_orders: { readonly by_state: Record<(typeof STATES)[number], number> };
}

const REPORT_PATH = /\/api\/v1\/contractors\/[0-9a-f-]+\/job-report$/;

async function serverReport(company: Company): Promise<Report> {
  return data<Report>(
    await api(company.admin, 'GET', `/contractors/${company.organizationId}/job-report`),
    200,
    'getContractorJobReport',
  );
}

async function signIn(page: Page, principal: TestPrincipal): Promise<void> {
  await page.goto('/sign-in');
  await page.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/dashboard$/);
}

/** Every request the page makes to the report path, mocked by nothing. */
function reportReads(page: Page): string[] {
  const seen: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'GET' && REPORT_PATH.test(request.url())) seen.push(request.url());
  });
  return seen;
}

/** The words the screen puts beside each count, written out here so a swapped label fails. */
const REASON_WORDS: Record<(typeof REASONS)[number], string> = {
  REQUEST_CANCELLED: 'Ended: Request cancelled',
  STAFF_TAKEOVER: 'Ended: Taken back by Fixora',
  WORK_COMPLETED: 'Ended: Work completed',
  UNRECORDED: 'Ended: No reason recorded',
};
const STATE_WORDS: Record<(typeof STATES)[number], string> = {
  CREATED: 'New, waiting for the technician to accept',
  ACCEPTED: 'Accepted by the technician',
  TECH_REVIEW: 'Being checked by the technician',
  SCOPE_CONFIRMED: 'Work to do confirmed',
  SCHEDULED: 'Scheduled',
  EN_ROUTE: 'Technician on the way',
  ARRIVED: 'Technician arrived',
  IN_PROGRESS: 'Work in progress',
  COMPLETED: 'Work finished, waiting for the homeowner to confirm',
  CUSTOMER_REVIEW: 'Confirmed by the homeowner, not closed yet',
  CLOSED: 'Closed',
  SCOPE_CHANGE_PENDING: 'Change to the work, waiting for the homeowner',
  CUSTOMER_APPROVED: 'Change to the work, approved by the homeowner',
  CUSTOMER_REJECTED: 'Change to the work, declined by the homeowner',
  CANCELLED: 'Cancelled',
};

/** Every row the screen shows, in row order: its words and its count. */
async function shownRows(page: Page, table: string): Promise<[string, number][]> {
  const shown = page.getByTestId(table).getByTestId('count-row');
  const words = await shown.getByRole('rowheader').allTextContents();
  const cells = await shown.getByTestId('count').allTextContents();
  return words.map((word, index) => [word, Number(cells[index])]);
}

/** The order the screen lists them in: the rows with work first, then the zeros. */
const workFirst = (rows: [string, number][]): [string, number][] => [
  ...rows.filter(([, count]) => count > 0),
  ...rows.filter(([, count]) => count === 0),
];

/** The counts the screen shows, table by table, in row order. */
async function shownCounts(page: Page, table: string): Promise<number[]> {
  const cells = await page.getByTestId(table).getByTestId('count').allTextContents();
  return cells.map(Number);
}

// times are shown in the viewer's own zone; these steps read them in one
test.use({ timezoneId: 'UTC' });

test.describe.serial('the job report against the real server', () => {
  let busy: Company;
  let technician: TestPrincipal;

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
    busy = await seedContractorAdmin('Fixture Jobs LLC');
    await ensureFixtureZone();
    const owner = await mintPrincipal('homeowner');
    const householdId = await createHouseholdFor(owner);
    const propertyId = await createPropertyFor(owner, householdId);
    const visit = await seedVisit({
      requester: owner,
      propertyId,
      contractorId: busy.organizationId,
    });
    technician = visit.technician;
    const assignments = data<{ assignments: { id: string; service_request_id: string }[] }>(
      await api(technician, 'GET', '/technician/assignments'),
      200,
      'listMyAssignments',
    ).assignments;
    const assignment = assignments.find((a) => a.service_request_id === visit.requestId);
    if (assignment === undefined) throw new Error('the accepted job is not listed');
    data(
      await api(await mintPlatformAdmin(), 'POST', '/manage/work-orders', {
        assignment_id: assignment.id,
      }),
      201,
      'createWorkOrder',
    );
  });

  test.afterAll(async () => {
    await retireSchedulingFixture();
  });

  test('signed out, the job report redirects to sign-in and calls nothing', async ({ page }) => {
    const calls: string[] = [];
    page.on('request', (request) => {
      if (request.url().startsWith(API_ORIGIN)) calls.push(new URL(request.url()).pathname);
    });
    await page.goto('/jobs');
    await expect(page).toHaveURL(/\/sign-in$/);
    expect(calls).toEqual([]);
  });

  test('an administrator reaches Jobs from the menu and sees exactly the counts the server holds', async ({
    page,
    checkAccessibility,
  }) => {
    const truth = await serverReport(busy);
    // the seeded world, as the server counts it: one live assignment and one created work order
    expect(truth.assignments.live).toBe(1);
    expect(truth.work_orders.by_state.CREATED).toBe(1);
    const reads = reportReads(page);
    await signIn(page, busy.admin);
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Jobs' })
      .click();
    await expect(page).toHaveURL(/\/jobs$/);
    await expect(page.getByRole('heading', { name: 'Jobs', level: 1 })).toBeVisible();
    await expect(page.getByTestId('assignment-counts')).toBeVisible();
    await page.getByRole('button', { name: 'Show every status' }).click();
    expect(await shownRows(page, 'assignment-counts')).toEqual([
      ['Open now', truth.assignments.live],
      ...workFirst(
        REASONS.map((reason) => [REASON_WORDS[reason], truth.assignments.ended_by_reason[reason]]),
      ),
    ]);
    expect(await shownRows(page, 'work-order-counts')).toEqual(
      workFirst(STATES.map((state) => [STATE_WORDS[state], truth.work_orders.by_state[state]])),
    );
    await expect(
      page
        .getByRole('table', { name: 'Jobs given to your company' })
        .getByRole('rowheader', { name: 'Open now' }),
    ).toBeVisible();
    await expect(page.getByTestId('report-read-at')).toHaveText(
      /^Updated [A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2} [AP]M UTC\.$/,
    );
    await expect(page.getByTestId('nothing-yet')).toHaveCount(0);
    await expect(page.locator('main input, main form, main textarea')).toHaveCount(0);
    await checkAccessibility();
    expect(reads).toHaveLength(1);
  });

  test('a company with no work sees every count at zero, said plainly, and the other company does not move it', async ({
    page,
    checkAccessibility,
  }) => {
    const quiet = await seedContractorAdmin('Fixture Quiet LLC');
    const truth = await serverReport(quiet);
    expect(truth.assignments.live).toBe(0);
    await signIn(page, quiet.admin);
    await page.goto('/jobs');
    await expect(page.getByTestId('nothing-yet')).toBeVisible();
    expect(await shownCounts(page, 'assignment-counts')).toEqual([0, 0, 0, 0, 0]);
    expect(await shownCounts(page, 'work-order-counts')).toEqual(STATES.map(() => 0));
    await checkAccessibility();
  });

  test('a technician of the company has no entry, sees the report is not available, and nothing is requested; the server refuses them too', async ({
    page,
    checkAccessibility,
  }) => {
    const refused = await api(technician, 'GET', `/contractors/${busy.organizationId}/job-report`);
    expect(refused.status).toBe(403);
    expect(refused.body.error?.code).toBe('AUTH_FORBIDDEN');
    const reads = reportReads(page);
    await signIn(page, technician);
    await expect(page.getByTestId('shell-role')).toHaveText('Technician');
    await expect(page.getByRole('link', { name: 'Jobs' })).toHaveCount(0);
    await page.goto('/jobs');
    await expect(page.locator('[data-state="forbidden"]')).toBeVisible();
    await expect(page.getByText('The job report is not available')).toBeVisible();
    await expect(page.getByTestId('count')).toHaveCount(0);
    await checkAccessibility();
    expect(reads).toEqual([]);
  });
});
