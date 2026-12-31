import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  CONTRACTOR_ORIGIN,
  checkMockedAnswer,
  expect,
  mintPrincipal,
  takeContractViolations,
  test,
} from '../harness/index.js';

/**
 * FIX-CON-013 Part 3 step d: every state of the Contractor app's notifications at phone width, on
 * answers that the E2E control server holds to the published contract. The real server is
 * `con-013-notifications.spec.ts`.
 */
test.use({
  baseURL: CONTRACTOR_ORIGIN,
  timezoneId: 'UTC',
  viewport: { width: 360, height: 740 },
});

const CORS = {
  'access-control-allow-origin': CONTRACTOR_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id',
};
const ORG = '33333333-3333-4333-8333-333333333333';
const OTHER_ORG = '44444444-4444-4444-8444-444444444444';
const USER = '55555555-5555-4555-8555-555555555555';
const READ_AT = '2026-12-02T09:00:00.000Z';

test.afterEach(() => {
  expect(takeContractViolations()).toEqual([]);
});

const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
interface Notice {
  readonly id: string;
  readonly read_at: string | null;
  readonly version: number;
  readonly [key: string]: unknown;
}
const setup = (n: number, over: Record<string, unknown> = {}): Notice => ({
  id: id(n),
  notification_type: 'PAYEE_SETUP_REQUESTED',
  message_class: 'TRANSACTIONAL',
  topic: 'account_notices',
  related_record: { type: 'ORGANIZATION', id: ORG },
  subject: `Payment setup ${String(n)}`,
  body: 'Somebody asked to start or continue the payment setup of your company.\nIf you did not expect this, contact Fixora.',
  created_at: '2026-12-01T12:59:00.000Z',
  delivered_at: '2026-12-01T13:00:00.000Z',
  read_at: null,
  version: 3,
  ...over,
});
/** A notice of the same person as a homeowner. */
const visit = (n: number, over: Record<string, unknown> = {}): Notice =>
  setup(n, {
    notification_type: 'APPOINTMENT_SCHEDULED',
    topic: 'service_updates',
    related_record: { type: 'APPOINTMENT', id: ORG },
    subject: 'Your visit is booked',
    body: 'A technician comes to your home.',
    ...over,
  });

async function answer(route: Route, status: number, body: unknown): Promise<void> {
  await checkMockedAnswer(route.request(), status, body, []);
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}
const failure = (code: string) => ({
  error: { code, message: 'x', retryable: false, details: {} },
});
const list = (notifications: readonly Notice[], next_after: string | null = null) => ({
  data: { notifications, next_after },
});
const marked = (notice: Notice) => ({
  data: { notification: { id: notice.id, read_at: READ_AT, version: notice.version + 1 } },
});

interface Server {
  readonly role?: string;
  readonly onList: (route: Route, after: string | null) => Promise<void>;
  readonly onRead?: (route: Route, noticeId: string, count: number) => Promise<void>;
  readonly unread?: () => number | undefined;
}
async function open(page: Page, server: Server) {
  const seen = { lists: 0, counts: 0, reads: [] as { id: string; version: number; key: string }[] };
  await page.route(`${API_ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.continue();
    const url = new URL(request.url());
    const path = url.pathname.replace('/api/v1', '');
    if (path === '/me/organization-memberships') {
      return answer(route, 200, {
        data: {
          user_id: USER,
          memberships: [
            {
              organization_membership_id: '77777777-7777-4777-8777-777777777777',
              organization_id: ORG,
              started_at: '2026-11-01T00:00:00.000Z',
              role_keys: [server.role ?? 'contractor_admin'],
            },
          ],
        },
      });
    }
    if (path === `/contractors/${ORG}`) {
      return answer(route, 200, { data: { id: ORG, legal_name: 'Acme Plumbing LLC', version: 1 } });
    }
    if (path === '/notifications/unread-count') {
      seen.counts += 1;
      const unread_count = server.unread === undefined ? 0 : server.unread();
      return unread_count === undefined
        ? answer(route, 503, failure('DATABASE_UNAVAILABLE'))
        : answer(route, 200, { data: { unread_count } });
    }
    if (path === '/notifications') {
      seen.lists += 1;
      return server.onList(route, url.searchParams.get('after'));
    }
    const read = /^\/notifications\/([0-9a-f-]+)\/read$/.exec(path);
    if (read !== null && server.onRead !== undefined) {
      const body = request.postDataJSON() as { expected_version: number };
      seen.reads.push({
        id: read[1] ?? '',
        version: body.expected_version,
        key: request.headers()['idempotency-key'] ?? '',
      });
      return server.onRead(route, read[1] ?? '', seen.reads.length);
    }
    return answer(route, 404, failure('NOT_FOUND'));
  });
  const principal = await mintPrincipal('homeowner');
  await page.goto('/sign-in');
  await page.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/dashboard$/);
  await expect(page.getByTestId('organization-name')).toBeVisible();
  return seen;
}
const cards = (page: Page) => page.getByTestId('notification');
const markButton = (page: Page, n: number) =>
  page.getByRole('button', { name: `Mark as read: Payment setup ${String(n)}` });
async function fitsPhone(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(360);
}

test("AC: a phone: the closed menu counts the unread notices; the company's notice leads to the payouts page, and can be marked as read", async ({
  page,
  checkAccessibility,
}) => {
  let unread = 2;
  const first = setup(1);
  const seen = await open(page, {
    unread: () => unread,
    onList: (route) => answer(route, 200, list([first, setup(2)])),
    onRead: (route) => {
      unread = 1;
      return answer(route, 200, marked(first));
    },
  });
  await page.getByRole('button', { name: 'Menu, 2 unread notifications' }).click();
  await checkAccessibility();
  await fitsPhone(page);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Notifications, 2 unread' })
    .click();
  await expect(page).toHaveURL(/\/notifications$/);
  await expect(cards(page)).toHaveCount(2);
  await expect(cards(page).first()).toContainText('Unread');
  await expect(cards(page).first()).toContainText('Sent Dec 1, 2026, 1:00 PM UTC');
  await expect(cards(page).first()).not.toContainText('This is not about');
  await checkAccessibility();
  await fitsPhone(page);

  await markButton(page, 1).click();
  await expect(cards(page).first().getByText('Marked as read.')).toBeFocused();
  await expect(cards(page).first()).toHaveAttribute('data-read', 'true');
  await expect(cards(page).nth(1)).toHaveAttribute('data-read', 'false');
  await expect(page.getByRole('button', { name: 'Menu, 1 unread notification' })).toBeVisible();
  expect(seen.reads).toEqual([{ id: id(1), version: 3, key: expect.stringMatching(/\S/) }]);
  await checkAccessibility();

  await cards(page).first().getByRole('link', { name: 'Open your payment setup' }).click();
  await expect(page).toHaveURL(/\/payouts$/);
});

test('AC: a notice of the same person as a homeowner, or of another company, is text without a link', async ({
  page,
}) => {
  const others = [
    visit(1),
    setup(2, { related_record: { type: 'ORGANIZATION', id: OTHER_ORG } }),
    setup(3, { related_record: null, subject: null }),
  ];
  await open(page, { onList: (route) => answer(route, 200, list(others)) });
  await page.goto('/notifications');
  await expect(cards(page)).toHaveCount(3);
  await expect(page.getByRole('heading', { name: 'Your visit is booked' })).toBeVisible();
  for (const card of await cards(page).all()) {
    await expect(card).toContainText('This is not about the company you see in this app.');
    await expect(card.getByRole('link')).toHaveCount(0);
    await expect(card.getByRole('button', { name: /^Mark as read/ })).toBeVisible();
  }
});

test('AC: nothing yet: the page says so; the menu shows no number', async ({
  page,
  checkAccessibility,
}) => {
  await open(page, { onList: (route) => answer(route, 200, list([])) });
  await page.goto('/notifications');
  await expect(page.getByRole('heading', { name: 'No notifications yet' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Menu', exact: true })).toBeVisible();
  await checkAccessibility();
  await fitsPhone(page);
});

test('AC: while the list is read the page says so; a failed read claims nothing and can be tried again', async ({
  page,
  checkAccessibility,
}) => {
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let failing = true;
  await open(page, {
    unread: () => undefined,
    onList: async (route) => {
      await held;
      await (failing
        ? answer(route, 503, failure('DATABASE_UNAVAILABLE'))
        : answer(route, 200, list([setup(1)])));
    },
  });
  await page.goto('/notifications');
  await expect(page.locator('main [data-state="loading"]')).toBeVisible();
  release();
  await expect(page.locator('main [data-state="unavailable"]')).toBeVisible();
  await expect(page.getByText('No notifications yet')).toHaveCount(0);
  // the count could not be read either: no number, and never a zero
  await expect(page.getByRole('button', { name: 'Menu', exact: true })).toBeVisible();
  await checkAccessibility();
  await fitsPhone(page);
  failing = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(cards(page)).toHaveCount(1);
});

test('AC: older notices come on request, under the ones already read, and the focus goes with them', async ({
  page,
}) => {
  let failing = true;
  const seen = await open(page, {
    onList: (route, after) =>
      after === null
        ? answer(route, 200, list([setup(1)], id(1)))
        : failing
          ? answer(route, 503, failure('DATABASE_UNAVAILABLE'))
          : answer(route, 200, list([setup(2)])),
  });
  await page.goto('/notifications');
  await expect(cards(page)).toHaveCount(1);
  expect(seen.lists).toBe(1);
  await page.getByRole('button', { name: 'Show older notifications' }).click();
  await expect(page.locator('main [data-state="unavailable"]')).toBeVisible();
  await expect(cards(page)).toHaveCount(1);
  failing = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(cards(page)).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Show older notifications' })).toHaveCount(0);
  await expect(page.getByRole('list', { name: 'Older notifications' })).toBeVisible();
});

test('AC: it was read in another app meanwhile: nothing is claimed, and the list is read again', async ({
  page,
  checkAccessibility,
}) => {
  const seen = await open(page, {
    onList: (route) =>
      answer(
        route,
        200,
        list([seen.reads.length === 0 ? setup(1) : setup(1, { read_at: READ_AT, version: 4 })]),
      ),
    onRead: (route) => answer(route, 409, failure('VERSION_CONFLICT')),
  });
  await page.goto('/notifications');
  await markButton(page, 1).click();
  await expect(page.getByTestId('notification-conflict')).toBeFocused();
  await expect(cards(page).first()).toHaveAttribute('data-read', 'true');
  await expect(page.getByText('Marked as read.')).toHaveCount(0);
  expect(seen.reads).toHaveLength(1);
  await checkAccessibility();
});

test('AC: two quick presses send one request; after a failure it stays unread, and the same press goes out again', async ({
  page,
}) => {
  const seen = await open(page, {
    onList: (route) => answer(route, 200, list([setup(1), setup(2)])),
    onRead: (route, _id, count) =>
      count === 1
        ? answer(route, 403, failure('AUTH_FORBIDDEN'))
        : answer(route, 200, marked(setup(1))),
  });
  await page.goto('/notifications');
  await markButton(page, 1).evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await expect(cards(page).first().getByText('You cannot make this change')).toBeVisible();
  await expect(cards(page).nth(1).getByRole('alert')).toHaveCount(0);
  await expect(cards(page).first()).toHaveAttribute('data-read', 'false');
  expect(seen.reads).toHaveLength(1);
  await markButton(page, 1).click();
  await expect(cards(page).first()).toHaveAttribute('data-read', 'true');
  expect(seen.reads).toHaveLength(2);
  expect(seen.reads[1]?.key).toBe(seen.reads[0]?.key);
});

test('AC: a technician of the company has no entry and no number, is refused the page, and nothing is asked', async ({
  page,
}) => {
  const seen = await open(page, {
    role: 'technician',
    unread: () => 5,
    onList: (route) => answer(route, 200, list([setup(1)])),
  });
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await expect(
    page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /Notifications/ }),
  ).toHaveCount(0);
  await page.goto('/notifications');
  await expect(page.locator('main [data-state="forbidden"]')).toBeVisible();
  await expect(cards(page)).toHaveCount(0);
  expect([seen.lists, seen.counts]).toEqual([0, 0]);
});
