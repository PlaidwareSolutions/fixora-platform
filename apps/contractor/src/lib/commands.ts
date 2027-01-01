import {
  type ApiResult,
  type ClientState,
  type CommandOutcome,
  type Intent,
  classifyFailure,
  createIntent,
  mayBeCarriedOut,
  runCommand,
} from '@fixora/api-client';
import type { BoundSession, SessionController } from '@fixora/auth-client';

/**
 * The pure core of a screen's submission (FIX-HO-001 D12): kept out of the React hook so it is
 * tested without a DOM. One intent per submission; the call is renewed once through the session
 * controller if the credential was refused (review 2); a `VERSION_CONFLICT` refetches the screen's
 * data and never overwrites (AC-10, review 15).
 */

/** Whether an API answer says the credential or session was refused. */
export function isExpiredAnswer(answer: ApiResult<unknown>): boolean {
  return !answer.ok && classifyFailure(answer.failure) === 'session_expired';
}

/**
 * What a submission is sent with (G-CMD-RETRY-PERSON-1): the controller itself (the submission binds
 * to the person signed in now) or a session a user action has already bound with `session.bind()`,
 * so that every command of that one action goes out for the same person. There is no unbound form.
 */
export type SubmitSession = Pick<SessionController, 'withRenewal' | 'bind'> | BoundSession;

export interface SubmitOptions<T> {
  readonly session: SubmitSession;
  readonly send: (intent: Intent) => Promise<ApiResult<T>>;
  /** The intent of an earlier failed attempt of this same submission, if any. */
  readonly intent?: Intent;
  /** The outcome of that attempt: what was unclear then stays so (`mayBeCarriedOut`). */
  readonly earlier?: CommandOutcome<unknown> | undefined;
  /** Reloads what the screen shows; called once on a version conflict, before the conflict state. */
  readonly refetch?: () => void;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** The last submission of a form: what was sent (body and address), and how it ended. */
export interface LastSubmission {
  readonly sent: string;
  readonly outcome: CommandOutcome<unknown>;
}

/**
 * One `Idempotency-Key` per submission, as the homeowner app's intent book: the key of the last one
 * that did not succeed is used again only for the very same thing. Anything else gets a new key: the
 * server refuses a known key with another body before it looks at the version. An aborted run's key
 * is never sent again, for anyone.
 */
export function repeatOf(
  last: LastSubmission | undefined,
  sent: string,
): Pick<SubmitOptions<unknown>, 'intent' | 'earlier'> {
  if (last?.sent !== sent) return {};
  const { outcome } = last;
  if (outcome.ok || outcome.state === 'aborted') return {};
  return { intent: outcome.intent, earlier: outcome };
}

/** What a form sends its next submission with, and how the last one ended. */
export interface SentBefore {
  readonly repeat: (sent: string) => ReturnType<typeof repeatOf>;
  readonly ended: (sent: string, outcome: CommandOutcome<unknown>) => void;
}

/** The last submission only. */
export function lastSent(): SentBefore {
  let last: LastSubmission | undefined;
  return {
    repeat: (sent) => repeatOf(last, sent),
    ended: (sent, outcome) => {
      last = { sent, outcome };
    },
  };
}

/**
 * For a submission that adds a record: each one that may have been carried out keeps its key, also
 * after another one was sent, so the very same thing sent again is not recorded a second time. Not for
 * a submission that replaces something: the answer to its earlier key would say what held then.
 * It lives as long as the panel that holds it: after another page, another technician or a reload
 * nothing is kept, and the list read anew does not say that a send was in doubt.
 */
export function unsettledSent(): SentBefore {
  const kept = new Map<string, CommandOutcome<unknown>>();
  const last = lastSent();
  return {
    repeat: (sent) => {
      const outcome = kept.get(sent);
      return outcome === undefined ? last.repeat(sent) : repeatOf({ sent, outcome }, sent);
    },
    ended: (sent, outcome) => {
      last.ended(sent, outcome);
      if (mayBeCarriedOut(outcome)) kept.set(sent, outcome);
      else kept.delete(sent);
    },
  };
}

/** A session already bound by the caller's user action (it has `current`), else the controller. */
export function boundOf(session: SubmitSession): BoundSession {
  return 'current' in session ? session : session.bind();
}

export async function submitCommand<T>(options: SubmitOptions<T>): Promise<CommandOutcome<T>> {
  // G-CMD-RETRY-PERSON-1: every attempt goes out for the person the action was started for; once
  // the person may have changed (or signed out) nothing more is sent and the run ends as `aborted`
  const bound = boundOf(options.session);
  if (!bound.current()) {
    const intent = options.intent ?? createIntent();
    return {
      ok: false,
      state: 'aborted',
      failure: { kind: 'aborted', correlationId: intent.correlationId },
      intent,
    };
  }
  const outcome = await runCommand(
    (intent) => bound.withRenewal(() => options.send(intent), isExpiredAnswer),
    {
      ...(options.intent === undefined ? {} : { intent: options.intent }),
      earlier: options.earlier,
      ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
      stillCurrent: bound.current,
    },
  );
  if (!outcome.ok && outcome.state === 'conflict') options.refetch?.();
  return outcome;
}

/**
 * What to say of a submission that did not succeed. Refused now, but an earlier try got no answer:
 * nobody can say here that nothing was changed, so the person is asked to check first.
 */
export function stateToSay(
  outcome: Extract<CommandOutcome<unknown>, { readonly ok: false }>,
): ClientState {
  return outcome.state === 'forbidden' && mayBeCarriedOut(outcome) ? 'key_reused' : outcome.state;
}
