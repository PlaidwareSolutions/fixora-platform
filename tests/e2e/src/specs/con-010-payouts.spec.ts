import type { Page } from '@playwright/test';

import {
  CONTRACTOR_ORIGIN,
  api,
  data,
  expect,
  emailOf,
  mintPrincipal,
  registerFor,
  seedContractorAdmin,
  test,
  tokenOf,
} from '../harness/index.js';
import type { Company, TestPrincipal } from '../harness/index.js';

/**
 * FIX-CON-010 against the REAL E2E composition (Commerce composed since FIX-TECH-013): no
 * `page.route` and no stub of the API origin anywhere in this file. The company's administrator is
 * seeded over the real API; the real `listContractorPayouts` answer is the oracle. No payout can
 * exist in any environment yet (G-COM-002-6), so the administrator sees "No payout recorded yet"
 * and nothing to export; the payout states are `con-010-payouts-states.spec.ts`. A technician of
 * the company and another company's administrator are refused by the real server.
 */
test.use({ baseURL: CONTRACTOR_ORIGIN });

async function signIn(page: Page, principal: TestPrincipal): Promise<void> {
  await page.goto('/sign-in');
  await page.getByLabel('Test sign-in token (development only)').fill(principal.token);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/dashboard$/);
}

/** A registered person who joins the company with the technician role through a real invitation. */
async function technicianMember(company: Company): Promise<TestPrincipal> {
  const person = await mintPrincipal('homeowner');
  await registerFor(person);
  const issued = data<{ acceptance_link: string }>(
    await api(company.staff, 'POST', `/organizations/${company.organizationId}/invitations`, {
      role_keys: ['technician'],
      invited_email: emailOf(person),
    }),
    201,
    'inviteToOrganization',
  );
  data(
    await api(person, 'POST', '/organization-invitations/accept', {
      token: tokenOf(issued.acceptance_link),
    }),
    200,
    'acceptOrganizationInvitation',
  );
  return person;
}

test.describe('FIX-CON-010: the payout report (unmocked)', () => {
  test("the administrator sees the server's answer: no payout recorded yet, nothing to export", async ({
    page,
    checkAccessibility,
  }) => {
    const company = await seedContractorAdmin();
    const answer = data<{ contractor_id: string; payouts: unknown[] }>(
      await api(company.admin, 'GET', `/contractors/${company.organizationId}/payouts`),
      200,
      'listContractorPayouts',
    );
    expect(answer.contractor_id).toBe(company.organizationId);
    expect(answer.payouts).toEqual([]);
    await signIn(page, company.admin);
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Payouts' })
      .click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Payouts');
    await expect(page.getByTestId('payouts-empty')).toHaveText('No payout recorded yet.');
    await expect(page.getByRole('button', { name: 'Export CSV' })).toHaveCount(0);
    await checkAccessibility();
  });

  test("the real server refuses a technician of the company and another company's administrator", async ({
    page,
  }) => {
    const company = await seedContractorAdmin();
    const other = await seedContractorAdmin('Other Plumbing LLC');
    const tech = await technicianMember(company);
    const path = `/contractors/${company.organizationId}/payouts`;
    for (const who of [tech, other.admin]) {
      const refused = await api(who, 'GET', path);
      expect(refused.status).toBe(403);
    }
    // the technician's screen offers no entry and shows the refusal
    await signIn(page, tech);
    await expect(page.getByRole('link', { name: 'Payouts' })).toHaveCount(0);
    await page.goto('/payouts');
    await expect(page.locator('main [data-state="forbidden"]')).toBeVisible();
  });
});
