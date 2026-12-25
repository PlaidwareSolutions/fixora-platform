import { AppError } from '@fixora/platform-errors';

import type { Credential, CredentialAggregate, CredentialState } from '../aggregates/model.js';
import {
  SUPPLY_CREDENTIAL_EVIDENCE_MISSING,
  SUPPLY_CREDENTIAL_EXPIRY_INVALID,
  SUPPLY_CREDENTIAL_NOT_EXPIRED,
  SUPPLY_INVALID_STATE_TRANSITION,
} from '../errors/supply-errors.js';
import { assertThat, isCode, isDate, isRecord } from '../value-objects/checks.js';
import type { CredentialStatus } from '../value-objects/vocabulary.js';
import { type Decider, requireIndependentDecider } from './guards.js';
import { type CredentialOperation, credentialTarget } from './transitions.js';

/**
 * SERVICE-ONLY. The `Credential` operations of FIX-SUP-003 (plan section 2), pure in the same way as
 * the technician operations. A decision is stored on the row (decision D-11), so the state carries
 * the decider, the time and the reason. Do not import these from a command, controller or job.
 */

export interface CredentialTransitionRecord {
  readonly operation: CredentialOperation;
  readonly credentialId: string;
  readonly versionRead: number;
  readonly from: CredentialStatus;
  readonly to: CredentialStatus;
  readonly decidedByUserId: string | null;
  readonly reasonCode: string | null;
}

export interface CredentialOperationResult {
  readonly state: CredentialState;
  readonly transition: CredentialTransitionRecord;
}

export interface CredentialDecision {
  readonly decider: Decider;
  /** The holder's user when a technician holds the credential; the service reads it. */
  readonly technicianUserId: string | null;
  readonly now: Date;
}

function targetOf(c: Credential, operation: CredentialOperation): CredentialStatus {
  if (!isRecord(c) || typeof c.id !== 'string' || !Number.isSafeInteger(c.version)) {
    throw new TypeError(`${operation}: credential must be a Credential`);
  }
  const to = credentialTarget(c.status, operation);
  if (to === undefined) {
    throw new AppError(SUPPLY_INVALID_STATE_TRANSITION, {
      details: { from: c.status, operation },
    });
  }
  return to;
}

function result(
  c: Credential,
  operation: CredentialOperation,
  to: CredentialStatus,
  decision: Partial<
    Pick<CredentialState, 'decidedAt' | 'decidedByUserId' | 'decisionReasonCode'>
  > = {},
): CredentialOperationResult {
  return Object.freeze({
    state: Object.freeze({
      id: c.id,
      status: to,
      decidedAt: decision.decidedAt ?? c.decidedAt,
      decidedByUserId: decision.decidedByUserId ?? c.decidedByUserId,
      decisionReasonCode: decision.decisionReasonCode ?? c.decisionReasonCode,
      version: c.version,
    }),
    transition: Object.freeze({
      operation,
      credentialId: c.id,
      versionRead: c.version,
      from: c.status,
      to,
      decidedByUserId: decision.decidedByUserId ?? null,
      reasonCode: decision.decisionReasonCode ?? null,
    }),
  });
}

/**
 * G-3 (G-OPSW-007-5): it opens the documents to a reviewer and names who took the review up, so a
 * person of the company does not start it either, although it decides nothing yet.
 */
export function startVerification(
  c: Credential,
  input: { readonly decider: Decider; readonly technicianUserId: string | null },
): CredentialOperationResult {
  const operation = 'startVerification';
  assertThat(isRecord(input), operation, 'input', 'an object');
  const to = targetOf(c, operation);
  requireIndependentDecider(
    input.decider,
    { contractorId: c.contractorId, technicianUserId: input.technicianUserId },
    operation,
  );
  return result(c, operation, to);
}

function decide(c: Credential, input: CredentialDecision, operation: CredentialOperation): void {
  assertThat(isDate(input.now), operation, 'now', 'a Date');
  requireIndependentDecider(
    input.decider,
    { contractorId: c.contractorId, technicianUserId: input.technicianUserId },
    operation,
  );
}

/**
 * G-3 and G-5. There must be something to review: at least one evidence object active with its
 * upload verified (Constitution section 23). That shows the document exists, not that the decider
 * read it. The expiry is the one submitted and must lie in the future; a verifier cannot supply one
 * (OD-SUP-003-03).
 */
export function verifyCredential(
  aggregate: CredentialAggregate,
  input: CredentialDecision,
): CredentialOperationResult {
  const c = aggregate.credential;
  const to = targetOf(c, 'verifyCredential');
  decide(c, input, 'verifyCredential');
  const { expiresAt } = c;
  if (!isDate(expiresAt) || expiresAt.getTime() <= input.now.getTime()) {
    throw new AppError(SUPPLY_CREDENTIAL_EXPIRY_INVALID);
  }
  const seen = aggregate.evidence.some(
    (object) =>
      object.verifiedAt !== null &&
      object.deletionStatus === 'ACTIVE' &&
      object.processingStatus === 'UPLOADED',
  );
  if (!seen) throw new AppError(SUPPLY_CREDENTIAL_EVIDENCE_MISSING);
  return result(c, 'verifyCredential', to, {
    decidedAt: input.now,
    decidedByUserId: input.decider.userId,
  });
}

/** G-3 and G-6. */
export function rejectCredential(
  c: Credential,
  input: CredentialDecision & { readonly reasonCode: string },
): CredentialOperationResult {
  const to = targetOf(c, 'rejectCredential');
  decide(c, input, 'rejectCredential');
  assertThat(isCode(input.reasonCode), 'rejectCredential', 'reasonCode', 'an upper-case code');
  return result(c, 'rejectCredential', to, {
    decidedAt: input.now,
    decidedByUserId: input.decider.userId,
    decisionReasonCode: input.reasonCode,
  });
}

/** No time guard: the warning window is a governed value the scan of FIX-SUP-004 owns. */
export function markCredentialExpiring(c: Credential): CredentialOperationResult {
  return result(c, 'markCredentialExpiring', targetOf(c, 'markCredentialExpiring'));
}

/** G-7. */
export function expireCredential(c: Credential, now: Date): CredentialOperationResult {
  const to = targetOf(c, 'expireCredential');
  assertThat(isDate(now), 'expireCredential', 'now', 'a Date');
  if (c.expiresAt === null || c.expiresAt.getTime() > now.getTime()) {
    throw new AppError(SUPPLY_CREDENTIAL_NOT_EXPIRED);
  }
  return result(c, 'expireCredential', to);
}
