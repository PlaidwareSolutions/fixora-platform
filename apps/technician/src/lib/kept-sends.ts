import { type PageSends, createPageSends, madeSince } from './shown-send';

/**
 * The one implementation of how this app keeps a send whose answer is not known, for every store that
 * does (the appointment, offer and job stores, and the offline queue). The rules and the orders of
 * events they were thought through for are in FIX-TECH-017-plan.md section 10:
 *
 * - each send is an entry of its own in the device's storage, named by its store, its owner and its
 *   idempotency key. Keeping one is one write, removing one is one removal: no tab ever writes back
 *   what it read a moment ago, so no tab can undo what another one did;
 * - a storage that cannot be read is not an empty one. Nothing is removed, called gone or begun anew on
 *   the strength of a read that failed;
 * - what stands of a send is one of four (`Standing`), and only `stored` and `memory` may be sent.
 *
 * Earlier builds kept all sends of a store in ONE record (`storageKey`, a list). Such a record is still
 * read, and a send in it stays there until it is answered or forgotten: a tab that still runs the
 * earlier build goes on finding it. Nothing new is written into it. Because that tab may write back a
 * list it read before, a send removed from the list also leaves a mark (ids only), and a marked send
 * stays gone. The new names do not begin with `fixora.technician.`: on its next load the earlier build
 * deletes every name there that it does not know.
 */
export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** What one store keeps and how a stored send is read back (stored text is never trusted). */
export interface SendKind<T> {
  /** The name of the store, and the key of the earlier builds' single record. */
  readonly storageKey: string;
  /** The list in that record. */
  readonly list: 'intents' | 'operations';
  /** A well-formed send with an owner, or undefined. */
  readonly parse: (item: unknown) => T | undefined;
  readonly about: (send: T) => SendFacts;
  /** After this the server has forgotten the key, so the send is useless; unset, there is no limit. */
  readonly maxAgeMs?: number;
}

export interface SendFacts {
  /** The signed-in person who made it, as the server names them. */
  readonly owner: string;
  /** What it is for: a job, an appointment, an offer. */
  readonly subject: string;
  readonly key: string;
  /** Epoch milliseconds, device clock. */
  readonly at: number;
}

/**
 * What stands of one send, as far as this tab can say right now:
 * - `stored`: the device holds it, just read;
 * - `memory`: the device never took it (it refused the write, or allows no storage): this tab is the
 *   only place it is, so nobody else can have answered or forgotten it;
 * - `unsure`: the device holds or held it and cannot be read now. It is shown and kept; it is not sent,
 *   not said to be forgotten, and nothing new is begun in its place;
 * - `gone`: answered or forgotten, here or in another tab.
 */
export type Standing = 'stored' | 'memory' | 'unsure' | 'gone';

export const maySend = (standing: Standing): boolean =>
  standing === 'stored' || standing === 'memory';

/** What is kept for one subject of an owner; `unreadable`: nothing is known, and it cannot be asked. */
export type Held<T> =
  | { readonly kind: 'held'; readonly send: T }
  | { readonly kind: 'none' }
  | { readonly kind: 'unreadable' };

export interface KeptSends<T> {
  /** The owner's send for a subject (the oldest, if an earlier build's tab made a second one). */
  readonly held: (subject: string, owner: string) => Held<T>;
  /** The owner's sends, oldest first. */
  readonly list: (owner: string) => T[];
  /** Whether any send is kept, whoever's. */
  readonly hasAny: () => boolean;
  /** Whether the device can say now what it keeps (true too when it never allows storage at all). */
  readonly canRead: () => boolean;
  /** Keeps a new send, unless one is kept for the subject or the device cannot say whether one is. */
  readonly begin: (
    subject: string,
    owner: string,
    make: () => T,
  ) => { readonly kind: 'new'; readonly send: T } | Exclude<Held<T>, { kind: 'none' }>;
  readonly standing: (owner: string, key: string) => Standing;
  /** The server answered it: never sent or shown again by this page, whatever the device allows. */
  readonly settle: (owner: string, key: string) => void;
  /** The person forgets it: true only when the device says it is gone. */
  readonly forget: (owner: string, key: string) => boolean;
  /** Every known send with this key, whoever's. */
  readonly withKey: (key: string) => readonly SendFacts[];
  /** Whether the device holds a send with this key, whoever's; undefined when it cannot say. */
  readonly holds: (key: string) => boolean | undefined;
  /** A screen being loaded, right after the server named the person: see `claim` in the plan. */
  readonly claim: (owner: string) => void;
  /** Takes out of the earlier builds' record whatever no store reads. Whether the device allowed it. */
  readonly tidy: () => boolean;
}

const ENTRY_PREFIX = 'fixora-technician-send.v1/';
const MARK_PREFIX = 'fixora-technician-gone.v1/';
const PROBE_KEY = 'fixora-technician-probe';
const DAY_MS = 24 * 60 * 60 * 1000;
/** A mark outlives any tab that could still write the send back. */
const MARK_MAX_AGE_MS = 30 * DAY_MS;

const entriesOf = (storageKey: string): string => `${ENTRY_PREFIX}${storageKey}/`;
const marksOf = (storageKey: string): string => `${MARK_PREFIX}${storageKey}/`;
/** One send of one person: two people's sends never share a name, even with the same key. */
const idOf = (owner: string, key: string): string => `${encodeURIComponent(owner)}/${key}`;

const isPlain = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function namesOnce(storage: StorageLike): string[] {
  const names: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const name = storage.key(index);
    if (name !== null) names.push(name);
  }
  return names;
}

/**
 * The names in the storage. Another tab may remove one while they are counted, which moves the rest
 * and hides one: they are counted until two counts agree. Throws when the storage cannot be read.
 */
export function namesIn(storage: StorageLike): string[] {
  let before = namesOnce(storage);
  for (let tries = 0; tries < 10; tries += 1) {
    const again = namesOnce(storage);
    if (again.length === before.length && again.every((name, n) => name === before[n]))
      return again;
    before = again;
  }
  throw new Error('the storage never stood still');
}

function parsed(raw: string | null): unknown {
  if (raw === null || raw === '') return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** One good read of the device. */
interface Snapshot<T> {
  /** Every send that counts, whoever's, by id. */
  readonly sends: ReadonlyMap<string, T>;
  /** The names of entries that are of no use: malformed, or too old. */
  readonly useless: readonly string[];
  readonly marks: readonly string[];
  /** The earlier builds' record as read, and the ids of the sends in it that count. */
  readonly record: string | null;
  readonly inRecord: ReadonlySet<string>;
}

export function createKeptSends<T>(
  kind: SendKind<T>,
  storage: StorageLike | undefined,
  options: {
    readonly now?: (() => number) | undefined;
    /** When the page was opened or last signed in to; unset, everything of another person is removed on a load. */
    readonly openedAt?: number | undefined;
    /** The keys of the sends the page itself made or showed, shared by its stores. */
    readonly sends?: Set<string> | undefined;
    /** What the page keeps in memory, shared by its stores. */
    readonly kept?: PageSends | undefined;
  } = {},
): KeptSends<T> {
  const now = options.now ?? (() => Date.now());
  const shown = options.sends ?? new Set<string>();
  const page = options.kept ?? createPageSends();
  const { copies, settled } = page.of<T>(kind.storageKey);
  const entries = entriesOf(kind.storageKey);
  const marks = marksOf(kind.storageKey);

  const fresh = (send: T): boolean =>
    kind.maxAgeMs === undefined || now() - kind.about(send).at <= kind.maxAgeMs;
  const identify = (send: T): string => {
    const { owner, key } = kind.about(send);
    return idOf(owner, key);
  };
  const itemsOf = (record: string | null): unknown[] => {
    const value = parsed(record);
    if (!isPlain(value) || value.version !== 1) return [];
    const list = value[kind.list];
    return Array.isArray(list) ? (list as unknown[]) : [];
  };

  const read = (): Snapshot<T> | undefined => {
    if (storage === undefined) return undefined;
    try {
      const names = namesIn(storage);
      const marked = names.filter((name) => name.startsWith(marks));
      const gone = new Set(marked.map((name) => name.slice(marks.length)));
      const sends = new Map<string, T>();
      const inRecord = new Set<string>();
      const useless: string[] = [];
      const record = storage.getItem(kind.storageKey);
      for (const item of itemsOf(record)) {
        const send = kind.parse(item);
        if (send === undefined || !fresh(send)) continue;
        const id = identify(send);
        if (gone.has(id) || sends.has(id)) continue;
        sends.set(id, send);
        inRecord.add(id);
      }
      for (const name of names) {
        if (!name.startsWith(entries)) continue;
        const raw = storage.getItem(name);
        if (raw === null) continue; // removed by another tab just now
        const send = kind.parse(parsed(raw));
        if (send === undefined || !fresh(send) || entries + identify(send) !== name)
          useless.push(name);
        else sends.set(identify(send), send);
      }
      page.worked = true;
      return { sends, useless, marks: marked, record, inRecord };
    } catch {
      return undefined;
    }
  };

  /** Writes the earlier builds' record again with only the sends wanted. Throws when refused. */
  const rewriteRecord = (wanted: (id: string, send: T) => boolean): void => {
    if (storage === undefined) return;
    // read again right here: the less time between, the less an earlier build's tab can slip in
    const record = storage.getItem(kind.storageKey);
    if (record === null) return;
    const ids = new Set<string>();
    const rest = itemsOf(record).filter((item) => {
      const send = kind.parse(item);
      if (send === undefined || !fresh(send)) return false;
      const id = identify(send);
      if (ids.has(id) || !wanted(id, send)) return false;
      ids.add(id);
      return true;
    });
    if (rest.length === 0) storage.removeItem(kind.storageKey);
    else {
      const next = JSON.stringify({ version: 1, [kind.list]: rest });
      if (next !== record) storage.setItem(kind.storageKey, next);
    }
  };

  /** Asks the device to remove one send; whether it did is for a later read to say. */
  const removeStored = (id: string): void => {
    if (storage === undefined) return;
    try {
      storage.removeItem(entries + id);
    } catch {
      // refused: still there
    }
    try {
      const listed = itemsOf(storage.getItem(kind.storageKey)).some((item) => {
        const send = kind.parse(item);
        return send !== undefined && identify(send) === id;
      });
      if (!listed) return;
      const marked = new Set(
        namesIn(storage)
          .filter((name) => name.startsWith(marks))
          .map((name) => name.slice(marks.length)),
      );
      rewriteRecord((other) => other !== id && !marked.has(other));
      storage.setItem(marks + id, String(now()));
    } catch {
      // refused: still there
    }
  };

  /** Puts a send on the device. Whether the device took it. */
  const store = (id: string, send: T): boolean => {
    if (storage === undefined) return false;
    try {
      storage.setItem(entries + id, JSON.stringify(send));
      page.worked = true;
    } catch {
      return false;
    }
    try {
      return storage.getItem(entries + id) !== null;
    } catch {
      return true; // taken, and not readable for a moment: it is on the device all the same
    }
  };

  /**
   * Reads the device and brings this page's copies in line with it; undefined when it cannot be read
   * (the copies then say what was last known). For a known owner, a send of theirs that the device
   * refused earlier is offered to it again.
   */
  const look = (owner?: string): Snapshot<T> | undefined => {
    const snapshot = read();
    for (const [id, copy] of copies) if (!fresh(copy.send)) copies.delete(id);
    if (snapshot === undefined) return undefined;
    for (const [id, copy] of copies) if (copy.stored && !snapshot.sends.has(id)) copies.delete(id);
    for (const [id, send] of snapshot.sends) {
      // answered, and the device refused the removal then: asked again
      if (settled.has(id)) removeStored(id);
      else copies.set(id, { send, stored: true });
    }
    if (owner !== undefined)
      for (const [id, { send, stored }] of copies)
        if (!stored && kind.about(send).owner === owner)
          copies.set(id, { send, stored: store(id, send) });
    return snapshot;
  };

  /**
   * After a read that failed: whether this page has never been allowed to read or write anything. It
   * then works from memory alone. One accepted write is enough to know that the device does keep things.
   */
  const neverAllowed = (): boolean => {
    if (storage === undefined) return true;
    if (page.worked) return false;
    try {
      storage.setItem(PROBE_KEY, '1');
      storage.removeItem(PROBE_KEY);
      page.worked = true;
      return false;
    } catch {
      return true;
    }
  };

  const own = (owner: string): T[] =>
    [...copies.values()]
      .map((copy) => copy.send)
      .filter((send) => kind.about(send).owner === owner)
      .sort((a, b) => {
        const [x, y] = [kind.about(a), kind.about(b)];
        // the same order in every tab
        return x.at - y.at || (x.key < y.key ? -1 : 1);
      });
  const first = (subject: string, owner: string): T | undefined => {
    const send = own(owner).find((s) => kind.about(s).subject === subject);
    if (send !== undefined) shown.add(kind.about(send).key);
    return send;
  };
  const held = (subject: string, owner: string): Held<T> => {
    const snapshot = look(owner);
    const send = first(subject, owner);
    if (send !== undefined) return { kind: 'held', send };
    return snapshot === undefined && !neverAllowed() ? { kind: 'unreadable' } : { kind: 'none' };
  };
  const standing = (owner: string, key: string): Standing => {
    const id = idOf(owner, key);
    const snapshot = look();
    if (settled.has(id)) return 'gone';
    const copy = copies.get(id);
    if (copy !== undefined && !copy.stored) return 'memory';
    if (snapshot !== undefined) return copy === undefined ? 'gone' : 'stored';
    return copy === undefined && neverAllowed() ? 'gone' : 'unsure';
  };

  const withKey = (key: string): SendFacts[] => {
    look();
    return [...copies.values()]
      .map((copy) => kind.about(copy.send))
      .filter((facts) => facts.key === key);
  };
  const canRead = (): boolean => look() !== undefined || neverAllowed();

  return Object.freeze({
    held,
    list(owner: string) {
      look(owner);
      return own(owner);
    },
    hasAny() {
      look();
      return copies.size > 0;
    },
    canRead,
    begin(subject: string, owner: string, make: () => T) {
      const before = held(subject, owner);
      if (before.kind !== 'none') return before;
      let send = make();
      // a key that is kept already is never written over
      for (let n = 0; n < 9 && copies.has(identify(send)); n += 1) send = make();
      const { key } = kind.about(send);
      const id = idOf(owner, key);
      shown.add(key);
      const stored = store(id, send);
      copies.set(id, { send, stored });
      if (!stored) return { kind: 'new' as const, send };
      // another tab may have begun one for the same thing in that very moment. Nobody can say which
      // was first, so the one that sees the other steps back, and so does one that cannot look: it has
      // not been sent, and the person still has it on the page
      const snapshot = look(owner);
      const other = own(owner).find(
        (s) => kind.about(s).subject === subject && kind.about(s).key !== key,
      );
      if (snapshot !== undefined && other === undefined) return { kind: 'new' as const, send };
      settled.add(id);
      copies.delete(id);
      removeStored(id);
      return other === undefined
        ? { kind: 'unreadable' as const }
        : { kind: 'held' as const, send: other };
    },
    standing,
    settle(owner: string, key: string) {
      const id = idOf(owner, key);
      settled.add(id);
      copies.delete(id);
      removeStored(id);
    },
    forget(owner: string, key: string) {
      const id = idOf(owner, key);
      const stands = standing(owner, key);
      if (stands === 'unsure') return false;
      if (stands === 'stored') {
        removeStored(id);
        const after = look();
        // only the device's own word, from a read that worked, that it holds the send no more
        if (after === undefined || after.sends.has(id)) return false;
      }
      copies.delete(id);
      return true;
    },
    withKey,
    holds(key: string) {
      if (!canRead()) return undefined;
      return withKey(key).length > 0;
    },
    claim(owner: string) {
      const snapshot = read();
      if (snapshot !== undefined && storage !== undefined) {
        const keeps = (send: T): boolean => {
          const facts = kind.about(send);
          return (
            facts.owner === owner ||
            (madeSince(options.openedAt, facts.at, now()) && !shown.has(facts.key))
          );
        };
        const marked = new Set(snapshot.marks.map((name) => name.slice(marks.length)));
        for (const name of snapshot.useless) removeStored(name.slice(entries.length));
        for (const [id, send] of snapshot.sends)
          if (!snapshot.inRecord.has(id) && !keeps(send)) removeStored(id);
        try {
          rewriteRecord((id, send) => !marked.has(id) && keeps(send));
          for (const name of snapshot.marks) {
            const at = Number(storage.getItem(name));
            if (!(now() - at <= MARK_MAX_AGE_MS)) storage.removeItem(name);
          }
        } catch {
          // refused: nothing of it is shown or sent, and the next load asks again
        }
      }
      for (const [id, copy] of copies) if (kind.about(copy.send).owner !== owner) copies.delete(id);
    },
    tidy() {
      try {
        rewriteRecord(() => true);
        return storage !== undefined;
      } catch {
        return false;
      }
    },
  });
}

/** Every name of one store on the device: its entries, its marks and the earlier builds' record. */
export function clearKeptSends(
  storageKey: string,
  storage: StorageLike | undefined,
  page: PageSends,
): void {
  const { copies } = page.of(storageKey);
  const known = [...copies.keys()].map((id) => entriesOf(storageKey) + id);
  copies.clear();
  if (storage === undefined) return;
  let names = known;
  try {
    names = namesIn(storage).filter(
      (name) => name.startsWith(entriesOf(storageKey)) || name.startsWith(marksOf(storageKey)),
    );
  } catch {
    // it cannot be read now: what this page knows of is removed all the same
  }
  for (const name of [storageKey, ...names]) {
    try {
      storage.removeItem(name);
    } catch {
      // storage blocked: nothing more can be done here
    }
  }
}

/** The names of one store's entries and what each holds. Throws when the storage cannot be read. */
export function entriesIn(
  storage: StorageLike,
  storageKey: string,
): { readonly name: string; readonly value: unknown }[] {
  return namesIn(storage)
    .filter((name) => name.startsWith(entriesOf(storageKey)))
    .flatMap((name) => {
      const raw = storage.getItem(name);
      return raw === null ? [] : [{ name, value: parsed(raw) }];
    });
}

/** Whether a change another tab made (the browser's storage event) may concern a store. */
export function concernsStore(name: string | null, storageKey: string): boolean {
  return (
    name === null ||
    name === storageKey ||
    name.startsWith(entriesOf(storageKey)) ||
    name.startsWith(marksOf(storageKey))
  );
}

/** The store an entry's name belongs to; undefined when the name is not an entry's. */
export function storeOfEntry(name: string): string | undefined {
  return name.startsWith(ENTRY_PREFIX) ? name.slice(ENTRY_PREFIX.length).split('/')[0] : undefined;
}

/**
 * What a send needs to know right before every attempt, and what the screen says when it may not go
 * out. "Nothing was sent" (`unchecked`) is only for a stop before the first request; after one, Fixora
 * may have it (`unconfirmed`).
 */
export function keptSend(
  standing: () => Standing,
  stopped: (why: 'elsewhere' | 'unchecked' | 'unconfirmed') => void,
): { readonly still: () => boolean; readonly gone: (tried: boolean) => void } {
  let last: Standing = 'stored';
  return {
    still: () => {
      last = standing();
      return maySend(last);
    },
    gone: (tried) => {
      stopped(last !== 'unsure' ? 'elsewhere' : tried ? 'unconfirmed' : 'unchecked');
    },
  };
}
