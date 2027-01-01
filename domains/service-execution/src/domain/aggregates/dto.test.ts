import { describe, expect, test } from 'vitest';

import {
  toCompletionEvidenceDto,
  toInstalledPartDto,
  toScopeChangeDto,
  toScopeVersionDto,
  toServiceOutcomeDto,
  toTechnicianFindingDto,
  toHomeownerWorkOrderDto,
  toWorkOrderDto,
  toWorkTaskDto,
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
  workStart: 'NOT_STARTED',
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
  price: null,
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
  toHomeownerWorkOrderDto(workOrder) as unknown as Record<string, unknown>,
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
    expect(toHomeownerWorkOrderDto({ ...workOrder, workStart: 'NOT_KNOWN' })).toEqual({
      ...toWorkOrderDto(workOrder),
      work_start: 'NOT_KNOWN',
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
      // FIX-SVC-006 (OD-W6-04 option A): the scope version's technician-confirmed price is the one
      // money key a DTO may carry; no other amount, payment, cost or fee
      const keys = Object.keys(dto).filter((key) => key !== 'price' || !('version_number' in dto));
      expect(keys.some((key) => /price|amount|payment|cost|fee/.test(key))).toBe(false);
    }
  });
});

describe('FIX-SVC-002: the DTOs of the remaining child records name no actor and no price', () => {
  const task = {
    id: id(20),
    workOrderId: id(1),
    scopeVersionId: id(6),
    description: 'Flushed the line.',
    performedByTechnicianId: id(4),
    completedAt: at,
    createdAt: at,
  };
  const part = {
    id: id(21),
    workOrderId: id(1),
    workTaskId: null,
    description: 'P-trap',
    manufacturer: null,
    modelNumber: null,
    serialNumber: 'SN-1',
    equipmentId: null,
    quantity: 1,
    installedByTechnicianId: id(4),
    installedAt: at,
    supersedesInstalledPartId: null,
    createdAt: at,
  };
  const outcome = {
    id: id(22),
    workOrderId: id(1),
    outcomeCode: 'TEST_RESOLVED',
    summary: null,
    recordedByActorId: id(30),
    recordedAt: at,
    supersedesOutcomeId: null,
    createdAt: at,
  };

  test('each holds exactly its allowlisted keys', () => {
    expect(Object.keys(toWorkTaskDto(task)).sort()).toEqual([
      'completed_at',
      'description',
      'id',
      'scope_version_id',
      'work_order_id',
    ]);
    expect(Object.keys(toInstalledPartDto(part)).sort()).toEqual([
      'description',
      'equipment_id',
      'id',
      'installed_at',
      'manufacturer',
      'model_number',
      'quantity',
      'serial_number',
      'supersedes_installed_part_id',
      'work_order_id',
      'work_task_id',
    ]);
    expect(Object.keys(toServiceOutcomeDto(outcome)).sort()).toEqual([
      'id',
      'outcome_code',
      'recorded_at',
      'summary',
      'supersedes_outcome_id',
      'work_order_id',
    ]);
  });

  test('no technician, user or actor id, and no price word, reaches any of them', () => {
    const text = JSON.stringify([
      toWorkTaskDto(task),
      toInstalledPartDto(part),
      toServiceOutcomeDto(outcome),
    ]);
    expect(text).not.toContain(id(4));
    expect(text).not.toContain(id(30));
    expect(text).not.toMatch(/price|amount|cost|fee|payment/i);
  });
});
