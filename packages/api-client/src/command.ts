import type { ApiResult } from './client.js';
import { type ApiFailure, type ClientState, classifyFailure } from './failure.js';
import { type IdGenerator, type Intent, createIntent } from './ids.js';

/**
 * The submission runner (FIX-HO-001 D2, D12; Client Standard sections 21 and 22): one intent (one
 * `Idempotency-Key`) per submission, reused unchanged on every retry of that submission. A timeout,
 * a network failure, `IDEMPOTENCY_REQUEST_IN_PROGRESS`, a 429 and a 503 are retried with the same
 * key after a wait, up to `attempts`; a replayed result is a success; everything else ends the run
 * with its client state. `VERSION_CONFLICT` hands back `current_version` so the screen refetches and
 * never overwrites (AC-10). `IDEMPOTENCY_KEY_REUSED` is a client defect and is never retried with a
 * new key.
 */

export type CommandOutcome<Data> =
  | { readonly ok: true; readonly data: Data; readonly replayed: boolean; readonly intent: Intent }
  | {
      readonly ok: false;
      readonly state: ClientState;
      readonly failure: ApiFailure;
      readonly intent: Intent;
      /** `VERSION_CONFLICT` only: the version the server holds, for the refetch. */
      readonly currentVersion?: number;
    };

export interface RunCommandOptions {
  /** The intent to (re)use; a new one when omitted (a new submission). */
  readonly intent?: Intent;
  /** Total attempts including the first; 3 by default. */
  readonly attempts?: number;
  /** The wait before a retry when the server gives none; 500 ms by default, doubled per retry. */
  readonly backoffMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly generateId?: IdGenerator;
}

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
  for (let attempt = 1; ; attempt += 1) {
    const result = await send(intent);
    if (result.ok) return { ok: true, data: result.data, replayed: result.replayed, intent };
    const failure = result.failure;
    const state = classifyFailure(failure);
    if (RETRIED.has(state) && attempt < attempts) {
      await sleep(
        failure.kind === 'api' && failure.retryAfterMs !== undefined
          ? failure.retryAfterMs
          : backoff,
      );
      backoff *= 2;
      continue;
    }
    const current = failure.kind === 'api' ? failure.details.current_version : undefined;
    return {
      ok: false,
      state,
      failure,
      intent,
      ...(state === 'conflict' && typeof current === 'number' ? { currentVersion: current } : {}),
    };
  }
}
