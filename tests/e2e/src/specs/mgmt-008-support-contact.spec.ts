import type { Page } from '@playwright/test';

import { PHONE, axe, structural } from '../harness/a11y-baseline.js';
import { checkMockedAnswer, takeContractViolations } from '../harness/contract-mocks.js';
import { API_ORIGIN, CONTRACTOR_ORIGIN, WEB_ORIGIN, expect, test } from '../harness/index.js';

/**
 * FIX-MGMT-008 Part 2 in a browser: the support pages of the homeowner and the contractor app show the
 * contact staff activated, at phone width, read through the accessibility tree.
 *
 * "None in use" runs on the real API. The other answers are mocked and held to the contract: how a
 * contact comes into use, and what the server shows of it, is proven against a real PostgreSQL in
 * `apps/api/src/business-settings.integration.test.ts`.
 */
const EXAMPLE = {
  phone: '+12025550142',
  email: 'support@fixora.example',
  hours: 'Monday to Friday, 8 am to 6 pm Central',
  placeholder: true,
};
// not an example, and still nothing that can be dialled or written to; long enough to need two lines
const LONG_EMAIL = 'support-for-customers-and-companies.example-region@fixora.zz';
const IN_USE = { ...EXAMPLE, phone: '+19992345678', email: LONG_EMAIL, placeholder: false };

const APPS = [
  { app: 'homeowner', origin: WEB_ORIGIN, title: 'Support' },
  { app: 'contractor', origin: CONTRACTOR_ORIGIN, title: 'Support' },
] as const;

async function answerWith(page: Page, origin: string, next: () => unknown): Promise<void> {
  await page.route(`${API_ORIGIN}/api/v1/support-contact`, async (route) => {
    const contact = next();
    const failed = contact === 'fail';
    const meta = { request_id: '66666666-6666-4666-8666-666666666666' };
    const body = failed
      ? { error: { code: 'INTERNAL_ERROR', message: 'x', retryable: true, details: {} }, meta }
      : { data: { support_contact: contact }, meta };
    const status = failed ? 500 : 200;
    await checkMockedAnswer(route.request(), status, body);
    await route.fulfill({
      status,
      contentType: 'application/json',
      headers: {
        'access-control-allow-origin': origin,
        'access-control-expose-headers': 'x-correlation-id',
        'x-correlation-id': route.request().headers()['x-correlation-id'] ?? 'c',
      },
      body: JSON.stringify(body),
    });
  });
}

async function accessible(page: Page): Promise<void> {
  expect(await axe(page)).toEqual([]);
  expect(await structural(page, true)).toEqual([]);
}

test.afterEach(() => {
  expect(takeContractViolations()).toEqual([]);
});

for (const { app, origin, title } of APPS) {
  test.describe(`the ${app} support page at phone width`, () => {
    test.use({ viewport: PHONE });
    const card = (page: Page) => page.getByRole('region', { name: 'Contact us' });

    test('no contact in use: it says so and shows no number (real API)', async ({ page }) => {
      await page.goto(`${origin}/support`);
      await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
      await expect(card(page)).toContainText('The support line is not open yet.');
      await expect(card(page).getByRole('link')).toHaveCount(0);
      expect(await card(page).textContent()).not.toMatch(/\d{3}/);
      await accessible(page);
    });

    test('the example contact is marked and is not a link', async ({ page }) => {
      await answerWith(page, origin, () => EXAMPLE);
      await page.goto(`${origin}/support`);
      await expect(card(page)).toMatchAriaSnapshot(`
        - region "Contact us":
          - heading "Contact us" [level=2]
          - term: Phone
          - definition: (202) 555-0142
          - term: Email
          - definition: support@fixora.example
          - term: Hours
          - definition: Monday to Friday, 8 am to 6 pm Central
          - paragraph: /These are examples\\..*\\(Placeholder\\)/
      `);
      await expect(card(page).getByRole('link')).toHaveCount(0);
      await accessible(page);
    });

    test('a contact that is no example is two links', async ({ page }) => {
      await answerWith(page, origin, () => IN_USE);
      await page.goto(`${origin}/support`);
      await expect(card(page).getByRole('link', { name: '(999) 234-5678' })).toHaveAttribute(
        'href',
        'tel:+19992345678',
      );
      await expect(card(page).getByRole('link', { name: LONG_EMAIL })).toHaveAttribute(
        'href',
        `mailto:${LONG_EMAIL}`,
      );
      await expect(card(page)).not.toContainText('Placeholder');
      await accessible(page);
    });

    test('a failed read keeps the page, shows no number and can be tried again', async ({
      page,
    }) => {
      let fails = true;
      await answerWith(page, origin, () => (fails ? 'fail' : EXAMPLE));
      await page.goto(`${origin}/support`);
      await expect(card(page).getByRole('alert')).toContainText(
        'We could not get our contact details just now, so none are shown.',
        { timeout: 15_000 },
      );
      await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
      expect(await card(page).textContent()).not.toMatch(/\d{3}/);
      await accessible(page);
      fails = false;
      await card(page).getByRole('button', { name: 'Try again' }).click();
      await expect(card(page)).toContainText('(202) 555-0142');
    });
  });
}
