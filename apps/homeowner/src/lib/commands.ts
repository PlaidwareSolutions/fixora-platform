import {
  type ApiResult,
  type CommandOutcome,
  type Intent,
  classifyFailure,
  runCommand,
} from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';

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

export interface SubmitOptions<T> {
  readonly session: Pick<SessionController, 'withRenewal'>;
  readonly send: (intent: Intent) => Promise<ApiResult<T>>;
  /** The intent of an earlier failed attempt of this same submission, if any. */
  readonly intent?: Intent;
  /** Reloads what the screen shows; called once on a version conflict, before the conflict state. */
  readonly refetch?: () => void;
  readonly sleep?: (ms: number) => Promise<void>;
}

export async function submitCommand<T>(options: SubmitOptions<T>): Promise<CommandOutcome<T>> {
  const outcome = await runCommand(
    (intent) => options.session.withRenewal(() => options.send(intent), isExpiredAnswer),
    {
      ...(options.intent === undefined ? {} : { intent: options.intent }),
      ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
    },
  );
  if (!outcome.ok && outcome.state === 'conflict') options.refetch?.();
  return outcome;
}
