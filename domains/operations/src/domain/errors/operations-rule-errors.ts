import { defineError } from '@fixora/platform-errors';

const OWNER = 'FIX-OPS-003';

/**
 * The stable refusals of the Operations state machines, invariants and separation-of-duties check
 * (FIX-OPS-003 plan D-13). Messages are fixed text; the only `details` are a state code, never an
 * id, a reason or an amount. Each refusal writes nothing: the rules are pure functions. An undrawn
 * case move keeps FIX-OPS-002's `OPERATIONS_CASE_MOVE_NOT_ALLOWED`.
 */

/** D-4: a work move or a resolve on a case with no current assignment. */
export const OPERATIONS_CASE_NOT_TAKEN = defineError({
  code: 'OPERATIONS_CASE_NOT_TAKEN',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'Nobody has taken the case.',
  owner: OWNER,
  description:
    'details.state is the state the case is in; someone must take the case first. Nothing was written.',
});

/** A (state, operation) pair of the ManualAction machine that is not in its table. */
export const OPERATIONS_MANUAL_ACTION_MOVE_NOT_ALLOWED = defineError({
  code: 'OPERATIONS_MANUAL_ACTION_MOVE_NOT_ALLOWED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The manual action is not in a state this operation applies to.',
  owner: OWNER,
  description: 'details.state is the state the manual action is in; nothing was written.',
});

/** Invariant 2 (D-11): the kind names no declared owning-domain operation. */
export const OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN = defineError({
  code: 'OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The manual-action kind is not one of the declared kinds.',
  owner: OWNER,
  description:
    'No kind is declared until FIX-OPS-002 Part 2 adds them with their ports (OD-W8-17).',
});

/** Invariant 2 (D-11): the target is not the record type the kind's operation changes. */
export const OPERATIONS_MANUAL_ACTION_TARGET_NOT_ALLOWED = defineError({
  code: 'OPERATIONS_MANUAL_ACTION_TARGET_NOT_ALLOWED',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'The target type is not the one this manual-action kind changes.',
  owner: OWNER,
});

/** Invariant 3 and OD-W8-04 (D-7, D-11): every manual action records a reason code. */
export const OPERATIONS_MANUAL_ACTION_REASON_REQUIRED = defineError({
  code: 'OPERATIONS_MANUAL_ACTION_REASON_REQUIRED',
  category: 'VALIDATION',
  status: 400,
  retryable: false,
  message: 'A manual action needs a recorded reason.',
  owner: OWNER,
});

/** D-14: propose, authorize and execute only while the case it serves is in a working state. */
export const OPERATIONS_MANUAL_ACTION_CASE_NOT_OPEN = defineError({
  code: 'OPERATIONS_MANUAL_ACTION_CASE_NOT_OPEN',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The case this manual action serves is no longer open.',
  owner: OWNER,
  description: 'details.state is the state the case is in; nothing was written.',
});

/** OD-W8-04 B (D-7): policy version approval and staff role changes need a second person. */
export const OPERATIONS_SECOND_PERSON_REQUIRED = defineError({
  code: 'OPERATIONS_SECOND_PERSON_REQUIRED',
  category: 'AUTH',
  status: 403,
  retryable: false,
  message: 'A person other than the proposer must authorize this manual action.',
  owner: OWNER,
});

/** OD-W8-04 B (D-7): account closure and an eligibility override need a fresh sign-in. */
export const OPERATIONS_FRESH_SIGN_IN_REQUIRED = defineError({
  code: 'OPERATIONS_FRESH_SIGN_IN_REQUIRED',
  category: 'AUTH',
  status: 403,
  retryable: false,
  message: 'This manual action needs a recent sign-in to authorize.',
  owner: OWNER,
});

/**
 * OD-W8-04 (amount not named) and OD-W6-08 unchanged (D-8): no money kind may be authorized through
 * a manual action while the amount slot is empty, whoever authorizes.
 */
export const OPERATIONS_MONEY_AMOUNT_UNNAMED = defineError({
  code: 'OPERATIONS_MONEY_AMOUNT_UNNAMED',
  category: 'POLICY',
  status: 422,
  retryable: false,
  message: 'Money actions cannot be authorized here until the owner names the amount.',
  owner: OWNER,
  description:
    'OD-W8-04: the amount above which a second person authorizes money is not named; money actions follow OD-W6-08.',
});

/** Section 17 (D-9): the owning domain's answer is not known; the action stays EXECUTING. */
export const OPERATIONS_EXECUTION_ANSWER_UNRESOLVED = defineError({
  code: 'OPERATIONS_EXECUTION_ANSWER_UNRESOLVED',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The answer of the owning domain is not known; the manual action stays executing.',
  owner: OWNER,
});

/** D-9: a known answer of another kind than the operation records. */
export const OPERATIONS_EXECUTION_ANSWER_MISMATCH = defineError({
  code: 'OPERATIONS_EXECUTION_ANSWER_MISMATCH',
  category: 'CONFLICT',
  status: 409,
  retryable: false,
  message: 'The answer of the owning domain does not match this result.',
  owner: OWNER,
});

export const OPERATIONS_RULE_ERRORS = Object.freeze([
  OPERATIONS_CASE_NOT_TAKEN,
  OPERATIONS_MANUAL_ACTION_MOVE_NOT_ALLOWED,
  OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN,
  OPERATIONS_MANUAL_ACTION_TARGET_NOT_ALLOWED,
  OPERATIONS_MANUAL_ACTION_REASON_REQUIRED,
  OPERATIONS_MANUAL_ACTION_CASE_NOT_OPEN,
  OPERATIONS_SECOND_PERSON_REQUIRED,
  OPERATIONS_FRESH_SIGN_IN_REQUIRED,
  OPERATIONS_MONEY_AMOUNT_UNNAMED,
  OPERATIONS_EXECUTION_ANSWER_UNRESOLVED,
  OPERATIONS_EXECUTION_ANSWER_MISMATCH,
]);
