import type { Page } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  STORAGE_ORIGIN,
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
  refuseStorage,
  retireSchedulingFixture,
  seedVisit,
  storedObjects,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-TECH-010 against the REAL E2E composition (plan section 5, AC-1 to AC-3): no `page.route` and
 * no stub of the API origin anywhere in this file (founder round 20). The visit arrives through the
 * real Fulfillment routes, the work order is created by the real staff route and work is started
 * through the real routes; the photo goes from the screen through the real upload request, the
 * loopback object store (FIX-HO-005 D10: it checks the signed type, size and expiry and refuses on
 * demand) and the real attach, which inspects the stored object. The real `getCompletionEvidence`
 * read is the oracle of every assertion.
 */

interface WorkOrder {
  readonly id: string;
  readonly version: number;
}
interface EvidenceRow {
  readonly id: string;
  readonly evidence_kind: string;
  readonly content_type: string;
  readonly size_bytes: number;
  readonly processing_status: string;
}
interface Evidence {
  readonly evidence: EvidenceRow[];
  readonly can_add_evidence: boolean;
  readonly evidence_limits: { allowed_content_types: string[]; max_size_bytes: number } | null;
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

/** Every call the page made to the API and to storage, in order (method, where, status). */
function traffic(page: Page): { what: string; status: number; url: string }[] {
  const seen: { what: string; status: number; url: string }[] = [];
  page.on('response', (response) => {
    const request = response.request();
    const url = request.url();
    if (url.startsWith(STORAGE_ORIGIN)) {
      seen.push({ what: `${request.method()} storage`, status: response.status(), url });
    } else if (request.method() === 'POST' && url.startsWith(`${API_ORIGIN}/api/`)) {
      const path = new URL(url).pathname.replace(/^\/api\/v1\/technician\/work-orders\/[^/]+/, '');
      seen.push({
        what: `POST ${path.replace(/\/evidence\/[^/]+\/attach$/, '/evidence/attach')}`,
        status: response.status(),
        url,
      });
    }
  });
  // a refused upload answers without CORS headers, so the browser reports a failed request
  page.on('requestfailed', (request) => {
    if (request.url().startsWith(STORAGE_ORIGIN)) {
      seen.push({ what: `${request.method()} storage`, status: 0, url: request.url() });
    }
  });
  return seen;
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

async function serverEvidence(job: Job): Promise<Evidence> {
  return data<Evidence>(
    await api(job.technician, 'GET', `${base(job)}/evidence`),
    200,
    'getCompletionEvidence',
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

/** A small photo: the server checks the declared type and the exact size, never the bytes. */
const photo = (name = 'after.jpg', size = 4096) => ({
  name,
  mimeType: 'image/jpeg',
  buffer: Buffer.alloc(size, 0xff),
});

/**
 * AC-3: nothing of a link or an object key is anywhere the page can keep it: local and session
 * storage (the fixture session aside), IndexedDB, Cache Storage, cookies, the URL and the console.
 */
async function expectNothingKept(
  page: Page,
  secrets: readonly string[],
  consoleLines: readonly string[],
): Promise<void> {
  const kept = await page.evaluate(async (sessionKey) => {
    const dump = (store: Storage, skip?: string) =>
      Object.keys(store)
        .filter((key) => key !== skip)
        .map((key) => `${key}=${store.getItem(key) ?? ''}`)
        .join('\n');
    const databases =
      typeof indexedDB.databases === 'function'
        ? (await indexedDB.databases()).map((d) => d.name ?? '')
        : [];
    const cacheNames = typeof caches === 'undefined' ? [] : await caches.keys();
    return [
      dump(localStorage),
      dump(sessionStorage, sessionKey),
      databases.join(','),
      cacheNames.join(','),
      document.cookie,
      location.href,
      history.length > 0 ? JSON.stringify(history.state) : '',
    ].join('\n');
  }, FIXTURE_SESSION_KEY);
  for (const secret of secrets) {
    expect(kept).not.toContain(secret);
    for (const line of consoleLines) expect(line).not.toContain(secret);
  }
  expect(kept).not.toMatch(/work-orders\/|\/upload\/|upload_url/);
  expect(await page.evaluate(() => localStorage.length)).toBe(0);
}

test.describe.serial('FIX-TECH-010 Evidence capture and upload on the real server', () => {
  test.setTimeout(180_000);

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
    await activateSchedulingFixture();
  });

  test.beforeEach(async () => {
    await refuseStorage(0);
  });

  test.afterAll(async () => {
    await refuseStorage(0);
    await retireSchedulingFixture();
  });

  test('AC-1 and AC-3: from started work a photo goes from the screen to storage and is listed as attached only after the server attached it; nothing of the link is kept', async ({
    page,
    checkAccessibility,
  }) => {
    const job = await arrivedJob();
    await inProgressByApi(job);
    const consoleLines: string[] = [];
    page.on('console', (message) => consoleLines.push(message.text()));
    await signIn(page, job.technician.token);
    const seen = traffic(page);

    // from the scope screen to the evidence screen
    await page.goto(`/jobs/${job.requestId}/scope`);
    await page.getByTestId('scope-evidence-link').click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${job.requestId}/evidence$`));
    await expect(page.getByRole('heading', { name: 'Photos', level: 1 })).toBeVisible();
    expect(await serverEvidence(job)).toMatchObject({
      evidence: [],
      can_add_evidence: true,
      evidence_limits: {
        allowed_content_types: ['image/jpeg', 'image/png'],
        max_size_bytes: 100_000,
      },
    });
    await expect(page.getByTestId('evidence-empty')).toHaveText(
      'No photos are attached to this job.',
    );
    await expect(page.getByTestId('evidence-limits')).toContainText(
      'Fixora takes JPEG, PNG photos of up to 97.7 KB each.',
    );
    await expect(page.getByTestId('evidence-camera')).toHaveAttribute('capture', 'environment');
    await expect(page.getByTestId('evidence-camera')).toHaveAttribute(
      'accept',
      'image/jpeg,image/png',
    );
    await checkAccessibility();

    // a photo on the page is not evidence; sending it without saying what it shows sends nothing
    const before = await storedObjects();
    await page.getByTestId('evidence-file').setInputFiles(photo());
    await expect(page.getByTestId('evidence-picked')).toContainText(
      'is not evidence until Fixora attaches it',
    );
    await page.getByTestId('evidence-send').click();
    await expect(page.getByTestId('evidence-kind-problem')).toBeVisible();
    await expect(page.getByTestId('evidence-kind-BEFORE')).toBeFocused();
    expect(seen).toEqual([]);
    await checkAccessibility();

    await page.getByTestId('evidence-kind-AFTER').check();
    await page.getByTestId('evidence-send').click();
    await expect(page.getByTestId('evidence-result')).toContainText(
      'Photo attached. Fixora confirmed it.',
    );
    await expect(page.getByTestId('evidence-result')).toBeFocused();
    // one slot, one upload to storage, one attach, in that order
    expect(seen.map((s) => [s.what, s.status])).toEqual([
      ['POST /evidence', 201],
      ['PUT storage', 200],
      ['POST /evidence/attach', 200],
    ]);
    expect((await storedObjects()).count).toBe(before.count + 1);
    // the list is the server's: one attached row, exactly as the real read holds it
    const held = await serverEvidence(job);
    expect(
      held.evidence.map((e) => [
        e.evidence_kind,
        e.content_type,
        e.size_bytes,
        e.processing_status,
      ]),
    ).toEqual([['AFTER', 'image/jpeg', 4096, 'UPLOADED']]);
    await expect(page.getByTestId('evidence-item')).toHaveCount(1);
    await expect(page.getByTestId('evidence-item').first()).toHaveAttribute(
      'data-status',
      'attached',
    );
    await expect(page.getByTestId('evidence-item-attached')).toContainText(
      'Attached. Fixora confirmed it',
    );
    await expect(page.getByTestId('evidence-item').first()).toContainText('After work: JPEG, 4 KB');
    await checkAccessibility();

    // AC-3: the link the page used is nowhere the page can keep it, before and after a reload
    const link = seen.find((s) => s.what === 'PUT storage')?.url ?? '';
    expect(link).toContain('/upload/');
    await expectNothingKept(page, [link, new URL(link).pathname], consoleLines);
    await page.reload();
    await expect(page.getByTestId('evidence-item')).toHaveCount(1);
    await expectNothingKept(page, [link, new URL(link).pathname], consoleLines);
  });

  test('AC-2: a refused upload shows recovery and keeps the photo, what it shows and its slot; one Try again finishes it on the same slot', async ({
    page,
    checkAccessibility,
  }) => {
    const job = await arrivedJob();
    await inProgressByApi(job);
    await signIn(page, job.technician.token);
    const seen = traffic(page);
    await page.goto(`/jobs/${job.requestId}/evidence`);
    await page.getByTestId('evidence-kind-COMPLETION').check();
    await page.getByTestId('evidence-file').setInputFiles(photo('done.jpg', 6144));
    await refuseStorage(1);
    await page.getByTestId('evidence-send').click();
    const attempt = page.getByTestId('evidence-attempt');
    await expect(attempt).toHaveAttribute('data-evidence-state', 'upload_failed');
    await expect(attempt).toContainText('The photo could not be sent');
    await expect(attempt).toContainText('Completion: JPEG, 6 KB');
    await expect(attempt).toBeFocused();
    // the server holds the slot, not evidence
    expect((await serverEvidence(job)).evidence.map((e) => e.processing_status)).toEqual([
      'PENDING_UPLOAD',
    ]);
    await checkAccessibility();

    await page.getByTestId('evidence-retry').click();
    await expect(page.getByTestId('evidence-result')).toContainText(
      'Photo attached. Fixora confirmed it.',
    );
    // the same slot: one request, a refused send, the send again, one attach
    expect(seen.map((s) => [s.what, s.status])).toEqual([
      ['POST /evidence', 201],
      ['PUT storage', 0],
      ['PUT storage', 200],
      ['POST /evidence/attach', 200],
    ]);
    expect(
      (await serverEvidence(job)).evidence.map((e) => [e.evidence_kind, e.processing_status]),
    ).toEqual([['COMPLETION', 'UPLOADED']]);
  });

  test('AC-2: a link that keeps failing is replaced by a new slot; the old slot is abandoned, nothing is attached twice', async ({
    page,
  }) => {
    const job = await arrivedJob();
    await inProgressByApi(job);
    await signIn(page, job.technician.token);
    const seen = traffic(page);
    await page.goto(`/jobs/${job.requestId}/evidence`);
    await page.getByTestId('evidence-kind-BEFORE').check();
    await page.getByTestId('evidence-file').setInputFiles(photo('before.jpg'));
    await refuseStorage(2);
    await page.getByTestId('evidence-send').click();
    await expect(page.getByTestId('evidence-attempt')).toHaveAttribute(
      'data-evidence-state',
      'upload_failed',
    );
    await page.getByTestId('evidence-retry').click();
    await expect(page.getByTestId('evidence-attempt')).toHaveAttribute(
      'data-evidence-state',
      'upload_failed',
    );
    await expect(page.getByTestId('evidence-attempt')).toContainText('Before work: JPEG, 4 KB');
    await page.getByTestId('evidence-retry').click();
    await expect(page.getByTestId('evidence-result')).toContainText(
      'Photo attached. Fixora confirmed it.',
    );
    expect(seen.map((s) => [s.what, s.status])).toEqual([
      ['POST /evidence', 201],
      ['PUT storage', 0],
      ['PUT storage', 0],
      ['POST /evidence', 201],
      ['PUT storage', 200],
      ['POST /evidence/attach', 200],
    ]);
    expect((await serverEvidence(job)).evidence.map((e) => e.processing_status)).toEqual([
      'REJECTED',
      'UPLOADED',
    ]);
    await expect(page.getByTestId('evidence-item-not-attached')).toHaveCount(1);
    await expect(page.getByTestId('evidence-item-attached')).toHaveCount(1);
  });

  test('local evidence is not preserved evidence: after a reload the unfinished slot is listed as not evidence, and checking it says the photo never arrived', async ({
    page,
  }) => {
    const job = await arrivedJob();
    await inProgressByApi(job);
    await signIn(page, job.technician.token);
    await page.goto(`/jobs/${job.requestId}/evidence`);
    await page.getByTestId('evidence-kind-AFTER').check();
    await page.getByTestId('evidence-file').setInputFiles(photo());
    await refuseStorage(1);
    await page.getByTestId('evidence-send').click();
    await expect(page.getByTestId('evidence-attempt')).toHaveAttribute(
      'data-evidence-state',
      'upload_failed',
    );
    await page.reload();
    // the photo is gone with the page; the server's slot is listed as not evidence
    await expect(page.getByTestId('evidence-attempt')).toHaveCount(0);
    await expect(page.getByTestId('evidence-item-open')).toContainText('It is not evidence yet.');
    await page.getByTestId('evidence-check').click();
    await expect(page.getByTestId('evidence-attempt')).toHaveAttribute(
      'data-evidence-state',
      'not_stored',
    );
    await expect(page.getByTestId('evidence-attempt')).toContainText('take or choose it again');
    await expect(page.getByTestId('evidence-retry')).toHaveCount(0);
    expect((await serverEvidence(job)).evidence.map((e) => e.processing_status)).toEqual([
      'PENDING_UPLOAD',
    ]);
  });

  test('rule 7: before work starts the server offers no photo; the screen says so and links to the scope screen', async ({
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
    expect(await serverEvidence(job)).toMatchObject({ evidence: [], can_add_evidence: false });
    await signIn(page, job.technician.token);
    await page.goto(`/jobs/${job.requestId}/evidence`);
    await expect(page.getByTestId('evidence-closed')).toContainText(
      'Fixora does not offer adding photos to this job right now.',
    );
    await expect(page.locator('input[type="file"]')).toHaveCount(0);
    await page.getByTestId('evidence-scope-link').click();
    await expect(page).toHaveURL(new RegExp(`/jobs/${job.requestId}/scope$`));
  });

  test('a stranger sees no photo of the job; the real read refuses them', async ({ page }) => {
    const job = await arrivedJob();
    await inProgressByApi(job);
    const other = await arrivedJob();
    await signIn(page, other.technician.token);
    await page.goto(`/jobs/${job.requestId}/evidence`);
    await expect(page.getByTestId('evidence-absent')).toBeVisible();
    await expect(page.locator('input[type="file"]')).toHaveCount(0);
    expect((await api(other.technician, 'GET', `${base(job)}/evidence`)).status).toBe(403);
  });
});
