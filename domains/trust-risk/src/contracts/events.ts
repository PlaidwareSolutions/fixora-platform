/**
 * @fixora/domain-trust-risk - domain event contract (`contracts/events.ts`, the "./events" entry).
 *
 * The canonical events Trust & Risk publishes in Wave 1 (FIX-RISK-004, decisions D1 to D5): their
 * identities and the TypeScript shape of their registered payloads. The machine-readable contracts
 * are `contracts/events/trust-risk/*.v1.schema.json`, registered in `contracts/events/registry.json`;
 * `@fixora/platform-events` validates a value against them, and these types never make a value
 * trustworthy by themselves. Every other event of `manifest.yaml` `publishes` stays `pending` until
 * the requirement that adds its entity registers it (FIX-RISK-006 registered RISK_FINDING_CREATED; FIX-RISK-010 registered
 * ELIGIBILITY_BLOCK_CREATED and ELIGIBILITY_BLOCK_CLEARED; FIX-RISK-007 registered INCIDENT_OPENED; FIX-RISK-008 registered COMPLAINT_OPENED and COMPLAINT_RESOLVED; FIX-RISK-009 registered CLAIM_OPENED, CLAIM_DECIDED and CLAIM_CLOSED).
 * Trust & Risk consumes SAFETY_ESCALATED from FIX-RISK-006 on and CREDENTIAL_EXPIRED from FIX-RISK-010 on; each consumer reads its
 * payload type from `@fixora/event-types`, never from the publisher's package.
 *
 * Types and constants only: no runtime dependency, no `Transaction`.
 */

/** The identity of a registered event: its catalog constant, type and payload version. */
export interface TrustRiskEventIdentity {
  readonly constant: string;
  readonly eventType: string;
  readonly version: number;
}

/** A version became `ACTIVE` for its effective window (ADR-0010 PE-16). */
export const POLICY_VERSION_ACTIVATED = Object.freeze({
  constant: 'POLICY_VERSION_ACTIVATED',
  eventType: 'fixora.trust_risk.policy_version_activated',
  version: 1,
} as const);

/** An `ACTIVE` version became `RETIRED`, by command or because its window closed (PE-12, PE-16). */
export const POLICY_VERSION_RETIRED = Object.freeze({
  constant: 'POLICY_VERSION_RETIRED',
  eventType: 'fixora.trust_risk.policy_version_retired',
  version: 1,
} as const);

/**
 * A finding was recorded (FIX-RISK-006 decision D-6; Trust & Risk specification section 9). One
 * event per new finding, appended in the transaction that stores it; a replay appends none.
 */
export const RISK_FINDING_CREATED = Object.freeze({
  constant: 'RISK_FINDING_CREATED',
  eventType: 'fixora.trust_risk.risk_finding_created',
  version: 1,
} as const);

/**
 * A block was recorded (FIX-RISK-010 decision D-7; Trust & Risk specification section 9). One event
 * per new block, appended in the transaction that stores it; a replay appends none.
 */
export const ELIGIBILITY_BLOCK_CREATED = Object.freeze({
  constant: 'ELIGIBILITY_BLOCK_CREATED',
  eventType: 'fixora.trust_risk.eligibility_block_created',
  version: 1,
} as const);

/** A block was cleared by a person (FIX-RISK-010 D-7); one event per clearing, none on a replay. */
export const ELIGIBILITY_BLOCK_CLEARED = Object.freeze({
  constant: 'ELIGIBILITY_BLOCK_CLEARED',
  eventType: 'fixora.trust_risk.eligibility_block_cleared',
  version: 1,
} as const);

/**
 * An incident was opened by a staff member (FIX-RISK-007 decision D-11; Trust & Risk specification
 * section 9; OD-W5-14). One event per new incident, appended in the transaction that stores it; a
 * replay appends none. Operations reads it for the case timeline and opens a staff case about the
 * incident (G-OPS-004-9); nothing else follows automatically.
 */
export const INCIDENT_OPENED = Object.freeze({
  constant: 'INCIDENT_OPENED',
  eventType: 'fixora.trust_risk.incident_opened',
  version: 1,
} as const);

/**
 * A complaint was opened by a staff member (FIX-RISK-008 decision D-14; Trust & Risk specification
 * section 9; OD-W6-15 placeholder). One event per new complaint, appended in the transaction that
 * stores it; a replay appends none. Operations opens a case for staff from it (G-OPS-004-8); nothing
 * follows for the technician, the contractor or a payout.
 */
export const COMPLAINT_OPENED = Object.freeze({
  constant: 'COMPLAINT_OPENED',
  eventType: 'fixora.trust_risk.complaint_opened',
  version: 1,
} as const);

/**
 * A complaint reached `RESOLVED` (FIX-RISK-008 decision D-14). One event per resolution, appended
 * in the transaction of the step; a replay appends none. No consumer exists.
 */
export const COMPLAINT_RESOLVED = Object.freeze({
  constant: 'COMPLAINT_RESOLVED',
  eventType: 'fixora.trust_risk.complaint_resolved',
  version: 1,
} as const);

/**
 * A staff member opened a claim (FIX-RISK-009 decision D-8; Trust & Risk specification section 9;
 * OD-W6-16 placeholder). One event per new claim, appended in the transaction that stores it; a
 * replay appends none. Commerce holds the work order's payout on it (FIX-COM-004).
 */
export const CLAIM_OPENED = Object.freeze({
  constant: 'CLAIM_OPENED',
  eventType: 'fixora.trust_risk.claim_opened',
  version: 1,
} as const);

/** A claim was decided by a person who did not open it (FIX-RISK-009 decisions D-3, D-5, D-8). */
export const CLAIM_DECIDED = Object.freeze({
  constant: 'CLAIM_DECIDED',
  eventType: 'fixora.trust_risk.claim_decided',
  version: 1,
} as const);

/**
 * A claim was closed (FIX-RISK-009 decision D-8); Commerce releases its hold. Published at version 2
 * since the withdrawal (founder round 31, OD-RISK-009-05 option A; withdrawal plan Part B): version
 * 1 plus a required `closed_reason` (`DECIDED` after remediation, `WITHDRAWN_IN_ERROR` for a claim
 * withdrawn as opened in error) with the two codes nullable. Version 1 stays registered so events
 * already delivered still validate, and is no longer published (`RETIRED_TRUST_RISK_EVENTS`);
 * Commerce reads both (Part A).
 */
export const CLAIM_CLOSED = Object.freeze({
  constant: 'CLAIM_CLOSED',
  eventType: 'fixora.trust_risk.claim_closed',
  version: 2,
} as const);

/** The versions registered but no longer published: `CLAIM_CLOSED` version 1 (withdrawal Part B). */
export const RETIRED_TRUST_RISK_EVENTS = Object.freeze([
  Object.freeze({
    constant: 'CLAIM_CLOSED',
    eventType: 'fixora.trust_risk.claim_closed',
    version: 1,
  } as const),
]);

/** The `producer` and registry owner of every Trust & Risk event. */
export const TRUST_RISK_PRODUCER = 'trust-risk';

/** The `aggregate_type` of both policy version events. */
export const POLICY_VERSION_AGGREGATE = 'PolicyVersion';

/**
 * The exact scope of a version: every geography level as a key, `null` when the level is absent
 * (Country ISO 3166-1 alpha-2, State ISO 3166-2, Market and Service Region identifiers).
 */
export interface PolicyVersionScopePayload {
  readonly country: string | null;
  readonly state: string | null;
  readonly market: string | null;
  readonly service_region: string | null;
  /** C-10: present only when the version is for one trade; absent: every trade. */
  readonly trade?: string;
}

/** The version at the same exact scope whose open window the activation closed. */
export interface ClosedPredecessorPayload {
  readonly policy_version_id: string;
  readonly policy_version: string;
  readonly effective_to: string;
}

/** The payload of `fixora.trust_risk.policy_version_activated` version 1. */
export interface PolicyVersionActivatedPayloadV1 {
  readonly policy_version_id: string;
  readonly policy_name: string;
  /** `v<n>`. */
  readonly policy_version: string;
  readonly scope: PolicyVersionScopePayload;
  /** RFC 3339; consumers read the window from here, never from the event's arrival time. */
  readonly effective_from: string;
  readonly effective_to: string | null;
  readonly closed_predecessor: ClosedPredecessorPayload | null;
}

/** How a version was retired: by `RetirePolicyVersion` from a person, or by the PE-16 job. */
export type PolicyVersionRetiredBy = 'command' | 'effective_window_closed';

/** The payload of `fixora.trust_risk.policy_version_retired` version 1. */
export interface PolicyVersionRetiredPayloadV1 {
  readonly policy_version_id: string;
  readonly policy_name: string;
  readonly policy_version: string;
  readonly scope: PolicyVersionScopePayload;
  readonly effective_from: string;
  readonly effective_to: string | null;
  readonly retired_by: PolicyVersionRetiredBy;
}

/** The `aggregate_type` of `RISK_FINDING_CREATED`. */
export const RISK_FINDING_AGGREGATE = 'RiskFinding';

/** The payload of `fixora.trust_risk.risk_finding_created` version 1 (FIX-RISK-006 D-6). */
export interface RiskFindingCreatedPayloadV1 {
  readonly risk_finding_id: string;
  /** The reference of the subject (for a safety escalation `diagnostic_case`), never its content. */
  readonly subject_type: string;
  readonly subject_id: string;
  readonly kind: 'SAFETY_ESCALATION';
  /** `unclassified` until the founder decides the scale (OD-W2-04). */
  readonly severity: string;
  readonly status: 'OPEN' | 'ACKNOWLEDGED' | 'CLOSED';
  /** The policy version that classified the finding; `null` when `unclassified`. */
  readonly policy_version_id: string | null;
  /** The event that made the finding, or `null` for a finding recorded by a person. */
  readonly source_event_id: string | null;
}

/** The `aggregate_type` of both eligibility block events. */
export const ELIGIBILITY_BLOCK_AGGREGATE = 'EligibilityBlock';

/** The payload of `fixora.trust_risk.eligibility_block_created` version 1 (FIX-RISK-010 D-7). */
export interface EligibilityBlockCreatedPayloadV1 {
  readonly eligibility_block_id: string;
  /** The reference of the blocked subject: a technician or a contractor of Marketplace Supply. */
  readonly subject_type: 'technician' | 'contractor';
  readonly subject_id: string;
  /** A member of the closed set of block reason codes; never free text. */
  readonly reason_code: 'CREDENTIAL_EXPIRED' | 'INSURANCE_EXPIRED' | 'MANUAL_STAFF_BLOCK';
  readonly status: 'ACTIVE';
  /** The credential id for a credential block, or `null`. */
  readonly cause_id: string | null;
  /** The event that made the block, or `null` for a block recorded by a person. */
  readonly source_event_id: string | null;
}

/** The payload of `fixora.trust_risk.eligibility_block_cleared` version 1 (FIX-RISK-010 D-7). */
export interface EligibilityBlockClearedPayloadV1 {
  readonly eligibility_block_id: string;
  readonly subject_type: 'technician' | 'contractor';
  readonly subject_id: string;
  readonly reason_code: 'CREDENTIAL_EXPIRED' | 'INSURANCE_EXPIRED' | 'MANUAL_STAFF_BLOCK';
  /** A member of the closed set of clear reason codes; never free text. */
  readonly clear_reason_code: 'CREDENTIAL_RENEWED' | 'ISSUED_IN_ERROR' | 'MANUAL_STAFF_CLEAR';
  readonly status: 'CLEARED';
  readonly cleared_at: string;
}

/** The `aggregate_type` of `INCIDENT_OPENED`. */
export const INCIDENT_AGGREGATE = 'Incident';

/** The payload of `fixora.trust_risk.incident_opened` version 1 (FIX-RISK-007 D-11). */
export interface IncidentOpenedPayloadV1 {
  readonly incident_id: string;
  /** Plain references to the Service Execution records the incident is about. */
  readonly work_order_id: string;
  readonly service_request_id: string;
  /** A member of the approved list of the policy version below: an upper-case token, never free text. */
  readonly reason_code: string;
  /** The `trust-risk.incident-reasons` version that listed the reason code. */
  readonly policy_version_id: string;
  readonly status: 'OPEN';
  /** RFC 3339: when the person states the incident occurred. */
  readonly incident_occurred_at: string;
}

/** The `aggregate_type` of `COMPLAINT_OPENED` and `COMPLAINT_RESOLVED`. */
export const COMPLAINT_AGGREGATE = 'Complaint';

/** The fields both complaint events carry (FIX-RISK-008 D-14). */
interface ComplaintPayloadV1 {
  readonly complaint_id: string;
  /** Plain references to the Service Execution records the complaint is about. */
  readonly work_order_id: string;
  readonly service_request_id: string;
  /** The job, the technician on it or the contractor on it; never a party id. */
  readonly subject_kind: 'WORK_ORDER' | 'TECHNICIAN' | 'CONTRACTOR';
  /** A member of the approved list of the policy version below: an upper-case token, never free text. */
  readonly category_code: string;
  /** The `trust-risk.complaint-categories` version that listed the category code. */
  readonly policy_version_id: string;
}

/** The payload of `fixora.trust_risk.complaint_opened` version 1 (FIX-RISK-008 D-14). */
export interface ComplaintOpenedPayloadV1 extends ComplaintPayloadV1 {
  readonly status: 'OPEN';
}

/** The payload of `fixora.trust_risk.complaint_resolved` version 1 (FIX-RISK-008 D-14). */
export interface ComplaintResolvedPayloadV1 extends ComplaintPayloadV1 {
  readonly status: 'RESOLVED';
}

/** The `aggregate_type` of the three claim events. */
export const CLAIM_AGGREGATE = 'Claim';

/** The payload of `fixora.trust_risk.claim_opened` version 1 (FIX-RISK-009 D-8). */
export interface ClaimOpenedPayloadV1 {
  readonly claim_id: string;
  /** Plain references to the Service Execution records the claim is about. */
  readonly work_order_id: string;
  readonly service_request_id: string;
  /** The incident of this domain the claim names, or `null`. */
  readonly incident_id: string | null;
  readonly status: 'OPEN';
}

/** The payload of `fixora.trust_risk.claim_decided` version 1 (FIX-RISK-009 D-8). */
export interface ClaimDecidedPayloadV1 {
  readonly claim_id: string;
  readonly work_order_id: string;
  readonly service_request_id: string;
  /** A member of the approved list of the policy version below: an upper-case token, never free text. */
  readonly outcome_code: string;
  /** The `trust-risk.claim-outcomes` version that listed the outcome code. */
  readonly policy_version_id: string;
  readonly status: 'DECISION';
}

/** The payload of `fixora.trust_risk.claim_closed` version 1 (FIX-RISK-009 D-8). */
export interface ClaimClosedPayloadV1 {
  readonly claim_id: string;
  readonly work_order_id: string;
  readonly service_request_id: string;
  readonly outcome_code: string;
  readonly policy_version_id: string;
  readonly status: 'CLOSED';
}

/**
 * The payload of `fixora.trust_risk.claim_closed` version 2 (OD-RISK-009-05 option A): a decided
 * close carries both codes, a withdrawal neither.
 */
export type ClaimClosedPayloadV2 =
  | {
      readonly claim_id: string;
      readonly work_order_id: string;
      readonly service_request_id: string;
      readonly outcome_code: string;
      readonly policy_version_id: string;
      readonly closed_reason: 'DECIDED';
      readonly status: 'CLOSED';
    }
  | {
      readonly claim_id: string;
      readonly work_order_id: string;
      readonly service_request_id: string;
      readonly outcome_code: null;
      readonly policy_version_id: null;
      readonly closed_reason: 'WITHDRAWN_IN_ERROR';
      readonly status: 'CLOSED';
    };
