import { type ActionKind, deviceActionIntentStore } from './action-intents';
import type { FindingSettled, FindingsAnswer } from './findings';
import { deviceFindingIntentStore } from './finding-intents';
import type { OfflineOperation, OfflineQueue } from './offline-queue';
import type { LoggedAnswer, ReplayResult } from './offline-replay';
import { devicePartIntentStore } from './part-intents';
import { deviceTaskIntentStore } from './task-intents';
import { type OfferAction, deviceIntentStore } from './pending-intents';
import {
  ROUTES,
  appointmentPath,
  findingsPath,
  offerPath,
  partsPath,
  scopeChangePath,
  scopePath,
  tasksPath,
  visitTimePath,
} from './routes';
import { deviceScopeChangeIntentStore } from './scope-change-intents';
import { deviceScopeIntentStore } from './scope-intents';

/**
 * The Sync Center (FIX-TECH-017 plan S-1 to S-7; Technician App Specification sections 5, 7, 11 and
 * 14; Client Experience Standard sections 12, 13 and 26). It lists, without hiding any, what this
 * device holds that Fixora has not confirmed, and the answers of replays this tab received. It decides
 * nothing about the server's records: every outcome is the server's answer, Fixora's current state is
 * a fresh read, and the only thing this screen sends is the FIX-TECH-016 replay on the person's tap.
 *
 * What is not listed, because it does not exist (plan section 0): no photo or evidence metadata waits
 * on the device (FIX-TECH-016 Part 3, OD-TECH-016-01) and no note or checklist progress is queued
 * (Part 4, G-TECH-016-1 and 2). There is no row, count or placeholder for them.
 */

/** The reads of this screen (both already called by the app); it adds no write. */
export const SYNC_OPERATIONS = Object.freeze([
  'getOrganizationMemberships',
  'getTechnicianFindings',
] as const);

/** The stores that keep an unresolved send ("not confirmed"), each resent only by the person's tap. */
export type StoreKind = 'finding' | 'scope' | 'scope_change' | 'part' | 'task' | 'action' | 'offer';

/** One unresolved send as the Sync Center lists it: what it is, when it was tapped, where to check it. */
export interface UnconfirmedItem {
  readonly key: string;
  readonly store: StoreKind;
  readonly action: string;
  readonly label: string;
  /** Epoch milliseconds, device clock: the time of the tap. */
  readonly createdAt: number;
  /** The screen where "Check with Fixora" is; undefined when the stored subject is not a usable id. */
  readonly href: string | undefined;
}

/** A stored unresolved send of any person-bound store, as the Sync Center needs it. */
interface StoredSend {
  readonly action: string;
  readonly idempotencyKey: string;
  readonly createdAt: number;
  /** The job, appointment, technician or profile step the send is for (a job's request id). */
  readonly subjectId?: string;
  /** An offer response names its offer instead. */
  readonly offerId?: string;
}

/** Every store the Sync Center reads is bound to the signed-in person (FIX-TECH-OWNER-BIND). */
interface OwnedStore {
  list(ownerId: string): readonly StoredSend[];
  hasAny(): boolean;
  /**
   * True only when the device says the send is gone. A job's store takes the key, then the owner; the
   * appointment and offer stores the owner, then the key.
   */
  forget(subjectId: string, keyOrOwner: string, ownerOrKey: string): boolean;
  /** Whether the device holds a send, whoever's; undefined when its storage cannot be read. */
  holds(sendKey: string): boolean | undefined;
  /** False while the device cannot say what it keeps. */
  canRead(): boolean;
}

export interface SyncStores {
  readonly finding: OwnedStore;
  readonly scope: OwnedStore;
  readonly scopeChange: OwnedStore;
  readonly part: OwnedStore;
  readonly task: OwnedStore;
  readonly action: OwnedStore;
  readonly offer: OwnedStore;
}

/** The eight stores over this device's storage (each guards its own access). */
export function deviceSyncStores(): SyncStores {
  return Object.freeze({
    finding: deviceFindingIntentStore(),
    scope: deviceScopeIntentStore(),
    scopeChange: deviceScopeChangeIntentStore(),
    part: devicePartIntentStore(),
    task: deviceTaskIntentStore(),
    action: deviceActionIntentStore(),
    offer: deviceIntentStore(),
  });
}

/** Plain words for every stored action. An action this table does not hold is still listed. */
export const UNCONFIRMED_LABELS: Readonly<Record<StoreKind, Readonly<Record<string, string>>>> =
  Object.freeze({
    finding: Object.freeze({
      record: 'A finding',
      accept: 'Accepting the job to start your review',
    }),
    scope: Object.freeze({ confirm: 'Confirming the scope', start: 'Starting the work' }),
    scope_change: Object.freeze({
      request: 'A scope change request',
      path: 'Your choice after a rejected scope change',
    }),
    part: Object.freeze({ record: 'A part you installed' }),
    task: Object.freeze({ record: 'A task you did' }),
    action: Object.freeze({
      reschedule: 'Rescheduling an appointment',
      cancel: 'Cancelling an appointment',
      en_route: "I'm on my way",
      arrived: "I've arrived",
      availability: 'Your availability',
      profile_start: 'Starting your technician profile',
      profile_submit: 'Submitting your technician profile',
      schedule: 'Setting the visit time',
    } satisfies Record<ActionKind, string>),
    offer: Object.freeze({
      accept: 'Accepting a job offer',
      decline: 'Declining a job offer',
    } satisfies Record<OfferAction, string>),
  });

export function labelOf(store: StoreKind, action: string): string {
  const words = UNCONFIRMED_LABELS[store];
  return Object.hasOwn(words, action) ? (words[action] ?? '') : 'A request this app does not name';
}

/** The screen of a stored send (where its "Check with Fixora" is), from its subject. */
export function hrefOf(store: StoreKind, action: string, subjectId: string): string | undefined {
  switch (store) {
    case 'finding':
      return findingsPath(subjectId);
    case 'scope':
      return scopePath(subjectId);
    case 'scope_change':
      return scopeChangePath(subjectId);
    case 'part':
      return partsPath(subjectId);
    case 'task':
      return tasksPath(subjectId);
    case 'offer':
      return offerPath(subjectId);
    case 'action':
      if (action === 'availability') return ROUTES.availability;
      if (action === 'profile_start' || action === 'profile_submit') return ROUTES.home;
      if (action === 'schedule') return visitTimePath(subjectId);
      return appointmentPath(subjectId);
  }
}

export interface UnconfirmedList {
  readonly items: readonly UnconfirmedItem[];
  /**
   * True when the stores hold something this list cannot show, because no owner is known (offline
   * after a reload, G-TECH-017-1). Never silently empty.
   */
  readonly hidden: boolean;
  /**
   * Review MINOR-2: true when the owner is known, a store holds entries, and none of them is the
   * owner's (another sign-in's work still on this device). Said without words, kind or link.
   */
  readonly others: boolean;
}

const subjectOf = (entry: StoredSend): string => entry.subjectId ?? entry.offerId ?? '';

const itemKey = (store: StoreKind, entry: StoredSend): string => `${store}:${entry.idempotencyKey}`;

const ownedOf = (stores: SyncStores): readonly [StoreKind, OwnedStore][] => [
  ['finding', stores.finding],
  ['scope', stores.scope],
  ['scope_change', stores.scopeChange],
  ['part', stores.part],
  ['task', stores.task],
  ['action', stores.action],
  ['offer', stores.offer],
];

/** What became of a send the person asked this device to forget. */
export type Forgotten = 'forgotten' | 'gone' | 'kept' | 'unchecked';

/**
 * Removes one listed send of the owner from this device, whatever its screen still offers, so no
 * stored send can stay for ever. It undoes nothing at Fixora. `gone` when it was already gone (another
 * tab got its answer); `kept` when the device still holds it after this; `unchecked` when it cannot say.
 */
export function forgetUnconfirmed(stores: SyncStores, ownerId: string, key: string): Forgotten {
  for (const [store, kept] of ownedOf(stores)) {
    if (!key.startsWith(`${store}:`)) continue;
    const sendKey = key.slice(store.length + 1);
    const entry = kept.list(ownerId).find((intent) => intent.idempotencyKey === sendKey);
    if (entry === undefined) {
      // not the caller's to forget: what stays, or cannot be checked, is not said to be gone
      const holds = kept.holds(sendKey);
      return holds === undefined ? 'unchecked' : holds ? 'kept' : 'gone';
    }
    const gone =
      store === 'action' || store === 'offer'
        ? kept.forget(subjectOf(entry), ownerId, sendKey)
        : kept.forget(subjectOf(entry), sendKey, ownerId);
    if (gone) return 'forgotten';
    const holds = kept.holds(sendKey);
    return holds === undefined ? 'unchecked' : holds ? 'kept' : 'gone';
  }
  return 'gone';
}

/**
 * Every unresolved send of the owner on the device, oldest first, from all seven person-bound stores
 * (the appointment and offer stores are bound since FIX-TECH-OWNER-BIND; G-TECH-017-2 withdrawn).
 */
export function unconfirmedOf(stores: SyncStores, ownerId: string | undefined): UnconfirmedList {
  const items: UnconfirmedItem[] = [];
  let hidden = false;
  let others = false;
  for (const [store, kept] of ownedOf(stores)) {
    // read before the owner's list (defensive: every list is read only since second review MINOR-1)
    const held = kept.hasAny();
    if (ownerId === undefined) {
      if (held) hidden = true;
      continue;
    }
    const own = kept.list(ownerId);
    if (held && own.length === 0) others = true;
    for (const intent of own) {
      const subjectId = subjectOf(intent);
      items.push({
        key: itemKey(store, intent),
        store,
        action: intent.action,
        label: labelOf(store, intent.action),
        createdAt: intent.createdAt,
        href: hrefOf(store, intent.action, subjectId),
      });
    }
  }
  return {
    items: Object.freeze(items.sort((a, b) => a.createdAt - b.createdAt)),
    hidden,
    others,
  };
}

export interface WaitingList {
  /** The owner's queued findings, oldest first (the replay order). */
  readonly operations: readonly OfflineOperation[];
  /** True when the queue holds something this list cannot show (no owner known). */
  readonly hidden: boolean;
  /** Review MINOR-2: the queue holds another sign-in's entries only (said without words). */
  readonly others: boolean;
}

export function waitingOf(
  queue: Pick<OfflineQueue, 'list' | 'hasReadable'>,
  ownerId: string | undefined,
): WaitingList {
  // final-tip review MINOR-1: only entries this build reads count here; an unreadable one (another
  // build's kind, a corrupt record) is no one's work this page can show (it only holds the update)
  if (ownerId === undefined) return { operations: [], hidden: queue.hasReadable(), others: false };
  const operations = queue.list(ownerId);
  return { operations, hidden: false, others: operations.length === 0 && queue.hasReadable() };
}

/** Whether the lists are all there is: false while the device cannot say what it keeps. */
export function listsAreWhole(stores: SyncStores, queue: Pick<OfflineQueue, 'canRead'>): boolean {
  return queue.canRead() && ownedOf(stores).every(([, kept]) => kept.canRead());
}

/** Fixora's record of the job now, read fresh for a conflict or a refusal (S-7). */
export type CurrentState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'read'; readonly answer: FindingsAnswer }
  | { readonly kind: 'error'; readonly reference: string };

/** What a conflict or refusal shows, and the only paths it offers (S-7). */
export interface Review {
  readonly title: string;
  readonly body: string;
  /** "Put my words back on the job's screen": only where Fixora says it takes a finding now. */
  readonly reapply: boolean;
  /** A person is the only path offered (worded so). */
  readonly personOnly: boolean;
  /**
   * Review MINOR-4: Fixora's record is still being read, so neither the reapply nor "a person
   * needs to look at this" is said yet (a neutral line instead).
   */
  readonly pending: boolean;
}

export const ANSWER_TITLES: Readonly<Record<FindingSettled['kind'], string>> = Object.freeze({
  saved: 'Finding saved. Fixora confirmed it.',
  changed: 'The job changed before your finding was sent',
  correction_stale: 'The finding you were correcting had already been corrected',
  not_now: 'Fixora does not take findings on this job now',
  forbidden: 'Fixora did not let you record this finding',
  invalid: 'Fixora did not accept this finding as written',
  key_reused: 'This send saved nothing',
  // never logged (a retryable try stays queued), named so no answer is ever shown without words
  not_delivered: 'Fixora could not take your finding',
  unconfirmed: 'We could not confirm whether your finding was saved',
  failed: 'Your finding could not be sent',
});

const ANSWER_BODIES: Readonly<Record<FindingSettled['kind'], string>> = Object.freeze({
  saved: 'It is one of the findings of this job as Fixora holds it.',
  changed: 'Fixora saved nothing from this send. Fixora’s record of the job is shown as it is now.',
  correction_stale: 'Fixora saved nothing from this send.',
  not_now: 'Fixora saved nothing from this send.',
  forbidden: 'Fixora saved nothing from this send and does not say why here.',
  invalid: 'Fixora saved nothing from this send.',
  key_reused: 'Fixora saved nothing from this send.',
  not_delivered: 'It was not saved.',
  unconfirmed: 'It may or may not have been saved.',
  failed: 'This app does not know whether it was saved.',
});

/** The answers whose words may go back into the form for a new tap, when Fixora takes a finding now. */
const REAPPLY: ReadonlySet<FindingSettled['kind']> = new Set([
  'changed',
  'correction_stale',
  'invalid',
]);

/**
 * The review of one conflict or refusal. A refusal of the assignment or eligibility (`forbidden`), of
 * the job's state (`not_now`) and a reused key never offer the words back: a person resolves them.
 * The others offer it only when the fresh read says Fixora takes a finding now (the exact boolean
 * true); a save is then a new request the server checks again. Nothing is merged or compared here.
 */
export function reviewOf(answer: Pick<LoggedAnswer, 'settled'>, current: CurrentState): Review {
  const kind = answer.settled.kind;
  const takesNow =
    current.kind === 'read' &&
    current.answer.kind === 'findings' &&
    // the exact boolean true only (as parseFindings reads it), never a truthy value
    Object.is(current.answer.view.canRecord, true);
  const reapply = REAPPLY.has(kind) && takesNow;
  // only an answer that could offer the reapply waits for the read; a refusal never offers it
  const pending = REAPPLY.has(kind) && current.kind === 'loading';
  return {
    title: ANSWER_TITLES[kind],
    body: ANSWER_BODIES[kind],
    reapply,
    personOnly: !reapply && !pending,
    pending,
  };
}

/** What the navigation's live region says when answers arrive on any screen (S-6). */
export function announcementOf(fresh: readonly Pick<LoggedAnswer, 'replay'>[]): string {
  if (fresh.length === 0) return '';
  return fresh.some((a) => a.replay !== 'COMMITTED')
    ? 'Fixora did not save a finding you kept offline. Open Sync to review it.'
    : 'Fixora confirmed a finding you kept offline.';
}

/**
 * Review MINOR-5: the navigation's live region text for the n-th announcement of arriving answers. Consecutive announcements with
 * the same words alternate a trailing no-break space, so the text changes and is announced again.
 */
export function announcementText(
  fresh: readonly Pick<LoggedAnswer, 'replay'>[],
  n: number,
): string {
  const words = announcementOf(fresh);
  return words === '' || n % 2 === 0 ? words : `${words}\u00a0`;
}

/** The count the navigation shows: answers that need the person's review. */
export function toReview(answers: readonly Pick<LoggedAnswer, 'replay'>[]): number {
  return answers.filter((a) => a.replay !== 'COMMITTED').length;
}

/** The words of a still-queued entry's last try, if it got no definite answer (S-2). */
export function lastTryWords(settled: FindingSettled | undefined): string | undefined {
  if (settled === undefined) return undefined;
  return settled.kind === 'unconfirmed'
    ? 'The last try got no answer, so it may or may not have been saved. Sending it again cannot record it twice.'
    : 'Fixora did not take the last try. An earlier try may have been saved. Sending it again cannot record it twice.';
}

/**
 * Second review MINOR-3: the newest read per key wins. Each read takes a token; an answer is applied
 * only while its token is still the newest for its key, so an older answer landing after a newer
 * one, or a read started before "Check again" (which resets every key), is dropped.
 */
export function createLatestReads(): {
  begin(key: string): number;
  isLatest(key: string, token: number): boolean;
  has(key: string): boolean;
  reset(): void;
} {
  let next = 0;
  const latest = new Map<string, number>();
  return {
    begin(key) {
      next += 1;
      latest.set(key, next);
      return next;
    },
    isLatest(key, token) {
      return latest.get(key) === token;
    },
    has(key) {
      return latest.has(key);
    },
    reset() {
      latest.clear();
    },
  };
}

/**
 * Second review MINOR-3: one re-read per return to the page. `focus` and `visibilitychange` both
 * fire when the person comes back; only the first after being away (`blur` or hidden) re-reads.
 */
export function createReturnGate(): { away(): void; back(): boolean } {
  let wasAway = false;
  return {
    away() {
      wasAway = true;
    },
    back() {
      if (!wasAway) return false;
      wasAway = false;
      return true;
    },
  };
}

/** The human path (Technician App Specification section 14; the wording of FIX-TECH-014 D-8). */
export const SUPPORT_PATH = 'Ask your company or Fixora support';

/** What a Send now round reports (review MINOR-3, second review MINOR-4). */
export type SyncSendOutcome =
  | 'done'
  | 'some_done'
  | 'no_answer'
  | 'nothing_left'
  | 'not_sent'
  /** The device cannot say what it keeps now: nothing of it was sent. */
  | 'unchecked'
  /** A try went out and the round was stopped before an answer: Fixora may have it. */
  | 'unconfirmed';

/**
 * Send now's result from the round's answers and what still waits: nothing answered while something
 * waits (the owner could not be read, or the sign-in changed); nothing left to send; only retryable
 * tries (nothing confirmed); or at least one definite answer.
 */
export function sentOutcome(
  results: readonly Pick<ReplayResult, 'replay'>[],
  stillWaiting: number,
): SyncSendOutcome {
  if (results.length === 0) return stillWaiting === 0 ? 'nothing_left' : 'not_sent';
  // second review MINOR-4: a round of retryable tries only confirmed nothing
  if (results.every((r) => r.replay === 'RETRYABLE_FAILURE')) return 'no_answer';
  // final review MINOR-2, narrow review 2: "done" only when nothing still waits, whatever stopped
  // the round (a try with no answer, the sign-in changed, the build was replaced, more was queued)
  return stillWaiting > 0 ? 'some_done' : 'done';
}

/**
 * Send now's round (narrow review 4): the person the round is for is read AT THE TAP, before the
 * replay starts, and what still waits is counted for that person when the answer lands.
 */
export async function roundOfSendNow(args: {
  readonly ownerNow: () => string | undefined | null;
  readonly run: () => Promise<readonly Pick<ReplayResult, 'replay'>[]>;
  readonly waitingFor: (ownerId: string) => number;
  readonly canRead: () => boolean;
  /** Whether a try of what the tap was for went out without its outcome being told. */
  readonly wentOut: () => boolean;
}): Promise<SyncSendOutcome> {
  const roundOwner = args.ownerNow();
  const results = await args.run();
  if (results.length === 0 && args.wentOut()) return 'unconfirmed';
  if (results.length === 0 && !args.canRead()) return 'unchecked';
  return sentOutcome(results, typeof roundOwner === 'string' ? args.waitingFor(roundOwner) : 0);
}

/**
 * Final review MINOR-3: reads Fixora's record of each conflict or refusal under review, one token
 * per read; a read is applied only while it is the newest for its answer (an older one, or one
 * started before Check again or a return to the page, is dropped).
 */
export function readRecords(args: {
  readonly answers: readonly Pick<LoggedAnswer, 'operationId' | 'replay'>[];
  readonly reads: ReturnType<typeof createLatestReads>;
  readonly load: (operationId: string) => Promise<CurrentState>;
  readonly apply: (operationId: string, state: CurrentState) => void;
  readonly alive: () => boolean;
}): void {
  for (const answer of args.answers) {
    if (answer.replay === 'COMMITTED' || args.reads.has(answer.operationId)) continue;
    const token = args.reads.begin(answer.operationId);
    void args.load(answer.operationId).then((state) => {
      if (!args.alive() || !args.reads.isLatest(answer.operationId, token)) return;
      args.apply(answer.operationId, state);
    });
  }
}

/**
 * Final review MINOR-3: Check again and a return to the page start over: every read in flight is
 * superseded and what was read before is cleared, so the page shows "Checking Fixora's record"
 * until this time's read lands, and the reapply is never offered on an earlier read.
 */
export function restartRecords(args: {
  readonly reads: ReturnType<typeof createLatestReads>;
  readonly clear: () => void;
}): void {
  args.reads.reset();
  args.clear();
}
