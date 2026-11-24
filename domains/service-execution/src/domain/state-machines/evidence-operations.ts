import type { CompletionEvidence, CompletionEvidenceChange } from '../aggregates/model.js';
import { assertThat, isChecksum, isRecord } from '../value-objects/checks.js';
import type { EvidenceProcessingStatus } from '../value-objects/vocabulary.js';
import {
  type TransitionRecord,
  assertAggregate,
  assertInstant,
  moveTarget,
  precondition,
  record,
} from './common.js';
import { EVIDENCE_MACHINE, type EvidenceOperation } from './transitions.js';

/**
 * SERVICE-ONLY. The `CompletionEvidence` operations of FIX-SVC-003 (plan section 3, decision D-10),
 * over `processing_status`. The server confirms an upload by verifying the stored object (Data
 * Architecture section 18; the Diagnosis media precedent), so the upload and verification instants
 * are written together. A verified object is never rejected, and no operation writes
 * `deletion_status` (OD-W5-11: nothing is deleted).
 */

export interface EvidenceResult {
  readonly change: CompletionEvidenceChange;
  readonly transition: TransitionRecord;
}

function evidenceMove(evidence: CompletionEvidence, operation: EvidenceOperation) {
  assertAggregate(evidence, operation, 'evidence');
  const to: EvidenceProcessingStatus = moveTarget(
    EVIDENCE_MACHINE,
    evidence.processingStatus,
    operation,
  );
  return {
    to,
    transition: record(EVIDENCE_MACHINE, operation, evidence, evidence.processingStatus, to),
  };
}

/** The stored object was found and matches its metadata. `verifiedAt` is not before the request. */
export function confirmEvidenceUpload(
  evidence: CompletionEvidence,
  input: { readonly verifiedAt: Date; readonly checksum?: string | null },
): EvidenceResult {
  const operation = 'confirmEvidenceUpload';
  const { to, transition } = evidenceMove(evidence, operation);
  assertThat(isRecord(input), operation, 'input', 'an object');
  assertInstant(input.verifiedAt, operation, 'verifiedAt');
  assertInstant(evidence.createdAt, operation, 'evidence.createdAt');
  const checksum = input.checksum ?? null;
  assertThat(
    checksum === null || isChecksum(checksum),
    operation,
    'checksum',
    'a checksum or null',
  );
  if (input.verifiedAt.getTime() < evidence.createdAt.getTime()) {
    throw precondition('TIME_BEFORE_UPLOAD_REQUEST');
  }
  return Object.freeze({
    change: Object.freeze({
      id: evidence.id,
      version: evidence.version,
      processingStatus: to,
      uploadedAt: input.verifiedAt,
      verifiedAt: input.verifiedAt,
      ...(checksum === null ? {} : { checksum }),
    }),
    transition,
  });
}

/** The upload never arrived, did not match, or was abandoned before verification. */
export function rejectEvidenceUpload(evidence: CompletionEvidence): EvidenceResult {
  const { to, transition } = evidenceMove(evidence, 'rejectEvidenceUpload');
  return Object.freeze({
    change: Object.freeze({ id: evidence.id, version: evidence.version, processingStatus: to }),
    transition,
  });
}
