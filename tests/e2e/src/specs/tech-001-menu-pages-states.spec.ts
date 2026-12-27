import type { Page, Request, Route } from '@playwright/test';

import {
  API_ORIGIN,
  TECHNICIAN_WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  takeContractViolations,
  test,
} from '../harness/index.js';
import { PHONE } from '../harness/a11y-baseline.js';

/**
 * What every technician page carries in its frame, and the two pages opened from it: the numbers in
 * the menu, the line about the connection, the person's notices and the short tour. The states here
 * (unread notices, several pages, a refusal, a visit that leaves the schedule) cannot be asked of the
 * real server on demand, so the API origin is MOCKED; every 2xx body is held to the published
 * contract. The empty notices page and the tour run unmocked in `tech-019-a11y-baseline.spec.ts`.
 */
const CORS = {
  'access-control-allow-origin': TECHNICIAN_WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id, idempotency-replayed',
};
const id = (n: number): string => `0b0b0b0b-0000-4000-8000-${String(n).padStart(12, '0')}`;
const notice = (n: number, subject: string | null, readAt: string | null = null) => ({
  id: id(n),
  notification_type: 'WORK_COMPLETED',
  message_class: 'TRANSACTIONAL',
  topic: null,
  related_record: null,
  subject,
  body: `Words of notice ${String(n)}.`,
  created_at: '2030-01-04T15:00:00Z',
  delivered_at: '2030-01-04T15:00:00Z',
  read_at: readAt,
  version: 1,
});
type Answer = readonly [number, unknown];
type Handler = (request: Request) => Answer;
const refusal = (code: string): unknown => ({
  error: { code, message: 'x', retryable: false, details: {} },
});
const meta = { request_id: 'r', correlation_id: 'c' };

/** Answers what `world` names; everything else is refused, as an API that is down would. */
async function mock(page: Page, world: Readonly<Record<string, Handler>>): Promise<string[]> {
  const seen: string[] = [];
  await page.route(`${API_ORIGIN}/api/v1/**`, async (route: Route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.continue();
    const url = new URL(request.url());
    const key = `${request.method()} ${url.pathname.replace('/api/v1', '')}`;
    seen.push(key + url.search);
    const [status, body] = world[key]?.(request) ?? [500, refusal('INTERNAL_UNEXPECTED')];
    await checkMockedAnswer(request, status, body);
    return route.fulfill({
      status,
      contentType: 'application/json',
      headers: { ...CORS, 'x-correlation-id': request.headers()['x-correlation-id'] ?? 'c' },
      body: JSON.stringify(body),
    });
  });
  return seen;
}

test.afterEach(() => {
  expect(takeContractViolations()).toEqual([]);
});

/** Three notices on two pages, two of them unread; marking one is remembered. */
function inbox(refuse: ReadonlySet<string> = new Set()) {
  const read = new Set<string>();
  const now = (n: number, subject: string | null) =>
    notice(n, subject, read.has(id(n)) ? '2030-01-05T15:00:00Z' : null);
  const mark =
    (n: number): Handler =>
    () => {
      if (refuse.has(id(n))) return [500, refusal('INTERNAL_UNEXPECTED')];
      read.add(id(n));
      return [
        200,
        {
          data: { notification: { id: id(n), read_at: '2030-01-05T15:00:00Z', version: 2 } },
          meta,
        },
      ];
    };
  const world: Record<string, Handler> = {
    'GET /notifications/unread-count': () => [200, { data: { unread_count: 2 - read.size }, meta }],
    'GET /notifications': (request) =>
      new URL(request.url()).searchParams.get('after') === null
        ? [
            200,
            {
              data: {
                notifications: [now(1, 'Account update'), now(2, null)],
                next_after: id(2),
              },
              meta,
            },
          ]
        : [
            200,
            {
              data: {
                notifications: [notice(3, 'An older one', '2030-01-04T16:00:00Z')],
                next_after: null,
              },
              meta,
            },
          ],
    [`POST /notifications/${id(1)}/read`]: mark(1),
    [`POST /notifications/${id(2)}/read`]: mark(2),
  };
  return world;
}

test('signed out, /notifications leads to sign-in and calls no API', async ({ page }) => {
  const seen = await mock(page, {});
  await page.goto('/notifications');
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(seen).toEqual([]);
});

test('notices: the unread ones are named, one is marked read, and the menu number follows', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  await page.setViewportSize(PHONE);
  const seen = await mock(page, inbox());
  await page.goto('/notifications');
  await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '2 unread' })).toBeVisible();
  // a notice without a subject has a name of its own
  await expect(page.getByRole('heading', { name: 'Notice', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Notifications 2 unread' })).toBeVisible();
  await checkAccessibility();
  await page.getByTestId('notice-read').first().click();
  await expect(page.getByTestId('notices-told')).toHaveText('Marked as read.');
  await expect(page.getByTestId('notice').first()).toHaveAttribute('data-read', 'true');
  await expect(page.getByRole('link', { name: 'Notifications 1 unread' })).toBeVisible();
  expect(seen.filter((call) => call.startsWith('POST'))).toEqual([
    `POST /notifications/${id(1)}/read`,
  ]);
});

test('notices: all at once, then the older page', async ({ page, signInAs }) => {
  await signInAs('homeowner');
  await mock(page, inbox());
  await page.goto('/notifications');
  await page.getByTestId('notices-read-all').click();
  await expect(page.getByTestId('notices-told')).toHaveText('All of them are marked as read.');
  await expect(page.getByRole('heading', { name: 'All read' })).toBeVisible();
  // nothing unread: the link has its plain name again
  await expect(page.getByRole('link', { name: 'Notifications', exact: true })).toBeVisible();
  await page.getByTestId('notices-older').click();
  await expect(page.getByRole('heading', { name: 'An older one' })).toBeVisible();
  await expect(page.getByTestId('notices-older')).toHaveCount(0);
});

test('notices: a refused mark is said and the notice stays unread', async ({ page, signInAs }) => {
  await signInAs('homeowner');
  await mock(page, inbox(new Set([id(2)])));
  await page.goto('/notifications');
  await page.getByTestId('notices-read-all').click();
  await expect(page.getByTestId('notices-told')).toHaveText(
    'Some could not be marked as read. Try again.',
  );
  await expect(page.getByTestId('notice').nth(0)).toHaveAttribute('data-read', 'true');
  await expect(page.getByTestId('notice').nth(1)).toHaveAttribute('data-read', 'false');
});

test('notices: a failed read is an error with a way to try again, and no number', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const world: Record<string, Handler> = {};
  await mock(page, world);
  await page.goto('/notifications');
  const again = page.locator('main').getByRole('button', { name: 'Try again' });
  await expect(again).toBeVisible();
  await expect(page.getByTestId('notices-empty')).toHaveCount(0);
  await expect(page.locator('.nav-count')).toHaveCount(0);
  Object.assign(world, inbox());
  await again.click();
  await expect(page.getByTestId('notice')).toHaveCount(2);
});

test('the line about the connection comes and goes with it', async ({ page, signInAs }) => {
  await signInAs('homeowner');
  await mock(page, inbox());
  await page.goto('/notifications');
  await expect(page.getByTestId('notice')).toHaveCount(2);
  const line = page.getByTestId('line-banner');
  await expect(line).toHaveText('');
  await page.context().setOffline(true);
  await expect(line).toContainText('No connection. This page may be out of date.');
  // what was read stays on the page
  await expect(page.getByTestId('notice')).toHaveCount(2);
  await page.context().setOffline(false);
  await expect(line).toHaveText('');
});

test('a visit that moves is named on the schedule until the person has seen it', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  await page.setViewportSize(PHONE);
  let moved = false;
  const at = (days: number, hour: number): string => {
    const when = new Date(Date.now() + days * 86_400_000);
    when.setUTCHours(hour, 0, 0, 0);
    return when.toISOString();
  };
  const visit = (n: number, days: number) => ({
    id: id(n),
    service_request_id: id(90),
    state: 'CONFIRMED',
    window_starts_at: at(days, 15),
    window_ends_at: at(days, 17),
    version: 1,
    allowed_actions: [],
  });
  await mock(page, {
    'GET /technician/appointments': () => [
      200,
      { data: { appointments: [moved ? visit(8, 3) : visit(7, 2)], next_after: null }, meta },
    ],
    'GET /technician/assignments': () => [
      200,
      { data: { assignments: [], next_after: null }, meta },
    ],
  });
  await page.goto('/schedule');
  await expect(page.getByTestId('open-appointment')).toBeVisible();
  await expect(page.getByTestId('left-visits')).toHaveText('');
  moved = true;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByTestId('left-visits')).toContainText('A visit was moved');
  await checkAccessibility();
  await page.getByRole('button', { name: 'Got it' }).click();
  await expect(page.getByTestId('left-visits')).toHaveText('');
});

test('the tour opens from its link only, moves both ways and leads back', async ({
  page,
  checkAccessibility,
}) => {
  await page.setViewportSize(PHONE);
  await page.goto('/');
  await expect(page.getByTestId('tour')).toHaveCount(0); // never by itself
  await page.getByRole('link', { name: 'See how it works' }).click();
  await expect(page).toHaveURL(/\/welcome$/);
  await expect(page.getByTestId('tour')).toHaveAttribute('data-page', '1');
  await checkAccessibility();
  await page.getByTestId('tour-next').click();
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await page.getByTestId('tour-back').click();
  await expect(page.getByTestId('tour')).toHaveAttribute('data-page', '1');
  await page.getByTestId('tour-next').click();
  await page.getByTestId('tour-next').click();
  await expect(page.getByTestId('tour-skip')).toHaveCount(0);
  await page.getByTestId('tour-done').click();
  await expect(page).toHaveURL(/\/$/);
});
