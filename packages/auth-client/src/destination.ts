/**
 * The deep link asked for before sign-in (FIX-HO-001 D3, AC-04): a same-origin **path only**, kept
 * in the tab's `sessionStorage` under one key and taken once after sign-in. Never a credential, never
 * an absolute URL (so a crafted link cannot send the person to another site after sign-in).
 */

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface DestinationStore {
  remember(path: string): void;
  /** The remembered path, removed as it is read; `undefined` when none or invalid. */
  take(): string | undefined;
  clear(): void;
}

export const DESTINATION_KEY = 'fixora.destination';
const MAX_PATH = 512;
const CONTROL = /\p{Cc}/u;

/** A same-origin path: one leading `/`, no `//` or `/\` prefix, no scheme, no control character. */
export function isSafePath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_PATH &&
    value.startsWith('/') &&
    !value.startsWith('//') &&
    !value.startsWith('/\\') &&
    !CONTROL.test(value) &&
    !value.includes('\\')
  );
}

function safely<T>(run: () => T, fallback: T): T {
  try {
    return run();
  } catch {
    return fallback; // storage blocked (private mode, policy): the deep link is a convenience
  }
}

export function createDestinationStore(storage: KeyValueStorage | undefined): DestinationStore {
  return Object.freeze({
    remember(path: string) {
      if (storage === undefined || !isSafePath(path)) return;
      safely(() => {
        storage.setItem(DESTINATION_KEY, path);
      }, undefined);
    },
    take() {
      if (storage === undefined) return undefined;
      const value = safely(() => storage.getItem(DESTINATION_KEY), null);
      safely(() => {
        storage.removeItem(DESTINATION_KEY);
      }, undefined);
      return isSafePath(value) ? value : undefined;
    },
    clear() {
      if (storage === undefined) return;
      safely(() => {
        storage.removeItem(DESTINATION_KEY);
      }, undefined);
    },
  });
}
