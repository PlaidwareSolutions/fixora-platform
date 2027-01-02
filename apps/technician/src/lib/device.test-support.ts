/**
 * Test support: one device's storage as every tab of the browser sees it, with the ways it can fail
 * and a place to let another tab act in between. Test-only.
 */
export interface TestDevice {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  readonly state: {
    /** Every read is refused. */
    unreadable: boolean;
    /** The next so many reads are refused, then reading works again. */
    failReads: number;
    /** Nothing can be stored or removed. */
    refusesWrites: boolean;
    /** Nothing can be removed; the rest works. */
    refusesRemovals: boolean;
    /** Nothing can be stored; what is there can be removed (a full device). */
    full: boolean;
    /** Runs once, right before the next write or removal: what another tab did in that moment. */
    beforeWrite: (() => void) | undefined;
    /** Runs once, right after the next write or removal. */
    afterWrite: (() => void) | undefined;
  };
  /** The same storage as another tab sees it, with its own ways to fail. */
  tab(): TestDevice;
  /** Empties it, then keeps only this. */
  only(key: string, value: string): void;
  has(key: string): boolean;
  keys(): string[];
  /** Everything that is kept, whatever the key. */
  text(): string;
  /**
   * What is kept for one store (or for all), in the shape of its earlier single record: null when
   * there is nothing. A test asks what the device holds, not how the keys are cut.
   */
  raw(storageKey?: string, list?: 'intents' | 'operations'): string | null;
}

const COLLECTION = /^fixora\.technician\.[a-z-]+\.v1$/;
const isMark = (key: string): boolean => /^fixora-technician-(gone|ended|ready)\./.test(key);

export function testDevice(initial: Readonly<Record<string, string>> = {}): TestDevice {
  return tabOver(new Map<string, string>(Object.entries(initial)));
}

function tabOver(values: Map<string, string>): TestDevice {
  const state: TestDevice['state'] = {
    unreadable: false,
    failReads: 0,
    refusesWrites: false,
    refusesRemovals: false,
    full: false,
    beforeWrite: undefined,
    afterWrite: undefined,
  };
  const read = <T>(value: () => T): T => {
    if (state.failReads > 0) {
      state.failReads -= 1;
      throw new Error('SecurityError');
    }
    if (state.unreadable) throw new Error('SecurityError');
    return value();
  };
  const between = (when: 'beforeWrite' | 'afterWrite'): void => {
    const act = state[when];
    state[when] = undefined;
    act?.();
  };
  const write = (act: () => void, grows: boolean): void => {
    between('beforeWrite');
    if (state.refusesWrites || (grows ? state.full : state.refusesRemovals))
      throw new Error('QuotaExceededError');
    act();
    between('afterWrite');
  };
  return {
    state,
    get length() {
      return read(() => values.size);
    },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => read(() => values.get(key) ?? null),
    setItem: (key, value) => {
      write(() => {
        values.set(key, value);
      }, true);
    },
    removeItem: (key) => {
      write(() => {
        values.delete(key);
      }, false);
    },
    tab: () => tabOver(values),
    only: (key, value) => {
      values.clear();
      values.set(key, value);
    },
    has: (key) => values.has(key),
    keys: () => [...values.keys()],
    text: () => [...values].map(([key, value]) => `${key}\n${value}`).join('\n'),
    raw: (storageKey, list = 'intents') => {
      const records: unknown[] = [];
      let other: string | undefined;
      let any = false;
      for (const [key, value] of values) {
        if (isMark(key)) continue;
        if (storageKey !== undefined && key !== storageKey && !key.includes(`/${storageKey}/`))
          continue;
        any = true;
        try {
          const parsed: unknown = JSON.parse(value);
          if (COLLECTION.test(key))
            records.push(...(((parsed as Record<string, unknown>)[list] ?? []) as unknown[]));
          else records.push(parsed);
        } catch {
          other = value;
        }
      }
      return any ? (other ?? JSON.stringify({ version: 1, [list]: records })) : null;
    },
  };
}

/** The ids of a test, in order. */
export const testIds = (prefix = 'aaaaaaaa'): (() => string) => {
  let n = 0;
  return () => `${prefix}-aaaa-4aaa-8aaa-${String((n += 1)).padStart(12, '0')}`;
};

/** A browser that allows the app no storage at all: every read and every write is refused. */
export function blockedDevice(): TestDevice {
  const device = testDevice();
  device.state.unreadable = true;
  device.state.refusesWrites = true;
  return device;
}
