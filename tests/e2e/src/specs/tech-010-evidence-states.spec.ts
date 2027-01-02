import { crc32 } from 'node:zlib';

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
import { PLANTED, phonePhoto } from '../harness/phone-photo.js';
import {
  pageErrors,
  pastTheWait,
  signOutThenSignInB,
  unavailableWithWait,
} from '../harness/person-change.js';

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
    // FIX-TECH-012 D-3: the completion statement the read also carries (contract-required)
    can_complete_work: false,
    work_order_version: 1,
    completion_check: { status: 'NOT_NOW', missing_kinds: [], required_evidence: [] },
    ...extra,
  },
});
const WORK_ORDER_2 = '77777777-7777-4777-8777-777777777777';
const workOrder = (id = WORK_ORDER) => ({
  id,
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
  /** The upload to storage (default: stored). */
  readonly storage?: Handler;
  /** The job's work order as the person's list names it now (default: WORK_ORDER). */
  readonly current?: () => string;
}

/** One dispatcher over the API origin and the storage origin. */
async function mock(page: Page, mocks: Mocks = {}): Promise<{ puts: number; posts: string[] }> {
  const counts = { puts: 0, posts: [] as string[] };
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
    if (mocks.storage !== undefined) {
      await mocks.storage(route);
      return;
    }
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
    if (method === 'POST') counts.posts.push(path);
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
      return answer(route, 200, {
        data: { work_orders: [workOrder(mocks.current?.() ?? WORK_ORDER)] },
      });
    }
    if (path === `/technician/work-orders/${WORK_ORDER_2}/evidence` && method === 'GET') {
      return answer(route, 200, evidenceBody({ work_order_id: WORK_ORDER_2 }));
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

const photo = phonePhoto();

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

  test('review m2: a type or size outside the server-stated limits is refused on the device: no request is made at all', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let limits: Record<string, unknown> = {
      allowed_content_types: ['image/png'],
      max_size_bytes: 20_971_520,
    };
    const counts = await mock(page, {
      read: (route) => answer(route, 200, evidenceBody({ evidence_limits: limits })),
    });
    // a JPEG where only PNG is stated
    await openAndPick(page);
    await page.getByTestId('evidence-send').click();
    await expect(page.getByTestId('evidence-attempt')).toHaveAttribute(
      'data-evidence-state',
      'file_refused',
    );
    await expect(page.getByTestId('evidence-refused-here')).toContainText('Nothing was sent');
    await expect(page.getByTestId('evidence-limits-refused')).toHaveText(
      'Fixora takes PNG photos of up to 20 MB each.',
    );
    await expect(page.getByTestId('evidence-retry')).toHaveCount(0);
    // a 4096-byte photo where at most 1000 bytes are stated
    limits = { allowed_content_types: ['image/jpeg'], max_size_bytes: 1000 };
    await openAndPick(page);
    await page.getByTestId('evidence-send').click();
    await expect(page.getByTestId('evidence-attempt')).toHaveAttribute(
      'data-evidence-state',
      'file_refused',
    );
    await expect(page.getByTestId('evidence-refused-here')).toBeVisible();
    expect(counts.posts).toEqual([]);
    expect(counts.puts).toBe(0);
  });

  test('review n6: an attach answered 200 with the photo NOT attached is not a confirmation', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page, {
      attach: (route) => answer(route, 200, { data: { work_order: workOrder(), evidence: row() } }),
      read: (route) => answer(route, 200, evidenceBody({ evidence: [row()] })),
    });
    await openAndPick(page);
    await page.getByTestId('evidence-send').click();
    await expect(page.getByTestId('evidence-attempt')).toHaveAttribute(
      'data-evidence-state',
      'unknown',
    );
    await expect(page.getByTestId('evidence-result')).toHaveCount(0);
    await expect(page.getByText(/attached\. Fixora confirmed/i)).toHaveCount(0);
  });

  test('review m3: leaving the screen during the upload abandons the attempt: no attach is sent', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const counts = await mock(page, {
      storage: async (route) => {
        await held;
        try {
          await route.fulfill({
            status: 200,
            headers: { 'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN },
          });
        } catch {
          // the page aborted the upload when it left the screen
        }
      },
    });
    await openAndPick(page);
    await page.getByTestId('evidence-send').click();
    await expect(page.getByTestId('evidence-attempt')).toHaveAttribute(
      'data-evidence-state',
      'uploading',
    );
    // a client-side navigation: the screen unmounts, the page and its scripts stay
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'My jobs' })
      .click();
    await expect(page).toHaveURL(/\/jobs$/);
    release?.();
    await page.waitForTimeout(1500);
    expect(counts.posts.filter((p) => p.endsWith('/attach'))).toEqual([]);
    expect(counts.posts.filter((p) => p.endsWith('/evidence'))).toHaveLength(1);
  });

  test('review m4: a re-read naming another work order drops the photo of the earlier one; nothing is sent to the new one', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let current = WORK_ORDER;
    const counts = await mock(page, {
      current: () => current,
      request: async (route) => {
        // meanwhile staff took the job over and it was given back with a new work order
        current = WORK_ORDER_2;
        await answer(route, 422, error('SERVICE_EVIDENCE_LIMITS_NOT_SET'));
      },
    });
    await openAndPick(page);
    await page.getByTestId('evidence-send').click();
    await expect(page.getByTestId('evidence-result')).toContainText(
      'This job now has another work order',
    );
    await expect(page.getByTestId('evidence-result')).toContainText(
      'nothing was attached to the new one',
    );
    await expect(page.getByTestId('evidence-attempt')).toHaveCount(0);
    await expect(page.getByTestId('evidence-picked')).toHaveCount(0);
    expect(counts.posts.filter((p) => p.includes(WORK_ORDER_2))).toEqual([]);
  });

  test("the server's own refusal (422) of a type or size: the server limits are named, nothing goes to storage, no Try again", async ({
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
    await expect(page.getByTestId('evidence-refused-here')).toHaveCount(0);
    expect(counts.posts.filter((p) => p.endsWith('/evidence'))).toHaveLength(1);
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

  /** A picture that must be drawn again (a PNG with details of its own), held until `release`. */
  async function slowPhoto(
    page: Page,
  ): Promise<{ file: ReturnType<typeof phonePhoto>; release: () => Promise<void> }> {
    const plain = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 24;
      canvas.height = 16;
      canvas.getContext('2d')?.fillRect(0, 0, 12, 16);
      const open = window.createImageBitmap.bind(window);
      const held = new Promise<void>((resolve) => {
        Object.assign(window, { releasePhoto: resolve });
      });
      window.createImageBitmap = (async (...given: [Blob]) => {
        await held;
        return open(...given);
      }) as typeof window.createImageBitmap;
      return canvas.toDataURL('image/png').split(',')[1] ?? '';
    });
    const png = Buffer.from(plain, 'base64');
    const details = Buffer.from(`${PLANTED} PLACE`);
    const named = Buffer.concat([Buffer.from('eXIf'), details]);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(details.length);
    const check = Buffer.alloc(4);
    check.writeUInt32BE(crc32(named));
    return {
      file: {
        name: 'slow.png',
        mimeType: 'image/png',
        // after the header: 8 bytes of signature and a part of 25
        buffer: Buffer.concat([png.subarray(0, 33), size, named, check, png.subarray(33)]),
      },
      release: () =>
        page.evaluate(() => {
          (window as unknown as { releasePhoto: () => void }).releasePhoto();
        }),
    };
  }

  test('a photo is sent without what the phone wrote beside it, and the size told to Fixora is the size that is sent', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const sent: Buffer[] = [];
    let told: unknown;
    await mock(page, {
      request: async (route) => {
        told = route.request().postDataJSON();
        await answer(route, 201, slot());
      },
      storage: async (route) => {
        sent.push(route.request().postDataBuffer() ?? Buffer.alloc(0));
        await route.fulfill({
          status: 200,
          headers: { 'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN },
        });
      },
    });
    expect(photo.buffer.includes(PLANTED)).toBe(true);
    await openAndPick(page);
    await expect(page.getByTestId('evidence-picked')).toContainText('JPEG, 4 KB');
    await page.getByTestId('evidence-send').click();
    await expect(page.getByTestId('evidence-result')).toContainText('Fixora confirmed');
    expect(told).toEqual({ evidence_kind: 'AFTER', content_type: 'image/jpeg', size_bytes: 4096 });
    expect(sent).toHaveLength(1);
    const bytes = Buffer.concat(sent);
    expect(bytes.length).toBe(4096);
    expect(bytes.includes(PLANTED)).toBe(false);
    // and it is still the picture
    const size = await page.evaluate(async (base64) => {
      const image = new Image();
      image.src = `data:image/jpeg;base64,${base64}`;
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    }, bytes.toString('base64'));
    expect(size).toEqual([16, 12]);
  });

  test('a photo whose details cannot be taken out is not added, and the next one is', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const counts = await mock(page);
    await openAndPick(page);
    await expect(page.getByTestId('evidence-picked')).toBeVisible();
    await page
      .getByTestId('evidence-file')
      .setInputFiles({ ...photo, buffer: Buffer.from('not a picture') });
    const result = page.getByTestId('evidence-result');
    await expect(result).toContainText('This photo cannot be used');
    await expect(result).toContainText('so it was not added');
    await expect(result).toBeFocused();
    // the photo before it is not sent in its place
    await expect(page.getByTestId('evidence-picked')).toHaveCount(0);
    await expect(page.getByTestId('evidence-kind-AFTER')).toBeChecked();
    expect(counts).toEqual({ puts: 0, posts: [] });
    await checkAccessibility();
    await page.getByTestId('evidence-file').setInputFiles(photo);
    await expect(page.getByTestId('evidence-picked')).toBeVisible();
    await expect(result).toHaveCount(0);
  });

  test('while a photo is made ready the page says so; the photo chosen last is the one that stays', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page);
    await page.goto(`/jobs/${REQUEST}/evidence`);
    await expect(page.getByTestId('evidence-form')).toBeVisible();
    const slow = await slowPhoto(page);
    await page.getByTestId('evidence-file').setInputFiles(slow.file);
    await expect(page.getByTestId('evidence-preparing')).toContainText('Getting the photo ready');
    await expect(page.getByTestId('evidence-live')).toContainText('Getting the photo ready');
    await expect(page.getByTestId('evidence-send')).toHaveCount(0);
    await page.getByTestId('evidence-file').setInputFiles(photo);
    await expect(page.getByTestId('evidence-picked')).toContainText('JPEG, 4 KB');
    await expect(page.getByTestId('evidence-preparing')).toHaveCount(0);
    await slow.release();
    await page.waitForTimeout(500); // the first one would have taken its place by now
    await expect(page.getByTestId('evidence-picked')).toContainText('JPEG, 4 KB');
    // on its own the same photo is drawn again, as a JPEG, and taken
    await page.getByTestId('evidence-file').setInputFiles(slow.file);
    await expect(page.getByTestId('evidence-picked')).toContainText('JPEG');
    await expect(page.getByTestId('evidence-picked')).not.toContainText('4 KB');
  });

  test('a photo still being made ready when the job gets another work order is not added', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let current = WORK_ORDER;
    const counts = await mock(page, { current: () => current });
    await page.goto(`/jobs/${REQUEST}/evidence`);
    await expect(page.getByTestId('evidence-form')).toBeVisible();
    const slow = await slowPhoto(page);
    await page.getByTestId('evidence-file').setInputFiles(slow.file);
    await expect(page.getByTestId('evidence-preparing')).toBeVisible();
    current = WORK_ORDER_2;
    await page.getByTestId('evidence-refresh').click();
    await expect(page.getByTestId('evidence-result')).toContainText(
      'This job now has another work order',
    );
    await slow.release();
    await expect(page.getByTestId('evidence-preparing')).toHaveCount(0);
    await page.waitForTimeout(300);
    await expect(page.getByTestId('evidence-picked')).toHaveCount(0);
    expect(counts.posts).toEqual([]);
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
    let done = false;
    await mock(page, {
      attach: async (route) => {
        done = true;
        await answer(route, 200, attached());
      },
      read: (route) => answer(route, 200, evidenceBody(done ? { evidence: [ATTACHED] } : {})),
    });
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
    await expect(page.getByTestId('evidence-item-attached')).toHaveCount(1);
  });

  test('review n7: an attach confirmed while the list does not show the photo says so, never "listed"', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page);
    await openAndPick(page);
    await page.getByTestId('evidence-send').click();
    await expect(page.getByTestId('evidence-result')).toContainText(
      'Fixora confirmed the photo is attached',
    );
    await expect(page.getByTestId('evidence-result')).toContainText(
      'The list below does not show it yet. Read the photos again to check.',
    );
    await expect(page.getByText('It is listed under Photos on this job')).toHaveCount(0);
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

test.describe('G-CMD-RETRY-PERSON-1: a send is never retried under another person (FIX-TECH-CMD-RETRY-PERSON)', () => {
  test('the slot request answers 503 with a wait, then A signs out and B signs in during it: exactly ONE slot POST, no upload, no attach, no page error', async ({
    page,
    signInAs,
  }) => {
    const errors = pageErrors(page);
    await signInAs('homeowner');
    const counts = await mock(page, {
      request: (route) => unavailableWithWait(route, TECHNICIAN_WEB_ORIGIN),
    });
    await openAndPick(page);
    await page.getByTestId('evidence-send').click();
    await expect.poll(() => counts.posts.length).toBe(1);
    const startedAt = Date.now();
    await signOutThenSignInB(page);
    await pastTheWait(page, startedAt);
    expect(counts.posts).toHaveLength(1);
    expect(counts.puts).toBe(0);
    expect(errors).toEqual([]);
  });

  test('the upload is held, and A signs out and B signs in during it: once it ends NO attach is sent (the photo run is bound to its screen), no page error', async ({
    page,
    signInAs,
  }) => {
    const errors = pageErrors(page);
    await signInAs('homeowner');
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const counts = await mock(page, {
      storage: async (route) => {
        await held;
        await route.fulfill({
          status: 200,
          headers: { 'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN },
        });
      },
    });
    await openAndPick(page);
    await page.getByTestId('evidence-send').click();
    await expect.poll(() => counts.puts).toBe(1);
    await signOutThenSignInB(page);
    release?.();
    await page.waitForTimeout(2_000);
    expect(counts.posts.filter((p) => p.endsWith('/attach'))).toEqual([]);
    expect(counts.posts).toHaveLength(1);
    expect(errors).toEqual([]);
  });
});
