import type { ActorType } from '@fixora/event-types';

/**
 * The actor vocabulary of ADR-0012 (FIX-ID-001, decisions D12 and D13): who performed a recorded
 * action, as `platform.audit_events`, the event envelope and the outbox store it.
 *
 * - R2: `actor_type` is exactly one of `user`, `system`, `anonymous`.
 * - R3: `user` carries the internal `identity` User id, never a provider subject, e-mail or phone.
 * - R4: `system` carries the `actor_id` of a registry entry whose kind is not `anonymous`.
 * - R5: `anonymous` carries the registry's single `anonymous` entry, and nothing else.
 *
 * Pure and synchronous. The registry is `contracts/schemas/system-actors.json`; `SYSTEM_ACTORS` is
 * its frozen mirror, held equal to the file by `system-actors.contract.test.ts`, because neither
 * `recordAuditEvent` nor `outbox.append` has configuration to load a file from.
 */

/** ADR-0012 R2, in the order the ADR names them. */
export const ACTOR_TYPES: readonly ActorType[] = Object.freeze(['user', 'system', 'anonymous']);

/** The kinds of a registry entry (ADR-0012, "System-actor registry"). */
export const SYSTEM_ACTOR_KINDS = Object.freeze([
  'job',
  'consumer',
  'webhook',
  'automation',
  'anonymous',
] as const);

export type SystemActorKind = (typeof SYSTEM_ACTOR_KINDS)[number];

/** One registry entry, as `contracts/schemas/system-actors.schema.json` describes it. */
export interface SystemActorEntry {
  /** Lowercase kebab-case segments, dotted where needed; a consumer's key is its consumer name. */
  readonly key: string;
  /** A fixed lower-case UUID, never reused and never a User id. */
  readonly actor_id: string;
  readonly kind: SystemActorKind;
  /** The requirement (`FIX-ID-001`) or domain directory that added the entry. */
  readonly owner: string;
  /** The registry version that added the entry. */
  readonly since: number;
  readonly description: string;
}

export interface SystemActorRegistry {
  readonly version: number;
  readonly entries: readonly SystemActorEntry[];
}

/**
 * The mirror of `contracts/schemas/system-actors.json`. Append-only (R7): a requirement that adds a
 * system actor appends its entry to the file and here, in the same pull request, and raises
 * `version`; no entry is ever removed or changed.
 */
export const SYSTEM_ACTORS: SystemActorRegistry = Object.freeze({
  version: 58,
  entries: Object.freeze([
    Object.freeze({
      key: 'anonymous',
      actor_id: '3f11deb8-70c5-46aa-8167-64685a2bc44b',
      kind: 'anonymous',
      owner: 'FIX-ID-001',
      since: 1,
      description:
        'The single anonymous actor of ADR-0012 R5: the actor of a public unauthenticated write that its requirement explicitly approves. No Wave 1 requirement is known to need it.',
    }),
    Object.freeze({
      key: 'retention-expiry',
      actor_id: 'c4be69ce-95d0-43c4-a059-98de6da62645',
      kind: 'job',
      owner: 'FIX-DATA-007',
      since: 2,
      description:
        'The scheduled retention expiry job of fixora-worker (FIX-DATA-007, ADR-0012): the actor of every audit record the job writes and the only actor the expiry operations of the retention registry accept.',
    }),
    Object.freeze({
      key: 'trust-risk.policy-effective-date-activation',
      actor_id: 'caff172f-6edf-4e5a-a69b-8e718057795f',
      kind: 'job',
      owner: 'FIX-RISK-004',
      since: 3,
      description:
        'The scheduled PolicyEffectiveDateActivation job of fixora-worker (FIX-RISK-004, ADR-0010 PE-16, ADR-0012): retires ACTIVE policy versions whose effective window has closed through RetirePolicyVersion with the fixed reason EFFECTIVE_WINDOW_CLOSED; the only system actor RetirePolicyVersion accepts.',
    }),
    Object.freeze({
      key: 'customer-identity.property-created',
      actor_id: '1b7f3c9e-2d4a-4e8b-9f61-7a0c5d3e2b14',
      kind: 'consumer',
      owner: 'FIX-ID-004',
      since: 4,
      description:
        'The PROPERTY_CREATED consumer of fixora-worker (FIX-ID-004 D9; ADR-0011 P-a, ADR-0012 R4): grants the household named in the event access to the new property through GrantPropertyAccess, the only system actor that operation names.',
    }),
    Object.freeze({
      key: 'customer-identity.account-deleted',
      actor_id: '2c8a4d0f-3e5b-4f9c-8a72-8b1d6e4f3c25',
      kind: 'consumer',
      owner: 'FIX-ID-004',
      since: 4,
      description:
        "The USER_DELETION_DUE consumer of fixora-worker (FIX-ID-004 D11; ADR-0011 Account deletion, FD-14 statements 2 and 3): asks the Trust & Risk hold query and erases the user's personal data through EraseUserPersonalData, the only system actor that operation names.",
    }),
    Object.freeze({
      key: 'customer-identity.account-deletion-workflow',
      actor_id: '9e4b2d71-6c3a-4f85-8b0e-3d1a7c5f9e26',
      kind: 'job',
      owner: 'FIX-ID-004',
      since: 4,
      description:
        'The scheduled AccountDeletionWorkflow of fixora-worker (FIX-ID-004 D10; ADR-0011 Account deletion): publishes USER_DELETION_DUE for each user whose deletion is due; publishes nothing while OD-0011-2 is open.',
    }),
    Object.freeze({
      key: 'customer-identity.registration',
      actor_id: '5d2c7e14-9b3a-4f6e-8a1d-2c4b6e8f0a13',
      kind: 'automation',
      owner: 'FIX-ID-005',
      since: 5,
      description:
        'The automatic homeowner role assignment at registration (FIX-ID-005 D8; founder decision OD-ID-002-03 of 2026-11-03, ADR-0012 R8): the recorded actor of the identity.role_assignment.assign audit row RegisterUser writes for the new user, and the only system actor that assignment names.',
    }),
    Object.freeze({
      key: 'identity.email-verification',
      actor_id: '7a3e9c52-4d1b-4b86-9f30-6c2d8e1a5b47',
      kind: 'automation',
      owner: 'FIX-HO-001',
      since: 6,
      description:
        "The email-verification step of fixora-api (FIX-HO-001, ADR-0014 decision 4; OD-ID-002-02): when the authentication provider reports the signed-in person's email address verified, runs VerifyUser for a PENDING_VERIFICATION account; the only system actor VerifyUser names.",
    }),
    Object.freeze({
      key: 'diagnosis.ai-worker',
      actor_id: 'f81570c5-595c-45ae-b76a-b534dc923980',
      kind: 'job',
      owner: 'FIX-DIAG-002',
      since: 7,
      description:
        'The AI worker of fixora-ai-worker (FIX-DIAG-002, ADR-0012 R4): the actor of the worker-driven Diagnosis & AI commands StartMediaProcessing, StartAnalysis, RecordAIAnalysis, EscalateSafety, RequestHumanReview, PublishPreliminaryResult and CreateEstimateVersion, and the only system actor they accept.',
    }),
    Object.freeze({
      key: 'diagnosis.media-uploaded',
      actor_id: '6d7d72ab-efc2-4731-8c5c-c8601170c575',
      kind: 'consumer',
      owner: 'FIX-DIAG-006',
      since: 8,
      description:
        'The MEDIA_UPLOADED consumer of fixora-ai-worker (FIX-DIAG-006 D-12; ADR-0012 R4): admits a verified upload to media processing through BeginMediaProcessing (validates the stored row against the governed limits, moves the asset to PROCESSING or rejects it), the only system actor that command accepts.',
    }),
    Object.freeze({
      key: 'trust-risk.safety-escalated',
      actor_id: '3c9d5e17-4a6b-4c8d-9e2f-9a1b7c3d5e48',
      kind: 'consumer',
      owner: 'FIX-RISK-006',
      since: 9,
      description:
        'The SAFETY_ESCALATED consumer of fixora-worker (FIX-RISK-006 D-7, D-8; Trust & Risk specification section 10, ADR-0012 R4): records one risk finding per escalation through RecordRiskFinding, the only system actor that operation accepts.',
    }),
    Object.freeze({
      key: 'customer-identity.organization-invitation-expiry',
      actor_id: 'b6a41e0d-7c52-4d93-8e1f-2a5c9d7b3f64',
      kind: 'job',
      owner: 'FIX-ID-007',
      since: 10,
      description:
        'The scheduled ExpireOrganizationInvitations job of fixora-worker (FIX-ID-007, ADR-0012 R4): moves SENT organization invitations past their expiry to EXPIRED; it exists only once the invitation lifetime setting does (OD-W3-08).',
    }),
    Object.freeze({
      key: 'supply.credential-expiration-scan',
      actor_id: 'bb920083-3971-4c53-a211-613f47f5d035',
      kind: 'job',
      owner: 'FIX-SUP-004',
      since: 11,
      description:
        'The scheduled CredentialExpirationScan of fixora-worker (FIX-SUP-004 D-7, ADR-0012 R4): moves verified licence and other credentials to EXPIRING and, past their expiry, to EXPIRED through the Supply transition service; the actor of the audit rows and CREDENTIAL_EXPIRING and CREDENTIAL_EXPIRED events of those moves.',
    }),
    Object.freeze({
      key: 'supply.insurance-expiration-scan',
      actor_id: 'e539e621-364d-48b1-9d11-94789c6b25cd',
      kind: 'job',
      owner: 'FIX-SUP-004',
      since: 11,
      description:
        'The scheduled InsuranceExpirationScan of fixora-worker (FIX-SUP-004 D-7, ADR-0012 R4): the same moves for insurance credentials held by contractors; the actor of the audit rows and CREDENTIAL_EXPIRING and CREDENTIAL_EXPIRED events of those moves.',
    }),
    Object.freeze({
      key: 'trust-risk.credential-expired',
      actor_id: 'd4e8a2b6-5c1f-4a73-9b0d-6e2f8a4c1b97',
      kind: 'consumer',
      owner: 'FIX-RISK-010',
      since: 12,
      description:
        'The CREDENTIAL_EXPIRED consumer of fixora-worker (FIX-RISK-010 D-8, D-13; Trust & Risk specification section 10, ADR-0012 R4): creates one eligibility block per expired credential through CreateEligibilityBlock, the only system actor that operation accepts, and only for the two credential reason codes.',
    }),
    Object.freeze({
      key: 'trust-risk.compliance-requirements',
      actor_id: '7a2c9e41-3b58-4d06-8f17-c5e0a9b24d63',
      kind: 'automation',
      owner: 'FIX-RISK-013',
      since: 13,
      description:
        "The requirement-set read of Trust & Risk (FIX-RISK-013 D-5, D-7; Trust & Risk specification section 14, ADR-0012 R4): evaluates the technician compliance policy on behalf of Marketplace Supply's eligibility evaluation, in the API and in the worker alike, and is the only system actor EvaluatePolicy admits.",
    }),
    Object.freeze({
      key: 'fulfillment.matching-job',
      actor_id: 'd29b1ec4-540c-4101-8bdb-e0beb03b299d',
      kind: 'job',
      owner: 'FIX-FUL-002',
      since: 14,
      description:
        "The matching job of fixora-worker (FIX-FUL-002 Part A, ADR-0012 R4; the jobs themselves are FIX-FUL-004's): the actor of the system-driven Fulfillment commands StartMatching, GenerateMatchCandidates, OfferJob and EscalateManualDispatch, and of the policy evaluations they make; it is admitted by EvaluatePolicy (ADR-0011 S3) and accepted by no other command.",
    }),
    Object.freeze({
      key: 'diagnosis.user-deletion-due',
      actor_id: 'd1e39d59-4b80-4b7b-8669-4f0a7b28fdbc',
      kind: 'consumer',
      owner: 'FIX-DIAG-008',
      since: 15,
      description:
        "The Diagnosis consumer of USER_DELETION_DUE (FIX-DIAG-008, ADR-0017): records deletion intents for the user's personal media and personal data; the only actor RecordAccountDeletionIntents accepts.",
    }),
    Object.freeze({
      key: 'diagnosis.consent-withdrawn',
      actor_id: '71ecb3e9-01ae-420f-9cc4-784a21c1bcf5',
      kind: 'consumer',
      owner: 'FIX-DIAG-008',
      since: 15,
      description:
        'The Diagnosis consumer of CONSENT_WITHDRAWN (FIX-DIAG-008, OD-DIAG-004-01 default): records the block-new-use flag of a withdrawn media consent; deletes nothing.',
    }),
    Object.freeze({
      key: 'diagnosis.deletion-reopened',
      actor_id: '136c52c1-58be-4300-a60c-24cb56c68dbb',
      kind: 'consumer',
      owner: 'FIX-DIAG-008',
      since: 15,
      description:
        'The Diagnosis consumer of TRUST_RISK_DELETION_REOPENED (FIX-DIAG-008, ADR-0017): re-opens a vetoed intent with a fresh generation and publishes the intent again.',
    }),
    Object.freeze({
      key: 'diagnosis.hard-delete',
      actor_id: '20aae6cd-8203-451a-b61c-3013f730bf4f',
      kind: 'job',
      owner: 'FIX-DIAG-008',
      since: 15,
      description:
        'The Diagnosis hard-delete pass (FIX-DIAG-008, ADR-0017 phase 3): deletes cleared intents past their veto window; the only actor RunHardDeletePass accepts.',
    }),
    Object.freeze({
      key: 'trust-risk.deletion-requested',
      actor_id: '036bc34c-41fd-4ab1-859e-be8cff9b4e75',
      kind: 'consumer',
      owner: 'FIX-DIAG-008',
      since: 15,
      description:
        'The Trust & Risk consumer of DIAGNOSIS_MEDIA_DELETION_REQUESTED (FIX-DIAG-008, ADR-0017 phase 2): records a veto or a pending clearance in its own schema.',
    }),
    Object.freeze({
      key: 'trust-risk.deletion-sweep',
      actor_id: '6d3e5345-21b9-4ef5-a1b5-08f271b0211a',
      kind: 'job',
      owner: 'FIX-DIAG-008',
      since: 15,
      description:
        'The Trust & Risk deletion decision sweep (FIX-DIAG-008, ADR-0017): settles pending decisions at the end of their veto window with the authoritative hold check and re-opens vetoes whose hold was released.',
    }),
    Object.freeze({
      key: 'home-intelligence.account-deleted',
      actor_id: '244d69e8-d4ab-4809-a676-d53fcd2a8fce',
      kind: 'consumer',
      owner: 'FIX-HOME-007',
      since: 16,
      description:
        "The Home Intelligence consumer of USER_DELETION_DUE (FIX-HOME-007, ADR-0017): records a deletion intent for the user's waitlist entries; the only actor RecordWaitlistDeletionIntent accepts for an account deletion.",
    }),
    Object.freeze({
      key: 'home-intelligence.consent-withdrawn',
      actor_id: '012861ba-114c-4f32-9caa-fe24ef5bb56d',
      kind: 'consumer',
      owner: 'FIX-HOME-007',
      since: 16,
      description:
        "The Home Intelligence consumer of CONSENT_WITHDRAWN (FIX-HOME-007, ADR-0017): for the waitlist consent only, records a deletion intent for the user's waitlist entries; any other consent type changes nothing.",
    }),
    Object.freeze({
      key: 'home-intelligence.deletion-reopened',
      actor_id: '821094ef-98b2-4ad3-9297-7cc1e199454b',
      kind: 'consumer',
      owner: 'FIX-HOME-007',
      since: 16,
      description:
        'The Home Intelligence consumer of TRUST_RISK_DELETION_REOPENED (FIX-HOME-007, ADR-0017): re-opens a vetoed waitlist deletion intent with a fresh generation and publishes the intent again.',
    }),
    Object.freeze({
      key: 'home-intelligence.hard-delete',
      actor_id: '3f8ade7e-efbf-4a41-afe8-94408b120196',
      kind: 'job',
      owner: 'FIX-HOME-007',
      since: 16,
      description:
        'The Home Intelligence waitlist hard-delete pass (FIX-HOME-007, ADR-0017 phase 3): deletes the waitlist entries of cleared intents past their veto window; the only actor RunWaitlistHardDeletePass accepts.',
    }),
    Object.freeze({
      key: 'trust-risk.home-deletion-requested',
      actor_id: '63cc2bf8-6b87-4c2a-a346-38fcec4ed663',
      kind: 'consumer',
      owner: 'FIX-HOME-007',
      since: 16,
      description:
        'The Trust & Risk consumer of HOME_WAITLIST_DELETION_REQUESTED (FIX-HOME-007, ADR-0017 phase 2): records a veto or a pending clearance in its own schema, as for any deleting domain.',
    }),
    Object.freeze({
      key: 'fulfillment.offer-expiry-job',
      actor_id: '07a151da-f6b1-4a98-9358-31c51a014cb0',
      kind: 'job',
      owner: 'FIX-FUL-002',
      since: 17,
      description:
        "The offer-expiry job of fixora-worker (FIX-FUL-002 Part B, ADR-0012 R4; the job itself is FIX-FUL-004's): the only system actor ExpireJobOffer accepts, closing an offer whose expiry time has passed; it evaluates no policy, bumps the request's version as the claim and appends one dispatch attempt, and writes no other aggregate.",
    }),
    Object.freeze({
      key: 'customer-identity.deletion-due',
      actor_id: 'aaa3c48e-8396-4335-9f22-e62dd12af235',
      kind: 'consumer',
      owner: 'FIX-ID-006',
      since: 18,
      description:
        'The Customer & Identity consumer of USER_DELETION_DUE (FIX-ID-006 Part B, ADR-0017 phase 1): records an erasure intent for a user whose deletion request is due; replaces the retired hold-port consumer.',
    }),
    Object.freeze({
      key: 'customer-identity.deletion-reopened',
      actor_id: 'f55ca9c5-c2d7-4f7b-a84e-1bbb0a027beb',
      kind: 'consumer',
      owner: 'FIX-ID-006',
      since: 18,
      description:
        'The Customer & Identity consumer of TRUST_RISK_DELETION_REOPENED (FIX-ID-006 Part B, ADR-0017): re-opens a vetoed erasure intent with a fresh generation, releases the held request and publishes the intent again.',
    }),
    Object.freeze({
      key: 'customer-identity.hard-delete',
      actor_id: '39909abf-0f13-4a09-98df-1e22830c33b1',
      kind: 'job',
      owner: 'FIX-ID-006',
      since: 18,
      description:
        'The Customer & Identity erasure pass (FIX-ID-006 Part B, ADR-0017 phase 3): erases the personal data of users whose intent is cleared and past its veto window; the only actor EraseUserPersonalData accepts.',
    }),
    Object.freeze({
      key: 'trust-risk.identity-deletion-requested',
      actor_id: '7a487d62-6a81-4df6-bc9c-567c9bebe132',
      kind: 'consumer',
      owner: 'FIX-ID-006',
      since: 18,
      description:
        'The Trust & Risk consumer of ACCOUNT_ERASURE_REQUESTED (FIX-ID-006 Part B, ADR-0017 phase 2): records a veto or a pending clearance in its own schema, as for any deleting domain.',
    }),
    Object.freeze({
      key: 'fulfillment.technician-suspended',
      actor_id: '3f43f26a-94dd-45cd-b6a0-4eb0f00502fd',
      kind: 'consumer',
      owner: 'FIX-FUL-004',
      since: 19,
      description:
        "The Fulfillment consumer of TECHNICIAN_SUSPENDED (FIX-FUL-004, ADR-0012 R4): withdraws the technician's open admissions and offers and records a decision on each request already assigned to them for a person to see (decisions D-8, D-9); writes only fulfillment rows. One of the three consumer actors WithdrawAdmission accepts.",
    }),
    Object.freeze({
      key: 'fulfillment.eligibility-block-created',
      actor_id: 'fb41eb56-136a-494b-8a6d-efd05fcf9ae9',
      kind: 'consumer',
      owner: 'FIX-FUL-004',
      since: 19,
      description:
        "The Fulfillment consumer of ELIGIBILITY_BLOCK_CREATED (FIX-FUL-004, ADR-0012 R4): for a technician-subject block, withdraws the technician's open admissions and offers and records a decision on each request already assigned to them; a contractor-subject block is skipped (decision D-8); writes only fulfillment rows. One of the three consumer actors WithdrawAdmission accepts.",
    }),
    Object.freeze({
      key: 'fulfillment.technician-availability-changed',
      actor_id: '22bd748b-6b42-45f2-891b-6b4d459b5550',
      kind: 'consumer',
      owner: 'FIX-FUL-004',
      since: 19,
      description:
        "The Fulfillment consumer of TECHNICIAN_AVAILABILITY_CHANGED (FIX-FUL-004, ADR-0012 R4): withdraws the technician's open admissions and offers only when no availability window is left; a changed non-empty availability changes nothing here (decision D-8); writes only fulfillment rows. One of the three consumer actors WithdrawAdmission accepts.",
    }),
    Object.freeze({
      key: 'fulfillment.diagnostic-result-ready',
      actor_id: '3d5a449f-718a-41cb-957a-cddc62b2f9f9',
      kind: 'consumer',
      owner: 'FIX-FUL-004',
      since: 19,
      description:
        'The Fulfillment consumer of DIAGNOSTIC_RESULT_READY (FIX-FUL-004, ADR-0012 R4): records one decision on each open request of the diagnostic case and changes nothing else (decision D-8); writes only fulfillment rows. It withdraws nothing and is not accepted by WithdrawAdmission.',
    }),
    Object.freeze({
      key: 'customer-identity.privacy-export-assembly',
      actor_id: '1f092a8f-be08-4e8a-805c-45f47fb856cf',
      kind: 'job',
      owner: 'FIX-ID-006',
      since: 20,
      description:
        "The Customer & Identity privacy-export preparation job (FIX-ID-006 Part C): writes Identity's own export section, assembles the bundle only when every section exists, marks the export ready or failed.",
    }),
    Object.freeze({
      key: 'customer-identity.export-cleanup',
      actor_id: 'fd7ddb55-34fa-4e96-adfd-4584fcdb4c6d',
      kind: 'job',
      owner: 'FIX-ID-006',
      since: 20,
      description:
        "The Customer & Identity export object cleanup pass (FIX-ID-006 Part C): deletes the section and bundle objects of expired or failed exports through the store's confirmed delete.",
    }),
    Object.freeze({
      key: 'home-intelligence.privacy-export',
      actor_id: '0b4969b5-9a35-4c9e-a2c8-13a2fab57ec9',
      kind: 'consumer',
      owner: 'FIX-ID-006',
      since: 20,
      description:
        "The Home Intelligence consumer of PRIVACY_EXPORT_REQUESTED (FIX-ID-006 Part C): writes the requester's own Home Intelligence export section as a private object.",
    }),
    Object.freeze({
      key: 'diagnosis-ai.privacy-export',
      actor_id: '1adae25b-51db-4929-809f-a99a1f34a157',
      kind: 'consumer',
      owner: 'FIX-ID-006',
      since: 20,
      description:
        "The Diagnosis & AI consumer of PRIVACY_EXPORT_REQUESTED (FIX-ID-006 Part C): writes the requester's own diagnosis export section (cases and a media list, no media bytes) as a private object.",
    }),
    Object.freeze({
      key: 'service-execution.technician-assigned',
      actor_id: '038e5da8-b608-4d7d-8937-33b9ca2161d7',
      kind: 'consumer',
      owner: 'FIX-SVC-004',
      since: 21,
      description:
        'The Service Execution consumer of TECHNICIAN_ASSIGNED (FIX-SVC-004 D-7, ADR-0012 R4): runs CreateWorkOrder for the assignment, the one system actor that command accepts; a refusal that needs a person is acknowledged and recorded as an audit row; writes only service rows, its audit rows and the outbox events of the commands it runs.',
    }),
    Object.freeze({
      key: 'service-execution.technician-arrived',
      actor_id: 'd477988d-63ee-4343-a33e-843cfdcab834',
      kind: 'consumer',
      owner: 'FIX-SVC-004',
      since: 21,
      description:
        'The Service Execution consumer of TECHNICIAN_ARRIVED (FIX-SVC-004 D-8, ADR-0012 R4): applies the visit moves still due for the work order from the live appointment read through the Fulfillment port; writes only service rows, its audit rows and the outbox events of the moves it applies.',
    }),
    Object.freeze({
      key: 'fulfillment.work-completed',
      actor_id: 'ab6a7c45-b3ce-419c-805c-80283232c64b',
      kind: 'consumer',
      owner: 'FIX-SVC-004',
      since: 21,
      description:
        "The Marketplace Fulfillment consumer of WORK_COMPLETED (FIX-SVC-004 D-10, OD-W5-11 option A, ADR-0012 R4): ends the work order's live assignment with the end reason WORK_COMPLETED, so the technician's access to customer data ends with the work; writes only fulfillment rows (the end publishes no event).",
    }),
    Object.freeze({
      key: 'engagement.diagnostic-result-ready',
      actor_id: '49117bcd-7310-4cd6-a5ba-3e89169d49b6',
      kind: 'consumer',
      owner: 'FIX-ENG-004',
      since: 22,
      description:
        "The Engagement consumer of DIAGNOSTIC_RESULT_READY (FIX-ENG-004 plan section 4, ADR-0012 R4): creates and queues one DIAGNOSTIC_RESULT_READY in-app notice for the record's own person, only when Customer & Identity says that person can read in-app notices; writes only engagement rows, its audit rows and the outbox events of the commands it runs.",
    }),
    Object.freeze({
      key: 'engagement.technician-assigned',
      actor_id: '423e0bd0-a35d-4883-9d62-56baca07ab76',
      kind: 'consumer',
      owner: 'FIX-ENG-004',
      since: 22,
      description:
        "The Engagement consumer of TECHNICIAN_ASSIGNED (FIX-ENG-004 plan section 4, ADR-0012 R4): creates and queues one TECHNICIAN_ASSIGNED in-app notice for the record's own person, only when Customer & Identity says that person can read in-app notices; writes only engagement rows, its audit rows and the outbox events of the commands it runs.",
    }),
    Object.freeze({
      key: 'engagement.appointment-scheduled',
      actor_id: '7589f951-2de5-45e4-898b-04611bd38f1d',
      kind: 'consumer',
      owner: 'FIX-ENG-004',
      since: 22,
      description:
        "The Engagement consumer of APPOINTMENT_SCHEDULED (FIX-ENG-004 plan section 4, ADR-0012 R4): creates and queues one APPOINTMENT_SCHEDULED in-app notice for the record's own person, only when Customer & Identity says that person can read in-app notices; writes only engagement rows, its audit rows and the outbox events of the commands it runs.",
    }),
    Object.freeze({
      key: 'engagement.scope-change-requested',
      actor_id: 'b21f1649-d34d-4e16-9193-7911f6b5bb4c',
      kind: 'consumer',
      owner: 'FIX-ENG-004',
      since: 22,
      description:
        "The Engagement consumer of SCOPE_CHANGE_REQUESTED (FIX-ENG-004 plan section 4, ADR-0012 R4): creates and queues one SCOPE_CHANGE_REQUESTED in-app notice for the record's own person, only when Customer & Identity says that person can read in-app notices; writes only engagement rows, its audit rows and the outbox events of the commands it runs.",
    }),
    Object.freeze({
      key: 'engagement.work-completed',
      actor_id: 'e88a9fc0-3f20-4424-8933-2d47e5815c58',
      kind: 'consumer',
      owner: 'FIX-ENG-004',
      since: 22,
      description:
        "The Engagement consumer of WORK_COMPLETED (FIX-ENG-004 plan section 4, ADR-0012 R4): creates and queues one WORK_COMPLETED in-app notice for the record's own person, only when Customer & Identity says that person can read in-app notices; writes only engagement rows, its audit rows and the outbox events of the commands it runs.",
    }),
    Object.freeze({
      key: 'engagement.privacy-export-ready',
      actor_id: 'da5da9f5-792f-4b14-96cb-2b67c14e7443',
      kind: 'consumer',
      owner: 'FIX-ENG-004',
      since: 22,
      description:
        "The Engagement consumer of PRIVACY_EXPORT_READY (FIX-ENG-004 plan section 4, ADR-0012 R4): creates and queues one PRIVACY_EXPORT_READY in-app notice for the record's own person, only when Customer & Identity says that person can read in-app notices; writes only engagement rows, its audit rows and the outbox events of the commands it runs.",
    }),
    Object.freeze({
      key: 'engagement.preference-changed',
      actor_id: '1c5dd65b-27db-409f-9510-0e6e8e171bcb',
      kind: 'consumer',
      owner: 'FIX-ENG-004',
      since: 22,
      description:
        'The Engagement consumer of COMMUNICATION_PREFERENCE_CHANGED (FIX-ENG-004 plan section 4, ADR-0012 R4): projects the preference when it is strictly newer; the projection never decides a send (invariant 1); writes only engagement.preference_projections.',
    }),
    Object.freeze({
      key: 'engagement.privacy-export',
      actor_id: 'ba26a47d-6d33-4e08-8385-f75b7d238aa5',
      kind: 'consumer',
      owner: 'FIX-ENG-004',
      since: 22,
      description:
        "The Engagement consumer of PRIVACY_EXPORT_REQUESTED (FIX-ENG-004 D-11, FIX-ID-006 Part C, OD-ENG-001-02 option A): writes the requester's own engagement section as a private export object; reads only engagement rows; writes its audit row.",
    }),
    Object.freeze({
      key: 'engagement.deletion-due',
      actor_id: '66cc00bc-8153-42d5-a879-9a5d111f06ab',
      kind: 'consumer',
      owner: 'FIX-ENG-004',
      since: 22,
      description:
        'The Engagement consumer of USER_DELETION_DUE (FIX-ENG-004 D-12, ADR-0017 phase 1): records the Engagement erasure intent of the user; touches no data.',
    }),
    Object.freeze({
      key: 'engagement.erasure-requested',
      actor_id: 'b35ca195-a3d4-4fb4-b1ca-eb3bb96f0314',
      kind: 'consumer',
      owner: 'FIX-ENG-004',
      since: 22,
      description:
        "The Engagement consumer of ACCOUNT_ERASURE_REQUESTED (FIX-ENG-004 D-12, ADR-0017): links the Engagement erasure intent to the account's intent and generation, re-opening a vetoed one on a new generation; touches no data.",
    }),
    Object.freeze({
      key: 'engagement.deletion-cleared',
      actor_id: '546fd9a6-fb86-427b-a4cd-45e6ab676df7',
      kind: 'consumer',
      owner: 'FIX-ENG-004',
      since: 22,
      description:
        "The Engagement consumer of TRUST_RISK_DELETION_CLEARED (FIX-ENG-004 D-12, ADR-0017 phase 2): stores the clearance and window end of the account intent it follows; another domain's decision is skipped.",
    }),
    Object.freeze({
      key: 'engagement.deletion-vetoed',
      actor_id: '710979b3-911a-4b98-b5de-7cc3d3b6d3a3',
      kind: 'consumer',
      owner: 'FIX-ENG-004',
      since: 22,
      description:
        "The Engagement consumer of TRUST_RISK_DELETION_VETOED (FIX-ENG-004 D-12, ADR-0017 phase 2): stores the veto of the account intent it follows, freezing the Engagement intent; another domain's decision is skipped.",
    }),
    Object.freeze({
      key: 'engagement.send-notification',
      actor_id: '5a2022a0-9407-4572-8b36-c21067f4b70b',
      kind: 'job',
      owner: 'FIX-ENG-004',
      since: 22,
      description:
        'The scheduled SendNotification job of fixora-worker (FIX-ENG-004 D-8, D-9): runs the first in-app send of queued notices that were never withheld, and records each stale SENT notice once for a person; never retries a withheld notice.',
    }),
    Object.freeze({
      key: 'engagement.retry-delivery',
      actor_id: 'c940df5c-1b20-4225-9044-5b4a1e08c5ff',
      kind: 'job',
      owner: 'FIX-ENG-004',
      since: 22,
      description:
        'The scheduled RetryDelivery job of fixora-worker (FIX-ENG-004 D-10): decides retry or final failure for FAILED notices under the engineering retry configuration, and resends or abandons RETRYING ones after the recheck; every final failure is escalated.',
    }),
    Object.freeze({
      key: 'engagement.erasure-hard-delete',
      actor_id: '8ccb1447-39fa-43f7-b653-016293ae22c0',
      kind: 'job',
      owner: 'FIX-ENG-004',
      since: 22,
      description:
        "The Engagement erasure pass (FIX-ENG-004 D-12, ADR-0017 phase 3): for a cleared intent past its window, deletes the user's notifications, attempts, preference projections and review requests and marks the intent DELETED; suppressions and audit rows are kept.",
    }),
    Object.freeze({
      key: 'home-intelligence.service-requested',
      actor_id: 'c69f2ba5-d2c7-441b-b87c-f482418dc523',
      kind: 'consumer',
      owner: 'FIX-HOME-008',
      since: 23,
      description:
        'The Home Intelligence consumer of SERVICE_REQUESTED (FIX-HOME-008 D-1): records the property of a Fulfillment service request (ids and the request instant only) in home.service_request_links; the recording mechanism stored on each row it writes.',
    }),
    Object.freeze({
      key: 'home-intelligence.work-completed',
      actor_id: 'b659351c-8d66-4f91-b8e9-6018e5c6d23c',
      kind: 'consumer',
      owner: 'FIX-HOME-008',
      since: 23,
      description:
        'The Home Intelligence consumer of WORK_COMPLETED (FIX-HOME-008 D-2): records the completed work order of the house in home.service_history_entries (ids and the completion instant only); the recording mechanism stored on each row it writes.',
    }),
    Object.freeze({
      key: 'home-intelligence.technician-finding-recorded',
      actor_id: '6780e722-ded5-4007-a04a-eadd7c4341d7',
      kind: 'consumer',
      owner: 'FIX-HOME-008',
      since: 23,
      description:
        'The Home Intelligence consumer of TECHNICIAN_FINDING_RECORDED (FIX-HOME-008 D-2): records a reference to the technician finding in home.service_history_findings, never its text; the recording mechanism stored on each row it writes.',
    }),
    Object.freeze({
      key: 'home-intelligence.part-installed',
      actor_id: '66be3192-31ff-45ad-b0cd-6f1d13fcf671',
      kind: 'consumer',
      owner: 'FIX-HOME-008',
      since: 23,
      description:
        'The Home Intelligence consumer of PART_INSTALLED (FIX-HOME-008 D-2): records the installed part (quantity and instants, no description, make, model or serial) in home.installed_part_projections; the recording mechanism stored on each row it writes.',
    }),
    Object.freeze({
      key: 'home-intelligence.service-outcome-recorded',
      actor_id: '9864d43b-d328-4b5c-9422-14fc9036f50c',
      kind: 'consumer',
      owner: 'FIX-HOME-008',
      since: 23,
      description:
        'The Home Intelligence consumer of SERVICE_OUTCOME_RECORDED (FIX-HOME-008 D-2): records the outcome code and its instant in home.service_history_outcomes, never the summary; the recording mechanism stored on each row it writes.',
    }),
    Object.freeze({
      key: 'commerce.provider-answer',
      actor_id: 'b2a30da1-30d7-4ba0-bdf2-5978b6237203',
      kind: 'automation',
      owner: 'FIX-COM-004',
      since: 24,
      description:
        "The application of a payment provider's answer to Fixora's own call after the Commerce command committed (FIX-COM-004 D-5, D-6; ADR-0019 PC-4): the route's after-commit step or a replayed key's advance. The actor of the payment.provider-answer.apply audit row and of the Commerce events and reconciliation items that application writes; a person's confirmation is that person's instead.",
    }),
    Object.freeze({
      key: 'commerce.reconcile-payments',
      actor_id: '545aee46-ff7c-4c74-a099-7baae7cb717f',
      kind: 'job',
      owner: 'FIX-COM-004',
      since: 24,
      description:
        "The ReconcilePayments job of fixora-worker (FIX-COM-004 D-7; G-COM-002-4; FIX-COM-002 Part 9; G-COM-004-11): advances unresolved provider-call intents from Fixora's own call record, never calling the provider, and evaluates the payouts that wait. The actor of the answers it applies, the payouts it holds, the items it opens, and its question to Trust & Risk for the payout release rule, the only policy it may evaluate. It never releases a payout.",
    }),
    Object.freeze({
      key: 'commerce.claim-opened',
      actor_id: 'fcffa3f3-6dab-457f-91f8-f34c1fb5a584',
      kind: 'consumer',
      owner: 'FIX-COM-004',
      since: 24,
      description:
        'The Commerce consumer of CLAIM_OPENED (FIX-COM-004 D-9; OD-W6-16 placeholder): records the payout hold the claim places on its work order in commerce.payout_claim_holds and audits it (payout.claim-hold.place).',
    }),
    Object.freeze({
      key: 'commerce.claim-closed',
      actor_id: '3b0d48cd-371c-4d4f-8d3e-b439a3cd6460',
      kind: 'consumer',
      owner: 'FIX-COM-004',
      since: 24,
      description:
        "The Commerce consumer of CLAIM_CLOSED (FIX-COM-004 D-9): releases exactly that claim's payout hold in commerce.payout_claim_holds, never another, and audits it (payout.claim-hold.release).",
    }),
    // FIX-SVC-008 D-15: version 25 (re-derived at merge: #479 takes 24)
    Object.freeze({
      key: 'home-intelligence.part-installed-equipment-facts',
      actor_id: 'b0d8aef3-93b4-4787-adae-950dac79bb4a',
      kind: 'consumer',
      owner: 'FIX-SVC-008',
      since: 25,
      description:
        "The Home Intelligence consumer of PART_INSTALLED v1 and v2 (FIX-SVC-008 D-6; OD-W7-22 A): records a fitted part's make, model and serial as technician-confirmed equipment facts (the technician is their actor); the recording mechanism, actor of its ledger and audit rows.",
    }),
    // FIX-ENG-006: version 26 (renumbered at the batch merge: FIX-SVC-008 takes 25)
    Object.freeze({
      key: 'engagement.email-delivery-webhook',
      actor_id: 'c2ef8874-2671-4e43-8367-170987711b23',
      kind: 'webhook',
      owner: 'FIX-ENG-006',
      since: 26,
      description:
        "The Engagement handler of the email provider's delivery webhook (FIX-ENG-006 plan D-8, D-11; ProcessProviderDeliveryWebhook): in the receipt's transaction, records an open email attempt's DELIVERED or FAILED_PERMANENT outcome once and suppresses the recipient on EMAIL after a bounce or complaint; composed only when the email channel is switched on.",
    }),
    // FIX-COM-004 Part 2: version 27 (after FIX-SVC-008 25 and FIX-ENG-006 26)
    Object.freeze({
      key: 'commerce.provider-webhook',
      actor_id: '8df1bfeb-6803-4bd5-b804-c3dcf081067a',
      kind: 'automation',
      owner: 'FIX-COM-004',
      since: 27,
      description:
        "The Commerce recorder of verified payment webhooks, ProcessProviderWebhook (FIX-COM-004 Part 2, plan P2-D4, P2-D7; ADR-0019 PC-7): records the provider event and the fact Commerce keeps with it in the webhook receipt's transaction and applies a joined fact through the Commerce operations; the actor of the payment.provider-answer.apply audit row, the Commerce events and the reconciliation items that recorder writes.",
    }),
    // G-SVC-DEL-1 (founder round 31): version 28 (Operations' held report takes 29)
    Object.freeze({
      key: 'service-execution.erasure-held-report',
      actor_id: 'f08b5e90-3eff-4434-937c-c0fa97293ef4',
      kind: 'consumer',
      owner: 'service-execution',
      since: 28,
      description:
        'The Service Execution participant in the account-deletion run (G-SVC-DEL-1, founder round 31; ADR-0017): on ACCOUNT_ERASURE_REQUESTED writes one audit row account-erasure.held that reports every Service Execution table held under its retention class from the registry (or expiring under an active one); erases nothing, writes and reads no service row, publishes no event.',
    }),
    // G-OPS-001-1 (reporting half): version 29 (version 28 is G-SVC-DEL-1's, the lead orders them at the train)
    Object.freeze({
      key: 'operations.erasure-held-report',
      actor_id: '83821baa-82e7-45ac-a927-6eed02a7b5c9',
      kind: 'consumer',
      owner: 'FIX-OPS-001',
      since: 29,
      description:
        'The Operations held report of the ADR-0017 account-deletion run (G-OPS-001-1, reporting half; founder round 31): the consumer of ACCOUNT_ERASURE_REQUESTED v1 that writes, once per account intent and generation, one account-erasure.held audit row naming every operations table as held under its retention class; it reads and writes no operations row and erases nothing.',
    }),
    // G-SUP-DEL-1 (reporting half): version 30 (reserved by the lead; after G-SVC-DEL-1 28 and G-OPS-001-1 29)
    Object.freeze({
      key: 'marketplace-supply.erasure-held-report',
      actor_id: '72f91f3e-6661-4f91-9a0c-cfdcd16a0db2',
      kind: 'consumer',
      owner: 'marketplace-supply',
      since: 30,
      description:
        'The Marketplace Supply held report of the ADR-0017 account-deletion run (G-SUP-DEL-1, reporting half): the consumer of ACCOUNT_ERASURE_REQUESTED v1 that writes, once per account intent and generation, one account-erasure.held audit row naming every supply table as held under its retention class from the registry (or expiring under an active one); it reads and writes no supply row, publishes no event and erases nothing.',
    }),
    // G-FUL-DEL-1 (reporting half): version 31 (Marketplace Supply's held report takes 30)
    Object.freeze({
      key: 'marketplace-fulfillment.erasure-held-report',
      actor_id: '677d2e49-93e0-43e8-8f4f-5da6971c6f8f',
      kind: 'consumer',
      owner: 'marketplace-fulfillment',
      since: 31,
      description:
        'The Marketplace Fulfillment participant in the account-deletion run (G-FUL-DEL-1, reporting half; ADR-0017): on ACCOUNT_ERASURE_REQUESTED writes one audit row account-erasure.held that reports every Marketplace Fulfillment table as held or expiring under its retention class from the registry; erases nothing, writes and reads no fulfillment row, publishes no event.',
    }),
    // G-COM-DEL-1 (reporting half): version 32 (after Supply 30 and Fulfillment 31)
    Object.freeze({
      key: 'commerce.erasure-held-report',
      actor_id: '03482629-6d7e-42ec-89ec-45a649fae11e',
      kind: 'consumer',
      owner: 'commerce',
      since: 32,
      description:
        'The Commerce held report of the ADR-0017 account-deletion run (G-COM-DEL-1, reporting half): the consumer of ACCOUNT_ERASURE_REQUESTED v1 that writes, once per account intent and generation, one account-erasure.held audit row naming every commerce table held under its retention class as the registry states it; it reads and writes no commerce row, publishes no event and erases nothing.',
    }),
    // G-ECO-DEL-1 (reporting half): version 33 (30 and 31 are session B's, 32 session A's Commerce
    // report; the lead orders them at the train)
    Object.freeze({
      key: 'ecosystem.erasure-held-report',
      actor_id: '980b70fd-d8a7-4766-897f-4d6cf36f19e0',
      kind: 'consumer',
      owner: 'ecosystem',
      since: 33,
      description:
        'The Ecosystem held report of the ADR-0017 account-deletion run (G-ECO-DEL-1, reporting half): the consumer of ACCOUNT_ERASURE_REQUESTED v1 that writes, once per account intent and generation, one account-erasure.held audit row naming every ecosystem table as held under its retention class; it reads and writes no ecosystem row and erases nothing.',
    }),
    // FIX-OPS-004 Part A1 (plan D-10): version 34, the five Operations case intake consumers (the
    // lead confirms the number with session A before merge)
    Object.freeze({
      key: 'operations.manual-dispatch-required',
      actor_id: '55516068-116c-4b6b-a4ec-e2bdf4039abe',
      kind: 'consumer',
      owner: 'operations',
      since: 34,
      description:
        "The Operations case intake of MANUAL_DISPATCH_REQUIRED v1 (Marketplace Fulfillment) (FIX-OPS-004 Part A1, plan D-2, D-10; OD-W8-14 A): opens a DISPATCH case about the service request in its kind's queue, or links the signal to the working case of that kind about that subject; the actor of the case, its signal record, its audit row and its OPS_CASE_CREATED. It assigns no person and reads no other schema.",
    }),
    Object.freeze({
      key: 'operations.credential-rejected',
      actor_id: '207abf1d-e75e-4bf4-94fc-40db8664b729',
      kind: 'consumer',
      owner: 'operations',
      since: 34,
      description:
        "The Operations case intake of CREDENTIAL_REJECTED v1 (Marketplace Supply) (FIX-OPS-004 Part A1, plan D-2, D-10; OD-W8-14 A): opens a CREDENTIAL case about the technician, or the contractor when the credential names no technician in its kind's queue, or links the signal to the working case of that kind about that subject; the actor of the case, its signal record, its audit row and its OPS_CASE_CREATED. It assigns no person and reads no other schema.",
    }),
    Object.freeze({
      key: 'operations.credential-expired',
      actor_id: '61094d58-118e-4c70-95f9-5bb4c5c3460d',
      kind: 'consumer',
      owner: 'operations',
      since: 34,
      description:
        "The Operations case intake of CREDENTIAL_EXPIRED v1 (Marketplace Supply) (FIX-OPS-004 Part A1, plan D-2, D-10; OD-W8-14 A): opens a CREDENTIAL case about the technician, or the contractor when the credential names no technician in its kind's queue, or links the signal to the working case of that kind about that subject; the actor of the case, its signal record, its audit row and its OPS_CASE_CREATED. It assigns no person and reads no other schema.",
    }),
    Object.freeze({
      key: 'operations.notification-failed',
      actor_id: '3c5204f1-1509-45b3-8585-3d9e486fcbb5',
      kind: 'consumer',
      owner: 'operations',
      since: 34,
      description:
        "The Operations case intake of NOTIFICATION_FAILED v1 (Engagement) when it is escalated (FIX-OPS-004 Part A1, plan D-2, D-10; OD-W8-14 A): opens a NOTIFICATION_FAILURE case about the notification in its kind's queue, or links the signal to the working case of that kind about that subject; the actor of the case, its signal record, its audit row and its OPS_CASE_CREATED. It assigns no person and reads no other schema.",
    }),
    Object.freeze({
      key: 'operations.safety-escalated',
      actor_id: 'e44724bd-c4a6-40de-b7d5-44a0be49b22b',
      kind: 'consumer',
      owner: 'operations',
      since: 34,
      description:
        "The Operations case intake of SAFETY_ESCALATED v1 (Diagnosis & AI) (FIX-OPS-004 Part A1, plan D-2, D-10; OD-W8-14 A): opens a SAFETY case about the diagnostic case in its kind's queue, or links the signal to the working case of that kind about that subject; the actor of the case, its signal record, its audit row and its OPS_CASE_CREATED. It assigns no person and reads no other schema.",
    }),
    // FIX-RISK-011 (plan D-7): version 35, the Trust & Risk payment consumers (the lead confirms the
    // number at merge)
    Object.freeze({
      key: 'trust-risk.fraud-signals',
      actor_id: '0a5d412b-b917-448a-9bf9-72d172c24801',
      kind: 'consumer',
      owner: 'FIX-RISK-011',
      since: 35,
      description:
        'The Trust & Risk consumers of the Commerce payment events PAYMENT_AUTHORIZATION_FAILED, PAYMENT_CAPTURE_FAILED and PAYMENT_CAPTURED v1 (FIX-RISK-011 D-6, D-7; Trust & Risk specification sections 10 and 16; OD-W6-22 option A): records each event as a payment fact and runs RiskSignalEvaluation, recording the closed fraud signals it derives and their audit rows; publishes no event, and no hold, block, refusal or call to another domain follows a signal (invariant 6).',
    }),
    // FIX-COM-004 Part 3 (P3-D10): version 36 (a provisional number; renumbered by the merge
    // queue if another lane takes 36 first)
    Object.freeze({
      key: 'commerce.reconcile-provider-facts',
      actor_id: '47f88ef3-577f-4faf-8981-19e190267a87',
      kind: 'job',
      owner: 'FIX-COM-004',
      since: 36,
      description:
        'The provider-calling half of the Commerce ReconcilePayments sweep on the payments queue of fixora-worker (FIX-COM-004 Part 3; ADR-0019 PC-5, PC-7 as amended 2026-12-01, PC-11): restores kept payment webhook facts, settles a lost answer again, re-joins held facts, hands the rest to a person, and reads an unknown call; never sends one. The actor of the audit rows, Commerce events and reconciliation items it writes.',
    }),
    // FIX-ECO-002 (plan D-11): version 37, the Ecosystem inbound webhook recorder
    Object.freeze({
      key: 'ecosystem.inbound-webhook',
      actor_id: '4dc07935-a5e9-4431-a8a8-cdd3f1b3ee96',
      kind: 'webhook',
      owner: 'FIX-ECO-002',
      since: 37,
      description:
        "The Ecosystem recorder of verified partner webhooks, RecordInboundWebhook (FIX-ECO-002 plan D-11; OD-W10-10 A): in the receipt's transaction, applies a verified inbound event to ecosystem state only (an external identifier's source version or a catalogue reference) and writes its ecosystem.inbound-webhook.recorded audit row; stores no payload, publishes no event and calls no other domain.",
    }),
    // FIX-HO-014 Part 4 (plan P4-1): version 38, the feedback request after sign-off (the lead
    // confirms the number at merge)
    Object.freeze({
      key: 'engagement.customer-signed-off',
      actor_id: '69f0913a-8de7-4f13-afdf-5e22d6068cc8',
      kind: 'consumer',
      owner: 'FIX-HO-014',
      since: 38,
      description:
        "The Engagement consumer of CUSTOMER_SIGNED_OFF v1 (FIX-HO-014 Part 4, plan P4-1; OD-W7-06 option A, one request after sign-off): runs RequestReview once per work order for the work order's request creator, read through Service Execution and Marketplace Fulfillment on the decision pool; writes only the engagement review row, its audit row and its REVIEW_REQUESTED outbox event.",
    }),
    // FIX-ECO-004 (plan D-17): version 39 (placeholder, renumbered at merge), the Ecosystem
    // delivery consumers and the integration-lane jobs
    Object.freeze({
      key: 'ecosystem.deliver-integration-activated',
      actor_id: '575ea98f-d499-4ef7-b1bb-21856f559fc9',
      kind: 'consumer',
      owner: 'FIX-ECO-004',
      since: 39,
      description:
        "The Ecosystem delivery consumer of INTEGRATION_ACTIVATED v1 (FIX-ECO-004 plan section 5; OD-W10-04 A): in its own transaction, reads the partner's current entitlement for the event FOR SHARE and creates one PENDING webhook delivery per unretired endpoint of each operating integration of that partner only; calls no partner and no other domain.",
    }),
    Object.freeze({
      key: 'ecosystem.deliver-integration-degraded',
      actor_id: 'f934c3a3-3ecb-47a7-b27b-7eeeda8f3f3f',
      kind: 'consumer',
      owner: 'FIX-ECO-004',
      since: 39,
      description:
        "The Ecosystem delivery consumer of INTEGRATION_DEGRADED v1 (FIX-ECO-004 plan section 5; OD-W10-04 A): in its own transaction, reads the partner's current entitlement for the event FOR SHARE and creates one PENDING webhook delivery per unretired endpoint of each operating integration of that partner only; calls no partner and no other domain.",
    }),
    Object.freeze({
      key: 'ecosystem.deliver-integration-disabled',
      actor_id: '74bb00a1-e482-4c5e-aa11-988dfebeddc7',
      kind: 'consumer',
      owner: 'FIX-ECO-004',
      since: 39,
      description:
        "The Ecosystem delivery consumer of INTEGRATION_DISABLED v1 (FIX-ECO-004 plan section 5; OD-W10-04 A): in its own transaction, reads the partner's current entitlement for the event FOR SHARE and creates one PENDING webhook delivery per unretired endpoint of each operating integration of that partner only; calls no partner and no other domain.",
    }),
    Object.freeze({
      key: 'ecosystem.deliver-webhook',
      actor_id: 'd1d98add-f2ed-41b3-b322-e47d6d1f9d07',
      kind: 'job',
      owner: 'FIX-ECO-004',
      since: 39,
      description:
        'The Ecosystem DeliverWebhook runner of the integration lane (FIX-ECO-004 plan sections 6 and 7, D-13): makes the first attempt of each PENDING delivery through the partner port with the delivery id and records the answer; a move into FAILED_FINAL publishes WEBHOOK_DELIVERY_FAILED and raises an attention item (OD-W10-14 A).',
    }),
    Object.freeze({
      key: 'ecosystem.webhook-delivery-retry',
      actor_id: 'b4264a5d-97f3-4d7a-9010-e9b2a7863dd9',
      kind: 'job',
      owner: 'FIX-ECO-004',
      since: 39,
      description:
        'The Ecosystem WebhookDeliveryRetry job of the integration lane (FIX-ECO-004 plan section 6): retries each RETRYING delivery whose backoff has passed with the same delivery id, under the FIX-ECO-006 named settings; a move into FAILED_FINAL publishes WEBHOOK_DELIVERY_FAILED and raises an attention item (OD-W10-14 A).',
    }),
    Object.freeze({
      key: 'ecosystem.partner-health-check',
      actor_id: '70282d99-9d61-488a-a527-231f7dcf76d4',
      kind: 'job',
      owner: 'FIX-ECO-004',
      since: 39,
      description:
        'The Ecosystem PartnerHealthCheck job of the integration lane (FIX-ECO-004 plan section 6, D-15a): probes each operating integration through the partner port and raises an attention item for a non-pass; never moves an integration (OD-W10-11 A).',
    }),
    Object.freeze({
      key: 'ecosystem.integration-sync',
      actor_id: '6eef3d16-7fb2-40e1-bcc2-380a272845e2',
      kind: 'job',
      owner: 'FIX-ECO-004',
      since: 39,
      description:
        'The Ecosystem IntegrationSync job of the integration lane (FIX-ECO-004 plan section 6, D-16): checks each operating integration against the runtime (adapter composed, credential references resolvable, endpoints passing the destination guard) and raises an attention item for a finding; calls no partner, moves nothing.',
    }),
    Object.freeze({
      key: 'ecosystem.catalog-sync',
      actor_id: '9526f0cb-aa85-4ada-a7fe-d568409b371d',
      kind: 'job',
      owner: 'FIX-ECO-004',
      since: 39,
      description:
        'The Ecosystem CatalogSync job of the integration lane (FIX-ECO-004 plan section 6): continues each catalogue feed one page per run through the partner port, recording catalogue references only (OD-W10-05 A); an unusable page records nothing and raises an attention item.',
    }),
    Object.freeze({
      key: 'ecosystem.external-identifier-reconciliation',
      actor_id: 'a0d2415f-a231-4913-9684-0d8d6f4319e7',
      kind: 'job',
      owner: 'FIX-ECO-004',
      since: 39,
      description:
        'The Ecosystem ExternalIdentifierReconciliation job of the integration lane (FIX-ECO-004 plan section 6, D-16): raises an attention item for each external identifier whose Fixora subject is mapped by more than one external id of one source; changes nothing.',
    }),
    // FIX-GROW-004 Part A (plan D-12): version 40, the six Growth consumers and three jobs
    Object.freeze({
      key: 'growth.consent-withdrawn',
      actor_id: 'ee133010-17b6-4e12-9782-4e872d5c02ad',
      kind: 'consumer',
      owner: 'FIX-GROW-004',
      since: 40,
      description:
        "The Growth consumer of CONSENT_WITHDRAWN (FIX-GROW-004 D-5, amendment A-2): on a withdrawn marketing consent, suppresses the person's pending campaign recipients (CANDIDATE or ELIGIBLE) with CONSENT_NOT_GRANTED and publishes CAMPAIGN_RECIPIENT_SUPPRESSED for each; any other consent type is acknowledged with no write.",
    }),
    Object.freeze({
      key: 'growth.preference-changed',
      actor_id: '8d421475-06e3-40ee-9b2b-6a39bd245208',
      kind: 'consumer',
      owner: 'FIX-GROW-004',
      since: 40,
      description:
        "The Growth consumer of COMMUNICATION_PREFERENCE_CHANGED (FIX-GROW-004 D-5, amendment A-2): on the marketing topic switched off on any channel, suppresses the person's pending campaign recipients with PREFERENCE_OPTED_OUT; anything else is acknowledged with no write.",
    }),
    Object.freeze({
      key: 'growth.deletion-due',
      actor_id: 'b32cbdc8-7af0-49c2-885e-ca805bd2b04c',
      kind: 'consumer',
      owner: 'FIX-GROW-004',
      since: 40,
      description:
        "The Growth consumer of USER_DELETION_DUE (FIX-GROW-004 D-5, D-7; ADR-0017 phase 1): records the Growth erasure intent of the user and suppresses the user's pending campaign recipients with ERASURE_REQUESTED; deletes nothing.",
    }),
    Object.freeze({
      key: 'growth.erasure-requested',
      actor_id: 'b19142a2-c2da-4996-a68d-dc062b1fa5fd',
      kind: 'consumer',
      owner: 'FIX-GROW-004',
      since: 40,
      description:
        "The Growth consumer of ACCOUNT_ERASURE_REQUESTED (FIX-GROW-004 D-7, ADR-0017 phase 1): links the Growth erasure intent to the account's intent and generation, re-opening a vetoed one on a higher generation; deletes nothing.",
    }),
    Object.freeze({
      key: 'growth.deletion-cleared',
      actor_id: '55541de7-cf35-4159-94ed-b66e731e4377',
      kind: 'consumer',
      owner: 'FIX-GROW-004',
      since: 40,
      description:
        "The Growth consumer of TRUST_RISK_DELETION_CLEARED (FIX-GROW-004 D-7, ADR-0017 phase 2): stores Trust & Risk's clearance of the account's intent and its window end on the Growth erasure intent; deletes nothing.",
    }),
    Object.freeze({
      key: 'growth.deletion-vetoed',
      actor_id: '5c524a75-da80-4006-abdc-5ce343607387',
      kind: 'consumer',
      owner: 'FIX-GROW-004',
      since: 40,
      description:
        "The Growth consumer of TRUST_RISK_DELETION_VETOED (FIX-GROW-004 D-7, ADR-0017 phase 2): stores Trust & Risk's veto of the account's intent on the Growth erasure intent; deletes nothing.",
    }),
    Object.freeze({
      key: 'growth.evaluate-campaign-audience',
      actor_id: '5355fc0a-add9-4bed-ad69-515a9f8bdf87',
      kind: 'job',
      owner: 'FIX-GROW-004',
      since: 40,
      description:
        "The Growth EvaluateCampaignAudience job of fixora-worker (FIX-GROW-004 D-9, D-10): creates the candidates of each running campaign's run from the audience source and runs EvaluateRecipient on each candidate, evaluating the promotional frequency policy through Trust & Risk EvaluatePolicy; pauses a run that fails (OD-W9-24 A).",
    }),
    Object.freeze({
      key: 'growth.process-campaign-recipients',
      actor_id: '9606649d-c3c0-4e48-b0e2-d4e94ea900b9',
      kind: 'job',
      owner: 'FIX-GROW-004',
      since: 40,
      description:
        'The Growth ProcessCampaignRecipients job of fixora-worker (FIX-GROW-004 D-10): runs RequestCampaignSend on each eligible recipient of each running campaign, rechecking consent, preference and the promotional frequency policy immediately before the send request and writing CAMPAIGN_SEND_REQUESTED in the same transaction; pauses a run that fails (OD-W9-24 A).',
    }),
    Object.freeze({
      key: 'growth.erasure-hard-delete',
      actor_id: 'ab3cff20-cee3-4622-be86-6b8163b10112',
      kind: 'job',
      owner: 'FIX-GROW-004',
      since: 40,
      description:
        "The Growth erasure pass (FIX-GROW-004 D-7, D-8, ADR-0017 phase 3): for a cleared intent past its window, deletes the user's campaign recipients, their attributions and the user's lifecycle state and marks the intent DELETED; staff references, audit and outbox rows are kept. Exposed, not scheduled.",
    }),
    // FIX-ENG-007: version 41 (after FIX-GROW-004 40)
    Object.freeze({
      key: 'engagement.campaign-send-requested',
      actor_id: '3e180c25-7dbf-45d0-804a-a0c9089b0a86',
      kind: 'consumer',
      owner: 'FIX-ENG-007',
      since: 41,
      description:
        "The Engagement consumer of CAMPAIGN_SEND_REQUESTED v1 (FIX-ENG-007 plan D-3): in the runner's transaction, records one promotional send per campaign recipient and creates and queues one PROMOTIONAL notice per channel with a current promotional template version; reads no consent or preference at creation (every check is the delivery recheck, D-4) and writes only engagement rows, their audit rows and needs-person rows.",
    }),
    // FIX-INT-004: version 42 (after FIX-ENG-007 41)
    Object.freeze({
      key: 'intelligence.evaluation-case-created',
      actor_id: '942c8584-a228-486c-9ffd-001a05fc4b55',
      kind: 'consumer',
      owner: 'FIX-INT-004',
      since: 42,
      description:
        'The Intelligence consumer of DIAGNOSTIC_CASE_CREATED (FIX-INT-004 plan D-8): reads the AI training and evaluation consent of the person who created the case, live, and records the case link only when it is granted (OD-W9-14 A); audited by the link, never the person.',
    }),
    Object.freeze({
      key: 'intelligence.evaluation-prediction',
      actor_id: '18a9db02-1002-4d1c-ab11-139e804723ee',
      kind: 'consumer',
      owner: 'FIX-INT-004',
      since: 42,
      description:
        'The Intelligence consumer of AI_ANALYSIS_COMPLETED (FIX-INT-004 plan D-7): records the AI prediction stage of a consented case through RecordModelEvaluation (consent read live under the person lock) and is the actor of its MODEL_EVALUATION_RECORDED event.',
    }),
    Object.freeze({
      key: 'intelligence.evaluation-human-review',
      actor_id: 'd77b18ea-363e-4ee0-9083-59cb7f55bd38',
      kind: 'consumer',
      owner: 'FIX-INT-004',
      since: 42,
      description:
        'The Intelligence consumer of HUMAN_REVIEW_COMPLETED (FIX-INT-004 plan D-9): records the human-review stage of the evaluation its analysis names, once, through RecordModelEvaluation; never the reviewer.',
    }),
    Object.freeze({
      key: 'intelligence.evaluation-service-requested',
      actor_id: '372fdbbe-7c37-46cb-b89b-d194b90a34b4',
      kind: 'consumer',
      owner: 'FIX-INT-004',
      since: 42,
      description:
        'The Intelligence consumer of SERVICE_REQUESTED (FIX-INT-004 plan D-9): links the service request to a consented case, only when the case link exists and the consent is still granted.',
    }),
    Object.freeze({
      key: 'intelligence.evaluation-work-order-created',
      actor_id: 'c1fdba76-b858-4cd3-92c5-e5691a010587',
      kind: 'consumer',
      owner: 'FIX-INT-004',
      since: 42,
      description:
        'The Intelligence consumer of WORK_ORDER_CREATED (FIX-INT-004 plan D-9): links the work order to a consented case through its service request link; never the technician.',
    }),
    Object.freeze({
      key: 'intelligence.evaluation-technician-finding',
      actor_id: '7699677c-e37c-4183-8ffb-048639ef487e',
      kind: 'consumer',
      owner: 'FIX-INT-004',
      since: 42,
      description:
        'The Intelligence consumer of TECHNICIAN_FINDING_RECORDED (FIX-INT-004 plan D-9, D-10): records the technician-confirmation stage of the case of the work order, once; the finding content is in no event.',
    }),
    Object.freeze({
      key: 'intelligence.evaluation-service-outcome',
      actor_id: '45902651-b21c-4c04-a1a9-aad575bfb081',
      kind: 'consumer',
      owner: 'FIX-INT-004',
      since: 42,
      description:
        'The Intelligence consumer of SERVICE_OUTCOME_RECORDED (FIX-INT-004 plan D-9, D-10): records the final-outcome stage (the outcome code) of the case of the work order, once.',
    }),
    Object.freeze({
      key: 'intelligence.consent-withdrawn',
      actor_id: 'b2b3a2e8-dfff-4940-89f8-9db3d31c559e',
      kind: 'consumer',
      owner: 'FIX-INT-004',
      since: 42,
      description:
        'The Intelligence consumer of CONSENT_WITHDRAWN for the AI training and evaluation consent (FIX-INT-004 plan D-12; OD-W9-14 placeholder): deletes the evaluation records and links of the person and the facts and value sources of the events those named, under the person lock; audited with counts and the event, never the person.',
    }),
    Object.freeze({
      key: 'intelligence.deletion-due',
      actor_id: 'b5cd6440-06ca-4e55-ad65-5bc6e802274c',
      kind: 'consumer',
      owner: 'FIX-INT-004',
      since: 42,
      description:
        'The Intelligence consumer of USER_DELETION_DUE (FIX-INT-004 plan D-13; ADR-0017 phase 1): records the erasure tombstone of the user, after which no link or evaluation is written for them.',
    }),
    Object.freeze({
      key: 'intelligence.erasure-requested',
      actor_id: '64cfac6e-211a-4200-ad7c-3e6de0f61545',
      kind: 'consumer',
      owner: 'FIX-INT-004',
      since: 42,
      description:
        'The Intelligence consumer of ACCOUNT_ERASURE_REQUESTED (FIX-INT-004 plan D-13; ADR-0017 phase 1): links the tombstone to the account intent and generation, and re-opens a vetoed tombstone on a higher generation.',
    }),
    Object.freeze({
      key: 'intelligence.deletion-cleared',
      actor_id: '434aa4c9-b9e5-4bc6-a73b-dcb25a10eb94',
      kind: 'consumer',
      owner: 'FIX-INT-004',
      since: 42,
      description:
        'The Intelligence consumer of TRUST_RISK_DELETION_CLEARED for the account intent (FIX-INT-004 plan D-13; ADR-0017 phase 2): stores the clearance and its window on the tombstone.',
    }),
    Object.freeze({
      key: 'intelligence.deletion-vetoed',
      actor_id: '7f01936a-3287-4284-b826-3eefd8a21d3d',
      kind: 'consumer',
      owner: 'FIX-INT-004',
      since: 42,
      description:
        'The Intelligence consumer of TRUST_RISK_DELETION_VETOED for the account intent (FIX-INT-004 plan D-13; ADR-0017 phase 2): stores the veto, so nothing of the person is deleted while a hold stands.',
    }),
    Object.freeze({
      key: 'intelligence.compute-metrics',
      actor_id: '1c10994e-ae2b-4de7-8861-b01bf91d857d',
      kind: 'job',
      owner: 'FIX-INT-004',
      since: 42,
      description:
        'The Intelligence ComputeMetrics job (FIX-INT-004 plan D-4, D-5): records the values of the stored metric definition versions for closed periods from the projection facts, and marks the projection stale (audited) when a late event shows a stored value no longer reflects its source.',
    }),
    Object.freeze({
      key: 'intelligence.rebuild-analytics-projection',
      actor_id: 'e3ef329f-1b14-40e6-8be5-eb187dfc96df',
      kind: 'job',
      owner: 'FIX-INT-004',
      since: 42,
      description:
        'The Intelligence RebuildAnalyticsProjection job (FIX-INT-004 plan D-6): replays recorded canonical events into a pending or rebuilding projection in source order and completes it only at the source head (invariant 6); audited, and the actor of PROJECTION_REBUILT.',
    }),
    Object.freeze({
      key: 'intelligence.erasure-hard-delete',
      actor_id: 'e54eebea-22a6-4647-971d-ee2c0e02f33b',
      kind: 'job',
      owner: 'FIX-INT-004',
      since: 42,
      description:
        'The Intelligence erasure hard-delete pass (FIX-INT-004 plan D-13; ADR-0017 phase 3; exposed, not scheduled): for a tombstone cleared and past its window, deletes the evaluation records, links, experiment assignments and event-derived facts of the person and marks it deleted; audited with counts.',
    }),
    // FIX-OPS-004 Part B (plan D-23): version 43, the Operations case intake of Commerce's money
    // failures and Trust & Risk's claims (renumbered at merge if another change takes 43)
    Object.freeze({
      key: 'operations.payment-capture-failed',
      actor_id: '835bbd01-11ef-40da-be4c-76848f0bd8df',
      kind: 'consumer',
      owner: 'operations',
      since: 43,
      description:
        "The Operations case intake of PAYMENT_CAPTURE_FAILED v1 (Commerce) (FIX-OPS-004 Part B, plan D-21, D-23; OD-W8-14 A): opens a PAYMENT case about the payment in its kind's queue, or links the signal to the working case of that kind about that subject; the actor of the case, its signal record, its audit row and its OPS_CASE_CREATED. It assigns no person, moves no money and reads no other schema.",
    }),
    Object.freeze({
      key: 'operations.payout-failed',
      actor_id: '965327be-e2bc-46c9-8c64-4678ffa50c8b',
      kind: 'consumer',
      owner: 'operations',
      since: 43,
      description:
        "The Operations case intake of PAYOUT_FAILED v1 (Commerce) (FIX-OPS-004 Part B, plan D-21, D-23; OD-W8-14 A): opens a PAYMENT case about the payout in its kind's queue, or links the signal to the working case of that kind about that subject; the actor of the case, its signal record, its audit row and its OPS_CASE_CREATED. It assigns no person, moves no money and reads no other schema.",
    }),
    Object.freeze({
      key: 'operations.claim-opened',
      actor_id: '88cfd9d6-272b-493b-b11d-a1993d9f812c',
      kind: 'consumer',
      owner: 'operations',
      since: 43,
      description:
        "The Operations case intake of CLAIM_OPENED v1 (Trust & Risk) (FIX-OPS-004 Part B, plan D-21, D-23; OD-W8-14 A): opens a COMPLAINT_CLAIM case about the claim in its kind's queue, or links the signal to the working case of that kind about that subject; the actor of the case, its signal record, its audit row and its OPS_CASE_CREATED. It assigns no person, decides nothing of the claim and reads no other schema.",
    }),
    // FIX-ENG-007 Part B: version 44 (after FIX-INT-004 42 and FIX-OPS-004 Part B 43)
    Object.freeze({
      key: 'engagement.marketing-opt-out-forward',
      actor_id: 'd52fe063-505e-477f-b5d9-760580af7553',
      kind: 'job',
      owner: 'FIX-ENG-007',
      since: 44,
      description:
        "The scheduled Engagement job that forwards a marketing opt-out (FIX-ENG-007 plan D-11): for each opt-out request an unsubscribe link wrote, calls Customer & Identity's RecordMarketingOptOut through the MarketingOptOut port, marks the request forwarded once, and records once for a person a request it could not forward; the only system actor RecordMarketingOptOut accepts. It writes only engagement rows and their audit rows.",
    }),
    Object.freeze({
      key: 'engagement.unsubscribe-link',
      actor_id: 'c711affc-f344-47db-ba43-1fb99a69f15f',
      kind: 'automation',
      owner: 'FIX-ENG-007',
      since: 44,
      description:
        "The marketing unsubscribe link (FIX-ENG-007 plan D-10, D-15): the actor of UnsubscribeFromMarketing, which an unauthenticated request reaches only with a token Engagement signed for one promotional notice; it creates MARKETING suppressions for that notice's recipient, their SUPPRESSION_CREATED events, one opt-out request and one audit row, and nothing else. It is not the anonymous actor: the audit names the mechanism.",
    }),
    // FIX-ENG-008 Part B: version 45 (placeholder, renumbered at merge if another row takes it)
    Object.freeze({
      key: 'engagement.user-registered',
      actor_id: '64caa5cc-4d9b-465b-b496-689a28f8742c',
      kind: 'consumer',
      owner: 'FIX-ENG-008',
      since: 45,
      description:
        'The Engagement consumer of USER_REGISTERED v2 (FIX-ENG-008 Part B, plan D-7): when a sign-up carried a referral reference, records one attribution row against the referral that issued it and, on the first, moves that referral to ATTRIBUTED with one audit row; any other reference changes nothing. It writes only engagement referral rows, publishes no event and never names the referred person in an audit row or a log line.',
    }),
    // FIX-GROW-004 Part B: version 46
    Object.freeze({
      key: 'growth.notification-delivered',
      actor_id: 'bca06e1f-56bc-44d8-b33e-63ba2635b3ea',
      kind: 'consumer',
      owner: 'FIX-GROW-004',
      since: 46,
      description:
        'The Growth consumer of NOTIFICATION_DELIVERED v2 (FIX-GROW-004 Part B; FIX-ENG-007 I-2): on the one event that settles a promotional send as DELIVERED, moves that campaign recipient from SEND_REQUESTED to SENT with one audit row; every other event changes nothing. It writes only growth rows and publishes no event.',
    }),
    Object.freeze({
      key: 'growth.notification-failed',
      actor_id: 'ba577d98-76dd-44aa-b363-205e067b8788',
      kind: 'consumer',
      owner: 'FIX-GROW-004',
      since: 46,
      description:
        'The Growth consumer of NOTIFICATION_FAILED v2 (FIX-GROW-004 Part B; FIX-ENG-007 I-2): on the one event that settles a promotional send as REFUSED or FAILED, moves that campaign recipient from SEND_REQUESTED to FAILED with the matching reason and one audit row; every other event changes nothing. It writes only growth rows and publishes no event.',
    }),
    // FIX-GROW-006 (plan D-6): version 47, the Operations case intake of Growth's failed runs
    // (renumbered at merge if another change takes 47)
    Object.freeze({
      key: 'operations.campaign-run-failed',
      actor_id: '8aeff8ca-7df5-4aea-a80a-afc304055d02',
      kind: 'consumer',
      owner: 'operations',
      since: 47,
      description:
        "The Operations case intake of CAMPAIGN_RUN_FAILED v1 (Growth) (FIX-GROW-006, plan D-4, D-6; OD-W9-24 A, OD-W8-14 A): opens a CAMPAIGN case about the campaign run in its kind's queue, or links the signal to the working case of that kind about that run; the actor of the case, its signal record, its audit row and its OPS_CASE_CREATED. It assigns no person, changes nothing in Growth and reads no other schema.",
    }),
    // FIX-VS-011 (plan F-1): version 48, the facts that followed a reminder (renumbered at merge if
    // another change takes 48)
    Object.freeze({
      key: 'growth.service-requested',
      actor_id: '5aa806fa-fe19-4a14-a3dd-66413f6c151e',
      kind: 'consumer',
      owner: 'FIX-VS-011',
      since: 48,
      description:
        'The Growth consumer of SERVICE_REQUESTED (FIX-VS-011 plan F-1, OD-W9-10 A): records, once per event and recipient, the fact that a home whose reminder was sent later asked for service. It claims no cause, moves no recipient and publishes no event.',
    }),
    Object.freeze({
      key: 'growth.work-completed',
      actor_id: '076921b6-6f8a-4372-8620-fcc746cd7f60',
      kind: 'consumer',
      owner: 'FIX-VS-011',
      since: 48,
      description:
        'The Growth consumer of WORK_COMPLETED (FIX-VS-011 plan F-1, F-3, OD-W9-10 A): records, once per event and recipient, the fact that a home whose reminder was sent later had a job completed. It claims no cause, moves no recipient and publishes no event.',
    }),
    // G-OPS-004-8 (plan D-4): version 49, the Operations case intake of a complaint (renumbered at
    // merge if another change takes 49)
    Object.freeze({
      key: 'operations.complaint-opened',
      actor_id: '5e75f75e-5da6-481d-9d55-68e961ba9255',
      kind: 'consumer',
      owner: 'operations',
      since: 49,
      description:
        "The Operations case intake of COMPLAINT_OPENED v1 (Trust & Risk) (G-OPS-004-8, plan D-1, D-4; OD-W8-15 A): opens a COMPLAINT_CLAIM case about the complaint in its kind's queue, or links the signal to the working case of that kind about that complaint; the actor of the case, its signal record, its audit row and its OPS_CASE_CREATED. It assigns no person, decides nothing of the complaint and reads no other schema.",
    }),
    // G-OPS-004-9 (plan D-5): the intake of a recorded incident (version 50, provisional until merge)
    Object.freeze({
      key: 'operations.incident-opened',
      actor_id: 'b97c8ca6-bac8-4284-989a-c93ec04bf1eb',
      kind: 'consumer',
      owner: 'operations',
      since: 50,
      description:
        "The Operations case intake of INCIDENT_OPENED v1 (Trust & Risk) (G-OPS-004-9, plan D-1, D-5; owner answer of 2026-12-26): opens a SAFETY case about the incident in its kind's queue, or links the signal to the working case of that kind about that incident; the actor of the case, its signal record, its audit row and its OPS_CASE_CREATED. It assigns no person, sets no severity, decides nothing of the incident and reads no other schema.",
    }),
    // G-FUL-002-1 step 3: work that stopped before it was completed (version 51, provisional until merge)
    Object.freeze({
      key: 'service-execution.work-started',
      actor_id: '2f7f4e0c-6f0b-4f7e-9d55-3b7f2f6f5a10',
      kind: 'consumer',
      owner: 'service-execution',
      since: 51,
      description:
        'The Service Execution consumer of its own WORK_STARTED (G-FUL-002-1 step 3, D-7): when the assignment of the started work order has ended, publishes WORK_STOPPED_UNFINISHED once for the work order. It reads the assignment through the Fulfillment port, moves no work order and touches no payment; writes only the operation key, one audit row and the event.',
    }),
    Object.freeze({
      key: 'service-execution.visit-cancelled',
      actor_id: 'fa36ef6c-972c-4b30-a45d-e4c8a6fb3917',
      kind: 'consumer',
      owner: 'service-execution',
      since: 51,
      description:
        'The Service Execution consumer of APPOINTMENT_CANCELLED (G-FUL-002-1 step 3, D-7): for a work order of that request whose work had started and whose assignment has ended, publishes WORK_STOPPED_UNFINISHED once, or WORK_COMPLETED_IN_ENDED_VISIT once when the work was completed in the instant in which the visit was ended. It reads the assignment through the Fulfillment port, moves no work order and touches no payment; writes only the operation key, one audit row and the event.',
    }),
    Object.freeze({
      key: 'operations.work-stopped-unfinished',
      actor_id: 'e47c1b47-f01c-418e-a21b-854f3a6f4f56',
      kind: 'consumer',
      owner: 'operations',
      since: 51,
      description:
        "The Operations case intake of WORK_STOPPED_UNFINISHED v1 (Service Execution) (G-FUL-002-1 step 3, D-6): opens a SERVICE_RECOVERY case about the work order in its kind's queue, or links the signal to the working case of that kind about that work order; the actor of the case, its signal record, its audit row and its OPS_CASE_CREATED. It assigns no person, decides nothing about the payment and reads no other schema.",
    }),
    Object.freeze({
      key: 'operations.work-completed-in-ended-visit',
      actor_id: '016a3a8e-1989-48f9-a4be-d0f5c7f85b29',
      kind: 'consumer',
      owner: 'operations',
      since: 51,
      description:
        "The Operations case intake of WORK_COMPLETED_IN_ENDED_VISIT v1 (Service Execution) (G-FUL-002-1 step 3, D-9): opens a SERVICE_RECOVERY case about the work order in its kind's queue, or links the signal to the working case of that kind about that work order (specification section 5, Part A1). It moves no work order and touches no payment.",
    }),
    Object.freeze({
      key: 'marketplace-fulfillment.privacy-export',
      actor_id: '96889a02-bfe3-428d-9cc5-6dbb10980ae9',
      kind: 'consumer',
      owner: 'FIX-PROD-005',
      since: 52,
      description:
        "The Marketplace Fulfillment consumer of PRIVACY_EXPORT_REQUESTED (FIX-PROD-005 plan section 17, FIX-ID-006 Part C): writes the requester's own requests and their appointments as a private export object; reads only fulfillment rows and Customer & Identity's answer; writes its audit row.",
    }),
    Object.freeze({
      key: 'service-execution.privacy-export',
      actor_id: 'a08313fd-86d6-467a-be85-f8047551b2a2',
      kind: 'consumer',
      owner: 'FIX-PROD-005',
      since: 52,
      description:
        "The Service Execution consumer of PRIVACY_EXPORT_REQUESTED (FIX-PROD-005 plan section 17, FIX-ID-006 Part C): writes the jobs of the requester's own requests and their own problem reports as a private export object; reads only service rows and the answers of Fulfillment and Customer & Identity; writes its audit row.",
    }),
    // G-COM-004-1 step 3: version 53
    Object.freeze({
      key: 'commerce.release-hold',
      actor_id: '70914ce7-3608-4893-b29f-0692b604d889',
      kind: 'job',
      owner: 'FIX-COM-004',
      since: 53,
      description:
        'The Commerce consumer of WORK_ORDER_CANCELLED and the regular check of the holds of ended jobs in fixora-worker (G-COM-004-1 step 3, ADR-0023; test money): asks for the release of the whole card hold of a job that ended before a charge, sends that release once, and hands a hold it cannot free to a person. It never charges a card and records no fee. The actor of the audit rows, Commerce events and reconciliation items it writes.',
    }),
    // G-FUL-002-1, Q7a: the homeowner is told that staff closed the job (version 54)
    Object.freeze({
      key: 'engagement.request-closed-before-work',
      actor_id: 'cfe4c215-e946-41fe-b9dd-df4cfb47bc0f',
      kind: 'consumer',
      owner: 'engagement',
      since: 54,
      description:
        "The Engagement consumer of REQUEST_CLOSED_BEFORE_WORK (G-FUL-002-1, Q7a; FIX-ENG-004 plan section 4, ADR-0012 R4): creates and queues one REQUEST_CLOSED_BEFORE_WORK in-app notice for the record's own person, only when Customer & Identity says that person can read in-app notices; writes only engagement rows, its audit rows and the outbox events of the commands it runs.",
    }),
    // G-ID-009-4, part 2: the homeowner is told that a question waits (version 55)
    Object.freeze({
      key: 'engagement.homeowner-question-asked',
      actor_id: 'a07198f1-dbf7-4995-b9f7-b63bc15c0aee',
      kind: 'consumer',
      owner: 'engagement',
      since: 55,
      description:
        "The Engagement consumer of HOMEOWNER_QUESTION_ASKED (G-ID-009-4, part 2; FIX-ENG-004 plan section 4, ADR-0012 R4): creates and queues one HOMEOWNER_QUESTION_ASKED in-app notice for the record's own person, only when Customer & Identity says that person can read in-app notices; writes only engagement rows, its audit rows and the outbox events of the commands it runs.",
    }),
    // FIX-CON-013 Part 3: a company's administrators are told that its payment setup was asked for
    Object.freeze({
      key: 'engagement.payee-setup-requested',
      actor_id: '6288b9f8-f8dd-46ef-9e44-d7dccca8e210',
      kind: 'consumer',
      owner: 'engagement',
      since: 56,
      description:
        'The Engagement consumer of PAYEE_SETUP_REQUESTED (FIX-CON-013 Part 3; FIX-ENG-004 plan section 4, ADR-0012 R4): creates and queues one PAYEE_SETUP_REQUESTED in-app notice for each current administrator of the company, as Customer & Identity names them, only when that person can read in-app notices; writes only engagement rows, its audit rows and the outbox events of the commands it runs.',
    }),
    // FIX-VS-010 plan section 12: one notice of a test customer made to fail, in a test environment
    Object.freeze({
      key: 'engagement.delivery-drill',
      actor_id: 'b9866191-dff0-4da7-895b-9aa3858df5f8',
      kind: 'automation',
      owner: 'FIX-VS-010',
      since: 57,
      description:
        "The Engagement delivery drill of FIX-VS-010 (plan section 12, ADR-0012 R4): the in-app channel's part when a named administrator makes one waiting in-app notice of the one named test customer fail in Development or Staging. The actor of the send and of the failed answer it records; the administrator has an audit row of their own in the same transaction. It is never on in Production and calls no provider.",
    }),
    // G-OPS-003-3: one release before the job that uses it, so that no running worker refuses its events
    Object.freeze({
      key: 'operations.manual-action-settlement',
      actor_id: '21f61a7b-6c15-42d1-afec-0a26b2d00887',
      kind: 'automation',
      owner: 'operations',
      since: 58,
      description:
        'The Operations job that settles a manual action whose answer never came (G-OPS-003-3, ADR-0012 R4): asks the owning domain whether the operation was carried out, records the finish the answer proves with its event, and tells staff once when no answer can be had. The actor of those audit rows, of the event and of a case it opens. It never carries an action out.',
    }),
  ]),
});

/** Why an actor is refused; codes only, never the offending value. */
export const ACTOR_VIOLATION_CODES = Object.freeze([
  /** `actor_type` is not one of ADR-0012 R2. */
  'ACTOR_TYPE_UNKNOWN',
  /** `actor_id` is not a UUID. */
  'ACTOR_ID_INVALID',
  /** `system` with an id that no registry entry holds (R4). */
  'ACTOR_SYSTEM_UNREGISTERED',
  /** `system` with the id of the `anonymous` entry (R4, R5). */
  'ACTOR_SYSTEM_ANONYMOUS',
  /** `anonymous` with any id other than the `anonymous` entry's (R5). */
  'ACTOR_ANONYMOUS_MISMATCH',
  /** `user` with a registry id: a system actor is never a User (R3, R4). */
  'ACTOR_USER_REGISTERED',
] as const);

export type ActorViolation = (typeof ACTOR_VIOLATION_CODES)[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The `actor_id` of a registry entry; throws for a key the registry does not hold. */
export function systemActorId(key: string, registry: SystemActorRegistry = SYSTEM_ACTORS): string {
  const entry = registry.entries.find((candidate) => candidate.key === key);
  if (entry === undefined) throw new TypeError(`systemActorId: no system actor has the key ${key}`);
  return entry.actor_id;
}

/**
 * The first ADR-0012 rule an actor breaks, or `undefined` when it satisfies R2 to R5. UUIDs compare
 * case-insensitively. `registry` exists for tests that need a registered `system` actor before the
 * real registry holds one; production callers use the default.
 */
export function actorViolation(
  type: unknown,
  id: unknown,
  registry: SystemActorRegistry = SYSTEM_ACTORS,
): ActorViolation | undefined {
  if (typeof type !== 'string' || !(ACTOR_TYPES as readonly string[]).includes(type)) {
    return 'ACTOR_TYPE_UNKNOWN';
  }
  if (typeof id !== 'string' || !UUID.test(id)) return 'ACTOR_ID_INVALID';
  const entry = registry.entries.find(
    (candidate) => candidate.actor_id.toLowerCase() === id.toLowerCase(),
  );
  switch (type as ActorType) {
    case 'user':
      return entry === undefined ? undefined : 'ACTOR_USER_REGISTERED';
    case 'system':
      if (entry === undefined) return 'ACTOR_SYSTEM_UNREGISTERED';
      return entry.kind === 'anonymous' ? 'ACTOR_SYSTEM_ANONYMOUS' : undefined;
    case 'anonymous':
      return entry?.kind === 'anonymous' ? undefined : 'ACTOR_ANONYMOUS_MISMATCH';
  }
}

/**
 * The entries of `previous` that `current` no longer holds unchanged (R7): an entry is kept only
 * when `current` has one with the same key, `actor_id`, kind and `since`. A changed id or kind is a
 * removal, because an `actor_id` already written to audit or outbox rows must keep its meaning.
 */
export function removedEntries(
  previous: SystemActorRegistry,
  current: SystemActorRegistry,
): readonly SystemActorEntry[] {
  return previous.entries.filter(
    (old) =>
      !current.entries.some(
        (entry) =>
          entry.key === old.key &&
          entry.actor_id.toLowerCase() === old.actor_id.toLowerCase() &&
          entry.kind === old.kind &&
          entry.since === old.since,
      ),
  );
}
