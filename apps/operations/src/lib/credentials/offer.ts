import type { SupplyCredentialResponse, TechnicianResponse } from '@fixora/api-client';

/**
 * What the workbench offers for a record (FIX-OPSW-007 D-4): a presentation copy of the published
 * transition table of Marketplace Supply (`domains/marketplace-supply/src/domain/state-machines/
 * transitions.ts`), read from the status the server returned. It grants nothing: the server decides
 * every command, including independence, the step gates and eligibility, and its refusal is shown.
 * `offer.test.ts` parses the domain's table and fails if this copy drifts from it.
 */

export type TechnicianStatus = TechnicianResponse['status'];
export type CredentialStatus = SupplyCredentialResponse['status'];

/** The four steps `confirmOnboardingStep` takes in its path. */
export type OnboardingStep = 'identity' | 'documents' | 'training' | 'sandbox';

export type TechnicianAction =
  | { readonly kind: 'step'; readonly step: OnboardingStep }
  | { readonly kind: 'payment_readiness' }
  | { readonly kind: 'approve' }
  | { readonly kind: 'reject' }
  | { readonly kind: 'activate' }
  | { readonly kind: 'suspend' };

export type CredentialAction = 'start_verification' | 'verify' | 'reject';

const STEP = (step: OnboardingStep): TechnicianAction => Object.freeze({ kind: 'step', step });
const KIND = (kind: Exclude<TechnicianAction['kind'], 'step'>): TechnicianAction =>
  Object.freeze({ kind });

const TECHNICIAN: Readonly<Partial<Record<TechnicianStatus, readonly TechnicianAction[]>>> =
  Object.freeze({
    IDENTITY_PENDING: [STEP('identity')],
    DOCUMENTS_PENDING: [STEP('documents')],
    PAYMENT_PENDING: [KIND('payment_readiness')],
    TRAINING_PENDING: [STEP('training')],
    SANDBOX_TEST: [STEP('sandbox')],
    REVIEW: [KIND('approve'), KIND('reject')],
    APPROVED: [KIND('activate'), KIND('suspend')],
    ACTIVE: [KIND('suspend')],
  });

/** The staff decisions offered for a technician in this status. */
export function technicianOffer(status: TechnicianStatus): readonly TechnicianAction[] {
  return TECHNICIAN[status] ?? [];
}

/** Terminal statuses: nothing is offered, not even a background check. */
const TERMINAL: readonly TechnicianStatus[] = ['REJECTED', 'INACTIVE'];

/** `recordBackgroundCheck` has no state rule on the server; it is offered until a terminal status. */
export const backgroundCheckOffered = (status: TechnicianStatus): boolean =>
  !TERMINAL.includes(status);

const CREDENTIAL: Readonly<Partial<Record<CredentialStatus, readonly CredentialAction[]>>> =
  Object.freeze({
    SUBMITTED: ['start_verification'],
    VERIFYING: ['verify', 'reject'],
  });

export function credentialOffer(status: CredentialStatus): readonly CredentialAction[] {
  return CREDENTIAL[status] ?? [];
}

/** The evidence read is allowed only while a decision is open (FIX-SUP-007 D-3). */
export const evidenceOffered = (status: CredentialStatus): boolean =>
  status === 'SUBMITTED' || status === 'VERIFYING';

/** The statuses in which staff may revise the skills (Supply's `SKILLS_REVISABLE`, FIX-SUP-006). */
export const SKILLS_REVISABLE: readonly TechnicianStatus[] = Object.freeze([
  'REVIEW',
  'APPROVED',
  'ACTIVE',
  'SUSPENDED',
]);

export const skillsOffered = (status: TechnicianStatus): boolean =>
  SKILLS_REVISABLE.includes(status);
