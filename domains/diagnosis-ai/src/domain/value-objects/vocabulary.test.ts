import { describe, expect, test } from 'vitest';

import { isUuid, isToken, isCode, isConfidence, isText, isChecksum } from './checks.js';
import { DIAGNOSIS_ERRORS } from '../errors/diagnosis-errors.js';
import { diagnosisLogContext } from './log-context.js';
import { mediaObjectKey } from './media-key.js';
import * as vocabulary from './vocabulary.js';

describe('FIX-DIAG-001 vocabularies (D-1, D-9, D-13)', () => {
  test('the case statuses are the ten of specification section 5 and add no value Wave 2 cannot reach', () => {
    expect(vocabulary.CASE_STATUSES).toEqual([
      'DRAFT',
      'SUBMITTED',
      'MEDIA_PROCESSING',
      'ANALYZING',
      'REVIEW_REQUIRED',
      'REVIEWING',
      'PRELIMINARY_RESULT_READY',
      'CUSTOMER_DECISION',
      'CLOSED',
      'CANCELLED',
    ]);
    for (const absent of ['SERVICE_REQUESTED', 'DIY_RESOLVED', 'ESCALATED']) {
      expect(vocabulary.isCaseStatus(absent)).toBe(false);
    }
  });

  test('the five analysis outcomes, the review states and the media vocabularies are closed', () => {
    expect(vocabulary.ANALYSIS_OUTCOMES).toHaveLength(5);
    expect(vocabulary.isAnalysisOutcome('RESULT_READY')).toBe(true);
    expect(vocabulary.isAnalysisOutcome('result_ready')).toBe(false);
    expect(vocabulary.REVIEW_STATUSES).toEqual(['REQUESTED', 'IN_PROGRESS', 'COMPLETED']);
    expect(vocabulary.isMediaDeletionStatus('HELD')).toBe(false);
    expect(vocabulary.MEDIA_DELETION_STATUSES).toEqual(['ACTIVE', 'DELETION_PENDING', 'DELETED']);
    expect(vocabulary.isMediaProcessingStatus('anything')).toBe(false);
    expect(vocabulary.isMediaRetentionPolicy(undefined)).toBe(false);
    expect(vocabulary.isMediaObjectClass('original')).toBe(true);
    expect(vocabulary.isMediaObjectClass('../original')).toBe(false);
  });

  test('every list is frozen', () => {
    for (const [name, value] of Object.entries(vocabulary)) {
      if (Array.isArray(value)) expect(Object.isFrozen(value), name).toBe(true);
    }
  });
});

describe('FIX-DIAG-001 input checks', () => {
  test('identifier, token, code, confidence, checksum and text shapes', () => {
    expect(isUuid('0b7e5c1e-8e3a-4f6d-9c41-2f5a1b9d7e10')).toBe(true);
    expect(isUuid('0B7E5C1E-8E3A-4F6D-9C41-2F5A1B9D7E10')).toBe(false);
    expect(isToken('fixture-provider')).toBe(true);
    expect(isToken('Fixture')).toBe(false);
    expect(isCode('LEAK_SUSPECTED')).toBe(true);
    expect(isCode('leak')).toBe(false);
    expect([
      isConfidence(0),
      isConfidence(1),
      isConfidence(1.01),
      isConfidence(Number.NaN),
    ]).toEqual([true, true, false, false]);
    expect(isChecksum('a'.repeat(64))).toBe(true);
    expect(isChecksum('A'.repeat(64))).toBe(false);
    expect(isText('ok', 5)).toBe(true);
    expect(isText('', 5)).toBe(false);
    expect(isText('a\u0000b', 5)).toBe(false);
    expect(isText('\ud800', 5)).toBe(false);
  });
});

describe('FIX-DIAG-001 media object key (D-12)', () => {
  const caseId = '0b7e5c1e-8e3a-4f6d-9c41-2f5a1b9d7e10';
  const assetId = '1c8f6d2f-9f4b-4a7e-8d52-3a6b2c0e8f21';
  test('is the Data Architecture section 16 prefix of the case, the class and the asset id', () => {
    expect(mediaObjectKey(caseId, 'frames', assetId)).toBe(
      `diagnostics/${caseId}/frames/${assetId}`,
    );
  });
  test('refuses a malformed case id, class or asset id', () => {
    expect(() => mediaObjectKey('x', 'frames', assetId)).toThrow(TypeError);
    expect(() => mediaObjectKey(caseId, 'other' as 'frames', assetId)).toThrow(TypeError);
    expect(() => mediaObjectKey(caseId, 'audio', '../x')).toThrow(TypeError);
  });
});

describe('FIX-DIAG-001 log context (D-17) and errors (D-18)', () => {
  test('carries the domain and the aggregate and nothing else', () => {
    const id = '0b7e5c1e-8e3a-4f6d-9c41-2f5a1b9d7e10';
    expect(diagnosisLogContext('DiagnosticCase', id)).toEqual({
      domain: 'diagnosis-ai',
      aggregate_type: 'DiagnosticCase',
      aggregate_id: id,
    });
    expect(() => diagnosisLogContext('DiagnosticCase', 'not-a-uuid')).toThrow(TypeError);
    expect(() => diagnosisLogContext('Technician' as 'DiagnosticCase', id)).toThrow(TypeError);
  });

  test('every error has a unique DIAGNOSIS_ code and fixed text', () => {
    const codes = DIAGNOSIS_ERRORS.map((e) => e.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const error of DIAGNOSIS_ERRORS) {
      expect(error.code).toMatch(/^DIAGNOSIS_[A-Z_]+$/);
      expect(error.owner).toBe('FIX-DIAG-001');
    }
  });
});
