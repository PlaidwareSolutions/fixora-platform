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
    Pick<CredentialState, 'expiresAt' | 'decidedAt' | 'decidedByUserId' | 'decisionReasonCode'>
  > = {},
): CredentialOperationResult {
  return Object.freeze({
    state: Object.freeze({
      id: c.id,
      status: to,
      issuedAt: c.issuedAt,
      expiresAt: decision.expiresAt ?? c.expiresAt,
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

export function startVerification(c: Credential): CredentialOperationResult {
  return result(c, 'startVerification', targetOf(c, 'startVerification'));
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
 * G-3 and G-5. Nothing unseen is approved: at least one evidence object must be active and its
 * upload verified (Constitution section 23). The verifier may correct the expiry they read on the
 * document; the result must lie in the future (OD-SUP-003-03 for a credential with none).
 */
export function verifyCredential(
  aggregate: CredentialAggregate,
  input: CredentialDecision & { readonly expiresAt?: Date },
): CredentialOperationResult {
  const c = aggregate.credential;
  const to = targetOf(c, 'verifyCredential');
  decide(c, input, 'verifyCredential');
  const expiresAt = input.expiresAt ?? c.expiresAt;
  if (!isDate(expiresAt) || expiresAt.getTime() <= input.now.getTime()) {
    throw new AppError(SUPPLY_CREDENTIAL_EXPIRY_INVALID);
  }
  const seen = aggregate.evidence.some(
    (object) => object.verifiedAt !== null && object.deletionStatus === 'ACTIVE',
  );
  if (!seen) throw new AppError(SUPPLY_CREDENTIAL_EVIDENCE_MISSING);
  return result(c, 'verifyCredential', to, {
    expiresAt,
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
