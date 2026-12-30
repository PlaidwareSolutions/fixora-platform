import { describe, expect, test } from 'vitest';

import { toContractorDto, toCredentialDto, toTechnicianDto } from './dto.js';
import type { Credential } from './model.js';

const at = new Date('2026-11-06T12:00:00.000Z');
const id = '11111111-1111-4111-8111-111111111111';
const credential: Credential = {
  id,
  contractorId: id,
  technicianId: null,
  kind: 'LICENSE',
  credentialCode: 'FIXTURE_CODE',
  status: 'VERIFIED',
  statusChangedAt: at,
  submittedAt: at,
  issuedAt: at,
  expiresAt: at,
  decidedAt: at,
  decidedByUserId: id,
  decisionReasonCode: null,
  version: 2,
  createdAt: at,
  updatedAt: at,
};

describe('the DTOs (specification sections 8 and 18)', () => {
  test('a credential DTO has status and dates, and no decider', () => {
    expect(Object.keys(toCredentialDto(credential)).sort()).toEqual([
      'contractor_id',
      'credential_code',
      'decision_reason_code',
      'expires_at',
      'id',
      'kind',
      'status',
      'technician_id',
      'version',
    ]);
    expect(toCredentialDto(credential).expires_at).toBe('2026-11-06T12:00:00.000Z');
  });

  test('a technician DTO carries no user id and a contractor DTO only its name', () => {
    const dto = toTechnicianDto({
      id,
      contractorId: id,
      userId: id,
      status: 'INVITED',
      statusChangedAt: at,
      version: 1,
      createdAt: new Date('2026-11-01T08:00:00.000Z'),
      updatedAt: at,
    });
    // the day the company added them, not the day of the status
    expect(dto.created_at).toBe('2026-11-01T08:00:00.000Z');
    expect(dto).not.toHaveProperty('user_id');
    expect(
      toContractorDto({ id, legalName: 'Fixture', version: 1, createdAt: at, updatedAt: at }),
    ).toEqual({ id, legal_name: 'Fixture', version: 1 });
  });
});
