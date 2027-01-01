/**
 * @fixora/event-types - TypeScript types for canonical event envelopes and registered events
 * (FIX-EVT-001). Browser-safe: types and one constant, no runtime behaviour. The machine-readable
 * contract is `contracts/events/envelope.v1.schema.json`; `@fixora/platform-events` validates a
 * value against it and returns an `EventEnvelope`. These types describe the wire shape only; they
 * never make a value trustworthy by themselves.
 */

import type { ConsentPayloadV1 } from './customer-identity.js';

/** The envelope version this package describes. */
export const EVENT_ENVELOPE_VERSION = 1;

/**
 * Who performed a recorded action (ADR-0012 R2): a person through their internal `identity` User id
 * (`user`), a registered system actor (`system`) or the registry's single anonymous entry
 * (`anonymous`). A role name is never an actor type (R6). Adding a value amends ADR-0012.
 */
export type ActorType = 'user' | 'system' | 'anonymous';

/** The lifecycle of an identity in the machine-readable registry (`contracts/events/registry.json`). */
export type EventRegistrationStatus = 'pending' | 'registered';

/** `metadata`: who produced the event and which registered schema its payload follows. */
export interface EventMetadata {
  /** The owning domain directory, for example `customer-identity`. */
  readonly producer: string;
  /** `<event_type>.v<event_version>`, for example `fixora.customer_identity.consent_granted.v1`. */
  readonly schema: string;
}

/**
 * The canonical envelope, version 1 (Canonical Event Catalog section 3; Day-4 architecture
 * section 13.1 for the flat actor fields). Fourteen fields, always present; `market_id` and
 * `causation_id` are `null` when the event has no market context or no known direct cause.
 */
export interface EventEnvelope<Payload extends object = Record<string, unknown>> {
  readonly event_id: string;
  /** `fixora.<domain_segment>.<fact>`. */
  readonly event_type: string;
  readonly event_version: number;
  readonly aggregate_type: string;
  readonly aggregate_id: string;
  /** RFC 3339 date-time with offset: when the fact happened. */
  readonly occurred_at: string;
  /** RFC 3339 date-time with offset: when the producer recorded it. */
  readonly recorded_at: string;
  /** ADR-0012 R2; `@fixora/platform-events` also checks `actor_id` against R3 to R5. */
  readonly actor_type: ActorType;
  readonly actor_id: string;
  readonly market_id: string | null;
  readonly correlation_id: string;
  readonly causation_id: string | null;
  readonly payload: Payload;
  readonly metadata: EventMetadata;
}

/**
 * The payload of `fixora.customer_identity.consent_granted` version 1, the first registered contract,
 * tightened by FIX-ID-004 (D4) to the five consent types.
 */
export type ConsentGrantedPayloadV1 = ConsentPayloadV1<'granted'>;

// FIX-ID-004 D3: the registered Customer & Identity payloads
export type {
  AccountStatusV1,
  CommunicationPreferenceChangedPayloadV1,
  ConsentPayloadV1,
  ConsentTypeV1,
  ConsentWithdrawnPayloadV1,
  HouseholdCreatedPayloadV1,
  HouseholdMemberInvitedPayloadV1,
  HouseholdMemberJoinedPayloadV1,
  HouseholdOwnerPromotedPayloadV1,
  OrganizationInvitationAcceptedPayloadV1,
  OrganizationInvitationCreatedPayloadV1,
  OrganizationMembershipEndedPayloadV1,
  OrganizationMembershipStartedPayloadV1,
  PropertyAccessPayloadV1,
  RoleAssignmentPayloadV1,
  TermsAcceptedPayloadV1,
  UserAccountPayloadV1,
  UserRegisteredPayloadV2,
  UserClosedPayloadV1,
  UserDeletionDuePayloadV1,
  AccountDeletionRequestedPayloadV1,
  AccountDeletionCancelledPayloadV1,
  AccountErasureRequestedPayloadV1,
  PrivacyExportRequestedPayloadV1,
  PrivacyExportReadyPayloadV1,
} from './customer-identity.js';

// FIX-HOME-004 D4: the seven registered Home Intelligence payloads
export type {
  EquipmentAddedPayloadV1,
  EquipmentIdentifiedPayloadV1,
  FactSourceTypeV1,
  FactStatusV1,
  FactSubjectV1,
  PropertyCreatedPayloadV1,
  PropertyFactDisputedPayloadV1,
  PropertyFactSupersededPayloadV1,
  PropertyFactConfirmedPayloadV1,
  PropertyStatusV1,
  PropertySystemAddedPayloadV1,
  PropertyUpdatedPayloadV1,
  // FIX-HOME-007: the waitlist deletion intent
  HomeWaitlistDeletionRequestedPayloadV1,
  WaitlistDeletionReasonV1,
  // FIX-HOME-009: the homeowner's warranty and maintenance records
  MaintenanceCompletedPayloadV1,
  WarrantyRecordedPayloadV1,
} from './home-intelligence.js';

// FIX-DIAG-004 D-7: the fourteen registered Diagnosis & AI payloads
export type {
  AiAnalysisCompletedPayloadV1,
  AiAnalysisStartedPayloadV1,
  DiagnosisCaseStatusV1,
  DiagnosisFailureReasonV1,
  DiagnosisFallbackReasonV1,
  DiagnosisOutcomeV1,
  DiagnosticCaseCreatedPayloadV1,
  DiagnosticCaseSafetyClosedPayloadV1,
  DiagnosticCaseSubmittedPayloadV1,
  DiagnosticResultReadyPayloadV1,
  EstimateCreatedPayloadV1,
  HumanReviewCompletedPayloadV1,
  HumanReviewRequestedPayloadV1,
  MediaProcessingCompletedPayloadV1,
  MediaUploadAuthorizedPayloadV1,
  MediaUploadedPayloadV1,
  MoreEvidenceRequestedPayloadV1,
  PreliminaryScopeCreatedPayloadV1,
  SafetyEscalatedPayloadV1,
  DiagnosisDeletionReasonV1,
  DiagnosisDeletionScopeV1,
  DiagnosisMediaDeletedPayloadV1,
  DiagnosisMediaDeletionRequestedPayloadV1,
  TrustRiskDeletionClearedPayloadV1,
  TrustRiskDeletionDecisionPayloadV1,
} from './diagnosis-ai.js';

// FIX-SUP-004 D-3: the fourteen registered Marketplace Supply payloads
export type {
  ContractorCreatedPayloadV1,
  CredentialExpiredPayloadV1,
  CredentialExpiringPayloadV1,
  CredentialRejectedPayloadV1,
  CredentialSubmittedPayloadV1,
  CredentialVerifiedPayloadV1,
  InsuranceRecordedPayloadV1,
  ServiceZoneChangedPayloadV1,
  SupplyCredentialKindV1,
  TechnicianActivatedPayloadV1,
  TechnicianApprovedPayloadV1,
  TechnicianAvailabilityChangedPayloadV1,
  TechnicianCreatedPayloadV1,
  TechnicianInvitedPayloadV1,
  TechnicianSuspendedPayloadV1,
} from './marketplace-supply.js';

// FIX-FUL-004 D-5: the fourteen registered Marketplace Fulfillment payloads
export type {
  AppointmentCancelledPayloadV1,
  AppointmentRescheduledPayloadV1,
  AppointmentScheduledPayloadV1,
  HomeownerQuestionAskedPayloadV1,
  JobAcceptedPayloadV1,
  JobDeclinedPayloadV1,
  JobOfferExpiredPayloadV1,
  JobOfferedPayloadV1,
  ManualDispatchRequiredPayloadV1,
  MatchCandidatesGeneratedPayloadV1,
  MatchingStartedPayloadV1,
  ServiceRequestClosedBeforeWorkPayloadV1,
  ServiceRequestedPayloadV1,
  TechnicianArrivedPayloadV1,
  TechnicianAssignedPayloadV1,
  TechnicianEnRoutePayloadV1,
} from './marketplace-fulfillment.js';

// FIX-SVC-004 (plan section 3): the fifteen registered Service Execution payloads
export type {
  CompletionEvidenceAttachedPayloadV1,
  CustomerSignedOffPayloadV1,
  PartInstalledPayloadV1,
  PartInstalledPayloadV2,
  ScopeChangeApprovedPayloadV1,
  ScopeChangeApprovedPayloadV2,
  ScopeChangeRejectedPayloadV1,
  ScopeChangeRequestedPayloadV1,
  ScopeConfirmedPayloadV1,
  ScopeConfirmedPayloadV2,
  ServiceOutcomeRecordedPayloadV1,
  TechnicianFindingRecordedPayloadV1,
  WorkCompletedPayloadV1,
  WorkOrderAcceptedPayloadV1,
  WorkOrderCancelledPayloadV1,
  WorkCompletedInEndedVisitPayloadV1,
  WorkStoppedUnfinishedPayloadV1,
  WorkOrderClosedPayloadV1,
  WorkOrderCreatedPayloadV1,
  WorkStartedPayloadV1,
  WorkTaskCompletedPayloadV1,
} from './service-execution.js';

// FIX-ENG-004 (plan section 3): the registered Engagement payloads (REVIEW_SUBMITTED: FIX-HO-014 Part 4)
export type {
  NotificationChannelV1,
  NotificationCreatedPayloadV1,
  NotificationDeliveredPayloadV1,
  NotificationDeliveredPayloadV2,
  NotificationFailedPayloadV1,
  NotificationFailedPayloadV2,
  NotificationMessageClassV2,
  NotificationSentPayloadV1,
  ReferralCreatedPayloadV1,
  ReviewRequestedPayloadV1,
  ReviewSubmittedPayloadV1,
  SuppressionCreatedPayloadV1,
} from './engagement.js';

// FIX-ECO-004 (plan section 3): the eight registered Ecosystem payloads
export type {
  ExposableEventKeyV1,
  ExternalCatalogSyncedPayloadV1,
  ExternalIdentifierMappedPayloadV1,
  IntegrationActivatedPayloadV1,
  IntegrationConfiguredPayloadV1,
  IntegrationDegradedPayloadV1,
  IntegrationDisabledPayloadV1,
  PartnerCreatedPayloadV1,
  WebhookDeliveryFailedPayloadV1,
} from './ecosystem.js';

// FIX-GROW-004 Part A (plan section 3): the six registered Growth payloads
export type {
  CampaignCreatedPayloadV1,
  CampaignRecipientEligiblePayloadV1,
  CampaignRecipientSuppressedPayloadV1,
  CampaignRunFailedPayloadV1,
  CampaignRunFailureCodeV1,
  CampaignRunStartedPayloadV1,
  CampaignScheduledPayloadV1,
  CampaignSendRequestedPayloadV1,
  CampaignSuppressionReasonV1,
  CampaignTypeV1,
} from './growth.js';
// FIX-INT-004: the registered Intelligence Platform payloads
export type {
  EvaluationStageV1,
  ModelEvaluationRecordedPayloadV1,
  ProjectionRebuiltPayloadV1,
} from './intelligence.js';
