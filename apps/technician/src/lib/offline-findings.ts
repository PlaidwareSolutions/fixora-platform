import type { FindingIntent } from './finding-intents';
import type { FindingSettled } from './findings';
import type { Standing } from './kept-sends';
import type { Enqueued, OfflineOperation } from './offline-queue';
import type { ReplayResult } from './offline-replay';

/** Of a finding whose keeping this device never confirmed (a provisional one, FIX-TECH-017 section 10). */
export const ONLY_BY_TAP =
  'This device did not confirm that it kept this finding, so the app does not send it by itself. It may not have been sent yet. Sending it cannot record it twice.';
/** Of a finding the person asked to forget, which this device did not confirm. */
export const FORGET_NOT_DONE =
  'You asked to forget this finding, and this device did not confirm that. This page does not send it by itself, but another tab, or the app opened again, may still send it.';

/**
 * The findings screen's offline decisions (FIX-TECH-016 D-5, D-6, D-8, D-9; review MINOR-5), as pure
 * functions so the unit suite can hold them without a browser: whether a Save is sent, queued or
 * blocked, whether an Accept is sent, and what the screen shows and puts back in the form after a
 * replay. The component only applies them.
 */

/** The words being written and the finding they correct (the screen's `Draft`). */
export interface WordsDraft {
  readonly text: string;
  readonly correcting: string | null;
}

export type SaveRoute =
  /** A send of this job made online is still unresolved on this device: show it, keep nothing new. */
  | { readonly kind: 'pending'; readonly intent: FindingIntent }
  /** A finding of this job is already queued (this tab or another): nothing new is kept. */
  | { readonly kind: 'blocked'; readonly operation: OfflineOperation }
  /** Offline at the tap: queue it (an allowlisted operation), send nothing. */
  | { readonly kind: 'queue' }
  /** Online: the FIX-TECH-007 send. */
  | { readonly kind: 'send' };

export function routeSave(input: {
  readonly online: boolean;
  readonly held: FindingIntent | undefined;
  readonly queued: OfflineOperation | undefined;
}): SaveRoute {
  if (input.held !== undefined) return { kind: 'pending', intent: input.held };
  if (input.queued !== undefined) return { kind: 'blocked', operation: input.queued };
  return input.online ? { kind: 'send' } : { kind: 'queue' };
}

export type SaveShown =
  /** Nothing waits that the page could show: the words stay in the form, and this is said. */
  | { readonly kind: 'words_stay'; readonly say: 'unchecked' | 'full' | 'missing' }
  | {
      readonly kind: 'waiting';
      readonly operation: OfflineOperation;
      /** Another finding of the job waits; this one was not kept. */
      readonly blocked: boolean;
      /** The form is emptied: only when the device just confirmed that it, or this page, keeps them. */
      readonly empties: boolean;
      /** The device took it and did not show it again. */
      readonly unproven: boolean;
    };

/**
 * What the screen does after a Save offline. The words leave the form only when they are known to be
 * somewhere else. In every other case they stay, and the page says what is not known.
 */
export function shownAfterSave(
  queued: Exclude<Enqueued, { kind: 'refused' }>,
  stands: (operation: OfflineOperation) => Standing,
): SaveShown {
  if (queued.kind === 'unreadable')
    return { kind: 'words_stay', say: queued.full === true ? 'full' : 'unchecked' };
  const { operation } = queued;
  if (queued.kind === 'blocked')
    return { kind: 'waiting', operation, blocked: true, empties: false, unproven: false };
  const now = stands(operation);
  if (now === 'missing' || now === 'gone') return { kind: 'words_stay', say: 'missing' };
  const empties = queued.sure && (now === 'stored' || now === 'memory');
  return { kind: 'waiting', operation, blocked: false, empties, unproven: !empties };
}

/** Accepting is not an allowlisted operation: offline, nothing is sent and nothing is kept. */
export function routeAccept(online: boolean): 'send' | 'refuse_offline' {
  return online ? 'send' : 'refuse_offline';
}

/** The queued words as the form holds them, the correction included (review MINOR-1). */
export function draftOfQueued(operation: OfflineOperation): WordsDraft {
  return {
    text: operation.payload.description,
    correcting: operation.payload.supersedes_finding_id,
  };
}

export type ReplayShown =
  /** No definite answer: still queued; the screen says how the last try ended. */
  | { readonly kind: 'queued'; readonly lastTry: 'unconfirmed' | 'not_delivered' }
  /**
   * A definite answer. `words`: what goes back into the form (a conflict or a refusal: the device
   * keeps nothing, so the screen's memory is the only copy); null when nothing goes back.
   */
  | {
      readonly kind: 'settled';
      readonly settled: FindingSettled;
      readonly words: WordsDraft | null;
    };

/**
 * What the screen shows after a replay of this job. The words of a conflict or a refusal go back
 * into the form unless the person is already writing something else (their text is never
 * overwritten); a committed finding returns nothing (it is Fixora's record now), and its own words, if
 * they are still in the form, leave it.
 */
export function shownAfterReplay(result: ReplayResult, current: WordsDraft): ReplayShown {
  if (result.replay === 'RETRYABLE_FAILURE') {
    return {
      kind: 'queued',
      lastTry: result.settled.kind === 'unconfirmed' ? 'unconfirmed' : 'not_delivered',
    };
  }
  if (result.replay === 'COMMITTED')
    return {
      kind: 'settled',
      settled: result.settled,
      // the same words still in the form (the device had not confirmed them at the Save) are recorded now
      words:
        current.text === result.operation.payload.description
          ? { text: '', correcting: null }
          : null,
    };
  return {
    kind: 'settled',
    settled: result.settled,
    words: current.text.trim() === '' ? draftOfQueued(result.operation) : null,
  };
}
