import {
  type ApiResult,
  type CommandOutcome,
  type Intent,
  createCorrelation,
  isOutcomeUnknown,
} from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

import { isExpiredAnswer } from '../commands';
import type { IntentBook } from './intent-book';

/**
 * What one press of a button may claim. The server answers a known `Idempotency-Key` with the answer
 * it gave the first time and does nothing: a replayed success says what was done THEN, not what holds
 * now. For a choice that can go both ways (a consent, a preference, the waitlist, a deletion request)
 * the state may have moved in between, also between two tries of the same press.
 */
export interface PressFacts {
  /** The key was kept from an earlier press: this press did not make it. */
  readonly keptKey: boolean;
  /** A try of THIS press before the last one had no clear answer, so it may have been carried out. */
  readonly triedWithoutAnswer: boolean;
}

export type PressOutcome<T> = CommandOutcome<T> & { readonly press: PressFacts };

type Send<T> = (intent: Intent) => Promise<ApiResult<T>>;

/** One press: the step's kept key if there is one, its tries watched, its outcome recorded. */
export async function runPress<T>(
  book: IntentBook,
  step: string,
  payload: string,
  send: Send<T>,
  submit: (options: { send: Send<T>; intent?: Intent }) => Promise<CommandOutcome<T>>,
): Promise<PressOutcome<T>> {
  const known = book.intentFor(step, payload);
  let lastUnknown = false;
  let triedWithoutAnswer = false;
  const outcome = await submit({
    send: async (intent) => {
      if (lastUnknown) triedWithoutAnswer = true;
      const answer = await send(intent);
      lastUnknown = !answer.ok && isOutcomeUnknown(answer.failure);
      return answer;
    },
    ...(known === undefined ? {} : { intent: known }),
  });
  book.record(step, payload, outcome);
  return { ...outcome, press: { keptKey: known !== undefined, triedWithoutAnswer } };
}

/**
 * Whether the server only repeated the answer to an EARLIER press, so nothing of this press was
 * carried out: only then may the same press be sent once more with a new key. A replay after a try of
 * this press without an answer may tell of that try: what came after it (perhaps an opt-out on
 * another device) must never be undone without a new action of the person.
 */
export function answersEarlierPress(outcome: PressOutcome<unknown>): boolean {
  return (
    outcome.ok && outcome.replayed && outcome.press.keptKey && !outcome.press.triedWithoutAnswer
  );
}

/** Whether what the person asked for may have been carried out although no success was answered. */
export function mayHaveWorked(outcome: PressOutcome<unknown>): boolean {
  if (outcome.ok || outcome.state === 'aborted') return false;
  return outcome.press.triedWithoutAnswer || isOutcomeUnknown(outcome.failure);
}

/**
 * `done` only when the server's state, read after the press, is what was asked for; `unconfirmed`
 * when an answer said so and the read does not (or could not be made); `failed` for the rest.
 * `held` is what the read said: `undefined` when it had no answer or none was needed.
 */
export interface Confirmed {
  readonly settled: 'done' | 'unconfirmed' | 'failed';
  readonly held: boolean | undefined;
}

export async function confirmPress(
  outcome: PressOutcome<unknown>,
  /** Reads the state again: whether it is what was asked for; `undefined` when it cannot be read. */
  holds: () => Promise<boolean | undefined>,
): Promise<Confirmed> {
  if (!outcome.ok && !mayHaveWorked(outcome)) return { settled: 'failed', held: undefined };
  const held = await holds();
  if (held === true) return { settled: 'done', held };
  return { settled: outcome.ok ? 'unconfirmed' : 'failed', held };
}

/** What the presses of a screen need of its command book (`useCommandBook`). */
export interface Commands {
  readonly run: <T>(step: string, payload: string, send: Send<T>) => Promise<PressOutcome<T>>;
  readonly forget: (...steps: readonly string[]) => void;
}

export type ReadSession = Pick<SessionController, 'withRenewal'>;

/** One read for `confirmPress`, renewed once like every read; `undefined` when it has no answer. */
export async function readBack<T>(
  session: ReadSession,
  load: (correlationId: string) => Promise<ApiResult<T>>,
  test: (data: T) => boolean,
): Promise<boolean | undefined> {
  const { correlationId } = createCorrelation();
  const answer = await session.withRenewal(() => load(correlationId), isExpiredAnswer);
  return answer.ok ? test(answer.data) : undefined;
}
