import type {
  CredentialEvidenceReadResponse,
  EligibilityBlockResponse,
  SupplyCredentialResponse,
  TechnicianResponse,
} from '@fixora/api-client';

import type { WorkbenchData } from './use-credential-data';

/** Synthetic records for the unit and component tests (FIX-OPSW-007); no real value. */
export const ME = '11111111-1111-4111-8111-111111111111';
export const TECHNICIAN_ID = '00000501-0000-4000-8000-000000000000';
export const CONTRACTOR_ID = '00000601-0000-4000-8000-000000000000';
export const CREDENTIAL_ID = '00000701-0000-4000-8000-000000000000';
export const BLOCK_ID = '00000801-0000-4000-8000-000000000000';

export function technician(overrides: Partial<TechnicianResponse> = {}): TechnicianResponse {
  return {
    id: TECHNICIAN_ID,
    contractor_id: CONTRACTOR_ID,
    status: 'REVIEW',
    created_at: '2026-11-18T18:00:00.000Z',
    profile_started_at: '2026-11-19T18:00:00.000Z',
    status_changed_at: '2026-11-20T10:00:00.000Z',
    version: 4,
    service_profile_approved: true,
    ...overrides,
  };
}

export function credential(
  overrides: Partial<SupplyCredentialResponse> = {},
): SupplyCredentialResponse {
  return {
    id: CREDENTIAL_ID,
    contractor_id: CONTRACTOR_ID,
    technician_id: TECHNICIAN_ID,
    kind: 'LICENSE',
    credential_code: 'FIXTURE_LICENCE',
    status: 'VERIFYING',
    expires_at: '2027-11-20T00:00:00.000Z',
    decision_reason_code: null,
    version: 2,
    ...overrides,
  };
}

export function block(overrides: Partial<EligibilityBlockResponse> = {}): EligibilityBlockResponse {
  return {
    eligibility_block_id: BLOCK_ID,
    subject: { type: 'technician', id: TECHNICIAN_ID },
    reason_code: 'MANUAL_STAFF_BLOCK',
    status: 'ACTIVE',
    clear_reason_code: null,
    cleared_at: null,
    version: 1,
    created_at: '2026-11-21T10:00:00.000Z',
    ...overrides,
  };
}

export function workbench(overrides: Partial<WorkbenchData> = {}): WorkbenchData {
  return {
    technician: technician(),
    technicianCredentials: [credential()],
    companyCredentials: [],
    eligibility: {
      technician_id: TECHNICIAN_ID,
      eligible: false,
      reason_codes: ['FIXTURE_REASON'],
      policy_name: null,
      policy_version: null,
    },
    blocks: { technician: [], contractor: [] },
    history: { technician: [], contractor: [] },
    ...overrides,
  };
}

export const EVIDENCE: CredentialEvidenceReadResponse = {
  credential: credential(),
  typed_detail: {
    license_number: 'FIXTURE-LN-0001',
    issuing_authority: 'FIXTURE AUTHORITY',
    jurisdiction: 'FIXTURE STATE',
    carrier_name: null,
    policy_number: null,
  },
  evidence: [
    {
      evidence_id: '00000901-0000-4000-8000-000000000000',
      content_type: 'application/pdf',
      size_bytes: 20480,
      uploaded_at: '2026-11-19T10:00:00.000Z',
      read_url: 'https://storage.example.test/signed/doc?signature=fixture-signature',
      expires_at: '2026-11-20T10:05:00.000Z',
    },
  ],
};
