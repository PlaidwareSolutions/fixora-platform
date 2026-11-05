import { describe, expect, test } from 'vitest';

import { toAIAnalysisDto, toDiagnosticCaseDto, toHumanReviewDto, toMediaAssetDto } from './dto.js';

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = new Date('2026-11-03T10:00:00.000Z');

describe('FIX-DIAG-001 DTO mapping (D-20)', () => {
  test('a media DTO carries no bucket, object key or checksum', () => {
    const dto = toMediaAssetDto({
      id: id(1),
      ownerDomain: 'diagnosis-ai',
      ownerEntityType: 'DiagnosticCase',
      ownerEntityId: id(2),
      bucket: 'secret-bucket',
      objectKey: `diagnostics/${id(2)}/original/${id(1)}`,
      contentType: 'video/mp4',
      sizeBytes: 10,
      checksum: 'abc',
      classification: 'RESTRICTED',
      retentionPolicy: 'DIAGNOSTIC_RAW_MEDIA',
      deletionStatus: 'ACTIVE',
      uploadedBy: id(3),
      uploadedAt: at,
      verifiedAt: at,
      processingStatus: 'UPLOADED',
      sourceAssetId: null,
      processingFailureCode: null,
    });
    expect(dto).toEqual({
      id: id(1),
      diagnosticCaseId: id(2),
      contentType: 'video/mp4',
      sizeBytes: 10,
      processingStatus: 'UPLOADED',
      verified: true,
    });
    expect(JSON.stringify(dto)).not.toMatch(/bucket|diagnostics\/|abc/);
  });

  test('a case DTO carries no user or household identifier', () => {
    const dto = toDiagnosticCaseDto({
      id: id(1),
      userId: id(5),
      householdId: id(6),
      propertyId: id(2),
      equipmentId: null,
      status: 'DRAFT',
      statusChangedAt: at,
      version: 1,
      createdAt: at,
      updatedAt: at,
    });
    expect(dto).toEqual({
      id: id(1),
      propertyId: id(2),
      equipmentId: null,
      status: 'DRAFT',
      version: 1,
      createdAt: at.toISOString(),
    });
  });

  test('an analysis DTO carries the versions; a review DTO carries no notes or reviewer', () => {
    const analysis = toAIAnalysisDto({
      id: id(1),
      diagnosticCaseId: id(2),
      providerKey: 'p',
      modelVersionId: id(3),
      promptVersionId: id(4),
      ruleVersionId: id(5),
      inputReferences: [{ kind: 'media_asset', id: id(9) }],
      propertyContextVersion: 2,
      outcome: 'RESULT_READY',
      sourceType: 'AI_INFERRED',
      confidence: 0.5,
      recordedAt: at,
    });
    expect(Object.keys(analysis)).toContain('ruleVersionId');
    expect(JSON.stringify(analysis)).not.toContain(id(9));
    const review = toHumanReviewDto({
      id: id(1),
      diagnosticCaseId: id(2),
      aiAnalysisId: null,
      status: 'COMPLETED',
      reviewerUserId: id(7),
      outcome: 'RESULT_READY',
      reviewerNotes: 'private',
      safetyGuidance: null,
      sourceType: 'HUMAN_REVIEWED',
      requestedAt: at,
      completedAt: at,
      version: 2,
      createdAt: at,
      updatedAt: at,
    });
    expect(JSON.stringify(review)).not.toMatch(/private|0000-0000-0000-000000000007/);
  });
});
