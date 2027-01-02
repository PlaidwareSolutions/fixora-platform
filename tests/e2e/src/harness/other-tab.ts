import { type Locator, type Page, expect } from '@playwright/test';

const OTHER_KEYS = [
  'abababab-0000-4000-8000-000000000001',
  'abababab-0000-4000-8000-000000000002',
] as const;

/** Every kept send has an entry of its own: this, the store's name, the person, the key of the send. */
const ENTRY = 'fixora-technician-send.v1/';
/** What says that the app may send a queued one by itself. */
const READY = 'fixora-technician-ready.v1/';

interface KeptRecord {
  readonly version: number;
  readonly intents?: Record<string, unknown>[];
  readonly operations?: Record<string, unknown>[];
}

/**
 * What the device keeps of one store, as the text of one record: the sends in the record of the
 * earlier builds, then those kept one by one. Null when it keeps nothing of it at all.
 */
export const keptText = (page: Page, storageKey: string): Promise<string | null> =>
  page.evaluate(
    ([key, prefix]) => {
      const record = localStorage.getItem(key);
      const own = Object.entries(localStorage as unknown as Record<string, string>)
        .filter(([name]) => name.startsWith(`${prefix}${key}/`))
        .map(([, value]) => JSON.parse(value) as Record<string, unknown>);
      if (own.length === 0) return record;
      const list = key.includes('queue') ? 'operations' : 'intents';
      const before = (JSON.parse(record ?? '{}') as KeptRecord)[list] ?? [];
      return JSON.stringify({ version: 1, [list]: [...before, ...own] });
    },
    [storageKey, ENTRY] as const,
  );

/**
 * What another tab of this browser did to the device's one kept send of a store: it was forgotten, or
 * forgotten and something else sent for the same thing (another key, not confirmed either). The
 * storage is the same for every tab, so it is written from this one.
 */
export async function anotherTab(
  page: Page,
  storageKey: string,
  sent: { readonly key: string; readonly changes?: Record<string, unknown> } | 'forgot',
): Promise<void> {
  await page.evaluate(
    ([store, other, prefix, ready]) => {
      const names = Object.keys(localStorage).filter((name) =>
        name.startsWith(`${prefix}${store}/`),
      );
      const record = JSON.parse(localStorage.getItem(store) ?? '{}') as KeptRecord;
      const kept = [
        ...(record.intents ?? record.operations ?? []),
        ...names.map((name) => JSON.parse(localStorage.getItem(name) ?? '') as object),
      ] as Record<string, unknown>[];
      const [first] = kept;
      if (kept.length !== 1 || first === undefined) throw new Error('expected one kept send');
      for (const name of [store, ...names, ...names.map((name) => name.replace(prefix, ready))])
        localStorage.removeItem(name);
      if (other === 'forgot') return;
      const queued = typeof first.operation_id === 'string';
      const next = {
        ...first,
        ...other.changes,
        ...(queued
          ? { operation_id: other.key }
          : { idempotencyKey: other.key, createdAt: Date.now() }),
      } as Record<string, unknown>;
      const owner = String(queued ? next.owner_id : next.ownerId);
      localStorage.setItem(
        `${prefix}${store}/${encodeURIComponent(owner)}/${other.key}`,
        JSON.stringify(next),
      );
      // a finding of the offline queue that the other tab finished keeping
      if (queued)
        localStorage.setItem(
          `${ready}${store}/${encodeURIComponent(owner)}/${other.key}`,
          String(Date.now()),
        );
    },
    [storageKey, sent, ENTRY, READY] as const,
  );
}

/** The device keeps the queued findings, and the page that made them never finished keeping them. */
export const neverConfirmed = (page: Page): Promise<void> =>
  page.evaluate((prefix) => {
    for (const name of Object.keys(localStorage))
      if (name.startsWith(prefix)) localStorage.removeItem(name);
  }, READY);

/** The keys of the sends the device keeps of one store. */
export async function keptKeys(page: Page, storageKey: string): Promise<string[]> {
  const record = JSON.parse((await keptText(page, storageKey)) ?? '{}') as KeptRecord;
  return (record.intents ?? record.operations ?? []).map((send) =>
    String(send.idempotencyKey ?? send.operation_id),
  );
}

/** The page says that the send was answered or forgotten in another tab, and the focus is there. */
export async function expectSaidElsewhere(page: Page): Promise<void> {
  const notice = page.getByTestId('send-notice');
  await expect(notice).toContainText('answered or forgotten in another tab');
  await expect(notice).toBeFocused();
}

type Stubbed = 'setItem' | 'removeItem' | 'getItem' | 'key';
interface Saved {
  stubbed?: Partial<Record<Stubbed, PropertyDescriptor | undefined>>;
}

/** From now on these calls to the device's storage are refused, in this tab. */
async function deviceRefuses(page: Page, calls: readonly Stubbed[]): Promise<void> {
  await page.evaluate((names) => {
    const saved = ((window as unknown as Saved).stubbed ??= {});
    for (const name of names) {
      const own = Object.getOwnPropertyDescriptor(Storage.prototype, name);
      const method = own?.value as ((...args: unknown[]) => unknown) | undefined;
      if (own === undefined || method === undefined) throw new Error(`no ${name}`);
      saved[name] ??= own;
      Object.defineProperty(Storage.prototype, name, {
        ...own,
        value(this: Storage, ...args: unknown[]) {
          // the session of the sign-in is in the other storage and is not the matter here
          if (this === localStorage) throw new DOMException('refused', 'QuotaExceededError');
          return method.apply(this, args);
        },
      });
    }
  }, calls);
}

async function deviceAllows(page: Page, calls: readonly Stubbed[]): Promise<void> {
  await page.evaluate((names) => {
    const saved = (window as unknown as Saved).stubbed ?? {};
    for (const name of names) {
      const own = saved[name];
      if (own !== undefined) Object.defineProperty(Storage.prototype, name, own);
      saved[name] = undefined;
    }
  }, calls);
}

/** From now on this device lets the app read what it keeps, and change nothing of it. */
export const deviceRefusesWrites = (page: Page): Promise<void> =>
  deviceRefuses(page, ['setItem', 'removeItem']);

/** The person made room on the device: it stores again. */
export const deviceAcceptsWrites = (page: Page): Promise<void> =>
  deviceAllows(page, ['setItem', 'removeItem']);

/** From now on this tab cannot read what the device keeps; another tab still can. */
export const deviceUnreadable = (page: Page): Promise<void> =>
  deviceRefuses(page, ['getItem', 'key']);

export const deviceReadable = (page: Page): Promise<void> => deviceAllows(page, ['getItem', 'key']);

/** The page says that the device cannot be read now, so nothing was sent or removed. */
export async function expectSaidUnchecked(page: Page): Promise<void> {
  const notice = page.getByTestId('send-notice');
  await expect(notice).toContainText('cannot read what it keeps right now, so nothing was sent');
  await expect(notice).toBeFocused();
}

/** A try went out before the device could not be read: the page does not say that nothing was sent. */
export async function expectSaidUnconfirmed(page: Page): Promise<void> {
  const notice = page.getByTestId('send-notice');
  await expect(notice).toContainText('Fixora may or may not have received it');
  await expect(notice).not.toContainText(/nothing was sent/i);
  await expect(notice).toBeFocused();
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

/**
 * "Forget it" on a device that first refuses the removal, then allows it: the page says that the send
 * is still kept only while it is, and forgets it the second time.
 */
export async function expectForgetTellsTheTruth(args: {
  readonly page: Page;
  readonly shown: Locator;
  readonly forget: Locator;
}): Promise<void> {
  const { page, shown, forget } = args;
  await expect(shown).toBeVisible();
  await deviceRefusesWrites(page);
  await forget.click();
  await expectSaidStillKept(page);
  await expect(shown).toBeVisible();
  await deviceAcceptsWrites(page);
  await forget.click();
  await expect(shown).toHaveCount(0);
  await expect(page.getByTestId('send-notice')).toHaveCount(0);
}
