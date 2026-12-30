import type { Page } from '@playwright/test';

import {
  CONTRACTOR_ORIGIN,
  answerNextPayment,
  api,
  data,
  expect,
  mintPrincipal,
  seedContractorAdmin,
  test,
} from '../harness/index.js';
import type { TestPrincipal } from '../harness/index.js';

/**
 * FIX-CON-013 Part 1 against the REAL E2E composition: no `page.route` and no stub of the API origin. Staff start
 * the setup over the real API; the payment provider behind it is the scripted fake (no Stripe and no money). The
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
  const title = page.getByTestId('payment-setup-title');
  await expect(title).toHaveText('Not started.');
  const account = await answerNextPayment({ answer: 'payee' });
  data(
    await api(company.staff, 'POST', `/manage/payees/${company.organizationId}/onboarding`, {
      reason: 'fixture company for the payment setup card',
    }),
    201,
    'startPayeeOnboarding',
  );
  await page.reload();
  await expect(title).toHaveText('Your details are needed.');
  await expect(page.getByTestId('payment-setup-answered')).toHaveText(
    'We have not heard from our payment provider yet.',
  );
  expect(await page.content()).not.toContain(account);
  await checkAccessibility();
});

test("AC: the real server refuses another company's administrator, a homeowner and staff", async () => {
  const company = await seedContractorAdmin();
  const other = await seedContractorAdmin('Other Plumbing LLC');
  const path = `/contractors/${company.organizationId}/payment-setup`;
  expect((await api(company.admin, 'GET', path)).status).toBe(200);
  for (const who of [other.admin, await mintPrincipal('homeowner'), company.staff]) {
    expect((await api(who, 'GET', path)).status).toBe(403);
  }
});
