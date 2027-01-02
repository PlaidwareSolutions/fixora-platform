import type { Page, Route } from '@playwright/test';

import { API_ORIGIN, TECHNICIAN_WEB_ORIGIN, expect, test } from '../harness/index.js';

/**
 * FIX-TECH-002 in the browser: the job-offer inbox. Every offer state runs against a MOCKED API
 * origin for the offer and self reads (the `tech-001-context` precedent): the E2E API composition
 * mounts STUB Fulfillment routes (`stubFulfillmentRoutes`, a 500 for any real call) and its
 * authorizer cannot seed a Supply technician with Fulfillment offers. The signed-out redirect runs
 * against the real app. Server authorization is FIX-FUL-005's 338-cell matrix, not this suite.
 */
const CONTRACTOR = '33333333-3333-4333-8333-333333333333';
const TECHNICIAN = 'abcdef12-3333-4333-8333-333333333333';
const CORS = {
  'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id',
};

async function answer(route: Route, status: number, body: unknown): Promise<void> {
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}
const error = (code: string) => ({ error: { code, message: 'x', retryable: false, details: {} } });

const technician = (status: string) => ({
  data: {
    id: TECHNICIAN,
    contractor_id: CONTRACTOR,
    status,
    created_at: '2026-10-28T18:00:00.000Z',
    profile_started_at: '2026-10-30T18:00:00.000Z',
    status_changed_at: '2026-11-02T00:00:00Z',
    version: 3,
    service_profile_approved: status === 'ACTIVE',
  },
});

const offer = (id: string, minutes: number, extra: Record<string, unknown> = {}) => ({
  id,
  service_request_id: '99999999-9999-4999-8999-999999999999',
  state: 'OFFERED',
  offered_at: new Date(Date.now() - 60_000).toISOString(),
  expires_at: new Date(Date.now() + minutes * 60_000).toISOString(),
  trade_code: 'PLUMBING',
  postal_code: '77406',
  service_region_id: '88888888-8888-4888-8888-888888888888',
  availability_windows: [{ starts_at: '2030-01-05T15:00:00Z', ends_at: '2030-01-05T19:00:00Z' }],
  version: 1,
  ...extra,
});

interface Mocks {
  readonly list: (route: Route) => Promise<void>;
  readonly one?: (route: Route) => Promise<void>;
  readonly status?: string;
  /** The person belongs to no organization (no technician record anywhere). */
  readonly noOrganization?: boolean;
}

/** Mocks the offer reads and the three self reads. Only GETs are answered; a preflight reaches the real API. */
async function mockInbox(page: Page, mocks: Mocks): Promise<string[]> {
  const seen: string[] = [];
  const only = (handler: (route: Route) => Promise<void>) => async (route: Route) => {
    if (route.request().method() !== 'GET') return route.continue();
    seen.push(new URL(route.request().url()).pathname);
    return handler(route);
  };
  await page.route(
    `${API_ORIGIN}/api/v1/me/organization-memberships`,
    only((route) =>
      answer(route, 200, {
        data: {
          user_id: '44444444-4444-4444-8444-444444444444',
          memberships:
            mocks.noOrganization === true
              ? []
              : [
                  {
                    organization_membership_id: '55555555-5555-4555-8555-555555555555',
                    organization_id: CONTRACTOR,
                    started_at: '2026-11-01T00:00:00Z',
                    role_keys: ['opaque'],
                  },
                ],
        },
      }),
    ),
  );
  await page.route(
    `${API_ORIGIN}/api/v1/contractors/*/technicians/me`,
    only((route) => answer(route, 200, technician(mocks.status ?? 'ACTIVE'))),
  );
  await page.route(
    `${API_ORIGIN}/api/v1/contractors/*`,
    only((route) =>
      answer(route, 200, { data: { id: CONTRACTOR, legal_name: 'Acme Heating LLC', version: 1 } }),
    ),
  );
  await page.route(`${API_ORIGIN}/api/v1/technician/job-offers`, only(mocks.list));
  await page.route(
    `${API_ORIGIN}/api/v1/technician/job-offers/*`,
    only(mocks.one ?? ((route) => answer(route, 403, error('FULFILLMENT_ACTOR_NOT_PERMITTED')))),
  );
  return seen;
}

test('signed-out access redirects to sign-in and calls no API', async ({ page }) => {
  const calls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(`${API_ORIGIN}/api/`)) calls.push(request.url());
  });
  await page.goto('/offers');
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(calls).toEqual([]);
});

test('AC-1: open offers render with the server expiry, area only, and no action; reads only', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const posts: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(`${API_ORIGIN}/api/`) && request.method() === 'POST')
      posts.push(request.url());
  });
  const hostile = { street_address: '1 Hostile Street', phone: '555-0100', price: 4242 };
  const seen = await mockInbox(page, {
    list: (route) =>
      answer(route, 200, { data: { offers: [offer('o-1', 112, hostile), offer('o-2', 30)] } }),
  });
  await page.goto('/offers');
  await expect(page.getByRole('heading', { name: 'Job offers', level: 1 })).toBeVisible();
  const cards = page.getByTestId('offer-list').getByRole('article');
  await expect(cards).toHaveCount(2);
  await expect(cards.first().getByTestId('offer-area')).toHaveText('77406');
  await expect(cards.first().getByTestId('offer-phase')).toHaveText('Open');
  await expect(cards.first().getByTestId('offer-remaining')).toContainText('left');
  await expect(cards.first().getByTestId('offer-expiry')).toHaveAttribute('datetime', /Z$/);
  await expect(cards.first().getByTestId('offer-window')).toHaveCount(1);
  await expect(page.getByTestId('pull-note')).toContainText('does not send offer notifications');
  // AC-3: nothing beyond the allowance is in the DOM
  const text = await page.locator('main').innerText();
  expect(text).not.toMatch(/Hostile|555-0100|4242|99999999|88888888/);
  expect(await page.locator('main').innerHTML()).not.toMatch(/Hostile|555-0100|4242/);
  await expect(page.getByRole('button', { name: /accept|decline/i })).toHaveCount(0);
  await checkAccessibility();
  expect(posts).toEqual([]);
  expect(seen).toContain('/api/v1/technician/job-offers');
});

test('AC-1: an offer that reaches its server instant becomes inert, then is shown as closed by the server', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  let lists = 0;
  const closed = { ...offer('o-9', 0), state: 'EXPIRED' };
  const seen = await mockInbox(page, {
    list: (route) => {
      lists += 1;
      // the first answer holds one offer that expires in ~2 seconds; later answers exclude it
      return lists === 1
        ? answer(route, 200, {
            data: {
              offers: [
                { ...offer('o-9', 0), expires_at: new Date(Date.now() + 2000).toISOString() },
              ],
            },
          })
        : answer(route, 200, { data: { offers: [] } });
    },
    one: (route) => answer(route, 200, { data: closed }),
  });
  await page.goto('/offers');
  await expect(page.getByTestId('offer-list').getByRole('article')).toHaveCount(1);
  // the server's later answer drops it; it is kept as a closed row with the server's state
  const gone = page.getByTestId('gone-list').getByRole('article');
  await expect(gone).toHaveCount(1, { timeout: 15_000 });
  await expect(gone.getByTestId('offer-note')).toContainText('Expired');
  await expect(page.locator('[data-state="empty"]')).toBeVisible();
  await expect(gone.getByRole('button')).toHaveCount(0);
  await checkAccessibility();
  expect(seen).toContain('/api/v1/technician/job-offers/o-9');
  expect(lists).toBeGreaterThanOrEqual(2);
});

test('AC-2: an empty inbox is a plain state with no error', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  await mockInbox(page, { list: (route) => answer(route, 200, { data: { offers: [] } }) });
  await page.goto('/offers');
  await expect(page.locator('[data-state="empty"]')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No offers right now' })).toBeVisible();
  await expect(page.locator('[data-state="unexpected"], [data-state="forbidden"]')).toHaveCount(0);
  await checkAccessibility();
});

for (const status of ['SUSPENDED', 'REJECTED'] as const) {
  test(`AC-2: a ${status} technician refused by the server sees the blocked state with the server status`, async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await mockInbox(page, {
      status,
      list: (route) => answer(route, 403, error('FULFILLMENT_ACTOR_NOT_PERMITTED')),
    });
    await page.goto('/offers');
    const blocked = page.locator('[data-state="offers_blocked"]');
    await expect(blocked).toBeVisible();
    await expect(blocked.getByTestId('status-notice')).toContainText(status);
    await expect(page.getByTestId('offer-list')).toHaveCount(0);
    await checkAccessibility();
  });
}

test('a signed-in person with no technician profile sees that state, not an error', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  await mockInbox(page, {
    noOrganization: true,
    list: (route) => answer(route, 403, error('FULFILLMENT_ACTOR_NOT_PERMITTED')),
  });
  await page.goto('/offers');
  await expect(page.locator('[data-state="no_technician_profile"]')).toBeVisible();
  await expect(page.getByTestId('offer-list')).toHaveCount(0);
  await checkAccessibility();
});

test('a refused list whose status read fails is a retryable error, never "No technician profile"', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const seen = await mockInbox(page, {
    status: 'SUSPENDED',
    list: (route) => answer(route, 403, error('FULFILLMENT_ACTOR_NOT_PERMITTED')),
  });
  let memberships = 0;
  // the later route wins: the self read is down for the first ask, then answers again
  await page.route(`${API_ORIGIN}/api/v1/me/organization-memberships`, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    memberships += 1;
    if (memberships <= 1) return answer(route, 503, error('DATABASE_UNAVAILABLE'));
    return route.fallback();
  });
  await page.goto('/offers');
  await expect(page.locator('[data-state="unavailable"]')).toBeVisible();
  await expect(page.locator('[data-state="no_technician_profile"]')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'No technician profile' })).toHaveCount(0);
  await checkAccessibility();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('[data-state="offers_blocked"]')).toBeVisible();
  await expect(page.getByTestId('status-notice')).toContainText('SUSPENDED');
  expect(seen).toContain('/api/v1/technician/job-offers');
});

for (const explained of [true, false]) {
  test(`a list refused after a good read takes every offer off the page, the closed ones too (reason ${explained ? 'known' : 'not readable'})`, async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let lists = 0;
    await mockInbox(page, {
      status: 'SUSPENDED',
      one: (route) => answer(route, 200, { data: { ...offer('o-2', 60), state: 'WITHDRAWN' } }),
      list: (route) => {
        lists += 1;
        if (lists === 1)
          return answer(route, 200, { data: { offers: [offer('o-1', 60), offer('o-2', 60)] } });
        if (lists === 2) return answer(route, 200, { data: { offers: [offer('o-1', 60)] } });
        return lists === 3
          ? answer(route, 403, error('FULFILLMENT_ACTOR_NOT_PERMITTED'))
          : answer(route, 200, { data: { offers: [] } });
      },
    });
    if (!explained) {
      await page.route(`${API_ORIGIN}/api/v1/me/organization-memberships`, (route) =>
        route.request().method() === 'GET'
          ? answer(route, 503, error('DATABASE_UNAVAILABLE'))
          : route.fallback(),
      );
    }
    await page.goto('/offers');
    await expect(page.getByTestId('offer-list').getByRole('article')).toHaveCount(2);
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(page.getByTestId('gone-list').getByRole('article')).toHaveCount(1);
    await expect(page.getByTestId('offer-list').getByRole('article')).toHaveCount(1);
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(
      page.locator(`[data-state="${explained ? 'offers_blocked' : 'unavailable'}"]`),
    ).toBeVisible();
    await expect(page.getByTestId('offer-list')).toHaveCount(0);
    await expect(page.getByTestId('gone-list')).toHaveCount(0);
    expect(await page.locator('main').innerText()).not.toMatch(/77406|Plumbing/);
    // once the list is read again, nothing from before the refusal comes back as a closed offer
    await page.getByRole('button', { name: explained ? 'Refresh' : 'Try again' }).click();
    await expect(page.locator('[data-state="empty"]')).toBeVisible();
    await expect(page.getByTestId('gone-list')).toHaveCount(0);
  });
}

for (const code of ['API_ACTOR_NOT_REGISTERED', 'IDENTITY_ACCOUNT_RESTRICTED']) {
  test(`an account refused after a good read (${code}): no offer stays on the page`, async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let lists = 0;
    await mockInbox(page, {
      list: (route) => {
        lists += 1;
        return lists === 1
          ? answer(route, 200, { data: { offers: [offer('o-1', 60)] } })
          : answer(route, 403, error(code));
      },
    });
    await page.goto('/offers');
    await expect(page.getByTestId('offer-list').getByRole('article')).toHaveCount(1);
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(page.getByTestId('offer-list')).toHaveCount(0);
    expect(await page.locator('main').innerText()).not.toMatch(/77406|Plumbing/);
  });
}

for (const refused of [true, false]) {
  test(`an offer that left the list and is ${refused ? 'refused leaves the page' : 'unreadable stays as no longer open'}`, async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let lists = 0;
    let reads = 0;
    await mockInbox(page, {
      list: (route) => {
        lists += 1;
        const offers = lists === 1 ? [offer('o-1', 60), offer('o-2', 60)] : [offer('o-1', 60)];
        return answer(route, 200, { data: { offers } });
      },
      one: async (route) => {
        await (refused
          ? answer(route, 403, error('FULFILLMENT_ACTOR_NOT_PERMITTED'))
          : answer(route, 503, error('DATABASE_UNAVAILABLE')));
        reads += 1;
      },
    });
    await page.goto('/offers');
    await expect(page.getByTestId('offer-list').getByRole('article')).toHaveCount(2);
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect.poll(() => reads).toBeGreaterThan(0);
    await expect(page.getByTestId('offer-list').getByRole('article')).toHaveCount(1);
    await expect(page.getByTestId('gone-list')).toHaveCount(refused ? 0 : 1);
  });
}

test('a failed refresh keeps the last list, says so, and a later good answer clears it', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  let calls = 0;
  await mockInbox(page, {
    list: (route) => {
      calls += 1;
      return calls === 2
        ? answer(route, 503, error('DATABASE_UNAVAILABLE'))
        : answer(route, 200, { data: { offers: [offer('o-1', 90)] } });
    },
  });
  await page.goto('/offers');
  const cards = page.getByTestId('offer-list').getByRole('article');
  await expect(cards).toHaveCount(1);
  await expect(page.getByTestId('last-updated')).toContainText('Last updated');
  await expect(page.getByTestId('refresh-failed')).toHaveCount(0);
  await page.getByRole('button', { name: 'Refresh' }).click();
  const notice = page.getByRole('status').filter({ hasText: 'Could not refresh at' });
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('Showing the last answer');
  await expect(cards).toHaveCount(1); // the last answer stays
  await expect(page.getByTestId('last-updated')).toBeVisible();
  await checkAccessibility();
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByTestId('refresh-failed')).toHaveCount(0);
  await expect(cards).toHaveCount(1);
});

test('an outage is a retryable error, never an empty inbox', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  let calls = 0;
  await mockInbox(page, {
    list: (route) => {
      calls += 1;
      return calls === 1
        ? answer(route, 503, error('DATABASE_UNAVAILABLE'))
        : answer(route, 200, { data: { offers: [offer('o-1', 90)] } });
    },
  });
  await page.goto('/offers');
  await expect(page.locator('[data-state="unavailable"]')).toBeVisible();
  await expect(page.locator('[data-state="empty"]')).toHaveCount(0);
  await checkAccessibility();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('offer-list').getByRole('article')).toHaveCount(1);
});

test('the manual refresh shows what the server now says (the list is replaced, not merged)', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  let calls = 0;
  await mockInbox(page, {
    list: (route) => {
      calls += 1;
      return answer(route, 200, {
        data: { offers: calls === 1 ? [offer('o-1', 90), offer('o-2', 60)] : [offer('o-2', 60)] },
      });
    },
    one: (route) => answer(route, 200, { data: { ...offer('o-1', 90), state: 'WITHDRAWN' } }),
  });
  await page.goto('/offers');
  await expect(page.getByTestId('offer-list').getByRole('article')).toHaveCount(2);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByTestId('offer-list').getByRole('article')).toHaveCount(1);
  await expect(page.getByTestId('gone-list').getByTestId('offer-note')).toContainText('Withdrawn');
});

test('responsive: a narrow screen has no horizontal scroll', async ({ page, signInAs }) => {
  await signInAs('homeowner');
  await mockInbox(page, {
    list: (route) => answer(route, 200, { data: { offers: [offer('o-1', 90)] } }),
  });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/offers');
  await expect(page.getByTestId('offer-list').getByRole('article')).toHaveCount(1);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test('the account refused by the read of an offer that left the list: no other offer stays either', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  let lists = 0;
  await mockInbox(page, {
    list: (route) => {
      lists += 1;
      const offers = lists === 1 ? [offer('o-1', 60), offer('o-2', 60)] : [offer('o-1', 60)];
      return answer(route, 200, { data: { offers } });
    },
    one: (route) => answer(route, 403, error('IDENTITY_ACCOUNT_RESTRICTED')),
  });
  await page.goto('/offers');
  await expect(page.getByTestId('offer-list').getByRole('article')).toHaveCount(2);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.locator('[data-state="account_restricted"]')).toBeVisible();
  await expect(page.getByTestId('offer-list')).toHaveCount(0);
  await expect(page.getByTestId('gone-list')).toHaveCount(0);
  expect(await page.locator('main').innerText()).not.toMatch(/77406|Plumbing/);
});
