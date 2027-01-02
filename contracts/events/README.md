# contracts/events

The machine-readable canonical event contracts (FIX-EVT-001). Validated by
`@fixora/platform-events`: `pnpm events:validate` from the root, and the contract suite under
`pnpm test:contract` and `pnpm test`, so the CI gate refuses a pull request that breaks them.

| File                                | Role                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `registry.json`                     | Every catalogued event identity (constant, type, owner, version, classification) with a `status`: `pending` until its owning domain registers a contract, `registered` once `payload_schema` and `examples` exist, plus the `pii_classification` and `retention_class` of a registered event (below). Mirrors `docs/05-platform/canonical-event-registry.yaml`; `scripts/event-registry-mirror.test.mjs` fails on any drift |
| `registry.schema.json`              | The shape of `registry.json`                                                                                                                                                                                                                                                                                                                                                                                                |
| `envelope.v1.schema.json`           | The canonical envelope, version 1: fourteen required fields, nothing else (Catalog section 3; Day-4 section 13.1 for the flat `actor_type` and `actor_id`)                                                                                                                                                                                                                                                                  |
| `<owner>/<fact>.v<n>.schema.json`   | A registered event's payload schema (JSON Schema 2020-12, strict: no unknown keywords, formats limited to `uuid` and `date-time`)                                                                                                                                                                                                                                                                                           |
| `<owner>/<fact>.v<n>.examples.json` | At least one complete envelope that validates against the envelope schema, the registry and the payload schema; the contract suite re-validates every example                                                                                                                                                                                                                                                               |

## Rules

- **Naming.** `event_type` is `fixora.<owner with - as _>.<constant in lower case>`; the loader
  refuses anything else (`EVT_REGISTRY_NAMING`). Nothing is renamed automatically.
- **One version, one schema.** A breaking change is a new `version` entry with its own schema and
  examples; an old version is never repurposed (Catalog section 5). The loader and validator already
  support several versions of one type; the first second-version entry also needs a matching entry
  in `docs/05-platform/canonical-event-registry.yaml` and a change to `scripts/validate-workspace.mjs`,
  which keyed the catalog by constant alone, in the requirement that first needs it (FIX-SVC-006 did
  both, below).
- **The actor is an ADR-0012 actor.** `actor_type` is `user`, `system` or `anonymous`, never a
  role name (envelope schema). `actor_id` must fit it, which the validator checks against the
  system-actor registry `contracts/schemas/system-actors.json` (`EVENT_ACTOR_INVALID`): `user` is
  the internal User id and never a registry id, `system` a registered entry other than `anonymous`,
  `anonymous` the registry's single `anonymous` entry. An operations agent acting on a homeowner's
  case is `user` with the agent's own id (FIX-ID-001).
- **Metadata agrees with the registry.** `metadata.producer` is the owner; `metadata.schema` is
  `<event_type>.v<event_version>`. The validator checks both.
- **Payloads are facts, not rows.** Identifiers and business facts only: no secrets, documents,
  media or aggregate dumps (Catalog section 10). Examples use conspicuous fixture identifiers.
- **Fail closed.** A tree with any finding does not load; a candidate event with any issue is not
  an event. Findings and issues carry codes and JSON pointers, never values.

## Registering an event

1. Add `<owner>/<fact>.v1.schema.json` and `<owner>/<fact>.v1.examples.json` under the owning
   domain's directory.
2. Change the entry in `registry.json` to `"status": "registered"` with the two paths, its
   `pii_classification` and its `retention_class` (below).
3. Add the payload type to `@fixora/event-types`, or to the owning domain's `./events` entry when
   the requirement places it there (FIX-RISK-004 did; FIX-HOME-004 uses `@fixora/event-types` and
   re-exports the types from the domain entry, so both paths agree).
4. Run `pnpm events:validate` and `pnpm test:contract`.

The first registered event is `fixora.customer_identity.consent_granted` v1 (decision D6). FIX-RISK-004
registered `fixora.trust_risk.policy_version_activated` and `fixora.trust_risk.policy_version_retired`
v1, with their payload types in the owning domain's `src/contracts/events.ts` (the requirement's
step 3), not in `@fixora/event-types`. FIX-HOME-004 registered the seven Wave 1 Home Intelligence
events (`fixora.home_intelligence.property_created` first) and the two metadata fields below.
FIX-RISK-006 registered `fixora.trust_risk.risk_finding_created` v1 (payload type in the Trust & Risk
`./events` entry), the event of the `RISK_FINDING_CREATED` finding; its consumer counterpart is the
Diagnosis `fixora.diagnosis_ai.safety_escalated` event (FIX-DIAG-004), read by
`trust-risk.safety-escalated`.

## Customer & Identity events (FIX-ID-004)

Twenty-two v1 events under `customer-identity/` (producer `customer-identity`), identifiers only, `additionalProperties: false`: `USER_REGISTERED`, `USER_VERIFIED`, `USER_SUSPENDED`, `USER_CLOSED`, `USER_REINSTATED`, `HOUSEHOLD_CREATED`, `HOUSEHOLD_MEMBER_INVITED`, `HOUSEHOLD_MEMBER_JOINED`, `HOUSEHOLD_OWNER_PROMOTED`, `PROPERTY_ACCESS_GRANTED`, `PROPERTY_ACCESS_REVOKED`, `CONSENT_GRANTED` (type restricted to the five FIX-ID-001 consent types), `CONSENT_WITHDRAWN`, `TERMS_ACCEPTED`, `COMMUNICATION_PREFERENCE_CHANGED`, `ROLE_ASSIGNED`, `ROLE_REVOKED` and the account-deletion trigger `USER_DELETION_DUE`. FIX-ID-006 Part A adds two (proposed amendment A-5; identifiers and an instant only): `ACCOUNT_DELETION_REQUESTED` and `ACCOUNT_DELETION_CANCELLED`. FIX-ID-006 Part C adds `PRIVACY_EXPORT_REQUESTED` and `PRIVACY_EXPORT_READY` (the export; ids and an instant only). FIX-ID-006 Part B adds `ACCOUNT_ERASURE_REQUESTED` (ADR-0017 phase 1: the erasure intent, ids and a closed reason only). FIX-ID-007 adds four (registered by the dated amendment of 2026-11-07): `ORGANIZATION_MEMBERSHIP_STARTED`, `ORGANIZATION_MEMBERSHIP_ENDED` (`end_cause`: `removed` or `account_closed`), `ORGANIZATION_INVITATION_CREATED` and `ORGANIZATION_INVITATION_ACCEPTED`: identifiers, role keys and the expiry only, never the link, the secret or its hash.

## Diagnosis & AI events (FIX-DIAG-004 Part A)

Fourteen v1 events under `diagnosis-ai/` (producer `diagnosis-ai`, aggregate `DiagnosticCase`),
identifiers, closed statuses and counts only, `additionalProperties: false`: `DIAGNOSTIC_CASE_CREATED`,
`DIAGNOSTIC_CASE_SUBMITTED`, `MEDIA_UPLOAD_AUTHORIZED`, `MEDIA_UPLOADED`, `MEDIA_PROCESSING_COMPLETED`,
`AI_ANALYSIS_STARTED`, `AI_ANALYSIS_COMPLETED`, `MORE_EVIDENCE_REQUESTED`, `SAFETY_ESCALATED`,
`HUMAN_REVIEW_REQUESTED`, `HUMAN_REVIEW_COMPLETED`, `DIAGNOSTIC_RESULT_READY`,
`PRELIMINARY_SCOPE_CREATED` and `ESTIMATE_CREATED`. Payload types are in `@fixora/event-types`
(`diagnosis-ai.ts`) and re-exported by the domain's `./events` entry. All fourteen are `INTERNAL`
with `retention_class` `delivered-outbox-event`. `MEDIA_PROCESSING_COMPLETED` is appended by the media
commands of FIX-DIAG-006 (its v1 schema fit the model and is unchanged); the other thirteen are appended
by the commands of FIX-DIAG-002. Events of one
transition share a `case_version` and are not ordered among themselves.

## Deletion protocol events (FIX-DIAG-008, ADR-0017)

Five v1 events, identifiers and closed values only, `INTERNAL`, `retention_class` `delivered-outbox-event`: `DIAGNOSIS_MEDIA_DELETION_REQUESTED` (aggregate `DeletionIntent`; the intent, its generation, the user, the scope and reason, the requested-at) and `DIAGNOSIS_MEDIA_DELETED` (no user) from `diagnosis-ai`; `TRUST_RISK_DELETION_VETOED`, `TRUST_RISK_DELETION_CLEARED` (with `window_ends_at`) and `TRUST_RISK_DELETION_REOPENED` from `trust-risk` (aggregate `DeletionDecision`; `source_domain` names the deleting domain). Their constants are the catalog's; the type follows the naming rule, so the Trust & Risk types read `fixora.trust_risk.trust_risk_deletion_*`. Payload types are in `@fixora/event-types`.

## Waitlist deletion event (FIX-HOME-007, ADR-0017)

One v1 event, identifiers and closed values only, `INTERNAL`, `retention_class` `delivered-outbox-event`: `HOME_WAITLIST_DELETION_REQUESTED` (aggregate `WaitlistDeletionIntent`; the intent, its generation, the user, the reason `CONSENT_WITHDRAWN` or `ACCOUNT_DELETION` and the requested-at; never a ZIP code). Trust & Risk answers with the existing `TRUST_RISK_DELETION_*` events, which name the domain by `source_domain`.

## Marketplace Supply events (FIX-SUP-004)

Fourteen v1 events under `marketplace-supply/` (producer `marketplace-supply`; aggregates `Contractor`,
`Technician` and `Credential`), identifiers, closed statuses, versions, counts, opaque codes and
instants only, `additionalProperties: false`: `CONTRACTOR_CREATED`, `TECHNICIAN_INVITED`,
`TECHNICIAN_CREATED`, `CREDENTIAL_SUBMITTED`, `CREDENTIAL_VERIFIED`, `CREDENTIAL_REJECTED`,
`CREDENTIAL_EXPIRING`, `CREDENTIAL_EXPIRED`, `INSURANCE_RECORDED`, `TECHNICIAN_APPROVED`,
`TECHNICIAN_ACTIVATED`, `TECHNICIAN_SUSPENDED`, `TECHNICIAN_AVAILABILITY_CHANGED` and
`SERVICE_ZONE_CHANGED`. Payload types are in `@fixora/event-types` (`marketplace-supply.ts`) and
re-exported by the domain's `./events` entry. All fourteen have `retention_class`
`delivered-outbox-event`; the five credential events, `INSURANCE_RECORDED` and `TECHNICIAN_SUSPENDED`
are `CONFIDENTIAL` (they hold a caller-typed `credential_code` or `reason_code`, pattern-checked only),
the other seven `INTERNAL`. No payload carries a licence number, a policy number, a carrier or legal
name, an object key or a link. The two expiry events come from the scans (system actors
`supply.credential-expiration-scan` and `supply.insurance-expiration-scan`, system-actor registry
version 11); the others from the commands of FIX-SUP-002. Events of one transaction share a version
and are not ordered among themselves. `ELIGIBILITY_BLOCK_CREATED` and `_CLEARED` were `pending` until
their producer, Trust & Risk, registered the contracts (FIX-RISK-010, below); Supply's consumers read no
payload field.

## Marketplace Fulfillment events (FIX-FUL-004)

Fourteen v1 events under `marketplace-fulfillment/` (producer `marketplace-fulfillment`; aggregates
`ServiceRequest`, `JobOffer`, `Appointment` and `Assignment`), identifiers, closed statuses, a count and
instants only, `additionalProperties: false`, every field required: `SERVICE_REQUESTED`,
`MATCHING_STARTED`, `MATCH_CANDIDATES_GENERATED`, `JOB_OFFERED`, `JOB_ACCEPTED`, `JOB_DECLINED`,
`JOB_OFFER_EXPIRED`, `TECHNICIAN_ASSIGNED`, `APPOINTMENT_SCHEDULED`, `APPOINTMENT_RESCHEDULED`,
`APPOINTMENT_CANCELLED`, `TECHNICIAN_EN_ROUTE`, `TECHNICIAN_ARRIVED` and `MANUAL_DISPATCH_REQUIRED`.
Payload types are in `@fixora/event-types` (`marketplace-fulfillment.ts`) and re-exported by the
domain's `./events` entry. All fourteen have `retention_class` `delivered-outbox-event`;
`SERVICE_REQUESTED` is `CONFIDENTIAL` (it holds the requester, the property and the diagnostic case by
reference), the other thirteen `INTERNAL`. No payload carries an address, a postal code, a name, a phone
number, coordinates, the homeowner's availability windows or free text. Each event is appended in the
transaction of its state change by the outbox transition sink; events of one transaction share a
correlation and are not ordered among themselves (`APPOINTMENT_RESCHEDULED` names its replacement).
`SERVICE_REQUEST_CANCELLED` (named by the specification's consumed list, produced by none: ambiguity A-1) is **not** registered and not consumed: exactly fourteen events, no consumer without a producer. FIX-FUL-008 added two **optional** fields to `MANUAL_DISPATCH_REQUIRED` v1, a compatible additive change in the same version (canonical event catalog section 5; no consumer is implemented, Operations declares a planned one in `domains/operations/manifest.yaml:66`), always together: `ended_assignment_id` and `assignment_end_reason` (`STAFF_TAKEOVER`), present only when the move into manual dispatch ended an assignment, which only the staff takeover does.

**`REQUEST_CLOSED_BEFORE_WORK` (G-FUL-002-1, Q7a).** Version 1, the fifteenth event of this
domain, with the rules of the fourteen above and `INTERNAL`: staff closed a request before any work
started. It says the request, its state, one of two reason codes and the instant. Engagement tells the
homeowner from it. A cancellation by the homeowner still publishes no event of the request.

**`HOMEOWNER_QUESTION_ASKED` (G-ID-009-4, part 2).** Version 1, the sixteenth event of this domain,
`INTERNAL`: staff asked the homeowner in the app if Fixora should go on looking. It says the request and
the instant, and never the question. No state moves. Engagement tells the homeowner from it. The answer
publishes no event.

## Service Execution events (FIX-SVC-004)

Fifteen v1 events under `service-execution/` (producer `service-execution`; aggregates `WorkOrder`,
`TechnicianFinding`, `ScopeChange`, `WorkTask`, `InstalledPart`, `CompletionEvidence`,
`CustomerSignoff` and `ServiceOutcome`), identifiers, closed codes, counts and instants only,
`additionalProperties: false`, every field required: `WORK_ORDER_CREATED`, `WORK_ORDER_ACCEPTED`,
`TECHNICIAN_FINDING_RECORDED`, `SCOPE_CONFIRMED`, `SCOPE_CHANGE_REQUESTED`, `SCOPE_CHANGE_APPROVED`,
`SCOPE_CHANGE_REJECTED`, `WORK_STARTED`, `WORK_TASK_COMPLETED`, `PART_INSTALLED`,
`COMPLETION_EVIDENCE_ATTACHED`, `WORK_COMPLETED`, `CUSTOMER_SIGNED_OFF`, `SERVICE_OUTCOME_RECORDED` and
`WORK_ORDER_CLOSED`. Payload types are in `@fixora/event-types` (`service-execution.ts`) and re-exported
by the domain's `./events` entry. All fifteen have `retention_class` `delivered-outbox-event`;
`SCOPE_CHANGE_APPROVED`, `SCOPE_CHANGE_REJECTED` and `CUSTOMER_SIGNED_OFF` are `CONFIDENTIAL`, the
other twelve `INTERNAL`. The rule is the Marketplace Fulfillment precedent (FIX-FUL-004 D-5, above): a
payload that holds a homeowner's Customer & Identity user id by reference is `CONFIDENTIAL`, as
`SERVICE_REQUESTED` holds `requester_user_id`; these three hold the homeowner who decided or signed
off, the approval actor Catalog section 17 asks scope events to carry. A technician id alone stays
`INTERNAL`, as in every Fulfillment event. `WORK_COMPLETED.evidence_ids` carries no `maxItems`: no
platform event rule requires an array bound, and the number of evidence files per work order is
undecided (OD-SVC-002-01: no total is applied and none is invented). No payload carries a work description, finding text, part description,
make, model or serial number, a summary, an object key or bucket, a price or an address. Each event is
appended in the transaction of its state change by the outbox transition sink. Marketplace Fulfillment
consumes `WORK_COMPLETED` (it ends the assignment); Service Execution consumes `TECHNICIAN_ASSIGNED`
and `TECHNICIAN_ARRIVED`. `PAYMENT_AUTHORIZED` and `CLAIM_OPENED`, named by the specification's consumed
list, stay `pending` with no producer and no consumer until Wave 6.

**Version 2 of two scope events (FIX-SVC-006; founder round 18, correction W6-C4).** `SCOPE_CONFIRMED`
and `SCOPE_CHANGE_APPROVED` are published at version 2 (`*.v2.schema.json`): the version 1 payload plus
`approved_total`, the total of the named scope version's technician-confirmed price as the ADR-0018 M-7
object (positive, `{ amount_minor, currency }`), `null` for a version recorded without a price; never
the price lines. Version 2 is published for every confirmation and approval, so a consumer reads one
version. Version 1 of both stays `registered`, so events already delivered still validate, and is no
longer published: nothing consumed it, so no dual publishing was planned (Catalog section 26).
`SCOPE_CONFIRMED` version 2 is `CONFIDENTIAL` (it carries a price), `SCOPE_CHANGE_APPROVED` version 2
stays `CONFIDENTIAL`. These are the first second-version entries of the catalog: the entries in
`docs/05-platform/canonical-event-registry.yaml` and the change to `scripts/validate-workspace.mjs`
(a constant appears once per version, every version with the same owner) came with them, as the rule
above asks. Every other payload, `SCOPE_CHANGE_REJECTED` included, still carries no amount.

**Version 2 of `PART_INSTALLED` and `PROPERTY_FACT_CONFIRMED` (FIX-SVC-008; owner round 22, G-HOME-008-1
remedy (a)).** `PART_INSTALLED` version 2 is version 1 plus `service_request_id`, `equipment_id` and the
part's `manufacturer`, `model_number` and `serial_number` as stored (each nullable): `CONFIDENTIAL`, so a
consumer never logs them. It is published for every part; version 1 stays `registered` and is no longer
published. Its consumers (Home Intelligence's `home-intelligence.part-installed` and
`home-intelligence.part-installed-equipment-facts`) list both versions in the same change.
`PROPERTY_FACT_CONFIRMED` v1 (`home-intelligence`) is registered from `pending`: the confirmed fact, its
status and source, subject and attribute key, and the fact it superseded with its previous status;
`INTERNAL`, never a value.

**`WORK_ORDER_CANCELLED` (G-COM-004-1 step 1; owner decision 2026-12-24).** Version 1, the sixteenth
event of `service-execution`, aggregate `WorkOrder`, `INTERNAL`: `work_order_id`, `service_request_id`,
`state` (`CANCELLED`), `cause` (`REJECTED_SCOPE_CHANGE`, `SUPERSEDED` or `ASSIGNMENT_ENDED`) and
`cancelled_at`. It is written in the transaction of every move into `CANCELLED`. It never carries the
staff reason. Its consumers are the Operations timeline (FIX-OPS-004 D-14) and Commerce
(`commerce.work-order-cancelled`, G-COM-004-1 step 3), which frees the card hold.

**`PAYMENT_AUTHORIZATION_VOIDED` (G-COM-004-1 step 3; ADR-0023).** Version 1, producer `commerce`,
aggregate `Payment`, `CONFIDENTIAL`: the payment, its work order, the amount that was held and `state`
(`VOIDED`). The whole card hold was freed and nothing was charged. It carries no fee, reason or provider
reference. Its one consumer is the Operations timeline.

**`PAYEE_SETUP_REQUESTED` (FIX-CON-013 Part 3).** Version 1, producer `commerce`, aggregate `Payee` (the
company), `CONFIDENTIAL`: the company and the instant. The company's administrator or a staff member
asked for the payment setup or for a new address of it. It is written before the provider is asked, so
it never says that an address was given. Its one consumer is Engagement
(`engagement.payee-setup-requested`), which tells every administrator of the company. It names no case
subject, so the Operations timeline does not read it.

**`WORK_STOPPED_UNFINISHED` (G-FUL-002-1 step 3).** Version 1, the seventeenth event of
`service-execution`, aggregate `WorkOrder`, `INTERNAL`: `work_order_id`, `service_request_id` and
`assignment_ended_at`. Work had started and its assignment ended before the work was completed. It is
written once for each work order by the consumers of `WORK_STARTED` and `APPOINTMENT_CANCELLED`. It
never carries why the visit ended. Operations opens a `SERVICE_RECOVERY` case from it.

**`WORK_COMPLETED_IN_ENDED_VISIT` (G-FUL-002-1 step 3).** Version 1, the eighteenth event of
`service-execution`, with the same aggregate, class and fields. The work was completed in the instant
in which its visit was ended. Operations opens a `SERVICE_RECOVERY` case: the work is finished, and
nobody else is to be sent.

## Trust & Risk eligibility block events (FIX-RISK-010)

`fixora.trust_risk.eligibility_block_created` and `_cleared` v1 under `trust-risk/` (producer
`trust-risk`, aggregate `EligibilityBlock`), `additionalProperties: false`, every field required, payload
types in the Trust & Risk `./events` entry. Both are **`INTERNAL`** with retention class
`delivered-outbox-event`: they carry identifiers (block, technician or contractor, credential, source
event), instants and members of closed sets (subject type, block and clear reason codes) only, and no
caller-typed string, which is why the classification rule of FIX-SUP-004 (classify by what the payload
carries) gives a lower class than the credential events they follow. If a reason vocabulary is ever
opened, the event moves to a new version classified `CONFIDENTIAL`. The producer is Trust & Risk's
`CreateEligibilityBlock` and `ClearEligibilityBlock`; the block is created from `CREDENTIAL_EXPIRED` by
the consumer `trust-risk.credential-expired` (system actor of the same name, system-actor registry
version 12).

## Trust & Risk incident event (FIX-RISK-007)

`fixora.trust_risk.incident_opened` v1 under `trust-risk/` (producer `trust-risk`, aggregate
`Incident`), `additionalProperties: false`, every field required, payload type in the Trust & Risk
`./events` entry. It is **`CONFIDENTIAL`** with retention class `delivered-outbox-event`: the payload
carries identifiers (incident, work order, service request, policy version), an instant and a reason
code that is a member of the approved list of a `trust-risk.incident-reasons` policy version (OD-W5-14),
an upper-case token but not a schema enumeration, and it ties a safety or loss event to a work order.
No description, severity, party id, media or evidence. The producer is Trust & Risk's `OpenIncident`,
called only by a staff member; no consumer exists, and nothing follows automatically.

## Trust & Risk complaint events (FIX-RISK-008)

`fixora.trust_risk.complaint_opened` v1 and `fixora.trust_risk.complaint_resolved` v1 under
`trust-risk/` (producer `trust-risk`, aggregate `Complaint`), `additionalProperties: false`, every
field required, payload types in the Trust & Risk `./events` entry. Both are **`CONFIDENTIAL`** with
retention class `delivered-outbox-event`: the payload carries identifiers (complaint, work order,
service request, policy version), a closed subject kind (the job, the technician on it or the
contractor on it) and a category code that is a member of the approved list of a
`trust-risk.complaint-categories` policy version (OD-W6-15), an upper-case token but not a schema
enumeration, and it ties a complaint to a work order. No description, severity, party id, media or
evidence. The producers are Trust & Risk's `OpenComplaint` and `ResolveComplaint`, called only by a
staff member; no consumer exists, and nothing follows automatically.

## Trust & Risk claim events (FIX-RISK-009)

`fixora.trust_risk.claim_opened`, `fixora.trust_risk.claim_decided` and
`fixora.trust_risk.claim_closed` v1 under `trust-risk/` (producer `trust-risk`, aggregate `Claim`),
`additionalProperties: false`, every field required (`incident_id` may be null), payload types in the
Trust & Risk `./events` entry. All three are **`CONFIDENTIAL`** with retention class
`delivered-outbox-event`: they carry identifiers (claim, work order, service request, incident,
policy version), a status and, once decided, an outcome code that is a member of the approved list of
a `trust-risk.claim-outcomes` policy version (OD-W6-16), and they tie a damage or injury claim to a
work order. No description, category, amount, party id, media or evidence content. The producers are
Trust & Risk's `OpenClaim`, `DecideClaim`, `CloseClaim` and (since the withdrawal) `WithdrawClaim`, called only by staff. Consumers:
Marketplace Supply's `supply.claim-opened` (records nothing, FIX-RISK-009 D-13) and, later,
Commerce's payout hold (FIX-COM-004).

**Version 2 of `CLAIM_CLOSED` (FIX-RISK-009 withdrawal; founder round 31, OD-RISK-009-05 option A).**
`claim_closed.v2.schema.json` is the version 1 payload with `outcome_code` and `policy_version_id`
nullable and a required `closed_reason`: `DECIDED` carries both codes, `WITHDRAWN_IN_ERROR` (a claim
withdrawn from `OPEN` or `EVIDENCE_GATHERING`, founder round 25, OD-RISK-009-04) carries neither (a
`oneOf` refuses any other pairing). `CONFIDENTIAL`, `delivered-outbox-event`. Commerce's
`commerce.claim-closed` reads versions 1 and 2 through one handler (it reads only the three ids). The
withdrawal plan's Part A registered version 2 and moved the consumer; Part B publishes version 2 for
every close (`CloseClaim` with `DECIDED`, `WithdrawClaim` with `WITHDRAWN_IN_ERROR`) and is deployed
only after Part A's worker is live (a worker that does not list a version records it as a contract
violation and its sweep settles the row; `docs/runbooks/claim-withdrawal.md`). Version 1 is retired:
no longer published (`RETIRED_TRUST_RISK_EVENTS`), still registered so delivered events validate.

**Version 2 of `RECONCILIATION_EXCEPTION_CREATED` (G-COM-004-9).**
`commerce/reconciliation_exception_created.v2.schema.json` is the version 1 payload with `payment_id`
nullable and five more kinds for a provider report that matches no payment (`UNMATCHED_AUTHORIZATION`,
`UNMATCHED_CAPTURE`, `UNMATCHED_REFUND`, `UNMATCHED_DISPUTE`, `UNMATCHED_PAYOUT`), which always carry a
null `payment_id`; so does `PAYEE_NOT_READY` (G-COM-002-7, 2026-12-29), about a company's account, and `UNREADABLE_PROVIDER_EVENT` (G-COM-006-3, 2026-12-29), about events of the provider that cannot be read. `CHARGED_JOB_ENDED` (G-COM-002-27, 2026-12-30) names its payment. Five kinds name a payment whose company's pay waits for an owner's rule (`PAY_WAITS_CHARGE_DIFFERS`, `PAY_WAITS_UNFINISHED_JOB`, `PAY_WAITS_DISPUTE_LOST`, `PAY_WAITS_DISPUTE_UNSETTLED`, `PAY_WAITS_REFUND_PAID`; FIX-COM-005, 2026-12-30), and `PAY_WAITS_REFUND_UNCLEAR` one whose company's pay waits for a refund that may have been paid. `HOLD_ENDS_SOON` and `HOLD_LAPSED` (G-COM-006-1, 2026-12-31) name a payment whose card hold was not charged and ends soon, or ended. `CONFIDENTIAL`, `delivered-outbox-event`. The Operations timeline reads versions 1
and 2; an event with no payment names no case subject and adds no entry. Commerce publishes
version 2 for every item and is deployed only where the worker that reads it is live and every older
one has stopped: an older worker refuses the event and its sweep settles the row
(`docs/implementation/G-COM-004-9-plan.md` section 6). Version 1 is retired: no longer published
(`RETIRED_COMMERCE_EVENTS`), still registered so delivered events validate.

## Operations case events (FIX-OPS-004 Part A1)

`fixora.operations.ops_case_created`, `ops_case_assigned`, `ops_case_escalated`, `ops_case_resolved`
and `ops_case_closed` v1 under `operations/` (producer `operations`, aggregate `OpsCase`),
`additionalProperties: false`, every field required (`ops_queue_id` and `previous_assignment_id`
may be null), payload types in the Operations `./events` entry. All five are **`CONFIDENTIAL`** with
retention class `delivered-outbox-event`: they carry identifiers (case, queue, assignment, assignee,
escalation and, on creation, the subject record of another domain), the case kind, a closed reason
code, the state and the case version. Never note text, a subject's own detail or contact data. The
producers are the Operations case commands (staff) and, for `ops_case_created`, the Operations case
intake consumers (registered system actors; the outbox fills `causation_id` from the consumer's unit of work, which is the failure signal's event id). No consumer
exists yet. `SLA_AT_RISK` stays `pending` while no SLA target exists (OD-W8-05).

FIX-OPS-004 Part C registers `fixora.operations.manual_action_proposed`, `manual_action_executed` and
`manual_action_failed` v1 the same way (aggregate `ManualAction`, **`CONFIDENTIAL`**,
`delivered-outbox-event`): the action, its case, kind, target by reference and version; the proposal
adds the reason code, the state and the case version, the finish the state (`SUCCEEDED`, or `FAILED` /
`REJECTED` on the failed event), the execution operation id and the owning domain's outcome code. Never
the recorded input. Written by the proposal and by the recorded finish of the execution, each in its
own transaction; authorizing and claiming publish nothing.

## Registry metadata: `pii_classification` and `retention_class`

Canonical Event Catalog section 24 asks each registered entry for these two fields and leaves the
values to the owning domain. FIX-HOME-004 (decision D9) added them to `registry.schema.json`: both
are **required exactly when `status` is `registered`** and forbidden on a `pending` entry, which has
no payload to classify. Nothing in the registry decides a value; the owning domain records it when
it registers the contract, and the independent review of that requirement checks it.

- **`pii_classification`** is the Data Architecture section 9 classification (`PUBLIC`, `INTERNAL`,
  `CONFIDENTIAL`, `RESTRICTED`) of the personal data the **payload** may carry; the envelope's
  `actor_id` is governed by ADR-0012 R3 and FD-14 statement 3, not by this field. The readings
  FIX-HOME-004 recorded: `INTERNAL` when the payload holds internal identifiers, statuses and codes
  only (a user or household id resolves to a person only through Customer & Identity, whose link is
  erased on deletion while the id stays); `CONFIDENTIAL` when it carries a personal-data or
  property-data value, or a free-form string that could (contact data, an address part, a serial or
  model number, a fact value). A `RESTRICTED` payload would trigger the access restriction of
  Catalog section 28; none is registered. The stored row's class is the retention registry's
  (`delivered-outbox-event` is `CONFIDENTIAL` for the whole table), which a payload at or below that
  level is consistent with.
- **`retention_class`** is the `id` of a class in the FIX-DATA-007 retention registry
  (`platform/retention/src/registry.ts`), never a duration: the class points at the founder-decided
  window (FD-14 statement 8: a delivered outbox row is kept 30 days). Every registered event is
  stored in `platform.outbox_events` and nowhere else, so every entry names
  `delivered-outbox-event`; `platform/retention/src/event-registry.test.ts` holds the two registries
  together and fails on an unknown class.

Values recorded by FIX-HOME-004: the seven Home Intelligence events `INTERNAL`; the two Trust & Risk
policy-version events `INTERNAL` (FIX-RISK-004 hand-off H-1: no personal data);
`consent_granted` **provisionally** `CONFIDENTIAL`, because its `scope` and
`policy_or_terms_version` are free-form strings under the reading above; its owner, Customer &
Identity, sets the final value when FIX-ID-004 tightens that contract (FIX-HOME-004 hand-off H-1').
