import { AppError } from '@fixora/platform-errors';

import {
  SUPPLY_DECIDER_SCOPE_UNKNOWN,
  SUPPLY_SELF_APPROVAL_REFUSED,
  SUPPLY_STEP_GATE_NOT_SATISFIED,
  SUPPLY_STEP_GATE_UNDETERMINED,
} from '../errors/supply-errors.js';
import { assertThat, isCode, isRecord, isText, isUuid } from '../value-objects/checks.js';

/**
 * The guards shared by the operations (FIX-SUP-003 plan section 2): G-2, the step gate, and G-3, the
 * independent decider of invariant 4. Pure: everything they read is an input. Neither names a role,
 * so both hold under every answer to OD-W3-07.
 */

export const GATE_DECISIONS = Object.freeze([
  'SATISFIED',
  'NOT_SATISFIED',
  'UNDETERMINED',
] as const);
export type GateDecision = (typeof GATE_DECISIONS)[number];

/**
 * What FIX-SUP-002 obtained for a step (decision D-4; specification section 14). What satisfies a
 * gate is the policy's and, for payment, training and the sandbox test, the founder's (OD-W3-05,
 * OD-W3-10). None is decided here.
 */
export interface StepGate {
  /** The operation and the technician the gate was obtained for: it opens nothing else. */
  readonly step: string;
  readonly technicianId: string;
  readonly policyName: string;
  readonly policyVersion: number;
  readonly decision: GateDecision;
  readonly reasonCodes: readonly string[];
}

function isWellFormedGate(gate: unknown): gate is StepGate {
  return (
    isRecord(gate) &&
    typeof gate.step === 'string' &&
    isUuid(gate.technicianId) &&
    isText(gate.policyName, 128) &&
    typeof gate.policyVersion === 'number' &&
    Number.isSafeInteger(gate.policyVersion) &&
    gate.policyVersion >= 1 &&
    (GATE_DECISIONS as readonly unknown[]).includes(gate.decision) &&
    Array.isArray(gate.reasonCodes) &&
    gate.reasonCodes.every(isCode)
  );
}

/**
 * G-2. Only a well-formed `SATISFIED` gate for this step and this technician passes. `NOT_SATISFIED`
 * is a plain refusal. Anything else (no gate, a malformed one, one for another step or technician,
 * `UNDETERMINED`) is ambiguity, which fails closed and goes to a person (specification section 17):
 * `details.ops_review` tells FIX-SUP-002 to open the `OpsCase`.
 */
export function requireSatisfiedGate(
  gate: StepGate | null | undefined,
  expected: { readonly step: string; readonly technicianId: string },
): StepGate {
  if (
    !isWellFormedGate(gate) ||
    gate.step !== expected.step ||
    gate.technicianId !== expected.technicianId ||
    gate.decision === 'UNDETERMINED'
  ) {
    throw new AppError(SUPPLY_STEP_GATE_UNDETERMINED, { details: { ops_review: true } });
  }
  if (gate.decision === 'NOT_SATISFIED') {
    throw new AppError(SUPPLY_STEP_GATE_NOT_SATISFIED, {
      details: { reason_codes: [...gate.reasonCodes] },
    });
  }
  return gate;
}

/** The person deciding; `contractorIds` is `null` when the scope could not be read (D-7). */
export interface Decider {
  readonly userId: string;
  readonly contractorIds: readonly string[] | null;
}

export interface DecisionSubject {
  readonly contractorId: string;
  /** The technician's user, when the subject is a technician or their credential. */
  readonly technicianUserId: string | null;
}

/**
 * G-3, invariant 4: a contractor's own people, whatever their role is called, cannot decide its
 * eligibility requirements, and a technician cannot decide their own. An unknown scope fails closed.
 */
export function requireIndependentDecider(
  decider: Decider,
  subject: DecisionSubject,
  operation: string,
): void {
  assertThat(isRecord(decider), operation, 'decider', 'an object');
  assertThat(isUuid(decider.userId), operation, 'decider.userId', 'a lowercase uuid');
  if (!Array.isArray(decider.contractorIds) || !decider.contractorIds.every(isUuid)) {
    throw new AppError(SUPPLY_DECIDER_SCOPE_UNKNOWN);
  }
  if (
    decider.contractorIds.includes(subject.contractorId) ||
    decider.userId === subject.technicianUserId
  ) {
    throw new AppError(SUPPLY_SELF_APPROVAL_REFUSED);
  }
}
