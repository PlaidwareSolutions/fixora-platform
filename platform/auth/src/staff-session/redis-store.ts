import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';

import { BearerCredential } from '../credential.js';
import type { SessionStoreLike, StoreEntry } from './store.js';

/**
 * The staff session store on Redis (FIX-SEC-005 Part 3c; G-SEC-005-2): sessions survive a restart
 * and are shared by every replica of the application. The browser's cookie holds the random 32-byte
 * key. Redis holds only (a) a key derived from its SHA-256 (hex) and (b) the entry encrypted with AES-256-GCM
 * under a key derived from the cookie value itself (HKDF-SHA-256), so a reader of Redis, a backup or
 * a log holds no usable bearer, session token or cookie. Every write carries the entry's remaining
 * life as its TTL, so nothing lives in Redis beyond the session's end. Not authoritative: the provider
 * and the API decide.
 *
 * Limits stated, not hidden: a write is a read followed by a set, so a sign-out that lands between
 * a renewal's read and set can bring the entry back until the provider's next check ends it (the
 * provider has already been told to revoke it). There is no per-store capacity bound: Redis' own
 * memory policy and the TTLs bound it (the send route's missing rate limit is G-SEC-005-4).
 */

/** The three Redis commands this store needs; `RedisStore` of `@fixora/platform-queues` satisfies it. */
export interface SessionKv {
  get(key: string): Promise<string | null>;
  setWithTtl(
    key: string,
    value: string,
    ttlMs: number,
    options?: { readonly onlyIfAbsent?: boolean },
  ): Promise<boolean>;
  delete(key: string): Promise<boolean>;
}

export interface RedisSessionStoreOptions {
  readonly kv: SessionKv;
  readonly now?: () => number;
  /** Test seam: the random key source (32 bytes, base64url). */
  readonly randomKey?: () => string;
  /**
   * The Redis key of an entry from its id (the SHA-256 of the cookie value, in lower-case hex): the
   * caller puts it in the namespace of its Redis port, one per application.
   */
  readonly keyFor: (id: string) => string;
}

const INFO = 'fixora-staff-session-v1';

interface Payload {
  readonly k: 'pending' | 'session';
  readonly e: number;
  readonly r: number;
  readonly a?: string;
  readonly b?: number;
  readonly s?: {
    readonly sub: string;
    readonly st: string;
    readonly br: string;
    readonly at: number;
    readonly id?: string;
  };
}

function keyOf(cookieKey: string): Buffer {
  return Buffer.from(hkdfSync('sha256', Buffer.from(cookieKey), Buffer.alloc(0), INFO, 32));
}

function seal(cookieKey: string, payload: Payload): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyOf(cookieKey), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

function open(cookieKey: string, sealed: string): Payload | undefined {
  try {
    const raw = Buffer.from(sealed, 'base64url');
    if (raw.length < 29) return undefined;
    const decipher = createDecipheriv('aes-256-gcm', keyOf(cookieKey), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const text = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString(
      'utf8',
    );
    const parsed = JSON.parse(text) as Payload;
    return typeof parsed.e === 'number' && typeof parsed.r === 'number' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function payloadOf(entry: StoreEntry, revision: number): Payload {
  if (entry.kind === 'pending') {
    return {
      k: 'pending',
      e: entry.endsAt,
      r: revision,
      ...(entry.attempt === undefined ? {} : { a: entry.attempt.reveal() }),
    };
  }
  return {
    k: 'session',
    e: entry.endsAt,
    r: revision,
    b: entry.bearerAt,
    s: {
      sub: entry.session.subject,
      st: entry.session.sessionToken.reveal(),
      br: entry.session.bearer.reveal(),
      at: entry.session.startedAt,
      ...(entry.session.id === undefined ? {} : { id: entry.session.id }),
    },
  };
}

function entryOf(payload: Payload): StoreEntry | undefined {
  if (payload.k === 'pending') {
    return {
      kind: 'pending',
      ...(payload.a === undefined ? {} : { attempt: new BearerCredential(payload.a) }),
      endsAt: payload.e,
      revision: payload.r,
    };
  }
  const s = payload.s;
  if (s === undefined || typeof payload.b !== 'number') return undefined;
  return {
    kind: 'session',
    session: {
      ...(s.id === undefined ? {} : { id: s.id }),
      subject: s.sub,
      sessionToken: new BearerCredential(s.st),
      bearer: new BearerCredential(s.br),
      startedAt: s.at,
    },
    bearerAt: payload.b,
    endsAt: payload.e,
    revision: payload.r,
  };
}

export function createRedisSessionStore(options: RedisSessionStoreOptions): SessionStoreLike {
  const { kv } = options;
  const now = options.now ?? Date.now;
  const randomKey = options.randomKey ?? (() => randomBytes(32).toString('base64url'));
  const redisKey = (cookieKey: string): string =>
    options.keyFor(createHash('sha256').update(cookieKey).digest('hex'));

  async function read(cookieKey: string): Promise<Payload | undefined> {
    const sealed = await kv.get(redisKey(cookieKey));
    if (sealed === null) return undefined;
    const payload = open(cookieKey, sealed);
    if (payload === undefined || payload.e <= now()) {
      await kv.delete(redisKey(cookieKey));
      return undefined;
    }
    return payload;
  }

  return {
    async create(entry) {
      const ttl = entry.endsAt - now();
      if (ttl <= 0) return undefined;
      const key = randomKey();
      const held = await kv.setWithTtl(
        redisKey(key),
        seal(key, payloadOf(entry, 1)),
        Math.ceil(ttl),
        { onlyIfAbsent: true },
      );
      return held ? key : undefined;
    },
    async get(key) {
      const payload = await read(key);
      return payload === undefined ? undefined : entryOf(payload);
    },
    async update(key, entry) {
      const held = await read(key);
      if (held === undefined) return false;
      const ttl = entry.endsAt - now();
      if (ttl <= 0) {
        await kv.delete(redisKey(key));
        return false;
      }
      await kv.setWithTtl(redisKey(key), seal(key, payloadOf(entry, held.r + 1)), Math.ceil(ttl));
      return true;
    },
    async delete(key) {
      await kv.delete(redisKey(key));
    },
  };
}
