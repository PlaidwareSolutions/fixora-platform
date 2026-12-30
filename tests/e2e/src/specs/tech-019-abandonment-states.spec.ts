import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  TECHNICIAN_WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  takeContractViolations,
  test,
} from '../harness/index.js';

/**
 * FIX-TECH-019 Part 2 (plan `docs/implementation/FIX-TECH-019-part2-plan.md` section 3): workflow
 * abandonment in the states the real server is costly to drive to (started work with photos
 * allowed, a READY completion). The API origin is MOCKED and every 2xx body served is held to the
 * published contract by the E2E control server (`checkMockedAnswer`; the spec fails on any
 * violation). The unmocked journey is `tech-019-abandonment.spec.ts`. Every report is read from the
 * development sink (the console), exactly as the sink received it, and COUNTED.
 */
const CONTRACTOR = '33333333-3333-4333-8333-333333333333';
const TECHNICIAN = 'abcdef12-3333-4333-8333-333333333333';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const CORS = {
  'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id, idempotency-replayed',
};

test.afterEach(() => {
  expect(takeContractViolations()).toEqual([]);
});

async function answer(route: Route, status: number, body: unknown): Promise<void> {
  await checkMockedAnswer(route.request(), status, body);
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}
const error = (code: string) => ({
  error: { code, message: 'x', retryable: false, details: {} },
});

/** One statement serves both screens: photos allowed, and the completion check READY. */
const statement = () => ({
  data: {
    work_order_id: WORK_ORDER,
    evidence: [],
    can_add_evidence: true,
    evidence_limits: {
      allowed_content_types: ['image/jpeg', 'image/png'],
      max_size_bytes: 20_971_520,
    },
    can_complete_work: true,
    work_order_version: 5,
    completion_check: {
      status: 'READY',
      missing_kinds: [],
      required_evidence: [{ evidence_kind: 'AFTER', minimum: 1, verified_count: 1 }],
    },
  },
});
const workOrder = (state = 'IN_PROGRESS', version = 5) => ({
  id: WORK_ORDER,
  service_request_id: REQUEST,
  state,
  state_changed_at: '2030-01-05T14:00:00Z',
  version,
});

/** The mocked API; every POST is counted (nothing may be sent by leaving). */
async function mock(page: Page): Promise<string[]> {
  const posts: string[] = [];
  await page.route(`${API_ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const method = request.method();
    if (method === 'OPTIONS') return route.continue(); // the real API answers the preflight
    const path = new URL(request.url()).pathname.replace('/api/v1', '');
    if (method === 'POST') posts.push(path);
    if (path === '/me/organization-memberships') {
      return answer(route, 200, {
        data: {
          user_id: '44444444-4444-4444-8444-444444444444',
          memberships: [
            {
              organization_membership_id: '55555555-5555-4555-8555-555555555555',
              organization_id: CONTRACTOR,
              started_at: '2026-11-01T00:00:00Z',
              role_keys: ['opaque'],
            },
          ],
        },
      });
    }
    if (/^\/contractors\/[^/]+\/technicians\/me$/.test(path)) {
      return answer(route, 200, {
        data: {
          id: TECHNICIAN,
          contractor_id: CONTRACTOR,
          status: 'ACTIVE',
          created_at: '2026-10-28T18:00:00.000Z',
          profile_started_at: '2026-10-30T18:00:00.000Z',
          status_changed_at: '2026-11-02T00:00:00Z',
          version: 3,
          service_profile_approved: true,
        },
      });
    }
    if (/^\/contractors\/[^/]+$/.test(path)) {
      return answer(route, 200, {
        data: { id: CONTRACTOR, legal_name: 'Acme Heating LLC', version: 1 },
      });
    }
    if (path === `/technician/contractors/${CONTRACTOR}/work-orders`) {
      return answer(route, 200, { data: { work_orders: [workOrder()] } });
    }
    if (path === `/technician/work-orders/${WORK_ORDER}/evidence` && method === 'GET') {
      return answer(route, 200, statement());
    }
    // everything else (the page left to) fails; no POST is answered with success
    return answer(route, 500, error('INTERNAL_UNEXPECTED'));
  });
  return posts;
}

type Report = Readonly<Record<string, string>>;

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

/** Leaves by the main navigation (a client route change) and waits for the next page's report. */
async function leaveToJobs(page: Page, reports: readonly Report[]): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'My jobs' })
    .click();
  await expect(page).toHaveURL(/\/jobs$/);
  // a report of the next page has arrived, so any departure report (sent before it) is counted
  await expect.poll(() => reports.some((r) => r.route === '/jobs')).toBe(true);
}

/** Exactly the fields of plan D-1, nothing of the job. */
function expectOnly(report: Report | undefined, route: string, code: string): void {
  expect(report).toBeDefined();
  expect(Object.keys(report ?? {}).sort()).toEqual(
    ['app', 'build', 'code', 'kind', 'name', 'network', 'route'].sort(),
  );
  expect(report).toMatchObject({ kind: 'funnel', name: 'workflow_abandoned', route, code });
  expect(JSON.stringify(report)).not.toContain(REQUEST);
  expect(JSON.stringify(report)).not.toContain(WORK_ORDER);
}

const photo = { name: 'after.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(4096, 0xff) };

test.describe('FIX-TECH-019 Part 2: workflow abandonment (mocked states)', () => {
  test('evidence: leaving with nothing chosen reports nothing', async ({ page, signInAs }) => {
    await signInAs('homeowner');
    const posts = await mock(page);
    const reports = await reportsOf(page);
    await page.goto(`/jobs/${REQUEST}/evidence`);
    await expect(page.getByTestId('evidence-form')).toBeVisible();
    await expect.poll(() => reports.some((r) => r.name === 'evidence_viewed')).toBe(true);
    await leaveToJobs(page, reports);
    expect(abandoned(reports)).toEqual([]);
    expect(posts).toEqual([]);
  });

  test('evidence: leaving with a photo in memory reports photo_unsent once, and sends nothing', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = await mock(page);
    const reports = await reportsOf(page);
    await page.goto(`/jobs/${REQUEST}/evidence`);
    await expect(page.getByTestId('evidence-form')).toBeVisible();
    await page.getByTestId('evidence-kind-AFTER').check();
    await page.getByTestId('evidence-file').setInputFiles(photo);
    await expect(page.locator('#evidence-picked-heading')).toBeVisible();
    await leaveToJobs(page, reports);
    await expect.poll(() => abandoned(reports).length).toBe(1);
    expectOnly(abandoned(reports)[0], '/jobs/[requestId]/evidence', 'photo_unsent');
    expect(posts).toEqual([]);
  });

  test('evidence: what the photo shows chosen alone is entry_unsent', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page);
    const reports = await reportsOf(page);
    await page.goto(`/jobs/${REQUEST}/evidence`);
    await page.getByTestId('evidence-kind-AFTER').check();
    await leaveToJobs(page, reports);
    await expect.poll(() => abandoned(reports).length).toBe(1);
    expectOnly(abandoned(reports)[0], '/jobs/[requestId]/evidence', 'entry_unsent');
  });

  test('completion: leaving with the confirmation open reports confirm_open once; nothing is sent', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = await mock(page);
    const reports = await reportsOf(page);
    await page.goto(`/jobs/${REQUEST}/complete`);
    await page.getByTestId('completion-open').click();
    await expect(page.getByTestId('completion-confirm')).toBeVisible();
    await leaveToJobs(page, reports);
    await expect.poll(() => abandoned(reports).length).toBe(1);
    expectOnly(abandoned(reports)[0], '/jobs/[requestId]/complete', 'confirm_open');
    expect(posts).toEqual([]);
  });

  test('completion: the confirmation opened then closed ("Not now") reports nothing', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page);
    const reports = await reportsOf(page);
    await page.goto(`/jobs/${REQUEST}/complete`);
    await page.getByTestId('completion-open').click();
    await expect(page.getByTestId('completion-confirm')).toBeVisible();
    await page.getByTestId('completion-confirm-no').click();
    await expect(page.getByTestId('completion-confirm')).toHaveCount(0);
    await leaveToJobs(page, reports);
    expect(abandoned(reports)).toEqual([]);
  });

  test('completion: a reload with the confirmation open (pagehide) reports confirm_open once', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page);
    await reportsOf(page);
    await page.goto(`/jobs/${REQUEST}/complete`);
    await page.getByTestId('completion-open').click();
    await expect(page.getByTestId('completion-confirm')).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('completion-open')).toBeVisible();
    // the report of the left document, as its sink received it (see reportsOf)
    const kept = abandoned(await keptReports(page));
    expect(kept).toHaveLength(1);
    expectOnly(kept[0], '/jobs/[requestId]/complete', 'confirm_open');
  });
});
