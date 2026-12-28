import AxeBuilder from '@axe-core/playwright';
import type { BrowserContext, Page, Request, Route } from '@playwright/test';

import {
  API_ORIGIN,
  FIXTURE_SESSION_KEY,
  TECHNICIAN_WEB_ORIGIN,
  activateFulfillmentPolicies,
  expect,
  fulfillmentRows,
  seedOffers,
  test,
} from '../harness/index.js';
import {
  pageErrors,
  pastTheWait,
  signOutThenSignInB,
  unavailableWithWait,
} from '../harness/person-change.js';

/**
 * FIX-TECH-003 in the browser: the offer detail with accept and decline.
 *
 * Part 1 (mocked API origin, the TECH-002 pattern) proves every rendered state, the hostile-field
 * allowlist and the wire shape of the two commands. Part 2 runs against the REAL Fulfillment routes,
 * authorizer and PostgreSQL of the E2E composition (the TECH-002 hand-off F-1 closed): double tap,
 * a lost response, a reload with the request in flight, two browsers racing for one request, a real
 * decline, a real expiry and a refused foreign offer. Only the seeding of the inputs no route
 * creates yet (a request, the technicians' Supply facts, the offers) is a control-server fixture.
 */
const OFFER = '77777777-7777-4777-8777-777777777777';
const REQUEST = '99999999-9999-4999-8999-999999999999';
const CORS = {
  'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id, idempotency-replayed',
};
const INTENTS_KEY = 'fixora.technician.offer-intents.v1';

async function answer(route: Route, status: number, body: unknown): Promise<void> {
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}
const error = (code: string) => ({ error: { code, message: 'x', retryable: false, details: {} } });

const offer = (state = 'OFFERED', extra: Record<string, unknown> = {}) => ({
  id: OFFER,
  service_request_id: REQUEST,
  state,
  offered_at: new Date(Date.now() - 60_000).toISOString(),
  expires_at: new Date(Date.now() + 100 * 60_000).toISOString(),
  trade_code: 'PLUMBING',
  postal_code: '77406',
  service_region_id: '88888888-8888-4888-8888-888888888888',
  availability_windows: [{ starts_at: '2030-01-05T15:00:00Z', ends_at: '2030-01-05T19:00:00Z' }],
  version: 1,
  ...extra,
});
const assignment = (extra: Record<string, unknown> = {}) => ({
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  service_request_id: REQUEST,
  assigned_at: new Date().toISOString(),
  ended_at: null,
  trade_code: 'PLUMBING',
  postal_code: '77406',
  service_region_id: '88888888-8888-4888-8888-888888888888',
  availability_windows: [{ starts_at: '2030-01-05T15:00:00Z', ends_at: '2030-01-05T19:00:00Z' }],
  version: 1,
  ...extra,
});

interface Posted {
  readonly path: string;
  readonly key: string | undefined;
  readonly body: string | null;
}

/** Records every POST of the technician offer routes a page sends (path, key, body). */
function recordPosts(page: Page): Posted[] {
  const posts: Posted[] = [];
  page.on('request', (request: Request) => {
    if (request.method() !== 'POST' || !request.url().startsWith(`${API_ORIGIN}/api/`)) return;
    posts.push({
      path: new URL(request.url()).pathname.replace('/api/v1', ''),
      key: request.headers()['idempotency-key'],
      body: request.postData(),
    });
  });
  return posts;
}

interface Mocks {
  readonly read?: (route: Route) => Promise<void>;
  readonly accept?: (route: Route) => Promise<void>;
  readonly decline?: (route: Route) => Promise<void>;
  readonly assignment?: (route: Route) => Promise<void>;
  /** FIX-TECH-OWNER-BIND: the self read naming the signed-in person (default: USER). */
  readonly memberships?: (route: Route) => Promise<void>;
}

/** FIX-TECH-OWNER-BIND: the person the mocked memberships read names (the owner of stored responses). */
const USER = '44444444-4444-4444-8444-444444444444';

/**
 * Mocks the offer read, the two writes, the assignment read and (FIX-TECH-OWNER-BIND) the self read
 * that names the signed-in person. A preflight reaches the real API.
 */
async function mockDetail(page: Page, mocks: Mocks): Promise<void> {
  const method = (wanted: string, handler: (route: Route) => Promise<void>) => (route: Route) =>
    route.request().method() === wanted ? handler(route) : route.continue();
  await page.route(
    `${API_ORIGIN}/api/v1/me/organization-memberships`,
    method(
      'GET',
      mocks.memberships ??
        ((route) => answer(route, 200, { data: { user_id: USER, memberships: [] } })),
    ),
  );
  await page.route(
    `${API_ORIGIN}/api/v1/technician/job-offers/${OFFER}`,
    method('GET', mocks.read ?? ((route) => answer(route, 200, { data: offer() }))),
  );
  await page.route(
    `${API_ORIGIN}/api/v1/technician/job-offers/${OFFER}/accept`,
    method('POST', mocks.accept ?? ((route) => answer(route, 500, error('INTERNAL_UNEXPECTED')))),
  );
  await page.route(
    `${API_ORIGIN}/api/v1/technician/job-offers/${OFFER}/decline`,
    method('POST', mocks.decline ?? ((route) => answer(route, 500, error('INTERNAL_UNEXPECTED')))),
  );
  await page.route(
    `${API_ORIGIN}/api/v1/technician/service-requests/*/assignment`,
    method('GET', mocks.assignment ?? ((route) => answer(route, 200, { data: assignment() }))),
  );
}

const accepted = () => ({ data: { offer: offer('ACCEPTED'), assignment: assignment() } });

async function storedIntents(page: Page): Promise<unknown> {
  return page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    return raw === null ? null : (JSON.parse(raw) as { intents: unknown[] }).intents;
  }, INTENTS_KEY);
}

test.describe('FIX-TECH-003 mocked API origin: every state, the allowlist and the wire shape', () => {
  test('an open offer shows the context the server carries and nothing else; Accept and Decline are offered', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const hostile = { street_address: '1 Hostile Street', phone: '555-0100', price: 4242 };
    await mockDetail(page, {
      read: (route) => answer(route, 200, { data: offer('OFFERED', hostile) }),
    });
    await page.goto(`/offers/${OFFER}`);
    await expect(page.getByRole('heading', { name: 'Job offer', level: 1 })).toBeVisible();
    await expect(page.getByTestId('offer-area')).toHaveText('77406');
    await expect(page.getByTestId('offer-phase')).toHaveText('Open');
    await expect(page.getByTestId('accept')).toBeVisible();
    await expect(page.getByTestId('decline')).toBeVisible();
    const text = await page.locator('main').innerText();
    const html = await page.locator('main').innerHTML();
    expect(text).not.toMatch(/Hostile|555-0100|4242|99999999|88888888/);
    expect(html).not.toMatch(/Hostile|555-0100|4242|99999999|88888888/);
    expect(await page.locator('textarea, input, select').count()).toBe(0);
    await checkAccessibility();
  });

  test('Accept is pending until the server confirms, then shows the assignment as revealed; the intent is removed', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await mockDetail(page, {
      accept: async (route) => {
        await gate;
        await answer(route, 200, accepted());
      },
      assignment: (route) =>
        answer(route, 200, {
          data: assignment({ customer_name: 'Pat Hostile', street_address: '2 Hostile Rd' }),
        }),
    });
    await page.goto(`/offers/${OFFER}`);
    await page.getByTestId('accept').click();
    const sending = page.locator('[data-state="sending"]');
    await expect(sending).toContainText('Sending your acceptance');
    await expect(sending).toContainText('not confirmed yet');
    await expect(page.getByText('Accepted. Fixora confirmed it.')).toHaveCount(0);
    await expect(page.getByTestId('accept')).toHaveCount(0);
    // the intent is on the device BEFORE the server has answered
    expect(await storedIntents(page)).toHaveLength(1);
    await checkAccessibility();
    release();
    await expect(page.locator('[data-state="accepted"]')).toContainText(
      'Accepted. Fixora confirmed it.',
    );
    await expect(page.getByTestId('assignment-area')).toHaveText('77406');
    await expect(page.getByTestId('assignment-note')).toContainText('not shown here');
    expect(await page.locator('main').innerText()).not.toMatch(/Hostile|aaaaaaaa|99999999/);
    expect(await storedIntents(page)).toEqual([]);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.path).toBe(`/technician/job-offers/${OFFER}/accept`);
    expect(posts[0]?.body).toBe('{}');
    expect(posts[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    await checkAccessibility();
  });

  test('FIX-TECH-016 Part 2: Accept tapped offline is refused in place; nothing is sent or kept, and nothing is sent after reconnecting', async ({
    page,
    context,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    let accepts = 0;
    await mockDetail(page, {
      accept: async (route) => {
        accepts += 1;
        await answer(route, 200, accepted());
      },
    });
    await page.goto(`/offers/${OFFER}`);
    await expect(page.getByTestId('accept')).toBeVisible();
    await context.setOffline(true);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
    await page.getByTestId('accept').dblclick();
    const refused = page.getByTestId('offline-refusal');
    await expect(refused).toContainText('This device is offline, so the job was not accepted');
    await expect(refused).toContainText('Nothing was sent and nothing is kept on this device.');
    await expect(refused).toBeFocused();
    await expect(page.getByTestId('accept')).toBeVisible();
    expect(posts).toEqual([]);
    expect(await storedIntents(page)).toBeNull();
    await checkAccessibility();
    // back online, then reopened (where a kept intent was resent by itself): nothing is sent
    await context.setOffline(false);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
    await page.waitForTimeout(1_000); // a listener on the online event would have sent by now
    await page.reload();
    await expect(page.getByTestId('accept')).toBeVisible();
    expect(posts).toEqual([]);
    expect(accepts).toBe(0);
    expect(await storedIntents(page)).toBeNull();
    // online, Accept is the ordinary send: one request
    await page.getByTestId('accept').click();
    await expect(page.locator('[data-state="accepted"]')).toContainText(
      'Accepted. Fixora confirmed it.',
    );
    expect(posts).toHaveLength(1);
  });

  test('FIX-TECH-016 review MAJOR-1: a stored decline is never sent on opening; the check re-reads the offer and sends the SAME key only while it is still offered', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    // FIX-TECH-OWNER-BIND: a stored response is this person's own (the mocked self read names USER)
    const ownerId = USER;
    const posts = recordPosts(page);
    let state = 'OFFERED';
    await mockDetail(page, {
      read: (route) => answer(route, 200, { data: offer(state) }),
      decline: (route) => answer(route, 200, { data: { offer: offer('DECLINED') } }),
    });
    const seed = async (): Promise<void> => {
      await page.evaluate(
        ([key, offerId, owner]) => {
          localStorage.setItem(
            key,
            JSON.stringify({
              version: 1,
              intents: [
                {
                  offerId,
                  ownerId: owner,
                  action: 'decline',
                  idempotencyKey: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
                  correlationId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
                  createdAt: Date.now(),
                },
              ],
            }),
          );
        },
        [INTENTS_KEY, OFFER, ownerId] as const,
      );
    };
    await page.goto(`/offers/${OFFER}`);
    await seed();
    await page.reload();
    await expect(page.locator('[data-state="unconfirmed"]')).toContainText(
      'We could not confirm your decline',
    );
    await page.waitForTimeout(1_000); // a send on opening would have gone out by now
    expect(posts).toEqual([]);
    // the offer changed at Fixora meanwhile: the check reads it, sends nothing, and drops the response
    state = 'WITHDRAWN';
    await page.getByRole('button', { name: 'Check with Fixora' }).click();
    await expect(page.locator('[data-state="unconfirmed"]')).toHaveCount(0);
    expect(posts).toEqual([]);
    expect(await storedIntents(page)).toEqual([]);
    // still offered: the check sends the SAME key, once
    state = 'OFFERED';
    await seed();
    await page.reload();
    await expect(page.locator('[data-state="unconfirmed"]')).toBeVisible();
    expect(posts).toEqual([]);
    await page.getByRole('button', { name: 'Check with Fixora' }).click();
    await expect(page.locator('[data-state="declined"]')).toBeVisible();
    expect(posts.map((p) => p.key)).toEqual(['dddddddd-dddd-4ddd-8ddd-dddddddddddd']);
  });

  test('FIX-TECH-OWNER-BIND review MINOR-1: the server names another person at "Check with Fixora": nothing is sent, and the stored response is not shown again', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    let person = USER;
    const named: string[] = [];
    await mockDetail(page, {
      memberships: (route) => {
        named.push(person);
        return answer(route, 200, { data: { user_id: person, memberships: [] } });
      },
      decline: (route) => answer(route, 200, { data: { offer: offer('DECLINED') } }),
    });
    await page.goto(`/offers/${OFFER}`);
    await page.evaluate(
      ([key, offerId, owner]) => {
        localStorage.setItem(
          key,
          JSON.stringify({
            version: 1,
            intents: [
              {
                offerId,
                ownerId: owner,
                action: 'decline',
                idempotencyKey: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
                correlationId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
                createdAt: Date.now(),
              },
            ],
          }),
        );
      },
      [INTENTS_KEY, OFFER, USER] as const,
    );
    await page.reload();
    await expect(page.locator('[data-state="unconfirmed"]')).toContainText(
      'We could not confirm your decline',
    );
    // the session lapsed and someone else signed in, unseen by the app: the server now names them
    person = '55555555-5555-4555-8555-555555555555';
    await page.getByRole('button', { name: 'Check with Fixora' }).click();
    await expect(page.getByTestId('accept')).toBeVisible();
    await expect(page.locator('[data-state="unconfirmed"]')).toHaveCount(0);
    await page.waitForTimeout(1_000);
    expect(posts).toEqual([]);
    expect(named).toContain(person);
    expect(await storedIntents(page)).toEqual([]);
  });

  test('G-OWNER-BIND-1: the accept answers 401 and the renewal lands on another person: the retry is NOT sent (one POST)', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    let person = USER;
    await mockDetail(page, {
      memberships: (route) => answer(route, 200, { data: { user_id: person, memberships: [] } }),
      accept: (route) => {
        person = '55555555-5555-4555-8555-555555555555';
        return answer(route, 401, error('AUTH_CREDENTIAL_EXPIRED'));
      },
    });
    await page.goto(`/offers/${OFFER}`);
    await page.getByTestId('accept').click();
    await expect(page.getByTestId('accept')).toBeVisible();
    await page.waitForTimeout(1_500);
    expect(posts).toHaveLength(1);
    await expect(page.locator('[data-state="unconfirmed"]')).toHaveCount(0);
    await expect(page.locator('[data-state="accepted"]')).toHaveCount(0);
    // the dropped retry is not an expiry: the renewed session stays signed in, no sign-in prompt
    await expect(page.locator('[data-state="session_expired"]')).toHaveCount(0);
    expect(await storedIntents(page)).toEqual([]);
  });

  test('FIX-TECH-OWNER-BIND review MINOR-2: the self read fails (500): the ordinary error state, and no stored response is shown or sent', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    await mockDetail(page, {
      memberships: (route) => answer(route, 500, error('INTERNAL_UNEXPECTED')),
    });
    await page.goto(`/offers/${OFFER}`);
    await page.evaluate(
      ([key, offerId, owner]) => {
        localStorage.setItem(
          key,
          JSON.stringify({
            version: 1,
            intents: [
              {
                offerId,
                ownerId: owner,
                action: 'accept',
                idempotencyKey: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
                correlationId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
                createdAt: Date.now(),
              },
            ],
          }),
        );
      },
      [INTENTS_KEY, OFFER, USER] as const,
    );
    await page.reload();
    await expect(page.getByTestId('support-reference')).toBeVisible();
    await expect(page.locator('[data-state="unconfirmed"]')).toHaveCount(0);
    await expect(page.getByTestId('accept')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Check with Fixora' })).toHaveCount(0);
    await page.waitForTimeout(1_000);
    expect(posts).toEqual([]);
    // nothing was read for anyone, so the stored response is untouched (it is the owner's, kept)
    expect(await storedIntents(page)).toHaveLength(1);
  });

  test('lost race: its own state, never merged, with a way back to the inbox', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await mockDetail(page, {
      accept: (route) => answer(route, 409, error('FULFILLMENT_OFFER_ALREADY_ACCEPTED')),
    });
    await page.goto(`/offers/${OFFER}`);
    await page.getByTestId('accept').click();
    const lost = page.locator('[data-state="lost"]');
    await expect(lost).toContainText('Another technician accepted first');
    await expect(page.locator('[data-state="accepted"]')).toHaveCount(0);
    await expect(page.getByTestId('accept')).toHaveCount(0);
    expect(await storedIntents(page)).toEqual([]);
    await checkAccessibility();
    await page.getByTestId('back-to-offers').click();
    await expect(page).toHaveURL(/\/offers$/);
  });

  test('expired: its own state', async ({ page, signInAs, checkAccessibility }) => {
    await signInAs('homeowner');
    await mockDetail(page, {
      accept: (route) => answer(route, 409, error('FULFILLMENT_OFFER_EXPIRED')),
    });
    await page.goto(`/offers/${OFFER}`);
    await page.getByTestId('accept').click();
    await expect(page.locator('[data-state="expired"]')).toContainText('This offer has expired');
    await checkAccessibility();
  });

  test('a generic conflict is read again: a withdrawn offer is withdrawn, never claimed as lost', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let reads = 0;
    await mockDetail(page, {
      read: (route) => {
        reads += 1;
        return answer(route, 200, { data: offer(reads === 1 ? 'OFFERED' : 'WITHDRAWN') });
      },
      accept: (route) => answer(route, 409, error('VERSION_CONFLICT')),
    });
    await page.goto(`/offers/${OFFER}`);
    await page.getByTestId('accept').click();
    const withdrawn = page.locator('[data-state="withdrawn"]');
    await expect(withdrawn).toContainText('another technician may have accepted');
    await expect(withdrawn).toContainText('You were not assigned');
    await expect(page.locator('[data-state="lost"]')).toHaveCount(0);
    expect(reads).toBe(2);
  });

  test('a generic conflict whose re-read is ACCEPTED shows the acceptance and its assignment, as the load path does', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let reads = 0;
    await mockDetail(page, {
      read: (route) => {
        reads += 1;
        return answer(route, 200, { data: offer(reads === 1 ? 'OFFERED' : 'ACCEPTED') });
      },
      accept: (route) => answer(route, 409, error('VERSION_CONFLICT')),
    });
    await page.goto(`/offers/${OFFER}`);
    await page.getByTestId('accept').click();
    await expect(page.locator('[data-state="accepted"]')).toBeVisible();
    await expect(page.getByTestId('assignment')).toBeVisible();
    await expect(page.locator('[data-state="closed"]')).toHaveCount(0);
  });

  test('a conflict on an offer the server still shows as open is a conflict, not lost', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    await mockDetail(page, { accept: (route) => answer(route, 409, error('VERSION_CONFLICT')) });
    await page.goto(`/offers/${OFFER}`);
    await page.getByTestId('accept').click();
    await expect(page.locator('[data-state="conflict"]')).toContainText('This offer changed');
    await expect(page.locator('[data-state="lost"]')).toHaveCount(0);
  });

  test('an eligibility refusal says nothing was accepted and shows the support reference', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await mockDetail(page, {
      accept: (route) => answer(route, 422, error('FULFILLMENT_ELIGIBILITY_UNDETERMINED')),
    });
    await page.goto(`/offers/${OFFER}`);
    await page.getByTestId('accept').click();
    const refused = page.locator('[data-state="refused"]');
    await expect(refused).toContainText('Nothing was accepted');
    await expect(refused.getByTestId('support-reference')).not.toBeEmpty();
    expect(await storedIntents(page)).toEqual([]);
    await checkAccessibility();
  });

  test('a booking the server cannot confirm is not told as a problem of the technician', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await mockDetail(page, {
      accept: (route) => answer(route, 422, error('FULFILLMENT_BOOKING_POLICY_UNAVAILABLE')),
    });
    await page.goto(`/offers/${OFFER}`);
    await page.getByTestId('accept').click();
    const refused = page.locator('[data-state="refused"]');
    await expect(refused).toContainText('This job cannot be accepted right now');
    await expect(refused).toContainText('This is not about you or your eligibility.');
    await expect(refused.getByTestId('support-reference')).not.toBeEmpty();
    expect(await storedIntents(page)).toEqual([]);
    await checkAccessibility();
  });

  test('an offer the server will not show is the plain not-available state', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    await mockDetail(page, {
      read: (route) => answer(route, 403, error('FULFILLMENT_ACTOR_NOT_PERMITTED')),
    });
    await page.goto(`/offers/${OFFER}`);
    await expect(page.locator('[data-state="forbidden"]')).toContainText('not available to you');
    await checkAccessibility();
  });

  test('Decline offers no reason and no free text, asks once, sends an empty body with a key, and shows the confirmed decline', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    await mockDetail(page, {
      decline: (route) => answer(route, 200, { data: { offer: offer('DECLINED') } }),
    });
    await page.goto(`/offers/${OFFER}`);
    await page.getByTestId('decline').click();
    const confirm = page.locator('[data-state="confirm_decline"]');
    await expect(confirm).toContainText('Decline this offer?');
    expect(await page.locator('textarea, input, select').count()).toBe(0);
    expect(posts).toEqual([]); // nothing is sent before the confirmation
    await checkAccessibility();
    await page.getByRole('button', { name: 'Keep the offer' }).click();
    await expect(page.getByTestId('accept')).toBeVisible();
    await page.getByTestId('decline').click();
    await page.getByRole('button', { name: 'Confirm decline' }).click();
    await expect(page.locator('[data-state="declined"]')).toContainText(
      'Declined. Fixora confirmed it.',
    );
    expect(posts).toHaveLength(1);
    expect(posts[0]?.path).toBe(`/technician/job-offers/${OFFER}/decline`);
    expect(posts[0]?.body).toBe('{}');
    expect(posts[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(await storedIntents(page)).toEqual([]);
    await checkAccessibility();
  });

  test('phone on its side: a double tap on Decline never answers its question and one on Keep never accepts, wherever the dialog lands; a later tap works', async ({
    browser,
    signInAs,
  }) => {
    const { token } = await signInAs('homeowner');
    const context = await browser.newContext({
      hasTouch: true,
      isMobile: true,
      viewport: { width: 667, height: 375 },
      serviceWorkers: 'block',
    });
    try {
      const page = await context.newPage();
      await page.goto(`${TECHNICIAN_WEB_ORIGIN}/health`);
      await page.evaluate(
        ([key, value]) => {
          sessionStorage.setItem(key, value);
        },
        [FIXTURE_SESSION_KEY, token] as const,
      );
      const posts = recordPosts(page);
      await mockDetail(page, {
        decline: (route) => answer(route, 200, { data: { offer: offer('DECLINED') } }),
      });
      await page.goto(`${TECHNICIAN_WEB_ORIGIN}/offers/${OFFER}`);
      const confirm = page.getByRole('button', { name: 'Confirm decline' });
      // where the answer appears on this window
      await page.getByTestId('decline').tap();
      const box = await confirm.boundingBox();
      if (box === null) throw new Error('the answer has no box');
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.getByRole('button', { name: 'Keep the offer' }).tap();
      await page.waitForTimeout(600);
      // whatever the scroll position, Decline is put exactly there
      await page.getByTestId('decline').evaluate(
        (el, [left, top]) => {
          el.setAttribute(
            'style',
            `position:fixed;z-index:9;left:${String(left - 60)}px;top:${String(top - 22)}px;width:120px;height:44px`,
          );
        },
        [x, y] as const,
      );
      await page.touchscreen.tap(x, y);
      await expect(confirm).toBeVisible();
      await page.touchscreen.tap(x, y);
      await page.touchscreen.tap(x, y);
      await page.waitForTimeout(600);
      await expect(confirm).toBeVisible();
      expect(posts).toEqual([]);
      // the other way round: "Keep the offer" closes the dialog and uncovers Accept
      const keep = page.getByRole('button', { name: 'Keep the offer' });
      const kept = await keep.boundingBox();
      if (kept === null) throw new Error('the keep button has no box');
      const at = { x: kept.x + kept.width / 2, y: kept.y + kept.height / 2 };
      const style = `[data-testid="accept"]{position:fixed!important;z-index:9;left:${String(at.x - 60)}px;top:${String(at.y - 22)}px;width:120px;height:44px}`;
      await page.addStyleTag({ content: style });
      await page.touchscreen.tap(at.x, at.y);
      await expect(page.getByTestId('accept')).toBeVisible();
      await page.touchscreen.tap(at.x, at.y);
      await page.waitForTimeout(600);
      expect(posts).toEqual([]);
      await expect(page.getByTestId('accept')).toBeVisible();
      // read, and meant
      await page.getByTestId('decline').tap();
      await page.waitForTimeout(600);
      await confirm.tap();
      await expect(page.locator('[data-state="declined"]')).toBeVisible();
      expect(posts.map(({ path }) => path)).toEqual([`/technician/job-offers/${OFFER}/decline`]);
    } finally {
      await context.close();
    }
  });

  test('a lost response is NOT final: the same key is retried, then "not confirmed" waits for the person, who checks with the same key', async ({
    page,
    signInAs,
    checkAccessibility,
  }) => {
    await signInAs('homeowner');
    const posts = recordPosts(page);
    let down = true;
    await mockDetail(page, {
      accept: async (route) => {
        if (down) return route.abort('failed');
        return answer(route, 200, accepted());
      },
    });
    await page.goto(`/offers/${OFFER}`);
    await page.getByTestId('accept').click();
    const unconfirmed = page.locator('[data-state="unconfirmed"]');
    await expect(unconfirmed).toContainText('We could not confirm your acceptance');
    await expect(unconfirmed).toContainText('not final');
    await expect(page.getByText('Accepted. Fixora confirmed it.')).toHaveCount(0);
    expect(posts.length).toBeGreaterThanOrEqual(2);
    expect(new Set(posts.map((p) => p.key)).size).toBe(1); // one key on every attempt
    expect(await storedIntents(page)).toHaveLength(1);
    await checkAccessibility();
    down = false;
    await page.getByRole('button', { name: 'Check with Fixora' }).click();
    await expect(page.locator('[data-state="accepted"]')).toBeVisible();
    expect(new Set(posts.map((p) => p.key)).size).toBe(1); // still that one key
    expect(await storedIntents(page)).toEqual([]);
  });

  for (const action of ['accept', 'decline'] as const) {
    test(`an answer to the ${action} that cannot be read is not final: the key stays, and the check reads the offer`, async ({
      page,
      signInAs,
    }) => {
      await signInAs('homeowner');
      const posts = recordPosts(page);
      const done = action === 'accept' ? 'ACCEPTED' : 'DECLINED';
      let applied = false;
      const unreadable = (route: Route) => {
        applied = true;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: CORS,
          body: '<html>a proxy page</html>',
        });
      };
      await mockDetail(page, {
        read: (route) => answer(route, 200, { data: offer(applied ? done : 'OFFERED') }),
        [action]: unreadable,
      });
      await page.goto(`/offers/${OFFER}`);
      await page.getByTestId(action).click();
      if (action === 'decline') await page.getByRole('button', { name: 'Confirm decline' }).click();
      await expect(page.locator('[data-state="unconfirmed"]')).toContainText('not final');
      expect(await storedIntents(page)).toHaveLength(1);
      expect(posts).toHaveLength(1);
      await page.getByRole('button', { name: 'Check with Fixora' }).click();
      await expect(page.locator(`[data-state="${done.toLowerCase()}"]`)).toBeVisible();
      expect(posts).toHaveLength(1);
      expect(await storedIntents(page)).toEqual([]);
    });
  }

  test('another tab was told the acceptance is refused: the check reads the offer again and sends nothing', async ({
    page,
    context,
    signInAs,
  }) => {
    const person = await signInAs('homeowner');
    const posts = recordPosts(page);
    let refused = false;
    const mocks: Mocks = {
      accept: (route) =>
        refused ? answer(route, 422, error('FULFILLMENT_NOT_ELIGIBLE')) : route.abort('failed'),
    };
    await mockDetail(page, mocks);
    await page.goto(`/offers/${OFFER}`);
    await page.getByTestId('accept').click();
    const check = { name: 'Check with Fixora' };
    await expect(page.getByRole('button', check)).toBeVisible();
    const tries = posts.length;

    const other = await context.newPage();
    await other.addInitScript(
      ([key, token]) => {
        sessionStorage.setItem(key, token);
      },
      [FIXTURE_SESSION_KEY, person.token] as const,
    );
    await mockDetail(other, mocks);
    await other.goto(`/offers/${OFFER}`);
    await expect(other.getByRole('button', check)).toBeVisible();
    refused = true;
    await other.getByRole('button', check).click();
    await expect(other.locator('[data-state="refused"]')).toBeVisible();
    expect(await storedIntents(page)).toEqual([]);

    await page.getByRole('button', check).click();
    await expect(page.getByTestId('accept')).toBeVisible();
    await expect(page.locator('[data-state="unconfirmed"]')).toHaveCount(0);
    expect(posts).toHaveLength(tries);
  });

  /** An offer whose acceptance got no answer; every later offer read waits until it is released. */
  async function unanswered(page: Page, assignmentRead?: (route: Route) => Promise<void>) {
    let holding = false;
    const reads: ((state: string) => void)[] = [];
    await mockDetail(page, {
      read: async (route) => {
        if (!holding) return answer(route, 200, { data: offer() });
        const state = await new Promise<string>((resolve) => {
          reads.push(resolve);
        });
        return answer(route, 200, { data: offer(state) });
      },
      accept: (route) => route.abort('failed'),
      ...(assignmentRead === undefined ? {} : { assignment: assignmentRead }),
    });
    await page.goto(`/offers/${OFFER}`);
    await page.getByTestId('accept').click();
    const check = page.getByRole('button', { name: 'Check with Fixora' });
    await expect(check).toBeVisible();
    // opened again, the page holds no copy of its own: the device's store is all there is
    await page.reload();
    await expect(check).toBeVisible();
    holding = true;
    return { reads, check };
  }
  /** The stored response goes, as when another tab settled it. */
  const dropStored = (page: Page) =>
    page.evaluate((key) => {
      localStorage.removeItem(key);
    }, INTENTS_KEY);

  for (const held of ['offer', 'assignment'] as const) {
    test(`checked twice once the stored response is gone: only the newest read is shown (the older one waits for its ${held})`, async ({
      page,
      signInAs,
    }) => {
      await signInAs('homeowner');
      let release = (): void => undefined;
      let asked = 0;
      const { reads, check } = await unanswered(page, async (route) => {
        asked += 1;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return answer(route, 200, { data: assignment() });
      });
      await dropStored(page);
      await check.click();
      await expect.poll(() => reads.length).toBe(1);
      if (held === 'assignment') {
        reads[0]?.('ACCEPTED');
        await expect.poll(() => asked).toBe(1);
      }
      await page.waitForTimeout(600); // past the guard that holds the second half of a double tap
      await check.click();
      await expect.poll(() => reads.length).toBe(2);
      reads[1]?.('WITHDRAWN');
      const newest = page.locator('[data-state="withdrawn"]');
      await expect(newest).toBeVisible();
      if (held === 'assignment') release();
      else reads[0]?.('OFFERED');
      await page.waitForTimeout(500);
      await expect(newest).toBeVisible();
      await expect(page.getByTestId('accept')).toHaveCount(0);
      await expect(page.getByTestId('assignment')).toHaveCount(0);
    });
  }

  /** An unconfirmed acceptance; from `up` on the server takes the response. */
  async function lostAcceptance(page: Page, read?: (route: Route) => Promise<void>) {
    const world = { up: false };
    const posts = recordPosts(page);
    await mockDetail(page, {
      ...(read === undefined ? {} : { read }),
      accept: (route) => (world.up ? answer(route, 200, accepted()) : route.abort('failed')),
    });
    await page.goto(`/offers/${OFFER}`);
    await page.getByTestId('accept').click();
    const check = page.getByRole('button', { name: 'Check with Fixora' });
    await expect(check).toBeVisible();
    const before = posts.length;
    return { world, posts, check, sentSince: () => posts.length - before };
  }

  test('a check that fails can be tapped again and then works', async ({ page, signInAs }) => {
    await signInAs('homeowner');
    let failing = false;
    let failed = 0;
    const { world, posts, check, sentSince } = await lostAcceptance(page, (route) => {
      if (!failing) return answer(route, 200, { data: offer() });
      failed += 1;
      return answer(route, 503, error('DATABASE_UNAVAILABLE'));
    });
    failing = true;
    await check.click();
    await expect.poll(() => failed).toBe(1);
    await expect(page.getByTestId('checking')).toHaveCount(0);
    await expect(page.getByTestId('live-region')).toContainText('could not confirm');
    expect(sentSince()).toBe(0);
    failing = false;
    world.up = true;
    await page.waitForTimeout(600); // past the guard that holds the second half of a double tap
    await check.click();
    await expect(page.getByTestId('assignment')).toBeVisible();
    expect(sentSince()).toBe(1);
    expect(new Set(posts.map((p) => p.key)).size).toBe(1);
  });

  for (const stalled of ['offer', 'person'] as const) {
    test(`the headers of a check's ${stalled} read arrive and its body stalls: the next check works, and the late body changes and sends nothing`, async ({
      page,
      signInAs,
      checkAccessibility,
    }) => {
      await signInAs('homeowner');
      const path =
        stalled === 'offer' ? `/technician/job-offers/${OFFER}` : '/me/organization-memberships';
      // a mocked route cannot hold back a body alone, so the page's own fetch does
      await page.addInitScript((end) => {
        const real = window.fetch.bind(window);
        const held: ((body: string) => void)[] = [];
        const world = window as unknown as { stall: boolean; held: typeof held };
        world.stall = false;
        world.held = held;
        window.fetch = (input, init) => {
          const url = input instanceof Request ? input.url : input.toString();
          if (!world.stall || !url.endsWith(end)) return real(input, init);
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              held.push((text) => {
                controller.enqueue(new TextEncoder().encode(text));
                controller.close();
              });
            },
          });
          return Promise.resolve(
            new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }),
          );
        };
      }, path);
      const { world, posts, check, sentSince } = await lostAcceptance(page);
      const stall = (on: boolean) =>
        page.evaluate((value) => {
          (window as unknown as { stall: boolean }).stall = value;
        }, on);
      const waiting = () =>
        page.evaluate(() => (window as unknown as { held: unknown[] }).held.length);
      await stall(true);
      await check.click();
      await expect.poll(waiting).toBe(1);
      await expect(page.getByTestId('checking')).toContainText('Checking with Fixora');
      await expect(page.getByTestId('live-region')).toHaveText('Checking with Fixora.');
      await expect(check).toBeEnabled();
      await checkAccessibility();
      await page.waitForTimeout(600); // past the guard that holds the second half of a double tap
      expect(sentSince()).toBe(0);
      await stall(false);
      world.up = true;
      await check.click();
      await expect(page.getByTestId('assignment')).toBeVisible();
      expect(sentSince()).toBe(1);
      await page.evaluate(
        (body) => {
          (window as unknown as { held: ((text: string) => void)[] }).held[0]?.(body);
        },
        JSON.stringify(
          stalled === 'offer' ? { data: offer() } : { data: { user_id: USER, memberships: [] } },
        ),
      );
      await page.waitForTimeout(500);
      await expect(page.getByTestId('assignment')).toBeVisible();
      expect(sentSince()).toBe(1);
      expect(new Set(posts.map((p) => p.key)).size).toBe(1);
      expect(await storedIntents(page)).toEqual([]);
    });
  }

  test('two checks both told the offer is open send the response once', async ({
    page,
    signInAs,
  }) => {
    await signInAs('homeowner');
    let holding = false;
    const reads: (() => void)[] = [];
    const { world, check, sentSince } = await lostAcceptance(page, async (route) => {
      if (holding) {
        await new Promise<void>((resolve) => {
          reads.push(resolve);
        });
      }
      return answer(route, 200, { data: offer() });
    });
    holding = true;
    world.up = true;
    await check.click();
    await expect.poll(() => reads.length).toBe(1);
    await page.waitForTimeout(600); // past the guard that holds the second half of a double tap
    await check.click();
    await expect.poll(() => reads.length).toBe(2);
    reads[0]?.();
    await page.waitForTimeout(300);
    expect(sentSince()).toBe(0); // the older one sends nothing
    reads[1]?.();
    await expect(page.getByTestId('assignment')).toBeVisible();
    expect(sentSince()).toBe(1);
  });

  test('the inbox links an open offer to its detail', async ({ page, signInAs }) => {
    await signInAs('homeowner');
    await page.route(`${API_ORIGIN}/api/v1/me/organization-memberships`, (route) =>
      route.request().method() === 'GET'
        ? answer(route, 200, {
            data: {
              user_id: '44444444-4444-4444-8444-444444444444',
              memberships: [
                {
                  organization_membership_id: '55555555-5555-4555-8555-555555555555',
                  organization_id: '33333333-3333-4333-8333-333333333333',
                  started_at: '2026-11-01T00:00:00Z',
                  role_keys: ['opaque'],
                },
              ],
            },
          })
        : route.continue(),
    );
    await page.route(`${API_ORIGIN}/api/v1/contractors/*/technicians/me`, (route) =>
      route.request().method() === 'GET'
        ? answer(route, 200, {
            data: {
              id: 'abcdef12-3333-4333-8333-333333333333',
              contractor_id: '33333333-3333-4333-8333-333333333333',
              status: 'ACTIVE',
              status_changed_at: '2026-11-02T00:00:00Z',
              version: 3,
              service_profile_approved: true,
            },
          })
        : route.continue(),
    );
    await page.route(`${API_ORIGIN}/api/v1/contractors/*`, (route) =>
      route.request().method() === 'GET'
        ? answer(route, 200, { data: { id: 'x', legal_name: 'Acme LLC', version: 1 } })
        : route.continue(),
    );
    await page.route(`${API_ORIGIN}/api/v1/technician/job-offers`, (route) =>
      route.request().method() === 'GET'
        ? answer(route, 200, { data: { offers: [offer()] } })
        : route.continue(),
    );
    await mockDetail(page, {});
    await page.goto('/offers');
    await page.getByTestId('open-offer').click();
    await expect(page).toHaveURL(new RegExp(`/offers/${OFFER}$`));
    await expect(page.getByTestId('accept')).toBeVisible();
  });
});

async function signInContext(context: BrowserContext, token: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`${TECHNICIAN_WEB_ORIGIN}/health`);
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, token] as const,
  );
  return page;
}

/** WCAG 2.2 AA axe rules on a page of a context the spec opened itself. */
async function axe(page: Page): Promise<void> {
  // a client-side navigation re-renders the head: wait for the title, so a scan in that gap does
  // not report `document-title` (a page with no title still fails here)
  await expect(page).toHaveTitle(/\S/);
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(results.violations.map((violation) => violation.id)).toEqual([]);
}

const acceptOf = (offerId: string): string =>
  `${API_ORIGIN}/api/v1/technician/job-offers/${offerId}/accept`;

test.describe
  .serial('FIX-TECH-003 real composition: real Fulfillment routes, authorizer and PostgreSQL', () => {
  test.setTimeout(90_000);

  test.beforeAll(async () => {
    await activateFulfillmentPolicies();
  });

  test('AC-2: a double tap sends one request and creates one assignment', async ({ browser }) => {
    const world = await seedOffers(1);
    const context = await browser.newContext();
    const page = await signInContext(context, world.offers[0]?.technician.token ?? '');
    const posts = recordPosts(page);
    await page.goto(`${TECHNICIAN_WEB_ORIGIN}/offers/${world.offers[0]?.offerId ?? ''}`);
    await expect(page.getByTestId('offer-area')).toHaveText('99701');
    await page.getByTestId('accept').dblclick();
    await expect(page.locator('[data-state="accepted"]')).toContainText('Fixora confirmed it');
    await expect(page.getByTestId('assignment-area')).toHaveText('99701');
    expect(posts).toHaveLength(1);
    const rows = await fulfillmentRows(world.requestId);
    expect(rows.assignments).toBe(1);
    expect(rows.request_state).toBe('ASSIGNED');
    expect(rows.offers.map((o) => o.state)).toEqual(['ACCEPTED']);
    // the technician sees the same offer as accepted on a later visit, with the assignment
    await page.reload();
    await expect(page.locator('[data-state="accepted"]')).toBeVisible();
    expect((await fulfillmentRows(world.requestId)).assignments).toBe(1);
    await context.close();
  });

  test('AC-2: a retry after a lost response returns the prior result and never a second assignment', async ({
    browser,
  }) => {
    const world = await seedOffers(1);
    const offerId = world.offers[0]?.offerId ?? '';
    const context = await browser.newContext();
    const page = await signInContext(context, world.offers[0]?.technician.token ?? '');
    // keys are taken from REQUEST events: the aborted first send has no response, but it has a request
    const sentKeys: (string | undefined)[] = [];
    const replayedAnswers: (string | undefined)[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url() === acceptOf(offerId)) {
        sentKeys.push(request.headers()['idempotency-key']);
      }
    });
    page.on('response', (response) => {
      if (response.request().method() === 'POST' && response.url() === acceptOf(offerId)) {
        replayedAnswers.push(response.headers()['idempotency-replayed']);
      }
    });
    let first = true;
    // the first answer is lost AFTER the server committed it: the request reaches the real API
    await page.route(acceptOf(offerId), async (route) => {
      if (route.request().method() !== 'POST' || !first) return route.continue();
      first = false;
      await route.fetch();
      return route.abort('failed');
    });
    await page.goto(`${TECHNICIAN_WEB_ORIGIN}/offers/${offerId}`);
    await page.getByTestId('accept').click();
    await expect(page.locator('[data-state="accepted"]')).toContainText('Fixora confirmed it');
    expect(sentKeys.length).toBeGreaterThanOrEqual(2); // the lost first send AND the retry
    expect(sentKeys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(sentKeys).size).toBe(1); // the retry used the same key
    expect(replayedAnswers).toContain('true'); // the prior result was returned
    const rows = await fulfillmentRows(world.requestId);
    expect(rows.assignments).toBe(1);
    expect(rows.offers.map((o) => o.state)).toEqual(['ACCEPTED']);
    await context.close();
  });

  test('AC-3: pending survives a reload, sends nothing by itself (FIX-TECH-016 review MAJOR-1); the check resends the stored key and runs once', async ({
    browser,
  }) => {
    const world = await seedOffers(1);
    const offerId = world.offers[0]?.offerId ?? '';
    const context = await browser.newContext();
    const page = await signInContext(context, world.offers[0]?.technician.token ?? '');
    const posts = recordPosts(page);
    // every attempt fails before it reaches the server: nothing is committed
    await page.route(acceptOf(offerId), (route) =>
      route.request().method() === 'POST' ? route.abort('failed') : route.continue(),
    );
    await page.goto(`${TECHNICIAN_WEB_ORIGIN}/offers/${offerId}`);
    await page.getByTestId('accept').click();
    await expect(page.locator('[data-state="unconfirmed"]')).toContainText('not final');
    const stored = (await storedIntents(page)) as { idempotencyKey: string }[];
    expect(stored).toHaveLength(1);
    // the server-confirmed state is the truth: nothing was accepted
    let rows = await fulfillmentRows(world.requestId);
    expect(rows.assignments).toBe(0);
    expect(rows.offers.map((o) => o.state)).toEqual(['OFFERED']);

    // reload with the network back: the stored response is "not confirmed" and NOT sent by itself
    await page.unroute(acceptOf(offerId));
    const before = posts.length;
    await page.reload();
    await expect(page.locator('[data-state="unconfirmed"]')).toContainText('not final');
    await page.waitForTimeout(1_000); // a send on opening would have gone out by now
    expect(posts.slice(before)).toEqual([]);
    expect((await fulfillmentRows(world.requestId)).assignments).toBe(0);
    // the person checks: the offer is read again, still open, so the SAME key is sent once
    await page.getByRole('button', { name: 'Check with Fixora' }).click();
    await expect(page.locator('[data-state="accepted"]')).toContainText('Fixora confirmed it');
    expect(posts.slice(before).map((p) => p.key)).toEqual([stored[0]?.idempotencyKey]);
    expect(await storedIntents(page)).toEqual([]);
    rows = await fulfillmentRows(world.requestId);
    expect(rows.assignments).toBe(1);
    await context.close();
  });

  test('AC-3: pending survives a reload; the request that DID commit is confirmed by the read, nothing sent again, one assignment', async ({
    browser,
  }) => {
    const world = await seedOffers(1);
    const offerId = world.offers[0]?.offerId ?? '';
    const context = await browser.newContext();
    const page = await signInContext(context, world.offers[0]?.technician.token ?? '');
    const posts = recordPosts(page);
    // every answer is lost after the server committed the first
    await page.route(acceptOf(offerId), async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await route.fetch();
      return route.abort('failed');
    });
    await page.goto(`${TECHNICIAN_WEB_ORIGIN}/offers/${offerId}`);
    await page.getByTestId('accept').click();
    await expect(page.locator('[data-state="unconfirmed"]')).toContainText('not final');
    await expect(page.getByText('Accepted. Fixora confirmed it.')).toHaveCount(0);
    expect((await fulfillmentRows(world.requestId)).assignments).toBe(1); // the server has it
    await page.unroute(acceptOf(offerId));
    const before = posts.length;
    await page.reload();
    await expect(page.locator('[data-state="accepted"]')).toContainText('Fixora confirmed it');
    await expect(page.getByTestId('assignment-area')).toHaveText('99701');
    expect(posts.slice(before)).toEqual([]);
    expect(await storedIntents(page)).toEqual([]);
    expect((await fulfillmentRows(world.requestId)).assignments).toBe(1);
    await context.close();
  });

  test('AC-4: two browsers accept the same request at once; exactly one wins and the other sees the lost-race state', async ({
    browser,
  }) => {
    const world = await seedOffers(2);
    const [a, b] = world.offers;
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    const pageA = await signInContext(contextA, a?.technician.token ?? '');
    const pageB = await signInContext(contextB, b?.technician.token ?? '');
    await pageA.goto(`${TECHNICIAN_WEB_ORIGIN}/offers/${a?.offerId ?? ''}`);
    await pageB.goto(`${TECHNICIAN_WEB_ORIGIN}/offers/${b?.offerId ?? ''}`);
    await expect(pageA.getByTestId('accept')).toBeVisible();
    await expect(pageB.getByTestId('accept')).toBeVisible();
    await Promise.all([pageA.getByTestId('accept').click(), pageB.getByTestId('accept').click()]);
    const won = (page: Page) => page.locator('[data-state="accepted"]');
    // the loser is told by one of two specific paths: the server code OFFER_ALREADY_ACCEPTED ("lost"),
    // or a 409 whose re-read shows WITHDRAWN ("withdrawn", which claims no winner)
    const lost = (page: Page) => page.locator('[data-state="lost"]');
    const withdrawn = (page: Page) => page.locator('[data-state="withdrawn"]');
    const beaten = (page: Page) => lost(page).or(withdrawn(page));
    await expect(won(pageA).or(beaten(pageA))).toBeVisible();
    await expect(won(pageB).or(beaten(pageB))).toBeVisible();
    const winners = [await won(pageA).count(), await won(pageB).count()];
    const losers = [await beaten(pageA).count(), await beaten(pageB).count()];
    expect(winners.reduce((x, y) => x + y, 0)).toBe(1);
    expect(losers.reduce((x, y) => x + y, 0)).toBe(1);
    const rows = await fulfillmentRows(world.requestId);
    expect(rows.assignments).toBe(1);
    expect(rows.offers.map((o) => o.state).sort()).toEqual(['ACCEPTED', 'WITHDRAWN']);
    expect(rows.request_state).toBe('ASSIGNED');
    // the loser keeps no pending intent and is never shown as accepted
    const loserPage = winners[0] === 1 ? pageB : pageA;
    expect(await storedIntents(loserPage)).toEqual([]);
    await expect(loserPage.getByText('Accepted. Fixora confirmed it.')).toHaveCount(0);
    if ((await lost(loserPage).count()) === 1) {
      await expect(lost(loserPage)).toContainText('Another technician accepted first');
    } else {
      await expect(withdrawn(loserPage)).toContainText('You were not assigned');
    }
    await axe(loserPage);
    // reloading the loser's page tells the truth from the server: the offer reads WITHDRAWN, and
    // the page claims no winner
    await loserPage.reload();
    await expect(withdrawn(loserPage)).toBeVisible();
    await expect(lost(loserPage)).toHaveCount(0);
    await contextA.close();
    await contextB.close();
  });

  test('a real decline: confirmed by the server, no assignment, and the request stays open', async ({
    browser,
  }) => {
    const world = await seedOffers(1);
    const offerId = world.offers[0]?.offerId ?? '';
    const context = await browser.newContext();
    const page = await signInContext(context, world.offers[0]?.technician.token ?? '');
    const posts = recordPosts(page);
    await page.goto(`${TECHNICIAN_WEB_ORIGIN}/offers/${offerId}`);
    await page.getByTestId('decline').click();
    await page.getByRole('button', { name: 'Confirm decline' }).click();
    await expect(page.locator('[data-state="declined"]')).toContainText('Fixora confirmed it');
    expect(posts.map((p) => p.body)).toEqual(['{}']);
    const rows = await fulfillmentRows(world.requestId);
    expect(rows.assignments).toBe(0);
    expect(rows.offers.map((o) => o.state)).toEqual(['DECLINED']);
    expect(rows.request_state).toBe('OFFERING');
    await page.reload();
    await expect(page.locator('[data-state="closed"]')).toContainText('Declined');
    await context.close();
  });

  test('a real expiry: the server refuses an acceptance after the instant and the page says expired', async ({
    browser,
  }) => {
    const seededAfter = Date.now();
    const pastInstant = seededAfter + 4500;
    const world = await seedOffers(1, { expiresInSeconds: 3 });
    const offerId = world.offers[0]?.offerId ?? '';
    const context = await browser.newContext();
    const page = await signInContext(context, world.offers[0]?.technician.token ?? '');
    await page.goto(`${TECHNICIAN_WEB_ORIGIN}/offers/${offerId}`);
    await expect(page.getByTestId('accept')).toBeVisible();
    // Wait (not a fixed sleep) until the server's instant has passed: seeding happened after t0, so
    // t0 + 3 s is a lower bound of the instant and t0 + 4.5 s is safely past it.
    const expired = page.locator('[data-state="expired"]');
    const accept = page.getByTestId('accept');
    if (await accept.isVisible()) {
      await expect.poll(() => Date.now() >= pastInstant, { timeout: 30_000 }).toBe(true);
      await accept.click();
      await expect(expired).toContainText('This offer has expired');
    } else {
      // a slow page load: the offer was already past its instant on arrival, so the page offers no
      // action at all (fail safe); the refusal path is then covered by the other expiry tests
      await expect(page.getByTestId('not-open')).toBeVisible();
    }
    const rows = await fulfillmentRows(world.requestId);
    expect(rows.assignments).toBe(0);
    expect(await storedIntents(page)).toEqual([]);
    await context.close();
  });

  test("another technician's offer is refused by the server and nothing of it is shown", async ({
    browser,
  }) => {
    const world = await seedOffers(2);
    const [a, b] = world.offers;
    const context = await browser.newContext();
    const page = await signInContext(context, b?.technician.token ?? '');
    await page.goto(`${TECHNICIAN_WEB_ORIGIN}/offers/${a?.offerId ?? ''}`);
    await expect(page.locator('[data-state="forbidden"]')).toContainText('not available to you');
    expect(await page.locator('main').innerText()).not.toContain('99701');
    await context.close();
  });
});

test.describe('G-CMD-RETRY-PERSON-1: a send is never retried under another person (FIX-TECH-CMD-RETRY-PERSON)', () => {
  test('the accept answers 503 with a wait, then A signs out and B signs in during it: exactly ONE accept POST, no page error, nothing of A kept', async ({
    page,
    signInAs,
  }) => {
    const errors = pageErrors(page);
    await signInAs('homeowner');
    const posts = recordPosts(page);
    await mockDetail(page, {
      accept: (route) => unavailableWithWait(route, TECHNICIAN_WEB_ORIGIN),
    });
    await page.goto(`/offers/${OFFER}`);
    await page.getByTestId('accept').click();
    await expect.poll(() => posts.length).toBe(1);
    const startedAt = Date.now();
    await signOutThenSignInB(page);
    await pastTheWait(page, startedAt);
    expect(posts.filter((p) => p.path.endsWith('/accept'))).toHaveLength(1);
    expect(errors).toEqual([]);
    expect(await storedIntents(page)).toBeNull();
    await expect(page.locator('[data-state="unconfirmed"]')).toHaveCount(0);
    await expect(page.locator('[data-state="accepted"]')).toHaveCount(0);
  });
});
