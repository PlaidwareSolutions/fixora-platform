import { type Locator, type Page, expect } from '@playwright/test';

const OTHER_KEYS = [
  'abababab-0000-4000-8000-000000000001',
  'abababab-0000-4000-8000-000000000002',
] as const;

/**
 * What another tab of this browser did to the device's kept sends of one store: every one forgotten,
 * or forgotten and something else sent for the same thing (another key, not confirmed either). The
 * storage is the same for every tab, so it is written from this one.
 */
export async function anotherTab(
  page: Page,
  storageKey: string,
  sent: { readonly key: string; readonly changes?: Record<string, unknown> } | 'forgot',
): Promise<void> {
  await page.evaluate(
    ([key, other]) => {
      const kept = (JSON.parse(localStorage.getItem(key) ?? '{}') as { intents?: object[] })
        .intents;
      if (kept?.length !== 1) throw new Error('expected one kept send');
      const intents =
        other === 'forgot'
          ? []
          : [{ ...kept[0], ...other.changes, idempotencyKey: other.key, createdAt: Date.now() }];
      localStorage.setItem(key, JSON.stringify({ version: 1, intents }));
    },
    [storageKey, sent] as const,
  );
}

const keptKeys = (page: Page, storageKey: string): Promise<string[]> =>
  page.evaluate(
    (key) =>
      (
        JSON.parse(localStorage.getItem(key) ?? '{"intents":[]}') as {
          intents: { idempotencyKey: string }[];
        }
      ).intents.map((i) => i.idempotencyKey),
    storageKey,
  );

/** The page says that the send was answered or forgotten in another tab, and the focus is there. */
export async function expectSaidElsewhere(page: Page): Promise<void> {
  const notice = page.getByTestId('send-notice');
  await expect(notice).toContainText('answered or forgotten in another tab');
  await expect(notice).toBeFocused();
}

/** From now on this device lets the app read what it keeps, and change nothing of it. */
export async function deviceRefusesWrites(page: Page): Promise<void> {
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
  });
}

/** "Forget it" was refused by the device: the page says the send is still kept, and it is. */
export async function expectSaidStillKept(page: Page): Promise<void> {
  const notice = page.getByTestId('send-notice');
  await expect(notice).toContainText('it is still kept here');
  await expect(notice).toBeFocused();
}

/**
 * The page shows a send with no answer. In another tab it was forgotten and another one sent, then
 * that one was forgotten too: the buttons of the old page send and remove nothing of it.
 */
export async function expectOldScreenHarmless(args: {
  readonly page: Page;
  readonly storageKey: string;
  /** Every command the page sent so far. */
  readonly sent: readonly unknown[];
  readonly shown: Locator;
  readonly check: Locator;
  readonly forget?: Locator;
  /** What makes the other send another one, beside its key. */
  readonly changes?: Record<string, unknown>;
}): Promise<void> {
  const { page, storageKey, sent, shown, check, forget, changes } = args;
  await expect(shown).toBeVisible();
  const before = sent.length;
  const [second, third] = OTHER_KEYS;
  await anotherTab(page, storageKey, { key: second, ...(changes && { changes }) });
  await check.click();
  await page.waitForTimeout(700); // a send would have gone out by now
  expect(sent.length).toBe(before);
  await expect(shown).toBeVisible();
  await expectSaidElsewhere(page);
  if (forget !== undefined) {
    await anotherTab(page, storageKey, { key: third });
    await forget.click();
    await page.waitForTimeout(700);
    expect(await keptKeys(page, storageKey)).toEqual([third]);
    await expect(shown).toBeVisible();
    await expectSaidElsewhere(page);
  }
  await anotherTab(page, storageKey, 'forgot');
  await check.click();
  await expect(shown).toHaveCount(0);
  await expectSaidElsewhere(page);
  await page.waitForTimeout(700);
  expect(sent.length).toBe(before);
}
