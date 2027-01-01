import type { Page, Request, Route } from '@playwright/test';

import {
  API_ORIGIN,
  TECHNICIAN_WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  takeContractViolations,
  test,
} from '../harness/index.js';
import { deviceRefusesWrites, keptText } from '../harness/other-tab.js';

/**
 * FIX-TECH-017: the Sync Center states the real server cannot be driven to on demand (a replay with
 * no answer, a refused replay, a conflict while Fixora takes no finding, an answer arriving on another
 * screen, an owner that cannot be read). Every one runs against a MOCKED API origin, and every 2xx body
 * served is held to the published contract (`checkMockedAnswer`; the spec fails on any violation). The
 * journeys run UNMOCKED in `tech-017-sync-center.spec.ts`. The dispatcher is FIX-TECH-016's
 * (`tech-016-offline-queue-states.spec.ts`), copied, not shared. Queued entries and kept sends are
 * seeded into the device's storage exactly as the app writes them.
 */
const CONTRACTOR = '33333333-3333-4333-8333-333333333333';
const TECHNICIAN = 'abcdef12-3333-4333-8333-333333333333';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const OWNER = '44444444-4444-4444-8444-444444444444';
const OTHER = '45555555-4444-4444-8444-444444444444';
const OP = '11111111-1111-4111-8111-111111111111';
const CORR = '22222222-2222-4222-8222-222222222222';
const OFFER = '12121212-1212-4212-8212-121212121212';
const CORS = {
  'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id, idempotency-replayed',
};
const WORDS = 'Corroded shut-off valve under the sink.';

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
const findingsBody = (canRecord: boolean) => ({
  data: {
    work_order_id: WORK_ORDER,
    findings: [],
    work_order_version: 5,
    can_record_finding: canRecord,
    correctable_finding_ids: [],
    can_accept_work_order: false,
  },
});

type Handler = (route: Route) => Promise<void>;
interface Mocks {
  readonly memberships?: Handler;
  readonly findings?: Handler;
  readonly record?: Handler;
}

async function mock(page: Page, mocks: Mocks = {}): Promise<void> {
  await page.route(`${API_ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const method = request.method();
    if (method === 'OPTIONS') return route.continue();
    const path = new URL(request.url()).pathname.replace('/api/v1', '');
    if (path === '/me/organization-memberships') {
      if (mocks.memberships !== undefined) return mocks.memberships(route);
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
    if (path === `/technician/work-orders/${WORK_ORDER}/findings`) {
      if (method === 'GET')
        return (mocks.findings ?? ((r) => answer(r, 200, findingsBody(true))))(route);
      return (mocks.record ?? ((r) => answer(r, 503, error('SERVICE_UNAVAILABLE'))))(route);
    }
    return answer(route, 500, error('INTERNAL_UNEXPECTED'));
  });
}

/** Every request to the API that is not a read. */
function writes(page: Page): { path: string; key: string | undefined }[] {
  const seen: { path: string; key: string | undefined }[] = [];
  page.on('request', (request: Request) => {
    const method = request.method();
    if (method !== 'GET' && method !== 'OPTIONS' && request.url().startsWith(API_ORIGIN)) {
      seen.push({
        path: new URL(request.url()).pathname,
        key: request.headers()['idempotency-key'],
      });
    }
  });
  return seen;
}

/** A queued finding as `offline-queue.ts` writes it. */
const envelope = (owner = OWNER, operationId = OP) => ({
  version: 1,
  operations: [
    {
      operation_id: operationId,
      operation_type: 'service.record_finding',
      operation_version: 1,
      entity_type: 'WorkOrder',
      entity_id: WORK_ORDER,
      expected_entity_version: 4,
      created_at: '2030-01-05T15:00:00.000Z',
      payload: {
        expected_version: 4,
        description: WORDS,
        observed_at: '2030-01-05T15:00:00.000Z',
        supersedes_finding_id: null,
      },
      subject_id: REQUEST,
      owner_id: owner,
      correlation_id: CORR,
      status: 'QUEUED',
    },
  ],
});

async function seed(page: Page, entries: Record<string, unknown>): Promise<void> {
  await page.goto('/health');
  await page.evaluate((all) => {
    for (const [key, value] of Object.entries(all))
      localStorage.setItem(key, JSON.stringify(value));
  }, entries);
}

test('a replay with no answer stays listed with its words and "may or may not"; Send now sends the SAME key again', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const sent = writes(page);
  await mock(page, { record: (route) => route.abort('connectionreset') });
  await seed(page, { 'fixora.technician.offline-queue.v1': envelope() });
  await page.goto('/sync');
  const item = page.getByTestId('sync-waiting-item');
  await expect(item.getByTestId('sync-waiting-text')).toHaveText(WORDS);
  await expect(item.getByTestId('sync-waiting-last-try')).toContainText('may or may not');
  const before = sent.length;
  expect(before).toBeGreaterThan(0);
  await page.getByTestId('sync-send-now').click();
  // second review MINOR-4: a round of retryable tries confirmed nothing, and says so
  await expect(page.getByTestId('sync-result')).toHaveAttribute('data-result', 'no_answer');
  await expect(page.getByTestId('sync-live')).toContainText('Fixora gave no definite answer');
  await expect(page.getByTestId('sync-live')).not.toContainText('Sending finished');
  expect(sent.length).toBeGreaterThan(before);
  expect(new Set(sent.map((s) => s.key))).toEqual(new Set([OP]));
  await expect(page.getByTestId('sync-waiting-item')).toHaveCount(1);
});

test('Send now while the device says it is offline sends nothing', async ({ page, signInAs }) => {
  await signInAs('homeowner');
  await mock(page, { record: (route) => route.abort('connectionreset') });
  await seed(page, { 'fixora.technician.offline-queue.v1': envelope() });
  await page.goto('/sync');
  await expect(page.getByTestId('sync-waiting-item')).toHaveCount(1);
  await expect(page.getByTestId('sync-waiting-last-try')).toBeVisible();
  const sent = writes(page);
  await page.context().setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
  await page.getByTestId('sync-send-now').click();
  await expect(page.getByTestId('sync-send-offline')).toContainText('nothing was sent');
  expect(sent).toEqual([]);
  await page.context().setOffline(false);
});

test('AC-3: a refused replay (403) keeps the words, offers no reapply, and names a person with the reference', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const sent = writes(page);
  await mock(page, { record: (route) => answer(route, 403, error('FORBIDDEN')) });
  await seed(page, { 'fixora.technician.offline-queue.v1': envelope() });
  await page.goto('/sync');
  const review = page.getByTestId('sync-review-item');
  await expect(review).toHaveAttribute('data-answer', 'forbidden');
  await expect(review.getByTestId('sync-review-text')).toHaveText(WORDS);
  await expect(review.getByTestId('sync-current')).toHaveAttribute('data-current', 'findings');
  await expect(review.getByTestId('sync-reapply')).toHaveCount(0);
  await expect(review.getByTestId('sync-escalate')).toHaveAttribute('data-escalate', 'person');
  await expect(review.getByTestId('sync-escalate')).toContainText(CORR);
  await checkAccessibility();
  expect(sent).toHaveLength(1);
  // removing it asks first, in place; keeping it changes nothing
  await review.getByTestId('sync-remove').click();
  await expect(review.getByTestId('sync-remove-confirm')).toContainText('kept nowhere else');
  await review.getByTestId('sync-remove-no').click();
  await expect(review.getByTestId('sync-review-text')).toHaveText(WORDS);
  await review.getByTestId('sync-remove').click();
  await review.getByTestId('sync-remove-yes').click();
  await expect(page.getByTestId('sync-review-item')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(WORDS);
  expect(sent).toHaveLength(1);
});

test('AC-3: a conflict while Fixora takes no finding on the job offers no reapply', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await mock(page, {
    record: (route) => answer(route, 409, error('VERSION_CONFLICT', { current_version: 5 })),
    findings: (route) => answer(route, 200, findingsBody(false)),
  });
  await seed(page, { 'fixora.technician.offline-queue.v1': envelope() });
  await page.goto('/sync');
  const review = page.getByTestId('sync-review-item');
  await expect(review).toHaveAttribute('data-answer', 'changed');
  await expect(review.getByTestId('sync-current-takes')).toHaveAttribute('data-takes', 'false');
  await expect(review.getByTestId('sync-reapply')).toHaveCount(0);
  await expect(review.getByTestId('sync-escalate')).toHaveAttribute('data-escalate', 'person');
});

test('hand-off: an answer that arrives while another screen is open is announced and counted in the navigation', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await mock(page, {
    record: (route) => answer(route, 409, error('VERSION_CONFLICT', { current_version: 5 })),
  });
  await seed(page, { 'fixora.technician.offline-queue.v1': envelope() });
  await page.goto('/credentials');
  await expect(page.getByTestId('nav-sync')).toHaveText('Sync (1 to review)');
  await expect(page.getByTestId('nav-sync-live')).toHaveText(
    'Fixora did not save a finding you kept offline. Open Sync to review it.',
  );
  await page.getByTestId('nav-sync').click();
  await expect(page.getByTestId('sync-review-text')).toHaveText(WORDS);
});

test('phone: Sync is in the header only while something needs review', async ({
  page,
  signInAs,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInAs('homeowner');
  await mock(page, {
    record: (route) => answer(route, 409, error('VERSION_CONFLICT', { current_version: 5 })),
  });
  await page.goto('/credentials');
  await expect(page.getByTestId('nav-sync')).toBeHidden();
  await seed(page, { 'fixora.technician.offline-queue.v1': envelope() });
  await page.goto('/credentials');
  await expect(page.getByTestId('nav-sync')).toHaveText('Sync (1 to review)');
  await expect(page.getByTestId('nav-sync')).toBeVisible();
});

test('kept sends of every store are listed with their screens; another person’s is not; opening the page sends nothing', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const sent = writes(page);
  await mock(page);
  const intent = (owner: string, key: string) => ({
    subjectId: REQUEST,
    ownerId: owner,
    workOrderId: WORK_ORDER,
    action: 'accept',
    idempotencyKey: key,
    correlationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    body: { expected_version: 4 },
    createdAt: Date.now() - 60_000,
  });
  await seed(page, {
    'fixora.technician.finding-intents.v1': {
      version: 1,
      intents: [intent(OWNER, 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001')],
    },
    'fixora.technician.part-intents.v1': {
      version: 1,
      intents: [
        {
          ...intent(OTHER, 'bbbbbbbb-bbbb-4bbb-8bbb-000000000002'),
          action: 'record',
          body: {
            expected_version: 4,
            description: 'Someone else’s part',
            quantity: 1,
            installed_at: '2030-01-05T15:00:00.000Z',
            manufacturer: null,
            model_number: null,
            serial_number: null,
            supersedes_installed_part_id: null,
          },
        },
      ],
    },
    'fixora.technician.offer-intents.v1': {
      version: 1,
      intents: [
        {
          offerId: OFFER,
          ownerId: OWNER,
          action: 'decline',
          idempotencyKey: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000003',
          correlationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          createdAt: Date.now(),
        },
        {
          // FIX-TECH-OWNER-BIND: another person's offer response is never listed
          offerId: '13131313-1313-4313-8313-131313131313',
          ownerId: OTHER,
          action: 'accept',
          idempotencyKey: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000004',
          correlationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          createdAt: Date.now(),
        },
      ],
    },
  });
  await page.goto('/sync');
  const items = page.getByTestId('sync-unconfirmed-item');
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText('Accepting the job to start your review');
  await expect(items.nth(0).getByTestId('sync-unconfirmed-link')).toHaveAttribute(
    'href',
    `/jobs/${REQUEST}/findings`,
  );
  await expect(items.nth(1)).toContainText('Declining a job offer');
  await expect(items.nth(1).getByTestId('sync-unconfirmed-link')).toHaveAttribute(
    'href',
    `/offers/${OFFER}`,
  );
  await expect(page.locator('main')).not.toContainText('Someone else');
  await expect(page.locator('main')).not.toContainText('Accepting a job offer');
  await page.waitForTimeout(500);
  expect(sent).toEqual([]);
});

test('no unsynced item hidden: when Fixora cannot say who is signed in, the page says the device holds work it cannot show', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await mock(page, {
    memberships: (route) => answer(route, 503, error('SERVICE_UNAVAILABLE')),
  });
  await seed(page, { 'fixora.technician.offline-queue.v1': envelope() });
  await page.goto('/sync');
  await expect(page.getByTestId('sync-hidden')).toContainText(
    'This device holds work that Fixora has not confirmed',
  );
  await expect(page.getByTestId('sync-empty')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(WORDS);
});

test('360 px: the review and waiting states fit without a horizontal scroll', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await signInAs('homeowner');
  await mock(page, { record: (route) => route.abort('connectionreset') });
  await seed(page, { 'fixora.technician.offline-queue.v1': envelope() });
  await page.goto('/sync');
  await expect(page.getByTestId('sync-waiting-item')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await checkAccessibility();
});

test('MINOR-6: in-app navigation to /sync with a queued entry sends no request other than reads', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await mock(page, { record: (route) => answer(route, 503, error('SERVICE_UNAVAILABLE')) });
  await seed(page, { 'fixora.technician.offline-queue.v1': envelope() });
  const sent = writes(page);
  // a full load: the Part 1 sign-in trigger replays the entry (no definite answer: it stays queued)
  await page.goto('/credentials');
  await expect.poll(() => sent.length).toBeGreaterThan(0);
  // the round (the command runner's own retries included) is over once nothing more is sent for 2.5 s
  for (let quiet = -1; quiet !== sent.length;) {
    quiet = sent.length;
    await page.waitForTimeout(2500);
  }
  const before = sent.length;
  // opening the Sync Center in the same document starts no trigger and sends nothing
  await page.getByTestId('nav-sync').click();
  await expect(page.getByTestId('sync-waiting-item')).toHaveCount(1);
  await page.getByTestId('sync-check-again').click();
  await expect(page.getByTestId('sync-waiting-item')).toHaveCount(1);
  await page.waitForTimeout(1000);
  expect(sent).toHaveLength(before);
});

test('MINOR-2, MINOR-6: another sign-in’s queued finding: a neutral line, not "Nothing is waiting"; opening and reloading send nothing', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const sent = writes(page);
  await mock(page);
  await seed(page, { 'fixora.technician.offline-queue.v1': envelope(OTHER) });
  await page.goto('/sync');
  await expect(page.getByTestId('sync-others')).toContainText('another sign-in');
  await expect(page.getByTestId('sync-empty')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(WORDS);
  await page.reload();
  await expect(page.getByTestId('sync-others')).toBeVisible();
  await page.waitForTimeout(500);
  expect(sent).toEqual([]);
});

test('MINOR-3, MINOR-5: Send now that sends nothing says so and takes focus; a removal moves focus to its result', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  let membershipsFail = false;
  await mock(page, {
    record: (route) => answer(route, 403, error('FORBIDDEN')),
    memberships: (route) =>
      membershipsFail
        ? answer(route, 503, error('SERVICE_UNAVAILABLE'))
        : answer(route, 200, {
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
          }),
  });
  await seed(page, { 'fixora.technician.offline-queue.v1': envelope() });
  await page.goto('/sync');
  const review = page.getByTestId('sync-review-item');
  await expect(review).toHaveAttribute('data-answer', 'forbidden');
  // removal: the confirmation takes focus, then the result does
  await review.getByTestId('sync-remove').click();
  await expect(page.getByTestId('sync-remove-confirm')).toBeFocused();
  await page.getByTestId('sync-remove-yes').click();
  await expect(page.getByTestId('sync-result')).toHaveText('Removed from this list.');
  await expect(page.getByTestId('sync-result')).toBeFocused();

  // a second queued entry, a send of its own (the first one was answered and never comes back); the owner read now fails, so Send now can send nothing
  await page.evaluate(
    (value) => {
      localStorage.setItem('fixora.technician.offline-queue.v1', JSON.stringify(value));
    },
    envelope(OWNER, 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000f2'),
  );
  await page.getByTestId('sync-check-again').click();
  await expect(page.getByTestId('sync-waiting-item')).toHaveCount(1);
  membershipsFail = true;
  const sent = writes(page);
  await page.getByTestId('sync-send-now').click();
  await expect(page.getByTestId('sync-result')).toHaveAttribute('data-result', 'not_sent');
  await expect(page.getByTestId('sync-result')).toContainText('Nothing was sent.');
  await expect(page.getByTestId('sync-result')).toBeFocused();
  await expect(page.getByTestId('sync-live')).not.toContainText('Sending finished');
  expect(sent).toEqual([]);
});

test('second review MINOR-1, MINOR-2: only another person’s finding send on the device: the line stays true across refreshes and the entry is not deleted', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const sent = writes(page);
  await mock(page);
  const theirs = {
    version: 1,
    intents: [
      {
        subjectId: REQUEST,
        ownerId: OTHER,
        workOrderId: WORK_ORDER,
        action: 'accept',
        idempotencyKey: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000009',
        correlationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        body: { expected_version: 4 },
        createdAt: Date.now() - 60_000,
      },
    ],
  };
  await seed(page, { 'fixora.technician.finding-intents.v1': theirs });
  const stored = () => keptText(page, 'fixora.technician.finding-intents.v1');
  const before = await stored();
  await page.goto('/sync');
  await expect(page.getByTestId('sync-others')).toBeVisible();
  await expect(page.getByTestId('sync-unconfirmed-item')).toHaveCount(0);
  await page.getByTestId('sync-check-again').click();
  await expect(page.getByTestId('sync-others')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('sync-others')).toBeVisible();
  await expect(page.getByTestId('sync-empty')).toHaveCount(0);
  // the Sync Center's reads wrote nothing: the other person's entry is still there, unchanged
  expect(await stored()).toBe(before);
  expect(sent).toEqual([]);
});

test('a kept send whose screen has nothing left to check can be forgotten: asked first, that one only, nothing sent', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const sent = writes(page);
  await mock(page);
  const kept = (subjectId: string, action: string, n: number) => ({
    subjectId,
    ownerId: OWNER,
    action,
    idempotencyKey: `bbbbbbbb-bbbb-4bbb-8bbb-00000000000${String(n)}`,
    correlationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    payload: { expected_version: 1 },
    createdAt: Date.now() - 60_000 + n,
  });
  await seed(page, {
    'fixora.technician.action-intents.v1': {
      version: 1,
      intents: [
        kept('profile_start:13131313-1313-4313-8313-131313131313', 'profile_start', 1),
        kept(REQUEST, 'cancel', 2),
      ],
    },
  });
  await page.goto('/sync');
  const items = page.getByTestId('sync-unconfirmed-item');
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText('Starting your technician profile');
  await items.nth(0).getByTestId('sync-forget').click();
  await expect(page.getByTestId('sync-forget-confirm')).toBeFocused();
  await checkAccessibility();
  await page.getByTestId('sync-forget-no').click();
  await expect(items.nth(0).getByTestId('sync-forget')).toBeFocused();
  await expect(items).toHaveCount(2);
  await items.nth(0).getByTestId('sync-forget').click();
  await page.getByTestId('sync-forget-yes').click();
  await expect(items).toHaveCount(1);
  await expect(items.nth(0)).toContainText('Cancelling an appointment');
  await expect(page.getByTestId('sync-result')).toBeFocused();
  await expect(page.getByTestId('sync-result')).toContainText('If Fixora already took it');
  await page.reload();
  await expect(items).toHaveCount(1);
  expect(sent).toEqual([]);
});

test('a device that refuses to remove a kept send: the page says it is still kept, never that it is forgotten', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const sent = writes(page);
  await mock(page);
  await seed(page, {
    'fixora.technician.action-intents.v1': {
      version: 1,
      intents: [
        {
          subjectId: REQUEST,
          ownerId: OWNER,
          action: 'cancel',
          idempotencyKey: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001',
          correlationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          payload: { reason_code: 'OTHER' },
          createdAt: Date.now() - 60_000,
        },
      ],
    },
  });
  await page.goto('/sync');
  const items = page.getByTestId('sync-unconfirmed-item');
  await expect(items).toHaveCount(1);
  await deviceRefusesWrites(page);
  await items.getByTestId('sync-forget').click();
  await page.getByTestId('sync-forget-yes').click();
  const result = page.getByTestId('sync-result');
  await expect(result).toContainText('it is still kept here');
  await expect(result).toBeFocused();
  await expect(result).not.toContainText('Forgotten');
  await expect(items).toHaveCount(1);
  await checkAccessibility();
  expect(sent).toEqual([]);
});
