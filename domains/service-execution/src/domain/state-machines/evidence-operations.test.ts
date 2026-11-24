import { describe, expect, test } from 'vitest';

import { confirmEvidenceUpload, rejectEvidenceUpload } from './evidence-operations.js';
import { T0, T2, codeOf, evidence } from './fixtures.test-support.js';

/** Decision D-10: the evidence processing machine; no operation writes the deletion status. */

describe('confirmEvidenceUpload', () => {
  test('writes the upload and verification instants together, and the checksum when given', () => {
    const e = evidence('AFTER', {}, 'PENDING_UPLOAD');
    const result = confirmEvidenceUpload(e, { verifiedAt: T2, checksum: 'sha256:abc' });
    expect(result.change).toEqual({
      id: e.id,
      version: 2,
      processingStatus: 'UPLOADED',
      uploadedAt: T2,
      verifiedAt: T2,
      checksum: 'sha256:abc',
    });
    expect(result.transition).toMatchObject({
      aggregate: 'CompletionEvidence',
      from: 'PENDING_UPLOAD',
      to: 'UPLOADED',
    });
  });

  test('a verification before the metadata row was created is refused', () => {
    const e = evidence('AFTER', { createdAt: T2 }, 'PENDING_UPLOAD');
    expect(codeOf(() => confirmEvidenceUpload(e, { verifiedAt: T0 })).details).toEqual({
      precondition: 'TIME_BEFORE_UPLOAD_REQUEST',
    });
  });
});

describe('rejectEvidenceUpload', () => {
  test('rejects a pending upload; a verified object is never rejected', () => {
    expect(
      rejectEvidenceUpload(evidence('AFTER', {}, 'PENDING_UPLOAD')).change.processingStatus,
    ).toBe('REJECTED');
    expect(codeOf(() => rejectEvidenceUpload(evidence('AFTER'))).code).toBe(
      'SERVICE_INVALID_STATE_TRANSITION',
    );
  });
});

describe('no operation touches the deletion status (OD-W5-11)', () => {
  test('neither change names deletionStatus', () => {
    const pending = evidence('AFTER', {}, 'PENDING_UPLOAD');
    expect(Object.keys(confirmEvidenceUpload(pending, { verifiedAt: T2 }).change)).not.toContain(
      'deletionStatus',
    );
    expect(Object.keys(rejectEvidenceUpload(pending).change)).not.toContain('deletionStatus');
  });
});
