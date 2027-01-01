import { type Page, expect } from '@playwright/test';

import { signInWithEmailCode, stub, test } from '../fixtures';
import { AGENT_ID, CaseStub } from '../case-stub';
import { SCREENS } from '../screens';

/**
 * What a person must know before acting stands before the action, on a wide window and on a phone, and
 * is read without opening anything. Each case names what must be read and the actions it comes before.
 */

const WIDTHS = [1440, 1024, 390] as const;

async function open(page: Page, name: string, cs?: CaseStub): Promise<void> {
  const row = SCREENS.find((screen) => screen.page === name);
  if (row === undefined) throw new Error(`no screen ${name}`);
  const stubs = await stub(page, row.me);
  stubs.handler = cs?.handler ?? row.handler();
  await page.goto(row.path);
  await signInWithEmailCode(page);
  await expect(page.locator(row.ready).first()).toBeVisible();
}

/** The step is one box: an inline one is drawn once for each line, over the line before. */
async function expectOneBox(page: Page, button: string): Promise<void> {
  await page
    .getByRole('button', { name: new RegExp(`^${button}: case `) })
    .first()
    .click();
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

/** Each section is there, in view of its own, and ends above the first action. */
async function expectBefore(page: Page, sections: readonly string[], action: string) {
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    const first = await page.locator(`[data-section="${action}"]`).boundingBox();
    for (const name of sections) {
      const section = page.locator(`[data-section="${name}"]`);
      await expect(section).toBeVisible();
      const box = await section.boundingBox();
      expect(
        (box?.y ?? Infinity) + (box?.height ?? 0),
        `${name} at ${String(width)} px`,
      ).toBeLessThanOrEqual(first?.y ?? 0);
    }
  }
}

test('a claim: its evidence and steps before the actions', async ({ page }) => {
  await open(page, '/ops/claims/[claimId]');
  await expectBefore(page, ['evidence', 'steps'], 'actions');
});

test('a request: its candidates and work orders before the actions', async ({ page }) => {
  await open(page, '/ops/dispatch/[requestId]');
  await expectBefore(page, ['candidates', 'work-orders'], 'actions');
});

test('a case: its escalations and notes before the actions', async ({ page }) => {
  const cs = new CaseStub();
  cs.state = 'ESCALATED';
  cs.escalations.push({
    id: '71000000-0000-4000-8000-000000000001',
    escalated_by_user_id: AGENT_ID,
    reason_code: 'CUSTOMER_COMPLAINT',
    escalated_at: '2026-12-01T10:02:00.000Z',
  });
  await open(page, '/ops/cases/[caseId]', cs);
  await expectBefore(page, ['escalations', 'notes'], 'case-actions');
});

test('a case that was not escalated says so in its facts, without an empty section', async ({
  page,
}) => {
  await open(page, '/ops/cases/[caseId]');
  await expect(page.locator('dt', { hasText: /^Escalated$/ })).toBeVisible();
  await expect(page.locator('[data-section="escalations"]')).toHaveCount(0);
});

test('an AI review says openly what the reviewer is not shown', async ({ page }) => {
  await open(page, '/ops/ai-review/[reviewId]');
  await expect(
    page.getByText(
      'The model output and the property context are not available to a reviewer yet.',
    ),
  ).toBeVisible();
  await expect(page.getByText('are not available to a reviewer yet')).toBeVisible();
});

test('the confirm step of Send to review is one box', async ({ page }) => {
  await open(page, '/ops/ai-review');
  await expectOneBox(page, 'Send to review');
});

test('a payout: its payment, with the items for a person, before the money actions', async ({
  page,
}) => {
  await open(page, '/ops/payments/payouts/[payoutId]');
  await expectBefore(page, ['its-payment', 'releases'], 'actions');
  await expect(page.locator('[data-section="its-payment"]')).toContainText(
    'A dispute was reported',
  );
});

test('a payment: its items, provider requests and payouts before the money actions', async ({
  page,
}) => {
  await open(page, '/ops/payments/[paymentId]');
  await expectBefore(page, ['items', 'requests', 'payouts'], 'actions');
});

test('on a phone an action with nothing to fill in keeps 1rem between its name and its button', async ({
  page,
}) => {
  await open(page, '/ops/cases/[caseId]');
  await page.setViewportSize({ width: 390, height: 900 });
  const take = page.locator('[data-action="take"]');
  const name = await take.getByRole('heading').boundingBox();
  const button = await take.getByRole('button').boundingBox();
  expect((button?.y ?? 0) - ((name?.y ?? 0) + (name?.height ?? 0))).toBeGreaterThanOrEqual(16);
});

test('a case names its subject in words, in its manual actions and its timeline', async ({
  page,
}) => {
  await open(page, '/ops/cases/[caseId]');
  await expect(page.getByTestId('timeline')).toContainText('about Service request');
  await expect(page.locator('[data-section="manual-actions"]')).toContainText('On Service request');
  await expect(page.locator('main')).not.toContainText('SERVICE_REQUEST');
});
