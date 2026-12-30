import {
  type ApiClient,
  type ApiFailure,
  type ApiResult,
  type Intent,
  createCorrelation,
  createIntent,
  runCommand,
} from '@fixora/api-client';
import type { SessionController } from '@fixora/auth-client';
import { type DraftStore, repeatable } from '@fixora/staff-shell';

import { RECENT_SIGN_IN_CODE } from '../access';
import { isExpiredAnswer } from '../load-access';
import type { Refusal } from './refusals';

/**
 * The call mechanics of every Management screen (FIX-MGMT-002 D-2; the Operations screens',
 * FIX-OPSW-005 D6 and FIX-OPSW-006 D-2): the generated client only; the credential renewed once
 * through the session controller (never on `AUTH_RECENT_SIGN_IN_REQUIRED`: renewing the same session
 * does not make a sign-in recent); one `Idempotency-Key` per submission held in the in-memory draft
 * store, so a retry of the same body reuses it and an edited body gets a new one; a retry after a
 * person change or a sign-out is not sent (G-CMD-RETRY-PERSON-1). No server prose reaches a screen.
 */

export interface CommandDeps {
  readonly api: ApiClient;
  /** `bind` is required: each submission is bound to its person (G-CMD-RETRY-PERSON-1). */
  readonly session: Pick<SessionController, 'withRenewal' | 'bind'>;
  readonly drafts: DraftStore;
  /** Test seam: the wait between retries. */
  readonly sleep?: (ms: number) => Promise<void>;
}

/** The answer of one call: a success or a refusal. */
export type CommandResult<T, R extends Refusal<string> = Refusal> =
  | { readonly ok: true; readonly data: T; readonly replayed: boolean }
  | { readonly ok: false; readonly refusal: R };

export type RefusalOf<R> = (failure: ApiFailure) => R;

/**
 * One read. `expired` says which answers a renewal and one resend answer; a POST read that is a power
 * action (the contact reveal) passes `isExpiredForCommand`, so a refusal for a fresh sign-in is never
 * renewed and sent twice.
 */
export function readWith<T, R extends Refusal<string>>(
  deps: CommandDeps,
  refusalOf: RefusalOf<R>,
  send: (correlationId: string) => Promise<ApiResult<T>>,
  expired: (answer: ApiResult<unknown>) => boolean = isExpiredAnswer,
): Promise<CommandResult<T, R>> {
  const { correlationId } = createCorrelation();
  return deps.session
    .withRenewal(() => send(correlationId), expired)
    .then((answer): CommandResult<T, R> =>
      answer.ok
        ? { ok: true, data: answer.data, replayed: false }
        : { ok: false, refusal: refusalOf(answer.failure) },
    );
}

/** A refusal for a fresh sign-in is answered by the step-up, never by a renewal and a resend. */
export const isExpiredForCommand = (answer: ApiResult<unknown>): boolean =>
  !(!answer.ok && answer.failure.kind === 'api' && answer.failure.code === RECENT_SIGN_IN_CODE) &&
  isExpiredAnswer(answer);

export async function submit<T, R extends Refusal<string>>(
  deps: CommandDeps,
  refusalOf: RefusalOf<R>,
  scope: string,
  body: unknown,
  send: (intent: Intent) => Promise<ApiResult<T>>,
): Promise<CommandResult<T, R>> {
  const intent = deps.drafts.intentFor(scope, JSON.stringify(body), () => createIntent());
  const bound = deps.session.bind();
  const outcome = await runCommand(
    (attempt) => bound.withRenewal(() => send(attempt), isExpiredForCommand),
    {
      intent,
      ...(deps.sleep === undefined ? {} : { sleep: deps.sleep }),
      stillCurrent: bound.current,
    },
  );
  if (outcome.ok) {
    deps.drafts.forgetIntent(scope);
    return { ok: true, data: outcome.data, replayed: outcome.replayed };
  }
  if (outcome.state === 'aborted') deps.drafts.forgetIntent(scope);
  else deps.drafts.recordFailure(scope, outcome.failure);
  return { ok: false, refusal: refusalOf(outcome.failure) };
}

/** The commands sent with `submitRepeatable`: what the screen says of a replay is `CARRIED_OUT_BEFORE`. */
export const REPEATABLE: ReadonlySet<string> = new Set([
  'assignRole',
  'proposeRoleChange',
  'proposeFeatureFlagRollout',
  'draftBusinessSettingChange',
  'proposeAiRollout',
  'grantPartnerEntitlementV2',
]);

/**
 * `submit` for a command the server refuses while what it made is in force (a role, an open proposal,
 * an entitlement): its key is not kept after a lost answer (`repeatable`). `settled` is that refusal;
 * `about` is what the command acts on and asks for, without its reason and the version it was based on.
 */
export const submitRepeatable = <T, R extends Refusal<string>>(
  deps: CommandDeps,
  refusalOf: RefusalOf<R>,
  settled: (failure: ApiFailure) => boolean,
  scope: string,
  about: unknown,
  body: unknown,
  send: (intent: Intent) => Promise<ApiResult<T>>,
): Promise<CommandResult<T, R>> =>
  repeatable(deps.drafts, { scope, about, settled }, send, (watched) =>
    submit(deps, refusalOf, scope, body, watched),
  );

export const keyed = (intent: Intent) => ({
  idempotencyKey: intent.idempotencyKey,
  correlationId: intent.correlationId,
});
