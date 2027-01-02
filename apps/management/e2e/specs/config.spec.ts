import { type Page, expect } from '@playwright/test';

import { ADMIN_B, ConfigStub, NO_CONFIG_ME, configMe } from '../config-stub';
import { axe, expectConsoleErrors, signInWithEmailCode, signOut, stub, test } from '../fixtures';
import { ME_ID } from '../geography-stub';
import { comesBack } from '../place-checks';

/**
 * The support contact page in a real browser (FIX-MGMT-008 Part 2): two people take a contact from
 * draft to use and back, what is refused before it is sent, and what the live service refuses. The API
 * is the stateful config stub. Rule R-1: stubs only.
 */
const PATH = '/manage/config';
const FIRST = {
  phone: '+15125550142',
  email: 'support@fixora.example',
  hours: 'Monday to Friday, 8 am to 6 pm',
  placeholder: true,
};

async function enter(page: Page, cs: ConfigStub, actor: string = ME_ID) {
  cs.actor = actor;
  const stubs = await stub(page, configMe(actor));
  stubs.handler = cs.handler;
  await page.goto(PATH);
  await signInWithEmailCode(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Support contact' })).toBeVisible();
  await expect(page.getByTestId('contact-now')).toBeVisible();
}
async function switchPerson(page: Page, cs: ConfigStub, actor: string) {
  await signOut(page);
  await enter(page, cs, actor);
}
const now = (page: Page) => page.getByTestId('contact-now');
const coming = (page: Page) => page.getByTestId('contact-coming');
const panel = (page: Page, title: string) =>
  page.locator('[data-action]').filter({ has: page.getByRole('heading', { name: title }) });

async function openPanel(page: Page, title: string) {
  const heading = panel(page, title).getByRole('heading', { name: title });
  if (!(await panel(page, title).getByLabel('Why? (kept in the history)').isVisible()))
    await heading.click();
}
async function confirm(page: Page, title: string) {
  await openPanel(page, title);
  const form = panel(page, title);
  await form.getByLabel('Why? (kept in the history)').fill('Demo contact');
  await form.getByRole('button', { name: 'Review and confirm' }).click();
  await form.getByRole('button', { name: `Confirm: ${title}` }).click();
}
async function write(page: Page, title: string, phone: string, hours: string) {
  await openPanel(page, title);
  await page.getByLabel('Phone number').fill(phone);
  await page.getByLabel('Email address').fill('support@fixora.example');
  await page.getByLabel('Hours', { exact: true }).fill(hours);
  await confirm(page, title);
  await expect(page.getByTestId('outcome')).toContainText('The draft was saved');
}

test('two people take a contact from draft to use, and the earlier one comes back the same way; axe', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const cs = new ConfigStub();
  await enter(page, cs);
  await expect(now(page)).toContainText('No contact yet');
  await expect(page.getByTestId('guard')).toContainText('Only example contacts');

  await write(page, 'Set a contact', '512-555-0142', FIRST.hours);
  expect(cs.changes[0]?.value).toEqual(FIRST);
  await expect(coming(page)).toContainText('Draft');
  await expect(coming(page)).toContainText('(512) 555-0142');
  await confirm(page, 'Make ready for approval');
  await expect(coming(page)).toContainText('Waits for approval');
  // its author is told who has to act, and is offered no approval
  await expect(page.getByTestId('contact-waits')).toContainText('another administrator');
  await expect(panel(page, 'Approve this contact')).toHaveCount(0);
  await axe(page);

  await switchPerson(page, cs, ADMIN_B);
  await expect(coming(page)).toContainText('Written by another administrator');
  await confirm(page, 'Approve this contact');
  await expect(coming(page)).toContainText('Approved, not in use yet');
  await expect(now(page)).toContainText('No contact yet');
  await confirm(page, 'Start using this contact');
  await expect(page.getByTestId('outcome')).toContainText('The contact is in use');
  await expect(now(page)).toContainText('(512) 555-0142');
  await expect(now(page)).toContainText('An example (Placeholder)');
  await expect(coming(page)).toHaveCount(0);

  await write(page, 'Change the contact', '(713) 555-0110', 'Every day, 7 am to 9 pm');
  await confirm(page, 'Make ready for approval');
  await expect(coming(page)).toContainText('Waits for approval');
  await switchPerson(page, cs, ME_ID);
  await confirm(page, 'Approve this contact');
  await expect(coming(page)).toContainText('Approved, not in use yet');
  await confirm(page, 'Start using this contact');
  await expect(now(page)).toContainText('(713) 555-0110');

  await openPanel(page, 'Go back to the contact before this one');
  await expect(panel(page, 'Go back to the contact before this one')).toContainText(
    '(512) 555-0142',
  );
  await confirm(page, 'Go back to the contact before this one');
  await expect(coming(page)).toContainText('The contact used before, again.');
  await expect(now(page)).toContainText('(713) 555-0110');
  expect(cs.changes[2]).toMatchObject({ kind: 'rollback', value: FIRST, status: 'DRAFT' });
  await axe(page);
  expect(cs.violations).toEqual([]);
});

test('what could be somebody’s real number or address, and long hours, are refused before sending', async ({
  page,
}) => {
  const cs = new ConfigStub();
  await enter(page, cs);
  await openPanel(page, 'Set a contact');
  const form = panel(page, 'Set a contact');
  await page.getByLabel('Phone number').fill('999-234-5678');
  await page.getByLabel('Email address').fill('help@fixora.zz');
  await page.getByLabel('Hours', { exact: true }).fill('See https://fixora.example');
  await form.getByLabel('Why? (kept in the history)').fill('x');
  await expect(form).toContainText('somebody’s real number');
  await expect(form).toContainText('somebody’s real address');
  await expect(form).toContainText('one short line');
  await expect(form.getByRole('button', { name: 'Review and confirm' })).toBeDisabled();
  await axe(page);
  expect(cs.requests.filter(({ method }) => method === 'POST')).toEqual([]);
});

test('where examples are not accepted the approval says so and cannot be sent; throwing it away can', async ({
  page,
}) => {
  const cs = new ConfigStub();
  await enter(page, cs);
  await write(page, 'Set a contact', '512-555-0142', FIRST.hours);
  await confirm(page, 'Make ready for approval');
  await expect(coming(page)).toContainText('Waits for approval');
  cs.examplesAccepted = false;
  await switchPerson(page, cs, ADMIN_B);
  const approve = panel(page, 'Approve this contact');
  await expect(approve).toContainText('The live service does not accept example contacts');
  await approve.getByLabel('Why? (kept in the history)').fill('x');
  await expect(approve.getByRole('button', { name: 'Review and confirm' })).toBeDisabled();
  await confirm(page, 'Throw this contact away');
  await expect(page.getByTestId('outcome')).toContainText('The contact was thrown away');
  await expect(now(page)).toContainText('No contact yet');
});

test('where examples are not accepted no contact is offered to be set, and the page says why', async ({
  page,
}) => {
  const cs = new ConfigStub();
  cs.examplesAccepted = false;
  await enter(page, cs);
  await expect(page.getByTestId('contact-examples-only')).toContainText(
    'A new contact cannot be entered here yet',
  );
  await expect(panel(page, 'Set a contact')).toHaveCount(0);
  // no group that a screen reader would announce with nothing in it
  const group = page.getByRole('group', { name: 'Changes to the contact' });
  await expect(group).toHaveCount(0);
  await axe(page);
  // two examples from before: neither a change nor the way back is offered
  for (const since of ['2026-12-01T10:00:00.000Z', '2026-12-02T10:00:00.000Z'])
    cs.versions.push({ value: FIRST, since });
  await page.reload();
  await expect(now(page)).toContainText('(512) 555-0142');
  await expect(page.getByTestId('contact-examples-only')).toContainText(
    'A new contact cannot be entered here yet: this page',
  );
  await expect(panel(page, 'Change the contact')).toHaveCount(0);
  await expect(panel(page, 'Go back to the contact before this one')).toHaveCount(0);
  await expect(group).toHaveCount(0);
  // the contact before this one is no example: going back to it is the one thing offered
  const [first] = cs.versions;
  if (first === undefined) throw new Error('no contact was in use');
  first.value = { ...FIRST, placeholder: false };
  await page.reload();
  await expect(group.locator('[data-action]')).toHaveCount(1);
  await expect(panel(page, 'Go back to the contact before this one')).toBeVisible();
  await expect(page.getByTestId('contact-examples-only')).toBeVisible();
});

test('who may write but not decide sees no empty group of steps while a contact waits', async ({
  page,
}) => {
  const cs = new ConfigStub();
  await enter(page, cs);
  await write(page, 'Set a contact', '512-555-0142', FIRST.hours);
  const steps = page.getByRole('group', { name: 'Steps for the new contact' });
  await expect(steps).toBeVisible();
  const [change] = cs.changes;
  if (change === undefined) throw new Error('no change was drafted');
  change.status = 'VALIDATED';
  await signOut(page);
  const stubs = await stub(
    page,
    configMe(ME_ID, ['policy-version.read', 'business-setting.read', 'business-setting.draft']),
  );
  stubs.handler = cs.handler;
  await page.goto(PATH);
  await signInWithEmailCode(page);
  await expect(page.getByTestId('contact-waits')).toBeVisible();
  await expect(steps).toHaveCount(0);
});

test('a contact somebody else moved on is read again, and an old sign-in is asked for in place', async ({
  page,
}) => {
  expectConsoleErrors(/Failed to load resource/);
  const cs = new ConfigStub();
  await enter(page, cs);
  await write(page, 'Set a contact', '512-555-0142', FIRST.hours);
  const [change] = cs.changes;
  if (change === undefined) throw new Error('no change was drafted');
  // The page's own read after the save has to come first, or it already shows the other person's step.
  await expect(panel(page, 'Make ready for approval')).toBeVisible();
  change.version = 2;
  change.status = 'VALIDATED';
  change.drafted_by = ADMIN_B;
  await confirm(page, 'Make ready for approval');
  await expect(page.locator('[data-refusal="conflict"]')).toContainText('Somebody else changed');
  await expect(coming(page)).toContainText('Waits for approval');
  cs.recentSignIn = false;
  await confirm(page, 'Approve this contact');
  await expect(page.getByLabel('Work email')).toBeVisible();
  expect(change.status).toBe('VALIDATED');
});

test('at phone width nothing is cut off', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const cs = new ConfigStub();
  cs.versions.push({ value: FIRST, since: '2026-12-29T10:00:00.000Z' });
  await enter(page, cs);
  await openPanel(page, 'Change the contact');
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  await expect(now(page).getByRole('definition').first()).toHaveText('(512) 555-0142');
  await page.screenshot({ path: test.info().outputPath('phone.png'), fullPage: true });
  await axe(page);
});

test('without its permission the page is refused and nothing is read', async ({ page }) => {
  const cs = new ConfigStub();
  const stubs = await stub(page, NO_CONFIG_ME);
  stubs.handler = cs.handler;
  await page.goto(PATH);
  await signInWithEmailCode(page);
  await expect(page.getByText('You do not have access to this page')).toBeVisible();
  expect(cs.requests).toEqual([]);
});

test('an open step to go back ends when another contact is in use', async ({ page }) => {
  const cs = new ConfigStub();
  const use = (phone: string): void => {
    cs.versions.push({ value: { ...FIRST, phone }, since: '2026-12-29T10:00:00.000Z' });
  };
  use('+15125550142');
  use('+17135550110');
  await enter(page, cs);
  const title = 'Go back to the contact before this one';
  await openPanel(page, title);
  const form = panel(page, title);
  await form.getByLabel('Why? (kept in the history)').fill('Demo contact');
  await form.getByRole('button', { name: 'Review and confirm' }).click();
  const statement = page.getByTestId('contact-back-statement');
  await expect(statement).toContainText('(512) 555-0142');
  use('+12105550133');
  await comesBack(page);
  await expect(now(page)).toContainText('(210) 555-0133');
  await expect(statement).toHaveCount(0);
  await expect(form.getByLabel('Why? (kept in the history)')).toHaveValue('Demo contact');
  expect(cs.changes).toEqual([]);
  expect(cs.violations).toEqual([]);
});
