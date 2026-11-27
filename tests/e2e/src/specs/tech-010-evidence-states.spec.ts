import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  STORAGE_ORIGIN,
  TECHNICIAN_WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  takeContractViolations,
  test,
} from '../harness/index.js';

/**
 * FIX-TECH-010: the states of the evidence screen that the real server cannot be driven to on
 * demand (an attach answer held then lost, each final refusal, no limits configured, the camera
 * returning no photo, the device offline, a refused read, a long server type at 360 px). Every one
 * runs against a MOCKED API origin and a mocked storage origin, and every 2xx API body served is held
 * to the published contract by the E2E control server (`checkMockedAnswer`; the spec fails on any
 * violation). The journey itself runs UNMOCKED in `tech-010-evidence.spec.ts`.
 */
const CONTRACTOR = '33333333-3333-4333-8333-333333333333';
const TECHNICIAN = 'abcdef12-3333-4333-8333-333333333333';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const E1 = '11111111-1111-4111-8111-111111111111';
const CORS = {
  'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id, idempotency-replayed',
};
const LINK = `${STORAGE_ORIGIN}/upload/zq-mocked-link-token`;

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
const error = (code: string, details: Record<string, unknown> = {}) => ({
  error: { code, message: 'x', retryable: false, details },
});

const row = (extra: Record<string, unknown> = {}) => ({
  id: E1,
  work_order_id: WORK_ORDER,
  evidence_kind: 'AFTER',
  content_type: 'image/jpeg',
  size_bytes: 4096,
  processing_status: 'PENDING_UPLOAD',
  uploaded_at: null,
  version: 1,
  ...extra,
});
const ATTACHED = row({
  processing_status: 'UPLOADED',
  uploaded_at: '2030-01-05T15:00:00Z',
  version: 2,
});
const LIMITS = { allowed_content_types: ['image/jpeg', 'image/png'], max_size_bytes: 20_971_520 };
const evidenceBody = (extra: Record<string, unknown> = {}) => ({
  data: {
    work_order_id: WORK_ORDER,
    evidence: [],
    can_add_evidence: true,
    evidence_limits: LIMITS,
    ...extra,
  },
});
const workOrder = () => ({
  id: WORK_ORDER,
  service_request_id: REQUEST,
  state: 'IN_PROGRESS',
  state_changed_at: '2030-01-05T14:00:00Z',
  version: 5,
});
const slot = () => ({
  data: {
    work_order: workOrder(),
    evidence: row(),
    upload: {
      method: 'PUT',
      upload_url: LINK,
      expires_at: '2099-01-01T00:00:00Z',
      required_headers: {
        'content-type': 'image/jpeg',
        'content-length': '4096',
        'if-none-match': '*',
      },
    },
  },
});
const attached = () => ({ data: { work_order: workOrder(), evidence: ATTACHED } });

type Handler = (route: Route) => Promise<void>;
interface Mocks {
  readonly read?: Handler;
  readonly request?: Handler;
  readonly attach?: Handler;
}

/** One dispatcher over the API origin and the storage origin. */
async function mock(page: Page, mocks: Mocks = {}): Promise<{ puts: number }> {
  const counts = { puts: 0 };
  await page.route(`${STORAGE_ORIGIN}/**`, async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({
        status: 204,
        headers: {
          'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN,
          'access-control-allow-methods': 'PUT',
          'access-control-allow-headers': 'content-type, if-none-match',
        },
      });
      return;
    }
    counts.puts += 1;
    await route.fulfill({
      status: 200,
      headers: { 'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN },
    });
  });
  await page.route(`${API_ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const method = request.method();
    if (method === 'OPTIONS') return route.continue(); // the real API answers the preflight
    const path = new URL(request.url()).pathname.replace('/api/v1', '');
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
    const base = `/technician/work-orders/${WORK_ORDER}`;
    if (path === `${base}/evidence` && method === 'GET') {
      return (mocks.read ?? ((r) => answer(r, 200, evidenceBody())))(route);
    }
    if (path === `${base}/evidence` && method === 'POST') {
      return (mocks.request ?? ((r) => answer(r, 201, slot())))(route);
    }
    if (path === `${base}/evidence/${E1}/attach` && method === 'POST') {
      return (mocks.attach ?? ((r) => answer(r, 200, attached())))(route);
    }
    return answer(route, 500, error('INTERNAL_UNEXPECTED'));
  });
  return counts;
}

const photo = { name: 'after.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(4096, 0xff) };

async function openAndPick(page: Page): Promise<void> {
  await page.goto(`/jobs/${REQUEST}/evidence`);
  await expect(page.getByTestId('evidence-form')).toBeVisible();
  await page.getByTestId('evidence-kind-AFTER').check();
  await page.getByTestId('evidence-file').setInputFiles(photo);
}

test('signed-out access to the evidence screen redirects to sign-in and calls no API', async ({
  page,
}) => {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(`${API_ORIGIN}/api/`)) calls.push(request.url());
  });
  await page.goto(`/jobs/${REQUEST}/evidence`);
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(calls).toEqual([]);
});

test.describe('Evidence (mocked states)', () => {
  test('AC-1: while the attach answer is outstanding nothing says "attached"; a lost answer is "may or may not" and Try again attaches without sending the photo again; only then is it listed', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let attaches = 0;
    let lost = true;
    let done = false;
    const counts = await mock(page, {
      attach: async (route) => {
        attaches += 1;
        if (attaches === 1) await held;
        if (lost) {
          // the answer never arrives (every automatic retry of the same key too)
          await route.abort('connectionreset');
          return;
        }
        done = true;
        await answer(route, 200, attached());
      },
      read: (route) =>
        answer(route, 200, evidenceBody(done ? { evidence: [ATTACHED] } : { evidence: [row()] })),
    });
    await openAndPick(page);
    await page.getByTestId('evidence-send').click();
    await expect(page.getByTestId('evidence-attempt')).toHaveAttribute(
      'data-evidence-state',
      'attaching',
    );
    await expect(page.getByTestId('evidence-live')).toContainText('It is not attached yet.');
    await expect(page.getByText(/attached\. Fixora confirmed/i)).toHaveCount(0);
    expect(counts.puts).toBe(1);
    release?.();
    await expect(page.getByTestId('evidence-attempt')).toHaveAttribute(
      'data-evidence-state',
      'unknown',
    );
    await expect(page.getByTestId('evidence-problem')).toContainText(
      'It may or may not have been attached.',
    );
    await expect(page.getByTestId('evidence-attempt')).toContainText('After work: JPEG, 4 KB');
    await expect(page.getByTestId('evidence-item-attached')).toHaveCount(0);
    await expect(page.getByText(/attached\. Fixora confirmed/i)).toHaveCount(0);
    await checkAccessibility();
    lost = false;
    await page.getByTestId('evidence-retry').click();
    await expect(page.getByTestId('evidence-result')).toContainText(
      'Photo attached. Fixora confirmed it.',
    );
    await expect(page.getByTestId('evidence-item-attached')).toHaveCount(1);
    // the photo reached storage once: Try again attached it, it never sent it again
    expect(counts.puts).toBe(1);
  });

  test('a type or size Fixora does not take: the server limits are named, nothing goes to storage, no Try again', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const counts = await mock(page, {
      request: (route) => answer(route, 422, error('SERVICE_EVIDENCE_LIMIT_EXCEEDED')),
    });
    await openAndPick(page);
    await page.getByTestId('evidence-send').click();
    await expect(page.getByTestId('evidence-attempt')).toHaveAttribute(
      'data-evidence-state',
      'file_refused',
    );
    await expect(page.getByTestId('evidence-limits-refused')).toHaveText(
      'Fixora takes JPEG, PNG photos of up to 20 MB each.',
    );
    await expect(page.getByTestId('evidence-retry')).toHaveCount(0);
    expect(counts.puts).toBe(0);
    await page.getByTestId('evidence-remove').click();
    await expect(page.getByTestId('evidence-form')).toBeVisible();
  });

  test('final refusals: not now, forbidden and not set up say nothing was attached and offer no Try again', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const codes: [number, string, string][] = [
      [409, 'SERVICE_WRITE_NOT_ALLOWED_IN_STATE', 'not_now'],
      [403, 'AUTH_FORBIDDEN', 'forbidden'],
      [422, 'SERVICE_EVIDENCE_LIMITS_NOT_SET', 'not_set_up'],
    ];
    let next = 0;
    await mock(page, {
      request: (route) => {
        const [status, code] = codes[next] ?? [500, 'INTERNAL_UNEXPECTED'];
        return answer(route, status, error(code));
      },
    });
    for (const [, , state] of codes) {
      await openAndPick(page);
      await page.getByTestId('evidence-send').click();
      await expect(page.getByTestId('evidence-attempt')).toHaveAttribute(
        'data-evidence-state',
        state,
      );
      await expect(page.getByTestId('evidence-problem')).toContainText('It is not attached.');
      await expect(page.getByTestId('evidence-retry')).toHaveCount(0);
      next += 1;
    }
  });

  test('no limits configured, or can_add_evidence false: no capture control, and the list stays', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let body = evidenceBody({ evidence_limits: null, evidence: [ATTACHED] });
    await mock(page, { read: (route) => answer(route, 200, body) });
    await page.goto(`/jobs/${REQUEST}/evidence`);
    await expect(page.getByTestId('evidence-not-set-up')).toHaveText(
      'Photo upload is not available yet.',
    );
    await expect(page.locator('input[type="file"]')).toHaveCount(0);
    await expect(page.getByTestId('evidence-item-attached')).toHaveCount(1);
    body = evidenceBody({ can_add_evidence: false, evidence: [ATTACHED] });
    await page.getByTestId('evidence-refresh').click();
    await expect(page.getByTestId('evidence-closed')).toBeVisible();
    await expect(page.locator('input[type="file"]')).toHaveCount(0);
  });

  test('the camera gives no photo: an explanation, the file choice still offered, nothing else changed', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await mock(page);
    await page.goto(`/jobs/${REQUEST}/evidence`);
    await page.getByTestId('evidence-kind-BEFORE').check();
    await page.getByTestId('evidence-camera').dispatchEvent('cancel');
    await expect(page.getByTestId('evidence-result')).toContainText('No photo was taken');
    await expect(page.getByTestId('evidence-result')).toContainText(
      'allow it in the device settings',
    );
    await expect(page.getByTestId('evidence-kind-BEFORE')).toBeChecked();
    await expect(page.getByTestId('evidence-file')).toBeVisible();
    await checkAccessibility();
  });

  test('offline at the tap: nothing is sent and the photo stays on the page; online again, Try again sends it', async ({
    page,
    context,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().includes('/evidence'))
        posts.push(request.url());
    });
    await mock(page);
    await openAndPick(page);
    await context.setOffline(true);
    await page.getByTestId('evidence-send').click();
    await expect(page.getByTestId('evidence-attempt')).toHaveAttribute(
      'data-evidence-state',
      'offline',
    );
    await expect(page.getByTestId('evidence-attempt')).toContainText('After work: JPEG, 4 KB');
    expect(posts).toEqual([]);
    await context.setOffline(false);
    await page.getByTestId('evidence-retry').click();
    await expect(page.getByTestId('evidence-result')).toContainText(
      'Photo attached. Fixora confirmed it.',
    );
  });

  test('a refused read shows the neutral refusal and nothing of the evidence', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page, { read: (route) => answer(route, 403, error('AUTH_FORBIDDEN')) });
    await page.goto(`/jobs/${REQUEST}/evidence`);
    await expect(page.getByTestId('evidence-refused')).toBeVisible();
    await expect(page.locator('input[type="file"]')).toHaveCount(0);
  });

  test('a long server media type at 360 px: shown whole, no horizontal scroll', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const long = `image/x-${'a'.repeat(240)}`;
    await mock(page, {
      read: (route) =>
        answer(
          route,
          200,
          evidenceBody({ evidence: [row({ content_type: long, processing_status: 'REJECTED' })] }),
        ),
    });
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto(`/jobs/${REQUEST}/evidence`);
    await expect(page.getByTestId('evidence-item-not-attached')).toBeVisible();
    await expect(page.getByTestId('evidence-item')).toContainText(long);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
  });
});
