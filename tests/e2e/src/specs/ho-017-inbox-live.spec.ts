import { randomUUID } from 'node:crypto';

import type { Page } from '@playwright/test';

import {
  API_ORIGIN,
  CONTROL_ORIGIN,
  FIXTURE_SESSION_KEY,
  WEB_ORIGIN,
  api,
  createHouseholdFor,
  data,
  expect,
  mintPlatformAdmin,
  mintPrincipal,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-HO-017 Part 1 against the REAL E2E composition (plan D-11): no `page.route` and no stub of the
 * API origin anywhere in this file. Each homeowner switches the in-app service notices on through
 * Customer & Identity's real route; notices are delivered through the real Engagement commands (the
 * control route of D-12, which runs the real recheck), and every outcome on the page is compared
 * with the real reads.
 */
test.describe.configure({ timeout: 60_000 });

interface Inbox {
  readonly notifications: readonly {
    id: string;
    subject: string | null;
    body: string;
    read_at: string | null;
    version: number;
  }[];
  readonly next_after: string | null;
}

async function signIn(page: Page, principal: TestPrincipal): Promise<void> {
  await page.goto(`${WEB_ORIGIN}/health`);
  await page.evaluate(
    ([key, value]) => {
      sessionStorage.setItem(key, value);
    },
    [FIXTURE_SESSION_KEY, principal.token] as const,
  );
}

/** The person switches one in-app topic on through the real `updateCommunicationPreference`. */
async function switchOn(principal: TestPrincipal, topic: string): Promise<void> {
  const response = await fetch(
    `${API_ORIGIN}/api/v1/me/communication-preferences/in_app/${topic}`,
    {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${principal.token}`,
        'content-type': 'application/json',
        'idempotency-key': randomUUID(),
      },
      body: JSON.stringify({ enabled: true }),
    },
  );
  expect(response.status, await response.text()).toBe(200);
}

/** One notice delivered through the real Engagement commands; answers its id and state. */
async function deliver(
  principal: TestPrincipal,
  notificationType: string,
): Promise<{ notification_id: string; state: string }> {
  const response = await fetch(`${CONTROL_ORIGIN}/engagement/notices`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      token: principal.token,
      notification_type: notificationType,
      related_record_id: randomUUID(),
    }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as { notification_id: string; state: string };
}

/** The catalogue's wording, created once per database by a platform admin through the real route. */
async function ensureTemplate(staff: TestPrincipal, templateKey: string): Promise<void> {
  const made = await api(staff, 'POST', '/manage/message-template-versions', {
    template_key: templateKey,
    channel: 'IN_APP',
    subject: 'An update from Fixora',
    body: 'You have an update in Fixora.',
  });
  // a template that exists already needs its version (review m3): the wording is in place
  const exists =
    made.status === 400 &&
    JSON.stringify((made.body.error as { details?: unknown } | undefined)?.details ?? {}).includes(
      'expected_version',
    );
  if (made.status !== 201 && !exists) {
    throw new Error(`createMessageTemplateVersion answered ${String(made.status)}`);
  }
}

const inbox = async (principal: TestPrincipal): Promise<Inbox> =>
  data<Inbox>(await api(principal, 'GET', '/notifications'), 200, 'listNotifications');
const unread = async (principal: TestPrincipal): Promise<number> =>
  data<{ unread_count: number }>(
    await api(principal, 'GET', '/notifications/unread-count'),
    200,
    'getUnreadNotificationCount',
  ).unread_count;

/** Every mark-read POST the page sent to the API; no stub is installed. */
function markReads(page: Page): { path: string; key: string | undefined }[] {
  const seen: { path: string; key: string | undefined }[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (
      request.method() === 'POST' &&
      url.startsWith(`${API_ORIGIN}/api/`) &&
      /\/notifications\/[^/]+\/read$/.test(url)
    ) {
      seen.push({ path: new URL(url).pathname, key: request.headers()['idempotency-key'] });
    }
  });
  return seen;
}

async function homeowner(): Promise<TestPrincipal> {
  const principal = await mintPrincipal('homeowner');
  await createHouseholdFor(principal);
  return principal;
}

test('AC-1: each homeowner sees exactly their own delivered notices, in the server order, with the server count', async ({
  page,
  browser,
  checkAccessibility,
}) => {
  const staff = await mintPlatformAdmin();
  await ensureTemplate(staff, 'WORK_COMPLETED');
  await ensureTemplate(staff, 'PRIVACY_EXPORT_READY');
  const owner = await homeowner();
  const other = await homeowner();
  await switchOn(owner, 'service_updates');
  await switchOn(other, 'service_updates');
  const first = await deliver(owner, 'WORK_COMPLETED');
  const second = await deliver(owner, 'WORK_COMPLETED');
  const theirs = await deliver(other, 'WORK_COMPLETED');
  // account_notices is not switched on for the owner: the real recheck withholds it
  const withheld = await deliver(owner, 'PRIVACY_EXPORT_READY');
  expect([first.state, second.state, theirs.state]).toEqual([
    'DELIVERED',
    'DELIVERED',
    'DELIVERED',
  ]);
  expect(withheld.state).toBe('QUEUED');

  const real = await inbox(owner);
  const realIds = real.notifications.map((n) => n.id);
  expect(new Set(realIds)).toEqual(new Set([first.notification_id, second.notification_id]));

  await signIn(page, owner);
  await page.goto('/notifications');
  const items = page.getByTestId('inbox-item');
  await expect(items).toHaveCount(2);
  // exactly the server's list, in its order: never another person's, never a withheld one
  expect(await items.evaluateAll((els) => els.map((e) => e.getAttribute('data-id')))).toEqual(
    realIds,
  );
  await expect(page.locator(`[data-id="${theirs.notification_id}"]`)).toHaveCount(0);
  await expect(page.locator(`[data-id="${withheld.notification_id}"]`)).toHaveCount(0);
  // the words are the server's, verbatim
  const firstShown = real.notifications[0];
  if (firstShown === undefined) throw new Error('no notice');
  await expect(items.first().locator('.notice-body')).toHaveText(firstShown.body);
  await expect(page.getByTestId('notifications-link')).toHaveAttribute(
    'data-unread',
    String(await unread(owner)),
  );
  await checkAccessibility();

  // the other homeowner, in a separate tab, sees only their own
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const otherPage = await context.newPage();
  await signIn(otherPage, other);
  await otherPage.goto(`${WEB_ORIGIN}/notifications`);
  await expect(otherPage.getByTestId('inbox-item')).toHaveCount(1);
  await expect(otherPage.getByTestId('inbox-item')).toHaveAttribute(
    'data-id',
    theirs.notification_id,
  );
  await context.close();
});

test('Primary Flow 1 and 2, D-6: marking a notice read sends one POST for a double tap, and the server and the badge agree', async ({
  page,
}) => {
  const staff = await mintPlatformAdmin();
  await ensureTemplate(staff, 'WORK_COMPLETED');
  const owner = await homeowner();
  await switchOn(owner, 'service_updates');
  await deliver(owner, 'WORK_COMPLETED');
  await deliver(owner, 'WORK_COMPLETED');
  expect(await unread(owner)).toBe(2);
  const sent = markReads(page);

  await signIn(page, owner);
  await page.goto('/notifications');
  await expect(page.getByTestId('notifications-link')).toHaveAttribute('data-unread', '2');
  const target = page.getByTestId('inbox-item').first();
  const id = await target.getAttribute('data-id');
  await target.getByTestId('inbox-mark-read').dblclick();
  await expect(page.getByTestId('inbox-outcome')).toHaveText(
    'Fixora recorded this notice as read.',
  );
  await expect(target).toHaveAttribute('data-read', 'true');
  // review m1: the button is gone, so focus moves to that notice's heading
  await expect(target.locator('h2')).toBeFocused();
  await expect(target.getByTestId('inbox-mark-read')).toHaveCount(0);
  expect(sent).toHaveLength(1);
  expect(sent[0]?.path).toBe(`/api/v1/notifications/${id ?? ''}/read`);
  // the real reads afterwards
  const after = await inbox(owner);
  expect(after.notifications.find((n) => n.id === id)?.read_at).not.toBeNull();
  expect(await unread(owner)).toBe(1);
  await expect(page.getByTestId('notifications-link')).toHaveAttribute('data-unread', '1');
  await expect(page.getByTestId('notifications-link')).toHaveAccessibleName(
    'Notifications, 1 unread',
  );
});

test('AC-1: a person with nothing delivered reads an empty inbox and no number', async ({
  page,
  checkAccessibility,
}) => {
  await ensureTemplate(await mintPlatformAdmin(), 'WORK_COMPLETED');
  const owner = await homeowner();
  // nothing switched on: a notice is created and withheld by the real recheck
  const withheld = await deliver(owner, 'WORK_COMPLETED');
  expect(withheld.state).toBe('QUEUED');
  await signIn(page, owner);
  await page.goto('/notifications');
  await expect(page.getByTestId('inbox-empty')).toHaveText('You have no notifications.');
  await expect(page.getByTestId('notifications-link')).toHaveAttribute('data-unread', '0');
  await expect(page.getByTestId('notifications-link')).toHaveAccessibleName('Notifications');
  await checkAccessibility();
});
