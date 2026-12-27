import type { Loaded } from '../use-read';
import type { QueueRefusal } from './refusals';

/**
 * When the staff home reads its queues again by itself (G-OPS-004-10 D-7), the one exception to "no
 * polling interval" (OD-W8-20 A): the worker opens an incident's case and no notice of it reaches the
 * page. The figures are engineering's, not a response time anybody promised.
 */
export const REREAD_EVERY_MS = 60_000;
/** After failed reads the wait doubles, up to this. */
export const REREAD_AT_MOST_MS = 300_000;

/** Refusals another try cannot change: the person has to sign in or be given access first. */
const PERSON_MUST_ACT: ReadonlySet<QueueRefusal['id']> = new Set<QueueRefusal['id']>([
  'second_factor',
  'session_ended',
  'session_limit',
  'forbidden',
  'not_registered',
  'account_restricted',
]);

export interface RereadInput {
  /** The person holds the key and a session is there. */
  readonly enabled: boolean;
  /** A read is in flight: the wait starts when it has answered, so two never overlap. */
  readonly busy: boolean;
  readonly hidden: boolean;
  readonly offline: boolean;
  readonly failures: number;
  readonly refusal: QueueRefusal | undefined;
}

/** How long to wait before the next read, or `undefined` when none is due by itself. */
export function rereadIn(input: RereadInput): number | undefined {
  if (!input.enabled || input.busy || input.hidden || input.offline) return undefined;
  if (input.refusal !== undefined && PERSON_MUST_ACT.has(input.refusal.id)) return undefined;
  return Math.min(REREAD_EVERY_MS * 2 ** input.failures, REREAD_AT_MOST_MS);
}

export const refusalIn = <T>(state: Loaded<T, QueueRefusal>): QueueRefusal | undefined =>
  state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;

/** The answers so far, as far as the home needs them. */
export interface Answers<T> {
  readonly of: Loaded<T, QueueRefusal>;
  /** Failed reads since the last good one. */
  readonly failures: number;
  /**
   * What is shown. While reads keep failing the same way the first refusal stays, with its reference:
   * its alert would otherwise be spoken again at every try nobody asked for.
   */
  readonly shown: Loaded<T, QueueRefusal>;
}

export const firstAnswer = <T>(state: Loaded<T, QueueRefusal>): Answers<T> => ({
  of: state,
  failures: refusalIn(state) === undefined ? 0 : 1,
  shown: state,
});

export function nextAnswer<T>(before: Answers<T>, state: Loaded<T, QueueRefusal>): Answers<T> {
  if (state === before.of) return before;
  const refusal = refusalIn(state);
  if (refusal === undefined) return { of: state, failures: 0, shown: state };
  const first = refusalIn(before.shown);
  const same = first?.id === refusal.id ? first : refusal;
  return {
    of: state,
    failures: before.failures + 1,
    shown: state.phase === 'ready' ? { ...state, stale: same } : { phase: 'failed', refusal: same },
  };
}
