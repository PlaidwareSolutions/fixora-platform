import type { Page } from '@playwright/test';

import {
  CONTRACTOR_ORIGIN,
  answerNextPayment,
  api,
  data,
  deliverNotice,
  drainOutbox,
  ensureNoticeTemplate,
  expect,
  mintPrincipal,
  registerFor,
  runEngagementJob,
  seedContractorAdmin,
  setEngagementConsumers,
  switchNoticesOn,
  test,
  tokenOf,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-CON-013 Part 3 against the REAL E2E composition, no stub: staff start the payment setup of a
 * company, the event reaches the real Engagement consumer, the real job delivers the notice, and the
 * administrator finds it in the Contractor app. The payment provider is the scripted fake (no Stripe
 * and no money); the worker's queue and its schedule are run on demand, as in `vs-010`.
 */
test.use({ baseURL: CONTRACTOR_ORIGIN });

test.beforeAll(() => setEngagementConsumers(true));
test.afterAll(() => setEngagementConsumers(false));

async function signIn(page: Page, principal: TestPrincipal): Promise<void> {
  await page.goto('/sign-in');
  await page.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/dashboard$/);
}
const menu = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const cards = (page: Page) => page.getByTestId('notification');

test('AC: staff start the setup: the administrator reads the notice, marks it and goes to the payouts page; a technician of the company gets nothing', async ({
  page,
  checkAccessibility,
}) => {
  const company = await seedContractorAdmin();
  await ensureNoticeTemplate(company.staff, 'PAYEE_SETUP_REQUESTED');
  const technician = await mintPrincipal('homeowner');
  await registerFor(technician);
  const issued = data<{ acceptance_link: string }>(
    await api(company.staff, 'POST', `/organizations/${company.organizationId}/invitations`, {
      role_keys: ['technician'],
    }),
    201,
    'inviteToOrganization',
  );
  data(
    await api(technician, 'POST', '/organization-invitations/accept', {
      token: tokenOf(issued.acceptance_link),
    }),
    200,
    'acceptOrganizationInvitation',
  );

  await answerNextPayment({ answer: 'payee' });
  data(
    await api(company.staff, 'POST', `/manage/payees/${company.organizationId}/onboarding`, {
      reason: 'the company asked for help',
    }),
    201,
    'startPayeeOnboarding',
  );
  await drainOutbox();
  await runEngagementJob('send');

  await signIn(page, company.admin);
  await menu(page).getByRole('link', { name: 'Notifications, 1 unread' }).click();
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page).getByRole('link', { name: 'Open your payment setup' })).toBeVisible();
  await checkAccessibility();
  await cards(page)
    .getByRole('button', { name: /^Mark as read/ })
    .click();
  await expect(cards(page).getByText('Marked as read.')).toBeFocused();
  await expect(menu(page).getByRole('link', { name: 'Notifications', exact: true })).toBeVisible();
  // the server holds it, not the page
  await page.reload();
  await expect(cards(page)).toHaveAttribute('data-read', 'true');
  await cards(page).getByRole('link', { name: 'Open your payment setup' }).click();
  await expect(page.getByTestId('payment-setup-title')).toHaveText('Your details are needed.');

  const theirs = data<{ notifications: unknown[] }>(
    await api(technician, 'GET', '/notifications'),
    200,
    'listNotifications',
  );
  expect(theirs.notifications).toEqual([]);
});

test('AC: a notice the administrator has as a homeowner is there as text, counted as in the menu, without a link', async ({
  page,
}) => {
  const company = await seedContractorAdmin();
  await ensureNoticeTemplate(company.staff, 'WORK_COMPLETED');
  await switchNoticesOn(company.admin, 'service_updates');
  await deliverNotice(company.admin, 'WORK_COMPLETED');
  await signIn(page, company.admin);
  await menu(page).getByRole('link', { name: 'Notifications, 1 unread' }).click();
  await expect(cards(page)).toHaveCount(1);
  await expect(cards(page)).toContainText('This is not about the company you see in this app.');
  await expect(cards(page).getByRole('link')).toHaveCount(0);
});
