import { AppError } from '@fixora/platform-errors';

import type { Technician, TechnicianState } from '../aggregates/model.js';
import { SUPPLY_INVALID_STATE_TRANSITION, SUPPLY_NOT_ELIGIBLE } from '../errors/supply-errors.js';
import { assertThat, isCode, isRecord, isUuid } from '../value-objects/checks.js';
import type { TechnicianStatus } from '../value-objects/vocabulary.js';
import { type EligibilityInput, eligibilityProblems } from './eligibility.js';
import {
  type Decider,
  type StepGate,
  requireIndependentDecider,
  requireSatisfiedGate,
} from './guards.js';
import { type TechnicianOperation, technicianTarget } from './transitions.js';

/**
 * SERVICE-ONLY. The `Technician` operations of FIX-SUP-003 (plan section 2). Each is a pure function
 * of the loaded technician and its input: it returns the next `TechnicianState` (with the version it
 * read, for the compare-and-set save) and a transition record, or throws and has written nothing.
 * No controller or job sets a status: this is the only code that picks a target. Do not import these
 * from a command, controller or job: go through `application/commands/transition-service.ts`.
 */

/**
 * What an operation did, for FIX-SUP-002's audit and FIX-SUP-004's events (invariant 6, decision
 * D-11): closed values, codes and ids only, never a name or a number.
 */
export interface TechnicianTransitionRecord {
  readonly operation: TechnicianOperation;
  readonly technicianId: string;
  readonly versionRead: number;
  readonly from: TechnicianStatus;
  readonly to: TechnicianStatus;
  /** Set only by a G-3 decision (approve, reject): the independent, scope-checked decider. */
  readonly decidedByUserId: string | null;
  /** Set only by activate, suspend and deactivate: who acted, checked for shape and nothing more. */
  readonly actorUserId: string | null;
  readonly reasonCode: string | null;
  /** The gate or the requirement set that allowed the move. */
  readonly policyName: string | null;
  readonly policyVersion: number | null;
}

export interface TechnicianOperationResult {
  readonly state: TechnicianState;
  readonly transition: TechnicianTransitionRecord;
}

interface Extras {
  readonly userId?: string;
  readonly decidedByUserId?: string;
  readonly actorUserId?: string;
  readonly reasonCode?: string;
  readonly policy?: { readonly policyName: string; readonly policyVersion: number } | null;
}

/** The first check of every operation: a pair the table does not hold is refused. */
function targetOf(t: Technician, operation: TechnicianOperation): TechnicianStatus {
  if (!isRecord(t) || typeof t.id !== 'string' || !Number.isSafeInteger(t.version)) {
    throw new TypeError(`${operation}: technician must be a Technician`);
  }
  const to = technicianTarget(t.status, operation);
  if (to === undefined) {
    throw new AppError(SUPPLY_INVALID_STATE_TRANSITION, {
      details: { from: t.status, operation },
    });
  }
  return to;
}

function result(
  t: Technician,
  operation: TechnicianOperation,
  to: TechnicianStatus,
  extras: Extras = {},
): TechnicianOperationResult {
  return Object.freeze({
    state: Object.freeze({
      id: t.id,
      userId: extras.userId ?? t.userId,
      status: to,
      version: t.version,
    }),
    transition: Object.freeze({
      operation,
      technicianId: t.id,
      versionRead: t.version,
      from: t.status,
      to,
      decidedByUserId: extras.decidedByUserId ?? null,
      actorUserId: extras.actorUserId ?? null,
      reasonCode: extras.reasonCode ?? null,
      policyName: extras.policy?.policyName ?? null,
      policyVersion: extras.policy?.policyVersion ?? null,
    }),
  });
}

/** G-1: the invited person now has an account. */
export function startProfile(t: Technician, userId: string): TechnicianOperationResult {
  const to = targetOf(t, 'startProfile');
  assertThat(isUuid(userId), 'startProfile', 'userId', 'a lowercase uuid');
  return result(t, 'startProfile', to, { userId });
}

export function submitProfile(t: Technician): TechnicianOperationResult {
  return result(t, 'submitProfile', targetOf(t, 'submitProfile'));
}

type GatedOperation =
  | 'confirmIdentity'
  | 'confirmDocuments'
  | 'confirmPaymentReadiness'
  | 'completeTraining'
  | 'passSandboxTest';

function gated(
  t: Technician,
  operation: GatedOperation,
  gate: StepGate | null | undefined,
): TechnicianOperationResult {
  const to = targetOf(t, operation);
  const policy = requireSatisfiedGate(gate, { step: operation, technicianId: t.id });
  return result(t, operation, to, { policy });
}

export const confirmIdentity = (t: Technician, gate: StepGate | null | undefined) =>
  gated(t, 'confirmIdentity', gate);
export const confirmDocuments = (t: Technician, gate: StepGate | null | undefined) =>
  gated(t, 'confirmDocuments', gate);
export const confirmPaymentReadiness = (t: Technician, gate: StepGate | null | undefined) =>
  gated(t, 'confirmPaymentReadiness', gate);
export const completeTraining = (t: Technician, gate: StepGate | null | undefined) =>
  gated(t, 'completeTraining', gate);
export const passSandboxTest = (t: Technician, gate: StepGate | null | undefined) =>
  gated(t, 'passSandboxTest', gate);

const subjectOf = (t: Technician) => ({ contractorId: t.contractorId, technicianUserId: t.userId });

/** G-2 and G-3 (invariant 4). */
export function approveTechnician(
  t: Technician,
  input: { readonly decider: Decider; readonly gate: StepGate | null | undefined },
): TechnicianOperationResult {
  const to = targetOf(t, 'approveTechnician');
  requireIndependentDecider(input.decider, subjectOf(t), 'approveTechnician');
  const policy = requireSatisfiedGate(input.gate, {
    step: 'approveTechnician',
    technicianId: t.id,
  });
  return result(t, 'approveTechnician', to, { decidedByUserId: input.decider.userId, policy });
}

/** G-3 and G-6. */
export function rejectTechnician(
  t: Technician,
  input: { readonly decider: Decider; readonly reasonCode: string },
): TechnicianOperationResult {
  const to = targetOf(t, 'rejectTechnician');
  requireIndependentDecider(input.decider, subjectOf(t), 'rejectTechnician');
  assertThat(isCode(input.reasonCode), 'rejectTechnician', 'reasonCode', 'an upper-case code');
  return result(t, 'rejectTechnician', to, {
    decidedByUserId: input.decider.userId,
    reasonCode: input.reasonCode,
  });
}

/** G-4: invariants 1 and 3 hold at the moment of activation; the account check would not apply. */
export function activateTechnician(
  t: Technician,
  input: { readonly actorUserId: string; readonly eligibility: EligibilityInput },
): TechnicianOperationResult {
  const to = targetOf(t, 'activateTechnician');
  assertThat(isUuid(input.actorUserId), 'activateTechnician', 'actorUserId', 'a lowercase uuid');
  const problems = eligibilityProblems(input.eligibility);
  if (problems.length > 0) {
    throw new AppError(SUPPLY_NOT_ELIGIBLE, { details: { reason_codes: [...problems] } });
  }
  return result(t, 'activateTechnician', to, {
    actorUserId: input.actorUserId,
    policy: input.eligibility.requirements,
  });
}

/** Who ended or held the technician, and why: both moves are manual and audited (invariant 6). */
export interface ActorAndReason {
  readonly actorUserId: string;
  readonly reasonCode: string;
}

function withActor(
  t: Technician,
  operation: 'suspendTechnician' | 'deactivateTechnician',
  input: ActorAndReason,
): TechnicianOperationResult {
  const to = targetOf(t, operation);
  assertThat(isUuid(input.actorUserId), operation, 'actorUserId', 'a lowercase uuid');
  assertThat(isCode(input.reasonCode), operation, 'reasonCode', 'an upper-case code');
  return result(t, operation, to, {
    actorUserId: input.actorUserId,
    reasonCode: input.reasonCode,
  });
}

/** G-6. Manual only: no threshold suspends anyone (OD-W3-13). */
export const suspendTechnician = (t: Technician, input: ActorAndReason) =>
  withActor(t, 'suspendTechnician', input);

/** G-6. `INACTIVE` is terminal, so the record always names who and why. */
export const deactivateTechnician = (t: Technician, input: ActorAndReason) =>
  withActor(t, 'deactivateTechnician', input);
