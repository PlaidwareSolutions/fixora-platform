import type { OperationId } from '@fixora/api-client';

/**
 * Every state-changing operation the homeowner app sends, classified (FIX-HO-019 plan D-10;
 * Homeowner App Specification section 11). `mutations.test.ts` scans `src` and fails on a non-GET
 * operation in neither list (or in both), so a new command forces the choice.
 *
 * **Critical:** never treated as committed offline. Each is sent only by the person's tap, through
 * `submitCommand`; offline it fails as not sent, its intent (one `Idempotency-Key`) stays in the
 * screen's memory, nothing resends it by itself, and only the server's answer to the person's own
 * resend commits it. The homeowner app has no offline queue (section 12).
 *
 * **Other:** the same transport rules hold (nothing is queued for any of them); they are listed so
 * that the critical list is a decision, not an accident.
 */
export const CRITICAL_MUTATIONS: Readonly<Partial<Record<OperationId, string>>> = Object.freeze({
  createServiceRequest: 'booking',
  rescheduleAppointmentAsHomeowner: 'booking',
  cancelAppointmentAsHomeowner: 'cancellation',
  cancelServiceRequest: 'cancellation',
  answerHomeownerQuestion: 'the request goes on: it takes back a wish to close it',
  approveScopeChange: 'scope approval',
  rejectScopeChange: 'scope approval',
  recordCustomerSignoffAsHomeowner: 'final sign-off',
  recordCustomerConcern: 'sign-off: a problem with the completed work',
  // FIX-HO-013 D-12: payment is never treated as committed offline (section 11)
  createPayment: 'payment: the payment the authorization is for',
  authorizePaymentV2: 'payment authorization',
  adjustAuthorizationV2: 'payment authorization: the hold raised to a new total',
  // FIX-HO-013 Part 2 (P2-2): the card provider's entry is asked for only while connected
  preparePaymentEntry: "payment: the card provider's entry",
  acceptTerms: 'policy decision: the terms',
  grantConsent: 'policy decision: a consent',
  withdrawConsent: 'policy decision: a consent',
  checkCaseSafety: 'safety decision',
  submitDiagnosticCase: 'safety decision: the case goes to analysis',
  requestAccountDeletion: 'policy decision: account deletion',
  cancelAccountDeletion: 'policy decision: account deletion',
  closeOwnAccount: 'policy decision: closing the account',
});

export const OTHER_MUTATIONS: Readonly<Partial<Record<OperationId, string>>> = Object.freeze({
  registerUser: 'account creation; the server answers before the account exists',
  createHousehold: 'onboarding record, nothing is committed without the answer',
  createProperty: 'onboarding record, nothing is committed without the answer',
  addPropertySystem: 'onboarding record',
  addEquipment: 'onboarding record',
  identifyEquipment: 'onboarding record',
  updatePropertyAddress: 'typed address, sent with the version read',
  createDiagnosticCase: 'a draft case, no decision',
  recordIntakeAnswer: 'a draft answer, no decision',
  readEquipmentLabel: 'a suggestion for a form; it commits nothing (FIX-HO-023)',
  requestMediaUpload: 'upload step (FIX-HO-005 resumes it)',
  confirmMediaUpload: 'upload step (FIX-HO-005 resumes it)',
  abandonMediaUpload: 'upload step',
  joinWaitlist: 'a list entry, no money, scope or safety',
  leaveWaitlist: 'a list entry, no money, scope or safety',
  recordWarranty: 'the homeowner own record (FIX-HO-016)',
  correctWarranty: 'the homeowner own record (FIX-HO-016)',
  recordMaintenanceCompletion: 'the homeowner own record (FIX-HO-016)',
  correctMaintenanceRecord: 'the homeowner own record (FIX-HO-016)',
  markNotificationRead: 'a read marker',
  updateCommunicationPreference: 'a preference, confirmed in place',
  requestDataExport: 'a request the server records',
  issueExportDownloadLink: 'a short-lived link, never kept',
  // FIX-HO-014 Part 4: the homeowner's private feedback on completed work
  submitReview: 'feedback on completed work, sent once with its key; no money, scope or safety',
});
