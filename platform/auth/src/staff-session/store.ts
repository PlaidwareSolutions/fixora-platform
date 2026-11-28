import { createHash, randomBytes } from 'node:crypto';

import type { BearerCredential } from '../credential.js';
import type { ProviderSession } from './port.js';

/**
 * The server-side store of the staff backend-for-frontend (FIX-SEC-005 D4; G-SEC-005-2): the memory
 * of the application's process. The browser's cookie holds a random 32-byte key; the map is indexed
 * by its SHA-256, so the map alone yields no usable cookie. An entry past its end is removed when it
 * is read and by a sweep on every write. A restart forgets every entry, which signs every staff member
 * out (an accepted failure flow). Not authoritative: the provider and the API decide.
 */

/** A sign-in that sent an email code and waits for it. `attempt` is absent for an unknown address. */
export interface PendingEntry {
  readonly kind: 'pending';
  readonly attempt?: BearerCredential;
  readonly endsAt: number;
}

/** A live staff session. `bearerAt` is when its bearer was last renewed by the provider. */
export interface SessionEntry {
  readonly kind: 'session';
  readonly session: ProviderSession;
  readonly bearerAt: number;
  readonly endsAt: number;
}

export type StoreEntry = PendingEntry | SessionEntry;

/** Implementation bound on the entries held at once; not a policy (FIX-SEC-005 D4). */
export const MAX_STORE_ENTRIES = 10_000;

export interface SessionStore {
  /** Stores an entry under a new random key and returns the key, or `undefined` when full. */
  create(entry: StoreEntry): string | undefined;
  /** The live entry of a key, or `undefined` (an ended entry is removed). */
  get(key: string): StoreEntry | undefined;
  /** Replaces the entry of a key that is still held; answers whether it was. */
  update(key: string, entry: StoreEntry): boolean;
  delete(key: string): void;
  readonly size: number;
}

export interface SessionStoreOptions {
  readonly now?: () => number;
  readonly maxEntries?: number;
  /** Test seam: the random key source (32 bytes). */
  readonly randomKey?: () => string;
}

const digest = (key: string): string => createHash('sha256').update(key).digest('base64url');

export function createSessionStore(options: SessionStoreOptions = {}): SessionStore {
  const now = options.now ?? Date.now;
  const maxEntries = options.maxEntries ?? MAX_STORE_ENTRIES;
  const randomKey = options.randomKey ?? (() => randomBytes(32).toString('base64url'));
  const entries = new Map<string, StoreEntry>();

  function sweep(): void {
    const at = now();
    for (const [id, entry] of entries) if (entry.endsAt <= at) entries.delete(id);
  }

  return {
    create(entry) {
      sweep();
      if (entry.endsAt <= now() || entries.size >= maxEntries) return undefined;
      const key = randomKey();
      entries.set(digest(key), entry);
      return key;
    },
    get(key) {
      const id = digest(key);
      const entry = entries.get(id);
      if (entry === undefined) return undefined;
      if (entry.endsAt <= now()) {
        entries.delete(id);
        return undefined;
      }
      return entry;
    },
    update(key, entry) {
      const id = digest(key);
      if (!entries.has(id)) return false;
      if (entry.endsAt <= now()) {
        entries.delete(id);
        return false;
      }
      entries.set(id, entry);
      return true;
    },
    delete(key) {
      entries.delete(digest(key));
    },
    get size() {
      return entries.size;
    },
  };
}
