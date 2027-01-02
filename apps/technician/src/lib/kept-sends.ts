import { isUuid } from '@fixora/api-client';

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
 * - an entry is written once, by the page that makes the send, and never again once the device took it:
 *   nobody can bring back what another tab removed;
 * - what stands of a send is one of seven (`Standing`). A store the app sends from by itself (`byItself`)
 *   needs a second word of the device for that, the name that says the send is ready; an entry without
 *   it is provisional and goes only when the person says so.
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
  /** Whether the app sends these without a tap of the person (the offline queue). */
  readonly byItself?: true;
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
 * - `provisional`: the device holds it, and the page that made it could not finish keeping it: it goes
 *   only with a tap of the person, never by itself;
 * - `memory`: the device never took it (it refused the write, or allows no storage): this tab is the
 *   only place it is, so nobody else can have answered or forgotten it;
 * - `unsure`: the device holds or held it and cannot be read now. It is shown and kept; it is not sent,
 *   not said to be forgotten, and nothing new is begun in its place;
 * - `suspended`: the device holds it, and the person asked this page to forget it, which the device did
 *   not confirm: this page sends it only with a tap, which takes the wish back. Another page does not know;
 * - `missing`: this page tried to keep it, could not check that, and now it is not there. This page's own
 *   taking back may have worked after all, or another tab sent or forgot it: nobody here can say which;
 * - `gone`: answered or forgotten, here or in another tab.
 */
export type Standing =
  'stored' | 'provisional' | 'memory' | 'unsure' | 'suspended' | 'missing' | 'gone';

/** Whether the app may send it by itself. */
export const mayGoByItself = (standing: Standing): boolean =>
  standing === 'stored' || standing === 'memory';
/**
 * Whether a tap of the person on this send may send it. A `suspended` one goes on no path: a tap takes the
 * wish to forget it back first (`takeBack`, at the tap itself), so a wish that comes later still counts.
 */
export const maySend = (standing: Standing): boolean =>
  mayGoByItself(standing) || standing === 'provisional';

/** What is kept for one subject of an owner; `unreadable`: nothing is known, and it cannot be asked. */
export type Held<T> =
  | { readonly kind: 'held'; readonly send: T }
  | { readonly kind: 'none' }
  /** `full`: it can be read, and it refused to finish keeping a new one; nothing of that one is left. */
  | { readonly kind: 'unreadable'; readonly full?: true };

/** An earlier send that this page cannot account for (`KeptSends.unaccounted`). */
export interface Unaccounted<T> {
  readonly send: T;
  readonly key: string;
  /** Nobody here knows whether it was ever kept; otherwise it was answered or forgotten in another tab. */
  readonly missing: boolean;
  /** Its keeping was not confirmed when it was made, and that it is not there was not told yet. */
  readonly untold: boolean;
}

/** `sure: false`: taken by the device, which did not show it again; `standing` says what it knows. */
export interface Begun<T> {
  readonly kind: 'new';
  readonly send: T;
  readonly sure: boolean;
}

export interface KeptSends<T> {
  /** The owner's send for a subject (the oldest, if an earlier build's tab made a second one). */
  readonly held: (subject: string, owner: string) => Held<T>;
  /** The owner's sends, oldest first. */
  readonly list: (owner: string) => T[];
  /** Whether any send is kept, whoever's. */
  readonly hasAny: () => boolean;
  /** Whether the device can say now what it keeps (true too when it never allows storage at all). */
  readonly canRead: () => boolean;
  /** Whether the device answers a read right now; a page without any storage has nothing to ask. */
  readonly readsNow: () => boolean;
  /**
   * The owner's earlier sends for a subject that are not kept any more and that this page saw neither
   * the answer of nor an end by the person here. Fixora may have any of them. Changes nothing.
   */
  readonly unaccounted: (subject: string, owner: string) => readonly Unaccounted<T>[];
  /** The page said that this one is not there. */
  readonly toldMissing: (owner: string, key: string) => void;
  /** The person decided, with that said, to make a new one all the same. */
  readonly leaveBehind: (owner: string, key: string) => void;
  /** Keeps a new send, unless one is kept for the subject or the device cannot say whether one is. */
  readonly begin: (
    subject: string,
    owner: string,
    make: () => T,
  ) => Begun<T> | Exclude<Held<T>, { kind: 'none' }>;
  /**
   * The person wants this one sent after all: an earlier wish to forget it is over. Only for the tap
   * itself, before anything is waited for.
   */
  readonly takeBack: (owner: string, key: string) => void;
  /** The person wants this one sent: a provisional send becomes ready, if the device takes that. */
  readonly confirm: (owner: string, key: string) => void;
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
const READY_PREFIX = 'fixora-technician-ready.v1/';
const MARK_PREFIX = 'fixora-technician-gone.v1/';
/** What a mark becomes at a sign-out: the random id of the send alone, neither the person nor the store. */
const ENDED_PREFIX = 'fixora-technician-ended.v1/';
const PROBE_KEY = 'fixora-technician-probe';
const DAY_MS = 24 * 60 * 60 * 1000;
/** A mark outlives any tab that could still write the send back. */
const MARK_MAX_AGE_MS = 30 * DAY_MS;

const entriesOf = (storageKey: string): string => `${ENTRY_PREFIX}${storageKey}/`;
const readiesOf = (storageKey: string): string => `${READY_PREFIX}${storageKey}/`;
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

/** The random id at the end of an id or a name. */
const keyIn = (name: string): string => name.slice(name.lastIndexOf('/') + 1);

/** The random ids in an earlier builds' record, whichever store's it is. */
function idsIn(record: string | null): string[] {
  const value = parsed(record);
  if (!isPlain(value)) return [];
  const items = [value.intents, value.operations].flatMap((list) =>
    Array.isArray(list) ? (list as unknown[]) : [],
  );
  return items.flatMap((item) => {
    const key = isPlain(item) ? (item.operation_id ?? item.idempotencyKey) : undefined;
    return typeof key === 'string' ? [key] : [];
  });
}

/** One good read of the device. */
interface Snapshot<T> {
  /** Every send that counts, whoever's, by id. */
  readonly sends: ReadonlyMap<string, T>;
  /** The names of entries that are of no use: malformed, or too old. */
  readonly useless: readonly string[];
  /** The names of "ready" without an entry. */
  readonly leftOver: readonly string[];
  /** The names of marks, those of a sign-out included. */
  readonly marks: readonly string[];
  /** The earlier builds' record as read, and the ids of the sends in it that count. */
  readonly record: string | null;
  readonly inRecord: ReadonlySet<string>;
  /** Every id in that record, whether it counts or not. */
  readonly listed: ReadonlySet<string>;
  /** The sends the app may send by itself, as far as the device says. */
  readonly ready: ReadonlySet<string>;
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
  const { copies, settled, withheld, missing, unaccounted, suspended, fromRecord } = page.of<T>(
    kind.storageKey,
  );
  const entries = entriesOf(kind.storageKey);
  const readies = readiesOf(kind.storageKey);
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
      const ended = names.filter((name) => name.startsWith(ENDED_PREFIX));
      const endedKeys = new Set(ended.map((name) => name.slice(ENDED_PREFIX.length)));
      const said = names.filter((name) => name.startsWith(readies));
      const ready = new Set(said.map((name) => name.slice(readies.length)));
      const listed = new Set<string>();
      const sends = new Map<string, T>();
      const inRecord = new Set<string>();
      const useless: string[] = [];
      const record = storage.getItem(kind.storageKey);
      for (const item of itemsOf(record)) {
        const send = kind.parse(item);
        if (send === undefined || !fresh(send)) continue;
        const id = identify(send);
        listed.add(id);
        fromRecord.add(id);
        if (gone.has(id) || endedKeys.has(kind.about(send).key) || sends.has(id)) continue;
        sends.set(id, send);
        inRecord.add(id);
        ready.add(id);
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
      return {
        sends,
        useless,
        leftOver: said.filter((name) => !sends.has(name.slice(readies.length))),
        marks: [...marked, ...ended],
        record,
        inRecord,
        listed,
        ready,
      };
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

  /** Writes that a send of the earlier builds' record is gone. Whether the device has it, just read. */
  const mark = (id: string): boolean => {
    if (storage === undefined) return false;
    try {
      // one that is there is enough: a full device may refuse to write it again
      if (storage.getItem(marks + id) === null) storage.setItem(marks + id, String(now()));
      return storage.getItem(marks + id) !== null;
    } catch {
      return false;
    }
  };

  /**
   * Asks the device to remove one send; whether it did is for a later read to say. False when the send
   * was in the earlier builds' record and could not be marked as gone: a tab of such a build may still
   * write it back then, so unless it was answered it stays in the record too, where every page sees it.
   */
  const removeStored = (id: string, answered = false): boolean => {
    if (storage === undefined) return true;
    for (const name of [entries + id, readies + id]) {
      try {
        if (name.startsWith(entries) || kind.byItself === true) storage.removeItem(name);
      } catch {
        // refused: still there
      }
    }
    let listed: boolean;
    try {
      listed = itemsOf(storage.getItem(kind.storageKey)).some((item) => {
        const send = kind.parse(item);
        return send !== undefined && identify(send) === id;
      });
    } catch {
      listed = false; // not known now: what was seen before decides
    }
    if (!listed && !fromRecord.has(id)) return true;
    const marked = mark(id);
    if (!marked && !answered) return false;
    try {
      if (listed) {
        const gone = new Set(
          namesIn(storage)
            .filter((name) => name.startsWith(marks))
            .map((name) => name.slice(marks.length)),
        );
        rewriteRecord((other) => other !== id && !gone.has(other));
      }
    } catch {
      // refused: still there
    }
    // a full device may have room for the mark once the send is out of the record
    if (!marked) mark(id);
    return true;
  };

  /** Says that the app may send this one by itself. Whether the device took that; not yet read back. */
  const makeReady = (id: string): boolean => {
    if (storage === undefined) return false;
    try {
      storage.setItem(readies + id, String(now()));
      return true;
    } catch {
      return false;
    }
  };

  /** Puts a new send on the device. Whether the device took it; whether it is there is for a read to say. */
  const store = (id: string, send: T): boolean => {
    if (storage === undefined) return false;
    try {
      storage.setItem(entries + id, JSON.stringify(send));
      page.worked = true;
      return true;
    } catch {
      return false;
    }
  };

  /** Names that say nothing any more: "ready" without an entry, and marks that are old enough. */
  const sweep = (snapshot: Snapshot<T>): void => {
    if (storage === undefined) return;
    try {
      for (const name of snapshot.leftOver) storage.removeItem(name);
      for (const name of snapshot.marks) {
        const at = Number(storage.getItem(name));
        if (!(now() - at <= MARK_MAX_AGE_MS)) storage.removeItem(name);
      }
    } catch {
      // refused: the next look asks again
    }
  };

  /**
   * Reads the device and brings this page's copies in line with it; undefined when it cannot be read
   * (the copies then say what was last known). For a known owner, a send of theirs that the device
   * refused earlier is offered to it again.
   */
  const look = (owner?: string): Snapshot<T> | undefined => {
    const snapshot = read();
    const drop = (id: string, send: T): void => {
      copies.delete(id);
      if (!settled.has(id)) unaccounted.set(id, send);
    };
    for (const [id, copy] of copies) if (!fresh(copy.send)) drop(id, copy.send);
    if (snapshot === undefined) return undefined;
    for (const [id, copy] of copies)
      if (copy.stored && !snapshot.sends.has(id)) drop(id, copy.send);
    // gone after all: another tab ended it, or this page's own "Forget it" worked and could not be checked
    for (const id of suspended)
      if (!snapshot.sends.has(id)) {
        if (!settled.has(id)) missing.add(id);
        suspended.delete(id);
      }
    for (const [id, send] of snapshot.sends) {
      // answered, and the device refused the removal then: asked again
      if (settled.has(id)) {
        removeStored(id, true);
        continue;
      }
      const told = copies.get(id)?.told === true;
      // this page told the person that it is kept, and the device refused the last word of it then
      const ready =
        snapshot.ready.has(id) ||
        (told && kind.byItself === true && makeReady(id) && read()?.ready.has(id) === true);
      copies.set(id, { send, stored: true, ready, told });
      unaccounted.delete(id);
    }
    if (owner !== undefined) {
      for (const [id, copy] of copies)
        if (!copy.stored && kind.about(copy.send).owner === owner)
          copies.set(id, { ...copy, stored: store(id, copy.send) });
      sweep(snapshot);
    }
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
    if (snapshot !== undefined) {
      if (copy === undefined) return missing.has(id) ? 'missing' : 'gone';
      if (suspended.has(id)) return 'suspended';
      return kind.byItself === true && !copy.ready ? 'provisional' : 'stored';
    }
    return copy === undefined && neverAllowed() ? 'gone' : 'unsure';
  };

  const withKey = (key: string): SendFacts[] => {
    look();
    return [...copies.values()]
      .map((copy) => kind.about(copy.send))
      .filter((facts) => facts.key === key);
  };
  const canRead = (): boolean => look() !== undefined || neverAllowed();
  const readsNow = (): boolean => storage === undefined || look() !== undefined;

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
    readsNow,
    unaccounted(subject: string, owner: string) {
      look(owner);
      return [...unaccounted].flatMap(([id, send]) => {
        const facts = kind.about(send);
        if (facts.subject !== subject || facts.owner !== owner) return [];
        const untold = withheld.has(id);
        const aged = !fresh(send);
        return [{ send, key: facts.key, missing: untold || missing.has(id) || aged, untold }];
      });
    },
    toldMissing(owner: string, key: string) {
      const id = idOf(owner, key);
      if (unaccounted.has(id) && withheld.delete(id)) missing.add(id);
    },
    leaveBehind(owner: string, key: string) {
      const id = idOf(owner, key);
      if (unaccounted.delete(id)) withheld.delete(id);
    },
    begin(subject: string, owner: string, make: () => T) {
      const before = held(subject, owner);
      if (before.kind !== 'none') return before;
      for (const [id, left] of withheld) {
        const facts = kind.about(left);
        if (facts.subject !== subject || facts.owner !== owner) continue;
        // one whose keeping could not be checked is not there now. That is told (`standing` says
        // `missing`) before anything new is made in its place; the next one then is a new one
        withheld.delete(id);
        missing.add(id);
        return { kind: 'new' as const, send: left, sure: false };
      }
      let send = make();
      // a key that is kept already is never written over
      for (let n = 0; n < 9 && copies.has(identify(send)); n += 1) send = make();
      const { key } = kind.about(send);
      const id = idOf(owner, key);
      shown.add(key);
      if (!store(id, send)) {
        // the device took nothing: this page is the only place it is
        copies.set(id, { send, stored: false, ready: false, told: true });
        return { kind: 'new' as const, send, sure: true };
      }
      // another tab may have begun one for the same thing in that very moment. Nobody can say which
      // was first, so the one that sees the other steps back, and so does one that cannot look: it has
      // not been sent, and the person still has it on the page
      const snapshot = look(owner);
      // taken and not there: another tab showed it, and forgot it or sent it, or the device dropped it.
      // It is not written again, and the person is told (`standing` says `missing`)
      if (snapshot !== undefined && !snapshot.sends.has(id)) {
        missing.add(id);
        unaccounted.set(id, send);
        return { kind: 'new' as const, send, sure: false };
      }
      const other = own(owner).find(
        (s) => kind.about(s).subject === subject && kind.about(s).key !== key,
      );
      const wanted = snapshot !== undefined && other === undefined;
      if (wanted && (kind.byItself !== true || makeReady(id))) {
        copies.set(id, { send, stored: true, ready: true, told: true });
        const sure = kind.byItself !== true || look()?.ready.has(id) === true;
        // its words may still be in a form: if it goes, that is told before they make a second one
        if (!sure) withheld.set(id, send);
        return { kind: 'new' as const, send, sure };
      }
      removeStored(id);
      // not seen to be gone: it stays this page's too, as what every other page would show. So it gets
      // no second key beside it, and nothing sends it but a tap of the person
      const left = read()?.sends.has(id) !== false;
      if (!left) copies.delete(id);
      else {
        copies.set(id, { send, stored: true, ready: false, told: false });
        withheld.set(id, send);
      }
      if (other !== undefined) return { kind: 'held' as const, send: other };
      // it could be read, and had no room for the second name
      return wanted && !left
        ? { kind: 'unreadable' as const, full: true as const }
        : { kind: 'unreadable' as const };
    },
    takeBack(owner: string, key: string) {
      suspended.delete(idOf(owner, key));
    },
    confirm(owner: string, key: string) {
      if (standing(owner, key) === 'provisional') makeReady(idOf(owner, key));
    },
    standing,
    settle(owner: string, key: string) {
      const id = idOf(owner, key);
      settled.add(id);
      withheld.delete(id);
      unaccounted.delete(id);
      copies.delete(id);
      removeStored(id, true);
    },
    forget(owner: string, key: string) {
      const id = idOf(owner, key);
      const stands = standing(owner, key);
      if (stands === 'unsure') {
        // not done, and not to be sent by this page either when it can be read again
        if (copies.has(id)) suspended.add(id);
        return false;
      }
      if (stands !== 'memory') {
        const ended = removeStored(id);
        const after = look();
        // still there, or not known: not forgotten, and not sent by this page without a tap
        if (after === undefined ? copies.has(id) : after.sends.has(id)) suspended.add(id);
        // only the device's own word, from a read that worked, that it holds the send no more
        if (after === undefined)
          return (stands === 'gone' || stands === 'missing') && neverAllowed();
        if (!ended || after.sends.has(id) || after.listed.has(id)) return false;
      }
      suspended.delete(id);
      copies.delete(id);
      // one that was gone before the tap ended elsewhere: what Fixora has of it is still not known
      if (stands !== 'gone' && stands !== 'missing') {
        withheld.delete(id);
        missing.delete(id);
        unaccounted.delete(id);
      }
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
        for (const name of snapshot.useless) removeStored(name.slice(entries.length));
        for (const [id, send] of snapshot.sends)
          if (!snapshot.inRecord.has(id) && !keeps(send)) removeStored(id);
        try {
          rewriteRecord((id, send) => snapshot.inRecord.has(id) && keeps(send));
        } catch {
          // refused: nothing of it is shown or sent, and the next load asks again
        }
        sweep(snapshot);
      }
      // nothing of another person stays in this page's memory either
      const theirs = (id: string): boolean => !id.startsWith(idOf(owner, ''));
      for (const ids of [copies, withheld, unaccounted, missing])
        for (const id of [...ids.keys()]) if (theirs(id)) ids.delete(id);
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

/**
 * Every name of one store on the device, at a sign-out: its entries, what says that they are ready, its
 * marks and the earlier builds' record. A tab of such a build may write its record back afterwards, so
 * what was in it, or was marked as gone, leaves the random id of the send behind and nothing else, for
 * as long as a mark stays. If the device refuses that, nothing is left.
 */
export function clearKeptSends(
  storageKey: string,
  storage: StorageLike | undefined,
  page: PageSends,
  now: number = Date.now(),
): void {
  const { copies, withheld, missing, unaccounted, suspended, fromRecord } = page.of(storageKey);
  const known = [...copies.keys()].flatMap((id) => [
    entriesOf(storageKey) + id,
    readiesOf(storageKey) + id,
  ]);
  const ended = new Set([...suspended, ...fromRecord].map(keyIn));
  copies.clear();
  withheld.clear();
  missing.clear();
  unaccounted.clear();
  suspended.clear();
  fromRecord.clear();
  if (storage === undefined) return;
  let names = known;
  try {
    names = namesIn(storage).filter((name) =>
      [entriesOf, readiesOf, marksOf].some((of) => name.startsWith(of(storageKey))),
    );
    for (const name of names) if (name.startsWith(marksOf(storageKey))) ended.add(keyIn(name));
    for (const item of idsIn(storage.getItem(storageKey))) ended.add(item);
  } catch {
    // it cannot be read now: what this page knows of is removed all the same
  }
  const leave = (key: string): boolean => {
    try {
      if (isUuid(key)) storage.setItem(ENDED_PREFIX + key, String(now));
      return true;
    } catch {
      return false;
    }
  };
  // before the rest goes, so no tab finds neither; a full device has room for it only afterwards
  const again = [...ended].filter((key) => !leave(key));
  for (const name of [storageKey, ...names]) {
    try {
      storage.removeItem(name);
    } catch {
      // storage blocked: nothing more can be done here
    }
  }
  // refused twice: nothing is left of it, and an earlier build's tab could bring it back (the plan, 10.6)
  for (const key of again) leave(key);
}

/**
 * What a screen says after "Forget it" was not confirmed: the device still holds the send (`kept`), or
 * it could not be checked right then (`not_seen`), whatever a later read says.
 */
export const refusedForget = (standing: Standing): 'kept' | 'not_seen' =>
  standing === 'unsure' || standing === 'missing' || standing === 'gone' ? 'not_seen' : 'kept';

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
    name.startsWith(ENDED_PREFIX) ||
    [entriesOf, readiesOf, marksOf].some((of) => name.startsWith(of(storageKey)))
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
  stopped: (why: 'elsewhere' | 'missing' | 'kept' | 'unchecked' | 'unconfirmed') => void,
): { readonly still: () => boolean; readonly gone: (tried: boolean) => void } {
  let last: Standing = 'stored';
  return {
    still: () => {
      last = standing();
      return maySend(last);
    },
    gone: (tried) => {
      if (last === 'missing' || last === 'suspended')
        stopped(last === 'missing' ? 'missing' : 'kept');
      else stopped(last !== 'unsure' ? 'elsewhere' : tried ? 'unconfirmed' : 'unchecked');
    },
  };
}
