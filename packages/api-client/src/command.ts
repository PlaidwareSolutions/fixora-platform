import type { ApiResult } from './client.js';
import { type ApiFailure, type ClientState, classifyFailure, isOutcomeUnknown } from './failure.js';
import { type IdGenerator, type Intent, createIntent } from './ids.js';

/**
 * The submission runner (FIX-HO-001 D2, D12; Client Standard sections 21 and 22): one intent (one
 * `Idempotency-Key`) per submission, reused unchanged on every retry of that submission. A timeout,
 * a network failure, `IDEMPOTENCY_REQUEST_IN_PROGRESS`, a 429 and a 503 are retried with the same
 * key after a wait, up to `attempts`; a replayed result is a success; everything else ends the run
 * with its client state. `VERSION_CONFLICT` hands back `current_version` so the screen refetches and
 * never overwrites (AC-10). `IDEMPOTENCY_KEY_REUSED` is a client defect and is never retried with a
 * new key. An operation the contract marks `x-fixora-single-attempt` (FIX-DIAG-013) is sent once: only the
 * person repeats it.
 */

export type CommandOutcome<Data> =
  | { readonly ok: true; readonly data: Data; readonly replayed: boolean; readonly intent: Intent }
  | {
      readonly ok: false;
      readonly state: ClientState;
      readonly failure: ApiFailure;
      readonly intent: Intent;
      /**
       * A try with this key may have been carried out: the last one, an earlier one of this run, or one
       * of an earlier run (`earlier`). A refusal of a later try does not undo that. `mayBeCarriedOut`.
       */
      readonly unclear?: true;
      /** `VERSION_CONFLICT` only: the version the server holds, for the refetch. */
      readonly currentVersion?: number;
      /** The wait the server asked for, when it was too long to sit through: the screen shows it. */
      readonly retryAfterMs?: number;
    };

export interface RunCommandOptions {
  /** The intent to (re)use; a new one when omitted (a new submission). */
  readonly intent?: Intent;
  /**
   * The outcome of the person's last press of this same submission: what was unclear then stays so.
   * Read only when it carries the key that is sent now.
   */
  readonly earlier?: CommandOutcome<unknown> | undefined;
  /** Total attempts including the first; 3 by default. */
  readonly attempts?: number;
  /** The wait before a retry when the server gives none; 500 ms by default, doubled per retry. */
  readonly backoffMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly generateId?: IdGenerator;
  /**
   * G-CMD-RETRY-PERSON-1: asked before every attempt after the first (after the wait). `false` ends
   * the run as `aborted` with nothing sent: the person the run was started for may no longer be
   * the one signed in (pass the session controller's `bind().current`). Absent: never asked.
   */
  readonly stillCurrent?: () => boolean;
}

/**
 * The longest `Retry-After` the runner sleeps through (review 14). A longer wait ends the run at
 * once with the state and the wait, so a screen never sits silent for a minute or more.
 */
export const MAX_RETRY_AFTER_SLEEP_MS = 10_000;

const RETRIED: ReadonlySet<ClientState> = new Set([
  'timeout',
  'offline',
  'in_progress',
  'rate_limited',
  'unavailable',
]);

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export async function runCommand<Data>(
  send: (intent: Intent) => Promise<ApiResult<Data>>,
  options: RunCommandOptions = {},
): Promise<CommandOutcome<Data>> {
  const intent = options.intent ?? createIntent(options.generateId);
  const attempts = Math.max(1, options.attempts ?? 3);
  const sleep = options.sleep ?? defaultSleep;
  let backoff = options.backoffMs ?? 500;
  // an attempt of this run may have been carried out: a later one that was not sent does not undo that
  const { earlier } = options;
  let unclear =
    earlier?.intent.idempotencyKey === intent.idempotencyKey && mayBeCarriedOut(earlier);
  for (let attempt = 1; ; attempt += 1) {
    if (attempt > 1 && options.stillCurrent !== undefined && !options.stillCurrent()) {
      return {
        ok: false,
        state: 'aborted',
        failure: { kind: 'aborted', correlationId: intent.correlationId },
        intent,
        ...(unclear ? { unclear } : {}),
      };
    }
    const result = await send(intent);
    if (result.ok) return { ok: true, data: result.data, replayed: result.replayed, intent };
    const failure: ApiFailure =
      unclear && result.failure.kind === 'aborted'
        ? { kind: 'aborted', correlationId: result.failure.correlationId }
        : result.failure;
    unclear ||= isOutcomeUnknown(failure);
    const state = classifyFailure(failure);
    const asked = failure.kind === 'api' ? failure.retryAfterMs : undefined;
    const tooLong = asked !== undefined && asked > MAX_RETRY_AFTER_SLEEP_MS;
    if (RETRIED.has(state) && attempt < attempts && !tooLong && failure.singleAttempt !== true) {
      await sleep(asked ?? backoff);
      backoff *= 2;
      continue;
    }
    const current = failure.kind === 'api' ? failure.details.current_version : undefined;
    return {
      ok: false,
      state,
      failure,
      intent,
      ...(unclear ? { unclear } : {}),
      ...(state === 'conflict' && typeof current === 'number' ? { currentVersion: current } : {}),
      ...(tooLong ? { retryAfterMs: asked } : {}),
    };
  }
}

/**
 * Whether a command that did not succeed may still have been carried out: its last answer leaves it
 * open (`isOutcomeUnknown`), or an earlier try with the same key did. Permission and rate limits are
 * checked before a stored answer is returned, so a 403 or a 429 after a lost answer says nothing of
 * the first try. A screen never calls such a command refused or failed.
 */
export function mayBeCarriedOut(outcome: CommandOutcome<unknown>): boolean {
  return !outcome.ok && (outcome.unclear === true || isOutcomeUnknown(outcome.failure));
}
