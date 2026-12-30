import type { Page, Request, Route } from '@playwright/test';

import {
  API_ORIGIN,
  TECHNICIAN_WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  takeContractViolations,
  test,
} from '../harness/index.js';

/**
 * FIX-TECH-015 D8 (AC-2, "incompatible pending state is rejected visibly"): pending local state kept
 * by another build, which the real server cannot put on a device, is seeded into the device storage
 * before the app starts. The API origin is MOCKED, and every 2xx body served is held to the published
 * contract by the E2E control server (`checkMockedAnswer`; the spec fails on any violation). Runs in
 * the `technician` project (service workers blocked): the check needs no worker. The worker, the
 * caches and the update flow run UNMOCKED in `tech-015-update-pwa.spec.ts`. The mock dispatcher is
 * FIX-TECH-016's (`tech-016-offline-queue-states.spec.ts`), copied, not shared.
 */
const CONTRACTOR = '33333333-3333-4333-8333-333333333333';
const TECHNICIAN = 'abcdef12-3333-4333-8333-333333333333';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const OWNER = '44444444-4444-4444-8444-444444444444';
const F1 = '11111111-1111-4111-8111-111111111111';
const CORS = {
  'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id, idempotency-replayed',
};
const WORDS = 'Corroded shut-off valve under the sink.';
const QUEUE_KEY = 'fixora.technician.offline-queue.v1';
const FINDING_INTENTS_KEY = 'fixora.technician.finding-intents.v1';
const KEPT_KEY = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';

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
const workOrder = (version: number) => ({
  id: WORK_ORDER,
  service_request_id: REQUEST,
  state: 'TECH_REVIEW',
  state_changed_at: '2030-01-05T14:00:00Z',
  version,
});
const finding = {
  id: F1,
  work_order_id: WORK_ORDER,
  source_type: 'TECHNICIAN_CONFIRMED',
  description: WORDS,
  observed_at: '2030-01-05T15:00:00Z',
  supersedes_finding_id: null,
  recorded_at: '2030-01-05T15:01:00Z',
};

async function mock(page: Page): Promise<void> {
  await page.route(`${API_ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const method = request.method();
    if (method === 'OPTIONS') return route.continue(); // the real API answers the preflight
    const path = new URL(request.url()).pathname.replace('/api/v1', '');
    if (path === '/me/organization-memberships') {
      return answer(route, 200, {
        data: {
          user_id: OWNER,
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
      return answer(route, 200, { data: { work_orders: [workOrder(4)] } });
    }
    if (path === `/technician/service-requests/${REQUEST}/diagnostic-brief`) {
      return answer(route, 409, error('DIAGNOSIS_RESULT_NOT_READY'));
    }
    if (path === `/technician/work-orders/${WORK_ORDER}/findings`) {
      if (method === 'GET') {
        return answer(route, 200, {
          data: {
            work_order_id: WORK_ORDER,
            findings: [finding],
            work_order_version: 4,
            can_record_finding: true,
            correctable_finding_ids: [F1],
            can_accept_work_order: false,
          },
        });
      }
      return answer(route, 200, { data: { work_order: workOrder(4), finding } });
    }
    return answer(route, 500, error('INTERNAL_UNEXPECTED'));
  });
}

/** Every POST the page made to the API (path and key). */
function posts(page: Page): { path: string; key: string | undefined }[] {
  const seen: { path: string; key: string | undefined }[] = [];
  page.on('request', (request: Request) => {
    if (request.method() === 'POST' && request.url().startsWith(`${API_ORIGIN}/api/`)) {
      seen.push({
        path: new URL(request.url()).pathname.replace('/api/v1', ''),
        key: request.headers()['idempotency-key'],
      });
    }
  });
  return seen;
}

/** A queued finding as FIX-TECH-016 stores it, of this person; `extra` makes it another build's. */
const operation = (n: number, extra: Record<string, unknown> = {}) => ({
  operation_id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`,
  operation_type: 'service.record_finding',
  operation_version: 1,
  entity_type: 'WorkOrder',
  entity_id: WORK_ORDER,
  expected_entity_version: 3,
  created_at: '2030-01-05T14:30:00.000Z',
  payload: {
    expected_version: 3,
    description: n === 1 ? WORDS : `Another build's words ${String(n)}`,
    observed_at: '2030-01-05T14:30:00.000Z',
    supersedes_finding_id: null,
  },
  subject_id: n === 1 ? REQUEST : `99999999-9999-4999-8999-00000000000${String(n)}`,
  owner_id: OWNER,
  correlation_id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(n).padStart(12, '0')}`,
  status: 'QUEUED',
  ...extra,
});

/** Seeds the device storage on a document with no app code, before the app starts. */
async function seed(page: Page, items: Record<string, string>): Promise<void> {
  await page.goto('/health');
  await page.evaluate((entries) => {
    for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
  }, items);
}

const stored = (page: Page, key: string): Promise<string | null> =>
  page.evaluate((k) => localStorage.getItem(k), key);
const notice = (page: Page) => page.locator('[data-pwa="local-state"]');

test('incompatible pending state is removed and shown, never sent; the compatible queued finding is kept and replayed once with its own key (AC-2, D8)', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const sent = posts(page);
  await mock(page);
  await seed(page, {
    [QUEUE_KEY]: JSON.stringify({
      version: 1,
      operations: [
        operation(1),
        // FIX-TECH-016 Part 3 (photos held on the device) is not in this build: fails closed
        operation(2, { operation_type: 'service.add_completion_evidence_metadata' }),
        operation(3, { operation_version: 2 }),
      ],
    }),
    // a store of another format, and a store this build does not have
    [FINDING_INTENTS_KEY]: JSON.stringify({ version: 2, intents: [{ words: 'x' }] }),
    'fixora.technician.evidence-photos.v1': JSON.stringify({ version: 1, photos: ['p'] }),
  });

  await page.goto(`/jobs/${REQUEST}/findings`);
  await expect(notice(page)).toBeVisible();
  await expect(notice(page)).toContainText('Some work on this device could not be used');
  await expect(notice(page)).toContainText('2 changes waiting to be sent, and other work,');
  await expect(notice(page)).toContainText('Nothing of it was sent to Fixora');
  // nothing of another build's words is shown
  await expect(page.locator('main')).not.toContainText("Another build's words");

  // the compatible finding is sent ONCE, with the key it was queued with, and confirmed
  await expect(page.getByTestId('finding-result')).toContainText(
    'Finding saved. Fixora confirmed it.',
  );
  expect(sent).toEqual([{ path: `/technician/work-orders/${WORK_ORDER}/findings`, key: KEPT_KEY }]);
  // nothing incompatible is left on the device
  expect(await stored(page, FINDING_INTENTS_KEY)).toBeNull();
  expect(await stored(page, 'fixora.technician.evidence-photos.v1')).toBeNull();
  expect(await stored(page, QUEUE_KEY)).toBe(JSON.stringify({ version: 1, operations: [] }));
  await checkAccessibility();

  await page.getByRole('button', { name: 'Got it' }).click();
  await expect(notice(page)).toHaveCount(0);
  // a reload finds nothing to reject and sends nothing more
  await page.reload();
  await expect(page.getByTestId('findings-list')).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
  expect(sent).toHaveLength(1);
});

test('signed out: an unreadable queue is removed and shown on the entry screen, and nothing at all is sent (D8)', async ({
  page,
}) => {
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(API_ORIGIN)) requests.push(request.url());
  });
  await seed(page, { [QUEUE_KEY]: '{"version":1,"operations":' });
  await page.goto('/');
  await expect(notice(page)).toContainText(
    'Work kept on this device by another version of the app could not be used',
  );
  expect(await stored(page, QUEUE_KEY)).toBeNull();
  await page.waitForTimeout(500);
  expect(requests.filter((url) => url.includes('/findings'))).toEqual([]);
});
