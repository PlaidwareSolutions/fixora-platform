import { type Page, expect } from '@playwright/test';

import { CASE_AGENT_ME, CASE_ID, CaseStub } from '../case-stub';
import { type MeAnswer, type Stubs, holdReads, signInWithEmailCode, stub, test } from '../fixtures';
import {
  PAYMENTS_ME,
  PaymentStub,
  itemId,
  operationId,
  paymentId,
  stubItem,
  stubPayment,
  usd,
} from '../payment-stub';

/**
 * A person who went on to another field while a command was being sent keeps that field at the same height
 * in the window, whatever the answer does to the page above it: on the case, where every form is built
 * anew, and on the payment, where parts above get longer or go (FIX-OPSW-015 section 11). In a low and in
 * an ordinary window. Rule R-1: stubs only.
 */
const panel = (page: Page, id: string) => page.locator(`[data-action="${id}"]`);
const field = (page: Page, id: string) => page.locator(`[id="${id}"]`);
const topOf = (page: Page, id: string): Promise<number> =>
  field(page, id).evaluate((el) => el.getBoundingClientRect().top);

async function enter(page: Page, path: string, me: MeAnswer, handler: Stubs['handler']) {
  const stubs = await stub(page, me);
  stubs.handler = handler;
  await page.goto(path);
  await signInWithEmailCode(page);
}

/** Sends the filled form and holds its answer. */
async function send(page: Page, id: string, end: string): Promise<() => void> {
  await panel(page, id).getByRole('button', { name: 'Review and confirm' }).click();
  const letGo = await holdReads(page, end, 'POST');
  await panel(page, id)
    .getByRole('button', { name: /^Confirm: / })
    .click();
  return letGo;
}

/** The field has the focus and is where it was, to the pixel, and in the window. */
async function stays(page: Page, id: string, before: number): Promise<void> {
  await expect(field(page, id)).toBeFocused();
  await expect(field(page, id)).toBeInViewport();
  await expect.poll(async () => Math.abs((await topOf(page, id)) - before)).toBeLessThanOrEqual(2);
}

for (const height of [500, 800]) {
  for (const other of ['propose-kind', 'propose-reason', 'escalate-reason', 'assign-staff']) {
    test(`case, window of ${String(height)}: after a note "${other}" is where it was`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height });
      await enter(page, `/ops/cases/${CASE_ID}`, CASE_AGENT_ME, new CaseStub().handler);
      await field(page, 'note-text').fill('Called.');
      const letGo = await send(page, 'note', '/notes');
      await field(page, other).focus();
      await field(page, other).evaluate((el) => Object.assign(window, { was: el }));
      const before = await topOf(page, other);
      letGo();
      await expect(page.getByTestId('notes')).toContainText('Called.');
      await page.waitForFunction(
        (id) => document.getElementById(id) !== (window as unknown as { was: Element }).was,
        other,
      );
      await stays(page, other, before);
    });
  }

  for (const [sender, end, other] of [
    [`close-${itemId(1)}`, '/resolve', 'payment-refund-amount'],
    [`close-${itemId(1)}`, '/resolve', `close-${itemId(3)}-reason`],
    ['payment-refund', '/refunds', `close-${itemId(1)}-reason`],
  ] as const) {
    test(`payment, window of ${String(height)}: after "${sender}" the field "${other}" is where it was`, async ({
      page,
    }) => {
      const ps = new PaymentStub();
      ps.payments = [
        stubPayment(1, {
          state: 'CAPTURED',
          version: 5,
          capture: {
            id: operationId(90),
            amount: usd(30000),
            captured_at: '2026-12-20T11:00:00.000Z',
          },
          reconciliation_items: [stubItem(1), stubItem(3)],
        }),
      ];
      await page.setViewportSize({ width: 1280, height });
      await enter(page, `/ops/payments/${paymentId(1)}`, PAYMENTS_ME, ps.handler);
      if (sender === 'payment-refund') await field(page, 'payment-refund-amount').fill('10.00');
      await panel(page, sender).getByLabel('Reason (required)').fill('Checked the finished work');
      const tall = () => page.evaluate(() => document.documentElement.scrollHeight);
      const letGo = await send(page, sender, end);
      await field(page, other).focus();
      const [before, was] = [await topOf(page, other), await tall()];
      letGo();
      await expect(page.getByTestId('done')).toBeVisible();
      await expect.poll(tall).not.toBe(was);
      await stays(page, other, before);
    });
  }
}

test('a scroll of the person is never taken back: not by an answer, and typing brings the field into view', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  await enter(page, `/ops/cases/${CASE_ID}`, CASE_AGENT_ME, new CaseStub().handler);
  await field(page, 'note-text').fill('Called.');
  const letGo = await send(page, 'note', '/notes');
  await field(page, 'propose-kind').focus();
  await page.mouse.move(600, 250);
  await page.mouse.wheel(0, -700);
  await expect(field(page, 'propose-kind')).not.toBeInViewport();
  await expect
    .poll(async () => {
      const first = await topOf(page, 'propose-kind');
      await page.waitForTimeout(100);
      return (await topOf(page, 'propose-kind')) - first;
    })
    .toBe(0);
  const before = await topOf(page, 'propose-kind');
  letGo();
  await expect(page.getByTestId('notes')).toContainText('Called.');
  await expect
    .poll(async () => Math.abs((await topOf(page, 'propose-kind')) - before))
    .toBeLessThanOrEqual(2);

  // not even when the page changes in the same moment, before the browser has told of the scroll
  await page.evaluate(() => {
    window.scrollBy({ top: -100, behavior: 'instant' });
    document.querySelector('h1')?.append(' ');
  });
  await page.waitForTimeout(200);
  expect(Math.abs((await topOf(page, 'propose-kind')) - before - 100)).toBeLessThanOrEqual(2);

  await field(page, 'note-text').focus();
  await page.evaluate(() => {
    window.scrollTo(0, 0);
  });
  await expect(field(page, 'note-text')).not.toBeInViewport();
  await page.keyboard.type('More');
  await expect(field(page, 'note-text')).toBeInViewport();
  await expect(field(page, 'note-text')).toHaveValue('More');
});
