import type {
  EligibilityBlockResponse,
  OverrideHistoryEntry,
  SupplyCredentialResponse,
  TechnicianResponse,
} from '@fixora/api-client';

/**
 * Plain labels for the server's closed values (FIX-OPSW-007). Functional text; the values are the
 * server's, and an opaque code (a credential code, a reason code) is shown as it is.
 */

export const TECHNICIAN_STATUS: Readonly<Record<TechnicianResponse['status'], string>> = {
  INVITED: 'Invited',
  PROFILE_STARTED: 'Profile started',
  IDENTITY_PENDING: 'Identity check pending',
  DOCUMENTS_PENDING: 'Documents check pending',
  PAYMENT_PENDING: 'Payment readiness pending',
  TRAINING_PENDING: 'Training pending',
  SANDBOX_TEST: 'Sandbox test pending',
  REVIEW: 'Waiting for approval',
  APPROVED: 'Approved, not active',
  ACTIVE: 'Active',
  REJECTED: 'Rejected',
  SUSPENDED: 'Suspended',
  INACTIVE: 'Inactive',
};

export const CREDENTIAL_STATUS: Readonly<Record<SupplyCredentialResponse['status'], string>> = {
  SUBMITTED: 'Submitted',
  VERIFYING: 'Being verified',
  VERIFIED: 'Verified',
  REJECTED: 'Rejected',
  EXPIRING: 'Expiring',
  EXPIRED: 'Expired',
};

/** Only a final answer has a tint; a credential still under way has none. */
export const CREDENTIAL_TONE: Readonly<
  Partial<Record<SupplyCredentialResponse['status'], 'good' | 'stop'>>
> = {
  VERIFIED: 'good',
  REJECTED: 'stop',
  EXPIRED: 'stop',
};

export const CREDENTIAL_KIND: Readonly<Record<SupplyCredentialResponse['kind'], string>> = {
  LICENSE: 'Licence',
  INSURANCE: 'Insurance',
  OTHER: 'Other',
};

export const BLOCK_REASON: Readonly<Record<EligibilityBlockResponse['reason_code'], string>> = {
  CREDENTIAL_EXPIRED: 'A credential expired',
  INSURANCE_EXPIRED: 'Insurance expired',
  MANUAL_STAFF_BLOCK: 'Placed by staff',
};

export const BLOCK_STATUS: Readonly<Record<EligibilityBlockResponse['status'], string>> = {
  ACTIVE: 'Active',
  CLEARED: 'Cleared',
  EXPIRED: 'Expired',
};

export const CLEAR_REASON: Readonly<
  Record<NonNullable<EligibilityBlockResponse['clear_reason_code']>, string>
> = {
  MANUAL_STAFF_CLEAR: 'Cleared by staff',
  ISSUED_IN_ERROR: 'Issued in error',
  CREDENTIAL_RENEWED: 'Credential renewed',
};

export const OVERRIDE_KIND: Readonly<Record<OverrideHistoryEntry['kind'], string>> = {
  ELIGIBILITY_BLOCK_CLEAR: 'Block cleared',
  TECHNICIAN_REINSTATEMENT: 'Technician reinstated',
};

export const STEP_LABEL = {
  identity: 'identity',
  documents: 'documents',
  training: 'training',
  sandbox: 'sandbox test',
} as const;

/** A date the server gave, or "none". */
export const dateOrNone = (iso: string | null, format: (iso: string) => string): string =>
  iso === null ? 'None' : format(iso);
