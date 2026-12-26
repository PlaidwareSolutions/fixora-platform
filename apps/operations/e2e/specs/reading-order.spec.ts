import { type Page, expect } from '@playwright/test';

import { signInWithEmailCode, stub, test } from '../fixtures';
import { SCREENS } from '../screens';

/**
 * What a person must know before acting stands before the action, on a wide window and on a phone, and
 * is read without opening anything. Each case names what must be read and the actions it comes before.
 */

const WIDTHS = [1440, 1024, 390] as const;

async function open(page: Page, name: string): Promise<void> {
  const row = SCREENS.find((screen) => screen.page === name);
  if (row === undefined) throw new Error(`no screen ${name}`);
  const stubs = await stub(page, row.me);
  stubs.handler = row.handler();
  await page.goto(row.path);
  await signInWithEmailCode(page);
  await expect(page.locator(row.ready).first()).toBeVisible();
}

/** The step is one box: an inline one is drawn once for each line, over the line before. */
async function expectOneBox(page: Page, button: string): Promise<void> {
  await page.getByRole('button', { name: button, exact: true }).first().click();
  const step = page.getByRole('group', { name: `Confirm: ${button}` });
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await expect(step).toBeVisible();
    expect(await step.evaluate((el) => el.getClientRects().length), `${String(width)} px`).toBe(1);
  }
}

test('the confirm step of Take is one box', async ({ page }) => {
  await open(page, '/ops/queues/[queueId]');
  await expectOneBox(page, 'Take');
});
