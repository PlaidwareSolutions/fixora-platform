import { type Locator, type Page, expect } from '@playwright/test';

import { expectAccessible, expectReflow } from '../baseline-checks';
import { CredentialStub, ONBOARDING_ME, contractorId } from '../credential-stub';
import {
  DISCONNECTED,
  type MeAnswer,
  expectConsoleErrors,
  recordBrowserRequests,
  signInWithEmailCode,
  stub,
  test,
} from '../fixtures';
import { PaymentStub, meWith } from '../payment-stub';
import { holdAll, quiet } from '../place-checks';

/**
 * The start of a company's setup at the payment provider (FIX-OPSW-008; G-COM-002-7; test money only), on
 * the company's page, in a real browser against stubs. Rule R-1: no provider.
 */
const COMPANY = contractorId(1);
const PAGE = `/ops/credentials/companies/${COMPANY}`;
const PATH = `/api/v1/manage/payees/${COMPANY}/onboarding`;
const ADDRESS = 'https://setup.example.test/s/ONE-TIME-SECRET';
const SECOND = 'https://setup.example.test/s/ONE-TIME-OTHER';
const REASON = 'The company asked to be paid';
const REFUSED = /Failed to load resource/;
const { permissions } = (ONBOARDING_ME.body as { data: { permissions: string[] } }).data;
const LEAD = meWith([...permissions, 'payee.onboard', 'payment.staff-read']);

const START = /^Start the payment setup$/;
const START_AGAIN = /^Start the payment setup again$/;
const NEW_ADDRESS = /^Make a new setup address$/;

const section = (page: Page): Locator => page.locator('[data-section="setup-address"]');
const address = (page: Page): Locator => page.getByTestId('setup-address');
const refusal = (page: Page): Locator => section(page).locator('[data-refusal]');
const heading = (page: Page, name: RegExp): Locator => section(page).getByRole('heading', { name });
const starts = (ps: PaymentStub) => ps.requestsTo(/^POST .*\/onboarding$/);

async function enter(
  page: Page,
  set: (ps: PaymentStub) => void,
  me: MeAnswer = LEAD,
  readsCompany = true,
): Promise<PaymentStub> {
  const ps = new PaymentStub();
  ps.companySetup = 'NOT_STARTED';
  set(ps);
  const cs = new CredentialStub();
  cs.companyReadAllowed = readsCompany;
  const stubs = await stub(page, me);
  stubs.handler = (request) =>
    request.path.startsWith('/api/v1/manage/payees/') ? ps.handler(request) : cs.handler(request);
  await page.goto(PAGE);
  await signInWithEmailCode(page);
  await expect(
    page.getByTestId(readsCompany ? 'company-name' : 'company-not-permitted'),
  ).toBeVisible();
  return ps;
}

async function press(page: Page): Promise<void> {
  await section(page).getByLabel('Reason (required)').fill(REASON);
  await section(page).getByRole('button', { name: 'Review and confirm' }).click();
  await section(page)
    .getByRole('button', { name: /^Confirm: / })
    .click();
}

test('a company without an account: started once with a reason, the address is shown once, and a new one is offered after', async ({
  page,
}) => {
  const logs: string[] = [];
  page.on('console', (message) => logs.push(message.text()));
  const seen = recordBrowserRequests(page);
  const ps = await enter(page, (s) => {
    s.setupStarts = [ADDRESS];
    s.setupAddresses = [SECOND];
  });
  await expect(heading(page, START)).toBeVisible();
  await expect(section(page)).toContainText('no account at the payment provider yet');
  await expect(section(page)).toContainText('Test money only');
  await expect(heading(page, NEW_ADDRESS)).toHaveCount(0);
  await expect(section(page).getByRole('button', { name: 'Review and confirm' })).toBeDisabled();
  await expectAccessible(page, 'before the start');
  await section(page).getByLabel('Reason (required)').fill(REASON);
  await section(page).getByRole('button', { name: 'Review and confirm' }).click();
  const statement = page.getByTestId('start-company-setup-statement');
  await expect(statement).toContainText('enters its details on the provider’s own pages');
  await expect(statement).toContainText('The address is shown once');
  await expect(statement).toContainText('only after the provider says that its setup is finished');
  await expect(statement).toContainText('another staff member must');
  await expect(statement).toContainText('This moves no money');
  await expect(statement).toContainText('sign-in from the last 15 minutes. Test money only');
  await expectAccessible(page, 'the confirmation');
  expect(starts(ps)).toHaveLength(0);
  await section(page)
    .getByRole('button', { name: /^Confirm: / })
    .click();
  await expect(address(page)).toHaveValue(ADDRESS);

  // the page read the setup again: the start is gone, the address stays
  await expect(heading(page, NEW_ADDRESS)).toBeVisible();
  await expect(heading(page, START)).toHaveCount(0);
  await expect(address(page)).toHaveValue(ADDRESS);
  await expect(section(page).getByLabel('Reason (required)')).toHaveValue('');
  await expect(page.locator('a[href*="ONE-TIME"]')).toHaveCount(0);
  await expectAccessible(page, 'the address');
  await expectReflow(page);
  await press(page);
  await expect(address(page)).toHaveValue(SECOND);
  await expect(address(page)).toHaveCount(1);
  await page.getByRole('button', { name: 'Done, I have the address' }).click();
  expect(await page.content()).not.toContain('ONE-TIME');

  expect(logs.join('\n')).toContain('start_company_setup:ok');
  expect(logs.join('\n')).not.toMatch(/ONE-TIME|00000601|asked to be paid/);
  expect(seen.map((r) => r.url).join('\n')).not.toContain('ONE-TIME');
  expect(starts(ps).map((r) => [r.path, r.body, r.key])).toEqual([
    [PATH, { reason: REASON }, undefined],
  ]);
  expect(ps.violations).toEqual([]);
});

test('switched off in this environment: said in words, with no form and no button', async ({
  page,
}) => {
  const ps = await enter(page, (s) => {
    s.companySetup = 'NOT_AVAILABLE';
  });
  await expect(section(page)).toContainText('switched off in this environment');
  await expect(section(page).getByRole('button')).toHaveCount(0);
  await expect(section(page).getByRole('textbox')).toHaveCount(0);
  await expectAccessible(page, 'switched off');
  await expectReflow(page);
  expect(ps.violations).toEqual([]);
});

test('the account is there but no address can be made here: said in words, with no button', async ({
  page,
}) => {
  const ps = await enter(page, (s) => {
    s.companySetup = 'HAS_ACCOUNT';
    s.addressesAvailable = false;
  });
  await expect(section(page)).toContainText(
    'has its account at the payment provider. Fixora can pay it only after the provider says its setup is finished',
  );
  await expect(section(page)).toContainText('No setup address can be made here');
  await expect(section(page).getByRole('button')).toHaveCount(0);
  await expect(section(page).getByRole('textbox')).toHaveCount(0);
  await expectAccessible(page, 'no address here');
  expect(ps.violations).toEqual([]);
});

test('an open item comes first: the way to it, and no start', async ({ page }) => {
  await enter(page, (s) => {
    s.companySetup = 'NEEDS_PERSON';
  });
  await expect(section(page)).toContainText('An open item about this company’s account');
  await expect(section(page).getByRole('link', { name: 'payments page' })).toHaveAttribute(
    'href',
    '/ops/payments',
  );
  await expect(section(page).getByRole('button')).toHaveCount(0);
  await expectAccessible(page, 'an open item');
});

test('the provider did not take it: the page says so and offers the same request again', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED);
  const ps = await enter(page, (s) => {
    s.setupStarts = ['COMMERCE_PAYEE_ONBOARDING_UNAVAILABLE', ADDRESS];
  });
  await press(page);
  await expect(refusal(page)).toContainText('did not start this time');
  await expect(refusal(page)).toContainText('no second account is made');
  await expect(refusal(page)).toContainText('If it is refused again, tell the commerce lead');
  await expect(heading(page, START_AGAIN)).toBeVisible();
  await expect(section(page)).toContainText('repeats the same request');
  await expect(section(page).getByLabel('Reason (required)')).toHaveValue(REASON);
  await expectAccessible(page, 'not taken');
  await press(page);
  await expect(address(page)).toHaveValue(ADDRESS);
  await expect(refusal(page)).toHaveCount(0);
  expect(starts(ps)).toHaveLength(2);
  expect(ps.violations).toEqual([]);
});

test('an unclear answer: a person settles it first, and the start is gone', async ({ page }) => {
  expectConsoleErrors(REFUSED);
  await enter(page, (s) => {
    s.setupStarts = ['COMMERCE_PAYEE_ONBOARDING_HELD'];
  });
  await press(page);
  await expect(refusal(page)).toContainText('comes first');
  await expect(section(page).getByRole('link', { name: 'payments page' })).toBeVisible();
  await expect(section(page).getByRole('button')).toHaveCount(0);
});

test('a lost answer: not sent again by itself, and the page goes on with what the server holds', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED);
  const ps = await enter(page, (s) => {
    s.setupStarts = [ADDRESS];
    s.setupAddresses = [SECOND];
    s.loseAnswers = 1;
  });
  await press(page);
  await expect(refusal(page)).toContainText('may have been made');
  await expect(address(page)).toHaveCount(0);
  // the account is there, so a second start is not offered
  await expect(heading(page, NEW_ADDRESS)).toBeVisible();
  await expect(heading(page, /^Start/)).toHaveCount(0);
  await press(page);
  await expect(address(page)).toHaveValue(SECOND);
  expect(starts(ps)).toHaveLength(1);
});

test('the account without an address: said, and a new one can be made', async ({ page }) => {
  await enter(page, (s) => {
    s.setupStarts = ['NO_ADDRESS'];
  });
  await press(page);
  await expect(page.getByTestId('done')).toContainText('has its account now, but no usable');
  await expect(heading(page, NEW_ADDRESS)).toBeVisible();
});

for (const [code, text] of [
  ['COMMERCE_PRECONDITION_NOT_MET', 'Another staff member must do this setup'],
  ['AUTH_FORBIDDEN', 'you belong to this company'],
] as const) {
  test(`${code}: said in words, and the reason is kept`, async ({ page }) => {
    expectConsoleErrors(REFUSED);
    const ps = await enter(page, (s) => {
      s.setupStarts = [code];
    });
    await press(page);
    await expect(refusal(page)).toContainText(text);
    await expect(refusal(page)).not.toContainText('SERVER PROSE');
    await expect(section(page).getByLabel('Reason (required)')).toHaveValue(REASON);
    await expectAccessible(page, code);
    expect(starts(ps)).toHaveLength(1);
    expect(ps.violations).toEqual([]);
  });
}

test('somebody else started it meanwhile: no second account, and a new address is offered', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED);
  const ps = await enter(page, () => undefined);
  await expect(heading(page, START)).toBeVisible();
  ps.companySetup = 'HAS_ACCOUNT';
  await press(page);
  await expect(refusal(page)).toContainText('has its account already');
  await expect(heading(page, NEW_ADDRESS)).toBeVisible();
});

test('an old sign-in: asked for once, the reason is kept, and nothing was started', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED);
  const ps = await enter(page, (s) => {
    s.setupStarts = [ADDRESS];
    s.recentSignIn = false;
  });
  await press(page);
  await expect(page.getByLabel('Work email')).toBeVisible();
  ps.recentSignIn = true;
  expect(ps.companySetup).toBe('NOT_STARTED');
  await signInWithEmailCode(page);
  await expect(section(page).getByLabel('Reason (required)')).toHaveValue(REASON);
  await press(page);
  await expect(address(page)).toHaveValue(ADDRESS);
});

test('the setup cannot be read: no form until it is, and Refresh reads it', async ({ page }) => {
  expectConsoleErrors(REFUSED);
  const ps = await enter(page, (s) => {
    s.failAll = {
      match: /^GET .*\/onboarding$/,
      answer: {
        status: 403,
        body: {
          error: { code: 'AUTH_FORBIDDEN', message: 'SERVER PROSE', retryable: false, details: {} },
        },
      },
    };
  });
  await expect(refusal(page)).toContainText('cannot see or start its payment setup');
  await expect(section(page).getByRole('button')).toHaveCount(0);
  await expectAccessible(page, 'not read');
  ps.failAll = undefined;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(heading(page, START)).toBeVisible();
  await expect(refusal(page)).toHaveCount(0);
});

test('an account that may not read the company: Refresh reads the setup again all the same', async ({
  page,
}) => {
  expectConsoleErrors(REFUSED);
  const ps = await enter(page, () => undefined, LEAD, false);
  await expect(heading(page, START)).toBeVisible();
  // somebody else started it meanwhile
  ps.companySetup = 'HAS_ACCOUNT';
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(heading(page, NEW_ADDRESS)).toBeVisible();
  await expect(heading(page, START)).toHaveCount(0);
});

test('offline the start is off and the reason is kept', async ({ page, context }) => {
  expectConsoleErrors(DISCONNECTED);
  await enter(page, () => undefined);
  await section(page).getByLabel('Reason (required)').fill(REASON);
  await context.setOffline(true);
  await expect(section(page).getByRole('button', { name: 'Review and confirm' })).toBeDisabled();
  await context.setOffline(false);
  await expect(section(page).getByRole('button', { name: 'Review and confirm' })).toBeEnabled();
  await expect(section(page).getByLabel('Reason (required)')).toHaveValue(REASON);
});

const button = (page: Page) => section(page).getByRole('button', { name: 'Review and confirm' });
const comesBack = (page: Page): Promise<void> =>
  page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });

for (const [what, readAgain] of [
  ['coming back to the browser tab', comesBack],
  ['Refresh', (page: Page) => page.getByRole('button', { name: 'Refresh' }).click()],
] as const) {
  test(`${what}: the start is off until the setup is read again, not only the company`, async ({
    page,
  }) => {
    await enter(page, () => undefined);
    await section(page).getByLabel('Reason (required)').fill(REASON);
    await expect(button(page)).toBeEnabled();
    const setup = await holdAll(page, (url) => url.pathname === PATH);
    await readAgain(page);
    await expect.poll(setup.asked).toBe(1);
    await quiet(page);
    await expect(button(page)).toBeDisabled();
    await setup.letGo();
    await expect(button(page)).toBeEnabled();
    await expect(section(page).getByLabel('Reason (required)')).toHaveValue(REASON);
  });
}

for (const [what, path] of [
  ['the company', /\/contractors\/[^/]+$/],
  ['the setup', /\/payees\/[^/]+\/onboarding$/],
] as const) {
  test(`${what} cannot be read on coming back: the start is off until it can`, async ({ page }) => {
    expectConsoleErrors(REFUSED);
    await enter(page, () => undefined);
    await section(page).getByLabel('Reason (required)').fill(REASON);
    await expect(button(page)).toBeEnabled();
    let failed = 0;
    const fails = (url: URL): boolean => path.test(url.pathname);
    await page.route(fails, (route) => {
      failed += 1;
      return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
    });
    await comesBack(page);
    await expect.poll(() => failed).toBeGreaterThan(0);
    await quiet(page);
    await expect(button(page)).toBeDisabled();
    await page.unroute(fails);
    await comesBack(page);
    await expect(button(page)).toBeEnabled();
  });
}

test('without the key to start it the section is not there', async ({ page }) => {
  await enter(page, () => undefined, meWith([...permissions, 'payment.staff-read']));
  await expect(section(page)).toHaveCount(0);
});
