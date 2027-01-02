import type { Page, Route } from '@playwright/test';

import { API_ORIGIN, CONTRACTOR_ORIGIN, expect, mintPrincipal, test } from '../harness/index.js';

/**
 * FIX-CON-011 in a browser: an administrator lists the company's members and changes their roles.
 *
 * Limitation, stated once (as in con-003 and con-004): the E2E composition of the API stubs every
 * Marketplace Supply route and has no control to seed a membership, so the screens run against a
 * MOCKED API origin (the precedent of `con-001-context.spec.ts`). Only the signed-out redirect runs
 * on the real API. What the app decides is the display, the review step and the body it sends; the
 * authorization, the last-administrator refusal and the next-request effect are proven by
 * `apps/api/src/organization.integration.test.ts` and the Customer & Identity suites against a real
 * PostgreSQL.
 */
test.use({ baseURL: CONTRACTOR_ORIGIN });

const CORS = {
  'access-control-allow-origin': CONTRACTOR_ORIGIN,
  'access-control-expose-headers': 'x-correlation-id, idempotency-replayed',
};
const ORG = '33333333-3333-4333-8333-333333333333';
const USER = '55555555-5555-4555-8555-555555555555';
const OTHER = 'abcdef01-2222-4222-8222-222222222222';
const ODD = 'fedcba98-3333-4333-8333-333333333333';
const M1 = '77777777-7777-4777-8777-777777777777';
const M2 = '99999999-9999-4999-8999-999999999999';
const M3 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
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

interface Member {
  organization_membership_id: string;
  user_id: string;
  role_keys: string[];
}

interface World {
  role: string;
  members: Member[];
  changes: { id: string; key: string | undefined; body: unknown }[];
  /** Answers for successive role changes; the last repeats. */
  answers: (
    'ok' | 'last_admin' | 'gone' | 'fail' | 'lost' | 'forbidden' | 'limited' | 'old_session'
  )[];
  /** G-OPSW-007-8: the session is too old to make somebody an administrator, until it is renewed. */
  oldSession: boolean;
  listed: number;
}

function newWorld(role = 'contractor_admin'): World {
  return {
    role,
    members: [
      { organization_membership_id: M1, user_id: USER, role_keys: ['contractor_admin'] },
      { organization_membership_id: M2, user_id: OTHER, role_keys: ['technician'] },
      { organization_membership_id: M3, user_id: ODD, role_keys: ['technician', 'future_role'] },
    ],
    changes: [],
    answers: ['ok'],
    oldSession: false,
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
  await page.route(`${API_ORIGIN}/api/v1/organizations/${ORG}/**`, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(`/api/v1/organizations/${ORG}`, '');
    if (request.method() === 'GET' && path === '/members') {
      world.listed += 1;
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
    const change = /^\/members\/([0-9a-f-]+)\/roles$/.exec(path);
    if (request.method() === 'POST' && change !== null) {
      const id = change[1] ?? '';
      const body = request.postDataJSON() as { role_keys: string[] };
      world.changes.push({ id, key: request.headers()['idempotency-key'], body });
      if (world.oldSession && body.role_keys.includes('contractor_admin')) {
        return answer(route, 401, refusal('AUTH_RECENT_SIGN_IN_REQUIRED'));
      }
      const kind = world.answers[Math.min(world.changes.length - 1, world.answers.length - 1)];
      if (kind === 'last_admin') {
        return answer(route, 409, refusal('IDENTITY_ORGANIZATION_ADMIN_REQUIRED'));
      }
      if (kind === 'gone') {
        world.members = world.members.filter((member) => member.organization_membership_id !== id);
        return answer(route, 404, refusal('IDENTITY_ORGANIZATION_MEMBER_NOT_FOUND'));
      }
      if (kind === 'lost') return route.abort('connectionreset');
      if (kind === 'forbidden') return answer(route, 403, refusal('AUTH_FORBIDDEN'));
      if (kind === 'old_session')
        return answer(route, 401, refusal('AUTH_RECENT_SIGN_IN_REQUIRED'));
      if (kind === 'limited') return answer(route, 429, refusal('RATE_LIMITED'));
      if (kind === 'fail') return answer(route, 500, refusal('INTERNAL_UNEXPECTED'));
      const member = world.members.find((candidate) => candidate.organization_membership_id === id);
      const before = member?.role_keys ?? [];
      if (member !== undefined) member.role_keys = body.role_keys;
      return answer(route, 200, {
        data: {
          organization_membership_id: id,
          organization_id: ORG,
          role_keys: body.role_keys,
          granted_role_keys: body.role_keys.filter((key) => !before.includes(key)),
          revoked_role_keys: before.filter((key) => !body.role_keys.includes(key)),
        },
        meta,
      });
    }
    return route.continue();
  });
}

/** Signs in and returns the person's token. */
async function signIn(page: Page): Promise<string> {
  const principal = await mintPrincipal('homeowner');
  await page.goto('/sign-in');
  await page.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  return principal.token;
}

async function openTeam(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Team and roles' })
    .click();
  await expect(page).toHaveURL(/\/team$/);
  await expect(page.getByRole('heading', { name: 'Team and roles', level: 1 })).toBeVisible();
}

const rowOf = (page: Page, reference: string) =>
  page.getByTestId('member-row').filter({ hasText: `Member ${reference}` });

test('AC: signed out, the team screen redirects to sign-in and calls nothing (real API)', async ({
  page,
}) => {
  const apiCalls: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(API_ORIGIN)) apiCalls.push(new URL(request.url()).pathname);
  });
  await page.goto('/team');
  await expect(page).toHaveURL(/\/sign-in$/);
  expect(apiCalls).toEqual([]);
});

test('AC: the members are listed with their roles, the own row is marked, and a role the app cannot set has no button', async ({
  page,
  checkAccessibility,
}) => {
  const world = newWorld();
  await mockServer(page, world);
  await signIn(page);
  await openTeam(page);
  await expect(page.getByTestId('member-row')).toHaveCount(3);
  await expect(rowOf(page, '55555555')).toContainText('(you)');
  await expect(rowOf(page, '55555555')).toContainText('Administrator');
  await expect(rowOf(page, 'abcdef01')).toContainText('Technician');
  await expect(rowOf(page, 'fedcba98')).toContainText('Technician, Other role');
  await expect(rowOf(page, 'fedcba98').getByTestId('not-editable')).toBeVisible();
  await expect(rowOf(page, 'fedcba98').getByRole('button')).toHaveCount(0);
  await expect(page.getByText('future_role')).toHaveCount(0);
  await checkAccessibility();
});

test('AC: promoting a technician reviews the change, sends the whole role set once, and shows what the server says', async ({
  page,
  checkAccessibility,
}) => {
  const world = newWorld();
  await mockServer(page, world);
  await signIn(page);
  await openTeam(page);
  const row = rowOf(page, 'abcdef01');
  await row.getByRole('button', { name: 'Change roles of member abcdef01' }).click();
  // the editor takes the focus from the button it replaces, and gives it back on Cancel
  await expect(row.getByLabel('Administrator')).toBeFocused();
  await row.getByRole('button', { name: 'Cancel' }).click();
  await expect(row.getByRole('button', { name: 'Change roles of member abcdef01' })).toBeFocused();
  await row.getByRole('button', { name: 'Change roles of member abcdef01' }).click();
  // nothing can be reviewed until the selection is a real change
  await expect(row.getByRole('button', { name: 'Review change' })).toBeDisabled();
  await row.getByLabel('Administrator').check();
  await row.getByLabel('Technician').uncheck();
  await checkAccessibility();
  await row.getByRole('button', { name: 'Review change' }).click();
  await expect(row.getByTestId('change-summary')).toContainText('Technician to Administrator');
  await expect(row.getByTestId('change-consequences')).toContainText(
    'will be able to manage the company profile',
  );
  await expect(row.getByTestId('change-consequences')).toContainText('takes effect the next time');
  await expect(row.getByRole('group', { name: /^Confirm the roles of member/ })).toBeFocused();
  // going back sends nothing
  await row.getByRole('button', { name: 'Back' }).click();
  expect(world.changes).toHaveLength(0);
  await row.getByRole('button', { name: 'Review change' }).click();
  await row.getByRole('button', { name: 'Yes, change roles' }).click();
  await expect.poll(() => world.changes.length).toBe(1);
  expect(world.changes[0]?.id).toBe(M2);
  expect(world.changes[0]?.body).toEqual({ role_keys: ['contractor_admin'] });
  expect(world.changes[0]?.key).toBeTruthy();
  // the list is read again and shows the server's answer
  await expect(rowOf(page, 'abcdef01')).toContainText('Administrator');
  await expect(rowOf(page, 'abcdef01')).not.toContainText('Technician');
  expect(world.listed).toBeGreaterThanOrEqual(2);
  // and says what was done, where the focus lands
  await expect(page.getByTestId('roles-changed')).toHaveText(
    'Member abcdef01 was changed to: Administrator.',
  );
  await expect(page.getByTestId('roles-changed')).toBeFocused();
  await checkAccessibility();
});

test('a second change without a clear answer: the page no longer says what the first one did', async ({
  page,
}) => {
  const world = newWorld();
  world.answers = ['ok', 'fail'];
  await mockServer(page, world);
  await signIn(page);
  await openTeam(page);
  const change = async (role: string): Promise<void> => {
    const row = rowOf(page, '55555555');
    await row.getByRole('button', { name: 'Change roles of member 55555555' }).click();
    await row.getByLabel(role).click();
    await row.getByRole('button', { name: 'Review change' }).click();
    await row.getByRole('button', { name: 'Yes, change roles' }).click();
  };
  await change('Technician');
  await expect(page.getByTestId('roles-changed')).toHaveText(
    'Member 55555555 (you) was changed to: Administrator, Technician.',
  );
  await change('Technician');
  await expect(page.getByTestId('member-refusal')).toContainText('We could not confirm');
  await expect(page.getByTestId('roles-changed')).toHaveCount(0);
});

test('AC: a sole proprietor can hold both roles, and a person cannot be left with none', async ({
  page,
}) => {
  const world = newWorld();
  await mockServer(page, world);
  await signIn(page);
  await openTeam(page);
  const row = rowOf(page, '55555555');
  await row.getByRole('button', { name: 'Change roles of member 55555555' }).click();
  await row.getByLabel('Technician').check();
  await row.getByRole('button', { name: 'Review change' }).click();
  await row.getByRole('button', { name: 'Yes, change roles' }).click();
  await expect.poll(() => world.changes.length).toBe(1);
  expect(world.changes[0]?.body).toEqual({ role_keys: ['contractor_admin', 'technician'] });
  await expect(rowOf(page, '55555555')).toContainText('Administrator, Technician');
  // clearing every box offers no review
  const again = rowOf(page, '55555555');
  await again.getByRole('button', { name: 'Change roles of member 55555555' }).click();
  await again.getByLabel('Administrator').uncheck();
  await again.getByLabel('Technician').uncheck();
  await expect(again.getByTestId('role-needed')).toBeVisible();
  await expect(again.getByRole('button', { name: 'Review change' })).toBeDisabled();
});

test('AC: demoting yourself warns first; the last administrator refusal is shown beside the member and nothing else changes', async ({
  page,
}) => {
  const world = newWorld();
  world.answers = ['last_admin'];
  await mockServer(page, world);
  await signIn(page);
  await openTeam(page);
  const row = rowOf(page, '55555555');
  await row.getByRole('button', { name: 'Change roles of member 55555555' }).click();
  await row.getByLabel('Administrator').uncheck();
  await row.getByLabel('Technician').check();
  await row.getByRole('button', { name: 'Review change' }).click();
  await expect(row.getByTestId('change-consequences')).toContainText(
    'You will no longer be able to manage',
  );
  await row.getByRole('button', { name: 'Yes, change roles' }).click();
  await expect(row.getByTestId('member-refusal')).toContainText('at least one administrator');
  // the review stays open and the list is not reloaded over the message
  await expect(row.getByRole('button', { name: 'Yes, change roles' })).toBeVisible();
  expect(world.listed).toBe(1);
  expect(world.members[0]?.role_keys).toEqual(['contractor_admin']);
});

for (const [first, then, said] of [
  ['lost', 'forbidden', 'We could not confirm whether these roles were changed.'],
  ['lost', 'limited', 'We could not confirm whether these roles were changed.'],
  ['forbidden', 'forbidden', 'Could not change these roles.'],
] as const) {
  test(`a role change answered ${first} and then ${then}: the page says what is known`, async ({
    page,
  }) => {
    const world = newWorld();
    world.answers = [first, then];
    await mockServer(page, world);
    await signIn(page);
    await openTeam(page);
    const row = rowOf(page, 'abcdef01');
    await row.getByRole('button', { name: 'Change roles of member abcdef01' }).click();
    await row.getByLabel('Administrator').check();
    await row.getByRole('button', { name: 'Review change' }).click();
    await row.getByRole('button', { name: 'Yes, change roles' }).click();
    await expect(row.getByTestId('member-refusal')).toContainText(said, { timeout: 15_000 });
  });
}

test('a role change whose answer was lost and whose retry asks for a new sign-in: the page does not say that nothing was changed', async ({
  page,
}) => {
  const world = newWorld();
  world.answers = ['lost', 'old_session'];
  await mockServer(page, world);
  await signIn(page);
  await openTeam(page);
  const row = rowOf(page, 'abcdef01');
  await row.getByRole('button', { name: 'Change roles of member abcdef01' }).click();
  await row.getByLabel('Administrator').check();
  await row.getByRole('button', { name: 'Review change' }).click();
  await row.getByRole('button', { name: 'Yes, change roles' }).click();
  const said = row.getByTestId('member-refusal');
  await expect(said).toContainText('Sign in again at the top of this page');
  await expect(said).not.toContainText('Nothing was changed');
});

test('AC: a retry of the same review keeps one idempotency key and sends the same body', async ({
  page,
}) => {
  const world = newWorld();
  world.answers = ['fail', 'ok'];
  await mockServer(page, world);
  await signIn(page);
  await openTeam(page);
  const row = rowOf(page, 'abcdef01');
  await row.getByRole('button', { name: 'Change roles of member abcdef01' }).click();
  await row.getByLabel('Administrator').check();
  await row.getByRole('button', { name: 'Review change' }).click();
  await row.getByRole('button', { name: 'Yes, change roles' }).click();
  // the server gave no clear answer, so the page does not say that nothing was changed
  await expect(row.getByTestId('member-refusal')).toContainText(
    'We could not confirm whether these roles were changed. Try again. Support reference',
  );
  await row.getByRole('button', { name: 'Yes, change roles' }).click();
  await expect.poll(() => world.changes.length).toBe(2);
  expect(world.changes[1]?.key).toBe(world.changes[0]?.key);
  expect(world.changes[1]?.body).toEqual(world.changes[0]?.body);
});

test('G-OPSW-007-8: an old session signs in again on the same screen, and the same change is then accepted', async ({
  page,
  checkAccessibility,
}) => {
  const world = newWorld();
  await mockServer(page, world);
  const token = await signIn(page);
  await openTeam(page);
  world.oldSession = true;
  const row = rowOf(page, 'abcdef01');
  await row.getByRole('button', { name: 'Change roles of member abcdef01' }).click();
  await row.getByLabel('Administrator').check();
  await row.getByRole('button', { name: 'Review change' }).click();
  await row.getByRole('button', { name: 'Yes, change roles' }).click();
  // the reason, the review as it was, and the sign-in form, all on the same page
  await expect(row.getByTestId('member-refusal')).toContainText('Nothing was changed yet');
  await expect(row.getByTestId('change-summary')).toBeVisible();
  await expect(page).toHaveURL(/\/team$/);
  const signInAgain = page.locator('[data-state="session_expired"]');
  await expect(signInAgain).toBeVisible();
  await expect(signInAgain).toContainText('You are still signed in.');
  expect(world.members[1]?.role_keys).toEqual(['technician']);
  await checkAccessibility();
  const refused = world.changes.length;
  world.oldSession = false;
  await signInAgain.getByLabel('Test sign-in token (development only)').fill(token);
  await signInAgain.getByRole('button', { name: 'Sign in' }).click();
  await expect(signInAgain).toHaveCount(0);
  // signing in sends nothing by itself: the person confirms again
  expect(world.changes).toHaveLength(refused);
  await row.getByRole('button', { name: 'Yes, change roles' }).click();
  await expect(rowOf(page, 'abcdef01').getByTestId('member-roles')).toHaveText(
    'Administrator, Technician',
  );
  expect(world.changes).toHaveLength(refused + 1);
  // the app may have sent it again once by itself: every request is the same one
  expect(world.changes[0]?.key).toBeTruthy();
  for (const change of world.changes) expect(change).toEqual(world.changes[0]);
});

test('AC: a member who is already gone reloads the list quietly', async ({ page }) => {
  const world = newWorld();
  world.answers = ['gone'];
  await mockServer(page, world);
  await signIn(page);
  await openTeam(page);
  const row = rowOf(page, 'abcdef01');
  await row.getByRole('button', { name: 'Change roles of member abcdef01' }).click();
  await row.getByLabel('Administrator').check();
  await row.getByRole('button', { name: 'Review change' }).click();
  await row.getByRole('button', { name: 'Yes, change roles' }).click();
  await expect(page.getByTestId('member-row')).toHaveCount(2);
  await expect(rowOf(page, 'abcdef01')).toHaveCount(0);
});

test('AC: a technician has no entry and the page shows the forbidden state without reading the members', async ({
  page,
  checkAccessibility,
}) => {
  const world = newWorld('technician');
  await mockServer(page, world);
  await signIn(page);
  await expect(page.getByTestId('shell-role')).toHaveText('Technician');
  await expect(page.getByRole('link', { name: 'Team and roles' })).toHaveCount(0);
  await page.goto('/team');
  await expect(page.locator('[data-state="forbidden"]')).toBeVisible();
  expect(world.listed).toBe(0);
  expect(world.changes).toHaveLength(0);
  await checkAccessibility();
});
