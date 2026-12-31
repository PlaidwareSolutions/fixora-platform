# FIXORA
# Domain 9: Engagement
## Detailed Domain Architecture Specification

**Status:** Implementation architecture specification  
**Authority:** Subordinate to the Fixora Day-4 Target Architecture & Evolution Blueprint and approved ADRs; authoritative for the detailed backend contract unless superseded.  
**Deployment model:** Day-4 capable, Day-1 operable; initial modular monolith on Railway with PostgreSQL, Redis/BullMQ, Cloudflare R2 and Cloudflare edge.  
**Client model:** Homeowner PWA, Technician PWA, Operations Web, Contractor Web, Management Web consume client-neutral APIs.  
**Normative language:** MUST = required; MUST NOT = prohibited; SHOULD = expected default; MAY = optional/evidence-driven.

---


# 1. Mission and Boundary

Own transactional communications, templates, conversations, delivery attempts, suppressions, reviews and referrals. Growth decides who/why/when; Engagement decides how.

**Owning PostgreSQL schema:** `engagement`

This domain owns its entities, invariants, commands and authoritative state. Other domains MUST NOT write `engagement` tables directly.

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
| `Notification` | `engagement` | Authoritative domain entity |
| `MessageTemplate` | `engagement` | Authoritative domain entity |
| `TemplateVersion` | `engagement` | Authoritative domain entity |
| `Conversation` | `engagement` | Authoritative domain entity |
| `Message` | `engagement` | Authoritative domain entity |
| `DeliveryAttempt` | `engagement` | Authoritative domain entity |
| `PreferenceProjection` | `engagement` | Authoritative domain entity |
| `Suppression` | `engagement` | Authoritative domain entity |
| `Review` | `engagement` | Authoritative domain entity |
| `Referral` | `engagement` | Authoritative domain entity |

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
Notification:
CREATED -> QUEUED -> SENT -> DELIVERED
                    \-> FAILED -> RETRYING -> FAILED_FINAL

Review:
REQUESTED -> SUBMITTED -> MODERATED/PUBLISHED where applicable

Referral:
CREATED -> SHARED -> ATTRIBUTED -> QUALIFIED/EXPIRED
```

Every state transition MUST have an explicit command/operation and test. Controllers MUST NOT set status fields directly.

# 6. Non-Negotiable Invariants

1. Current canonical consent remains Customer & Identity; Engagement may maintain projections only.
2. Before non-essential delivery, current consent/preference/suppression is rechecked.
3. Delivery failure never rolls back the business transaction that triggered communication.
4. Templates are versioned so historical sends are reproducible.
5. Provider-specific IDs remain adapter metadata.
6. Critical communication failure may create Ops escalation.

# 7. Command Contract

| Command | Type | Contract |
|---|---|---|
| `CreateNotification` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `QueueNotification` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `SendMessage` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RecordDeliveryStatus` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `CreateConversation` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `SendConversationMessage` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `CreateTemplateVersion` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `CreateSuppression` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `RequestReview` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `SubmitReview` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |
| `CreateReferral` | Mutation | Idempotent when externally retryable; validates actor, policy and current state |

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
| `GetNotifications` | Query | Authorized projection/aggregate read |
| `GetConversation` | Query | Authorized projection/aggregate read |
| `ListMessages` | Query | Authorized projection/aggregate read |
| `GetDeliveryStatus` | Query | Authorized projection/aggregate read |
| `GetReview` | Query | Authorized projection/aggregate read |
| `GetReferral` | Query | Authorized projection/aggregate read |

Queries MUST enforce authorization and SHOULD return purpose-built DTOs rather than persistence entities.

# 9. Published Canonical Events

| Event | Initial version | Rule |
|---|---:|---|
| `NOTIFICATION_CREATED` | v1 | Published after authoritative state change where applicable |
| `NOTIFICATION_SENT` | v1 | Published after authoritative state change where applicable |
| `NOTIFICATION_DELIVERED` | v1 | Published after authoritative state change where applicable |
| `NOTIFICATION_FAILED` | v1 | Published after authoritative state change where applicable |
| `MESSAGE_SENT` | v1 | Published after authoritative state change where applicable |
| `MESSAGE_DELIVERED` | v1 | Published after authoritative state change where applicable |
| `REVIEW_REQUESTED` | v1 | Published after authoritative state change where applicable |
| `REVIEW_SUBMITTED` | v1 | Published after authoritative state change where applicable |
| `REFERRAL_CREATED` | v1 | Published after authoritative state change where applicable |
| `REFERRAL_QUALIFIED` | v1 | Published after authoritative state change where applicable |
| `SUPPRESSION_CREATED` | v1 | Published after authoritative state change where applicable |

All canonical events use the Fixora event envelope and are written to the outbox in the same transaction as the state change when atomicity matters.

# 10. Consumed Events

- `DIAGNOSTIC_RESULT_READY`
- `TECHNICIAN_ASSIGNED`
- `APPOINTMENT_SCHEDULED`
- `SCOPE_CHANGE_REQUESTED`
- `WORK_COMPLETED`
- `PAYMENT_CAPTURED`
- `PAYOUT_FAILED`
- `CAMPAIGN_SEND_REQUESTED`

Consumers are idempotent. Event consumption MUST NOT create hidden cross-domain write access.

# 11. Synchronous Dependencies

- Identity for current consent/preferences.
- Notification provider adapters.
- Trust & Risk for complaint/abuse moderation where needed.

Synchronous calls are reserved for information required to decide the current command. Non-critical enrichment SHOULD be asynchronous.

# 12. Persistence

Schema: `engagement`.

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

- `SendNotification`
- `RetryDelivery`
- `ProcessProviderDeliveryWebhook`
- `RequestReview`
- `ConversationRetention`

Jobs MUST define idempotency, retryability, timeout, backoff, terminal failure handling and Ops escalation.

# 17. Failure Model

Communication failures continue safely; critical failures surface to Ops. Never broaden contact eligibility to improve delivery.

Use stable machine-readable error codes. Provider/network ambiguity never becomes assumed success.

# 18. Security and Privacy

Messages may contain customer/service context; minimize sensitive payloads in provider templates and logs.

Authorization is server-side. Logs MUST avoid secrets and unnecessary sensitive data.

# 19. Observability

Required context where relevant:

```text
service_name
domain=engagement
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

Operations may invoke approved commands but MUST NOT directly edit `engagement` tables.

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

Can remain platform module initially; separate when channel volume or messaging ownership requires independent scale.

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

# Amendment 2026-11-24: FIX-ENG-001 (founder round 19)

Recorded under founder round 19, OD-W7-01 option A (correction W7-C11: the specification amendments land as dated notes with wording closed at planning; `docs/01-business/founder-decisions/founder-round-19.md`). The text above is unchanged and reads together with this note. The note adds no entity, state, command or event; it records what round 19 decided and what the FIX-ENG-001 plan (`docs/implementation/FIX-ENG-001-plan.md`, decisions D-2, D-4, D-9, D-11) therefore did not build.

- **Entities of section 3 not built in Wave 7.** `Conversation` and `Message` are not built while OD-W7-11 (conversations) is open; its placeholder is "no conversation table, command or route". `Referral` is not built: round 19 moved referrals to Wave 9 with Growth (OD-W7-06). The section 3 table still lists them; each arrives with its decision.
- **Channels.** Round 19 (OD-W7-03) chose in-app plus email. The `engagement` schema holds only `IN_APP` and `EMAIL`; nothing exists for text messages or phone push. Email stays switched off until counsel answers (OD-W7-12) and a provider is chosen (OD-W7-15).
- **Section 5, the Review machine.** Round 19 (OD-W7-06 option A) decided private feedback to Fixora only: no star score, nothing published, nothing shown to the contractor as a rating. "Nothing published" rules out `PUBLISHED`. It does not by itself rule out moderation: section 11 names Trust & Risk moderation for complaints and abuse, and private feedback could need it. `MODERATED` is not built because no moderation flow for private feedback is decided; FIX-ENG-003 carries the question. The stored states are `REQUESTED` and `SUBMITTED`, and no review can be `SUBMITTED` until the founder names the feedback questions (OD-ENG-001-01).

# Amendment 2026-11-24: FIX-ENG-003 (state machines)

Recorded under the owner's standing delegation for specification amendments (2026-11-03) when FIX-ENG-003 was planned (`docs/implementation/FIX-ENG-003-plan.md`, decisions D-3 to D-11). The text above is unchanged and reads together with this note and the FIX-ENG-001 note. The note adds two arrows to the `Notification` machine of section 5 and no entity, command or event. The two arrows were ratified by the engineering lead on 2026-11-25.

```text
Notification:
RETRYING -> SENT
FAILED -> FAILED_FINAL
```

- **Why the two arrows.** As drawn, `RETRYING` has one exit, `FAILED_FINAL`, so a retry could never succeed although section 16 names `RetryDelivery`; and a failure that will not be retried would have to pass through `RETRYING`, a history entry that did not happen. `RETRYING -> SENT` is the retry being made; `FAILED -> FAILED_FINAL` is a failure that is not retried (a permanent failure, no retry configuration, or the retry budget spent). The drawn `RETRYING -> FAILED_FINAL` stays, for a retry abandoned because the recheck before delivery refused. The failure branch of section 5 starts at `SENT` (the requirement's reading of the drawing). No arrow leaves `DELIVERED` or `FAILED_FINAL`.
- **What `SENT` means.** An attempt was handed to the channel; the provider or the inbox may or may not hold it. Only an attempt whose recorded outcome is exactly `DELIVERED` moves the notification to `DELIVERED` (section 17). Outcomes are `DELIVERED`, `FAILED_TRANSIENT`, `FAILED_PERMANENT` and `UNKNOWN`, and an attempt's outcome is written once. A timeout, a lost answer or one not yet received records **no outcome**: the attempt stays open and a later provider fact may be recorded on it. `UNKNOWN` (and any code outside the list) is only a terminal provider answer that can never be mapped: a dead end for that attempt, never delivered and never failed; the notification stays `SENT` and is flagged for a person (what ends it is OD-ENG-003-01's lead item).
- **The recheck before delivery.** Every move into `SENT` rechecks suppression, consent and preference, read live from Customer & Identity; while "non-essential" is undecided (OD-W7-12, OD-W7-18) no notification is treated as essential. A notification withheld at its first send stays `QUEUED` (OD-ENG-003-01). No external message is sent while no quiet-hours configuration exists (OD-W7-10).
- **Review.** Only `REQUESTED -> SUBMITTED` is built, and it is refused until the founder names the feedback questions (OD-ENG-001-01). `PUBLISHED` is ruled out by round 19; `MODERATED` is not built while OD-ENG-003-02 (moderation of private feedback) is open. `Referral` has no machine in Wave 7.

# Amendment 2026-11-25: FIX-ENG-002 (application layer and inbox)

Recorded under the owner's standing delegation for specification amendments (2026-11-03) when FIX-ENG-002 was planned (`docs/implementation/FIX-ENG-002-plan.md`, decisions D-3 to D-19; outline A-3). The text above is unchanged and reads together with this note and the two earlier ones. It adds one command and one query for the in-app inbox, which section 8 lacks, and no state, arrow, entity or event.

- **Section 7, Command contract.** `MarkNotificationRead` (Mutation) marks one of the acting recipient's own delivered in-app notices read, once; it is not a state of section 5. Anyone else's notice, an unknown one and one not yet delivered answer alike (the requirement's "another person's id answers the same as a missing one").
- **Section 8, Query contract.** `GetUnreadNotificationCount` (Query) returns how many of the acting recipient's delivered in-app notices are unread. `GetNotifications` lists the acting recipient's own delivered in-app notices, newest first, one keyset page at a time.
- **Section 11, Synchronous dependencies.** "Identity for current consent/preferences" is the `ContactFacts` port over Customer & Identity's `GetContactFacts` (its amendment of 2026-11-25), read at decision time on the decision pool; a failure, a timeout or an unknown answer sends nothing (ADR-0011 S6). The `PreferenceProjection` never decides a send.
- **Sections 6 and 16, what the first send does.** `SendMessage` rechecks suppression, consent, preference and the quiet-hours configuration before any write. A refusal writes no attempt, leaves the notice `QUEUED` and records the reason in the audit log (OD-ENG-003-01's placeholder). The quiet-hours configuration is an input that is always empty while OD-W7-10 is open, so no email is sent. The in-app channel records its `DELIVERED` answer in its own transaction after the send commits. Retries (`RetryDelivery`) and their engineering configuration are FIX-ENG-004's.
- **What `DELIVERED` means on `IN_APP`.** The notice is listed by `GET /notifications` for its recipient; `read_at` records that the person saw it. A notice is therefore delivered in-app only to an `ACTIVE` account that can read its notifications and has switched the topic on (Customer & Identity answers `NOT_REQUIRED` for that basis, never a consent nobody gave; OD-ENG-002-01).
- **Not built in Wave 7, each with its decision.** `CreateConversation`, `SendConversationMessage`, `GetConversation`, `ListMessages` (OD-W7-11); `CreateReferral`, `GetReferral` (Wave 9, OD-W7-06). `SubmitReview` and `GetReview` exist server-side with no route: no answer can be stored and nothing is shown until the founder names the feedback questions (OD-ENG-001-01).

# Amendment 2026-11-25: FIX-ENG-004 (canonical events, consumers and jobs)

Recorded under the owner's standing delegation for specification amendments (2026-11-03) when FIX-ENG-004 was planned (`docs/implementation/FIX-ENG-004-plan.md`, sections 3 to 6, decisions D-1 to D-16). The text above is unchanged and reads together with this note and the three earlier ones. It records which events of sections 9 and 10 and which jobs of section 16 are built, and adds no entity, state, arrow, command or query.

- **Published events (section 9).** Six are registered (version 1) and written through the transactional outbox in the transaction of their state change: `NOTIFICATION_CREATED`, `NOTIFICATION_SENT` (with the basis delivery was permitted on: `RECORDED_CONSENT`, or `NOT_REQUIRED`, which is never a consent), `NOTIFICATION_DELIVERED` (only on an exact `DELIVERED` answer), `NOTIFICATION_FAILED` (an attempt's failure, or the final failure with its reason, escalated), `SUPPRESSION_CREATED` and `REVIEW_REQUESTED`. Payloads carry identifiers, closed codes and instants: never a recipient, wording, a provider reference or an address. `REVIEW_SUBMITTED` (no submission can exist, OD-ENG-001-01), `MESSAGE_SENT`, `MESSAGE_DELIVERED` (OD-W7-11), `REFERRAL_CREATED` and `REFERRAL_QUALIFIED` (Wave 9) stay unregistered. A notice flagged for a person publishes no event; it is an audit row.
- **Consumed events (section 10).** The notification catalogue of OD-W7-18 option A turns six events into in-app notices for the record's own person, created once per event, in the consumer's own transaction after the producer's commit, and only for a person who can read in-app notices: `DIAGNOSTIC_RESULT_READY`, `TECHNICIAN_ASSIGNED`, `APPOINTMENT_SCHEDULED`, `SCOPE_CHANGE_REQUESTED`, `WORK_COMPLETED` and, beyond the list above, `PRIVACY_EXPORT_READY` (FIX-ID-006 decision C11). Also consumed: `COMMUNICATION_PREFERENCE_CHANGED` (the projection, which never decides a send), `PRIVACY_EXPORT_REQUESTED` (Engagement's section of the privacy export, OD-ENG-001-02 option A), and, for account erasure under ADR-0017, `USER_DELETION_DUE`, `ACCOUNT_ERASURE_REQUESTED`, `TRUST_RISK_DELETION_CLEARED` and `TRUST_RISK_DELETION_VETOED` (Engagement follows the account's own intent and Trust & Risk's answer to it; suppressions and audit rows are kept). Not consumed: `PAYMENT_CAPTURED`, `PAYOUT_FAILED` (no producer, W7-C10), `CAMPAIGN_SEND_REQUESTED` (Wave 9); a withdrawn consent needs no consumer because consent is read live at every send.
- **Background jobs (section 16).** `SendNotification` makes the first in-app send of each queued notice; a notice the recheck withholds is marked once and never retried (OD-ENG-003-01 placeholder), and an attempt left open is recorded for a person. `RetryDelivery` applies the retry rule under engineering configuration (no founder value), resends after the recheck or ends the notice `FAILED_FINAL`, escalated. `ProcessProviderDeliveryWebhook` waits for FIX-ENG-006, `RequestReview` for the feedback form (OD-ENG-001-01) and `ConversationRetention` for OD-W7-11. No job sends a reminder, digest or repeated contact (OD-W7-10).
- **Section 11, synchronous dependencies.** Besides Customer & Identity's contact facts, the consumers read who a notice is for from the record's owner on the decision pool: Diagnosis & AI's case owner, Marketplace Fulfillment's request requester and Service Execution's work-order request. Household members who did not book are not told (OD-W7-12 question (vi)).

# Amendment 2026-11-28: FIX-ENG-006 (the email channel, switched off)

Recorded under the owner's standing delegation for specification amendments (2026-11-03) when FIX-ENG-006 was planned (`docs/implementation/FIX-ENG-006-plan.md`, decisions D-1 to D-18; ADR-0020). The text above is unchanged and reads together with this note and the four earlier ones. It adds no entity, state, arrow, command, query or event.

- **Section 11 and section 43 of the Initial Deployment Specification.** The `EmailProvider` port is a platform interface (`@fixora/platform-notifications`); the one adapter is Resend's (ADR-0020), on that package's own entry. Engagement declares two ports: `DeliveryAddress` (Customer & Identity's `GetDeliveryAddress`, VERIFIED addresses only, read at the hand-off, never kept) and the sender the composition passes in. With `EMAIL_PROVIDER=none`, the default everywhere, and while the switch-on record of counsel's OD-W7-12 and OD-W7-13 answers is absent, no deployable composes either the channel or its delivery webhook.
- **Section 16, `SendNotification` on `EMAIL`.** The first send is the unchanged `SendMessage` (every `EMAIL` send stays withheld while OD-W7-10 is open). After it commits, the hand-off reads the address, claims the send against the owner's daily and monthly limits (ADR-0020's spend guard; none configured sends nothing) and calls the provider once with an idempotency key derived from the attempt. An accepted message stores the provider's message id on the attempt and no outcome; a refusal before the call or a definite provider refusal records `FAILED_PERMANENT`, a rate limit `FAILED_TRANSIENT`; a timeout, a `409` or an unreadable answer records nothing (section 17). Such an attempt holds no provider message id, so no later delivery fact can settle it and its bounce or complaint creates no suppression (corrected 2026-11-28 by the FIX-ENG-006 review, M-1; remedy G-ENG-006-3); a person sees it through the stale-`SENT` flag. The daily and monthly limits are each environment's share of one account budget, capped by the provider's published free-tier limits.
- **Section 16, `RetryDelivery` on `EMAIL`.** No email retry setting exists (a contact cadence is the founder's with OD-W7-10 and OD-W7-12): a failed `EMAIL` notice ends `FAILED_FINAL`, escalated, and nothing is re-sent.
- **Section 16, `ProcessProviderDeliveryWebhook`.** It runs as the handler of `/webhooks/messaging/<provider>` in the webhook receipt's transaction (FIX-API-005): the provider's event id deduplicates the delivery, and the attempt's outcome is written once, so a second copy under another event id changes nothing. `DELIVERED` records `DELIVERED`; a bounce or a provider failure records `FAILED_PERMANENT`; a bounce or a complaint creates one suppression of the recipient on `EMAIL`. A fact for a message no attempt holds yet is refused retryable so the provider redelivers it.
- **Invariant 1 and G-HO-017-2.** For an `EMAIL` send the preference Customer & Identity answers is honoured only if Engagement's projection shows it changed at or after the switch-on instant; otherwise it counts as not set. The projection only narrows: it never permits a send.

# Amendment 2026-12-01: FIX-HO-014 Part 4 (feedback after sign-off)

Recorded under the owner's standing delegation for specification amendments (2026-11-03) when FIX-HO-014 Part 4 was planned (`docs/implementation/FIX-HO-014-plan.md`, section 12, decisions P4-1 to P4-9), on founder round 34 item 5 (OD-ENG-001-01) and OD-ENG-003-02 option C. The text above is unchanged and reads together with this note and the five earlier ones. It adds one query and one consumed event, and no entity, state, arrow or command; where it differs from the FIX-ENG-001, FIX-ENG-003, FIX-ENG-002 and FIX-ENG-004 notes on reviews, this note supersedes them.

- **Section 8, Query contract.** `GetReviewForWorkOrder` (Query) returns the review of one work order to the person it asks, with that person's answers once submitted. Anyone else, and a work order with no review, answer alike (the non-participant answer).
- **Section 5, the Review machine.** `REQUESTED -> SUBMITTED` is now live. `SUBMITTED` is terminal: no moderation of private feedback (OD-ENG-003-02 option C), no edit, no second submission. `PUBLISHED` and `MODERATED` stay unbuilt.
- **The feedback form (OD-ENG-001-01).** Five questions, every answer optional, fixed choice only, no star score, no free text, nothing published or shown to the technician: "Did the technician arrive in the scheduled window?" (YES, NO); "Was the work explained clearly before it started?" (YES, PARTLY, NO); "Is the problem fixed?" (YES, PARTLY, NO, TOO_EARLY_TO_TELL); "Was the work area left clean?" (YES, NO); "Would you book us again?" (YES, MAYBE, NO). The answers are written once with the submission and are CONFIDENTIAL: no event, audit row or log line carries one; Engagement's privacy-export section includes them.
- **Sections 9 and 10, events.** `REVIEW_SUBMITTED` is registered (version 1) and written through the outbox in the submission's transaction; it carries the review, the work order and the instant, never an answer. `CUSTOMER_SIGNED_OFF` (Service Execution) is consumed: `RequestReview` runs once per work order for the person who created the service request, never the signer (who may be a person at Fixora recording on the homeowner's instruction). An unknown record, or a request already held for another person, is recorded for a person; an erasure under way is skipped, and that request is not asked later, even if the erasure is then vetoed (the sign-off fact is consumed once; nothing replays it).
- **Section 16, `RequestReview`.** Built as that consumer; no reminder or repeated request is sent (OD-W7-10).
- **Not built.** A staff read of the answers (hand-off H-10 of the plan); the customer-facing wording beyond the five questions is marked not for release until counsel's OD-W7-13 answer.

# Amendment 2026-12-02: FIX-ENG-007 (promotional delivery from Growth)

Recorded under the owner's standing delegation for specification amendments (2026-11-03) when FIX-ENG-007 Part A was built (`docs/implementation/FIX-ENG-007-plan.md`, decisions D-1 to D-9, D-12 to D-15; W9-C6, founder round 27). The text above is unchanged and reads together with the earlier notes. It adds one arrow to the `Notification` machine for promotional notices only, one record of the `Notification` aggregate, a message class and a suppression scope, and version 2 of two events. The arrow is for the engineering lead to ratify.

```text
Notification:
QUEUED -> FAILED_FINAL
```

- **Why the arrow (D-7).** Constitution section 24: Growth decides who, why and when; Engagement decides how and rechecks consent, preference, suppression and frequency immediately before promotional delivery. A promotional notice the recheck refuses ends at once (`refusePromotional`, final reason `NOT_ELIGIBLE`, not escalated): a campaign send is never revived later, and Growth needs the answer. The operation refuses a transactional notice, which keeps the withheld mark of FIX-ENG-004 D-8.
- **Message class (D-2).** Templates and notices are `TRANSACTIONAL` or `PROMOTIONAL`, written once; a notice's class is its template's. The promotional catalogue maps Growth's campaign type (today `SEASONAL_MAINTENANCE_REMINDER`) to a notice under the `marketing` topic about the `CAMPAIGN_RECIPIENT`, on `IN_APP` and `EMAIL` (OD-W9-03 option C). No price, offer or amount exists anywhere.
- **The promotional recheck (D-4).** In order, the first refusal wins: the promotional delivery mode (`off` everywhere until counsel answers OD-W9-22, an email stream is picked and the founder says go, D-12); a suppression on the channel of scope `ALL` or `MARKETING`; the marketing consent as a recorded consent (`NOT_REQUIRED` never permits a promotional notice); the `marketing` preference; the promotional contact policy (OD-W9-05; no version exists, so every promotional notice is refused `PROMOTIONAL_POLICY_UNDECIDED`); on `EMAIL`, the quiet-hours configuration (OD-W7-10). Transactional notices keep their rule exactly, and a `MARKETING` suppression is invisible to it.
- **Promotional send (D-5, D-6).** One record per `CAMPAIGN_SEND_REQUESTED` (section 10), keyed by Growth's campaign recipient, settled once: `DELIVERED` on any delivery; when every notice has ended `FAILED_FINAL`, `REFUSED` if the recheck refused each one, else `FAILED`. `NOTIFICATION_DELIVERED` and `NOTIFICATION_FAILED` are published at version 2 (version 1 plus `message_class`, `campaign_recipient_id`, `campaign_send_outcome`); the two campaign fields are set on exactly the settling event. `NOTIFICATION_SENT` carries no campaign reference: on `EMAIL` it precedes the provider's answer (G-ENG-007-1). A send request that creates no notice never settles (G-ENG-007-4).
- **Escalation (D-8).** Every final failure escalates except a promotional notice refused by the recheck.
- **Not in Part A.** The unsubscribe link (token, route, `MARKETING` suppression, the opt-out forwarded to Customer & Identity) is Part B; until it merges, a promotional `EMAIL` hand-off is refused `UNSUBSCRIBE_LINK_UNCONFIGURED` before the spend claim.

# Amendment 2026-12-02: FIX-ENG-007 Part B (the marketing unsubscribe link)

Recorded under the owner's standing delegation for specification amendments (2026-11-03) when FIX-ENG-007 Part B was built (`docs/implementation/FIX-ENG-007-plan.md`, decisions D-10, D-11, D-14 to D-16; ADR-0011 amendment of the same day). The text above is unchanged. No lifetime, wording, sender or switch-on is set here: each is an open decision that fails closed (OD-W9-22, OD-W9-23).

- **Section 3, Owned entities.** `MarketingOptOutRequest` is a record of the `Suppression` aggregate boundary, in schema `engagement`: one per person who used an unsubscribe link, with when the link was used, when the opt-out reached Customer & Identity, and when a request left unanswered was surfaced. Each mark is written once; the row is deleted only by account erasure. It holds no token, address or message text.
- **Section 7, Command contract.** `UnsubscribeFromMarketing` (Mutation, anonymous, acting as the registered actor `engagement.unsubscribe-link`) applies the signed link of one promotional notice. The token (`v1.<key id>.<payload>.<mac>`, HMAC-SHA256, a current and an optional previous key) names the notice only, never a person, address or campaign, and is verified in full (MAC in constant time, purpose, topic, version, key id, expiry) before any statement. In one transaction it creates one `MARKETING` suppression per delivery channel under ids derived from the person and the channel, publishes `SUPPRESSION_CREATED` for the new ones, writes the opt-out request and one audit row. A repeat answers the same and writes nothing. Every refusal (malformed, forged, expired, unknown or transactional notice, a person under erasure, a link issued before the person later switched marketing on) is the one `ENGAGEMENT_UNSUBSCRIBE_LINK_INVALID`, with no details.
- **Section 6, Invariants.** A `MARKETING` suppression stops promotional notices only (Part A, D-9): the unsubscribe never stops a service notice. Reading a link changes nothing; only a `POST` does. A promotional email is never handed off without a marketing sender of its own, a link issued for that notice and the footer wording (`PROMOTIONAL_EMAIL_STREAM_UNCONFIGURED`, `UNSUBSCRIBE_LINK_UNCONFIGURED`, refused before the address is read and before the spend claim).
- **Section 13, API.** `POST /api/v1/engagement/unsubscribe` (body `{ token }`, for the homeowner page that confirms) and `POST /api/v1/engagement/unsubscribe/one-click` (the token in the query, the form body unread: the endpoint the `List-Unsubscribe` and `List-Unsubscribe-Post` headers of a promotional email name, RFC 8058). Both are anonymous and answer one fixed body.
- **Section 16, Jobs.** `ForwardMarketingOptOut` (`engagement.marketing-opt-out-forward`) calls Customer & Identity's `RecordMarketingOptOut` through the `MarketingOptOut` port, outside any Engagement transaction, under an operation id derived from the request, and marks the request forwarded on a resolved answer. A failed call is tried again on the next run; a request still unforwarded after the engineering stale age is recorded once for a person. Engagement never writes `identity`.
- **Section 14, Dependencies.** One synchronous command on Customer & Identity (`RecordMarketingOptOut`), allowed for Engagement only by the ADR-0011 amendment of 2026-12-02.
- **Not built.** Rate limiting of the two routes by client address (G-ENG-007-8: the platform trusts no client address yet, OD-SEC-002-07, and no limit values exist, OD-SEC-002-01); the homeowner page behind the link and the `marketing` row on the preferences screen (hand-off H-5); lifting a `MARKETING` suppression after a later opt-in (OD-ENG-001-03).

# Amendment 2026-12-02: FIX-ENG-008 (referrals as a share link)

Recorded under the owner's standing delegation for specification amendments (2026-11-03) when FIX-ENG-008 Part A was built (`docs/implementation/FIX-ENG-008-plan.md`; correction W9-C7; OD-W9-09 option B, founder round 27). The text above is unchanged and reads together with the earlier notes. It adds one arrow to the `Referral` machine, for the engineering lead to ratify. No reward, amount, qualifying event or expiry is set here: each is the owner's (gaps G-ENG-008-1 to G-ENG-008-5).

```text
Referral:
CREATED -> ATTRIBUTED
```

- **Why the arrow (D-3).** A link can be passed on without the app's share sheet, so the first attributed sign-up moves a referral from `CREATED` as well as from `SHARED`. `QUALIFIED` and `EXPIRED` are not stored and no operation enters them: nothing qualifies and nothing expires until the owner names what does (OD-W9-09 option B).
- **Section 3, Owned entities.** `Referral` is built: one per referrer (their one share link), with an opaque reference (20 random bytes as base64url; a share reference, not a credential), the state and its instants. `ReferralAttribution` is a record of the `Referral` aggregate boundary: one per person who signed up through a link (first reference wins), append-only, read by no route. Neither holds a name, an address or free text; rows are deleted only by account erasure (the referrer's referral with its attribution rows; a referred person's own attribution row, leaving the referral's state as it is).
- **The existing names of sections 7 to 9.** `CreateReferral` is idempotent per person: the first call mints the referral, a later call returns the same one. `GetReferral` reads the acting person's own referral, by the actor and never by an id: the reference, the state and the creation instant only. No count, no time of attribution, no name, address or account (OD-W9-09; counsel's annex, OD-W9-22, gap G-ENG-008-1). `REFERRAL_CREATED` v1 is registered and written in the creating transaction: its payload is the referral's id and the instant, never a person's id or the reference. `REFERRAL_QUALIFIED` stays unregistered: it has no producer and no contract until the owner names what qualifies. A share and an attribution publish nothing.
- **Section 7, Command contract.** `MarkReferralShared` (Mutation; the referrer's client reports the share) moves the acting person's own referral `CREATED -> SHARED` and otherwise changes nothing, however often it is reported.
- **Section 7, Command contract.** `AttributeReferral` (Mutation) is run by a registered system actor only (the consumer of the registration event, Part B) and has no route: an unknown or malformed reference, the referrer's own reference, a person already attributed, and a person under erasure are no-ops, never refusals.
- **Section 13, API.** `GET /api/v1/referral`, `POST /api/v1/referral` and `POST /api/v1/referral/shared`, each for the signed-in homeowner's own referral (`referral.read`, `referral.create`). No staff route (G-ENG-008-4).
- **Not built.** The reward and what qualifies; an expiry; a staff view; the homeowner share screen and the sign-up landing (homeowner client); Growth's consumer of the referral events (Growth lane).

# Amendment 2026-12-02: The attribution of a sign-up (FIX-ENG-008 Part B)

Recorded under the owner's standing delegation for specification amendments (2026-11-03) when FIX-ENG-008 Part B was built (`docs/implementation/FIX-ENG-008-plan.md`, decision D-7). The text above is unchanged.

- **Section 10, Events consumed.** `USER_REGISTERED` (Customer & Identity, versions 1 and 2), by the consumer `engagement.user-registered` under its own registered system actor. A sign-up that carried a referral reference runs `AttributeReferral` with the event's id and instant; a sign-up without one, and a version 1 event, are settled without a read. Every outcome that is not an attribution (a malformed or unknown reference, the person's own, a person or event already attributed, a person under erasure) is settled as skipped and never retried or refused: the sign-up was answered before the event was consumed, so no reference can change it or reveal whether a reference exists. The log line carries the closed outcome code only.
- **Section 11, Dependencies.** None added: no synchronous call in either direction.

# Amendment 2026-12-28: G-FUL-002-1, Q7a (a job that staff closed before its work)

Recorded under the owner's standing delegation for specification amendments (2026-11-03; `docs/implementation/G-FUL-002-1-close-before-work-plan.md`). The text above is unchanged and reads together with this note. It adds no command, state, route, permission or migration.

- **Section 10, Events consumed.** `REQUEST_CLOSED_BEFORE_WORK` (Marketplace Fulfillment, version 1), by the consumer `engagement.request-closed-before-work` under its own registered system actor. It makes one in-app notice of the service updates for the person who made the request. The recipient is read from Fulfillment by the request, as for the other notices.
- **The wording is a template** under the same key, written and activated by staff. None is in the code, and without one no notice is made.

# Amendment 2026-12-30: G-ID-009-4, part 2 (the homeowner is told that a question waits)

Recorded under the owner's standing delegation for specification amendments (2026-11-03; `docs/implementation/G-ID-009-4-ask-the-customer-plan.md`). The text above is unchanged and reads together with this note. It adds no command, state, route, permission or migration.

- **Section 10, Events consumed.** `HOMEOWNER_QUESTION_ASKED` (Marketplace Fulfillment, version 1), by the consumer `engagement.homeowner-question-asked` under its own registered system actor. It makes one in-app notice of the service updates for the person who made the request, who is the one who can answer. When the event is handled, the question must still be open (Fulfillment) and that person must still have the home (Customer & Identity `GetPropertyAccess`). Otherwise no notice is made, and nothing is recorded for a person to work on.
- **The wording is a template** under the same key, written and activated by staff, with the neutral text of OD-W7-13. The question itself is only on the page of the request. Without a template no notice is made.

# Amendment 2026-12-30: FIX-CON-013 Part 3 (a company's administrators are told that its payment setup was asked for)

Recorded under the owner's standing delegation for specification amendments (2026-11-03; `docs/implementation/FIX-CON-013-plan.md`, Part 3). For test money only; the owner decides before live keys. It adds no command, state, route, permission or migration.

- **Section 10, Events consumed.** `PAYEE_SETUP_REQUESTED` (Commerce, version 1), by the consumer `engagement.payee-setup-requested` under its own registered system actor. It makes one in-app notice under `account_notices` for each person who administers the company when the notice is written (Customer & Identity `ListOrganizationAdministrators`), the one who asked included. One for each person and event, also when the event comes again.
- **Section 6, invariant 2, one exception.** This notice type, by its name, is sent whatever the person's own preference is. A suppression, a refused consent and a closed or suspended account still stop it. Every other type needs the preference as before. OD-W7-12 (which notices are essential) stays open for the owner.
- **Nobody to tell.** A company without an administrator, or an administrator who may not open notices, is recorded for a person (`engagement.consumer.needs-person`, reasons `NO_ADMINISTRATOR` and `RECIPIENT_CANNOT_READ`) with the number of people and never who. No staff screen shows these records (G-CON-013-4).
- **The wording is a template** under the same key, written and activated by staff. Without one no notice is made.

# Amendment 2026-12-31: The delivery drill (FIX-VS-010, plan section 12)

**Accepted under the part-owner's standing instruction of 2026-12-31, recommended option taken**, with the ADR-0012 amendment of the same date. It is not a separate answer of a part-owner. The permission row is in every database, Production included, where the route cannot act.

- **Section 7, Commands.** `FailNotificationForDrill`: a person who holds `notification.delivery-drill` makes one waiting in-app notice of the one named made-up customer fail. In one transaction it runs `SendMessage` and then `RecordDeliveryStatus` with `FAILED_PERMANENT`, both as the system actor `engagement.delivery-drill`, and writes a third audit row with the person and a reason code. What follows is the product: `RetryDelivery` ends the notice `FAILED_FINAL` and `NOTIFICATION_FAILED` is published.
- **Where.** Development and Staging only, and only while `ENGAGEMENT_DELIVERY_DRILL_RECIPIENT` names that customer. It is off everywhere until the owner sets it. Production refuses it.
- **What it refuses.** Every other recipient, the caller's own notices, a promotional notice, a notice the customer's choices withhold, and a call that would match more than one notice.
- It adds no state, arrow, event or table, and it calls no provider: a real channel that fails is not proved by it.
