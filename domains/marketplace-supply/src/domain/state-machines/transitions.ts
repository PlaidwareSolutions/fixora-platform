import type { CredentialStatus, TechnicianStatus } from '../value-objects/vocabulary.js';

/**
 * The transition tables of FIX-SUP-003 (plan section 2). They are the only place a status move is
 * listed: every operation looks its target up here before it returns, and a test compares these rows
 * with the tables in `docs/implementation/FIX-SUP-003-plan.md`.
 *
 * Not in the tables by decisions D-2 and D-3: a way out of `REJECTED` or `INACTIVE`, or from
 * `SUSPENDED` back to `ACTIVE` (OD-SUP-003-02), and a revoked state (OD-SUP-003-01). A later
 * requirement adds a row and widens the database `CHECK` by an expand migration.
 */

export const TECHNICIAN_OPERATIONS = Object.freeze([
  'startProfile',
  'submitProfile',
  'confirmIdentity',
  'confirmDocuments',
  'confirmPaymentReadiness',
  'completeTraining',
  'passSandboxTest',
  'approveTechnician',
  'rejectTechnician',
  'activateTechnician',
  'suspendTechnician',
  'deactivateTechnician',
] as const);
export type TechnicianOperation = (typeof TECHNICIAN_OPERATIONS)[number];

export const CREDENTIAL_OPERATIONS = Object.freeze([
  'startVerification',
  'verifyCredential',
  'rejectCredential',
  'markCredentialExpiring',
  'expireCredential',
] as const);
export type CredentialOperation = (typeof CREDENTIAL_OPERATIONS)[number];

export interface Transition<Status extends string, Operation extends string> {
  readonly from: Status;
  readonly operation: Operation;
  readonly to: Status;
}

/** `REJECTED` and `INACTIVE` are terminal: no row leaves them. */
export const TERMINAL_TECHNICIAN_STATUSES = Object.freeze(['REJECTED', 'INACTIVE'] as const);
export const TERMINAL_CREDENTIAL_STATUSES = Object.freeze(['REJECTED', 'EXPIRED'] as const);

const DEACTIVATABLE: readonly TechnicianStatus[] = Object.freeze([
  'INVITED',
  'PROFILE_STARTED',
  'IDENTITY_PENDING',
  'DOCUMENTS_PENDING',
  'PAYMENT_PENDING',
  'TRAINING_PENDING',
  'SANDBOX_TEST',
  'REVIEW',
  'APPROVED',
  'ACTIVE',
  'SUSPENDED',
]);

const technicianRow = (
  from: TechnicianStatus,
  operation: TechnicianOperation,
  to: TechnicianStatus,
): Transition<TechnicianStatus, TechnicianOperation> => Object.freeze({ from, operation, to });

export const TECHNICIAN_TRANSITIONS: readonly Transition<TechnicianStatus, TechnicianOperation>[] =
  Object.freeze([
    technicianRow('INVITED', 'startProfile', 'PROFILE_STARTED'),
    technicianRow('PROFILE_STARTED', 'submitProfile', 'IDENTITY_PENDING'),
    technicianRow('IDENTITY_PENDING', 'confirmIdentity', 'DOCUMENTS_PENDING'),
    technicianRow('DOCUMENTS_PENDING', 'confirmDocuments', 'PAYMENT_PENDING'),
    technicianRow('PAYMENT_PENDING', 'confirmPaymentReadiness', 'TRAINING_PENDING'),
    technicianRow('TRAINING_PENDING', 'completeTraining', 'SANDBOX_TEST'),
    technicianRow('SANDBOX_TEST', 'passSandboxTest', 'REVIEW'),
    technicianRow('REVIEW', 'approveTechnician', 'APPROVED'),
    technicianRow('REVIEW', 'rejectTechnician', 'REJECTED'),
    technicianRow('APPROVED', 'activateTechnician', 'ACTIVE'),
    technicianRow('APPROVED', 'suspendTechnician', 'SUSPENDED'),
    technicianRow('ACTIVE', 'suspendTechnician', 'SUSPENDED'),
    ...DEACTIVATABLE.map((from) => technicianRow(from, 'deactivateTechnician', 'INACTIVE')),
  ]);

const credentialRow = (
  from: CredentialStatus,
  operation: CredentialOperation,
  to: CredentialStatus,
): Transition<CredentialStatus, CredentialOperation> => Object.freeze({ from, operation, to });

export const CREDENTIAL_TRANSITIONS: readonly Transition<CredentialStatus, CredentialOperation>[] =
  Object.freeze([
    credentialRow('SUBMITTED', 'startVerification', 'VERIFYING'),
    credentialRow('VERIFYING', 'verifyCredential', 'VERIFIED'),
    credentialRow('VERIFYING', 'rejectCredential', 'REJECTED'),
    credentialRow('VERIFIED', 'markCredentialExpiring', 'EXPIRING'),
    credentialRow('EXPIRING', 'expireCredential', 'EXPIRED'),
  ]);

/** The one target of a (state, operation) pair, or `undefined` when the table has no such row. */
export function technicianTarget(
  from: TechnicianStatus,
  operation: TechnicianOperation,
): TechnicianStatus | undefined {
  return TECHNICIAN_TRANSITIONS.find((t) => t.from === from && t.operation === operation)?.to;
}

export function credentialTarget(
  from: CredentialStatus,
  operation: CredentialOperation,
): CredentialStatus | undefined {
  return CREDENTIAL_TRANSITIONS.find((t) => t.from === from && t.operation === operation)?.to;
}
