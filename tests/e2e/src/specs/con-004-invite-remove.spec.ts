import type { Page, Route } from '@playwright/test';

import {
  API_ORIGIN,
  CONTRACTOR_ORIGIN,
  TECHNICIAN_WEB_ORIGIN,
  expect,
  mintPrincipal,
  test,
} from '../harness/index.js';

/**
 * FIX-CON-004 in a browser: invite a technician with a one-time link, and remove a member.
 *
 * Limitation, stated once (as in con-003): the E2E composition of the API stubs every Marketplace
 * Supply route and has no control to seed a membership, so the screens run against a MOCKED API
 * origin (the precedent of `con-001-context.spec.ts`). Only the signed-out redirect runs on the real
 * API. What the app decides is the display and the order of calls; the one-time link semantics of the
 * server (first answer only, never stored, hash-only) are proven by `organization.integration.test.ts`,
 * and refusal and the removal effect by the API authorizer suites.
 */
test.use({ baseURL: CONTRACTOR_ORIGIN });

const CORS = {
  'access-control-allow-origin': CONTRACTOR_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id, idempotency-replayed',
};
const ORG = '33333333-3333-4333-8333-333333333333';
const USER = '55555555-5555-4555-8555-555555555555';
const OTHER = 'abcdef01-2222-4222-8222-222222222222';
const SLOT = '0a1b2c3d-1111-4111-8111-111111111111';
const INV = '88888888-8888-4888-8888-888888888888';
const M1 = '77777777-7777-4777-8777-777777777777';
const M2 = '99999999-9999-4999-8999-999999999999';
/** A made-up secret of the issued shape (43 base64url characters). */
const SECRET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';
const PATH = `/organization-invitations/accept#token=${SECRET}`;
const meta = { request_id: '66666666-6666-4666-8666-666666666666' };

async function answer(route: Route, status: number, body: unknown, replayed = false) {
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: {
      ...CORS,
      'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c',
      ...(replayed ? { 'idempotency-replayed': 'true' } : {}),
    },
    body: JSON.stringify(body),
  });
}
const refusal = (code: string) => ({
  error: { code, message: 'x', retryable: false, details: {} },
  meta,
});

interface World {
  role: string;
  slots: string[];
  invitations: { key: string | undefined; body: unknown }[];
  /** Answers for successive invitation creations; the last repeats. */
  invitationAnswers: ('link' | 'replay' | 'fail')[];
  revokes: string[];
  members: { organization_membership_id: string; user_id: string; role_keys: string[] }[];
  removals: { id: string; key: string | undefined }[];
  refuseRemoval?: { status: number; code: string };
  /** Answers for successive removals, before the ordinary one. `lost`: carried out, no answer. */
  removalAnswers?: ('lost' | 'forbidden' | 'limited')[];
  /** The member list cannot be read. */
  listDown?: boolean;
  listed: number;
}

function newWorld(role = 'contractor_admin'): World {
  return {
    role,
    slots: [],
    invitations: [],
    invitationAnswers: ['link'],
    revokes: [],
    members: [
      { organization_membership_id: M1, user_id: USER, role_keys: ['contractor_admin'] },
      { organization_membership_id: M2, user_id: OTHER, role_keys: ['technician'] },
    ],
    removals: [],
    listed: 0,
  };
}

async function mockServer(page: Page, world: World): Promise<void> {
  await page.route(`${API_ORIGIN}/api/v1/me/organization-memberships`, (route) =>
    answer(route, 200, {
      data: {
        user_id: USER,
        memberships: [
          {
            organization_membership_id: M1,
            organization_id: ORG,
            started_at: '2026-11-01T00:00:00.000Z',
            role_keys: [world.role],
          },
        ],
      },
      meta,
    }),
  );
  await page.route(`${API_ORIGIN}/api/v1/contractors/${ORG}`, (route) =>
    answer(route, 200, { data: { id: ORG, legal_name: 'Acme Plumbing LLC', version: 1 }, meta }),
  );
  await page.route(`${API_ORIGIN}/api/v1/contractors/${ORG}/technicians*`, (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      world.slots.push(request.headers()['idempotency-key'] ?? '');
      return answer(route, 201, {
        data: {
          id: SLOT,
          contractor_id: ORG,
          status: 'INVITED',
          created_at: '2026-10-28T18:00:00.000Z',
          profile_started_at: null,
          status_changed_at: '2026-11-09T10:00:00.000Z',
          version: 1,
          service_profile_approved: false,
        },
        meta,
      });
    }
    if (request.method() === 'GET') {
      return answer(route, 200, {
        data: { contractor_id: ORG, technicians: [], next_after: null },
        meta,
      });
    }
    return route.continue();
  });
  await page.route(`${API_ORIGIN}/api/v1/organizations/${ORG}/**`, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(`/api/v1/organizations/${ORG}`, '');
    if (request.method() === 'POST' && path === '/invitations') {
      world.invitations.push({
        key: request.headers()['idempotency-key'],
        body: request.postDataJSON() as unknown,
      });
      const kind =
        world.invitationAnswers[
          Math.min(world.invitations.length - 1, world.invitationAnswers.length - 1)
        ];
      if (kind === 'fail') return answer(route, 500, refusal('INTERNAL_UNEXPECTED'));
      const data = {
        organization_invitation_id: INV,
        organization_id: ORG,
        role_keys: ['technician'],
        status: 'SENT',
        expires_at: '2026-11-16T10:00:00.000Z',
        ...(kind === 'link' ? { acceptance_link: PATH } : {}),
      };
      return answer(route, 201, { data, meta }, kind === 'replay');
    }
    if (request.method() === 'POST' && path === `/invitations/${INV}/revoke`) {
      world.revokes.push(INV);
      return answer(route, 200, {
        data: {
          organization_invitation_id: INV,
          organization_id: ORG,
          role_keys: ['technician'],
          status: 'REVOKED',
          expires_at: '2026-11-16T10:00:00.000Z',
        },
        meta,
      });
    }
    if (request.method() === 'GET' && path === '/members') {
      world.listed += 1;
      if (world.listDown === true) return answer(route, 503, refusal('DATABASE_UNAVAILABLE'));
      return answer(route, 200, {
        data: {
          organization_id: ORG,
          members: world.members.map((member) => ({
            ...member,
            started_at: '2026-11-01T00:00:00.000Z',
          })),
        },
        meta,
      });
    }
    const removal = /^\/members\/([0-9a-f-]+)\/remove$/.exec(path);
    if (request.method() === 'POST' && removal !== null) {
      const id = removal[1] ?? '';
      world.removals.push({ id, key: request.headers()['idempotency-key'] });
      const special = world.removalAnswers?.shift();
      if (special === 'lost') return route.abort('connectionreset');
      if (special === 'forbidden') return answer(route, 403, refusal('AUTH_FORBIDDEN'));
      if (special === 'limited') return answer(route, 429, refusal('RATE_LIMITED'));
      if (world.refuseRemoval !== undefined) {
        return answer(route, world.refuseRemoval.status, refusal(world.refuseRemoval.code));
      }
      world.members = world.members.filter((member) => member.organization_membership_id !== id);
      return answer(route, 200, {
        data: {
          organization_membership_id: id,
          organization_id: ORG,
          state: 'ended',
          revoked_role_keys: ['technician'],
        },
        meta,
      });
    }
    return route.continue();
  });
}

async function signIn(page: Page): Promise<void> {
  const principal = await mintPrincipal('homeowner');
  await page.goto('/sign-in');
  await page.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

// times are shown in the viewer's own zone; these steps read them in one
test.use({ timezoneId: 'UTC' });

test('AC: signed out, the invite and members screens redirect to sign-in and call nothing (real API)', async ({
  page,
}) => {
  const apiCalls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(API_ORIGIN)) apiCalls.push(new URL(request.url()).pathname);
  });
  for (const path of ['/technicians/invite', '/technicians/members']) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/sign-in$/);
  }
  expect(apiCalls).toEqual([]);
});

test('AC: an invitation creates the slot, then shows the one-time link once; it is gone after Done and after a reload', async ({
  page,
  context,
  checkAccessibility,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const world = newWorld();
  const consoleText: string[] = [];
  page.on('console', (message) => consoleText.push(message.text()));
  await mockServer(page, world);
  await signIn(page);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Technicians' })
    .click();
  await page.getByRole('link', { name: 'Invite a technician' }).click();
  await expect(page.getByRole('heading', { name: 'Invite a technician', level: 1 })).toBeVisible();
  await expect(page.getByTestId('link-use')).toContainText('signs in with their own email address');
  await expect(page.locator('main')).not.toContainText(/cannot sign in/i);
  await page.getByRole('button', { name: 'Create invitation' }).click();

  const field = page.getByTestId('invitation-link');
  await expect(field).toHaveValue(`${TECHNICIAN_WEB_ORIGIN}${PATH}`);
  await expect(page.getByTestId('invitation-link-panel')).toContainText('only once');
  await expect(page.getByTestId('invitation-link-panel')).not.toContainText(/do not send/i);
  await expect(page.getByTestId('invitation-link-panel')).toContainText('expires on Nov 16, 2026');
  // the order and the contents of the two calls
  expect(world.slots).toHaveLength(1);
  expect(world.invitations).toHaveLength(1);
  expect(world.invitations[0]?.body).toEqual({ role_keys: ['technician'] });
  expect(world.invitations[0]?.key).toBeTruthy();
  expect(world.invitations[0]?.key).not.toBe(world.slots[0]);
  await checkAccessibility();

  await page.getByRole('button', { name: 'Copy link' }).click();
  await expect(page.getByText('Copied.')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    `${TECHNICIAN_WEB_ORIGIN}${PATH}`,
  );

  // nothing in the address bar, in browser storage or in the console holds the secret
  expect(page.url()).not.toContain(SECRET);
  const storage = await page.evaluate(() =>
    JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage), document.cookie]),
  );
  expect(storage).not.toContain(SECRET);
  expect(consoleText.join('\n')).not.toContain(SECRET);

  await page.getByRole('button', { name: 'Done, I have copied the link' }).click();
  await expect(page.getByTestId('invitation-link')).toHaveCount(0);
  await expect(page.getByTestId('invitation-done')).toBeVisible();
  expect(await page.content()).not.toContain(SECRET);
  await checkAccessibility();

  // a reload shows the screen as new: the link is not recoverable
  await page.reload();
  await expect(page.getByRole('button', { name: 'Create invitation' })).toBeVisible();
  await expect(page.getByTestId('invitation-link')).toHaveCount(0);
  expect(await page.content()).not.toContain(SECRET);
  expect(consoleText.join('\n')).not.toContain(SECRET);
});

test('somebody who was here before: a link and no new entry, also after a failed call; the next one starts at No', async ({
  page,
  checkAccessibility,
}) => {
  const world = newWorld();
  world.invitationAnswers = ['fail', 'link'];
  await mockServer(page, world);
  await signIn(page);
  await page.goto('/technicians/invite');
  const before = page.getByRole('radio', { name: 'Yes, they were here before' });
  await expect(page.getByRole('radio', { name: 'No, they are new' })).toBeChecked();
  await before.check();
  await expect(page.getByTestId('came-back-help')).toContainText('they take the oldest open entry');
  await checkAccessibility();
  await page.getByRole('button', { name: 'Create invitation' }).click();
  await expect(page.locator('main [data-state="unexpected"]')).toBeVisible();
  // nothing was added to the list, so nothing says so
  await expect(page.getByText('already on your list')).toHaveCount(0);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('invitation-link')).toBeVisible();
  // the button that had the focus is gone: the focus is on the heading, not lost
  await expect(page.getByRole('heading', { name: 'Your one-time invitation link' })).toBeFocused();
  expect(world.slots).toHaveLength(0);
  // the same invitation as for anybody: the role does not follow from the answer
  expect(world.invitations.at(-1)?.body).toEqual({ role_keys: ['technician'] });
  await page.getByRole('button', { name: 'Done, I have copied the link' }).click();
  await expect(page.getByTestId('invitation-done')).toContainText('No new entry was made.');
  await page.getByRole('button', { name: 'Invite another technician' }).click();
  await expect(page.getByRole('radio', { name: 'No, they are new' })).toBeChecked();
  await page.getByRole('button', { name: 'Create invitation' }).click();
  await expect(page.getByTestId('invitation-link')).toBeVisible();
  expect(world.slots).toHaveLength(1);
});

test('AC: a failed invitation call keeps the slot and a retry does not create a second one', async ({
  page,
}) => {
  const world = newWorld();
  world.invitationAnswers = ['fail', 'link'];
  await mockServer(page, world);
  await signIn(page);
  await page.goto('/technicians/invite');
  await page.getByRole('button', { name: 'Create invitation' }).click();
  await expect(page.locator('main [data-state="unexpected"]')).toBeVisible();
  await expect(page.getByText('does not create another')).toBeVisible();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('invitation-link')).toBeVisible();
  expect(world.slots).toHaveLength(1);
  expect(world.invitations).toHaveLength(2);
  // the retry is the same submission: the same key
  expect(world.invitations[1]?.key).toBe(world.invitations[0]?.key);
});

test('AC: a replayed invitation cannot show the link again; cancel-and-recreate gives a new one', async ({
  page,
  checkAccessibility,
}) => {
  const world = newWorld();
  world.invitationAnswers = ['replay', 'link'];
  await mockServer(page, world);
  await signIn(page);
  await page.goto('/technicians/invite');
  await page.getByRole('button', { name: 'Create invitation' }).click();
  await expect(page.getByTestId('invitation-link-lost')).toBeVisible();
  await expect(page.getByTestId('invitation-link')).toHaveCount(0);
  await checkAccessibility();
  await page.getByRole('button', { name: 'Cancel it and create a new link' }).click();
  await expect(page.getByTestId('invitation-link')).toHaveValue(`${TECHNICIAN_WEB_ORIGIN}${PATH}`);
  expect(world.revokes).toEqual([INV]);
  expect(world.invitations).toHaveLength(2);
  expect(world.invitations[1]?.key).not.toBe(world.invitations[0]?.key);
  expect(world.slots).toHaveLength(1);
});

test('AC: an administrator removes a member after confirming; the list is reloaded from the server', async ({
  page,
  checkAccessibility,
}) => {
  const world = newWorld();
  await mockServer(page, world);
  await signIn(page);
  await page.goto('/team');
  await page.getByRole('link', { name: 'Remove someone' }).click();
  await expect(page).toHaveURL(/\/technicians\/members$/);
  await expect(page.getByRole('heading', { name: 'Remove someone', level: 1 })).toBeVisible();
  // the open page belongs to Team and roles, where it was opened from
  await expect(
    page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Team and roles' }),
  ).toHaveAttribute('aria-current', 'true');
  const rows = page.getByTestId('member-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).getByTestId('member-self')).toBeVisible();
  await expect(rows.nth(1)).toContainText('Technician');
  await checkAccessibility();
  await rows
    .nth(1)
    .getByRole('button', { name: /^Remove member/ })
    .click();
  await expect(rows.nth(1)).toContainText('lose access to the company');
  await checkAccessibility();
  // the question takes the focus from the button it replaces, and gives it back
  await expect(
    rows.nth(1).getByRole('group', { name: /^Confirm removal of member/ }),
  ).toBeFocused();
  await rows.nth(1).getByRole('button', { name: 'Keep' }).click();
  await expect(rows.nth(1).getByRole('button', { name: /^Remove member/ })).toBeFocused();
  expect(world.removals).toEqual([]);
  await rows
    .nth(1)
    .getByRole('button', { name: /^Remove member/ })
    .click();
  await rows.nth(1).getByRole('button', { name: 'Yes, remove' }).click();
  await expect(rows).toHaveCount(1);
  expect(world.removals).toHaveLength(1);
  expect(world.removals[0]?.id).toBe(M2);
  expect(world.removals[0]?.key).toBeTruthy();
});

test('AC: the last administrator is refused by the server and the screen says why', async ({
  page,
}) => {
  const world = newWorld();
  world.refuseRemoval = { status: 409, code: 'IDENTITY_ORGANIZATION_ADMIN_REQUIRED' };
  await mockServer(page, world);
  await signIn(page);
  await page.goto('/technicians/members');
  const first = page.getByTestId('member-row').nth(0);
  await first.getByRole('button', { name: /^Remove member/ }).click();
  await expect(first).toContainText('ends your own access');
  await first.getByRole('button', { name: 'Yes, remove' }).click();
  await expect(page.getByTestId('member-refusal')).toContainText('last administrator');
  await expect(page.getByTestId('member-row')).toHaveCount(2);
  // the refusal changed nothing: the same two members, the list not reloaded
  await expect(page.getByTestId('member-row').nth(0)).toContainText('Administrator');
  await expect(page.getByTestId('member-row').nth(1)).toContainText('Technician');
  expect(world.listed).toBe(1);
});

for (const [answered, status, code, said] of [
  [
    'with no clear answer',
    500,
    'INTERNAL_UNEXPECTED',
    'We could not confirm whether this member was removed.',
  ],
  ['that the server refuses', 403, 'AUTH_FORBIDDEN', 'Could not remove this member.'],
] as const) {
  test(`a removal ${answered}: the row says what is known, and trying again removes the member`, async ({
    page,
  }) => {
    const world = newWorld();
    world.refuseRemoval = { status, code };
    await mockServer(page, world);
    await signIn(page);
    await page.goto('/technicians/members');
    const second = page.getByTestId('member-row').nth(1);
    await second.getByRole('button', { name: /^Remove member/ }).click();
    await second.getByRole('button', { name: 'Yes, remove' }).click();
    await expect(page.getByTestId('member-refusal')).toContainText(said);
    await expect(page.getByTestId('member-refusal')).toContainText('Support reference');
    delete world.refuseRemoval;
    await second.getByRole('button', { name: /^Remove member/ }).click();
    await second.getByRole('button', { name: 'Yes, remove' }).click();
    await expect(page.getByTestId('member-row')).toHaveCount(1);
  });
}

for (const [then, answers] of [
  ['is refused', ['lost', 'forbidden', 'forbidden']],
  ['meets too many attempts', ['lost', 'limited', 'limited', 'forbidden']],
] as const) {
  test(`a removal whose answer was lost and whose retry ${then}: the row does not call it failed, nor after another press`, async ({
    page,
  }) => {
    const world = newWorld();
    world.removalAnswers = [...answers];
    await mockServer(page, world);
    await signIn(page);
    await page.goto('/technicians/members');
    const second = page.getByTestId('member-row').nth(1);
    const said = page.getByTestId('member-refusal');
    const unclear =
      'We could not confirm whether this member was removed. Go back to team and roles to check, or remove them again.';
    await second.getByRole('button', { name: /^Remove member/ }).click();
    await second.getByRole('button', { name: 'Yes, remove' }).click();
    await expect(said).toContainText(unclear);
    // pressed again, only the refusal comes back: the first try is as open as before
    await second.getByRole('button', { name: /^Remove member/ }).click();
    await second.getByRole('button', { name: 'Yes, remove' }).click();
    await expect.poll(() => world.removals.length).toBe(answers.length);
    await expect(second.getByRole('button', { name: /^Remove member/ })).toBeEnabled();
    await expect(said).toContainText(unclear);
    expect(new Set(world.removals.map((r) => r.key)).size).toBe(1);
  });
}

test('a removal that worked while the list cannot be read: the page says that the member was removed', async ({
  page,
}) => {
  const world = newWorld();
  await mockServer(page, world);
  await signIn(page);
  await page.goto('/technicians/members');
  const second = page.getByTestId('member-row').nth(1);
  await second.getByRole('button', { name: /^Remove member/ }).click();
  world.listDown = true;
  await second.getByRole('button', { name: 'Yes, remove' }).click();
  await expect(page.getByTestId('member-removed')).toContainText(
    'was removed. The list could not be read again just now.',
  );
  world.listDown = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByTestId('member-row')).toHaveCount(1);
  await expect(page.getByTestId('member-removed')).toHaveText(/^Member [0-9a-f]{8} was removed\.$/);
  await expect(page.getByTestId('member-removed')).toBeFocused();
});

test('AC: a technician-role member sees the forbidden state on both screens and nothing is requested', async ({
  page,
  checkAccessibility,
}) => {
  const world = newWorld('technician');
  await mockServer(page, world);
  await signIn(page);
  await expect(page.getByTestId('shell-role')).toHaveText('Technician');
  for (const path of ['/technicians/invite', '/technicians/members']) {
    await page.goto(path);
    await expect(page.locator('main [data-state="forbidden"]')).toBeVisible();
  }
  expect(world.slots).toEqual([]);
  expect(world.invitations).toEqual([]);
  expect(world.listed).toBe(0);
  await checkAccessibility();
});
