# FIXORA

# Technician App Specification

## App-Specific Product & Technical Specification

**Status:** Architecture-aligned implementation specification  
**Parent documents:** Fixora Day-4 Target Architecture & Evolution Blueprint; Fixora Day-4-Compatible Initial Deployment Specification; Fixora Client & Experience Architecture Standard  
**Strategy:** Day-4 capable, Day-1 operable  
**Infrastructure:** Cloudflare + Railway  
**Rule:** This specification defines client behavior. It does not redefine domain ownership, policy authority, payment truth, or other backend architecture.

---

# 1. Application Decision

**Form:** Mobile-first installable PWA with explicit future native-client seam

**Primary audience:** Approved technicians working in the field

**Purpose:** Help technicians accept appropriate work, travel to the job, validate diagnosis, confirm/change scope, capture evidence, complete work, and get paid with minimal field friction.

# 2. Product Principles

- The application is a client of Fixora domains; it is not a second business-rule engine.
- Server-confirmed state is authoritative.
- Every critical action has a clear success, pending, rejected, and recovery state.
- Human fallback is visible where automation can fail.
- Safety, payment, eligibility, scope, and policy decisions fail closed.
- The experience should reduce uncertainty rather than expose internal architecture.

# 3. Jobs to Be Done

Field priorities:

- One-handed/touch-friendly operation.
- Minimize typing.
- Fast access to current job.
- Clear distinction between AI hypothesis and technician-confirmed finding.
- Strong offline/reconnect behavior.
- Never hide unsynced work.
- Make customer approval status unmistakable.
- Make credential or eligibility blocks explicit before a technician travels unnecessarily.

# 4. Information Architecture

```text
Today
├── Job Offers
├── Schedule
├── Active Job
│   ├── Customer / Property Context
│   ├── Diagnostic Brief
│   ├── Navigate / ETA
│   ├── Arrive
│   ├── Findings
│   ├── Scope
│   ├── Scope Change
│   ├── Parts
│   ├── Evidence
│   └── Complete
├── Earnings
├── Credentials
└── Account / Sync Status
```

# 5. Route / Screen Inventory

| Area / Route           | Screen             | Purpose                                         |
| ---------------------- | ------------------ | ----------------------------------------------- |
| /today                 | Today              | Schedule, active job, sync/credential alerts    |
| /offers                | Job offers         | Eligible offers and expiry                      |
| /offers/:id            | Offer detail       | Job context and accept/decline                  |
| /schedule              | Schedule           | Upcoming assignments                            |
| /jobs/:id              | Job workspace      | Primary field workflow                          |
| /jobs/:id/brief        | Diagnostic brief   | AI/customer evidence and known property context |
| /jobs/:id/navigation   | Navigation         | Address/route handoff and ETA                   |
| /jobs/:id/findings     | Findings           | Technician-confirmed observations               |
| /jobs/:id/scope        | Scope confirmation | Confirm or revise proposed scope                |
| /jobs/:id/scope-change | Scope change       | Request customer approval                       |
| /jobs/:id/parts        | Parts              | Parts used/planned                              |
| /jobs/:id/evidence     | Evidence           | Before/after/completion evidence                |
| /jobs/:id/complete     | Completion         | Checklist and technician completion             |
| /earnings              | Earnings           | Completed jobs/payout status                    |
| /credentials           | Credentials        | License/insurance/training status               |
| /sync                  | Sync center        | Pending uploads/mutations/conflicts             |

Routes are illustrative contract names; final URL naming may be adjusted without changing domain ownership.

# 6. Navigation Rules

- Navigation reflects the user's role and current context.
- Deep links should resolve safely after authentication.
- Returning from authentication should preserve the intended destination when authorized.
- Critical in-progress workflows should warn before destructive navigation.
- Badge counts are projections and must reconcile with server state.

# 7. Primary Journeys

## 1. Accept Offer

**Goal:** Secure one technician assignment

```text
Offer -> inspect context -> accept -> server atomic lock -> assignment confirmed
```

**Critical rules:** Concurrent acceptance must resolve server-side; local acceptance is not final until confirmed.

## 2. Travel & Arrive

**Goal:** Move from assignment to on-site

```text
Assigned -> schedule -> navigate -> en route -> ETA -> arrive
```

**Critical rules:** Location supports operations but does not replace explicit state transitions.

## 3. Validate Diagnosis

**Goal:** Create technician truth

```text
Review brief -> inspect property -> record findings -> confirm/modify diagnosis
```

**Critical rules:** Technician finding remains separate from AI analysis and becomes key learning signal.

## 4. Confirm Scope

**Goal:** Authorize work correctly

```text
Findings -> scope -> customer confirmation -> work start
```

**Critical rules:** Cannot start work requiring approval until server confirms valid scope state.

## 5. Change Scope

**Goal:** Handle newly discovered work

```text
In progress -> propose delta -> customer reviews -> server approval -> resume
```

**Critical rules:** Offline proposal can be drafted; approval itself is server authoritative.

## 6. Capture Evidence & Complete

**Goal:** Close defensible service record

```text
Before/after evidence -> tasks/parts -> completion -> sync -> server validates -> complete
```

**Critical rules:** Local evidence is not preserved evidence until uploaded and attached.

## 7. Recover From Offline

**Goal:** Continue safely in poor connectivity

```text
Network lost -> work from cached assigned job -> draft allowed actions -> queue allowed mutations -> reconnect -> reauth/version check -> sync
```

**Critical rules:** Conflicts involving scope, payment, assignment, safety, or eligibility require review rather than silent merge.

# 8. Domain and API Dependencies

| Client capability              | Owning backend domain   | Interaction       |
| ------------------------------ | ----------------------- | ----------------- |
| Technician profile/eligibility | Marketplace Supply      | queries           |
| Offers/assignment/ETA          | Marketplace Fulfillment | commands + status |
| Diagnostic brief               | Diagnosis & AI          | read projection   |
| Property context               | Home Intelligence       | read projection   |
| Findings/scope/work/evidence   | Service Execution       | commands          |
| Policy/blocks                  | Trust & Risk            | server decisions  |
| Earnings/payout                | Commerce                | read status       |
| Notifications                  | Engagement              | queries           |

The client MUST NOT write domain tables or bypass owning-domain APIs.

# 9. Client State Model

Use four categories:

```text
Remote authoritative state
Query/cache projection
Local UI/form state
Draft/pending intent
```

State libraries are implementation choices. The architecture requires clear ownership and invalidation, not a specific library.

# 10. Authentication and Authorization

- Use shared Fixora auth client.
- Server authorization is final.
- Route guards improve UX but do not grant permission.
- Session expiry preserves safe drafts.
- Sensitive actions may require recent authentication.
- Access-denied states must not leak protected data.

# 11. Offline / Connectivity Behavior

Technician PWA has the strongest offline requirements.

Cache:

- Current assigned-job context.
- Diagnostic brief needed for current job.
- Safe property context.
- Draft findings/scope notes.
- Evidence upload metadata.

Potentially queue offline when explicitly allowlisted:

- Draft finding updates.
- Non-authoritative notes.
- Evidence metadata.
- Completion checklist progress.

Require live server validation before authoritative commitment:

- Job acceptance if offer may expire/change.
- Arrival where policy requires current assignment.
- Final scope confirmation.
- Customer scope approval.
- Payment-related action.
- Eligibility-sensitive transition.
- Final completion when required evidence/policy must be validated.

Every pending operation is visible in Sync Center. Reconnect performs reauthentication, authorization, policy, entity-version, and idempotency checks.

# 12. Realtime Behavior

Use HTTP as default. Use polling or SSE only where status freshness materially improves the workflow.

On reconnect or SSE restart, refetch authoritative state rather than assuming no events were missed.

# 13. Notifications

Key notifications:

- New job offer
- Offer expiring
- Assignment confirmed
- Appointment reminder/change
- Customer cancellation
- Scope approval/rejection
- Ops message
- Credential expiring/suspended
- Payout status
- Sync conflict requiring action

Web push should be supported where reliable; SMS may remain a fallback for critical field events.

# 14. Error and Recovery UX

The application must handle:

- Validation failure
- Authorization failure
- Policy rejection
- Stale entity/version conflict
- Provider failure
- Media failure
- Network/offline
- Session expiration
- Unexpected server failure

Where human operations can resolve the issue, provide a support/escalation path rather than an endless retry loop.

# 15. Analytics

Examples:

- offer_viewed
- offer_accept_attempted
- assignment_confirmed
- en_route_started
- arrival_attempted/confirmed
- diagnostic_brief_viewed
- technician_finding_saved
- scope_confirmation_started/completed
- scope_change_requested
- evidence_captured
- evidence_upload_failed/recovered
- completion_attempted/confirmed
- offline_entered
- sync_started/completed/conflicted
- navigation_handoff

Server events determine assignment, completion, and payout truth.

Server-side canonical events remain the source for business outcomes.

# 16. Accessibility

Target WCAG 2.2 AA where practical.

Required:

- Keyboard support where relevant
- Semantic structure
- Accessible labels
- Visible focus
- Error association
- Screen-reader status updates
- Touch target sizing for mobile surfaces
- Reduced-motion support
- Accessible media alternatives

# 17. Security and Privacy

- Minimize customer PII in local cache.
- Signed media URLs expire.
- Clear local data after job retention window/policy.
- Location collection must be purpose-limited.
- No background location promise until supported and approved.
- Device loss should not expose indefinite job/customer data.
- Credential documents use private storage.
- Future native app must use the same server authorization model.

# 18. Performance Targets

Architecture goals:

- Fast first meaningful experience on typical consumer/mobile networks where applicable.
- Avoid large blocking bundles.
- Lazy-load heavy media/map/admin modules.
- Compress/resize media client-side only when quality and evidence requirements allow.
- Do not keep requests open for long-running AI/worker operations.
- Show state/progress and poll/subscribe instead.

Numeric SLOs should be finalized with production telemetry rather than invented here.

# 19. Feature Flags

Use flags for controlled rollout of:

- New workflows
- AI result presentation
- Realtime features
- New capture flows
- Experimental marketplace features

Flags do not replace server authorization or policy.

# 20. Observability

Capture:

- App/build version
- Route/screen
- Runtime errors
- API failures
- Correlation IDs
- Network state where relevant
- Media failures
- Permission failures
- Critical workflow abandonment
- Feature-flag exposure

# 21. Testing

Minimum:

- Component tests
- Contract tests
- Critical E2E journeys
- Authorization negative tests
- Error/recovery tests
- Accessibility checks
- Cross-browser/device coverage appropriate to this app
- Feature-flag tests

# 22. Acceptance Criteria for Initial Production Release

The initial release is ready when:

1. Authentication and authorization are proven.
2. Core navigation is stable.
3. Critical journeys complete end-to-end against staging.
4. Loading/error/empty states are implemented.
5. Audit-relevant actions reach backend audit.
6. Correlation IDs appear in client/server telemetry.
7. Accessibility checks pass agreed gates.
8. Analytics events are documented.
9. Failure paths have recovery or Ops fallback.
10. No client-only business invariant exists.

# 23. Deliberately Deferred

- Native iOS/Android app until field evidence justifies it.
- Continuous background location if PWA/platform reliability is insufficient.
- Bluetooth/NFC/device integrations.
- Advanced inventory/supply-house scanning.
- Full offline replication of all technician history.
- Autonomous scope approval.

# 24. Claude Implementation Guidance

For each feature Claude must identify:

```text
owning domain
API/query/command
required permission
policy decision
client state
offline classification
idempotency requirement
eventual/realtime status behavior
error codes
analytics
tests
```

Claude must not invent founder/legal/commercial thresholds.

# 25. Definition of Done

A feature is done when implementation, tests, contracts, telemetry, accessibility, error states, and documentation agree with this specification and the parent architecture documents.

# Amendment 2026-11-10: section 5, availability entry (OD-W4-13, correction W4-C2)

Recorded when founder round 11 approved the Wave 4 specification amendments (OD-W4-13 option A). `SetAvailability` is a Marketplace Supply command and no Wave 3 screen sets it (Wave 3 gap G-3). Where the technician enters availability in the route and screen inventory of section 5 is decided by OD-W4-11 (`docs/execution/wave-4/founder-decisions-needed.md`) and written into this section when FIX-TECH-004 is planned. The text above is unchanged and reads together with it; this note chooses no screen and no value.

# Amendment 2026-11-15: section 11, the diagnostic brief is not cached (FIX-TECH-006, ruling D6)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. Section 11 lists "Diagnostic brief needed for current job" among the cached items. That item is **amended: the brief is held in component memory only and is never persisted by the client** (no `localStorage`, `sessionStorage`, IndexedDB or cache API). The reason: the brief carries AI output and homeowner-derived data, and access to it ends when the assignment ends (FIX-TECH-006; OD-W4-09). A persisted copy cannot be recalled when access ends, and what a technician may keep after completion is the founder's and counsel's decision, still open. While the connection is lost the screen may keep showing the copy in memory, marked as possibly out of date, with the safety text inside the same block. An offline cache of the brief needs OD-W4-09 answered and a server-driven purge, and returns as its own requirement. The other items of section 11 (assigned-job context, safe property context, drafts, evidence metadata) are unchanged. This note chooses no value.

# Amendment 2026-11-24: section 5, My jobs and Set the visit time (FIX-TECH-020)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. Section 5 gains two built routes: **`/jobs`, My jobs** (every live assignment of the technician, offer-born and staff-assigned alike, from `ListMyAssignments`; unscheduled first; trade, area and the homeowner's windows; each job opens its appointment when the server names one, the visit-time form when the server says a visit time may be set, and the diagnostic brief) and **`/jobs/:id/visit-time`, Set the visit time** (OD-W4-04 A: the technician places the arrival window inside one of the homeowner's windows and inside their own declared availability; `ScheduleAppointment` decides and its answer is final). The header gains "My jobs" and the accepted-offer screen links to it. The `/jobs/:id` job workspace of section 5 is not built by this row. The server states, for each job, the arrival-window length of the applying scheduling version (null when that version refuses the job) and, for each job and on the technician's own appointment read, the time zone of the job's area (gaps G-TECH-020-1 and 2, closed the same day by the lead's ruling): the technician chooses a day and one start from a list built from the meeting of the homeowner's windows with their own availability (every 30 minutes, an engineering step), the end is the start plus the stated length, and those screens show times in the job's zone, named (UTC with the label when none is stated). With no stated length no time is offered. The schedule list, the availability editor and the technician-side reschedule entry keep UTC with the label (FIX-TECH-004 H1, H5). No address, contact, ETA or location is shown (OD-W4-05, 06, 09). This note chooses no value.

# Amendment 2026-11-25: section 5, Findings (FIX-TECH-007)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. Section 5's **`/jobs/:id/findings`, Findings** is built (keyed by the job's service request, like the brief): the technician's own findings of the job's work order as Service Execution holds them, and the form that records one or corrects one, offered exactly when the server says a finding may be recorded and only on the findings it lists as correctable. The AI hypothesis of the diagnostic brief is shown in its own region, labelled as not a finding, read in memory only (amendment of 2026-11-15). Every save is pending until the server confirms it; a refusal says that nothing was saved and keeps the text; an unknown outcome says it may or may not have been saved and is checked with the same key and body. The only job data kept on the device is an unresolved send (its key and exact body), bound to the signed-in person (another person's is deleted, never shown or sent) and cleared at every sign-out (OD-W5-12 option A), when the server answers it, or when the person forgets it; the server's 30-day idempotency-key lifetime is an engineering upper bound on it, not a device retention window (that stays the founder's); no offline queue exists yet (FIX-TECH-016). My jobs and the brief link to the screen. When the server says the work order may be accepted, the screen offers "Accept this job and start your review" (accepting also begins the technician's review, `AcceptWorkOrder`), with the same intent discipline; once Fixora confirms it, the form to record a finding appears (lead ruling of 2026-11-25 on G-TECH-007-1). This note chooses no value.

# Amendment 2026-11-25: sections 4, 5 and 11, Scope (FIX-TECH-008)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. Section 5's **`/jobs/:id/scope`, Scope confirmation** is built (keyed by the job's service request, like the findings, and reached from the findings screen): the job's current scope version and every version as Service Execution holds them (a version is immutable once recorded), the form in which the technician writes and revises the scope and confirms it, offered exactly when the server says `ConfirmScope` would accept it now, and "Start work", offered exactly when the server says `StartWork` would accept it now. On the server as built no proposed version exists before the confirmation (`ConfirmScope` appends the technician's words as the next version and confirms it in one transaction), so the "proposed scope" of section 4 is the technician's own text on the screen; nothing of the AI preliminary result is copied into it. The Diagnosis & AI preliminary scope is never served to a technician (FIX-TECH-006 ruling D5: the brief carries no scope prose, and the app refuses a brief that holds one), so there is nothing the screen could pre-fill even if a source allowed it. Section 4's "customer confirmation" before work start is read with OD-W5-03 as decided on 2026-11-16 (option A): "Every change to a confirmed scope requires the homeowner's approval; technician confirmation is always required before work; nothing is auto-approved." The decision names the homeowner's approval for changes to a confirmed scope and the technician's confirmation before work; it names no homeowner approval of the first confirmed scope (as FIX-SVC-006 D-6 also records: the homeowner's agreement to the first price is the payment authorization, Wave 6), so the Wave 5 screen starts work on the technician-confirmed scope once the server allows it. Section 4's rule is met by the server's statement: while the server reports no confirmed scope the screen offers no start of work and says so, and the server refuses a start made anyway. Section 11's "final scope confirmation" needs live server validation: nothing is queued; a tap while the device says it is offline sends and keeps nothing; every confirmation is pending until the server confirms it; a stale version shows what Fixora holds now beside the technician's unsent words, never merges or resends them, and points to the company or Fixora (Client Experience Standard section 26). The only job data kept on the device is an unresolved send (its key and exact body), under the same rules as the findings screen (bound to the signed-in person, cleared at every sign-out, when answered or when forgotten). The screen shows and sends no price or amount (OD-W5-04): on a work order whose scope is already priced (FIX-SVC-006), the server does not offer the confirmation, and a confirmation refused for want of a price says that this version cannot be confirmed from this screen; price entry is Wave 6's (`docs/implementation/FIX-TECH-008-plan.md`).

# Amendment 2026-11-25: sections 5 and 11, Scope change (FIX-TECH-009)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. Section 5's **`/jobs/:id/scope-change`, Scope change** is built (keyed by the job's service request, like the scope, and reached from the scope screen): the job's current authorised scope, every requested change with the version it proposes and the homeowner's decision as the server holds it ("Waiting for the homeowner's decision", "Approved by the homeowner", "Rejected by the homeowner"), and the form that requests a change, offered exactly when the server says `RequestScopeChange` would accept it now. Journey 5's "propose delta" is the whole scope as it should be after the change, recorded as a new version based on the current one (the server stores full versions); the technician may copy the current words into the form by a tap, and nothing else is pre-filled. Only one change can wait for a decision at a time (OD-W5-06): while one waits, no second is offered and the screen says why, reads Fixora again every 30 seconds while it is open (OD-W5-07 option A) and promises no answer or time. After an approval the approved version is the current scope and work continues on it. After a rejection the screen offers the path the technician records ("Continue the work under the current approved scope" or "Stop the job"), offered exactly when the server says `RecordRejectionPathChoice` would accept it, then shows the recorded choice and whether a person at Fixora has confirmed it; nothing changes on the job until a person confirms it (OD-W5-06 option A), and the screen points to the company or Fixora while it waits. Section 11's "customer approval" needs live server validation: a request or a path is never queued; a tap while the device says it is offline sends and keeps nothing, while the words being written stay on the page (journey 5: a proposal may be drafted offline). A stale version shows what Fixora holds now (a change now waiting included) beside the technician's unsent words, never merged or resent. The only job data kept on the device is an unresolved send, under the same rules as the findings and scope screens. The screen shows and sends no price or amount (OD-W5-04): on a work order whose scope is priced (FIX-SVC-006) the server does not offer a change without a price, and the screen says only that the change cannot be requested from this screen; price entry is gap G-TECH-008-1.

# Amendment 2026-11-26: sections 5, 11 and 18, Evidence (FIX-TECH-010)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. Section 5's **`/jobs/:id/evidence`, Evidence** is built (keyed by the job's service request, like the scope, and reached from the scope screen): every evidence row of the job's work order as Service Execution holds it (attached, started and not confirmed, or not attached), and the controls that add a photo, offered exactly when the server says the evidence commands accept a photo now and states the configured limits, and when the app knows the storage origin. A photo is labelled with one of the contract's kinds (before work, after work, scope change, completion), taken with the device's own camera (a file input that opens the camera only at the tap; the page calls no camera interface) or chosen from the device, and added one at a time (the server keeps one unconfirmed upload per work order). Journey 6's rule is met: a photo on the page is said to be not evidence until Fixora attaches it, and it is listed as attached only from the server's read after the server checked the stored object. The upload link is held in memory only. Section 11's "evidence metadata" may queue offline only through FIX-TECH-016; here nothing is queued, a tap while the device says it is offline sends nothing, and no job data of this screen is kept on the device. Section 18: the photo is sent as the device made it (no compression or resizing), since no evidence requirement allows it yet (OD-W5-08). Viewing an attached photo again is not built (gap G-TECH-010-1). This note chooses no value.

## Amendment 2026-11-27: FIX-TECH-012 (complete work)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. Section 5's **`/jobs/:id/complete`, Completion** is built (keyed by the job's service request, reached from the scope screen): the checklist is the server's statement of what completion needs (the governed evidence minimums of OD-W5-08 with the verified photos Fixora holds of each kind, and the kinds still missing, by the server's word; the screen counts nothing), and completing is offered exactly when the server says the work can be completed now. Completing cannot be undone by the technician, so it goes through an in-place confirmation that names the action and what follows; nothing is sent until the technician confirms, and the confirmation closes by itself if the job it names changes. With no completion conditions configured the screen shows the refusal and offers nothing. Section 11: final completion needs live server validation; nothing is queued and nothing of this screen is kept on the device. After the server confirms the completion the screen shows no job data and says the job now waits for the homeowner; the technician's access to the job ends when Fulfillment ends the assignment from the completion event (OD-W5-11 option A). No price, payment or time is shown. This note chooses no value.

## Amendment 2026-11-27: sections 5, 11 and 17, the offline queue (FIX-TECH-016 Part 1)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. Section 11's list of what "potentially queue[s] offline when explicitly allowlisted" is now an allowlist in code (OD-W5-12 option A, `apps/technician/src/lib/offline-queue.ts`) holding **one** operation type: `service.record_finding`, the replay of `recordTechnicianFinding` (a new finding or a correction of one), which stands for "draft finding updates" (the server keeps no draft; a finding is the technician's own correctable record). **Non-authoritative notes** and **completion checklist progress** have no server record and are not queued (gaps G-TECH-016-1 and 2); **evidence metadata** needs the photo kept on the device, which is the founder's privacy decision OD-TECH-016-01, and is not queued (the evidence screen keeps "nothing sent, nothing kept" offline). On the findings screen (`/jobs/:id/findings`), Save while the device says it is offline keeps the finding on the device as a pending operation envelope (Client Experience Standard section 13: operation id, type and version, the work order, the expected version, the device time, the exact body), sends nothing, and says it is not a finding until Fixora confirms it. The app sends it, with its one idempotency key and its expected version unchanged, when the browser reports the connection back, when a person signs in, when the findings screen is opened, or on "Send now"; the normal route re-checks the actor, the assignment, the rules and the version, and its answer is final. A stale version is a conflict: nothing was saved, the entry is removed from the device, the words (and the finding they corrected, if any) go back into the form in the screen's memory only, the screen says the device no longer keeps them and to copy them before leaving or reloading, and nothing is sent again (a new save is a new tap with a new key); a refusal, the neutral 403 of an ended or suspended assignment included, is handled the same way. An answer about the sign-in (the provider unavailable, the account not registered or restricted) claims no refusal: the entry stays queued. "Accept this job" refuses offline and keeps nothing, as every other non-allowlisted action already does; the appointment's en-route and arrival taps (FIX-TECH-005 D5) still queue on their own screen; the lead ruled on 2026-11-27 that they refuse offline (G-TECH-016-3, option A), built as FIX-TECH-016 Part 2. Section 17 (as corrected by the FIX-TECH-016 review fix round, the same day): the device stores ONLY findings not yet answered by Fixora, each holding the technician's own words, the finding it corrects, the time of the tap and ids (no photo, link, brief, address, name or answer), bound to the signed-in person. An entry is removed when Fixora answers it definitively (saved, a conflict or a refusal), when the person forgets it, and at every sign-out (every entry on the device). It has no time limit: it waits for one of those; a late send is safe because the server checks the version it carries. Nothing refused or conflicted stays at rest. No device retention window is assumed (FD-14 F-4 stays the founder's). The Sync Center (`/sync`, FIX-TECH-017) is not built; it lists the same store. This note chooses no value.

## Amendment 2026-11-27: FIX-TECH-021 (price entry on the confirmed scope and on a scope change)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it, and supersedes the FIX-TECH-008 and FIX-TECH-009 notes' "shows and sends no price" for these two screens only (founder round 18, OD-W6-04 option A; founder round 21, OD-SVC-006-02 option B). On **`/jobs/:id/scope`** and **`/jobs/:id/scope-change`** the technician enters a labor amount and a materials amount (at least one) with the scope words. Each typed amount is read exactly by the shared money package (more decimals than the currency has is refused, never rounded; zero and amounts beyond the representable range are refused), and the screen shows what Fixora will receive, each line and the total, before anything is sent. "Review the scope and price" opens an in-place confirmation that shows exactly the words, the lines and the total; nothing is sent until the technician confirms, "Not now" closes it, and it closes by itself, with a notice, when a read names another version of the job or Fixora no longer offers the confirmation. The confirmation and the change are offered exactly when the server states that a priced confirmation or a priced change would be accepted now; the request always carries the lines and the total, never an empty price. Every version shows the price Fixora holds for it, or that none is recorded (a version recorded before price entry). The currency is the one currency of the platform's money table; with any other table the screen offers no price entry. Section 11 is unchanged: both sends need live server validation and are never queued; an unresolved send (its key and exact body, the price among it) is kept on the device under the existing rules. Every price sentence is a placeholder marked not for release until counsel answers (OD-W6-12). No amount limit, fee, tax or rounding is applied; this note chooses no value.

## Amendment 2026-11-27: FIX-TECH-014 (credential alerts)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. Section 5's **Today** is the landing screen `/home` (no `/today` route exists): above the profile it shows, per technician profile, Fixora's answer to "can you take new work?" with the server's reasons and the credential alerts. Section 5's **`/credentials`, Credentials** is built: the same per profile, plus the credentials the technician holds with their status and expiry date. Everything comes from one server read in one READ COMMITTED transaction (`getMyCredentialStatus`); the client computes no date or window. (Layout amended 2026-12-30: the answer and the alerts stand inside the one card of that company, under its status and what the technician does next, no longer in a card of their own above it. While the profile waits to be submitted, "Submit profile for review" stands above that card, and the check is the secondary button. A "Yes" is not shown while it is being read again.) Section 13's "credential expiring/suspended": under OD-W5-13 (option A) the alerts are in the app only, for the server-held expired, suspended and blocked states; no lead-time warning appears, so a credential the server marks `EXPIRING` reads as verified until the founder names the app's number. Section 11: nothing of these screens is kept on the device and nothing is queued; a failed read shows its error, never an earlier answer. Training status has no record and is not shown; the company's own credentials are not shown (G-TECH-014-1). This note chooses no value.

## Amendment 2026-11-27: sections 4, 7 and 11, the appointment taps refuse offline (FIX-TECH-016 Part 2)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it, and supersedes the sentence of the FIX-TECH-016 Part 1 amendment that says the appointment's en-route and arrival taps still queue. Journey 2 ("Travel & Arrive") and journey 7 ("Recover From Offline") read with the lead's ruling of 2026-11-27 on G-TECH-016-3 (option A) and OD-W5-12 option A ("only the specification's four operation types queue offline"): on the appointment detail (`/schedule/:appointmentId`), "I'm on my way" and "I've arrived" tapped while the device says it is offline are refused in place with "This device is offline, so you were not marked on your way" (or "... marked as arrived") and "Nothing was sent and nothing is kept on this device. This needs a connection to Fixora: tap it again when you are back online."; the appointment and the buttons the server allows stay on the screen. Nothing is sent when the connection comes back or when the screen is next opened; a tap once online is a new tap with a new key. FIX-TECH-005 D5 (the Wave 4 offline queue of these taps, with the original device time shown) is withdrawn. A tap that an earlier build kept on the device unsent is deleted, never sent, and the appointment says so once ("An earlier version of this app kept your ... tap on this device while it was offline. It was not sent to Fixora and is no longer kept. If it still applies, tap it again."). On the job offer detail (`/offers/:offerId`, section 4), "Accept this job" refuses offline in the same words as the findings screen's accept ("This device is offline, so the job was not accepted"; "Nothing was sent and nothing is kept on this device. Accepting needs a connection to Fixora: accept the job when you are back online."), and no offer response is ever sent without a tap: a stored accept or decline is shown as not confirmed when the offer is opened and is sent, with the same key, only by "Check with Fixora" after the offer is read again and only while it is still offered (the lead's ruling on G-TECH-016-4). Online, every tap is unchanged: stored before it is sent, pending until Fixora answers, and an answer lost while online is "not confirmed" and checked with the same key. Section 17: the appointment's action intent store no longer holds an offline or a queued flag; what it holds is otherwise unchanged. Rescheduling or cancelling an appointment, the availability save and the visit time keep their behaviour (gap G-TECH-016-4). This note chooses no value.

## Amendment 2026-11-29: sections 1, 11, 17 and 20, install and update (FIX-TECH-015)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. Section 1's installable PWA is built: a web app manifest (`/manifest.webmanifest`, name `Fixora Technician`, standalone, placeholder icons and short name until the owner supplies the brand, OD-TECH-015-02) and one service worker (`/sw.js`, generated per build, never cached). The app shows no install prompt of its own (OD-TECH-015-01 placeholder); the browser's own install entry points apply, and "About this app" in the footer of every page says how and shows the section 20 build identity (version, build, build time, the supported API contract range; also `GET /version`). Section 11's cache: the worker stores only the app's own content-hashed build files; every page (the brief page included) is fetched from the network and never stored, and every API answer, signed link and upload is another origin the worker never handles, so no job context, property context, draft, brief, scope approval, payment, eligibility or policy answer is cached (the cache list of section 11 waits on G-TECH-015-3). Offline, opening a page shows an offline page; a page already open keeps working with the offline queue. Updates: a new build is announced and applied only when the person chooses "Update now", never on a page that holds typed work, photos, a confirmation or a ceremony, and never while a change kept on this device (the FIX-TECH-016 queue) waits to be sent or is being sent; a tab whose build was replaced in another tab sends nothing from the queue by itself and says to reload. Section 17: at the start of every page load, a record kept on the device by another version of the app that this version cannot read (another format, an operation type it does not send, or a store it does not have, such as a later part of FIX-TECH-016) is removed, never sent, and the person is told that work kept by another version could not be used and was not sent; compatible records are kept unchanged. Update and storage failures are reported as non-personal telemetry. This note chooses no value.

## Amendment 2026-11-29: section 17, the appointment and offer sends are bound to the signed-in person (FIX-TECH-OWNER-BIND)

Recorded under the delegated authority of the engineering lead for spec amendments, on the lead's ruling of 2026-11-29 (a defect); the text above is unchanged and reads together with it, and supersedes the FIX-TECH-003 statement that offer responses are kept per offer and not per person. The unresolved sends the device keeps for the appointment detail (on my way, arrived, reschedule, cancel), the availability save, the start and submit of the technician's own profile and the visit time (`fixora.technician.action-intents.v1`), and for accepting or declining an offer (`fixora.technician.offer-intents.v1`), now follow the rules the job screens' sends already follow: each names the person who made it, as Fixora names them (the same self read the app already makes); a send of anyone else, or one kept before this rule without a person, is never shown, never reused and never sent, and is deleted from the device when the store is read for the signed-in person; while Fixora has not said who is signed in, nothing kept is shown or sent (the screen shows its ordinary error and "Try again"). Both stores are emptied at every sign-out and when a different person signs in over an expired session. On a shared or handed-over phone, the next person is never shown "We could not confirm ..." for the first person's send, and their "Check with Fixora" never sends it; their own tap is a new send with a new key. What each entry holds is otherwise unchanged (ids, the action, the key, the exact body, the time of the tap), every word on the screens is unchanged, and the one-time notice about a tap an earlier build kept offline stays as it is. This note chooses no value.

## Amendment 2026-11-29: sections 4, 5, 7, 11 and 14, the Sync Center (FIX-TECH-017)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. Section 5's **`/sync`, Sync center** is built (protected; "Sync" in the main navigation). It lists, without hiding any, what this device holds that Fixora has not confirmed: the findings kept offline and not yet sent (the one allowlisted type, `service.record_finding`), each with its words, the time it was kept and, when the last try got no answer, that it may or may not have been saved; every unresolved send the screens keep as "not confirmed" (findings, accepting the job, scope confirmation and start, scope changes and the path after a rejection, parts, appointment taps and changes, availability, profile steps, the visit time, offer responses), each named in plain words with a link to its screen, where "Check with Fixora" sends the same request again; and the answers of replays this tab received. Section 11's "pending uploads" is empty by construction: no photo or evidence metadata is kept on the device (FIX-TECH-016 Part 3, OD-TECH-016-01) and no note or checklist progress is queued (Part 4, G-TECH-016-1 and 2); the screen draws no row for them. Journey 7: the replay on reconnect and at sign-in stays FIX-TECH-016's; the Sync Center sends only on the person's "Send now" (refused at the tap while the device says it is offline) and never sends a "not confirmed" send itself. A replay answer reaches the person on whatever screen is open: the navigation shows "Sync (n to review)" and announces it. A conflict or refusal shows what happened, the words (in this tab's memory only, said so), and Fixora's record of the job read fresh; the words are offered back to the job's findings screen, for a new save the server checks again, only for a version conflict, a stale correction or a refused text, and only when that read says Fixora takes a finding now. A refusal of the assignment or eligibility (the neutral 403), of the job's state, or a reused key offers no reapply: section 14's support path ("Ask your company or Fixora support", with the request's reference) is the only path. Because the app cannot tell what changed in a version conflict, it says not to save again before asking when the change may concern the scope, the money or who is assigned. Section 17: nothing new is stored on the device; the answers, the last tries and the person last named by Fixora in this session are kept in this tab's memory only and dropped at every sign-out and on reload. Offline after a reload the screen cannot name the signed-in person and says it holds work it cannot show yet (G-TECH-017-1). Every store it lists is bound to the signed-in person (the appointment and offer stores since FIX-TECH-OWNER-BIND, above; G-TECH-017-2 withdrawn); another sign-in's work still on the device is only said to exist, with no words, kind or link. This note chooses no value.

## Amendment 2026-11-29: sections 15, 16 and 20, accessibility and field observability (FIX-TECH-019 Part 1)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. Section 15's examples are now one catalog in code (`apps/technician/src/lib/telemetry/events.ts`, listed with what each event means and carries in `docs/implementation/FIX-TECH-019-plan.md` section 3): the reporter drops any name outside it. Under OD-W5-16 option A every report carries only its kind and name, the page's route template (never the address bar, which holds the job's id), the app, the build id and the network state, and, where listed, a closed state or code, the operation id and the correlation id of the API call it describes; never words, a price, a location, a person's or job's id, a message, a stack or a timing. Section 20 is met by `api_failed` (every API failure, with the correlation id the call sent), `runtime_error` (by code only), `offline_entered` and `online_restored`, `feature_flag_exposed` (the service worker switch, the app's one flag), the media failure `evidence_upload_failed` and the FIX-TECH-015 update failures; the app requests no permission, so no permission failure exists to report; critical workflow abandonment is FIX-TECH-019 Part 2 and is not reported yet. Nothing leaves the device outside development until a telemetry vendor is chosen (OD-HO-001-05), and no retention period or numeric target is set (section 18). A server error code is reported only when the published contract declares it for the operation (any other is `undeclared_code`), and an event carries only the optional fields of its catalog row. Section 16 is checked on the Wave 5 screens in the states listed in `docs/implementation/FIX-TECH-019-plan.md` section 4 by `tests/e2e/src/specs/tech-019-a11y-baseline.spec.ts` at 320 and 1280 px (three states reachable only with a mocked server are G-TECH-019-4); stand-alone links and the "About this app" summary (which keeps its disclosure marker) are 44 px touch targets, and a reduced-motion guard is in the stylesheet. Manual screen-reader and real-device checks are owed (G-TECH-019-1).

## Amendment 2026-11-29: sections 6 and 17, "Fitted to" on the parts screen (FIX-SVC-008 Part B)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. On `/jobs/[requestId]/parts` (FIX-TECH-011) the part form's "Optional details" holds a "Fitted to" choice: "None of these, or not listed" (the default; it records no equipment and teaches no fact), then one choice per home equipment item that Fixora's equipment list for the job (`listTechnicianPropertyEquipment`) gives a category, labelled "Equipment item N, category", where N is the item's place in Fixora's list and the category is Fixora's own text. Items without a category are not offered (OD-SVC-008-B1 placeholder A, Wave 7 register; since G-SVC-008-1 was decided option A every item carries its category, except while the job's diagnostic case is unknown or stopped, G-SVC-008-2). When nothing is offered, or the list is refused or could not be read, the form is still offered and says the part is recorded without naming an item. The chosen item is sent as `equipment_id` only when one is chosen; a choice that a later read of the list no longer offers is set back to none and the person is told. A recorded part shows "Fitted to: Equipment item N, category" from Fixora's stored reference, and the "not confirmed" and "not recorded" views show the same line. The equipment id itself is never shown. Section 17: the stored "not confirmed" send of a part keeps the chosen item with its words (same device key, `fixora.technician.part-intents.v1`); a send stored before this change has no item and is resent exactly as it was. Parts still refuse offline and nothing is queued. This note chooses no value.

## Amendment 2026-11-30: section 20, critical workflow abandonment (FIX-TECH-019 Part 2)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it, and supersedes the FIX-TECH-019 Part 1 amendment's statement that critical workflow abandonment is not reported yet. Section 20's "Critical workflow abandonment" is the catalogued report `workflow_abandoned` (`apps/technician/src/lib/telemetry/events.ts`; `docs/implementation/FIX-TECH-019-part2-plan.md`). The form screens (findings, scope, scope change, evidence, parts, completion, visit time, availability, offer detail and appointment detail) each say whether the page holds work not sent: words typed or values chosen, a photo in memory, or an in-place confirmation or action step open. Only a real departure (a route change, or the page being hidden: reload, tab closed, another site) while such work is held reports it, once, with the page's route template and one closed stage (`entry_unsent`, `photo_unsent`, `confirm_open`) and the app's usual stamp; never the words, a value, an id, a count or a timing. Nothing is reported when nothing is held, after Fixora confirmed a send, after the person's "Forget it", on a sign-out or on a change of person. A send of words or a choice that is in flight or waiting for an answer is not unsent work (the device keeps it and sends it again with the same key). A photo is the exception: it counts as unsent while its upload runs, because leaving the screen stops the upload and nothing of it is kept to send later. The sink stays silent outside development until a telemetry vendor is chosen (OD-HO-001-05).

## Amendment 2026-12-26: section 5, the calendar (mobile design transfer)

Recommended option taken under the part-owner's standing instruction; the text above is unchanged and reads together with it. A new protected page, **`/calendar`, Calendar**, shows the visits the server already lists for the technician (`listMyAppointments`) by week or month, and `/schedule` shows them as cards. Both add the trade, ZIP and time zone from the technician's own job list (`listMyAssignments`), so FIX-TECH-004's "times in UTC" now holds only while that list has not been read or states no zone; the appointments never wait for it. The calendar needs a connection and is never cached.

"Add to phone calendar" makes an `.ics` file on the device after a confirmation: the trade, the arrival window and the service request's id, which keeps the copies of one visit together, with no address, ZIP, name or alarm, and none when the visit has changed since the page was read. The bottom bar holds Job offers, Schedule, Calendar, My jobs and My profile; Earnings is in the header links under the same name.

## Amendment 2026-12-26: section 5, times chosen by tapping (mobile design transfer)

Recommended option taken under the part-owner's standing instruction; the text above is unchanged and reads together with it. On `/schedule/[appointmentId]` a technician moves a visit by choosing one of the starts that fit a homeowner window, their own availability and the arrival length the server states, the same rule as the first visit time (FIX-TECH-020); the old and the new window are shown before sending. Times are typed in UTC only when those lists cannot be read. The server's answer stays final in every case.

## Amendment 2026-12-27: section 5, starts that fit, and what a refused list leaves

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. For a first visit time and for a moved visit the technician's own appointments are taken out of the shared times first, and each free stretch then offers its earliest and latest start and the half-hour marks between, so a gap between two visits is offered from its own first minute. In time that is already open the finer marks (five minutes, then one) are used only when no half-hour mark fits before the end. A start is always a whole minute ahead of the device's clock; one that passes while the page is open is taken away and is never sent. The server's answer stays final.

On `/schedule` and `/calendar` the trade, ZIP and time zone of an earlier job list leave the page when Fixora refuses that list. When a later read of it only fails they stay, and the page says they are from an earlier read. On `/offers` a refused list takes every offer off the page, those that had closed included.

## Amendment 2026-12-29: sections 6 and 17, the photo of a part label (FIX-TECH-023)

Recorded under the delegated authority of the engineering lead for spec amendments; the text above is unchanged and reads together with it. On `/jobs/[requestId]/parts` (FIX-TECH-011) the part form's "Optional details" may begin with "Read the label": the technician photographs a label, and Maker, Model number and Serial number are filled from it for checking. Only empty fields are filled; typed or corrected text is never replaced, and what was unsure or not found is said. **Nothing is recorded by a read:** the technician's own "Record the part" records what the fields hold then. One press is one read, never repeated by the app. The photo is made smaller on the phone, held in the page's memory only, never queued offline and never evidence. Offline, refused, failed and "not available" reads leave the typed form as it was. The homeowner's consent to photos decides, on the server. It is shown only where `PUBLIC_LABEL_PHOTO` is `on`, which the app accepts in Development only; it is off in every environment today.

# Amendment 2026-12-30: section 5, times in the technician's own zone (FIX-TECH-004, FIX-TECH-020)

On the owner's standing instruction of 2026-12-30, the technician's own times (the schedule list, the availability editor, the new arrival window, what was recorded and when) are shown and typed in the time zone of the technician's own device, always with the zone named, instead of UTC. The times of a job or a visit stay in the zone the server states for its area; where it states none they are in the zone of the device, and the screen says so. The server keeps instants. Details: the dated notes in the plans of FIX-TECH-004 and FIX-TECH-020.

## Amendment 2027-01-01: section 5, the calendar and the tapped times in the technician's own zone

Lead decision under the part-owner's standing instruction to take the recommended option; the text above is unchanged and reads together with it. The amendments of 2026-12-26 (the calendar; times chosen by tapping) and of 2026-12-30 (times in the technician's own zone) hold together, and where they differ the later one holds. The schedule list and the calendar show a visit in the time zone the technician's job list states for it, and otherwise in the zone of the device, named, never in UTC. A moved visit's times are typed in the zone of the device only when the lists they are chosen from cannot be read.
