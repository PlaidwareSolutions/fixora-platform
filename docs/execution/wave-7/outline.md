# FIXORA
# Wave 7 Outline: Completion / Digital Twin Learning / Engagement

**Status:** Drafted 2026-11-23. NOT approved; the wave opens with its founder round. This file is not a plan. PROPOSED, not binding.
**Source of the wave:** Master Requirements Catalog (`docs/06-build/master-requirements-catalog.yaml`, 14 rows with `wave: 7`); revised roadmap section 15 (Phase I, "Vertical Slice 6: Close the Learning Loop") and section 33 ("Close learning loop" after "Commerce vertical slice"); Day-4 target architecture sections 28 (Engagement Architecture) and 63 (Journey 5, "Close, Pay, Learn"); Engagement Domain Specification (`docs/04-domains/09-engagement.md`); Home Intelligence Domain Specification (`docs/04-domains/02-home-intelligence.md`) with its amendments; Service Execution Domain Specification (`docs/04-domains/06-service-execution.md`) for the events consumed; Customer & Identity Domain Specification for consent and preferences; Homeowner App Specification sections 4, 5, 7 (journey 6), 11 to 13, 15, 16; Client Experience Standard sections 9 to 14, 19, 20, 22, 28, 29; Initial Deployment Specification sections 16 and 43; Architecture Constitution sections 14, 23, 24, 33; the Founder Decision Register (`docs/01-business/master-business-plan.md` section 16; FD-13 OPEN, earliest wave 7).
**Rule:** nothing here invents a founder, legal or commercial value, chooses a vendor or approves a sequence. Open decisions are `OD-W7-nn` in `founder-decisions-needed.md`. Where a source is silent this file says "the plan decides". Wave 6 (Commerce) is being planned separately and is not on `main`: where this outline needs a Wave 6 fact it cites the catalog row and says "Wave 6, not yet planned".

## 1. What Wave 7 is for

Three things, in the catalog's words "Completion / Digital Twin Learning / Engagement":

1. **Completion.** The homeowner sees the completed work, signs it off or raises a problem, and keeps a service history (FIX-HO-014, FIX-HO-015). Wave 5 builds `RecordCustomerSignoff`, `RecordServiceOutcome` and `CloseWorkOrder` server-side only; founder round 17 (OD-W5-09) made technician completion the alpha's end state until the Wave 7 screen exists.
2. **Digital Twin learning.** A completed professional job leaves structured, provenance-aware facts in the home record: technician-confirmed findings, installed parts, the service outcome and the service history (FIX-VS-008). Roadmap Phase I states the exit gate: "Every completed professional job leaves behind structured, provenance-aware learning data." Its business journey also lists "AI prediction compared to outcome", "Estimate variance measured", "Technician quality updated" and "Maintenance schedule recalculated"; section 6 explains why those are not all evidence for this wave (W7-C9).
3. **Engagement.** The Engagement domain (FIX-ENG-001 to 005) owns transactional communications, templates, delivery attempts, suppressions, reviews and referrals; "Growth decides who/why/when; Engagement decides how" (specification section 1). The homeowner gets a notification inbox and preferences (FIX-HO-017) and the transactional-notification slice proves it (FIX-VS-010). Every earlier wave deferred its notifications here (section 3, H-1 to H-9).

The homeowner app also receives its PWA install and update behaviour (FIX-HO-018), offline read-only resilience (FIX-HO-019), the accessibility and analytics baseline (FIX-HO-020) and the maintenance and warranty centre (FIX-HO-016, which carries FD-13).

Domains built: Engagement (state machines of specification section 5, invariants of section 6) and, by proposal W7-C5 and W7-C6, the Home Intelligence parts no row owns today. Domains used through ports and read APIs, already built: Customer & Identity (consent, communication preferences, deletion events), Home Intelligence (the twin), Diagnosis & AI, Marketplace Fulfillment, Trust & Risk policy, the platform packages. Domains used and built in Wave 5 (none merged on `main` today): Service Execution. Domains this wave does not build: Commerce (Wave 6, not yet planned), Operations (Wave 8), Growth (Wave 9), Intelligence (Wave 9).

## 2. The 14 catalog rows

Count check: the catalog has 227 rows, 14 with `wave: 7`: FIX-ENG-001 to 005 (5), FIX-VS-008 and FIX-VS-010 (2), FIX-HO-014 to 020 (7). The progress report's Wave 7 total (14) agrees.

"Catalog deps" is the catalog's column. "Real dependencies" come from the specifications and the merged records. A named predecessor is DONE on `main` unless marked "Wave 5" (READY, not started or not merged; FIX-SVC-001 is built on a branch, not merged), "Wave 6, not yet planned", or "proposed" (a new row of section 8). Full proposed corrections are in section 8.

### 2.1 What exists on `main` today (the starting point)

- **Engagement:** a skeleton only (FIX-REPO-004): `manifest.yaml` transcribed from the specification, empty `contracts/public.ts` and `contracts/events.ts`, empty `domain/`, `application/`, `infrastructure/`. The `engagement` schema exists (migration `0001`) with no table. All eleven Engagement events are `pending` in `contracts/events/registry.json`.
- **Home Intelligence:** properties, addresses, systems, equipment, identifiers, facts with provenance and disputes, geography, the waitlist and its deletion protocol (migrations `0008`, `0009`, `0014`, `0017`, `0046`). No `Warranty`, `Manual`, `Document`, `MaintenanceSchedule`, `MaintenanceRecord`, `ServiceHistory` or `InstalledPartProjection` table: FIX-HOME-001's plan deferred them ("`Warranty`, `Manual` (FD-13) ... `MaintenanceSchedule`, `MaintenanceRecord`, `ServiceHistory`, `InstalledPartProjection` (FIX-VS-008 and others)"). The manifest lists `WORK_COMPLETED`, `TECHNICIAN_FINDING_RECORDED`, `PART_INSTALLED` and `SERVICE_OUTCOME_RECORDED` under `consumes`, but no consumer of them exists: FIX-HOME-004 (DONE) built "No consumer, no job". `WARRANTY_RECORDED`, `WARRANTY_EXPIRING`, `MAINTENANCE_DUE`, `MAINTENANCE_COMPLETED`, `PROPERTY_DOCUMENT_ATTACHED`, `PROPERTY_FACT_INFERRED` and `PROPERTY_FACT_CONFIRMED` are `pending`.
- **Service Execution:** a skeleton on `main`; the fifteen events of its specification section 9 are `pending`. FIX-SVC-001 is built on branch `req/FIX-SVC-001-service-foundation`, not merged. Wave 5 stands 0 of 23 merged.
- **Customer & Identity:** five consent types (FD-14 statement 1 and its 2026-11-02 amendment: media capture, audio narration, AI training, marketing, waitlist); `identity.communication_preferences` (channel and topic keys) with the topic closed to `marketing` until "the Engagement requirement declares the vocabulary" (follow-up IDN2-F2); `CONSENT_WITHDRAWN`, `COMMUNICATION_PREFERENCE_CHANGED`, `USER_DELETION_DUE` and `PRIVACY_EXPORT_READY` registered. `identity.user_profiles` holds **no contact field** ("contact fields arrive additively with the first flow that uses them", migration `0006`); the sign-in email lives with the identity provider (Stytch) and no phone number is held anywhere.
- **Platform:** `@fixora/platform-realtime` (SSE notices, non-authoritative; process-local notifier); `@fixora/platform-webhooks` (verification port, namespaces `payments`, `identity`, `messaging`, `integrations`; no provider chosen); `@fixora/platform-adapters` (FIX-PLAT-008 conventions); the outbox, dispatcher, redispatch and consumer dedupe (FIX-EVT-001 to 004, 003B); the retention registry (FIX-DATA-007). No email, SMS or push adapter exists and no provider is chosen.
- **Homeowner app:** Next.js; no web app manifest and no service worker.

### 2.2 Engagement domain (lane A)

| ID | Title | Catalog deps | Real dependencies | Scope |
|---|---|---|---|---|
| FIX-ENG-001 | Engagement: schema, aggregate and repository foundation | - | FIX-DATA-002, FIX-DATA-003, FIX-DATA-007, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012 | The `engagement` tables for the entities Wave 7 uses (OD-W7-06, OD-W7-11 decide whether `Review`, `Referral`, `Conversation`, `Message` are created now); one migration; repositories inside the domain |
| FIX-ENG-003 | Engagement: state-machine and invariant enforcement | FIX-ENG-001 | FIX-ENG-001 | `Notification` (and `Review`, `Referral` if in scope) machines of section 5; invariants 1 to 6 as pure rules |
| FIX-ENG-002 | Engagement: command/query application layer | FIX-ENG-001 | FIX-ENG-001, FIX-ENG-003, FIX-ID-002, FIX-ID-005, FIX-RISK-002, FIX-API-003, FIX-API-004, FIX-PLAT-008, ADR-0010, ADR-0011, ADR-0012 | Commands and queries of sections 7 and 8 in scope; consent and preference read through a Customer & Identity port at decision time (invariants 1, 2); the in-app channel; list and preference reads added by amendment (A-3) |
| FIX-ENG-004 | Engagement: canonical events and consumers | FIX-ENG-002, FIX-EVT-002 | FIX-ENG-002, FIX-EVT-001 to FIX-EVT-004, FIX-EVT-003B, FIX-ID-004, FIX-ID-006, FIX-DIAG-004, FIX-FUL-004; Part B: FIX-SVC-004 (Wave 5) | Events of section 9 through the outbox; consumers of section 10 for producers that exist (Part A: Diagnosis, Fulfillment, Identity; Part B: Service Execution); payment consumers wait (W7-C10); jobs of section 16 for the in-app channel |
| FIX-ENG-005 | Engagement: authorization, policy, audit and failure tests | FIX-ENG-002 | FIX-ENG-002, FIX-ENG-004, FIX-ID-005, FIX-RISK-002; OD-W7-19 | Authorization matrix, consent-recheck proof, duplicate delivery, provider-ambiguity and delivery-failure battery; the interim fallback |

### 2.3 Homeowner app (lane B)

| ID | Title | Catalog deps | Real dependencies | Scope |
|---|---|---|---|---|
| FIX-HO-018 | PWA install/update behavior | - | FIX-HO-001 | Manifest, service worker, versioned caches, safe update (Client Experience Standard sections 9 to 11); the same shape as FIX-TECH-015 (Wave 5), whose plan may set a shared pattern |
| FIX-HO-014 | Completion/signoff | - | FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-TECH-012, FIX-HO-011 (all Wave 5), FIX-ID-005, ADR-0014; OD-W7-07, OD-W7-09; review part: FIX-ENG-002, FIX-ENG-005, OD-W7-06 | `/service/:id/complete`: the completed work, homeowner sign-off or "report a problem"; no payment status (FIX-HO-013, Wave 6, not yet planned) |
| FIX-HO-015 | Service history | - | FIX-HOME-008 (proposed), FIX-HO-003, FIX-ID-005; OD-W7-09 | `/history`: past work and technician-confirmed outcomes per property; no price |
| FIX-HO-017 | Notifications/preferences | - | FIX-ENG-002, FIX-ENG-004, FIX-ENG-005, FIX-ID-002, FIX-HO-001; OD-W7-18, OD-W7-03 | The in-app inbox (`GET /api/v1/notifications`) and the preference screen over Customer & Identity preferences; the channel settings only for channels the founder switches on |
| FIX-HO-016 | Maintenance and warranty center | - | FIX-HOME-009 (proposed), FIX-HO-003; OD-W7-04, OD-W7-05, OD-W7-13 | `/maintenance` and the warranty view of `/property/equipment`: records only, advisory wording only, never a coverage statement (FD-13) |
| FIX-HO-019 | Offline/read-only resilience | - | FIX-HO-018, FIX-HO-003, FIX-HO-015; OD-W7-20 | App shell and selected safe reads (Homeowner App Specification section 11); never payment, scope approval, sign-off, eligibility or policy |
| FIX-HO-020 | Accessibility and analytics baseline | - | FIX-HO-014, FIX-HO-015, FIX-HO-016, FIX-HO-017, FIX-HO-018, FIX-HO-019, FIX-OBS-002; OD-W7-21 | WCAG 2.2 AA gates and the documented funnel events (specification section 15) across the homeowner screens merged when it starts; no analytics vendor |

### 2.4 Slices (lane C)

| ID | Title | Catalog deps | Real dependencies | Scope |
|---|---|---|---|---|
| FIX-VS-008 | Completion -> Digital Twin learning | FIX-VS-005, FIX-HOME-004 | FIX-VS-005 (Wave 5), FIX-SVC-004 (Wave 5), FIX-HOME-004, FIX-HOME-008 (proposed), FIX-HO-015; OD-W7-08 | Exit proof of Phase I: a completed job leaves technician-confirmed, provenance-carrying facts, installed parts, outcome and history in the twin; a projection failure never undoes the completed job |
| FIX-VS-010 | Transactional engagement/notifications | FIX-ENG-001 | FIX-ENG-001 to FIX-ENG-005, FIX-HO-017, FIX-SVC-004 (Wave 5), FIX-FUL-004, FIX-DIAG-004; external channel: FIX-ENG-006 and FIX-ID-008 (proposed); OD-W7-03, OD-W7-18, OD-W7-19 | Exit proof of Engagement: an event becomes a notification, consent and preference are rechecked before delivery, a duplicate event sends once, a failure never rolls back the business transaction and reaches a person |

### 2.5 Proposed rows (section 8; none exists until the founder approves)

| Proposed ID | Title | Real dependencies | Why |
|---|---|---|---|
| FIX-HOME-008 (W7-C5) | Home Intelligence: completed-work learning consumers, service history and installed-part projections | FIX-HOME-002 to FIX-HOME-005, FIX-EVT-004, FIX-SVC-004 (Wave 5); OD-W7-08, OD-W7-22 | No row builds the consumers Home Intelligence's specification section 10 names, nor `ServiceHistory` and `InstalledPartProjection`; a slice does not build domain code (G-3) |
| FIX-HOME-009 (W7-C6) | Home Intelligence: warranty and maintenance records | FIX-HOME-002 to FIX-HOME-005; OD-W7-04, OD-W7-05 | `Warranty`, `MaintenanceSchedule`, `MaintenanceRecord` and their state machine and jobs have no row; FIX-HO-016 needs them (G-4) |
| FIX-ENG-006 (W7-C7) | Engagement: delivery channels, provider adapters and delivery webhooks | FIX-ENG-002, FIX-ENG-004, FIX-PLAT-008, FIX-API-005, FIX-SEC-001, FIX-ID-008 (proposed); OD-W7-03, OD-W7-15 to OD-W7-17; a provider ADR | External delivery is vendor-gated; the Wave 2 precedent split adapters into their own row (FIX-DIAG-007) so the vendor choice never holds the domain |
| FIX-ID-008 (W7-C8) | Customer & Identity: contact addresses for delivery | FIX-ID-002, FIX-ID-004, FIX-ID-005, FIX-ID-006; OD-W7-03, OD-W7-12 | Identity holds no email or phone; Engagement may not read another domain's tables or the sign-in provider's data on its own (G-5). Only if the founder chooses email or SMS |

## 3. Gaps, ambiguities and hand-offs inherited from earlier waves

**Hand-offs that name Wave 7 or Engagement (each stays open in its own register; Wave 7 closes or re-hands each):**

- **H-1, offer notification (OD-W4-07, decided in-app plus a person phoning).** Technician App Specification section 13 lists "New job offer" and "Offer expiring"; no Wave 7 row is a technician screen (G-6).
- **H-2, appointment reminder (FIX-FUL-004 hand-off H-7).** `AppointmentReminderProjection` is not built; `REMINDER_LEAD = unresolved('OD-W4-07')`. The lead time is a founder value (OD-W7-10).
- **H-3, scope change and completion before Engagement (OD-W5-07, decided in-app plus a person).** Engagement consumes `SCOPE_CHANGE_REQUESTED` and `WORK_COMPLETED`; the technician's "scope approval/rejection" notice needs `SCOPE_CHANGE_APPROVED` and `SCOPE_CHANGE_REJECTED`, which the Engagement specification does not list (A-1).
- **H-4, sign-off before the Wave 7 screen (OD-W5-09).** Sign-off, outcome and closure server-side only; a person may record sign-off solely at the homeowner's explicit instruction; no review window, no auto-close, the reminder job does not run. FIX-HO-014 replaces the person path with the homeowner's own action (OD-W7-07).
- **H-5, homeowner-visible evidence (OD-W5-10).** "Evidence shown to the homeowner remains a separate privacy decision." FIX-HO-014 needs it (OD-W7-09).
- **H-6, the privacy export notice (FIX-ID-006 decision C11; founder round 15 "the person is notified when it is ready").** Engagement consumes `PRIVACY_EXPORT_READY`; not in the specification's section 10 (A-1).
- **H-7, invitation delivery (OD-W3-14, decided "the inviter copies a one-time link").** Email delivery of invitations was deferred to Engagement; `ORGANIZATION_INVITATION_CREATED` and `HOUSEHOLD_MEMBER_INVITED` exist. Whether Wave 7 sends invitations is OD-W7-18.
- **H-8, credential alerts by message (OD-W5-13 option C, "Add a message channel (Wave 7)").** Not chosen in round 17; listed so no plan assumes it.
- **H-9, the communication topic vocabulary (follow-up IDN2-F2).** "The Engagement requirement decides it." FIX-ENG-002 proposes it; Customer & Identity applies it (OD-W7-18).
- **H-10, FD-13 (warranty and insurance advisory language), OPEN, earliest wave 7.** FIX-HOME-001, FIX-HOME-003 and FIX-HO-003 deferred every warranty record and statement to it; FIX-HO-003's AC-10 proves no warranty wording is shown today.
- **H-11, FD-14 follow-up F-4.** Retention of work-order evidence, device data and other classes; notifications and delivery records join this list (OD-W7-14).
- **H-12, the counsel package.** Counsel round 14 approved approaches and defaults; concrete lists and wording are still owed, and the brief's state-law item 5 ("e-mail, text or phone marketing") is unanswered. Founder round 16's interim pattern ("INTERIM — pending counsel review", test environments only, release gate unchanged) is the precedent for wording here.

**Gaps found while deriving dependencies:**

- **G-1, the catalog's dependency column is unreliable for this wave.** Seven homeowner rows show `-`; FIX-ENG-002 to 005 name only their own domain and FIX-EVT-002; FIX-VS-010 names only FIX-ENG-001 though it cannot prove delivery without the whole domain and a screen. Corrections W7-C1, W7-C2, W7-C4.
- **G-2, FIX-VS-008's catalog dependency FIX-HOME-004 is DONE and supplies nothing.** FIX-HOME-004 deliberately built no consumer. The consumers of `WORK_COMPLETED`, `TECHNICIAN_FINDING_RECORDED`, `PART_INSTALLED` and `SERVICE_OUTCOME_RECORDED` have no row. Correction W7-C3.
- **G-3, no row builds the Home Intelligence learning side.** `ServiceHistory`, `InstalledPartProjection` and the consumers are deferred "to FIX-VS-008 and others" by FIX-HOME-001's plan, but a vertical slice proves, it does not build domain code (Waves 1 to 5 convention). Proposed FIX-HOME-008 (W7-C5).
- **G-4, no row builds warranties or maintenance.** FIX-HO-016 is a screen over `Warranty`, `MaintenanceSchedule` and `MaintenanceRecord`, none of which exists, with the `UNKNOWN -> ACTIVE -> EXPIRING -> EXPIRED` machine and the `WarrantyExpirationScan` and `MaintenanceDueScan` jobs unbuilt. Proposed FIX-HOME-009 (W7-C6); FD-13 and OD-W7-05 gate it.
- **G-5, Engagement has no address to deliver to.** Identity holds no email or phone; the verified sign-in email sits with Stytch. Reading it from the provider per send would couple Engagement to the identity vendor (Constitution section 14) and the provider is not a domain. Proposed FIX-ID-008 (W7-C8), needed only for email or SMS.
- **G-6, FIX-VS-010 says "Clients: All" but only the homeowner has a Wave 7 notification row.** Technician (section 13: offers, reminders, scope decisions, credentials, payout, sync conflicts), contractor and operations notification surfaces have no row. Correction W7-C4 narrows the slice to the homeowner and server; technician notices are an option of OD-W7-18.
- **G-7, payment notifications have no producer.** Engagement consumes `PAYMENT_CAPTURED` and `PAYOUT_FAILED` (Commerce, Wave 6, not yet planned). As Wave 5 gap G-6: the consumers wait and nothing is invented (W7-C10).
- **G-8, critical failures reach "Ops", which is Wave 8.** Invariant 6 and section 20 escalate to an `OpsCase`; the Operations domain is Wave 8. Same shape as OD-W5-02 (OD-W7-19).
- **G-9, the exit gate's journey is wider than the rows.** Phase I lists AI-versus-outcome comparison (Diagnosis `ModelEvaluationProjection`, Intelligence, Wave 9), estimate variance (needs Commerce and contradicts OD-W2-06 "no estimate figures"), technician quality (FD-09 thresholds, OPEN) and maintenance recalculation (needs G-4 and a maintenance source, OD-W7-05). None has a Wave 7 row. Correction W7-C9.
- **G-10, reviews and referrals.** The progress report section 5 describes Wave 7 as delivering "reviews and referrals"; no catalog row names them, though FIX-ENG-001 to 005 cover the specification that owns `Review` and `Referral`. Referral attribution and qualification is Growth's (Wave 9); any referral reward is commercial; Trust & Risk consumes `REVIEW_SUBMITTED` for quality, where FD-09 thresholds are OPEN. OD-W7-06.
- **G-11, conversations.** `Conversation` and `Message` (customer-technician messaging) are Engagement entities with a `ConversationRetention` job; no client row in any wave shows them. OD-W7-11.
- **G-12, the Wave 6 boundary on the completion screen.** Homeowner journey 6 runs "Work complete -> evidence -> signoff -> payment status -> review"; payment status is FIX-HO-013 (Wave 6, not yet planned). FIX-HO-014 shows no payment status (W7-C10).

**Ambiguities in the sources:**

- **A-1, Engagement's consumed events do not match the app specifications.** Engagement section 10 lists eight events. The Homeowner App Specification section 13 also expects safety escalation, en route and arrived, maintenance due and warranty expiring, payment and refund, and service recovery; the Technician App Specification section 13 expects offers, scope decisions, credentials, payout and sync conflicts; H-6 adds `PRIVACY_EXPORT_READY`. Which belong to Engagement as transactional notices and which are Growth's lifecycle outreach ("Maintenance due", "Warranty expiration" are Growth inputs, Day-4 section 26) is the founder's product call (OD-W7-18) and a specification amendment (section 9).
- **A-2, "non-essential delivery".** Invariant 2 rechecks consent, preference and suppression "before non-essential delivery". No source defines which notifications are essential. Counsel (OD-W7-12) and the notification catalogue (OD-W7-18).
- **A-3, list and preference reads.** Specification section 8 has `GetNotifications` but no unread count, mark-read command or preference read; preferences are Customer & Identity's (`GetCommunicationPreferences`, `UpdateCommunicationPreference`). The plan of FIX-ENG-002 adds what the inbox needs by amendment; no preference is stored twice (invariant 1, `PreferenceProjection` is a projection).
- **A-4, who writes a technician-confirmed fact from an event.** Service Execution invariant 6 feeds Home Intelligence asynchronously, so a consumer (a system actor) records the fact; the Home Intelligence amendment of FIX-HOME-003 says a fact with a confirming source "is always recorded by a `user` actor, never by a `system`". OD-W7-22; amendment in section 9.
- **A-5, supersession and replaced equipment.** OD-HOME-003-03 (which sources may supersede which) and FIX-HOME-001 OI-1 (whether a replaced unit needs a "historical" status) are open; a completed replacement job is exactly that case. OD-W7-22.
- **A-6, the order of close, pay and learn.** Day-4 Journey 5 puts the Digital Twin update after payment capture and payout; the catalog puts learning in Wave 7 with no Commerce dependency. This outline reads learning as triggered by Service Execution's events (`WORK_COMPLETED`, `SERVICE_OUTCOME_RECORDED`), not by payment, so it needs no Wave 6 fact (W7-C9); the founder may decide otherwise.
- **A-7, the review window.** FD-10 ("customer review window and payout release", OPEN, Wave 6) and the business plan's "24-hour review" (an owner exhibit proposal, not a decision) both touch sign-off. This outline adopts no window (OD-W7-07).
- **A-8, the source of maintenance schedules.** `CreateMaintenanceSchedule` exists in the specification; no source says who defines an interval (manufacturer data is Ecosystem, Wave 10). OD-W7-05.

## 4. Lanes (proposed)

| Lane | Requirements, in order | Owner | Notes |
|---|---|---|---|
| A - Engagement | FIX-ENG-001, 003, 002, 004 (Part A, then Part B), 005; then FIX-ENG-006 (proposed) | engagement | FIX-ENG-001 first and alone: it sets the `engagement` layout. The Fulfillment and Service Execution order repeated. FIX-ENG-006 waits for the channel decision and the vendor, and may never be needed in Wave 7 (OD-W7-03) |
| A' - Customer & Identity | FIX-ID-008 (proposed) | customer-identity | Only if email or SMS is chosen; may run beside lane A once FIX-ENG-002 fixes the contract it reads |
| B - Home Intelligence | FIX-HOME-008 (proposed), then FIX-HOME-009 (proposed) | home-intelligence | FIX-HOME-008 needs FIX-SVC-004 (Wave 5); FIX-HOME-009 needs FD-13 and OD-W7-05 and blocks nothing else |
| C - Homeowner app | FIX-HO-018, 014, 015, 017, 016, 019, 020 | client/homeowner | One `apps/homeowner` owner at a time, shared with the Wave 5 homeowner rows FIX-HO-011 and 012. FIX-HO-018 may start first, before any domain row |
| D - Slices | FIX-VS-008, FIX-VS-010, each in two parts | home-intelligence/service-execution; engagement | Part 1 server-side in CI, Part 2 browser and Staging with a forced-failure run, as FIX-VS-001 to 005 |

Same concurrency convention as Waves 1 to 5 (proposed): one requirement alone first, then up to three in implementation across all running waves, disjoint packages, file-ownership maps for `apps/api/src/bootstrap.ts`, `apps/worker/src/bootstrap.ts`, the permission seed and `contracts/api/openapi.yaml`. If Wave 5 is still running, its lanes count toward the three.

## 5. What can start before Wave 6, and how early the wave can begin

**No Wave 7 row depends on Wave 6 by the catalog's column**, and none does by its real dependencies either once W7-C10 is accepted (payment consumers wait for Commerce, payment status stays in FIX-HO-013, the analytics baseline does not cover FIX-HO-013's screen). Without W7-C10, three things need Wave 6: FIX-ENG-004's `PAYMENT_CAPTURED` and `PAYOUT_FAILED` consumers, the "payment status" step of FIX-HO-014, and the `payment_ui_opened` event of FIX-HO-020. The progress report's "after Wave 6" is the default wave order, not a dependency. Starting before earlier waves finish is an owner decision ("a later wave may start early only when its dependencies are satisfied and the architecture is stable", progress report section 5; OD-W7-02).

Precisely, by group:

1. **No dependency on Wave 5 or Wave 6; could start on approval of OD-W7-01 and OD-W7-02:** FIX-ENG-001, FIX-ENG-003, FIX-ENG-002, FIX-ENG-004 Part A (consumers of the Identity, Diagnosis and Fulfillment events already registered), FIX-ENG-005 (on Part A), FIX-HO-017 (in-app inbox and preferences, on FIX-ENG-005), FIX-HO-018. Proposed FIX-ID-008 and FIX-ENG-006 are not wave-gated but wait on OD-W7-03 and the vendor (OD-W7-15 to 17).
2. **No Wave 6 dependency; each starts when the named Wave 5 rows merge:** FIX-ENG-004 Part B (FIX-SVC-004); proposed FIX-HOME-008 (FIX-SVC-004); FIX-HO-014 (FIX-SVC-005, FIX-TECH-012, FIX-HO-011); FIX-HO-015 (FIX-HOME-008, so FIX-SVC-004); FIX-VS-008 (FIX-VS-005); FIX-VS-010 (FIX-ENG-004 Part B, so FIX-SVC-004); FIX-HO-019 (FIX-HO-015); FIX-HO-020 (the homeowner rows). FIX-SVC-004 is Wave 5 sequence 04 and FIX-VS-005 is sequence 22, so group 2 is gated first by an early Wave 5 row and last by the end of Wave 5.
3. **No wave dependency; gated by founder and counsel answers:** proposed FIX-HOME-009 and FIX-HO-016 (FD-13 via OD-W7-04, OD-W7-05).

So the earliest Wave 7 can begin is the founder round that approves this package, with lane A and FIX-HO-018 alongside Wave 5; the earliest it can end is after FIX-VS-005 (Wave 5) and the FD-13 answers.

## 6. Boundaries

**With Wave 5 (Service Execution).** Wave 7 consumes `TECHNICIAN_FINDING_RECORDED`, `PART_INSTALLED`, `WORK_COMPLETED`, `CUSTOMER_SIGNED_OFF`, `SERVICE_OUTCOME_RECORDED` and `SCOPE_CHANGE_*`; it changes no Service Execution rule. FIX-HO-014 calls the Wave 5 sign-off command; who may sign off is OD-W5-05 (the request's creator, recent sign-in).

**With Wave 6 (Commerce, not yet planned).** Wave 7 builds no price, amount, payment, refund, payout, earnings or estimate field or notice. Payment notifications (`PAYMENT_CAPTURED`, `PAYOUT_FAILED`) and the completion screen's payment status wait for Commerce (W7-C10). The review window and payout release (FD-10) are Commerce's and the founder's.

**With Wave 8 (Operations).** Ops cases, the messaging workbench ("Messages: send via governed operations", Operations App Specification) and the support roster (FD-15) are Wave 8; the interim path for delivery failures is OD-W7-19, never a table edit.

**With Wave 9 (Growth, Intelligence).** Lifecycle and promotional outreach (maintenance-due and warranty-expiring campaigns, `CAMPAIGN_SEND_REQUESTED`), referral attribution, frequency policy for promotional delivery (Constitution section 24), AI-versus-outcome evaluation and analytics dashboards are not in Wave 7. Nothing in Wave 7 sends a marketing message.

**With Wave 10 (Ecosystem).** Manufacturer, builder and warranty-partner data feeds; document extraction.

**Not in this wave (explicit).** Marketing or promotional sends; referral rewards; public ratings, rankings or technician scores; technician quality updates and any suspension effect (FD-09); estimate variance; AI auto-approval of anything; warranty coverage determinations or insurance advice; property documents and manuals (FD-14 F-4); customer-technician conversations unless OD-W7-11 says otherwise; native push; technician, contractor and operations notification screens unless OD-W7-18 adds them.

## 7. Exit criteria (draft)

- A completed professional job leaves technician-confirmed facts, installed parts, the outcome and a service-history entry in the twin, each with provenance (source, actor, time, status), and AI-inferred facts are never silently confirmed (FIX-VS-008; Home Intelligence invariants 1 to 3, 6).
- A failure of the learning projection never rolls back or blocks the completed job and reaches a person (Home Intelligence section 17).
- A homeowner can see completed work and sign it off or report a problem through the server; with any unanswered founder value the screen fails closed (FIX-HO-014).
- An event becomes a notification through Engagement; consent, preference and suppression are rechecked at delivery time; a duplicate event sends once; a delivery failure never rolls back the triggering transaction; a provider timeout is never recorded as delivered; a critical failure reaches a person (FIX-VS-010; Engagement invariants 1 to 6).
- No message carries more customer or service content than the founder and counsel allow, and no external channel is switched on for real people before counsel's wording (OD-W7-12, OD-W7-13).
- No warranty or insurance statement is shown beyond the approved advisory wording; no coverage is ever determined (FD-13).
- The homeowner app is installable and update-safe, and the agreed accessibility gates pass on the Wave 7 screens.
- `FIX-VS-008` and `FIX-VS-010` pass in CI and on Staging, including a forced-failure run that ends in the interim fallback. The comparisons of the Phase I journey are carried as W7-C9 decides.

## 8. Catalog corrections (proposed: W7-C1 to W7-C11; the founder round decides each; nothing here edits the catalog)

| # | Proposal | Reason |
|---|---|---|
| W7-C1 | Replace the dependencies of FIX-ENG-001 (`-`) and FIX-ENG-002 to 005 with the real ones of section 2.2; record FIX-ENG-004 in two parts (A: registered producers; B: Service Execution events) | G-1 |
| W7-C2 | Replace `-` for FIX-HO-014 to FIX-HO-020 with the real dependencies of section 2.3 | G-1 |
| W7-C3 | FIX-VS-008: keep FIX-VS-005 and FIX-HOME-004; add FIX-SVC-004, FIX-HOME-008 (W7-C5) and FIX-HO-015. Record that FIX-HOME-004 built no consumer | G-2 |
| W7-C4 | FIX-VS-010: add FIX-ENG-002 to 005, FIX-HO-017 and the producers of section 2.4; narrow "Clients: All" to Homeowner for the Wave 7 proof unless OD-W7-18 adds technician notices | G-1, G-6 |
| W7-C5 | New row FIX-HOME-008, Wave 7, owner home-intelligence: the learning consumers, `ServiceHistory` and `InstalledPartProjection` (section 2.5) | G-3 |
| W7-C6 | New row FIX-HOME-009, Wave 7, owner home-intelligence: `Warranty`, `MaintenanceSchedule`, `MaintenanceRecord`, their machine and scans, gated on FD-13 and OD-W7-05 | G-4 |
| W7-C7 | New row FIX-ENG-006, Wave 7, owner engagement: external channels, provider adapters and the delivery webhook; only if OD-W7-03 chooses an external channel; the provider is chosen by a new ADR (precedent ADR-0016) | Vendor isolation; Wave 2 precedent FIX-DIAG-007 |
| W7-C8 | New row FIX-ID-008, Wave 7, owner customer-identity: verified contact addresses for delivery, in export and erasure; only if OD-W7-03 chooses email or SMS | G-5 |
| W7-C9 | Record that the Phase I exit gate is evidenced by the learning data FIX-VS-008 proves; AI-versus-outcome evaluation, estimate variance, technician quality and maintenance recalculation are not Wave 7 evidence (Wave 9 Intelligence, Commerce, FD-09 and FIX-HOME-009 respectively) unless the founder pulls a row forward | G-9; mirrors W5-C6 |
| W7-C10 | Record that payment notifications and the completion screen's payment status wait for Commerce (Wave 6, not yet planned): FIX-ENG-004's payment consumers wait for a producer, FIX-HO-014 shows no payment status, FIX-HO-020 does not cover FIX-HO-013 | G-7, G-12; removes every Wave 6 dependency |
| W7-C11 | Specification amendments (section 9), recorded as dated notes at planning | A-1 to A-5 |

The four new rows would take Wave 7 from 14 to 18 and the catalog from 227 to 231. No ID is reused or renumbered; the IDs are the next free numbers today and are confirmed when the round decides.

**Added 2026-11-27 (after approval; owner question round, `docs/01-business/founder-decisions/founder-round-22.md`, gap G-HOME-008-1):**

| # | Correction | Reason |
|---|---|---|
| W7-C12 | New row FIX-SVC-008, Wave 7, owner service-execution (Home Intelligence and the technician app participating): the part's make, model and serial number and the home equipment id in a new `CONFIDENTIAL` version of `PART_INSTALLED` (or a new catalogued event), the technician picking the equipment, and the technician-confirmed equipment facts of FIX-HOME-008 Part 2 under OD-W7-22 option A; sequence 12, before FIX-VS-008, which gains it as a dependency. Catalog Wave 7 from 18 to 19, catalog total 248 to 249 after the Wave 8 rows of round 23. Approved by the owner's merge of the pull request that adds it | G-HOME-008-1 remedy (a): no equipment datum reaches Home Intelligence today (FIX-HOME-008 plan D-3) |

## 9. Specification amendments (proposed; approved only with W7-C11; wording closed at planning)

- **Engagement section 10 (consumed events):** add the events of the founder's notification catalogue (OD-W7-18), at least `SCOPE_CHANGE_APPROVED`, `SCOPE_CHANGE_REJECTED`, `CUSTOMER_SIGNED_OFF` (if reviews are in), `PRIVACY_EXPORT_READY`; and the projection and deletion events `CONSENT_WITHDRAWN`, `COMMUNICATION_PREFERENCE_CHANGED`, `USER_DELETION_DUE` (ADR-0017). Record that `PAYMENT_CAPTURED`, `PAYOUT_FAILED` and `CAMPAIGN_SEND_REQUESTED` have no producer yet.
- **Engagement section 8 (queries) and section 7 (commands):** the inbox list, unread count and mark-read (A-3); which of `RequestReview`, `SubmitReview`, `CreateReferral`, `CreateConversation`, `SendConversationMessage` are built in Wave 7 (OD-W7-06, OD-W7-11).
- **Engagement section 6:** what "non-essential" means, once counsel answers (A-2).
- **Customer & Identity:** the communication topic vocabulary (IDN2-F2) and, with W7-C8, the contact-address entity, its verification and its place in export and erasure.
- **Home Intelligence sections 5, 6 and 10:** how a consumer records a technician-confirmed fact (A-4), the supersession rank and the historical status for replaced equipment (A-5), and the `ServiceHistory` and `InstalledPartProjection` shapes.
- **API and Contract Specification section 13:** the notification, preference, history, completion and maintenance routes the plans add.
- **Homeowner App Specification section 5:** `/service/:id/complete` without payment status until FIX-HO-013; `/history` per property.

## 10. Risks (engineering facts and questions)

- **Delivery is ambiguous by nature.** "notification queued != delivered" (Constitution section 23). A provider timeout, a lost webhook or a duplicate callback must never become "delivered"; the webhook foundation (FIX-API-005) and consumer dedupe exist, the provider's own event id scheme does not until a provider is chosen.
- **Consent is checked twice and owned once.** Customer & Identity holds consent and preferences; Engagement holds only a projection (invariant 1). A stale projection could send after a withdrawal: the recheck must read the owning domain at delivery time (invariant 2), and the plan decides how a projection lag fails (closed: no send).
- **FD-14 has no transactional-messaging consent.** The five consents are media, audio, AI training, marketing and waitlist. Whether transactional email, SMS or push needs its own consent, opt-out or record is counsel's (OD-W7-12). An SMS channel also needs a phone number Fixora does not hold today and verification of it.
- **Quiet hours and frequency are values Fixora has not decided.** No source sets any. The placeholder sends nothing time-based and nothing external (OD-W7-10).
- **Provider selection is a vendor decision with spend.** Today's monitored budget is Railway hosting ($50 a month) and AI ($50 a month); messaging is new spend. Constitution section 33 lists provider choices as unresolved; the AI precedent was an evidence table, a founder pick and an ADR. Engineering states criteria only (OD-W7-15 to 17).
- **Sending identity.** Sign-in emails already come from the identity provider (FIX-HO-021); a second sender (Fixora's own transactional mail) changes what a homeowner sees and what a phishing look-alike could copy. Which domain sends, and how it is authenticated, is the owner's; the apex domain's existing mail setup must not be changed.
- **Message content leaks.** Previews on a locked phone or in a shared inbox can expose service, address or safety content (Engagement section 18). The template content allowed per channel is counsel's and the founder's (OD-W7-13).
- **Advisory language.** Warranty and insurance outputs remain advisory and "never definitive coverage determination" (business plan section 8.12); maintenance prompts can read as advice. Interim wording may exist in test environments only (round 16 pattern); release waits for counsel.
- **Learning without inventing thresholds.** Recording facts needs no threshold. Comparing AI to outcome, scoring technicians or recalculating maintenance would need values (FD-03, FD-09, a maintenance source) that are OPEN; Wave 7 records the data and computes nothing that needs them (W7-C9).
- **Provenance actor conflict.** A-4: the plan cannot ship technician-confirmed facts written by a system actor without an amendment.
- **Service worker caching.** A homeowner service worker that caches the wrong response would serve stale scope, sign-off or payment state; the Client Experience Standard section 10 never-cache list binds FIX-HO-018 and FIX-HO-019.
- **Push on iOS.** Whether web push reaches an iPhone user who has not installed the PWA is a platform behaviour engineering has not verified; the vendor and platform evidence must confirm it before push is chosen (OD-W7-17).
- **Erasure reaches the provider.** An external provider keeps message logs; FD-14 statement 2 and ADR-0017 require deletion to reach them or be disclosed. Part of the vendor criteria and OD-W7-14.

## 11. Open decisions (all with options in `founder-decisions-needed.md`)

OD-W7-01 approval, catalog corrections and specification amendments; 02 start timing beside Wave 5; 03 channels; 04 FD-13 warranty and insurance language; 05 maintenance source; 06 reviews, ratings and referrals; 07 sign-off meaning and closure; 08 what a completed job teaches the twin; 09 homeowner-visible evidence and history visibility; 10 reminders, quiet hours and frequency; 11 conversations; 12 messaging consent and contact law (counsel); 13 advisory and message-content wording (counsel); 14 retention and deletion of engagement records (counsel with founder); 15 email provider criteria; 16 SMS provider criteria; 17 web push approach; 18 notification catalogue and preference vocabulary; 19 delivery-failure fallback before Operations; 20 homeowner PWA and offline reads; 21 homeowner analytics and accessibility; 22 Digital Twin write mechanics.
