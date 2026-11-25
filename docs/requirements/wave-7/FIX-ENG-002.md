# FIX-ENG-002 - Engagement: command/query application layer

**Status:** IN PROGRESS
**Wave:** 7 - Completion / Digital Twin Learning / Engagement
**Sequence:** 03 of 18 (approved 2026-11-23; see `docs/execution/wave-7/execution-sequence.md`).
**Priority:** P0
**Owner:** engagement
**Participating domains:** Engagement, Customer & Identity (consent and preference port)
**Client applications:** Homeowner (through FIX-HO-017)
**Dependencies:** FIX-ENG-001, FIX-ENG-003, FIX-ID-002, FIX-ID-005, FIX-RISK-002, FIX-API-003, FIX-API-004, FIX-PLAT-008, ADR-0010, ADR-0011, ADR-0012
**Required reading:** Engagement Domain Specification (`docs/04-domains/09-engagement.md`), sections 6 to 8, 11, 14, 15, 18; Customer & Identity Domain Specification (consent, `CommunicationPreference`, invariant 4); API and Contract Specification section 13 (`GET /api/v1/notifications`); Client Experience Standard section 19; FD-14 (`docs/01-business/founder-decisions/FD-14-retention-consent.md`); ADR-0010, ADR-0011, ADR-0012, ADR-0014; FIX-ID-002 record (follow-up IDN2-F2); `docs/execution/wave-7/outline.md`; `docs/execution/wave-7/founder-decisions-needed.md`

> Early draft from the Wave 7 outline (`docs/execution/wave-7/outline.md`). **READY for planning: the owner approved the sequence and OD-W7-01 in founder round 19 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-19.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W7-C1 to W7-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W7-nn` stub in `docs/execution/wave-7/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Give Engagement its commands and queries: create and queue a notification, deliver it in-app, record its delivery status, manage template versions and suppressions, and let a person read their own notifications, with consent and preference read from Customer & Identity at decision time.

## User / Actor

The recipient (a homeowner, for Wave 7) reading their own notifications; system actors creating notifications from events (FIX-ENG-004); a platform administrator creating template versions and suppressions.

## Preconditions

- FIX-ENG-001 and FIX-ENG-003 are DONE.
- OD-W7-18 (the notification catalogue and topic vocabulary) is decided before this is planned for build.

## Primary Flow

1. Implement the commands of specification section 7 in scope: `CreateNotification`, `QueueNotification`, `SendMessage` (in-app channel only), `RecordDeliveryStatus`, `CreateTemplateVersion`, `CreateSuppression`; `RequestReview` and `SubmitReview` only if OD-W7-06 brings reviews in; `CreateReferral`, `CreateConversation` and `SendConversationMessage` only if OD-W7-06 and OD-W7-11 do.
2. Implement the queries of section 8 in scope (`GetNotifications`, `GetDeliveryStatus`, `GetReview` if reviews), and the inbox reads the specification lacks (unread count, mark read) by amendment (outline A-3).
3. Declare a Customer & Identity port (ADR-0011) for effective consent and communication preferences, read at decision time; a refusal, failure, timeout or unknown answer sends nothing (ADR-0011 S6).
4. Propose the topic vocabulary of OD-W7-18 to Customer & Identity, closing follow-up IDN2-F2 through that domain's own change.
5. Add the routes to `contracts/api/openapi.yaml` with their permissions and error codes.

## Business Rules / Invariants

- Consent and preferences are Customer & Identity's; Engagement never stores an authoritative copy (invariant 1) and a preference cannot broaden legal consent (Customer & Identity invariant 4).
- Consent, preference and suppression are rechecked immediately before non-essential delivery (invariant 2); until OD-W7-12 defines essential, every notice is rechecked.
- No marketing notice is created in Wave 7 (outline section 6).
- Notification content holds no price, estimate, payment, address or safety text (OD-W2-06, OD-W2-07, OD-W7-13); placeholder templates are content-free.
- A person reads only their own notifications; another person's id answers the same as a missing one.

## Policy Decisions

Quiet hours and frequency (OD-W7-10) are read from versioned configuration (ADR-0010) when they exist; none exists, so nothing external is sent.

## Authorization

Server-side, per route, through the FIX-ID-005 `Authorizer`; template and suppression commands are platform-administrator actions, audited.

## API Contracts

`GET /api/v1/notifications` (specification section 13) and the inbox reads the plan adds. Set by the plan: the route list and DTOs.

## Events Published

None directly (FIX-ENG-004 attaches the outbox rows).

## Events Consumed

None (FIX-ENG-004).

## Background Jobs

None (FIX-ENG-004).

## Data Changes

Permission rows for the new routes (one migration); no new domain table unless the plan shows one is needed.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification and the FIX-SVC-002 and FIX-FUL-002 records. Every externally retryable command takes an idempotency key (FIX-API-003); concurrent transitions use the version standard (FIX-API-004).

## Acceptance Criteria

- [ ] A notification for a person without the needed consent or preference is created but never delivered, with a recorded reason (tested).
- [ ] A consent-port failure or timeout sends nothing (tested).
- [ ] A person cannot read another person's notification; the refusal is indistinguishable from not-found.
- [ ] Every route is in the OpenAPI contract with its permission and error codes.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- External channels and provider adapters (FIX-ENG-006).
- The consumers that create notifications from events (FIX-ENG-004).
- The homeowner screens (FIX-HO-017).
- Referrals and conversations unless OD-W7-06 and OD-W7-11 bring them in.

## Open Decisions

OD-W7-06, OD-W7-10, OD-W7-11, OD-W7-12, OD-W7-13, OD-W7-18.

Register: `docs/execution/wave-7/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 5 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
