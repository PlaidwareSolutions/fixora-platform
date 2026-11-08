/**
 * The registered Marketplace Supply payloads, version 1 (FIX-SUP-004, decisions D-1 to D-5). The
 * machine-readable contracts are `contracts/events/marketplace-supply/*.v1.schema.json`;
 * `@fixora/platform-events` validates a value against them, and these types never make a value
 * trustworthy by themselves. Payloads are facts, not rows (Canonical Event Catalog sections 10 and
 * 14): identifiers, closed statuses, versions, counts, caller-supplied pattern-checked codes and instants. Never a licence
 * number, a policy number, a carrier or legal name, an object key, a signed link or free text
 * (specification section 18).
 */

/** Data model: which detail record a credential has (`OTHER` has none). */
export type SupplyCredentialKindV1 = 'LICENSE' | 'INSURANCE' | 'OTHER';

export interface ContractorCreatedPayloadV1 {
  readonly contractor_id: string;
  readonly contractor_version: number;
}

export interface TechnicianInvitedPayloadV1 {
  readonly technician_id: string;
  readonly contractor_id: string;
  readonly status: 'INVITED';
  readonly technician_version: number;
}

export interface TechnicianCreatedPayloadV1 {
  readonly technician_id: string;
  readonly contractor_id: string;
  /** Customer & Identity id of the person who claimed the slot, by reference only. */
  readonly user_id: string;
  readonly status: 'PROFILE_STARTED';
  readonly technician_version: number;
}

/** What every credential event names: the credential, its holder, its kind and code, and its version. */
interface CredentialEventPayloadV1<Status extends string> {
  readonly credential_id: string;
  readonly contractor_id: string;
  /** `null` when the contractor itself holds the credential. */
  readonly technician_id: string | null;
  readonly kind: SupplyCredentialKindV1;
  /**
   * A caller-supplied credential code, checked only for its pattern (the vocabulary is OD-W3-02's
   * open question); Supply refuses one equal to the licence or policy number of the same request.
   * It could still carry personal data, so the events that hold it are CONFIDENTIAL.
   */
  readonly credential_code: string;
  readonly status: Status;
  readonly credential_version: number;
  readonly expires_at: string | null;
}

export type CredentialSubmittedPayloadV1 = CredentialEventPayloadV1<'SUBMITTED'>;
export type CredentialVerifiedPayloadV1 = CredentialEventPayloadV1<'VERIFIED'>;
export interface CredentialRejectedPayloadV1 extends CredentialEventPayloadV1<'REJECTED'> {
  readonly reason_code: string;
}
export type CredentialExpiringPayloadV1 = CredentialEventPayloadV1<'EXPIRING'>;
export type CredentialExpiredPayloadV1 = CredentialEventPayloadV1<'EXPIRED'>;

export interface InsuranceRecordedPayloadV1 {
  readonly credential_id: string;
  readonly contractor_id: string;
  readonly credential_code: string;
  readonly status: 'SUBMITTED';
  readonly credential_version: number;
  readonly effective_at: string;
  readonly expires_at: string | null;
}

interface TechnicianDecisionPayloadV1<Status extends string> {
  readonly technician_id: string;
  readonly contractor_id: string;
  readonly status: Status;
  readonly technician_version: number;
  /** The policy that allowed the move, when one did (the approval gate; the requirement set). */
  readonly policy_name: string | null;
  readonly policy_version: number | null;
}

export type TechnicianApprovedPayloadV1 = TechnicianDecisionPayloadV1<'APPROVED'>;
export type TechnicianActivatedPayloadV1 = TechnicianDecisionPayloadV1<'ACTIVE'>;

export interface TechnicianSuspendedPayloadV1 {
  readonly technician_id: string;
  readonly contractor_id: string;
  readonly previous_status: 'APPROVED' | 'ACTIVE';
  readonly status: 'SUSPENDED';
  readonly reason_code: string;
  readonly technician_version: number;
}

/** Supply intent only (invariant 5): the window count, never an assignment. */
export interface TechnicianAvailabilityChangedPayloadV1 {
  readonly technician_id: string;
  readonly contractor_id: string;
  readonly window_count: number;
  readonly technician_version: number;
}

export interface ServiceZoneChangedPayloadV1 {
  readonly contractor_id: string;
  /** `null` when the contractor's own zones changed. */
  readonly technician_id: string | null;
  readonly zone_count: number;
  readonly contractor_version: number;
}
