# FIXORA
# Domain 4: Marketplace Supply
## Detailed Domain Architecture Specification

**Status:** Implementation architecture specification  
**Authority:** Subordinate to the Fixora Day-4 Target Architecture & Evolution Blueprint and approved ADRs; authoritative for the detailed backend contract unless superseded.  
**Deployment model:** Day-4 capable, Day-1 operable; initial modular monolith on Railway with PostgreSQL, Redis/BullMQ, Cloudflare R2 and Cloudflare edge.  
**Client model:** Homeowner PWA, Technician PWA, Operations Web, Contractor Web, Management Web consume client-neutral APIs.  
**Normative language:** MUST = required; MUST NOT = prohibited; SHOULD = expected default; MAY = optional/evidence-driven.

---


# 1. Mission and Boundary

Own contractors, technicians, skills, credentials, insurance, background checks, service zones, availability and eligibility inputs.

**Owning PostgreSQL schema:** `supply`

This domain owns its entities, invariants, commands and authoritative state. Other domains MUST NOT write `supply` tables directly.

# 2. Responsibilities

The domain MUST:

- Maintain authoritative state for the entities listed below.
- Expose explicit commands and queries.
- Validate actor authorization and domain invariants.
- Invoke versioned policy where policy applies.
- Write canonical events through the transactional outbox for material state changes.
- Generate audit records for sensitive/manual/high-impact actions.
- Remain independent of client technology.
- Support later service extraction without redefining ownership.

# 3. Owned Entities

| Entity | Schema | Ownership |
|---|---|---|
| `Contractor` | `supply` | Authoritative domain entity |
| `Technician` | `supply` | Authoritative domain entity |
| `Credential` | `supply` | Authoritative domain entity |
| `License` | `supply` | Authoritative domain entity |
| `InsurancePolicy` | `supply` | Authoritative domain entity |
| `BackgroundCheck` | `supply` | Authoritative domain entity |
| `TrainingRecord` | `supply` | Authoritative domain entity |
| `ServiceProfile` | `supply` | Authoritative domain entity |
| `Skill` | `supply` | Authoritative domain entity |
| `Trade` | `supply` | Authoritative domain entity |
| `EquipmentExpertise` | `supply` | Authoritative domain entity |
| `ServiceZone` | `supply` | Authoritative domain entity |
| `Availability` | `supply` | Authoritative domain entity |
| `MinimumTicket` | `supply` | Authoritative domain entity |
| `JobPreference` | `supply` | Authoritative domain entity |

The Data Architecture Specification defines exact columns, keys, indexes and cross-domain reference conventions.

# 4. Aggregate Guidance

Claude SHOULD organize repositories around transactional aggregates rather than one repository per table.

Guidance:

- Keep aggregate transactions inside this domain.
- Load only data required to enforce the command's invariants.
- Cross-domain context comes through public interfaces or approved projections.
- Do not construct distributed aggregates across schemas.
- Version concurrency-sensitive aggregates.

# 5. State Machines

```text
Technician onboarding:
INVITED -> PROFILE_STARTED -> IDENTITY_PENDING -> DOCUMENTS_PENDING
-> PAYMENT_PENDING -> TRAINING_PENDING -> SANDBOX_TEST -> REVIEW
-> APPROVED -> ACTIVE

Exceptions:
REJECTED | SUSPENDED | INACTIVE

Credential:
SUBMITTED -> VERIFYING -> VERIFIED
                     \-> REJECTED
VERIFIED -> EXPIRING -> EXPIRED
```

Every state transition MUST have an explicit command/operation and test. Controllers MUST NOT set status fields directly.

# 6. Non-Negotiable Invariants

1. Eligibility is computed from current authoritative credentials, insurance, policy, skill, market and account status.
2. Ranking can never override hard eligibility.
3. Expired/revoked credentials must remove eligibility even if a projection is stale.
4. Contractor administrators cannot approve their own eligibility requirements.
5. Availability is supply intent; Fulfillment owns assignment.
6. Credential evidence is private and approval decisions are audited.

# 7. Command Contract

| Command | Type | Contract |
|---|---|---|
| `CreateContractor` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `InviteTechnician` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `CreateTechnicianProfile` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `SubmitCredential` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `VerifyCredential` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RejectCredential` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RecordInsurance` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RecordBackgroundCheck` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `AssignSkill` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `SetServiceZone` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `SetAvailability` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `ActivateTechnician` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `SuspendTechnician` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `DeactivateTechnician` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |

Each command handler follows:

```text
authenticate actor
  -> authorize resource/action
  -> load aggregate
  -> validate expected version/idempotency
  -> evaluate applicable policy
  -> validate domain invariants
  -> mutate aggregate
  -> persist state + outbox in one transaction
  -> return stable result/error
```

# 8. Query Contract

| Query | Type | Contract |
|---|---|---|
| `GetTechnician` | Query | Authorized projection/aggregate read |
| `GetContractor` | Query | Authorized projection/aggregate read |
| `GetTechnicianEligibility` | Query | Authorized projection/aggregate read |
| `ListEligibleTechnicians` | Query | Authorized projection/aggregate read |
| `GetTechnicianSkills` | Query | Authorized projection/aggregate read |
| `GetAvailability` | Query | Authorized projection/aggregate read |
| `GetCredentialStatus` | Query | Authorized projection/aggregate read |
| `GetServiceZones` | Query | Authorized projection/aggregate read |

Queries MUST enforce authorization and SHOULD return purpose-built DTOs rather than persistence entities.

# 9. Published Canonical Events

| Event | Initial version | Rule |
|---|---:|---|
| `CONTRACTOR_CREATED` | v1 | Published after authoritative state change where applicable |
| `TECHNICIAN_INVITED` | v1 | Published after authoritative state change where applicable |
| `TECHNICIAN_CREATED` | v1 | Published after authoritative state change where applicable |
| `CREDENTIAL_SUBMITTED` | v1 | Published after authoritative state change where applicable |
| `CREDENTIAL_VERIFIED` | v1 | Published after authoritative state change where applicable |
| `CREDENTIAL_REJECTED` | v1 | Published after authoritative state change where applicable |
| `CREDENTIAL_EXPIRING` | v1 | Published after authoritative state change where applicable |
| `CREDENTIAL_EXPIRED` | v1 | Published after authoritative state change where applicable |
| `INSURANCE_RECORDED` | v1 | Published after authoritative state change where applicable |
| `TECHNICIAN_APPROVED` | v1 | Published after authoritative state change where applicable |
| `TECHNICIAN_ACTIVATED` | v1 | Published after authoritative state change where applicable |
| `TECHNICIAN_SUSPENDED` | v1 | Published after authoritative state change where applicable |
| `TECHNICIAN_AVAILABILITY_CHANGED` | v1 | Published after authoritative state change where applicable |
| `SERVICE_ZONE_CHANGED` | v1 | Published after authoritative state change where applicable |

All canonical events use the Fixora event envelope and are written to the outbox in the same transaction as the state change when atomicity matters.

# 10. Consumed Events

- `POLICY_VERSION_ACTIVATED`
- `CLAIM_OPENED`
- `ELIGIBILITY_BLOCK_CREATED`
- `ELIGIBILITY_BLOCK_CLEARED`

Consumers are idempotent. Event consumption MUST NOT create hidden cross-domain write access.

# 11. Synchronous Dependencies

- Identity for user/org membership.
- Trust & Risk for eligibility policy.
- Commerce provider adapter for payout onboarding status where needed.
- Geospatial platform for service zones.

Synchronous calls are reserved for information required to decide the current command. Non-critical enrichment SHOULD be asynchronous.

# 12. Persistence

Schema: `supply`.

Rules:

- Repository implementations live inside this domain.
- Other domains do not import these repositories.
- Use globally unique IDs for externally referenced records.
- Add `created_at`, `updated_at` where appropriate.
- Use explicit business timestamps.
- Use immutable/version records for historically significant decisions.
- Avoid universal soft-delete.
- Cross-domain IDs are references, not ownership.
- Index state/time/foreign-reference fields used by operational queries.

# 13. Concurrency and Idempotency

Commands that can be retried externally MUST accept/use an idempotency key or stable operation ID.

Concurrency-sensitive transitions MUST use one or more of:

- Aggregate version check.
- Unique constraint.
- Row-level lock.
- Compare-and-set update.
- Idempotency record.

A retry MUST return the prior committed result where safe rather than duplicate side effects.

# 14. Policy Integration

Policy evaluation is explicit and versioned.

A policy decision record SHOULD retain:

```text
policy_name
policy_version
subject/context references
decision
reason_codes
evaluated_at
```

Domain code MUST NOT scatter business/risk thresholds as ungoverned constants.

# 15. Audit Requirements

Audit material actions including:

- Privileged/manual actions.
- State overrides.
- Approvals/rejections.
- Access/eligibility/financial/risk changes where relevant.
- Policy-driven blocks and exceptions.

Audit payloads summarize change without copying unnecessary sensitive content.

# 16. Background Jobs

- `CredentialExpirationScan`
- `InsuranceExpirationScan`
- `EligibilityRecalculation`
- `BackgroundCheckStatusSync`
- `TechnicianActivationReviewProjection`

Jobs MUST define idempotency, retryability, timeout, backoff, terminal failure handling and Ops escalation.

# 17. Failure Model

Eligibility and credential ambiguity fail closed; route to Ops review.

Use stable machine-readable error codes. Provider/network ambiguity never becomes assumed success.

# 18. Security and Privacy

Credential, background and insurance data are restricted. Return reason codes without exposing unnecessary sensitive detail.

Authorization is server-side. Logs MUST avoid secrets and unnecessary sensitive data.

# 19. Observability

Required context where relevant:

```text
service_name
domain=marketplace-supply
operation
request_id
correlation_id
causation_id
actor_id
market_id
aggregate_type
aggregate_id
duration_ms
result
error_code
```

Domain health metrics SHOULD include state-machine backlog, command failures, event/outbox lag and business exceptions.

# 20. Operations Integration

Automation failure that requires human resolution creates or links an `OpsCase`.

Operations may invoke approved commands but MUST NOT directly edit `supply` tables.

# 21. Client Mapping

The Homeowner, Technician, Operations, Contractor and Management clients consume this domain only through API/query contracts appropriate to their authorization.

No client receives repository or database semantics.

# 22. Testing Requirements

Minimum:

- State transition unit tests.
- Invariant tests.
- Authorization negative tests.
- Policy version tests.
- Idempotency tests.
- Concurrency tests for exclusive transitions.
- Repository integration tests.
- Outbox atomicity tests.
- Consumer duplicate-delivery tests.
- Failure/retry tests.
- API contract tests.

# 23. Service Extraction Readiness

May remain core initially; can separate when contractor/technician scale, compliance ownership or marketplace traffic demands it.

Before extraction, an ADR MUST show evidence for scale, isolation, security/compliance, team ownership, technology specialization, release independence, stable data boundary or regional need.

# 24. Claude Build Rules

Before changing this domain Claude MUST identify:

```text
aggregate
command/query
state transition
invariants
authorization
policy
persistence owner
sync dependencies
published events
consumed events
idempotency
audit
failure behavior
tests
```

Claude MUST NOT add a cross-domain repository import to make implementation easier.

# 25. Initial Definition of Done

The domain foundation is complete when:

1. Domain manifest exists.
2. Schema migrations exist.
3. Aggregate/repository interfaces exist.
4. Commands and queries use explicit DTOs.
5. State transitions are tested.
6. Canonical events are registered.
7. Outbox integration works.
8. Authorization/policy hooks exist.
9. Audit requirements are implemented.
10. Idempotency/concurrency behavior is tested.
11. Ops fallback exists for material automation failure.
12. Architecture dependency tests pass.

# Amendment 2026-11-06: FIX-SUP-001

Proposed by the Wave 3 early-start lane; the Wave 2 lead accepts or drops it at merge.

- **Section 3, Owned entities.** `License` and `InsurancePolicy` are detail records of one `Credential`, which holds their state, expiry and decision, so the credential machine of section 5 applies to them and no insurance machine exists. A credential of kind `OTHER` has no detail record; `OTHER` is not a category. An `InsurancePolicy` is held by a contractor only (Data Architecture section 16 has no technician insurance prefix).

# Amendment 2026-11-06: FIX-SUP-003

Proposed by the Wave 3 early-start lane; the Wave 2 lead accepts or drops it at merge.

- **Section 5, State machines.** `REJECTED` is entered from `REVIEW`; `SUSPENDED` from `APPROVED` and `ACTIVE`; `INACTIVE` from every state that is not terminal, so a withdrawn invitation can end. These are operating choices, not a neutral reading. `REJECTED` and `INACTIVE` are terminal and `SUSPENDED` leaves only for `INACTIVE`, so until OD-SUP-003-02 is decided a suspension can end only in termination, and a technician still in onboarding cannot be held, only deactivated. A credential reaches `EXPIRED` only through `EXPIRING`, as drawn; eligibility reads the expiry time and does not wait for the status, and a credential in `EXPIRING` still counts as current until that time.
- **Section 6, Invariants.** Invariant 4 is extended and enforced on scope, not role. Its text covers administrators and eligibility requirements; the build refuses anyone acting for the technician's contractor, any technician of that contractor, and the technician, for the approval and rejection of a technician and the verification and rejection of a credential; an unknown scope is refused too. Invariant 3 says "revoked", and section 5 has no such state: OD-SUP-003-01.

# Amendment 2026-11-08: FIX-SUP-002

Proposed by the FIX-SUP-002 build; the lead accepts or drops it at merge.

- **Section 7, Commands.** `SubmitTechnicianProfile`: the technician submits the profile for review, where section 5 demands an explicit operation and section 7 names none. The additions below follow the same reading; each takes its actor from the signed-in caller. `CreateTechnicianProfile` is `startProfile`; `VerifyCredential` and `RejectCredential` are the credential decisions; `RecordInsurance` creates a contractor-held `INSURANCE` credential.
- **Section 7, Commands.** `ConfirmOnboardingStep`: a person confirms an onboarding step (identity, documents, training, sandbox).
- **Section 7, Commands.** `ConfirmPaymentReadiness`: a person records the payment-readiness confirmation (see the `PAYMENT_PENDING` bullet below).
- **Section 7, Commands.** `ApproveTechnician`: the independent approval that stamps the service profile.
- **Section 7, Commands.** `RejectTechnician`: the matching rejection, with a reason.
- **Section 7, Commands.** `StartCredentialVerification`: moves a submitted credential into verification.
- **Section 7, Commands.** `RequestCredentialEvidenceUpload`: opens a server-named upload slot for a credential document.
- **Section 7, Commands.** `ConfirmCredentialEvidenceUpload`: confirms the uploaded object after inspection.
- **Section 8, Queries.** `GetMyTechnician` is added for the technician's own record. `ListEligibleTechnicians` is deferred: its caller is Fulfillment (Wave 4) and it needs an active policy and the block feed of FIX-RISK-010.
- **Section 11, Synchronous dependencies.** Identity (`GetOrganizationMemberships`), Trust & Risk (`EvaluatePolicy`, the block state) and Home Intelligence geography (by route) are declared as ports; ADR-0011 records the graph.
- **Section 5, `PAYMENT_PENDING`.** Until Commerce, a recorded manual confirmation by a person with authority (actor, closed reason code, time; table `supply.manual_confirmations`) satisfies the step (founder round 8, 2026-11-08, W3-C5).
- **Section 6, Invariant 4.** The positive check in front of the independence check (G-3) is the staff permission of each decision; the decider's scope is the list of the caller's active memberships read from Identity. Skills cannot change once a technician is in review.


# Amendment 2026-11-08: FIX-SUP-004

Proposed by the FIX-SUP-004 build; the lead accepts or drops it at merge. It adds no operation or event name: the fourteen events, the four consumed events and the five jobs are already in sections 9, 10 and 16, so the manifest names do not change (the bullets below deliberately do not open with a section code span, which the manifest test reads as a name).

- **Which command publishes which event (section 9).** Each event is appended through the outbox in the transaction of its state change, after the audit row. The contractor-created event follows the contractor's creation, the technician-invited event the invitation, the technician-created event the claim of the invited slot (the profile start), the credential-submitted event every credential submission (insurance included), the insurance-recorded event the insurance record beside it, the credential-verified and credential-rejected events the two credential decisions, the technician-approved, technician-activated and technician-suspended events the three technician decisions, the availability event the replacement of the windows (a count, never the windows: availability is supply intent) and the service-zone event the replacement of a zone set. The two expiry events come from the expiration scans. A replay, a refusal and an unchanged outcome publish nothing.
- **No event for rejection and deactivation (section 9).** Section 9 names none for a rejected or a deactivated technician, and none is invented here. A consumer that tracks technicians would miss the two ways an account ends: a proposal for the lead is `TECHNICIAN_REJECTED` and `TECHNICIAN_DEACTIVATED`.
- **Payloads carry no restricted value (section 18).** A payload holds identifiers, closed statuses, versions, counts, opaque codes and instants. A licence number, a policy number, a carrier name, a legal name, an object key, a link and free text never leave Supply. The credential code and the reason code are caller-supplied strings checked only against a code pattern, not closed vocabularies (the credential-code vocabulary is an open question for OD-W3-02); because they could carry personal data, the credential events, the insurance event and the suspension event are classified CONFIDENTIAL, and a credential command refuses a code equal to the licence or policy number of the same request.
- **Consumed events (section 10).** `POLICY_VERSION_ACTIVATED`, `ELIGIBILITY_BLOCK_CREATED` and `ELIGIBILITY_BLOCK_CLEARED` each leave one recalculation request per event, keyed by the event id, and read no field of the payload; eligibility itself is computed from authoritative inputs on every read (invariants 1 and 3), so a request can only prompt a fresh decision record. The two block events have no registered contract until Trust & Risk registers them (FIX-RISK-010). `CLAIM_OPENED` has no producer before Wave 6 and is not consumed.
- **Expiration scans and recalculation (section 16).** A scan takes a credential through `EXPIRING` to `EXPIRED` in its own transaction, as its own registered system actor; a `VERIFIED` credential past its expiry passes through `EXPIRING` in the same transaction, so two transitions and two events follow, because section 5 draws no direct edge. The warning window before expiry is OD-SUP-004-01, decided 2026-11-08 as 30 days and set per environment, never in code: while the variable is unset, no credential is marked `EXPIRING` early. `EligibilityRecalculation` re-evaluates every active technician when a request is pending and records a decision (policy name and version, reason codes, time) only when it differs from the last one. When the requirement set or the block state cannot be read, it records nothing for that technician and the request stays pending for the next run (2027-01-01, G-COM-005-62); no published requirement set is an answer and is recorded. The decision and request tables are kept until OD-W3-09 is decided. `TechnicianActivationReviewProjection` waits for its reader, the Operations review queue; `BackgroundCheckStatusSync` waits for OD-W3-04.

# Amendment 2026-11-09: FIX-SUP-005

- Invariant 4's refusal now covers seven decisions: approve, reject, verify credential, reject credential, payment-readiness confirmation, activation, and the four onboarding step confirmations (one entry); a person of the technician's contractor, the technician, or a caller whose scope cannot be read is refused.

# Amendment 2026-11-09: FIX-CON-003

- **Section 8, Queries.** `ListTechnicians` is added for the contractor administrator's roster: one page of one contractor's technicians, oldest first, each as `GetTechnician` answers it (no person, no name), read under the existing `technician.read` permission with the organization taken from the path; a technician's own keys do not grant it.

# Amendment 2026-11-09: FIX-CON-002

- **Section 7, Commands.** `UpdateContractorProfile` is added: a contractor administrator (or staff) edits the company's business profile, which today is the legal name and nothing else, because the Contractor entity of this document names no other field. The save compares the contractor version the caller read; a stale version is a conflict, the same name changes nothing, and no event is published. It is read and written under the new organization-typed permission `contractor.update`, with the organization taken from the path.
- **Section 7, Commands.** `AcceptContractorAgreement` is added as a versioned placeholder (OD-W3-01, counsel question A-1, is open): it records that the signed-in contractor administrator accepted the active agreement version, naming the version by label, with the person and the time, one record per company and version, never updated. No agreement wording, term or classification is stored or answered. While no version is active the command refuses with `SUPPLY_AGREEMENT_NOT_AVAILABLE` and writes nothing, and a label that is not the active one is refused as stale. Only the contractor administrator holds the permission `contractor.agreement.accept`: staff cannot accept on a company's behalf. The active version comes from a composition option that the API leaves at `() => null` until counsel's wording is adopted by a later requirement.
- **Section 8, Queries.** `GetContractorAgreement` is added: NOT_AVAILABLE, PENDING or ACCEPTED for a company, the active version label, and the company's latest acceptance (label and time), read under `contractor.read`. It never carries wording.

# Amendment 2026-11-09: FIX-CON-007

- **Section 8, Queries.** `ListTrades` is added: the trades held as data, in code order, with no seed. The founder's trade list is open (OD-W2-03), so the answer is empty until it is loaded and no screen names a trade of its own. The contractor-facing route `GET /contractors/{id}/service-zone-options` composes it with Home Intelligence's `ListServiceRegions` and is read under the existing `service-zone.set` permission, the organization taken from the path.

# Amendment 2026-11-11: FIX-CON-005

- **Section 8, Queries.** `ListContractorCredentials` is added for the contractor administrator's credential screen: the credentials the company itself holds (no technician-held row), oldest first, each as `GetCredentialStatus` answers it (status, dates and a rejection reason code; no licence or policy number, decider or document key), read under the existing `credential.read` permission with the organization taken from the path; a technician's own keys do not grant it. An unknown company is `SUPPLY_CONTRACTOR_NOT_FOUND`.

# Amendment 2026-11-23: FIX-VS-003 section 7.5

- **Section 8, Queries.** `ListClaimableTechnicians` is added for the technician's own start of a profile: the oldest technician of one contractor with status `INVITED` and no person, as a list of at most one, with only its id and version (how many are open is not answered), read under the existing `technician.self.read` permission with the organization taken from the path. It answers an empty list when the caller already has a technician record in that contractor, in any status. It ties no slot to an invitation (decision D8 of FIX-SUP-002 stands: any technician-role member of the contractor may claim any open slot).

# Amendment 2026-11-24: FIX-SUP-006

Proposed by the FIX-SUP-006 build (Wave 4 exit readiness, decision D-5 lead-adopted in founder round 20); the lead accepts or drops it at merge.

- **Section 7, Commands.** `CreateTrade` is added: platform staff create one trade as data, an opaque code matching `^[A-Z][A-Z0-9_]{0,63}$`. A code that already exists is a conflict, never a second row; a trade is never renamed or deleted (a renamed trade is a new code). The lists still arrive as data (FIX-SUP-001 D-12, the FIX-CON-007 amendment): no migration seeds a trade. Audited; no event, because section 9 names none for reference data.
- **Section 7, Commands.** `CreateSkill` is added: platform staff create one skill under an existing trade, the same code rules, unique within its trade. Audited; no event.
- **Section 7, Commands.** `ReviseTechnicianSkills` is added: platform staff replace the skills of a technician in `REVIEW`, `APPROVED`, `ACTIVE` or `SUSPENDED`, where `AssignSkill` stays locked for the contractor (the FIX-SUP-002 amendment: "skills cannot change once a technician is in review"). Invariant 4 applies exactly as to the approval: a person of the technician's contractor (an Identity member or a Supply technician of it), the technician, or a caller whose scope cannot be read is refused. Every revision carries a reason code and compares the technician version; the audit row holds the skill set before and after. No event: section 9 names none for skills, and eligibility reads the current skills on every read (invariants 1 and 3).
- **Section 8, Queries.** `ListTradesWithSkills` is added for staff: every trade in code order, each with its skills in code order, ids and codes only.
- The technician sets their own availability (OD-W4-11 A): `SetAvailability` and `GetAvailability` are also reached through two technician-self routes whose organization is resolved only when the technician record named in the path belongs to the caller, so a colleague's record, another company's record and an unknown id are refused alike; the command keeps its own guard behind that gate. Availability stays supply intent (invariant 5) and publishes the availability event as before. The current state is validated as section 7 asks (review m1): on a `REJECTED` or `INACTIVE` record (terminal: nothing could use the windows) the technician's own read and write are refused with the same answer as any other record that is not theirs; `SUSPENDED` and the onboarding states stay open, because availability is intent and matching needs `ACTIVE` anyway.
- OD-W4-11 decided option A ("the technician sets their own") and rejected option C ("both"), so the contractor administrator no longer writes a technician's availability (review m2): the administrator keeps the read; the staff fallback write is a new staff route under `/manage` with its own staff key (`technician.availability.override`, platform staff only). The administrator write route stays published, because removing a published operation is a breaking contract change, but it resolves no organization for anyone and so refuses every caller; its key's seeded grants stay because a migration may not delete rows (DATA-002 finding M7), and they decide nothing.
- The three staff mutations above are staff power actions: they declare the 15-minute recent sign-in of ADR-0014 decision 2 beside the staff rules, as the exit-readiness plan asks of them ("recent second factor"); the founder sees the list grown by three (OD-SUP-006-01).

# Amendment 2026-11-24: FIX-FUL-009 (Supply's answers for Fulfillment's matching)

Recorded under the delegated authority of the engineering lead for spec amendments (FIX-FUL-009 review M3); the text above is unchanged and reads together with it. It adds no command, query, event, table or state.

- **Coverage of an area.** Whether a technician's zones cover an area for a trade is Supply's rule: a zone for that trade or every trade covers the area when it names the area's ZIP (a full answer) or the area's service region (an answer the caller confirms with Home Intelligence, because Supply reads no other domain for it). The cross-domain facade answers it with a technician's ids, skills and declared availability, under the existing `GetTechnicianEligibility` read.
- **Eligibility for a caller that read the outside inputs.** The facade runs Supply's own eligibility rule over the technician's own rows (status, credentials, skills) and the requirement set, block state and coverage the caller read from their owners, and answers the reasons in Supply's vocabulary; Marketplace Fulfillment maps them through one table and never re-states the rule.


# Amendment 2026-11-27: FIX-CON-009 (the contractor job report)

Recorded under the delegated authority of the engineering lead for spec amendments (`docs/implementation/FIX-CON-009-plan.md`, decisions D-2 and D-5; lead ruling on B-1 of 2026-11-27); the text above is unchanged and reads together with this note. It adds no command, event, table or state.

- **Permission.** `contractor.job-report.read` is added, bound to the `organization` resource type: the contractor company's own job report (counts and closed statuses of its assignments and work orders, OD-W5-15 option A). Only the contractor administrator holds it. Staff do not: a staff grant, if wanted, comes with the Wave 8 Operations work and is not decided here. The route `GET /api/v1/contractors/{contractorId}/job-report` resolves the organization from the path through Supply, as every contractor route does.
- **Cross-domain facade.** `technicianIdsOfContractor` answers the ids of every technician row of one contractor, in any status (a row that ended or was rejected may still hold past jobs), and nothing else; none for an unknown contractor. The API composition passes these ids to Marketplace Fulfillment and Service Execution, which count their own rows. It is a facade read for a composition root, not a client query, so no name is added to section 8.

# Amendment 2026-11-27: FIX-RISK-009 (the claim-opened consumer)

Recorded under the founder's delegation of 2026-11-03 (specification amendments that transcribe what a requirement builds are merged by engineering), under correction W6-C6 (OD-W6-01 option A, founder round 18, 2026-11-23) and FIX-RISK-009 decision D-13. It adds no command, query, event, table or state; the text above is unchanged and reads together with it.

- **Consumed events (section 10).** CLAIM_OPENED, now registered by Trust & Risk, is consumed by supply.claim-opened under consumeOnce, for version 1. It reads no field of the payload, writes nothing in the supply schema (the runner's marker is the only record) and reports that it had nothing to do. Supply's eligibility reads no claim (invariants 1 and 3), so no recalculation is requested; a suspension, an eligibility block or any other consequence of a claim for a technician or contractor is not decided (OD-RISK-009-02, links FD-09 and OD-W6-16) and is added here when it is.

# Amendment 2026-11-27: FIX-TECH-014 (the technician's own credential status)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with this note (`docs/implementation/FIX-TECH-014-plan.md`, decisions D-2 and D-3). It adds no command, event, table or state.

- **Section 8, Queries.** `GetMyCredentialStatus` is added for the technician themself: the account status, the credentials the technician holds (the restricted credential view of section 18: kind, code, status, dates, decision reason code; never the company's own credentials) and the answer of `GetTechnicianEligibility`, computed by the same function, in one READ COMMITTED transaction (each statement sees what was committed when it ran; not one snapshot). It is answered only for the caller's own record, in any status (a suspended, rejected or inactive person still reads why they cannot work); every other record is refused with one answer. Permission `technician.self.credentials.read` (organization-typed, technician role only). The `EXPIRING` state of section 16 is stated as the server holds it; whether a client warns on it is OD-W5-13's.

# Amendment 2026-11-28: FIX-SUP-007 (the reviewer's reads and trade and skill retirement)

Recorded under the delegated authority of the engineering lead for spec amendments (`docs/implementation/FIX-SUP-007-plan.md`, decisions D-1 to D-10; OD-W8-23 A and OD-W8-24 A, adopted and reported in founder round 23). The text above is unchanged and reads together with this note. It adds no event and no table.

- **Section 7, Commands.** `RetireTrade` and its skill counterpart are added: platform staff holding `trade.manage` retire a code with a pattern-checked reason code, as a staff power action (a sign-in within 15 minutes). A retired code is hidden from new choices and refused when a write adds it to a record (`SUPPLY_REFERENCE_RETIRED`): a technician's skills, a zone's trade, a new licence's trade, a new skill under a retired trade. It is kept on every record that holds it, and a replace of a set may keep a retired code the record already holds. A skill of a retired trade counts as retired. Nothing is renamed, deleted or un-retired (a guard trigger refuses each). Retiring a retired code changes nothing and writes no audit row. No event: section 9 names none for reference data.
- **Section 7, Commands.** `RetireSkill` is added beside it, with the same rules for one skill.
- **Trade lists (section 8).** The contractor's trade list (ListTrades) and the cross-domain trade list answer active trades only, so Diagnosis refuses a new result naming a retired trade through its existing port; a published result keeps its trade, and matching for it is unchanged. `ListTradesWithSkills` lists every trade and skill with the instant it was retired.
- **Section 8, Queries.** `GetCredentialEvidence` is added for a staff reviewer holding `credential.review.read`: for a credential under review (`SUBMITTED` or `VERIFYING`), the restricted credential view and, per confirmed active document, its metadata and a signed read link of at most 300 seconds. Never the object key or bucket. Every read writes one audit row (credential, status, count) before any link is signed. This is the reviewer's read of OD-W3-11 that FIX-SUP-002 deferred.
- **Section 8, Queries; section 16, Jobs.** `ListTechnicianActivationReview` is added under the same key: the read model of `TechnicianActivationReviewProjection`, computed from Supply's own rows on each request (no table, no scheduled builder). One page of the technicians a staff step is open for (`IDENTITY_PENDING` to `SANDBOX_TEST`, `REVIEW`, `APPROVED`), oldest record first, each with its own credentials (restricted view and evidence count) and the count of its company's credentials under review. It decides nothing (no eligibility answer, no priority); it is not authority.
- **Review of 2026-11-28.** The retired check of a new choice reads the trade and skill rows `FOR SHARE`, so it serialises against a retire: a code is never newly assigned after its retirement committed. Trades and skills are never deleted or truncated (guard triggers). `GetCredentialEvidence` signs every link as a download (`attachment`). The contractor's service-zone options name the retired trades the company's zones still hold (`held_retired_trades`), never as a choice.
- **Section 18.** Whether the reviewer's read also shows the typed licence or policy detail beside the document is OD-SUP-007-01; until it is decided nothing beyond the restricted view is shown.

# Amendment 2026-11-29: OD-SUP-007-01 (the typed detail in the reviewer's evidence read)

Recorded under the delegated authority of the engineering lead for spec amendments (`docs/implementation/OD-SUP-007-01-plan.md`; founder round 31, OD-SUP-007-01 option A). The text above is unchanged and reads together with this note. It adds no route, permission, event or table.

- **Section 18, Security and Privacy (the reviewer's evidence read of section 8).** The `GetCredentialEvidence` query also answers the licence or policy detail the company typed, beside the documents: licence number, issuing authority and jurisdiction for a licence; carrier and policy number for insurance; `null` for a field the kind does not carry. It is shown beside a document only: while the credential has no confirmed document every field is `null` (lead ruling of 2026-11-29; the owner may reopen it). It is shown in this read only, under its existing key and state gate. Its one audit row per read also names the fields shown, never a value. The review queue, every contractor and technician read, every event and every log line still withhold all five fields. This supersedes the section 18 note of the FIX-SUP-007 amendment.

# Amendment 2026-11-29: G-SUP-DEL-1 (the retention classes and the held report in the account-deletion run)

Recorded under the delegated authority of the engineering lead for spec amendments, on the lead's rulings of 2026-11-29 (session A) for G-SUP-DEL-1 (`docs/execution/wave-5/founder-decisions-needed.md`), on the shared shape of G-SVC-DEL-1 (founder round 31, `docs/01-business/founder-decisions/founder-round-31.md`: build the reporting half; nothing is erased and no period is named) and ADR-0017. The text above is unchanged and reads together with this note. It adds one consumed event and one consumer, and no command, query, state, table or published event (`docs/implementation/G-SUP-DEL-1-plan.md`).

- **Section 12, persistence (retention).** Found 2026-11-29: 21 Supply tables shipped since Wave 3 (migrations 0029, 0031, 0033 and 0038) with no retention class. Each now has a deferred class in the retention registry: the licence, insurance and background-check records (`supply.credentials`, `supply.licenses`, `supply.insurance_policies`, `supply.background_checks`, `supply.evidence_objects`) blocked by OD-W3-09, every other record blocked by OD-SUP-RET-01 (founder with counsel, Wave 3 register). No retention job purges them; a trigger refuses DELETE only on `supply.trades`, `supply.skills` and `supply.contractor_agreement_acceptances` (elsewhere no trigger refuses DELETE, although an in-schema foreign key may still refuse deleting a parent while child rows exist), and the domain's own replace commands still delete a technician's previous skills, equipment expertise, job preferences, minimum tickets and availability, and a contractor's or technician's previous service zones. `supply.aggregate_operations` keeps its active class (FIX-SUP-004 D-12).
- **Section 10, consumed events.** `ACCOUNT_ERASURE_REQUESTED` (Customer & Identity, v1), by the consumer `marketplace-supply.erasure-held-report` under its own registered system actor (registry version 30), composed in `fixora-worker` with the other Supply consumers.
- **What it does.** One audit row `account-erasure.held` on the user, per intent and generation, whose summary (`account-erasure-held.v1`, the shape shared with Service Execution and Operations) lists every Supply table from the retention registry: `HELD` with the class's blocking decision for a deferred class, `EXPIRES` with its window for an active one (today only `supply.aggregate_operations`), and `erased: 0`. It reads and writes no `supply` row and publishes no event. A redelivery, and a second event for the same intent and generation, write nothing (two consumer markers in `platform.idempotency_records`).
- **What stays open.** The erasure half of G-SUP-DEL-1: what an account deletion does to a technician's or contractor's records waits for OD-W3-09 and OD-SUP-RET-01 and blocks real customers. The report is per table, never per row or per person, and never content; account erasure stays switched off for real people meanwhile (`docs/runbooks/account-erasure.md`).

# Amendment 2026-12-25: FIX-OPSW-007 (the record of a change to the available times)

Owner decision 2026-12-25, statement 3 (`docs/01-business/founder-decisions/owner-decision-2026-12-25-three-answers.md`). The text above is unchanged and reads together with this note. It adds no command, route, event, table or permission (`docs/implementation/FIX-OPSW-007-plan.md` section 15).

- **The staff reason.** `SetAvailability` (section 7) by staff needs a reason code from a fixed list, `TECHNICIAN_AVAILABILITY_REASONS`. The codes are an engineering proposal. The technician's own change asks for none and refuses one.
- **Section 15, audit.** The audit row of `SetAvailability` holds the times before and after, at most 200 in each summary beside the true count, and the staff reason. This replaces "counts and versions only" of the FIX-SUP-006 build. The event still carries a count only. Who may read the row, and how long it is kept, are unchanged.

# Amendment 2026-12-28: C-10 (two trade reads for other domains)

The text above is unchanged and reads together with this note. The public facade gains `tradeIdOfCode` (a retired trade included: a booked job keeps its trade) and `activeTradeExists` (for something new). Both answer ids only and write nothing.

# Amendment 2026-12-29: the technicians of a trade and area, for Fulfillment's staff list

Recorded under the owner's standing delegation for specification amendments (2026-11-03). It adds no command, event, table, route or permission.

- **In-process read, no route.** `techniciansForArea`, a second form of `ListEligibleTechnicians` for Marketplace Fulfillment: the `ACTIVE` technicians of a trade whose zones cover an area by Supply's own coverage rule, oldest record first, up to the limit asked for, each with the legal name of the company. It says when there may be more. It decides no eligibility and carries no user, person's name, contact, credential or zone. A failed read rejects and is never read as "none".

# Amendment 2026-12-29: independence behind a credential decision (G-OPS-006-4)

**Recorded under the owner's standing delegation for specification amendments (2026-11-03), as the recommended option taken under the part-owner's standing instruction. No command, state, event, error code, permission or migration is added.**

- **Independence.** `VerifyCredential` and `RejectCredential`: when the decision is an approved manual action, invariant 4 is asked about the person who proposed it and the one who authorized it too, as about the one who executes it. Operations hands over their ids; Supply decides. The refusals are the ones that exist: `SUPPLY_SELF_APPROVAL_REFUSED`, and `SUPPLY_DECIDER_SCOPE_UNKNOWN` when a scope cannot be read.

# Amendment 2026-12-30: two days in the technician answers

**Recorded under the owner's standing delegation for specification amendments (2026-11-03). No command, state, event, error code, permission, table or migration is added.**

- **What is added.** The technician record (`TechnicianResponse`) and the rows of the credential review queue (`TechnicianActivationReviewResponse`) also carry `created_at` and `profile_started_at`. Both were already stored: the day of the technician row, and the day of its service profile, which `startProfile` writes. The people who may read these answers are unchanged.
- **What they mean.** `created_at` is when the company made the place by inviting. `profile_started_at` is when a person started the profile, and null while nobody has. An invitation is not tied to a place: who starts first takes the oldest open place, so `created_at` is never the day a certain person was invited, and no screen may say it of a person.
- **On the screens.** Fixora stores no person's name (register OD-CON-004-02, still open). The contractor app and the Operations app say "Profile started" with its day, or "Open place, made" while nobody has started, with the short code behind it. The contractor app asks the company to check the code with the person, who sees it on their profile, under Reference for support.
- **What is not added.** No name, email or phone number of a technician, a member of a company or a homeowner.
- **The company's legal name.** The review queue still answers with the company's id only. The Operations app reads the name with the company's own read, for staff who hold `contractor.read`; others see the code.
