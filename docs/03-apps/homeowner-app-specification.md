# FIXORA
# Homeowner App Specification
## App-Specific Product & Technical Specification

**Status:** Architecture-aligned implementation specification  
**Parent documents:** Fixora Day-4 Target Architecture & Evolution Blueprint; Fixora Day-4-Compatible Initial Deployment Specification; Fixora Client & Experience Architecture Standard  
**Strategy:** Day-4 capable, Day-1 operable  
**Infrastructure:** Cloudflare + Railway  
**Rule:** This specification defines client behavior. It does not redefine domain ownership, policy authority, payment truth, or other backend architecture.

---


# 1. Application Decision

**Form:** Mobile-first installable Progressive Web App (PWA)

**Primary audience:** Homeowners, household members, authorized payers

**Purpose:** Make it easy to understand a home problem, provide evidence, receive a trustworthy preliminary scope, book the right professional, approve work, pay, and retain a useful history of the home.

# 2. Product Principles

- The application is a client of Fixora domains; it is not a second business-rule engine.
- Server-confirmed state is authoritative.
- Every critical action has a clear success, pending, rejected, and recovery state.
- Human fallback is visible where automation can fail.
- Safety, payment, eligibility, scope, and policy decisions fail closed.
- The experience should reduce uncertainty rather than expose internal architecture.

# 3. Jobs to Be Done

Homeowner priorities:

- Low-friction first use during a stressful home problem.
- Explain what Fixora knows, what it does not know, and what happens next.
- Make camera/video capture understandable for non-technical users.
- Preserve the distinction between AI preliminary guidance and technician-confirmed scope.
- Keep the Property Digital Twin useful without turning onboarding into a data-entry project.
- Make cost/scope changes explicit before approval.

# 4. Information Architecture

```text
Home
├── Property
│   ├── Systems & Equipment
│   ├── Documents
│   ├── Maintenance
│   └── Service History
├── Diagnose
│   ├── Guided Intake
│   ├── Capture / Upload
│   ├── Analysis Status
│   └── Result
├── Services
│   ├── Booking
│   ├── Active Visit
│   └── Completed
├── Messages / Notifications
└── Account
    ├── Household
    ├── Payments
    ├── Preferences
    └── Privacy
```

# 5. Route / Screen Inventory

| Area / Route | Screen | Purpose |
|---|---|---|
| Entry | Landing / authenticated home | Resume active issue, property summary, maintenance alerts |
| /property | Property dashboard | Digital Twin summary and property context |
| /property/equipment | Equipment | Systems/equipment, warranties, identifiers |
| /diagnose | Start diagnosis | Choose issue and begin guided intake |
| /diagnose/intake | Guided intake | Questions, symptoms, safety screening |
| /diagnose/capture | Capture evidence | Video/photo/audio capture and upload |
| /diagnose/status | Analysis status | Long-running AI/human review status |
| /diagnose/result | Preliminary result | Explanation, confidence, safety, next action |
| /diagnose/book | Request a technician | Availability windows, review, send (FIX-HO-008) |
| /diagnose/request | Service request status | Matching, waiting for a person, no technician, cancelled (FIX-HO-008) |
| /book | Book service | Request professional service |
| /service/:id | Active service | Assignment, appointment, technician status |
| /service/:id/scope | Scope | Technician-confirmed scope and approvals |
| /service/:id/payment | Payment | Authorization/capture-facing UI |
| /service/:id/complete | Completion | Evidence, signoff, review |
| /history | Service history | Past work and outcomes |
| /maintenance | Maintenance | Due/upcoming maintenance |
| /account | Account | Profile, household, preferences, privacy |

Routes are illustrative contract names; final URL naming may be adjusted without changing domain ownership.

# 6. Navigation Rules

- Navigation reflects the user's role and current context.
- Deep links should resolve safely after authentication.
- Returning from authentication should preserve the intended destination when authorized.
- Critical in-progress workflows should warn before destructive navigation.
- Badge counts are projections and must reconcile with server state.

# 7. Primary Journeys

## 1. Onboard Home

**Goal:** Create useful property context

```text
Sign in -> household -> property -> address/community -> optional systems/equipment -> home dashboard
```

**Critical rules:** Property facts require provenance; do not force exhaustive setup before value.


## 2. Diagnose a Problem

**Goal:** Capture enough evidence to triage

```text
Start diagnosis -> guided questions -> safety check -> video/photo -> upload -> analysis -> result
```

**Critical rules:** AI may state insufficient evidence; safety escalation overrides DIY guidance; preliminary result is not final technician scope.


## 3. Book Service

**Goal:** Convert diagnosis to service request

```text
Result -> choose professional help -> availability/preferences -> service request -> match -> appointment
```

**Critical rules:** Price/scope language must preserve technician confirmation rule.


## 4. Track Technician

**Goal:** Reduce uncertainty before arrival

```text
Active service -> assignment -> ETA/status -> arrival
```

**Critical rules:** Realtime is projection; assignment and arrival are server authoritative.


## 5. Approve Scope Change

**Goal:** Keep homeowner in control

```text
Technician proposes change -> homeowner reviews delta -> approve/reject -> server confirms
```

**Critical rules:** No extra work without valid approval; stale scope version must conflict, not overwrite.


## 6. Complete & Learn

**Goal:** Close loop into Digital Twin

```text
Work complete -> evidence -> signoff -> payment status -> review -> service history/Digital Twin
```

**Critical rules:** Technician-confirmed outcome must remain distinguishable from earlier AI hypothesis.


# 8. Domain and API Dependencies

| Client capability | Owning backend domain | Interaction |
|---|---|---|
| Identity/household | Customer & Identity | queries + commands |
| Property/Digital Twin | Home Intelligence | queries + commands |
| Diagnostic case/media/results | Diagnosis & AI | commands + async status |
| Safety/policy | Trust & Risk | server-evaluated results |
| Booking/matching | Marketplace Fulfillment | commands + status |
| Work/scope/signoff | Service Execution | commands + status |
| Payment | Commerce | idempotent commands + provider status |
| Notifications/messages | Engagement | queries/preferences |
| Reviews/referrals | Engagement | commands |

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

The Homeowner PWA is online-first.

Allowed resilience:
- App shell and selected safe reads.
- Draft diagnostic answers.
- Recover interrupted media upload.
- Preserve unsent form work.

Do not treat offline as committed for:
- Booking
- Scope approval
- Payment
- Cancellation fees
- Policy/safety decisions
- Final signoff

If offline during a critical mutation, preserve the user's intent locally where safe and require server confirmation after reconnect.

# 12. Realtime Behavior

Use HTTP as default. Use polling or SSE only where status freshness materially improves the workflow.

On reconnect or SSE restart, refetch authoritative state rather than assuming no events were missed.

# 13. Notifications

Key notifications:

- Analysis ready / needs more evidence
- Safety escalation
- Technician assigned
- Appointment reminder
- Technician en route / arrived
- Scope change awaiting approval
- Work completed / signoff needed
- Payment/refund status
- Maintenance due / warranty expiring
- Service recovery updates

Consent and communication preferences are checked server-side before non-essential outreach.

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

Client funnel examples:

- diagnosis_started
- intake_completed
- media_capture_started/completed
- upload_failed/recovered
- diagnosis_result_viewed
- service_request_started/completed
- scope_change_viewed/approved/rejected
- payment_ui_opened
- service_signed_off
- review_submitted
- pwa_install_prompt_shown/accepted

Do not infer successful booking/payment solely from client events.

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

- Private R2 media; short-lived signed access.
- Avoid caching sensitive diagnostic media.
- Payment details remain with payment provider where possible.
- Household/property access is server-authorized.
- Privacy controls expose export/deletion request entry points.
- Camera permission is requested contextually.
- Do not require precise location for ordinary homeowner use.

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

- Native homeowner app unless evidence justifies it.
- Full offline booking/commerce.
- Complex smart-home device integrations.
- Autonomous repair authorization.
- Broad social/community features.
- Advanced membership experiences beyond initial entitlements.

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

# Amendment 2026-11-07: section 5, account routes (FIX-HO-021)

Add `/sign-up` (email first: address, code, password), `/forgot-password`, `/reset-password` (token page, `Referrer-Policy: no-referrer`, token removed from the address at once) and `/account/passkeys` (list, add, remove; `ACTIVE` accounts only; recent sign-in required) to the homeowner route table. `/account/pending` becomes an authenticated screen with resend, code entry and sign-out. The passkeys screen is linked from the home screen, not from the header, so a pending account is not offered it.

# Amendment 2026-11-25: section 5, the scope route and the active service page (FIX-HO-011)

`/service/:id/scope` is built as `/service/<service request id>/scope`: the technician-confirmed scope of the request's current work order (the newest the server lists, while the request is assigned or scheduled), its versions labelled current, proposed and not approved, or not current, and a plain-words work status from the server's work-order state (OD-W5-10 option A). The active service page of the route table is `/diagnose/request` (FIX-HO-008, FIX-HO-009): it gains the work-status card and keeps the arrived card only until the work order's state is past the start of work. The scope screen offers no approval (FIX-HO-012), sign-off (FIX-HO-014) or price (OD-W5-04; Wave 6).

# Amendment 2026-11-26: section 5, the scope-change route (FIX-HO-012)

The approvals of the route table's `/service/:id/scope` row are built on their own page, `/service/<service request id>/scope-change`, linked from the work-status card while the server's work-order state says a change waits and from the proposed version on the scope screen; the scope screen stays read-only. The page shows the pending change as the scope approved now and the scope proposed, both in the server's words, and offers "Approve the change" and "Decline the change" only when the server's approval-status read states that this reader's answer would be accepted now (only the request's creator, OD-W5-05). Anyone else reads the change with no answer offered. A stale sign-in (ADR-0014 decision 2) is asked to sign in again in place; a stale or already-decided change is a conflict that re-reads and records nothing. The page is a critical workflow for the service worker update flow. No price is shown (OD-W5-04; OD-SVC-006-03), and the decision wording is marked not for release until counsel confirms it (`docs/implementation/FIX-HO-012-plan.md`).

2026-11-27 (FIX-HO-012 review, lead-adopted): each answer is confirmed before it is sent. Tapping Approve or Decline opens an in-place confirm state naming the answer and the change, with a confirm control and a go-back control; nothing is sent until confirm, go back sends nothing, and the confirm state closes (and the page says so) if the change shown changes. After an in-place sign-in the person confirms again; nothing is sent by itself.

# Amendment 2026-11-27: section 5, the notifications route (FIX-HO-017 Part 1)

The route table's "Messages / Notifications" area is built as `/notifications`: the signed-in person's own in-app notices as Engagement delivered them (newest first, a page of the server's size, older pages on request), each with its words as the server holds them (plain text), its sent time, an unread marker from the server's read state, "Open" to the record it is about (a diagnostic case, a service request, a privacy export; an appointment or a work order through its service request) and "Mark as read", sent once with the notice's version. The header carries a "Notifications" link with the server's unread count (section 6: a projection reconciled with the server; no number when the count cannot be read). Nothing of the inbox is stored on the device or cached by the service worker. The preference screen of the Account area is not built yet: it waits for the server to state the switched-on channels and settable choices (G-HO-017-1, `docs/implementation/FIX-HO-017-plan.md`). (2026-11-27: built by FIX-HO-017 Part 2; see the amendment below.)

# Amendment 2026-11-27: section 5, the preference route (FIX-HO-017 Part 2)

The route table's `/account` "preferences" is built as `/account/preferences`, linked from the notifications page and the privacy page: the person's notification choices exactly as Customer & Identity's preference read states them (G-HO-017-1 option A), grouped by channel, each with its value and, where the server offers it, "Switch on" (only when the server says it can be switched on now) or "Switch off". No choice appears for a channel that is not switched on (email stays off). Each change opens an in-place confirm state naming the topic, the channel and the new value; nothing is sent until Confirm, Go back sends nothing, and the confirm state closes (and the page says so) if a re-read shows the choice changed. The outcome is the server's answer, and the page re-reads after every answer. Marketing is shown as today: switching it on needs the marketing consent, managed on the privacy page. Nothing says a topic cannot be switched off (OD-ENG-002-02 placeholder A). Nothing is stored on the device; the page is not a critical workflow for the service worker update flow (`docs/implementation/FIX-HO-017-plan.md`, section 9).


# Amendment 2026-11-28: section 5, the completion route (FIX-HO-014 Part 1)

**Partly superseded (2026-11-29).** The statements below that the page is read-only, that it says the app offers no sign-off yet, that sign-off and "report a problem" wait for G-HO-014-2 and G-HO-014-1, and that the page is not a critical workflow are superseded by the amendment of 2026-11-29 (FIX-HO-014 hand-offs H-6 and H-8) that follows. The rest stands.

The route table's `/service/:id/complete` is built as `/service/<service request id>/complete`, linked from the work-status card while the server's work-order state says the work is completed (the request page and the scope screen). It shows the technician's record of the completed work as text, from the server's reads that answer only the request's creator (OD-W7-09 placeholder C): the findings and the installed parts nothing supersedes and, when a person recorded one, the outcome's words; the record is labelled as the technician's and set apart from the preliminary result of the diagnosis. Anyone else in the household sees the shared refusal. No photo, no price, payment or estimate (W7-C10; FIX-TECH-021 hand-off H-5, the creator included), no window, countdown or close (OD-W7-07 A). The page is read-only, as the OD-W7-07 placeholder screen: it says the app offers no sign-off yet and links support (OD-W5-09's person path); sign-off waits for G-HO-014-2 and "report a problem" for G-HO-014-1. Nothing is stored on the device; the page is not a critical workflow for the service worker update flow (`docs/implementation/FIX-HO-014-plan.md`).

# Amendment 2026-11-29: section 5, the completion route's sign-off and "report a problem" (FIX-HO-014 hand-offs H-6 and H-8)

The completion page (amendment of 2026-11-28) gains two controls below the technician's record, each offered only when the server's outcome read says so. **Sign-off** (`can_sign_off`, and only in Development and Staging: OD-W7-13 interim wording, founder round 16): the statement "The work was completed as described." (OD-W7-07 option A's meaning, interim wording) under the founder round 16 interim label (`INTERIM_LABEL`, the exact founder text, shared with the records screens); "Sign off" opens an in-place confirm state; nothing is sent before "Yes, sign off"; Go back sends nothing. Where the read says false, or in a production build, the section says the app does not offer a sign-off now and links support (OD-W5-09's person path). **Report a problem** (`can_report_problem`): a labelled text field with its hint, a character counter counted as the server counts (code points) and the server's bound (1 to 4000 characters, something other than white space, no control character but tab and line breaks); Review checks the format, shows an error summary linking the field on a refusal, else an in-place confirm state showing the exact text; the wording ends with "(Placeholder)" (owner decision 2026-12-26). Both controls send once per confirmed attempt with the work order's version from the read and one idempotency key kept across a retry of the same attempt; the outcome is shown only from the server's answer, in a polite region that takes focus; a stale version (409) records nothing, says so and re-reads; a 422 statement refusal, a 403 and a 400 each have their own calm words; a sign-in older than 15 minutes is asked to sign in again in place and the person confirms again (ADR-0014). Offline nothing is sent and the page says it needs a connection (section 11: final sign-off is never treated as committed offline). Nothing is stored on the device and no text of the statement is logged or reported. The page is now a critical workflow for the service worker update flow (a typed statement and a sign-off being sent are held in memory) (`docs/implementation/FIX-HO-014-plan.md`, section 11).

# Amendment 2026-12-01: section 11, the reads kept for offline viewing (FIX-HO-019)

Section 11's "selected safe reads" are the two OD-W7-20 option A names (lead-adopted 2026-11-23): the property summary (the address line and the market, service region and community names) and the service history text, kept on the device as the display text the screens showed, from a fresh server answer only. They are shown while the server has not answered or cannot be reached, in the page and in the service worker's offline page for `/property` and `/history`, always with the time Fixora last confirmed them and never as current; the server's answer replaces them. They are deleted at sign-out, a person change, the end of the session, a 403 or 404 on the home, the home leaving the person's list and a new build, and are never kept beyond the confirmed time plus 7 days, and never past the session length (OD-HO-019-01 option B, adopted provisionally on 2026-12-01 under the owner's standing instruction; FD-14 F-4 stays the founder's to confirm). Nothing else is kept: no equipment, facts, scope, sign-off, payment, eligibility, policy, signed media link or inbox. Booking, scope approval, cancellation, sign-off, policy and safety decisions are never treated as committed offline; nothing is queued (`docs/implementation/FIX-HO-019-plan.md`).

# Amendment 2026-12-26: sections 5 and 6, the home and account pages and the phone's navigation (the founder's mobile design)

Owner instruction of 2026-12-25: the homeowner web app takes over the screens of the founder's mobile app; this platform's rules win where the two differ. `/home` shows, from existing reads only, the address (or a choice of one home), the open cases and requests of all homes with the server's status, the cancelled ones and those nobody could take, the home passport with the steps the server can answer for (address, equipment), and the pilot trades as ways in to the one diagnosis; no trade is sent. The route table's `/account` is built as a page of its own: homes, household, appearance, notification choices, passkeys, privacy, support and sign out, each opening the page that already exists. It shows no name, email address or phone number. `/services` lists the open and the cancelled requests and cases of all the person's homes; finished work is on `/history`. On a phone the main navigation is a bottom bar with five places: Home, Services with the number of open ones while it is known, Diagnose, History and Account; the header keeps the logo, the notifications and a link to the account, and every other link of the menu is a row of `/account`. A wide window keeps every link in its header.

The appearance (system, light or dark) is a choice of the device, not of the person: a first-party cookie holding one of two words, read by the server when it draws the page, kept at sign-out and removed for "system". Data kept through a failed read carries one "may be out of date" notice with a retry on each of these pages.

# Amendment 2026-12-26: section 5, the label photo on the equipment pages (FIX-HO-023)

"Add equipment" and the page of an item that lacks a model or a serial number offer to read the missing numbers from a photo of the label, where the public setting `PUBLIC_LABEL_PHOTO` is on. It is off unless a deployment sets it, and refused in Production until the owner's decisions on label reading are taken. The photo is taken with the phone's own camera or picker after the media capture consent, is made smaller and loses its position and device data on the phone, and is not stored by Fixora. Before any photo the panel says that an AI service reads it and that the AI company may keep it for up to 30 days, or longer when its safety systems flag it (FD-14 statement 7 as amended on 2026-11-14; draft wording for counsel). Typed text is never replaced, and an answer that arrives while the person is in a field leaves them there and is announced. When an item was added and one of its numbers could not be saved, "Add equipment" shows it as unfinished, with what is saved and what is still to save, until the person finishes it or presses "Add a different item". The values are suggestions beside the photo; the person takes them into the fields, may change them, and saves with the form's own button, as their own statement. Typing is always on the same page, and every failed or unavailable read leads back to it. The page of an item therefore has one form of its own, also with the setting off: it adds a missing model or serial number. The maker on a label is not shown, because no operation records it.

# Amendment 2026-12-27: section 5, the calendar route

Add `/calendar`: the open visits the signed-in person booked, in every home, by day, one week at a time, from the same server reads as `/services`. The server lists a request only to the person who made it, so a visit that someone else in the household booked is not shown and the page says so; a read for the whole household is a follow-up (G-HO-CALENDAR-1, `docs/execution/wave-7/founder-decisions-needed.md`). It lists a visit only when the server states its time, in the time zone of the home; a finished visit is on `/history`. While a part was refused or unreadable, no day is said to be free. "Save to my own calendar" hands the browser a calendar file made on the device from what the page already shows; nothing is sent, and the file does not follow a later change of the visit. The page is a read, not a critical workflow, and stores nothing on the device.

# Amendment 2026-12-27: section 5, the welcome route

Add `/welcome`: how the app works, in four short steps with Back, Next and Skip. It is offered by a card on `/home` until the person opens or refuses it once on that device, and stays reachable from `/account`; it is never forced and gates nothing (owner instruction of 2026-12-25; the founder's mobile app opened it by itself). The steps promise only what this app does: no choice of a technician, no phone alert, no reminder. The device keeps one flag without a person in it. The page is not a critical workflow.

# Amendment 2026-12-27: section 5, correcting a home and its equipment

Add `/property/address` (correct the address of a home, prefilled, `UpdatePropertyAddress` with the version read) and `/property/equipment/:id/edit` (correct the model and serial number of one item, `IdentifyEquipment` once per changed number). The address page says that a move means adding the new home, because what is recorded belongs to this one, and says when the saved address matched no served area. A recorded number can be corrected, not emptied, and one that is already confirmed is refused by the server and shown as such. "Add equipment" is offered on a home that already has some and opens the existing equipment step, which then returns to the list. An archived home offers none of this. A field someone else changed meanwhile and this person did not touch takes the saved value, and a field both changed shows the saved value and asks which to keep: nothing is sent until the answer, and no other person's change is sent back to its old value unseen. A later read of the home that fails is said beside the form, which stays with what was typed; only a refusal, a sign-out or an archived home takes it away. When one number was saved and the other was not, the page says which. The address page warns when a visit the person booked at that home is open; whether the change should be blocked then is open (OD-HO-ADDRESS-1). Both pages are critical workflows (typed text in memory); nothing is stored on the device. The photo, the removal of an item, and a home's name, type, year and size have no server operation and are not built.

# Amendment 2027-01-02: section 5, the copy of a photo that is sent (FIX-HO-005)

Every photo the capture page takes in, edited or not, is replaced on the device by a copy without what the phone wrote beside the picture (place, time, device, comments, a second picture or a clip after the end). Checks, previews and every send use only that copy. The picture of a JPEG or PNG is kept byte for byte and stays upright; another kind of picture, such as HEIC, is drawn again as JPEG or PNG, at most 4,096 points on its longer side. A colour profile is left out as well. A photo that cannot be made clean is refused with a sentence and never sent. The page says this. **A chosen video** (MP4 or MOV) is treated the same way without being encoded again: the copy has the same size, every sample of picture and sound stays in its place, and everything else the phone wrote (place, time, device, titles, tracks of such notes) is emptied. What lies inside the samples themselves, and the encoder's own settings of the format, is not looked into; the language code of a track stays, and so can pictures that were cut away on the phone, when the phone kept them in the file. A video of another kind, one in fragments, in a format the page does not know, or one whose parts do not add up is refused with a sentence and never sent. A recording the page makes itself is sent as the browser made it (G-HO-005-1, closed 2027-01-02).
