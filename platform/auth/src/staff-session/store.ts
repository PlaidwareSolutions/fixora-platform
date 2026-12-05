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
  /** Stamped by the store on every write; the layer compares it to see that an entry changed. */
  readonly revision?: number;
}

/** A live staff session. `bearerAt` is when its bearer was last renewed by the provider. */
export interface SessionEntry {
  readonly kind: 'session';
  readonly session: ProviderSession;
  readonly bearerAt: number;
  readonly endsAt: number;
  /** Stamped by the store on every write; the layer compares it to see that an entry changed. */
  readonly revision?: number;
}

export type StoreEntry = PendingEntry | SessionEntry;

/**
 * Implementation bounds on the entries held at once; not policy (FIX-SEC-005 D4, review MINOR-3).
 * Sessions and pending sign-ins have separate bounds, so sends without a session (an email code was
 * asked for, nothing confirmed yet) can never use up session capacity or block a real sign-in. When
 * the pending bound is full, the oldest pending entry WITHOUT a provider attempt (an unknown address)
 * is evicted first; a real pending sign-in (one the provider sent a code for) is evicted, oldest
 * first, only when no such entry remains (its code step then answers `expired`). A full session
 * bound refuses the new session. Known addresses sent in bulk can still push out real pending
 * sign-ins: the send route has no rate limit of its own (G-SEC-005-4).
 */
export const MAX_SESSION_ENTRIES = 10_000;
export const MAX_PENDING_ENTRIES = 1_000;

type MaybeAsync<T> = T | Promise<T>;

/**
 * What the layer needs of a store: the process memory (synchronous) or Redis (asynchronous) both
 * fit, and a rejection means the store could not answer (the layer then answers 503, fail closed).
 * Every write stamps a new `revision` on the entry that a later `get` returns.
 */
export interface SessionStoreLike {
  /** Stores an entry under a new random key and returns the key, or `undefined` when full. */
  create(entry: StoreEntry): MaybeAsync<string | undefined>;
  /** The live entry of a key, or `undefined` (an ended entry is removed). */
  get(key: string): MaybeAsync<StoreEntry | undefined>;
  /** Replaces the entry of a key that is still held; answers whether it was. */
  update(key: string, entry: StoreEntry): MaybeAsync<boolean>;
  delete(key: string): MaybeAsync<void>;
}

/** The process-memory store: synchronous, with its size. */
export interface SessionStore extends SessionStoreLike {
  create(entry: StoreEntry): string | undefined;
  get(key: string): StoreEntry | undefined;
  update(key: string, entry: StoreEntry): boolean;
  delete(key: string): void;
  readonly size: number;
}

export interface SessionStoreOptions {
  readonly now?: () => number;
  readonly maxSessions?: number;
  readonly maxPending?: number;
  /** Test seam: the random key source (32 bytes). */
  readonly randomKey?: () => string;
  /** Test seam: the two backing maps, to prove what they are indexed by. */
  readonly maps?: {
    readonly pending: Map<string, StoreEntry>;
    readonly sessions: Map<string, StoreEntry>;
  };
}

/** The index of a cookie value in the store: its SHA-256, so the maps hold no usable cookie. */
export const storeDigest = (key: string): string =>
  createHash('sha256').update(key).digest('base64url');

export function createSessionStore(options: SessionStoreOptions = {}): SessionStore {
  const now = options.now ?? Date.now;
  const maxSessions = options.maxSessions ?? MAX_SESSION_ENTRIES;
  const maxPending = options.maxPending ?? MAX_PENDING_ENTRIES;
  const randomKey = options.randomKey ?? (() => randomBytes(32).toString('base64url'));
  const pending = options.maps?.pending ?? new Map<string, StoreEntry>();
  const sessions = options.maps?.sessions ?? new Map<string, StoreEntry>();
  let revisions = 0;
  const stamped = (entry: StoreEntry): StoreEntry => {
    revisions += 1;
    return { ...entry, revision: revisions };
  };
  const mapOf = (entry: StoreEntry): Map<string, StoreEntry> =>
    entry.kind === 'pending' ? pending : sessions;

  function sweep(): void {
    const at = now();
    for (const map of [pending, sessions]) {
      for (const [id, entry] of map) if (entry.endsAt <= at) map.delete(id);
    }
  }

  function find(id: string): Map<string, StoreEntry> | undefined {
    return pending.has(id) ? pending : sessions.has(id) ? sessions : undefined;
  }

  return {
    create(entry) {
      sweep();
      if (entry.endsAt <= now()) return undefined;
      if (entry.kind === 'session' && sessions.size >= maxSessions) return undefined;
      if (entry.kind === 'pending') {
        // room is made first from decoys: the oldest pending entry without a provider attempt (an
        // address the provider does not know), so unknown-address sends push out only each other;
        // a real pending sign-in is evicted, oldest first, only when no decoy remains (re-review F1)
        while (pending.size >= maxPending) {
          let victim: string | undefined;
          for (const [id, held] of pending) {
            if (held.kind === 'pending' && held.attempt === undefined) {
              victim = id;
              break;
            }
          }
          victim ??= pending.keys().next().value;
          if (victim === undefined) break;
          pending.delete(victim);
        }
      }
      const key = randomKey();
      mapOf(entry).set(storeDigest(key), stamped(entry));
      return key;
    },
    get(key) {
      const id = storeDigest(key);
      const map = find(id);
      const entry = map?.get(id);
      if (map === undefined || entry === undefined) return undefined;
      if (entry.endsAt <= now()) {
        map.delete(id);
        return undefined;
      }
      return entry;
    },
    update(key, entry) {
      const id = storeDigest(key);
      const map = find(id);
      if (map === undefined) return false;
      map.delete(id);
      if (entry.endsAt <= now()) return false;
      mapOf(entry).set(id, stamped(entry));
      return true;
    },
    delete(key) {
      const id = storeDigest(key);
      pending.delete(id);
      sessions.delete(id);
    },
    get size() {
      return pending.size + sessions.size;
    },
  };
}
