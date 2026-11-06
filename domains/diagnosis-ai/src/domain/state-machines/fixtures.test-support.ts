import { randomUUID } from 'node:crypto';

import type {
  AIAnalysisAggregate,
  DiagnosticCase,
  HumanReview,
  MediaAsset,
} from '../aggregates/model.js';
import type { AnalysisOutcome, CaseStatus, ReviewStatus } from '../value-objects/vocabulary.js';
import type { SafetyPolicyRef } from './operation-support.js';
import type { SafetyGuidanceRef } from '../value-objects/vocabulary.js';
import type { DiagnosisSettings } from './settings.js';

/** Fixtures of the FIX-DIAG-003 unit suites. Test-only; excluded from the build. */

export const T0 = new Date('2026-11-04T10:00:00.000Z');
export const POLICY: SafetyPolicyRef = Object.freeze({
  policyName: 'safety.routing',
  policyVersion: 1,
  allowsResult: true,
});
export const SETTINGS_RETURNS_2: DiagnosisSettings = Object.freeze({
  maxEvidenceReturns: 2,
  maxWaitSeconds: null,
});
export const REVIEWER = randomUUID();
/** A test reference only: it stands for guidance counsel has approved, and carries no wording. */
export const SAFETY_GUIDANCE: SafetyGuidanceRef = Object.freeze({
  id: 'TEST_GUIDANCE',
  version: 1,
});
export const SETTINGS_WITH_GUIDANCE: DiagnosisSettings = Object.freeze({
  maxEvidenceReturns: 2,
  maxWaitSeconds: null,
  approvedSafetyGuidance: Object.freeze([SAFETY_GUIDANCE]),
});

export function caseAt(status: CaseStatus, version = 3, id: string = randomUUID()): DiagnosticCase {
  return Object.freeze({
    id,
    userId: randomUUID(),
    householdId: null,
    propertyId: randomUUID(),
    equipmentId: null,
    status,
    statusChangedAt: T0,
    version,
    createdAt: T0,
    updatedAt: T0,
  });
}

export function analysisFor(
  c: DiagnosticCase,
  outcome: AnalysisOutcome,
  options: { findings?: number; id?: string } = {},
): AIAnalysisAggregate {
  const id = options.id ?? randomUUID();
  return Object.freeze({
    analysis: Object.freeze({
      id,
      diagnosticCaseId: c.id,
      providerKey: 'provider-a',
      modelVersionId: randomUUID(),
      promptVersionId: randomUUID(),
      ruleVersionId: randomUUID(),
      inputReferences: Object.freeze([]),
      propertyContextVersion: 1,
      outcome,
      sourceType: 'AI_INFERRED' as const,
      confidence: null,
      recordedAt: T0,
    }),
    hypotheses: Object.freeze([]),
    safetyFindings: Object.freeze(
      Array.from({ length: options.findings ?? 0 }, () =>
        Object.freeze({
          id: randomUUID(),
          findingCode: 'FINDING_A',
          sourceType: 'AI_INFERRED' as const,
          ruleVersionId: null,
          confidence: null,
          recordedAt: T0,
        }),
      ),
    ),
  });
}

export function reviewFor(
  c: DiagnosticCase,
  status: ReviewStatus,
  options: { outcome?: AnalysisOutcome | null; version?: number } = {},
): HumanReview {
  return Object.freeze({
    id: randomUUID(),
    diagnosticCaseId: c.id,
    aiAnalysisId: null,
    status,
    reviewerUserId: status === 'REQUESTED' ? null : REVIEWER,
    outcome: options.outcome ?? null,
    reviewerNotes: null,
    safetyGuidance: null,
    sourceType: 'HUMAN_REVIEWED' as const,
    requestedAt: T0,
    completedAt: status === 'COMPLETED' ? T0 : null,
    version: options.version ?? 2,
    createdAt: T0,
    updatedAt: T0,
  });
}

/** A verified, processed, active uploaded asset: the evidence floor of a written result (A-27). */
export function processedAsset(): MediaAsset {
  return Object.freeze({
    id: randomUUID(),
    ownerDomain: 'diagnosis-ai',
    ownerEntityType: 'DiagnosticCase',
    ownerEntityId: randomUUID(),
    bucket: 'b',
    objectKey: 'diagnostics/c/original/x',
    contentType: 'video/mp4',
    sizeBytes: 1,
    checksum: null,
    classification: 'RESTRICTED',
    retentionPolicy: 'DIAGNOSTIC_RAW_MEDIA',
    deletionStatus: 'ACTIVE',
    uploadedBy: randomUUID(),
    uploadedAt: T0,
    verifiedAt: T0,
    processingStatus: 'PROCESSED',
    sourceAssetId: null,
    processingFailureCode: null,
  });
}
