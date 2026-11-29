import { type ActionIntentStore, type ActionKind, deviceActionIntentStore } from './action-intents';
import type { FindingSettled, FindingsAnswer } from './findings';
import { deviceFindingIntentStore } from './finding-intents';
import type { JobIntent } from './job-intents';
import type { OfflineOperation, OfflineQueue } from './offline-queue';
import type { LoggedAnswer } from './offline-replay';
import { devicePartIntentStore } from './part-intents';
import { type IntentStore, type OfferAction, deviceIntentStore } from './pending-intents';
import {
  ROUTES,
  appointmentPath,
  findingsPath,
  offerPath,
  partsPath,
  scopeChangePath,
  scopePath,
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
export type StoreKind = 'finding' | 'scope' | 'scope_change' | 'part' | 'action' | 'offer';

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

interface OwnedStore {
  list(ownerId: string): readonly JobIntent<string, unknown>[];
  hasAny(): boolean;
}

export interface SyncStores {
  readonly finding: OwnedStore;
  readonly scope: OwnedStore;
  readonly scopeChange: OwnedStore;
  readonly part: OwnedStore;
  readonly action: Pick<ActionIntentStore, 'list'>;
  readonly offer: Pick<IntentStore, 'list'>;
}

/** The seven stores over this device's storage (each guards its own access). */
export function deviceSyncStores(): SyncStores {
  return Object.freeze({
    finding: deviceFindingIntentStore(),
    scope: deviceScopeIntentStore(),
    scopeChange: deviceScopeChangeIntentStore(),
    part: devicePartIntentStore(),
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
   * True when the person-bound stores hold something this list cannot show, because no owner is
   * known (offline after a reload, G-TECH-017-1). Never silently empty.
   */
  readonly hidden: boolean;
}

/**
 * Every unresolved send on the device, oldest first: the owner's entries of the four person-bound
 * stores, and every entry of the two stores that are not bound to a person (G-TECH-017-2).
 */
export function unconfirmedOf(stores: SyncStores, ownerId: string | undefined): UnconfirmedList {
  const items: UnconfirmedItem[] = [];
  const owned: readonly [StoreKind, OwnedStore][] = [
    ['finding', stores.finding],
    ['scope', stores.scope],
    ['scope_change', stores.scopeChange],
    ['part', stores.part],
  ];
  let hidden = false;
  for (const [store, kept] of owned) {
    if (ownerId === undefined) {
      if (kept.hasAny()) hidden = true;
      continue;
    }
    for (const intent of kept.list(ownerId)) {
      items.push({
        key: `${store}:${intent.idempotencyKey}`,
        store,
        action: intent.action,
        label: labelOf(store, intent.action),
        createdAt: intent.createdAt,
        href: hrefOf(store, intent.action, intent.subjectId),
      });
    }
  }
  for (const intent of stores.action.list()) {
    items.push({
      key: `action:${intent.idempotencyKey}`,
      store: 'action',
      action: intent.action,
      label: labelOf('action', intent.action),
      createdAt: intent.createdAt,
      href: hrefOf('action', intent.action, intent.subjectId),
    });
  }
  for (const intent of stores.offer.list()) {
    items.push({
      key: `offer:${intent.idempotencyKey}`,
      store: 'offer',
      action: intent.action,
      label: labelOf('offer', intent.action),
      createdAt: intent.createdAt,
      href: hrefOf('offer', intent.action, intent.offerId),
    });
  }
  return { items: Object.freeze(items.sort((a, b) => a.createdAt - b.createdAt)), hidden };
}

export interface WaitingList {
  /** The owner's queued findings, oldest first (the replay order). */
  readonly operations: readonly OfflineOperation[];
  /** True when the queue holds something this list cannot show (no owner known). */
  readonly hidden: boolean;
}

export function waitingOf(
  queue: Pick<OfflineQueue, 'list' | 'hasAny'>,
  ownerId: string | undefined,
): WaitingList {
  if (ownerId === undefined) return { operations: [], hidden: queue.hasAny() };
  return { operations: queue.list(ownerId), hidden: false };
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
  return {
    title: ANSWER_TITLES[kind],
    body: ANSWER_BODIES[kind],
    reapply,
    personOnly: !reapply,
  };
}

/** What the navigation's live region says when answers arrive on any screen (S-6). */
export function arrivalOf(fresh: readonly Pick<LoggedAnswer, 'replay'>[]): string {
  if (fresh.length === 0) return '';
  return fresh.some((a) => a.replay !== 'COMMITTED')
    ? 'Fixora did not save a finding you kept offline. Open Sync to review it.'
    : 'Fixora confirmed a finding you kept offline.';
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
    : 'Fixora could not take it on the last try. It was not saved.';
}

/** The human path (Technician App Specification section 14; the wording of FIX-TECH-014 D-8). */
export const SUPPORT_PATH = 'Ask your company or Fixora support';
