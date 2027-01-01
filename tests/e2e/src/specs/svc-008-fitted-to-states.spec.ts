import type { Page, Request, Route } from '@playwright/test';

import {
  API_ORIGIN,
  TECHNICIAN_WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  takeContractViolations,
  test,
} from '../harness/index.js';
import { keptText } from '../harness/other-tab.js';

/**
 * FIX-SVC-008 Part B: the states of "Fitted to" on the parts screen that the real server cannot be
 * driven to on demand (a list with some items uncategorized, an empty list, a refused or failed list,
 * a 400 naming `equipment_id`, a re-read that no longer offers the choice, a lost send, a send stored
 * before Part B, the device offline, 40 long categories at 320 px). Every one runs against a MOCKED
 * API origin (the FIX-TECH-011 dispatcher with an equipment handler), and every 2xx body served is
 * held to the published contract by the E2E control server (`checkMockedAnswer`; the spec fails on
 * any violation). The journey itself runs UNMOCKED in `svc-008-fitted-to.spec.ts`.
 */
const CONTRACTOR = '33333333-3333-4333-8333-333333333333';
const TECHNICIAN = 'abcdef12-3333-4333-8333-333333333333';
const OWNER = '44444444-4444-4444-8444-444444444444';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const WORK_ORDER = '66666666-6666-4666-8666-666666666666';
const P1 = '11111111-1111-4111-8111-111111111111';
const E1 = 'eeeeeeee-1111-4111-8111-111111111111';
const E2 = 'eeeeeeee-2222-4222-8222-222222222222';
const E3 = 'eeeeeeee-3333-4333-8333-333333333333';
const CORS = {
  'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id, idempotency-replayed',
};
const INTENTS_KEY = 'fixora.technician.part-intents.v1';
const WORDS = 'Inducer motor, 115 V';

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
  description: WORDS,
  manufacturer: null,
  model_number: null,
  serial_number: null,
  quantity: 1,
  installed_at: '2030-01-05T15:00:00Z',
  supersedes_installed_part_id: null,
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
const workOrder = (v: number) => ({
  id: WORK_ORDER,
  service_request_id: REQUEST,
  state: 'IN_PROGRESS',
  state_changed_at: '2030-01-05T14:00:00Z',
  version: v,
});
const recorded = (row: unknown) => ({ data: { work_order: workOrder(6), installed_part: row } });
const item = (equipment_id: string, category_key: string | null) => ({
  equipment_id,
  category_key,
});
const equipmentBody = (
  equipment: readonly unknown[],
  systems: readonly unknown[] = [{ category_key: 'heating_cooling' }],
) => ({ data: { request_id: REQUEST, equipment, systems } });
/** Three items; only the second carries a category (OD-SVC-008-B1 offers it alone, as item 2). */
const MIXED = equipmentBody([item(E1, null), item(E2, 'furnace'), item(E3, null)]);

type Handler = (route: Route) => Promise<void>;
interface Mocks {
  readonly parts?: Handler;
  readonly record?: Handler;
  readonly equipment?: Handler;
}

/** One dispatcher over the API origin: the self reads, the work orders, the parts and the equipment. */
async function mock(page: Page, mocks: Mocks = {}): Promise<void> {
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
      return answer(route, 200, { data: { work_orders: [workOrder(5)] } });
    }
    const base = `/technician/work-orders/${WORK_ORDER}`;
    if (path === `${base}/parts` && method === 'GET') {
      return (mocks.parts ?? ((r) => answer(r, 200, partsBody())))(route);
    }
    if (path === `${base}/parts` && method === 'POST') {
      return (mocks.record ?? ((r) => answer(r, 200, recorded(part(P1)))))(route);
    }
    if (path === `/technician/service-requests/${REQUEST}/equipment` && method === 'GET') {
      return (mocks.equipment ?? ((r) => answer(r, 200, MIXED)))(route);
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
/** The number of GETs of one path the page made. */
function reads(page: Page, suffix: string): { readonly count: () => number } {
  let n = 0;
  page.on('request', (request: Request) => {
    if (request.method() === 'GET' && new URL(request.url()).pathname.endsWith(suffix)) n += 1;
  });
  return { count: () => n };
}
const sentBody = (post: Posted | undefined) =>
  JSON.parse(post?.body ?? '{}') as Record<string, unknown>;

async function openAndWrite(page: Page): Promise<void> {
  await page.goto(`/jobs/${REQUEST}/parts`);
  await expect(page.getByTestId('part-form')).toBeVisible();
  await page.getByTestId('part-description').fill(WORDS);
  await page.getByTestId('part-quantity').fill('1');
}
const stored = (page: Page) => keptText(page, INTENTS_KEY);
const group = (page: Page) => page.getByTestId('part-equipment-choice');

test.describe('"Fitted to" (mocked states)', () => {
  test('T-M-1 one categorized item among three: only it is offered, with its server number; the systems are not shown', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await mock(page);
    await page.goto(`/jobs/${REQUEST}/parts`);
    await expect(group(page).getByRole('radio')).toHaveCount(2);
    await expect(page.getByTestId('part-equipment-none')).toBeChecked();
    await expect(group(page).locator('label[for="part-equipment-2"]')).toHaveText(
      'Equipment item 2, furnace',
    );
    await expect(page.getByTestId('part-equipment-1')).toHaveCount(0);
    await expect(page.getByTestId('part-equipment-3')).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText('heating_cooling');
    await expect(page.locator('main')).not.toContainText(E2);
    await checkAccessibility();
  });

  test('T-M-2 an empty list: only "None of these" and the sentence; the part is recorded with no equipment_id key', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = partPosts(page);
    await mock(page, { equipment: (r) => answer(r, 200, equipmentBody([], [])) });
    await openAndWrite(page);
    await expect(group(page).getByRole('radio')).toHaveCount(1);
    await expect(page.getByTestId('part-equipment-empty')).toBeVisible();
    await page.getByTestId('record-part').click();
    await expect(page.getByTestId('part-result')).toContainText('Part recorded.');
    expect(posts).toHaveLength(1);
    expect(Object.hasOwn(sentBody(posts[0]), 'equipment_id')).toBe(false);
  });

  test('T-M-3 a refused list, then a failed list: each says so, the form stays, and the part is recorded with no equipment_id key', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = partPosts(page);
    let failing = false;
    await mock(page, {
      equipment: (r) =>
        failing
          ? answer(r, 500, error('INTERNAL_UNEXPECTED'))
          : answer(r, 403, error('FULFILLMENT_ACTOR_NOT_PERMITTED')),
    });
    await openAndWrite(page);
    await expect(page.getByTestId('part-equipment-not-listed')).toBeVisible();
    await expect(group(page).getByRole('radio')).toHaveCount(1);
    await checkAccessibility();
    failing = true;
    await page.getByTestId('parts-refresh').click();
    await expect(page.getByTestId('part-equipment-unavailable')).toBeVisible();
    await expect(page.getByTestId('part-form')).toBeVisible();
    // the parts read succeeded: the screen is not an error screen
    await expect(page.getByTestId('parts-list').or(page.getByTestId('parts-empty'))).toBeVisible();
    await page.getByTestId('part-description').fill(WORDS);
    await page.getByTestId('part-quantity').fill('1');
    await page.getByTestId('record-part').click();
    await expect(page.getByTestId('part-result')).toContainText('Part recorded.');
    expect(posts).toHaveLength(1);
    expect(Object.hasOwn(sentBody(posts[0]), 'equipment_id')).toBe(false);
  });

  test('T-M-3b the account refused by the list alone: the parts read before it are not shown either', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let refused = false;
    await mock(page, {
      parts: (r) => answer(r, 200, partsBody({ parts: [part(P1)] })),
      equipment: (r) =>
        refused ? answer(r, 403, error('IDENTITY_ACCOUNT_RESTRICTED')) : answer(r, 200, MIXED),
    });
    await page.goto(`/jobs/${REQUEST}/parts`);
    await expect(page.getByTestId('parts-list')).toBeVisible();
    refused = true;
    await page.getByTestId('parts-refresh').click();
    await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
    await expect(page.getByTestId('parts-list')).toHaveCount(0);
    await expect(page.getByTestId('part-form')).toHaveCount(0);
  });

  test('T-M-4 a 400 naming equipment_id: the copy names it, the words and the choice are kept, the parts and the list are read again', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const partReads = reads(page, `/work-orders/${WORK_ORDER}/parts`);
    const listReads = reads(page, `/service-requests/${REQUEST}/equipment`);
    await mock(page, {
      record: (r) => answer(r, 400, error('SERVICE_REQUEST_INVALID', { fields: ['equipment_id'] })),
    });
    await openAndWrite(page);
    await page.getByTestId('part-equipment-2').check();
    const before = { parts: partReads.count(), list: listReads.count() };
    await page.getByTestId('record-part').click();
    const result = page.getByTestId('part-result');
    await expect(result).toContainText('Fixora did not accept this part as written');
    await expect(page.getByTestId('part-invalid-fields')).toContainText(
      'the equipment it was fitted to',
    );
    await expect(page.getByTestId('part-description')).toHaveValue(WORDS);
    await expect(page.getByTestId('part-equipment-2')).toBeChecked();
    expect(partReads.count()).toBe(before.parts + 1);
    expect(listReads.count()).toBe(before.list + 1);
    expect((await stored(page))?.includes(REQUEST) ?? false).toBe(false);
    await checkAccessibility();
  });

  for (const [name, next] of [
    ['drops the chosen item', equipmentBody([item(E1, null), item(E3, 'boiler')])],
    ['gives it no category', equipmentBody([item(E1, null), item(E2, null), item(E3, null)])],
  ] as const) {
    test(`T-M-5 a re-read that ${name}: the notice, the choice back to none, and nothing sent until the person taps again`, async ({
      page,
      signInAs,
      checkAccessibility,
    }) => {
      await signInAs('homeowner');
      const posts = partPosts(page);
      let later = false;
      await mock(page, { equipment: (r) => answer(r, 200, later ? next : MIXED) });
      await openAndWrite(page);
      await page.getByTestId('part-equipment-2').check();
      later = true;
      await page.getByTestId('parts-refresh').click();
      await expect(page.getByTestId('part-equipment-gone')).toHaveText(
        'The equipment item you chose is no longer listed by Fixora. Choose again, or record the part without it.',
      );
      await expect(page.getByTestId('part-equipment-none')).toBeChecked();
      await expect(page.getByTestId('parts-live')).toContainText('no longer listed by Fixora');
      await expect(page.getByTestId('part-description')).toHaveValue(WORDS);
      expect(posts).toHaveLength(0);
      await checkAccessibility();
      await page.getByTestId('record-part').click();
      await expect(page.getByTestId('part-result')).toContainText('Part recorded.');
      expect(posts).toHaveLength(1);
      expect(Object.hasOwn(sentBody(posts[0]), 'equipment_id')).toBe(false);
    });
  }

  test('T-M-5b review m1: a re-read whose list FAILS clears the choice and says only that the list could not be read', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = partPosts(page);
    let later = false;
    await mock(page, {
      equipment: (r) =>
        later ? answer(r, 500, error('INTERNAL_UNEXPECTED')) : answer(r, 200, MIXED),
    });
    await openAndWrite(page);
    await page.getByTestId('part-equipment-2').check();
    later = true;
    await page.getByTestId('parts-refresh').click();
    await expect(page.getByTestId('part-equipment-gone')).toHaveText(
      'The equipment list could not be read just now, so Fitted to was set back to None of these. Read the parts again to choose the item again, or record the part without it.',
    );
    await expect(page.getByTestId('part-equipment-none')).toBeChecked();
    await expect(page.getByTestId('parts-live')).toContainText('could not be read just now');
    await expect(page.locator('main')).not.toContainText('no longer listed');
    await expect(page.getByTestId('part-description')).toHaveValue(WORDS);
    expect(posts).toHaveLength(0);
    await checkAccessibility();
  });

  test('T-M-5e second review min-2: "Read the parts again" after the list could not be read removes that notice once the list is read', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = partPosts(page);
    let listFails = false;
    await mock(page, {
      equipment: (r) =>
        listFails ? answer(r, 500, error('INTERNAL_UNEXPECTED')) : answer(r, 200, MIXED),
    });
    await openAndWrite(page);
    await page.getByTestId('part-equipment-2').check();
    listFails = true;
    await page.getByTestId('parts-refresh').click();
    await expect(page.getByTestId('part-equipment-gone')).toContainText(
      'The equipment list could not be read just now',
    );
    listFails = false;
    await page.getByTestId('parts-refresh').click();
    await expect(page.getByTestId('part-equipment-2')).toBeVisible();
    await expect(page.getByTestId('part-equipment-gone')).toHaveCount(0);
    await expect(page.getByTestId('parts-live')).not.toContainText('could not be read just now');
    await expect(page.getByTestId('part-equipment-none')).toBeChecked();
    expect(posts).toHaveLength(0);
  });

  test('T-M-5d review m-4: "Correct this part" while the list could not be read says only that', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = partPosts(page);
    await mock(page, {
      parts: (r) =>
        answer(
          r,
          200,
          partsBody({ parts: [part(P1, { equipment_id: E2 })], correctable_part_ids: [P1] }),
        ),
      equipment: (r) => answer(r, 500, error('INTERNAL_UNEXPECTED')),
    });
    await page.goto(`/jobs/${REQUEST}/parts`);
    await page.getByTestId('correct-part').click();
    await expect(page.getByTestId('part-equipment-gone')).toHaveText(
      "The equipment list could not be read just now, so Fitted to is set to None of these for this correction. Read the parts again to choose the earlier part's item, or record the part without it.",
    );
    await expect(page.getByTestId('part-equipment-none')).toBeChecked();
    await expect(page.locator('main')).not.toContainText('set back');
    expect(posts).toHaveLength(0);
    await checkAccessibility();
  });

  test('T-M-5c review m2: "Correct this part" when the earlier part\'s item is not offered names the earlier part', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = partPosts(page);
    await mock(page, {
      // the earlier part names E1, which MIXED does not offer (no category)
      parts: (r) =>
        answer(
          r,
          200,
          partsBody({ parts: [part(P1, { equipment_id: E1 })], correctable_part_ids: [P1] }),
        ),
    });
    await page.goto(`/jobs/${REQUEST}/parts`);
    await page.getByTestId('correct-part').click();
    await expect(page.getByTestId('part-equipment-gone')).toHaveText(
      'The equipment item on the earlier part is no longer offered, so Fitted to is set to None of these.',
    );
    await expect(page.getByTestId('part-equipment-none')).toBeChecked();
    await expect(page.locator('main')).not.toContainText('you chose');
    expect(posts).toHaveLength(0);
    await checkAccessibility();
  });

  test('T-M-6 a lost send naming an item: the pending view names it by label; "Check with Fixora" resends the SAME key and a byte-identical body', async ({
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
        await answer(route, 200, recorded(part(P1, { equipment_id: E2 })));
      },
      parts: (r) =>
        answer(
          r,
          200,
          lost
            ? partsBody()
            : partsBody({ parts: [part(P1, { equipment_id: E2 })], correctable_part_ids: [P1] }),
        ),
    });
    await openAndWrite(page);
    await page.getByTestId('part-equipment-2').check();
    await page.getByTestId('record-part').click();
    await expect(page.getByTestId('part-result')).toContainText('may or may not have been saved');
    await expect(page.getByTestId('part-sent-equipment')).toHaveText(
      'Fitted to: Equipment item 2, furnace',
    );
    await expect(page.locator('main')).not.toContainText(E2);
    await checkAccessibility();
    const beforeCheck = posts.length;
    lost = false;
    await page.getByTestId('part-check').click();
    await expect(page.getByTestId('part-result')).toContainText(
      'Part recorded. Fixora confirmed it.',
    );
    // the lost send and its own retries, then exactly one more for the check: the SAME key and body
    expect(posts.length).toBe(beforeCheck + 1);
    expect(new Set(posts.map((p) => p.key)).size).toBe(1);
    expect(new Set(posts.map((p) => p.body)).size).toBe(1);
    expect(sentBody(posts[0]).equipment_id).toBe(E2);
    await expect(page.getByTestId('part-equipment')).toHaveText(
      'Fitted to: Equipment item 2, furnace',
    );
  });

  test('T-M-7 a send stored before Part B (no equipment_id): shown as none; "Check with Fixora" sends a body with no equipment_id key, equal to the stored one', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = partPosts(page);
    await mock(page);
    const body = {
      expected_version: 5,
      description: WORDS,
      quantity: 1,
      installed_at: '2030-01-05T15:20:00.000Z',
      manufacturer: null,
      model_number: null,
      serial_number: null,
      supersedes_installed_part_id: null,
    };
    const key = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001';
    await page.goto('/health');
    await page.evaluate(
      ([storageKey, value]) => {
        localStorage.setItem(storageKey, value);
      },
      [
        INTENTS_KEY,
        JSON.stringify({
          version: 1,
          intents: [
            {
              subjectId: REQUEST,
              ownerId: OWNER,
              workOrderId: WORK_ORDER,
              action: 'record',
              idempotencyKey: key,
              correlationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
              body,
              createdAt: Date.now() - 60_000,
            },
          ],
        }),
      ] as const,
    );
    await page.goto(`/jobs/${REQUEST}/parts`);
    await expect(page.getByTestId('part-sent-text')).toHaveText(WORDS);
    await expect(page.getByTestId('part-sent-equipment')).toHaveText('Fitted to: none');
    expect(posts).toHaveLength(0);
    await page.getByTestId('part-check').click();
    await expect(page.getByTestId('part-result')).toContainText('Part recorded.');
    expect(posts).toHaveLength(1);
    expect(posts[0]?.key).toBe(key);
    expect(sentBody(posts[0])).toEqual(body);
    expect(Object.hasOwn(sentBody(posts[0]), 'equipment_id')).toBe(false);
  });

  test('T-M-8 offline with an item chosen: nothing is stored or sent; the words and the choice are kept', async ({
    page,
    signInAs,
    context,
  }) => {
    await signInAs('homeowner');
    const posts = partPosts(page);
    await mock(page);
    await openAndWrite(page);
    await page.getByTestId('part-equipment-2').check();
    await context.setOffline(true);
    await page.getByTestId('record-part').click();
    await expect(page.getByTestId('part-result')).toContainText(
      'You are offline, so nothing was sent',
    );
    await expect(page.getByTestId('part-equipment-2')).toBeChecked();
    await expect(page.getByTestId('part-description')).toHaveValue(WORDS);
    expect(posts).toHaveLength(0);
    expect((await stored(page))?.includes(REQUEST) ?? false).toBe(false);
    await context.setOffline(false);
  });

  test('T-M-9 forty items, each with a 64-code-point category, at 320 px: every one offered, no horizontal scroll, axe clean', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const id = (n: number) => `eeeeeeee-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const long = (n: number) => `${String(n).padStart(2, '0')}${'w'.repeat(62)}`;
    await mock(page, {
      equipment: (r) =>
        answer(
          r,
          200,
          equipmentBody(Array.from({ length: 40 }, (_, i) => item(id(i + 1), long(i + 1)))),
        ),
    });
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(`/jobs/${REQUEST}/parts`);
    await expect(group(page).getByRole('radio')).toHaveCount(41);
    await expect(group(page).locator('label[for="part-equipment-40"]')).toHaveText(
      `Equipment item 40, ${long(40)}`,
    );
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await checkAccessibility();
  });
});
