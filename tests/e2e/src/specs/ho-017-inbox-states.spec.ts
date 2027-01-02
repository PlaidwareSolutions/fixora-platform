import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  WEB_ORIGIN,
  checkMockedAnswer,
  expect,
  servesMalformedOnPurpose,
  takeContractViolations,
  test,
} from '../harness/index.js';

/**
 * FIX-HO-017 Part 1 against a STUBBED API origin, for the states the real composition cannot reach
 * cheaply (a conflict, a refusal, a lost send, an unreadable body, markup in a template, paging, a
 * failed count). Every 2xx body is held to the published contract by the control server (FIX-FUL-007
 * review m4), except the one test that serves a malformed body on purpose. The unmocked journey is
 * `ho-017-inbox-live.spec.ts`.
 */
test.describe.configure({ timeout: 60_000 });
test.use({ timezoneId: 'UTC' });

const N1 = '11111111-1111-4111-8111-111111111111';
const N2 = '22222222-2222-4222-8222-222222222222';
const N3 = '33333333-3333-4333-8333-333333333333';
const WO = '44444444-4444-4444-8444-444444444444';
const REQ = '55555555-5555-4555-8555-555555555555';
const AT = '2030-03-01T15:30:00.000Z';
const CORS = {
  'access-control-allow-origin': WEB_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id,idempotency-replayed',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};

test.afterEach(() => {
  expect(takeContractViolations()).toEqual([]);
});

async function answer(route: Route, status: number, body: unknown): Promise<void> {
  if (route.request().method() === 'OPTIONS') {
    await route.fulfill({ status: 204, headers: CORS });
    return;
  }
  await checkMockedAnswer(route.request(), status, body);
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { ...CORS, 'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c' },
    body: JSON.stringify(body),
  });
}

const failure = (status: number, code: string) => ({
  error: { code, message: 'x', retryable: status >= 500, details: {} },
});

interface Notice {
  id: string;
  subject: string | null;
  body: string;
  read_at: string | null;
  version: number;
  related_record: { type: string; id: string } | null;
}
const notice = (id: string, over: Partial<Notice> = {}): Notice => ({
  id,
  subject: `Subject ${id.slice(0, 4)}`,
  body: 'You have an update in Fixora.',
  read_at: null,
  version: 2,
  related_record: { type: 'WORK_ORDER', id: WO },
  ...over,
});
const wire = (n: Notice) => ({
  id: n.id,
  notification_type: 'WORK_COMPLETED',
  message_class: 'TRANSACTIONAL',
  topic: 'service_updates',
  related_record: n.related_record,
  subject: n.subject,
  body: n.body,
  created_at: AT,
  delivered_at: AT,
  read_at: n.read_at,
  version: n.version,
});

interface Stub {
  /** Page one, then the page after each id. */
  pages: Record<string, { items: Notice[]; next: string | null }>;
  count: number | 'fail';
  list: { status: number; code: string } | undefined;
  /** What the next mark-read answers: 200, a status and code, or `abort` (no answer). */
  read: { status: number; code?: string } | 'abort';
  readonly sent: { path: string; key: string | undefined; body: unknown }[];
  readonly lists: (string | null)[];
  /** While set, reading the list waits for it. */
  hold?: Promise<void>;
}

async function install(page: Page, over: Partial<Stub> = {}): Promise<Stub> {
  const stub: Stub = {
    pages: { first: { items: [notice(N1), notice(N2)], next: null } },
    count: 2,
    list: undefined,
    read: { status: 200 },
    sent: [],
    lists: [],
    ...over,
  };
  await page.route(new RegExp(`^${API_ORIGIN}/api/v1/notifications(\\?.*)?$`), async (route) => {
    const after = new URL(route.request().url()).searchParams.get('after');
    if (route.request().method() !== 'OPTIONS') stub.lists.push(after);
    if (stub.hold !== undefined) await stub.hold;
    if (stub.list !== undefined) {
      return answer(route, stub.list.status, failure(stub.list.status, stub.list.code));
    }
    const p = stub.pages[after ?? 'first'] ?? { items: [], next: null };
    return answer(route, 200, {
      data: { notifications: p.items.map(wire), next_after: p.next },
    });
  });
  await page.route(`${API_ORIGIN}/api/v1/notifications/unread-count`, (route) =>
    stub.count === 'fail'
      ? answer(route, 503, failure(503, 'DATABASE_UNAVAILABLE'))
      : answer(route, 200, { data: { unread_count: stub.count } }),
  );
  await page.route(new RegExp(`^${API_ORIGIN}/api/v1/notifications/[^/]+/read$`), async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS });
      return;
    }
    const path = new URL(route.request().url()).pathname;
    stub.sent.push({
      path,
      key: route.request().headers()['idempotency-key'],
      body: route.request().postDataJSON() as unknown,
    });
    const read = stub.read;
    if (read === 'abort') {
      await route.abort('internetdisconnected');
      return;
    }
    if (read.status !== 200) {
      await answer(route, read.status, failure(read.status, read.code ?? 'X'));
      return;
    }
    const id = path.split('/').at(-2) ?? '';
    for (const p of Object.values(stub.pages)) {
      for (const n of p.items) {
        if (n.id === id) {
          n.read_at = AT;
          n.version += 1;
        }
      }
    }
    if (typeof stub.count === 'number') stub.count = Math.max(0, stub.count - 1);
    const version =
      Object.values(stub.pages)
        .flatMap((p) => p.items)
        .find((n) => n.id === id)?.version ?? 3;
    await answer(route, 200, { data: { notification: { id, read_at: AT, version } } });
  });
  return stub;
}

const openInbox = (page: Page) => page.goto('/notifications');

test('D-4: markup in a subject or body is shown as text, never interpreted', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  await install(page, {
    pages: {
      first: {
        items: [
          notice(N1, {
            subject: '<b>Hello</b>',
            body: '<img src=x onerror="window.__x=1"> [link](https://example.test)',
          }),
        ],
        next: null,
      },
    },
  });
  await openInbox(page);
  const item = page.getByTestId('inbox-item');
  await expect(item.locator('h2')).toHaveText('<b>Hello</b>');
  await expect(item.locator('.notice-body')).toHaveText(
    '<img src=x onerror="window.__x=1"> [link](https://example.test)',
  );
  await expect(item.locator('img, b, a[href^="https://example"]')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __x?: number }).__x)).toBeUndefined();
  await checkAccessibility();
});

test('D-6: a 409 on mark-read re-reads the inbox, says nothing was recorded, and shows what the server holds', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    read: { status: 409, code: 'ENGAGEMENT_VERSION_CONFLICT' },
  });
  await openInbox(page);
  await expect(page.getByTestId('inbox-item')).toHaveCount(2);
  const reads = stub.lists.length;
  // the server holds a newer version, already read elsewhere
  const second = stub.pages.first?.items[1];
  if (second === undefined) throw new Error('fixture');
  second.read_at = AT;
  second.version = 3;
  await page.getByTestId('inbox-item').nth(1).getByTestId('inbox-mark-read').click();
  await expect(page.getByTestId('inbox-outcome')).toContainText('nothing was recorded');
  await expect(page.getByTestId('inbox-item').nth(1)).toHaveAttribute('data-read', 'true');
  expect(stub.lists.length).toBeGreaterThan(reads);
  expect(stub.sent).toHaveLength(1);
  expect(stub.sent[0]?.body).toEqual({ expected_version: 2 });
  expect(stub.sent[0]?.path).toBe(`/api/v1/notifications/${N2}/read`);
});

test('D-6: a notice refused as out of date can be marked again only with the new version, and the page says why it waits', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    read: { status: 409, code: 'ENGAGEMENT_VERSION_CONFLICT' },
  });
  await openInbox(page);
  const button = page.getByTestId('inbox-item').first().getByTestId('inbox-mark-read');
  await expect(button).toBeVisible();
  let release = (): void => undefined;
  stub.hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = stub.pages.first?.items[0];
  if (first === undefined) throw new Error('fixture');
  first.version = 3;
  await button.click();
  const said = page.getByTestId('inbox-outcome');
  await expect(said).toHaveText('A notice changed in the meantime. Reading your list again.');
  await button.evaluate((element: HTMLButtonElement) => {
    element.click();
  });
  await expect(button).toBeDisabled();
  await checkAccessibility();
  expect(stub.sent.map(({ body }) => body)).toEqual([{ expected_version: 2 }]);
  release();
  delete stub.hold;
  await expect(said).toContainText('nothing was recorded');
  stub.read = { status: 200 };
  await button.click();
  await expect(page.getByTestId('inbox-item').first()).toHaveAttribute('data-read', 'true');
  expect(stub.sent.map(({ body }) => body)).toEqual([
    { expected_version: 2 },
    { expected_version: 3 },
  ]);
});

test('D-6: another notice marked as read meanwhile does not take away why the first one waits', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    read: { status: 409, code: 'ENGAGEMENT_VERSION_CONFLICT' },
  });
  await openInbox(page);
  const [first, second] = [0, 1].map((n) => page.getByTestId('inbox-item').nth(n));
  if (first === undefined || second === undefined) throw new Error('fixture');
  await expect(second).toBeVisible();
  let release = (): void => undefined;
  stub.hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  await first.getByTestId('inbox-mark-read').click();
  const said = page.getByTestId('inbox-outcome');
  await expect(said).toContainText('Reading your list again.');
  stub.read = { status: 200 };
  await second.getByTestId('inbox-mark-read').click();
  await expect(second).toHaveAttribute('data-read', 'true');
  await expect(said).toContainText('Fixora recorded this notice as read.');
  await expect(said).toContainText('Reading your list again.');
  await expect(first.getByTestId('inbox-mark-read')).toBeDisabled();
  release();
  delete stub.hold;
  await expect(first.getByTestId('inbox-mark-read')).toBeEnabled();
  await expect(said).not.toContainText('Reading your list again.');
});

test('D-6: refused as out of date and the list cannot be read again: the page does not say it shows the newest', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    read: { status: 409, code: 'ENGAGEMENT_VERSION_CONFLICT' },
  });
  await openInbox(page);
  const button = page.getByTestId('inbox-item').first().getByTestId('inbox-mark-read');
  await expect(button).toBeVisible();
  stub.list = { status: 503, code: 'DATABASE_UNAVAILABLE' };
  await button.click();
  const said = page.getByTestId('inbox-outcome');
  await expect(said).toContainText('nothing was recorded');
  await expect(said).toContainText('The newest details could not be read just now.');
  await expect(said).not.toContainText('now shows');
  // what it says to do works: the next press reads the list again
  stub.list = undefined;
  await button.click();
  await expect(said).toContainText('This page now shows what Fixora has on record.');
});

test('D-10: after a refusal the focus is back on the button, or on the notice when the button is gone', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { read: { status: 403, code: 'AUTH_FORBIDDEN' } });
  await openInbox(page);
  const item = page.getByTestId('inbox-item').first();
  const button = item.getByTestId('inbox-mark-read');
  await button.click();
  await expect(item.locator('.state')).toBeVisible();
  await expect(button).toBeFocused();
  stub.read = { status: 409, code: 'ENGAGEMENT_VERSION_CONFLICT' };
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('inbox-outcome')).toContainText('nothing was recorded');
  await expect(button).toBeFocused();
  // read elsewhere meanwhile: the list read again has no button for it
  const held = stub.pages.first?.items[0];
  if (held === undefined) throw new Error('fixture');
  held.read_at = AT;
  held.version = 3;
  await page.keyboard.press('Enter');
  await expect(item).toHaveAttribute('data-read', 'true');
  await expect(item.locator('h2')).toBeFocused();
});

test('refused after a try without an answer: the page asks to check first, not that nothing was changed', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { read: { status: 500, code: 'INTERNAL_UNEXPECTED' } });
  await openInbox(page);
  const first = page.getByTestId('inbox-item').first();
  await first.getByTestId('inbox-mark-read').click();
  await expect(first.locator('[data-state="unexpected"]')).toBeVisible();
  stub.read = { status: 403, code: 'AUTH_FORBIDDEN' };
  await first.getByTestId('inbox-mark-read').click();
  await expect(first.locator('.state')).toContainText('Check before you try again');
  await expect(first).not.toContainText('You cannot make this change');
});

test('a refused "Open" says that the record cannot be opened, not that a change is not allowed', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await install(page, { pages: { first: { items: [notice(N1)], next: null } } });
  await page.route(`${API_ORIGIN}/api/v1/work-orders/${WO}`, (route) =>
    answer(route, 403, failure(403, 'AUTH_FORBIDDEN')),
  );
  await openInbox(page);
  await page.getByTestId('inbox-open').click();
  const said = page.getByTestId('inbox-item').locator('.state');
  await expect(said).toContainText('You do not have access');
  await expect(said).not.toContainText('change');
});

test('D-9: a mark-read sent offline fails in place, nothing is queued, and the retry reuses the same key', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { read: 'abort' });
  await openInbox(page);
  const first = page.getByTestId('inbox-item').first();
  await first.getByTestId('inbox-mark-read').click();
  await expect(first.locator('.state')).toBeVisible();
  await expect(first).toHaveAttribute('data-read', 'false');
  await expect(page.getByTestId('inbox-outcome')).toHaveText('');
  const tries = stub.sent.length;
  expect(tries).toBeGreaterThanOrEqual(1);
  stub.read = { status: 200 };
  await first.getByTestId('inbox-mark-read').click();
  await expect(first).toHaveAttribute('data-read', 'true');
  const keys = new Set(stub.sent.map((s) => s.key));
  expect(keys.size).toBe(1);
  expect([...keys][0]).toBeTruthy();
});

test('a 403 on the list is the shared refusal; nothing of a notice is shown', async ({
  page,
  signInAs,
  checkAccessibility,
}) => {
  await signInAs('homeowner');
  await install(page, { list: { status: 403, code: 'AUTH_FORBIDDEN' } });
  await openInbox(page);
  await expect(page.locator('main')).toContainText('You do not have access');
  await expect(page.getByTestId('inbox-item')).toHaveCount(0);
  await checkAccessibility();
});

test('D-3: an inbox body that cannot be read whole shows no notice at all and offers a retry', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  servesMalformedOnPurpose();
  const stub = await install(page);
  const second = stub.pages.first?.items[1];
  if (second === undefined) throw new Error('fixture');
  second.version = 0;
  await openInbox(page);
  await expect(page.getByTestId('inbox-unreadable')).toBeVisible();
  await expect(page.getByTestId('inbox-item')).toHaveCount(0);
});

test('D-8: older notices are asked for with next_after and appended; check-new re-reads page one', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, {
    pages: {
      first: { items: [notice(N1), notice(N2)], next: N2 },
      [N2]: { items: [notice(N3)], next: null },
    },
  });
  await openInbox(page);
  await expect(page.getByTestId('inbox-item')).toHaveCount(2);
  expect(stub.lists).toEqual([null]);
  await page.getByTestId('inbox-older').click();
  await expect(page.getByTestId('inbox-item')).toHaveCount(3);
  expect(stub.lists).toEqual([null, N2]);
  await expect(page.getByTestId('inbox-older')).toHaveCount(0);
  await page.getByTestId('inbox-check-new').click();
  await expect(page.getByTestId('inbox-item')).toHaveCount(2);
  // review m1: the list was replaced, so focus moves to the page heading
  await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeFocused();
  expect(stub.lists.at(-1)).toBeNull();
});

test('D-7: a failed count shows no number; the badge follows the server after a read', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { count: 'fail' });
  await openInbox(page);
  await expect(page.getByTestId('inbox-item')).toHaveCount(2);
  await expect(page.getByTestId('notifications-link')).toHaveAttribute('data-unread', 'unknown');
  await expect(page.getByTestId('notifications-link')).toHaveAccessibleName('Notifications');
  stub.count = 2;
  await page.getByTestId('inbox-item').first().getByTestId('inbox-mark-read').click();
  await expect(page.getByTestId('notifications-link')).toHaveAttribute('data-unread', '1');
  await expect(page.getByTestId('notifications-link')).toHaveAccessibleName(
    'Notifications, 1 unread',
  );
});

test('D-5: Open on a work-order notice reads the work order once, then lands on its request page', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await install(page, {
    pages: { first: { items: [notice(N1)], next: null } },
  });
  const reads: string[] = [];
  await page.route(`${API_ORIGIN}/api/v1/work-orders/${WO}`, (route) => {
    if (route.request().method() !== 'OPTIONS') reads.push(route.request().url());
    return answer(route, 200, {
      data: {
        id: WO,
        service_request_id: REQ,
        state: 'COMPLETED',
        state_changed_at: AT,
        version: 4,
      },
    });
  });
  await openInbox(page);
  await page.getByTestId('inbox-open').click();
  await expect(page).toHaveURL(new RegExp(`/diagnose/request\\?request=${REQ}$`));
  expect(reads).toHaveLength(1);
});

test('an empty inbox says so', async ({ page, signInAs, checkAccessibility }) => {
  await signInAs('homeowner');
  await install(page, { pages: { first: { items: [], next: null } }, count: 0 });
  await openInbox(page);
  await expect(page.getByTestId('inbox-empty')).toHaveText('You have no notifications.');
  await expect(page.getByTestId('notifications-link')).toHaveAttribute('data-unread', '0');
  await checkAccessibility();
});

test('an empty inbox says service updates are off only when the server says so, and reads the choices only when empty', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page, { pages: { first: { items: [], next: null } }, count: 0 });
  let reads = 0;
  let choice: { enabled: boolean } | 'fail' = { enabled: false };
  await page.route(`${API_ORIGIN}/api/v1/me/communication-preferences`, (route) => {
    if (route.request().method() !== 'OPTIONS') reads += 1;
    return choice === 'fail'
      ? answer(route, 503, failure(503, 'DATABASE_UNAVAILABLE'))
      : answer(route, 200, {
          data: {
            preferences: [],
            choices: [
              { channel: 'in_app', topic: 'service_updates', can_enable: true, ...choice },
              { channel: 'in_app', topic: 'marketing', enabled: false, can_enable: false },
            ],
          },
        });
  });
  const empty = page.getByTestId('inbox-empty');
  const note = page.getByTestId('inbox-updates-off');
  await openInbox(page);
  await expect(note).toBeVisible();
  for (const next of [{ enabled: true }, 'fail'] as const) {
    choice = next;
    reads = 0;
    await openInbox(page);
    await expect(empty).toBeVisible();
    await expect.poll(() => reads).toBeGreaterThan(0);
    await page.waitForLoadState('networkidle');
    await expect(note).toHaveCount(0);
    // a failed read of the choices never takes the inbox away
    await expect(empty).toHaveText('You have no notifications.');
  }
  stub.pages = { first: { items: [notice(N1)], next: null } };
  reads = 0;
  await openInbox(page);
  await expect(page.getByTestId('inbox-item')).toHaveCount(1);
  await page.waitForLoadState('networkidle');
  expect(reads).toBe(0);
});

test('review n2: a refused record read for Open is renewed once through the session, like page one', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await install(page, { pages: { first: { items: [notice(N1)], next: null } } });
  let reads = 0;
  await page.route(`${API_ORIGIN}/api/v1/work-orders/${WO}`, (route) => {
    if (route.request().method() === 'OPTIONS') return answer(route, 204, {});
    reads += 1;
    return reads === 1
      ? answer(route, 401, failure(401, 'AUTH_CREDENTIAL_EXPIRED'))
      : answer(route, 200, {
          data: {
            id: WO,
            service_request_id: REQ,
            state: 'COMPLETED',
            state_changed_at: AT,
            version: 4,
          },
        });
  });
  await openInbox(page);
  await page.getByTestId('inbox-open').click();
  await expect(page).toHaveURL(new RegExp(`/diagnose/request\\?request=${REQ}$`));
  expect(reads).toBe(2);
});

test('a list that may be out of date can be read again from its note', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  const stub = await install(page);
  await openInbox(page);
  await expect(page.getByTestId('inbox-item')).toHaveCount(2);
  stub.list = { status: 503, code: 'DATABASE_UNAVAILABLE' };
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  const note = page.getByTestId('inbox-stale');
  await note.getByRole('button', { name: 'Try again' }).click();
  await expect(note.getByTestId('try-again-said')).toHaveText(
    'Nothing new yet. Try again in a moment.',
  );
  stub.list = undefined;
  await note.getByRole('button', { name: 'Try again' }).click();
  await expect(note).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeFocused();
  await expect(page.getByTestId('inbox-item')).toHaveCount(2);
});

test('a list that never came: a press of Try again is answered on the page', async ({
  page,
  signInAs,
}) => {
  await signInAs('homeowner');
  await install(page, { list: { status: 503, code: 'DATABASE_UNAVAILABLE' } });
  await openInbox(page);
  const state = page.locator('[data-state="unavailable"]');
  await state.getByRole('button', { name: 'Try again' }).click();
  await expect(state).toContainText('Nothing new yet. Try again in a moment.');
});
