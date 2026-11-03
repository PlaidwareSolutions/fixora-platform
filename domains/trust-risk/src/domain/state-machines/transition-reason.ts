import { AppError } from '@fixora/platform-errors';

import { RISK_TRANSITION_REASON_REQUIRED } from '../errors/risk-errors.js';
import { characterLength } from '../value-objects/identifiers.js';

/**
 * The reason a lifecycle transition records (FIX-RISK-003 decision D12): required for approve,
 * activate, retire and abandon of a policy version (ADR-0010 PE-20 and the requirement's transition
 * table) and for placing and releasing a retention hold. A version transition's reason is returned
 * for the FIX-RISK-002 audit row and never stored; a hold's reasons are stored as FIX-RISK-001
 * built. No error or log ever carries the text.
 */

/**
 * The longest reason, in code points (what PostgreSQL's `length()` counts): an implementation safety
 * bound equal to the hold reason bound (`MAX_HOLD_REASON_LENGTH`), not a business rule.
 */
export const MAX_TRANSITION_REASON_LENGTH = 1000;

/** Why a reason is refused; the closed set of `RISK_TRANSITION_REASON_REQUIRED` `details.reason`. */
export const TRANSITION_REASON_FAULTS = Object.freeze([
  /** Not text, empty or only white space. */
  'missing',
  /** More than 1,000 code points. */
  'too-long',
  /** Holds a C0 or C1 control character (a line break or tab included). */
  'control-character',
] as const);

export type TransitionReasonFault = (typeof TRANSITION_REASON_FAULTS)[number];

const CONTROL_CHARACTER = /\p{Cc}/u;

function refused(reason: TransitionReasonFault): AppError {
  return new AppError(RISK_TRANSITION_REASON_REQUIRED, { details: { reason } });
}

/**
 * Returns the reason unchanged when it is non-blank text of 1 to 1,000 code points with no control
 * character; otherwise throws `RISK_TRANSITION_REASON_REQUIRED` with `details.reason` (`missing`,
 * `too-long`, then `control-character`, the first that applies) and never the text.
 */
export function transitionReason(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') throw refused('missing');
  if (characterLength(value) > MAX_TRANSITION_REASON_LENGTH) throw refused('too-long');
  if (CONTROL_CHARACTER.test(value)) throw refused('control-character');
  return value;
}

/**
 * The `details.reason` of `RISK_TRANSITION_REASON_REQUIRED` when an operation accepts only one fixed
 * reason code from this actor (FIX-RISK-002 decision D4, FIX-RISK-003 hand-off H-5): a listed
 * system actor retires a version only with `EFFECTIVE_WINDOW_CLOSED` (ADR-0010 PE-16). Not one of
 * `TRANSITION_REASON_FAULTS`, which describe free text.
 */
export const FIXED_REASON_REQUIRED = 'fixed-reason-required';

/**
 * Returns `expected` when `value` is exactly it; otherwise throws `RISK_TRANSITION_REASON_REQUIRED`
 * with `details.reason` `fixed-reason-required`, never the given text.
 */
export function fixedTransitionReason(value: unknown, expected: string): string {
  if (value !== expected) {
    throw new AppError(RISK_TRANSITION_REASON_REQUIRED, {
      details: { reason: FIXED_REASON_REQUIRED },
    });
  }
  return expected;
}
