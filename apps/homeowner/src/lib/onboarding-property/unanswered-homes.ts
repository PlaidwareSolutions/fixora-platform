import {
  type ApiFailure,
  type CommandOutcome,
  type PropertyResponse,
  isOutcomeUnknown,
  mayBeCarriedOut,
} from '@fixora/api-client';

import {
  type StorageLike,
  type VersionedRecord,
  readVersioned,
  writeVersioned,
} from '../pwa/local-state';

/**
 * A home that was added and had no clear answer. The server takes a second home with the same address
 * (that is on purpose), so only the same request code makes the same request once more the same one.
 * It is kept until it is answered, in this page and in the tab's storage, so that a reload does not
 * lose it.
 *
 * What is stored is the code, the household, the person and the time. No address: not in words, and not
 * as a fingerprint, because addresses are few enough to try one after the other against it. After a
 * reload the server itself compares instead: the same address under the kept code is the same request,
 * and another address is refused with `IDEMPOTENCY_KEY_REUSED`.
 */
export interface UnansweredHome {
  readonly key: string;
  readonly household: string;
  /** When it was first sent, by this device's clock. */
  readonly at: string;
  /** What was sent, known only to the page that sent it. Never stored. */
  readonly content?: string;
}

interface Kept {
  readonly person: string;
  readonly homes: readonly UnansweredHome[];
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const UNANSWERED_HOMES: VersionedRecord<Kept> = Object.freeze({
  key: 'fixora.homeowner.unanswered-homes',
  version: 1,
  parse: ({ person, homes }: Readonly<Record<string, unknown>>) => {
    if (typeof person !== 'string' || !Array.isArray(homes)) return undefined;
    const read = homes.flatMap((home: unknown): UnansweredHome[] =>
      isRecord(home) &&
      typeof home.key === 'string' &&
      typeof home.household === 'string' &&
      typeof home.at === 'string' &&
      !Number.isNaN(Date.parse(home.at))
        ? [{ key: home.key, household: home.household, at: home.at }]
        : [],
    );
    return read.length === homes.length ? { person, homes: read } : undefined;
  },
});

export interface UnansweredHomes {
  /** Those of this person, oldest first. Another person's are dropped. */
  all(person: string): readonly UnansweredHome[];
  keep(person: string, home: UnansweredHome): void;
  remove(person: string, key: string): void;
  clear(): void;
}

/** A failure of the storage never stops a screen or a request. */
export function createUnansweredHomes(storage: () => StorageLike | undefined): UnansweredHomes {
  // no other page writes to this tab's storage, so it is read once and this page knows the rest
  let kept: Kept | undefined;
  let read = false;
  const load = (): void => {
    if (read) return;
    let tab: StorageLike | undefined;
    try {
      tab = storage();
      tab?.getItem(UNANSWERED_HOMES.key);
    } catch {
      return; // asked again next time; what this page knows stays
    }
    read = true;
    const before = readVersioned(tab, UNANSWERED_HOMES, () => undefined);
    if (before !== undefined && (kept === undefined || kept.person === before.person))
      kept = { person: before.person, homes: [...before.homes, ...(kept?.homes ?? [])] };
  };
  const write = (next: Kept | undefined): void => {
    kept = next;
    if (!read) return; // what is stored is not known, so it is not written over
    try {
      if (next === undefined || next.homes.length === 0)
        storage()?.removeItem(UNANSWERED_HOMES.key);
      else
        writeVersioned(storage(), UNANSWERED_HOMES, {
          person: next.person,
          homes: next.homes.map(({ key, household, at }) => ({ key, household, at })),
        });
    } catch {
      // refused: this page still knows it, only a reload does not
    }
  };
  const all = (person: string): readonly UnansweredHome[] => {
    if (person === '') return []; // nobody is known yet: what is kept is somebody's, and stays
    load();
    if (kept !== undefined && kept.person !== person) write(undefined);
    return kept?.homes ?? [];
  };
  return Object.freeze<UnansweredHomes>({
    all,
    keep(person, home) {
      if (person === '') return;
      write({ person, homes: [...all(person).filter(({ key }) => key !== home.key), home] });
    },
    remove(person, removed) {
      if (person === '') return;
      write({ person, homes: all(person).filter(({ key }) => key !== removed) });
    },
    clear() {
      // also when it cannot be read: the person ended, so nothing of it may stay
      read = true;
      write(undefined);
    },
  });
}

type Added = CommandOutcome<PropertyResponse>;

/** The kept code belongs to another address. */
const isOther = (outcome: Added): boolean =>
  !outcome.ok &&
  outcome.failure.kind === 'api' &&
  outcome.failure.code === 'IDEMPOTENCY_KEY_REUSED';

/** Given before the server looked at the request: it says nothing of an earlier try. */
const isUnread = (failure: ApiFailure): boolean =>
  failure.kind === 'api'
    ? [401, 403, 429].includes(failure.status)
    : failure.kind === 'aborted' && failure.notSent === true;

export interface AddHome {
  readonly homes: UnansweredHomes;
  readonly person: string;
  readonly household: string;
  /** The household and the address, as they are sent. */
  readonly content: string;
  /** The person said that this is another home than the one without an answer. */
  readonly another: boolean;
  readonly now: () => Date;
  readonly newKey: () => string;
  /** Sends this home under the given code. */
  readonly send: (key: string) => Promise<Added>;
}

export type AddedHome =
  | { readonly kind: 'sent'; readonly outcome: Added }
  /** Nothing was added: it is another home than the one without an answer. */
  | { readonly kind: 'ask' };

/** Those kept over a reload: what was sent is not known here. */
export const unknownOf = (homes: readonly UnansweredHome[]): readonly UnansweredHome[] =>
  homes.filter((home) => home.content === undefined);

/**
 * Adds a home. While an earlier one has no answer the same address goes out under its code, and
 * another address only once the person confirmed that it is another home.
 */
export async function addHome(deps: AddHome): Promise<AddedHome> {
  const { homes, person, household, content, another, now, newKey, send } = deps;
  const before = homes.all(person);
  const same = before.find((home) => home.content === content);
  // kept over a reload: what it was is known to the server only, which is asked with this address
  const unknown = another ? [] : unknownOf(before);
  // of several nobody can tell here which one this address belongs to, and under a code that never
  // arrived it would be one more home
  if (same === undefined && unknown.length > 1) return { kind: 'ask' };
  for (const home of same === undefined ? unknown : [same]) {
    const outcome = await send(home.key);
    if (isOther(outcome)) continue;
    // Refused for what was sent, so this request was never carried out. Of a request kept over a
    // reload that is not known: what was sent now may be something else.
    const refused =
      home.content !== undefined &&
      !outcome.ok &&
      !isUnread(outcome.failure) &&
      !isOutcomeUnknown(outcome.failure);
    if (outcome.ok || outcome.state === 'aborted' || refused) {
      homes.remove(person, home.key);
      return { kind: 'sent', outcome };
    }
    // the earlier try may have added it, also when only the kept code tells of that try
    return { kind: 'sent', outcome: { ...outcome, unclear: true } };
  }
  if (before.length > 0 && !another) return { kind: 'ask' };
  const home: UnansweredHome = { key: newKey(), household, at: now().toISOString(), content };
  // before it is sent, so that a reload while it waits does not lose it
  homes.keep(person, home);
  const outcome = await send(home.key);
  if (!mayBeCarriedOut(outcome)) homes.remove(person, home.key);
  return { kind: 'sent', outcome };
}

/** How far the clocks of this device and of the server may differ. */
const CLOCKS_MS = 2 * 60_000;

/** Whether this home may be the one without an answer: it was made when that was sent, or later. */
export const mayBeIt = (
  home: Pick<PropertyResponse, 'created_at'>,
  asked: Pick<UnansweredHome, 'at'>,
): boolean => Date.parse(home.created_at) >= Date.parse(asked.at) - CLOCKS_MS;
