import { type AppError, isAppError } from '@fixora/platform-errors';

import { COMMERCE_RECONCILIATION_NOT_APPLICABLE } from '../../domain/errors/commerce-application-errors.js';
import { COMMERCE_PRECONDITION_NOT_MET } from '../../domain/errors/commerce-rule-errors.js';
import { type CommerceRuntime, requireDatabase } from './runtime.js';

/**
 * G-COM-005-10: somebody tried the step that only another person may take. The refused command left nothing behind,
 * so this row is written after its transaction ended, in one of its own. It changes no refusal and decides nothing.
 */
const RULES = ['SECOND_PERSON_NEEDED', 'PAYEE_SET_UP_BY_YOU', 'PAYOUT_SENT_BY_YOU'] as const;
type Rule = (typeof RULES)[number];

export interface RefusedStaffRequest {
  readonly actor: { readonly type: 'user'; readonly userId: string };
  /** The operation's name, as the API declares it. */
  readonly request: string;
  readonly on: {
    readonly type: 'payment' | 'payout' | 'payee' | 'reconciliation-item';
    readonly id: string;
  };
  /** What else the request names: ids only. */
  readonly names?: Readonly<Record<string, string>>;
  readonly failure: unknown;
}

const wordOf = ({ code, details }: AppError): unknown =>
  code === COMMERCE_PRECONDITION_NOT_MET.code
    ? details?.precondition
    : code === COMMERCE_RECONCILIATION_NOT_APPLICABLE.code
      ? details?.reason
      : undefined;

/** The two-person rule that refused it; `undefined` for any other failure. */
export function secondPersonRuleOf(failure: unknown): Rule | undefined {
  if (!isAppError(failure)) return undefined;
  const word = wordOf(failure);
  return RULES.find((rule) => rule === word);
}

/** One row for an attempt that such a rule refused; nothing for anything else. */
export async function recordRefusedSecondPerson(
  runtime: Pick<CommerceRuntime, 'audit' | 'database'>,
  { actor, request, on, names, failure }: RefusedStaffRequest,
): Promise<void> {
  const rule = secondPersonRuleOf(failure);
  if (rule === undefined) return;
  await requireDatabase(runtime).transaction((tx) =>
    runtime.audit(tx, {
      actor: { type: 'user', id: actor.userId },
      action: `${on.type}.second-person.refused`,
      resource: { type: on.type, id: on.id },
      after: { ...names, request, rule },
    }),
  );
}
