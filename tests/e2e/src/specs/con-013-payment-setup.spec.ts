import type { Page } from '@playwright/test';

import {
  CONTRACTOR_ORIGIN,
  answerNextPayment,
  api,
  data,
  expect,
  mintPrincipal,
  registerFor,
  renewPrincipal,
  seedContractorAdmin,
  test,
  tokenOf,
} from '../harness/index.js';
import type { Company, TestPrincipal } from '../harness/index.js';

/**
 * FIX-CON-013 against the REAL E2E composition: no stub of the API origin. Only the provider's own page is a
 * stand-in, because this window leaves for it. The payment provider behind it is the scripted fake (no Stripe and no money). The
 * other states are `con-013-payment-setup-states.spec.ts`.
 */
test.use({ baseURL: CONTRACTOR_ORIGIN });

async function openPayouts(page: Page, principal: TestPrincipal): Promise<void> {
  await page.goto('/sign-in');
  await page.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/dashboard$/);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Payouts' })
    .click();
}

test('AC: the administrator sees that the setup is not started, and after staff started it that details are needed; never the account', async ({
  page,
  checkAccessibility,
}) => {
  const company = await seedContractorAdmin();
  await openPayouts(page, company.admin);
  await expect(title(page)).toHaveText('Not started.');
  const account = await answerNextPayment({ answer: 'payee' });
  data(
    await api(company.staff, 'POST', `/manage/payees/${company.organizationId}/onboarding`, {
      reason: 'fixture company for the payment setup card',
    }),
    201,
    'startPayeeOnboarding',
  );
  await page.reload();
  await expect(title(page)).toHaveText('Your details are needed.');
  await expect(page.getByTestId('payment-setup-answered')).toHaveText(
    'We have not heard from our payment provider yet.',
  );
  expect(await page.content()).not.toContain(account);
  await checkAccessibility();
});

/** The provider's page: a stand-in, so nothing leaves the test. */
async function standIn(page: Page): Promise<void> {
  await page.route('https://provider.example/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Stand-in for the provider</h1>' }),
  );
}
const title = (page: Page) => page.getByTestId('payment-setup-title');
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

test("AC: the administrator starts the setup with a recent sign-in only, lands on the provider's page, and goes on with another address", async ({
  page,
}) => {
  const company = await seedContractorAdmin();
  await standIn(page);
  await openPayouts(page, await renewPrincipal(company.admin, { authenticatedMinutesAgo: 16 }));
  await button(page, 'Start payment setup').click();
  await expect(page.getByTestId('payment-setup-note')).toContainText('Sign in again');
  const again = page.getByRole('region', { name: 'Your session has ended' });
  await again
    .getByLabel('Test sign-in token (development only)')
    .fill((await renewPrincipal(company.admin)).token);
  await again.getByRole('button', { name: 'Sign in' }).click();
  await expect(again).toHaveCount(0);
  // the old sign-in made nothing
  await expect(title(page)).toHaveText('Not started.');

  await answerNextPayment({ answer: 'payee' });
  await button(page, 'Start payment setup').click();
  await expect(page).toHaveURL('https://provider.example/onboard/fixture');

  await page.goto('/payouts?setup=back');
  await expect(title(page)).toHaveText('Your details are needed.');
  await expect(page.getByTestId('payment-setup-note')).toContainText('You are back at Fixora.');
  const next = await answerNextPayment({ answer: 'setup-page' });
  await button(page, 'Continue payment setup').click();
  await expect(page).toHaveURL(`https://provider.example/onboard/${next}`);
});

test('AC: the provider does not answer: the page says so, and the same setup can go on', async ({
  page,
}) => {
  const company = await seedContractorAdmin();
  await standIn(page);
  await openPayouts(page, company.admin);
  await answerNextPayment({ answer: 'payee-unavailable' });
  await button(page, 'Start payment setup').click();
  await expect(page.getByTestId('payment-setup-note')).toContainText('We could not open');
  await expect(title(page)).toHaveText('Not finished yet.');
  await answerNextPayment({ answer: 'payee' });
  await button(page, 'Continue payment setup').click();
  await expect(page).toHaveURL('https://provider.example/onboard/fixture');
});

/** Somebody more in the company, by the real invitation. */
async function join(company: Company, role: 'contractor_admin' | 'technician') {
  const principal = await mintPrincipal('homeowner');
  await registerFor(principal);
  const issued = data<{ acceptance_link: string }>(
    await api(company.staff, 'POST', `/organizations/${company.organizationId}/invitations`, {
      role_keys: [role],
    }),
    201,
    'inviteToOrganization',
  );
  const joined = data<{ organization_membership_id: string }>(
    await api(principal, 'POST', '/organization-invitations/accept', {
      token: tokenOf(issued.acceptance_link),
    }),
    200,
    'acceptOrganizationInvitation',
  );
  return { principal, membershipId: joined.organization_membership_id };
}

test('AC: the answer is lost: a person at Fixora has it, the page says that it is being prepared and offers no button, and no second request goes out', async ({
  page,
  checkAccessibility,
}) => {
  const company = await seedContractorAdmin();
  await openPayouts(page, company.admin);
  await answerNextPayment({ answer: 'payee-unknown' });
  await button(page, 'Start payment setup').click();
  await expect(page.getByTestId('payment-setup-note')).toContainText('You cannot go on just now.');
  for (const again of [false, true]) {
    if (again) await page.reload();
    await expect(title(page)).toHaveText('Being prepared.');
    await expect(page.getByTestId('payment-setup').getByRole('button')).toHaveCount(0);
  }
  await checkAccessibility();
  // the server refuses it too, whatever a page would send
  const path = `/contractors/${company.organizationId}/payment-setup`;
  for (const at of [path, `${path}/address`]) {
    expect(await api(company.admin, 'POST', at, {})).toMatchObject({
      status: 409,
      body: { error: { code: 'COMMERCE_PAYEE_SETUP_BEING_PREPARED' } },
    });
  }
});

test('AC: the provider says that the setup is finished: the page says so with the time of that answer, without a button and without the account', async ({
  page,
}) => {
  const company = await seedContractorAdmin();
  await standIn(page);
  await openPayouts(page, company.admin);
  const account = await answerNextPayment({ answer: 'payee' });
  await button(page, 'Start payment setup').click();
  await expect(page).toHaveURL('https://provider.example/onboard/fixture');
  await page.goto('/payouts');
  await answerNextPayment({ answer: 'payee-finished' });
  const before = Date.now();
  await button(page, 'Continue payment setup').click();
  await expect(title(page)).toHaveText('Finished.');
  const answered = page.getByTestId('payment-setup-answered');
  await expect(answered).toContainText('Our payment provider last answered on');
  const at = Date.parse((await answered.locator('time').getAttribute('datetime')) ?? '');
  expect(Math.abs(at - before)).toBeLessThan(60_000);
  await expect(page.getByTestId('payment-setup').getByRole('button')).toHaveCount(0);
  expect(await page.content()).not.toContain(account);
});

test('AC: staff started it first: the company goes on with its own address, and a second administrator after the first was removed', async ({
  page,
}) => {
  const company = await seedContractorAdmin();
  const { organizationId } = company;
  await answerNextPayment({ answer: 'payee' });
  data(
    await api(company.staff, 'POST', `/manage/payees/${organizationId}/onboarding`, {
      reason: 'the company asked for help',
    }),
    201,
    'startPayeeOnboarding',
  );
  const path = `/contractors/${organizationId}/payment-setup`;
  expect(await api(company.admin, 'POST', path, {})).toMatchObject({
    status: 409,
    body: { error: { code: 'COMMERCE_PAYEE_ALREADY_ONBOARDED' } },
  });

  const second = await join(company, 'contractor_admin');
  const { members } = data<{ members: { organization_membership_id: string }[] }>(
    await api(second.principal, 'GET', `/organizations/${organizationId}/members`),
    200,
    'listOrganizationMembers',
  );
  const first = members.find((m) => m.organization_membership_id !== second.membershipId);
  data(
    await api(
      second.principal,
      'POST',
      `/organizations/${organizationId}/members/${String(first?.organization_membership_id)}/remove`,
      {},
    ),
    200,
    'removeOrganizationMember',
  );
  expect((await api(company.admin, 'POST', `${path}/address`, {})).status).toBe(403);

  await standIn(page);
  await openPayouts(page, second.principal);
  const next = await answerNextPayment({ answer: 'setup-page' });
  await button(page, 'Continue payment setup').click();
  await expect(page).toHaveURL(`https://provider.example/onboard/${next}`);
});

test("AC: the real server refuses a technician of the company, another company's administrator, a homeowner and staff", async () => {
  const company = await seedContractorAdmin();
  const other = await seedContractorAdmin('Other Plumbing LLC');
  const path = `/contractors/${company.organizationId}/payment-setup`;
  expect((await api(company.admin, 'GET', path)).status).toBe(200);
  const technician = (await join(company, 'technician')).principal;
  for (const who of [technician, other.admin, await mintPrincipal('homeowner'), company.staff]) {
    expect((await api(who, 'GET', path)).status).toBe(403);
    expect((await api(who, 'POST', path, {})).status).toBe(403);
    expect((await api(who, 'POST', `${path}/address`, {})).status).toBe(403);
  }
});
