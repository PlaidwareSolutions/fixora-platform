import { describe, expect, test } from 'vitest';

import {
  toCompletionEvidenceDto,
  toScopeChangeDto,
  toScopeVersionDto,
  toTechnicianFindingDto,
  toWorkOrderDto,
} from './dto.js';
import type {
  CompletionEvidence,
  ScopeChange,
  ScopeVersion,
  TechnicianFinding,
  WorkOrder,
} from './model.js';

const at = new Date('2026-11-23T12:00:00.000Z');
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const workOrder: WorkOrder = {
  id: id(1),
  serviceRequestId: id(2),
  assignmentId: id(3),
  technicianId: id(4),
  state: 'TECH_REVIEW',
  stateChangedAt: at,
  version: 3,
  createdAt: at,
  updatedAt: at,
};

const finding: TechnicianFinding = {
  id: id(5),
  workOrderId: id(1),
  technicianId: id(4),
  sourceType: 'TECHNICIAN_CONFIRMED',
  description: 'The condensate line is blocked.',
  observedAt: at,
  supersedesFindingId: null,
  createdAt: at,
};

const scopeVersion: ScopeVersion = {
  id: id(6),
  workOrderId: id(1),
  versionNumber: 1,
  basedOnScopeVersionId: null,
  workDescription: 'Clear the condensate line.',
  authoredByTechnicianId: id(4),
  createdAt: at,
};

const scopeChange: ScopeChange = {
  id: id(7),
  workOrderId: id(1),
  baseScopeVersionId: id(6),
  proposedScopeVersionId: id(8),
  requestedByTechnicianId: id(4),
  requestedAt: at,
  status: 'APPROVED',
  statusChangedAt: at,
  decidedByUserId: id(9),
  decidedAt: at,
  version: 2,
  createdAt: at,
  updatedAt: at,
};

const evidence: CompletionEvidence = {
  id: id(10),
  workOrderId: id(1),
  evidenceKind: 'AFTER',
  ownerDomain: 'service-execution',
  bucket: 'fixora-private',
  objectKey: `work-orders/${id(1)}/after/photo-1.jpg`,
  contentType: 'image/jpeg',
  sizeBytes: 1024,
  checksum: 'sha256:abc',
  classification: 'RESTRICTED',
  retentionPolicy: 'SERVICE_RETENTION_UNDECIDED',
  deletionStatus: 'ACTIVE',
  uploadedBy: id(4),
  uploadedAt: at,
  verifiedAt: null,
  processingStatus: 'UPLOADED',
  version: 2,
  createdAt: at,
  updatedAt: at,
};

const all = (): Record<string, unknown>[] => [
  toWorkOrderDto(workOrder) as unknown as Record<string, unknown>,
  toTechnicianFindingDto(finding) as unknown as Record<string, unknown>,
  toScopeVersionDto(scopeVersion) as unknown as Record<string, unknown>,
  toScopeChangeDto(scopeChange) as unknown as Record<string, unknown>,
  toCompletionEvidenceDto(evidence) as unknown as Record<string, unknown>,
];

describe('the DTOs (FIX-SVC-001; specification section 8)', () => {
  test('they carry snake_case fields, ISO instants and are frozen', () => {
    expect(toWorkOrderDto(workOrder)).toEqual({
      id: id(1),
      service_request_id: id(2),
      state: 'TECH_REVIEW',
      state_changed_at: '2026-11-23T12:00:00.000Z',
      version: 3,
    });
    expect(toScopeChangeDto(scopeChange)).toMatchObject({
      status: 'APPROVED',
      decided_at: '2026-11-23T12:00:00.000Z',
    });
    expect(toCompletionEvidenceDto(evidence)).toMatchObject({ uploaded_at: at.toISOString() });
    for (const dto of all()) expect(Object.isFrozen(dto)).toBe(true);
  });

  test('no DTO leaks an assignment, technician, user or actor id, a bucket or an object key', () => {
    const forbidden = [id(3), id(4), id(9), 'fixora-private', evidence.objectKey];
    for (const dto of all()) {
      const text = JSON.stringify(dto);
      for (const value of forbidden) expect(text).not.toContain(value);
      expect(Object.keys(dto).some((key) => /price|amount|payment|cost|fee/.test(key))).toBe(false);
    }
  });
});
