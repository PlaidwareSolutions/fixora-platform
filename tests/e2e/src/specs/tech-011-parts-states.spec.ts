import type { Page, Request, Route } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  TECHNICIAN_WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  takeContractViolations,
  test,
} from '../harness/index.js';
import { expectForgetTellsTheTruth, expectOldScreenHarmless } from '../harness/other-tab.js';
import { sentTo } from '../harness/sent-keys.js';

/**
 * FIX-TECH-011: the states of the parts screen that the real server cannot be driven to on demand (a
 * lost response, each refusal, an outage on a background re-read, the device offline, a 4000-code-
 * point unbroken text at 360 px). Every one runs against a MOCKED API origin, and every 2xx body
 * served is held to the published contract by the E2E control server (`checkMockedAnswer`; the spec
 * fails on any violation). The journey itself (a part recorded and corrected on the screen, the
 * closed state before work starts, a stranger) runs UNMOCKED in `tech-011-parts.spec.ts`.
 */
const CONTRACTOR = '33333333-3333-4333-8333-333333333333';
const TECHNICIAN = 'abcdef12-3333-4333-8333-333333333333';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const CORS = {
  'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id, idempotency-replayed',
};
const INTENTS_KEY = 'fixora.technician.part-intents.v1';
const WORDS = 'Shut-off valve, quarter turn';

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

const part = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  work_order_id: WORK_ORDER,
  work_task_id: null,
  description: 'P-trap',
  manufacturer: null,
  model_number: null,
  serial_number: null,
  quantity: 1,
  installed_at: '2030-01-05T15:00:00Z',
  supersedes_installed_part_id: null,
  // FIX-SVC-008: the equipment item the part was fitted to; none here (train 2026-12-01)
  equipment_id: null,
  ...extra,
});
const partsBody = (extra: Record<string, unknown> = {}) => ({
  data: {
    work_order_id: WORK_ORDER,
    parts: [],
    work_order_version: 5,
    can_record_part: true,
    correctable_part_ids: [],
    ...extra,
  },
});
const workOrder = (v: number, state = 'IN_PROGRESS') => ({
  id: WORK_ORDER,
  service_request_id: REQUEST,
  state,
  state_changed_at: '2030-01-05T14:00:00Z',
  version: v,
});
const recorded = (row: unknown) => ({ data: { work_order: workOrder(6), installed_part: row } });
const NEW_PART = part(P1, { description: WORDS, quantity: 2 });

type Handler = (route: Route) => Promise<void>;
interface Mocks {
  /** G-OWNER-BIND-2: the self read itself, when a state names another person or fails later. */
  readonly memberships?: Handler;
  /** G-OWNER-BIND-2 review M-1: the work-order list read fails while this says so. */
  readonly failWorkOrders?: () => boolean;
  readonly parts?: Handler;
  readonly record?: Handler;
}

/** One dispatcher over the API origin: the self reads, the work-order list, the parts read and write. */
async function mock(page: Page, mocks: Mocks = {}): Promise<void> {
  await page.route(`${API_ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const method = request.method();
    if (method === 'OPTIONS') return route.continue(); // the real API answers the preflight
    const path = new URL(request.url()).pathname.replace('/api/v1', '');
    if (path === '/me/organization-memberships') {
      if (mocks.memberships !== undefined) return mocks.memberships(route);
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
      if (mocks.failWorkOrders?.() === true)
        return answer(route, 500, error('INTERNAL_UNEXPECTED'));
      return answer(route, 200, { data: { work_orders: [workOrder(5)] } });
    }
    const base = `/technician/work-orders/${WORK_ORDER}`;
    if (path === `${base}/parts` && method === 'GET') {
      return (mocks.parts ?? ((r) => answer(r, 200, partsBody())))(route);
    }
    if (path === `${base}/parts` && method === 'POST') {
      return (mocks.record ?? ((r) => answer(r, 200, recorded(NEW_PART))))(route);
    }
    // FIX-SVC-008 Part B: the parts screen reads the home's equipment list; here it lists none
    if (path === `/technician/service-requests/${REQUEST}/equipment` && method === 'GET') {
      return answer(route, 200, { data: { request_id: REQUEST, equipment: [], systems: [] } });
    }
    return answer(route, 500, error('INTERNAL_UNEXPECTED'));
  });
}

interface Posted {
  readonly key: string | undefined;
  readonly body: string | null;
}
function partPosts(page: Page): Posted[] {
  const posts: Posted[] = [];
  page.on('request', (request: Request) => {
    if (request.method() === 'POST' && request.url().endsWith(`/work-orders/${WORK_ORDER}/parts`)) {
      posts.push({ key: request.headers()['idempotency-key'], body: request.postData() });
    }
  });
  return posts;
}

async function openAndWrite(page: Page, words = WORDS, quantity = '2'): Promise<void> {
  await page.goto(`/jobs/${REQUEST}/parts`);
  await expect(page.getByTestId('part-form')).toBeVisible();
  await page.getByTestId('part-description').fill(words);
  await page.getByTestId('part-quantity').fill(quantity);
}
const stored = (page: Page) => page.evaluate((key) => localStorage.getItem(key), INTENTS_KEY);

test('signed-out access to the parts screen redirects to sign-in and calls no API', async ({
  page,
}) => {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(`${API_ORIGIN}/api/`)) calls.push(request.url());
  });
  await page.goto(`/jobs/${REQUEST}/parts`);
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(calls).toEqual([]);
});

test.describe('Parts (mocked states)', () => {
  test('a lost record is "may or may not"; a reload sends nothing by itself; the check resends the SAME key and body; then it is listed', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = partPosts(page);
    let lost = true;
    await mock(page, {
      record: async (route) => {
        if (lost) {
          await route.abort('connectionreset');
          return;
        }
        await answer(route, 200, recorded(NEW_PART));
      },
      parts: (route) =>
        answer(
          route,
          200,
          lost ? partsBody() : partsBody({ parts: [NEW_PART], correctable_part_ids: [P1] }),
        ),
    });
    await openAndWrite(page);
    await page.getByTestId('record-part').click();
    const result = page.getByTestId('part-result');
    await expect(result).toContainText('We could not confirm whether this part was recorded');
    await expect(result).toContainText('It may or may not have been saved.');
    await expect(page.getByTestId('part-sent-text')).toHaveText(WORDS);
    await expect(result).toBeFocused();
    await expect(page.getByTestId('part-form')).toHaveCount(0);
    await checkAccessibility();
    const sentBefore = posts.length;
    await page.reload();
    await expect(page.getByTestId('part-sent-text')).toHaveText(WORDS);
    expect(posts.length).toBe(sentBefore);
    lost = false;
    await page.getByTestId('part-check').click();
    await expect(result).toContainText('Part recorded. Fixora confirmed it.');
    await expect(page.getByTestId('part-text')).toHaveText(WORDS);
    expect(new Set(posts.map((p) => p.key)).size).toBe(1);
    expect(new Set(posts.map((p) => p.body)).size).toBe(1);
    // exactly the contract fields: no money field is ever sent (OD-W5-04)
    const sent = JSON.parse(posts[0]?.body ?? '{}') as Record<string, unknown>;
    expect(Object.keys(sent).sort()).toEqual(
      [
        'description',
        'expected_version',
        'installed_at',
        'manufacturer',
        'model_number',
        'quantity',
        'serial_number',
        'supersedes_installed_part_id',
      ].sort(),
    );
    expect(sent).toMatchObject({
      expected_version: 5,
      description: WORDS,
      quantity: 2,
      manufacturer: null,
      supersedes_installed_part_id: null,
    });
    expect((await stored(page))?.includes(REQUEST) ?? false).toBe(false);
  });

  test('offline: nothing is stored or sent (never queued); the words stay; online again, it is recorded', async ({
    page,
    signInAs,
    context,
  }) => {
    await signInAs('homeowner');
    const posts = partPosts(page);
    await mock(page);
    await openAndWrite(page);
    await context.setOffline(true);
    await page.getByTestId('record-part').click();
    const result = page.getByTestId('part-result');
    await expect(result).toContainText('You are offline, so nothing was sent');
    await expect(result).toContainText('Nothing was kept to send later');
    await expect(page.getByTestId('part-description')).toHaveValue(WORDS);
    expect(posts).toHaveLength(0);
    expect((await stored(page))?.includes(REQUEST) ?? false).toBe(false);
    await context.setOffline(false);
    await page.getByTestId('record-part').click();
    await expect(result).toContainText('Part recorded.');
    expect(posts).toHaveLength(1);
  });

  for (const [name, status, body, title] of [
    ['a refusal (403)', 403, error('AUTH_FORBIDDEN'), 'Fixora did not let you record this part'],
    [
      'work no longer in progress (409)',
      409,
      error('SERVICE_WRITE_NOT_ALLOWED_IN_STATE', { record: 'installedPart', state: 'COMPLETED' }),
      'Parts cannot be recorded on this job right now',
    ],
    [
      'a stale version (409)',
      409,
      error('VERSION_CONFLICT'),
      'The job changed, so this request saved nothing',
    ],
    [
      'an instant the server refuses (400)',
      400,
      error('SERVICE_REQUEST_INVALID', { fields: ['installed_at'] }),
      'Fixora did not accept this part as written',
    ],
  ] as const) {
    test(`${name}: nothing was saved, the words are kept`, async ({
      page,
      signInAs,
      checkAccessibility,
    }) => {
      await signInAs('homeowner');
      await mock(page, { record: (route) => answer(route, status, body) });
      await openAndWrite(page);
      await page.getByTestId('record-part').click();
      const result = page.getByTestId('part-result');
      await expect(result).toContainText(title);
      await expect(result).toContainText('Nothing was saved');
      await expect(page.getByTestId('part-description')).toHaveValue(WORDS);
      await expect(page.getByTestId('part-quantity')).toHaveValue('2');
      if (status === 400) {
        await expect(page.getByTestId('part-invalid-fields')).toContainText(
          'the time it was recorded',
        );
      }
      expect((await stored(page))?.includes(REQUEST) ?? false).toBe(false);
      await checkAccessibility();
    });
  }

  test('a correction whose part was corrected meanwhile: nothing saved, the words kept, the history as Fixora holds it', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let reads = 0;
    const later = part(P2, {
      description: 'Corrected elsewhere',
      supersedes_installed_part_id: P1,
    });
    await mock(page, {
      parts: (route) => {
        reads += 1;
        return answer(
          route,
          200,
          reads > 1
            ? partsBody({ parts: [part(P1), later], correctable_part_ids: [P2] })
            : partsBody({ parts: [part(P1)], correctable_part_ids: [P1] }),
        );
      },
      record: (route) =>
        answer(
          route,
          409,
          error('SERVICE_PRECONDITION_NOT_MET', { precondition: 'ROW_ALREADY_SUPERSEDED' }),
        ),
    });
    await page.goto(`/jobs/${REQUEST}/parts`);
    await page.getByTestId('correct-part').click();
    await page.getByTestId('part-description').fill('My correction');
    await page.getByTestId('record-part').click();
    const result = page.getByTestId('part-result');
    await expect(result).toContainText('already been corrected');
    await expect(result).toContainText('Nothing was saved');
    await expect(page.getByTestId('part')).toHaveCount(2);
    await expect(page.getByTestId('part-description')).toHaveValue('My correction');
    // the correction target is no longer offered: the form records a new part
    await expect(page.getByTestId('part-correcting')).toHaveCount(0);
  });

  test('review m3: a lost correction that is forgotten comes back as the correction, not as a new part', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = partPosts(page);
    await mock(page, {
      parts: (route) =>
        answer(route, 200, partsBody({ parts: [part(P1)], correctable_part_ids: [P1] })),
      record: (route) => route.abort('connectionreset'),
    });
    await page.goto(`/jobs/${REQUEST}/parts`);
    await page.getByTestId('correct-part').click();
    await page.getByTestId('part-description').fill('My correction');
    await page.getByTestId('record-part').click();
    await expect(page.getByTestId('part-result')).toContainText('may or may not have been saved');
    expect(JSON.parse(posts[0]?.body ?? '{}')).toMatchObject({ supersedes_installed_part_id: P1 });
    // after a reload the form is empty: only the stored send can bring the words back
    await page.reload();
    await expect(page.getByTestId('part-sent-text')).toHaveText('My correction');
    await page.getByTestId('part-forget').click();
    await expect(page.getByTestId('part-form')).toBeVisible();
    await expect(page.getByTestId('part-correcting')).toBeVisible();
    await expect(page.getByTestId('part-description')).toHaveValue('My correction');
    expect((await stored(page))?.includes(REQUEST) ?? false).toBe(false);
  });

  test('rule 6: a failed background re-read keeps the last view with a small notice', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let reads = 0;
    await mock(page, {
      parts: (route) => {
        reads += 1;
        return reads > 1
          ? answer(route, 503, error('SERVICE_PORT_UNAVAILABLE'))
          : answer(route, 200, partsBody({ parts: [part(P1)], correctable_part_ids: [P1] }));
      },
    });
    await openAndWrite(page);
    await page.getByTestId('record-part').click();
    await expect(page.getByTestId('part-result')).toContainText('Part recorded.');
    await expect(page.getByTestId('parts-reread-failed')).toBeVisible();
    await expect(page.getByTestId('parts-list')).toBeVisible();
    await expect(page.getByTestId('part-form')).toBeVisible();
  });

  test('a background re-read the server refuses (a restricted account) takes the parts off the page', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let reads = 0;
    await mock(page, {
      parts: (route) => {
        reads += 1;
        return reads > 1
          ? answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED'))
          : answer(route, 200, partsBody({ parts: [part(P1)], correctable_part_ids: [P1] }));
      },
    });
    await openAndWrite(page);
    await page.getByTestId('record-part').click();
    await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
    await expect(page.getByTestId('parts-list')).toHaveCount(0);
    await expect(page.getByTestId('part-form')).toHaveCount(0);
  });

  test('"Forget it" on a device that refuses the removal, then allows it: the page says it is still kept only while it is', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mock(page, { record: (route) => route.abort('connectionreset') });
    await openAndWrite(page);
    await page.getByTestId('record-part').click();
    await expectForgetTellsTheTruth({
      page,
      shown: page.getByTestId('part-sent-text'),
      forget: page.getByTestId('part-forget'),
    });
  });

  test('another tab forgot this send, or sent something else in its place: the old screen sends and removes nothing', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const sent = partPosts(page);
    await mock(page, { record: (route) => route.abort('connectionreset') });
    await openAndWrite(page);
    await page.getByTestId('record-part').click();
    await expectOldScreenHarmless({
      page,
      storageKey: INTENTS_KEY,
      sent,
      shown: page.getByTestId('part-sent-text'),
      check: page.getByTestId('part-check'),
      forget: page.getByTestId('part-forget'),
    });
  });

  test('the account refused by the send itself: nothing of the job stays, also when the next reading fails', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const commands = sentTo(page, '/parts');
    let sent = false;
    await mock(page, {
      parts: (route) =>
        sent
          ? answer(route, 503, error('SERVICE_PORT_UNAVAILABLE'))
          : answer(route, 200, partsBody({ parts: [part(P1)], correctable_part_ids: [P1] })),
      record: (route) => {
        sent = true;
        return answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED'));
      },
    });
    await openAndWrite(page);
    await page.getByTestId('record-part').click();
    await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
    await expect(page.getByTestId('parts-list')).toHaveCount(0);
    await expect(page.getByTestId('part-form')).toHaveCount(0);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(
      page.locator('[data-state="unavailable"], [data-state="provider_unavailable"]'),
    ).toBeVisible();
    await expect(page.getByTestId('parts-list')).toHaveCount(0);
    sent = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId('parts-list')).toBeVisible();
    // the refusal was of the account, not of the send: it is kept, and checking it is the same command
    await page.getByTestId('part-check').click();
    await expect.poll(() => commands.length).toBe(2);
    expect(commands[0]?.key).toBeTruthy();
    expect(commands[1]).toEqual(commands[0]);
  });

  test('no part offered (for example a cancelled job): the list read-only, a sentence and links, never a dead end', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await mock(page, {
      parts: (route) =>
        answer(route, 200, partsBody({ parts: [part(P1)], can_record_part: false })),
    });
    await page.goto(`/jobs/${REQUEST}/parts`);
    await expect(page.getByTestId('parts-closed')).toBeVisible();
    await expect(page.getByTestId('part-form')).toHaveCount(0);
    await expect(page.getByTestId('correct-part')).toHaveCount(0);
    await expect(page.getByTestId('parts-scope-link')).toBeVisible();
    await expect(page.getByTestId('parts-scope-change-link')).toBeVisible();
    await expect(page.getByTestId('back-to-jobs')).toBeVisible();
    await checkAccessibility();
  });

  test('a refused read is the one neutral answer with a way back', async ({ page, signInAs }) => {
    await signInAs('homeowner');
    await mock(page, { parts: (route) => answer(route, 403, error('AUTH_FORBIDDEN')) });
    await page.goto(`/jobs/${REQUEST}/parts`);
    await expect(page.getByTestId('parts-refused')).toContainText('not available to you');
    await expect(page.getByTestId('back-to-jobs')).toBeVisible();
  });

  test('a 4000-code-point unbroken description and 200-code-point details at 360 px: shown whole, no horizontal scroll', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const long = '\u{1F527}'.repeat(10) + 'x'.repeat(3990);
    const serial = 'S'.repeat(200);
    await mock(page, {
      parts: (route) =>
        answer(
          route,
          200,
          partsBody({
            parts: [part(P1, { description: long, serial_number: serial, model_number: serial })],
            correctable_part_ids: [P1],
          }),
        ),
    });
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto(`/jobs/${REQUEST}/parts`);
    await expect(page.getByTestId('part-text')).toHaveText(long);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    // the same words typed into the form (the server bound by code points) are accepted and kept
    await page.getByTestId('part-description').fill(long);
    await page.getByTestId('part-quantity').fill('1');
    const overflowTyped = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflowTyped).toBeLessThanOrEqual(0);
    await checkAccessibility();
  });
});

/** G-OWNER-BIND-2: the self read naming `user`, or failing with 500 when `user` is null. */
const membershipsOf =
  (who: () => string | null): Handler =>
  (route) => {
    const user = who();
    return user === null
      ? answer(route, 500, error('INTERNAL_UNEXPECTED'))
      : answer(route, 200, {
          data: {
            user_id: user,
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
  };
const PERSON_A = '44444444-4444-4444-8444-444444444444';
const PERSON_B = '45555555-4444-4444-8444-444444444444';

test.describe('G-OWNER-BIND-2: the person is read again right before a stored part is sent', () => {
  test('another person at the FIRST send: nothing is sent, the screen reads again as them, nothing of the first person kept', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = partPosts(page);
    let person: string | null = PERSON_A;
    await mock(page, { memberships: membershipsOf(() => person) });
    await openAndWrite(page);
    person = PERSON_B;
    await page.getByTestId('record-part').click();
    await expect(page.getByTestId('part-form')).toBeVisible();
    await expect(page.getByTestId('part-description')).toHaveValue('');
    await page.waitForTimeout(1_000);
    expect(posts).toEqual([]);
    await expect(page.getByTestId('part-result')).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText(WORDS);
    expect((await stored(page)) ?? '').not.toContain(WORDS);
  });

  test('G-OWNER-BIND-2: the send answers 401 and the renewal lands on another person: the retry is NOT sent (one POST)', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = partPosts(page);
    let person: string | null = PERSON_A;
    await mock(page, {
      memberships: membershipsOf(() => person),
      record: (route) => {
        // the session expired; the renewal that follows signs in someone else
        person = PERSON_B;
        return answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'));
      },
    });
    await openAndWrite(page);
    await page.getByTestId('record-part').click();
    await expect(page.getByTestId('part-form')).toBeVisible();
    await expect(page.getByTestId('part-description')).toHaveValue('');
    await page.waitForTimeout(1_500);
    expect(posts).toHaveLength(1);
    // the dropped retry is not an expiry: the renewed session stays signed in, no sign-in prompt
    await expect(page.locator('[data-state="session_expired"]')).toHaveCount(0);
    await expect(page.getByTestId('part-result')).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText(WORDS);
    expect((await stored(page)) ?? '').not.toContain(WORDS);
  });

  test('the self read works at opening but FAILS at the send: nothing is sent, the ordinary error, the send is kept', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = partPosts(page);
    let person: string | null = PERSON_A;
    await mock(page, { memberships: membershipsOf(() => person) });
    await openAndWrite(page);
    person = null;
    await page.getByTestId('record-part').click();
    await expect(page.getByTestId('support-reference')).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(posts).toEqual([]);
    expect((await stored(page)) ?? '').toContain(WORDS);
  });
});

test.describe('G-OWNER-BIND-2 review M-1: nothing of the first person stays when the next person’s read fails', () => {
  test('a renewal lands on another person whose read then fails: the first person’s part is not shown, the entry kept', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = partPosts(page);
    let person: string | null = PERSON_A;
    await mock(page, {
      memberships: membershipsOf(() => person),
      failWorkOrders: () => person === PERSON_B,
      record: (route) => {
        // the session expired; the renewal that follows signs in someone else
        person = PERSON_B;
        return answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'));
      },
    });
    await openAndWrite(page);
    await page.getByTestId('record-part').click();
    await expect(page.getByTestId('support-reference')).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(posts).toHaveLength(1);
    await expect(page.locator('main')).not.toContainText(WORDS);
    // the entry stays on the device until the right person's read deletes it, never shown
    expect((await stored(page)) ?? '').toContain(WORDS);
  });

  test('another person at the tap whose read then fails: nothing sent, the first person’s part is not shown', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = partPosts(page);
    let person: string | null = PERSON_A;
    await mock(page, {
      memberships: membershipsOf(() => person),
      failWorkOrders: () => person === PERSON_B,
    });
    await openAndWrite(page);
    person = PERSON_B;
    await page.getByTestId('record-part').click();
    await expect(page.getByTestId('support-reference')).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(posts).toEqual([]);
    await expect(page.locator('main')).not.toContainText(WORDS);
  });
});

test.describe('G-OWNER-BIND-2 second review MAJ-1: a renewal inside the owner read before the send', () => {
  test('the owner read is expired, renewed, then fails: nothing sent, the first person’s part not shown, the entry kept', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = partPosts(page);
    let phase: 'a' | 'expire' | 'fail' = 'a';
    await mock(page, {
      memberships: (route) => {
        if (phase === 'expire') {
          // the session expired at the owner read; the renewal signs in, the re-read then fails
          phase = 'fail';
          return answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'));
        }
        return membershipsOf(() => (phase === 'fail' ? null : PERSON_A))(route);
      },
    });
    await openAndWrite(page);
    phase = 'expire';
    await page.getByTestId('record-part').click();
    await expect(page.getByTestId('support-reference')).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(phase).toBe('fail');
    expect(posts).toEqual([]);
    await expect(page.locator('main')).not.toContainText(WORDS);
    expect((await stored(page)) ?? '').toContain(WORDS);
  });
});

/** FIX-TECH-OWNER-BIND-3: another person's fixture token (another uuid), put in the tab before a renewal. */
const PERSON_B_TOKEN = 'fixture-46666666-4444-4444-8444-444444444444';
const mountId = (page: Page): Promise<string | null> =>
  page.locator('[data-mount-id]').first().getAttribute('data-mount-id');

test.describe('FIX-TECH-OWNER-BIND-3: the screen’s own load after a renewal', () => {
  test('the load is renewed to ANOTHER provider person whose read then fails: the screen starts afresh, nothing of the first person shown or kept, nothing sent', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = partPosts(page);
    let phase: 'a' | 'expire' | 'b' = 'a';
    await mock(page, {
      memberships: async (route) => {
        if (phase === 'expire') {
          // the session expired at the load's self read; the tab now holds another person, whom
          // the renewal finds; that person's reads then fail
          phase = 'b';
          await page.evaluate(
            ([key, value]) => {
              sessionStorage.setItem(key, value);
            },
            [FIXTURE_SESSION_KEY, PERSON_B_TOKEN] as const,
          );
          return answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'));
        }
        return membershipsOf(() => (phase === 'b' ? null : PERSON_A))(route);
      },
      record: (route) => route.abort('connectionreset'),
    });
    await openAndWrite(page);
    await page.getByTestId('record-part').click();
    await expect(page.getByTestId('part-result')).toContainText('may or may not');
    await expect(page.locator('main')).toContainText(WORDS);
    expect((await stored(page)) ?? '').toContain(WORDS);
    // the lost send's own attempts (the command runner retries a lost answer); nothing after them
    const sent = posts.length;
    const mounted = await mountId(page);
    phase = 'expire';
    await page.getByTestId('parts-refresh').click();
    await expect(page.getByTestId('support-reference').first()).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(phase).toBe('b');
    // the exposure itself: the error state never shows the first person's words
    await expect(page.locator('main')).not.toContainText(WORDS);
    expect(posts).toHaveLength(sent);
    expect(await mountId(page)).not.toBe(mounted);
    await expect(page.locator('[data-state="session_expired"]')).toHaveCount(0);
    // the sign-out cleanups ran on the person change: the first person's stored send is gone
    expect((await stored(page)) ?? '').not.toContain(WORDS);
  });
});
