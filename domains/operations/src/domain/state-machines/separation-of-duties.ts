import { AppError } from '@fixora/platform-errors';

import {
  OPERATIONS_FRESH_SIGN_IN_REQUIRED,
  OPERATIONS_MANUAL_ACTION_REASON_REQUIRED,
  OPERATIONS_MONEY_AMOUNT_UNNAMED,
  OPERATIONS_SECOND_PERSON_REQUIRED,
} from '../errors/operations-rule-errors.js';
import { isCode, isUuid } from '../value-objects/checks.js';

/**
 * Who may authorize what who proposed (OD-W8-04 B, founder round 23, 2026-11-27; FIX-OPS-003 plan
 * D-7, D-8). Every manual-action kind declares one duty; the check reads the duty, the proposer,
 * the authorizer, the recorded reason and whether the authorizer signed in recently. Nothing else is
 * an input: in particular the authorizer's assignment to the case is not (invariant 5).
 */

export const DUTIES = Object.freeze([
  'POLICY_VERSION_APPROVAL',
  'STAFF_ROLE_CHANGE',
  'ACCOUNT_CLOSURE',
  'ELIGIBILITY_OVERRIDE',
  'MONEY',
  'STANDARD',
] as const);
export type Duty = (typeof DUTIES)[number];

export const isDuty = (value: unknown): value is Duty =>
  typeof value === 'string' && (DUTIES as readonly string[]).includes(value);

/** The founder's list (round 23): a second person, different from the proposer, authorizes. */
export const SECOND_PERSON_DUTIES: readonly Duty[] = Object.freeze([
  'POLICY_VERSION_APPROVAL',
  'STAFF_ROLE_CHANGE',
]);

/** Round 23: one person with a recorded reason and a fresh sign-in. */
export const FRESH_SIGN_IN_DUTIES: readonly Duty[] = Object.freeze([
  'ACCOUNT_CLOSURE',
  'ELIGIBILITY_OVERRIDE',
]);

/**
 * The amount above which a second person authorizes money (OD-W8-04): **not named**. An empty slot,
 * typed `null` so that naming it is a code change with its own rule and review. While it is empty
 * every `MONEY` kind is refused here, whoever authorizes: money actions follow OD-W6-08 (the audited
 * staff script, test money only) and Wave 8 adds no money rule (D-8).
 */
export const MONEY_SECOND_PERSON_AMOUNT = null;

export interface AuthorizationDutyInput {
  readonly duty: Duty;
  readonly proposedByUserId: string;
  readonly authorizerUserId: string;
  /** The reason the proposal recorded (invariant 3). */
  readonly reasonCode: string;
  /** The authorizer signed in within the staff power-action window (computed by the route). */
  readonly signedInRecently: boolean;
}

/** How the authorization was allowed, for the audit row. */
export type AuthorizationBasis = 'SECOND_PERSON' | 'ONE_PERSON_WITH_REASON';

/** Allows the authorization or refuses with a stable code; never reads anything else. */
export function checkAuthorizationDuty(input: AuthorizationDutyInput): AuthorizationBasis {
  if (!isDuty(input.duty)) throw new TypeError('checkAuthorizationDuty: duty is not a duty');
  if (!isUuid(input.proposedByUserId) || !isUuid(input.authorizerUserId)) {
    throw new TypeError('checkAuthorizationDuty: the proposer and authorizer must be user ids');
  }
  if (!isCode(input.reasonCode)) throw new AppError(OPERATIONS_MANUAL_ACTION_REASON_REQUIRED);
  // D-8: `MONEY_SECOND_PERSON_AMOUNT` is empty, so no money rule exists: refused for everyone,
  // before anything compares the people
  if (input.duty === 'MONEY') throw new AppError(OPERATIONS_MONEY_AMOUNT_UNNAMED);
  if (SECOND_PERSON_DUTIES.includes(input.duty)) {
    if (input.authorizerUserId === input.proposedByUserId) {
      throw new AppError(OPERATIONS_SECOND_PERSON_REQUIRED);
    }
    return 'SECOND_PERSON';
  }
  // fail closed on anything but an exact `true` (a JSON string or a number never counts)
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-boolean-literal-compare
  if (FRESH_SIGN_IN_DUTIES.includes(input.duty) && input.signedInRecently !== true) {
    throw new AppError(OPERATIONS_FRESH_SIGN_IN_REQUIRED);
  }
  return 'ONE_PERSON_WITH_REASON';
}
