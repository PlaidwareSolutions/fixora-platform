import {
  type ApiClient,
  type ApiFailure,
  type ApiResult,
  type ClientState,
  type CommandOutcome,
  type Intent,
  type RunCommandOptions,
  classifyFailure,
  createCorrelation,
  createIntent,
  runCommand,
} from '@fixora/api-client';
import type { BoundSession, SessionController } from '@fixora/auth-client';

import { isExpiredAnswer } from './use-load';

/**
 * G-CMD-RETRY-PERSON-1 (FIX-TECH-CMD-RETRY-PERSON plan section 0): what a send is given. Either the
 * session controller (bound here for this one submission; `bind` is required, there is no unbound
 * form) or a `BoundSession` already bound to a mounted screen, a tap or a replay round, used as is.
 */
export type SendSession = Pick<SessionController, 'withRenewal' | 'bind'> | BoundSession;

/** The binding a send runs on: a `BoundSession` as is, otherwise the controller bound now. */
export function boundOf(session: SendSession): BoundSession {
  return 'current' in session ? session : session.bind();
}

/**
 * The one command runner of the technician app: every attempt goes through ONE binding, a stale
 * binding answers `aborted` before the first attempt with nothing sent, and `runCommand` asks the
 * binding again before every retry (`stillCurrent`), so no attempt goes out under another person.
 */
export function runBound<Data>(
  session: SendSession,
  call: (intent: Intent) => Promise<ApiResult<Data>>,
  options: RunCommandOptions = {},
): Promise<CommandOutcome<Data>> {
  const run = boundOf(session);
  if (!run.current()) {
    const intent = options.intent ?? createIntent(options.generateId);
    return Promise.resolve({
      ok: false,
      state: 'aborted',
      failure: { kind: 'aborted', correlationId: intent.correlationId },
      intent,
    });
  }
  return runCommand<Data>((next) => run.withRenewal(() => call(next), isExpiredAnswer), {
    ...options,
    stillCurrent: run.current,
  });
}

/**
 * The OWNER of this device's unresolved sends (FIX-TECH-OWNER-BIND; FIX-TECH-007 review M1): the
 * signed-in person as the server names them, `user_id` of the self read `getOrganizationMemberships`
 * (already one of the context operations, `lib/context.ts`). Never the provider's own id, never a
 * value the device made up. An answer without a person is not an owner: it is returned as a failure,
 * so a screen shows its error and nothing stored is shown or sent (fail closed).
 */
export async function loadOwner(
  api: Pick<ApiClient, 'call'>,
  correlationId: string,
): Promise<ApiResult<string>> {
  const answer = await api.call('getOrganizationMemberships', { correlationId });
  if (!answer.ok) return answer;
  const id: unknown = answer.data.user_id;
  if (typeof id !== 'string' || id === '') {
    return { ok: false, failure: { kind: 'malformed', status: answer.status, correlationId } };
  }
  return { ...answer, data: id };
}

/** What a re-read of the owner says about a stored send, just before it is sent. */
export type OwnerCheck =
  /** The server names the person who made the stored send: it may go out. */
  | { readonly kind: 'same' }
  /** The server names someone else: nothing is sent, the screen reads again for that person. */
  | { readonly kind: 'other'; readonly ownerId: string }
  /** The server did not say who is signed in: nothing is sent, the screen shows the error. */
  | { readonly kind: 'failed'; readonly failure: ApiFailure };

/**
 * FIX-TECH-OWNER-BIND review MINOR-1: the owner is read AGAIN immediately before every send of a
 * stored key, because the person signed in can change under a mounted screen without a sign-out
 * the app sees (an expired session renewed by someone else while the provider cannot name either
 * person). Only `same` lets the send go out (fail closed).
 */
export async function checkOwner(
  api: Pick<ApiClient, 'call'>,
  session: Pick<SessionController, 'withRenewal'>,
  ownerId: string,
  correlationId: string,
): Promise<OwnerCheck> {
  const answer = await session.withRenewal(() => loadOwner(api, correlationId), isExpiredAnswer);
  if (!answer.ok) return { kind: 'failed', failure: answer.failure };
  return answer.data === ownerId ? { kind: 'same' } : { kind: 'other', ownerId: answer.data };
}

/** What a screen does when the owner check stops a send (review: neither branch can fall through to it). */
export interface OwnerRefusal {
  /** The server names someone else: read the screen again for them. */
  readonly other: (ownerId: string) => void;
  /** The server did not say who is signed in: the screen's ordinary error. */
  readonly failed: (failure: ApiFailure) => void;
  /**
   * G-OWNER-BIND-2 review M-1 and second review MAJ-1: the owner read failed AFTER a renewal, during
   * the send (`stopped()`) or during the owner read before it, so the person now signed in is
   * unknown; when given, it is run instead of `failed`.
   */
  readonly failedAfterRenewal?: (failure: ApiFailure) => void;
}

/** A send of a stored key that the owner check let through (`ownerAllows`). */
export interface OwnerGate {
  /**
   * The session to send with: the screen's binding (G-CMD-RETRY-PERSON-1), with an owner-bound
   * renewal (G-OWNER-BIND-1). When the session expires during the send and is renewed, the owner is
   * read again BEFORE the retry; on another person or no answer the retry is dropped (no request)
   * and every later attempt of this send too.
   */
  readonly session: BoundSession;
  /** G-CMD-RETRY-PERSON-1: `false` once the person may have changed since the binding. */
  readonly current: () => boolean;
  /**
   * Called right after the send and before its answer is used: `true` when the binding went stale
   * (no refusal runs: the screen is being unmounted or remounted, and nothing of the answer may be
   * used), or when a retry was dropped, in which case the matching refusal has run (another person:
   * the screen reads again for them, the entry kept until their read deletes it; no answer: the
   * ordinary error). Either way the caller returns.
   */
  readonly stopped: () => boolean;
}

/**
 * The stored send as this device keeps it. Another tab may answer, forget or replace it at any moment:
 * while the person is read again, while the session is renewed, or while a retry waits.
 */
export interface KeptSend {
  /** Whether the device still keeps this very send (`stillStored`): asked right before every attempt. */
  readonly still: () => boolean;
  /**
   * It does not: nothing more goes out and nothing of an answer is used; the screen shows what is kept
   * now. `tried`: a request of this send already went out, so Fixora may have it.
   */
  readonly gone: (tried: boolean) => void;
}

/** The answer a dropped retry gives the send helper: not an expiry (so the session is left alone). */
const DROPPED: ApiResult<never> = Object.freeze({
  ok: false,
  failure: Object.freeze({ kind: 'aborted', correlationId: '' }),
});

/**
 * The gate every send of a stored key goes through: a gate only when the server names the stored
 * entry's owner right now; otherwise the matching refusal runs and `undefined` is returned, so the
 * caller's only move is to return (nothing is sent). The gate's session re-checks the owner after
 * any renewal, before the helper's retry (G-OWNER-BIND-1). Every attempt, the first one, a retry and
 * the one after a renewal, goes out only while the device still keeps this send (`KeptSend`).
 */
export async function ownerAllows(
  api: Pick<ApiClient, 'call'>,
  session: SendSession,
  ownerId: string,
  correlationId: string,
  refuse: OwnerRefusal,
  kept: KeptSend,
): Promise<OwnerGate | undefined> {
  // G-CMD-RETRY-PERSON-1: the owner read, its re-check and the send share ONE binding (the screen's
  // mount binding); once it is stale nothing is read or sent and no refusal runs
  const run = boundOf(session);
  if (!run.current()) return undefined;
  // second review MAJ-1: whether the owner read itself was renewed (its call made twice): a renewal
  // may have signed in someone else, so a failure after it is a failure after a renewal
  let ownerReads = 0;
  const counted: Pick<SessionController, 'withRenewal'> = {
    withRenewal: <T>(call: () => Promise<T>, isExpired: (answer: T) => boolean): Promise<T> =>
      run.withRenewal(() => {
        ownerReads += 1;
        return call();
      }, isExpired),
  };
  const who = await checkOwner(api, counted, ownerId, correlationId);
  if (!run.current()) return undefined;
  if (who.kind === 'other') refuse.other(who.ownerId);
  if (who.kind === 'failed') {
    if (ownerReads > 1) (refuse.failedAfterRenewal ?? refuse.failed)(who.failure);
    else refuse.failed(who.failure);
  }
  if (who.kind !== 'same') return undefined;
  if (!kept.still()) {
    kept.gone(false);
    return undefined;
  }
  let tried = false;
  let stop: Exclude<OwnerCheck, { kind: 'same' }> | { readonly kind: 'gone' } | undefined;
  const bound: BoundSession = {
    withRenewal: <T>(call: () => Promise<T>, isExpired: (answer: T) => boolean): Promise<T> => {
      let renewed = false;
      return run.withRenewal(async () => {
        if (stop !== undefined) return DROPPED as unknown as T;
        if (renewed) {
          // the session was renewed: whoever it now belongs to is read before anything is resent
          // its own correlation id: the re-check is a separate request from the gate's read
          const again = await checkOwner(api, run, ownerId, createCorrelation().correlationId);
          if (again.kind !== 'same') {
            stop = again;
            return DROPPED as unknown as T;
          }
        }
        renewed = true;
        // the last thing before the request, with nothing awaited in between
        if (!kept.still()) {
          stop = { kind: 'gone' };
          return DROPPED as unknown as T;
        }
        tried = true;
        return call();
      }, isExpired);
    },
    current: run.current,
  };
  return {
    session: bound,
    current: run.current,
    stopped: () => {
      // G-CMD-RETRY-PERSON-1: the person may have changed: nothing of the answer is used
      if (!run.current()) return true;
      if (stop === undefined) return false;
      if (stop.kind === 'gone') kept.gone(tried);
      else if (stop.kind === 'other') refuse.other(stop.ownerId);
      else (refuse.failedAfterRenewal ?? refuse.failed)(stop.failure);
      return true;
    },
  };
}

/** What a job-intent screen (findings, scope, scope change, parts) does when the gate stops a send. */
export interface JobSendScreen {
  /** Drops the outcome shown for the send (the "sending" or "not confirmed" view). */
  readonly clearOutcome: () => void;
  /**
   * Review M-1: drops everything the earlier person left in this screen's memory (their typed words,
   * the outcome, a chosen path, a notice, an open confirm state). The stored entry is NOT touched: it
   * goes when the right person's read of the store deletes it.
   */
  readonly forget: () => void;
  /** The screen's loading or ordinary error state. */
  readonly show: (
    next:
      | { readonly phase: 'loading' }
      | { readonly phase: 'error'; readonly state: ClientState; readonly reference: string },
  ) => void;
  /** Runs the screen's own load again. */
  readonly reload: () => void;
}

/**
 * G-OWNER-BIND-2: the one refusal of the four job-intent screens, for `ownerAllows` (before the
 * send) and `gate.stopped()` (a retry dropped after a renewal).
 * - Another person: everything the earlier person left in the screen's memory is dropped at once
 *   (review M-1: so nothing of theirs is shown even when the new person's read then fails), the
 *   screen shows loading and reads again; that read, as the new person, deletes the earlier
 *   person's stored entry. Until then the entry stays on the device and is never shown or sent
 *   (every send goes through the gate).
 * - No answer before the send: the person is unchanged as far as the app knows; the outcome is
 *   dropped, the typed words stay, and the screen shows its ordinary error with the reference.
 * - No answer after a renewal: the person now signed in is unknown, so the earlier person's words
 *   are dropped too (review M-1), and the ordinary error is shown. The stored entry is kept.
 */
export function jobSendRefusal(screen: JobSendScreen): OwnerRefusal {
  const error = (failure: ApiFailure): void => {
    screen.show({
      phase: 'error',
      state: classifyFailure(failure),
      reference: failure.correlationId,
    });
  };
  return {
    other: () => {
      screen.forget();
      screen.show({ phase: 'loading' });
      screen.reload();
    },
    failed: (failure) => {
      screen.clearOutcome();
      error(failure);
    },
    failedAfterRenewal: (failure) => {
      screen.forget();
      error(failure);
    },
  };
}
