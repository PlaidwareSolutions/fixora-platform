import type {
  Credential,
  CredentialAggregate,
  EvidenceObject,
  Technician,
} from '../aggregates/model.js';
import type { CredentialStatus, TechnicianStatus } from '../value-objects/vocabulary.js';
import type { EligibilityInput } from './eligibility.js';
import type { Decider, StepGate } from './guards.js';

/** Shared fixtures of the FIX-SUP-003 unit tests. Test-only: excluded from the build. */

export const NOW = new Date('2026-11-06T12:00:00.000Z');
export const LATER = new Date('2027-11-06T12:00:00.000Z');
export const EARLIER = new Date('2025-11-06T12:00:00.000Z');
export const CONTRACTOR = '11111111-1111-4111-8111-111111111111';
export const OTHER_CONTRACTOR = '22222222-2222-4222-8222-222222222222';
export const USER = '33333333-3333-4333-8333-333333333333';
export const REVIEWER = '44444444-4444-4444-8444-444444444444';
const ID = '55555555-5555-4555-8555-555555555555';

export const technician = (
  status: TechnicianStatus,
  fields: Partial<Technician> = {},
): Technician => ({
  id: ID,
  contractorId: CONTRACTOR,
  userId: USER,
  status,
  statusChangedAt: EARLIER,
  version: 4,
  createdAt: EARLIER,
  updatedAt: EARLIER,
  ...fields,
});

export const credential = (
  status: CredentialStatus,
  fields: Partial<Credential> = {},
): Credential => ({
  id: ID,
  contractorId: CONTRACTOR,
  technicianId: null,
  kind: 'OTHER',
  credentialCode: 'FIXTURE_CODE',
  status,
  statusChangedAt: EARLIER,
  submittedAt: EARLIER,
  issuedAt: null,
  expiresAt: LATER,
  decidedAt: null,
  decidedByUserId: null,
  decisionReasonCode: null,
  version: 3,
  createdAt: EARLIER,
  updatedAt: EARLIER,
  ...fields,
});

export const evidence = (fields: Partial<EvidenceObject> = {}): EvidenceObject => ({
  id: ID,
  ownerDomain: 'marketplace-supply',
  ownerEntityType: 'Credential',
  ownerEntityId: ID,
  bucket: 'fixora-test-private',
  objectKey: `contractors/${CONTRACTOR}/credentials/${ID}`,
  contentType: 'application/pdf',
  sizeBytes: 1,
  checksum: null,
  classification: 'RESTRICTED',
  retentionPolicy: 'SUPPLY_RETENTION_UNDECIDED',
  deletionStatus: 'ACTIVE',
  uploadedBy: USER,
  uploadedAt: EARLIER,
  verifiedAt: EARLIER,
  processingStatus: 'UPLOADED',
  ...fields,
});

export const aggregate = (
  c: Credential,
  objects: readonly EvidenceObject[] = [evidence()],
): CredentialAggregate => ({ credential: c, license: null, insurance: null, evidence: objects });

export const TECHNICIAN_ID = ID;

/** A satisfied gate for one step of one technician (the fixture technician by default). */
export const satisfiedFor = (step: string, technicianId: string = ID): StepGate => ({
  step,
  technicianId,
  policyName: 'supply.fixture-policy',
  policyVersion: 2,
  decision: 'SATISFIED',
  reasonCodes: [],
});

export const reviewer: Decider = { userId: REVIEWER, contractorIds: [] };

export const eligibleInput = (fields: Partial<EligibilityInput> = {}): EligibilityInput => ({
  credentials: [{ credentialCode: 'FIXTURE_CODE', status: 'VERIFIED', expiresAt: LATER }],
  skillIds: [ID],
  requirements: {
    policyName: 'supply.fixture-policy',
    policyVersion: 2,
    requiredCredentialCodes: ['FIXTURE_CODE'],
    requiredSkillIds: [ID],
  },
  blockState: 'CLEAR',
  serviceArea: 'COVERED',
  now: NOW,
  ...fields,
});
