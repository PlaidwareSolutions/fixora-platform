# FIX-HO-017 - Notifications/preferences

**Status:** Part 2 built, IN PROGRESS
**Wave:** 7 - Completion / Digital Twin Learning / Engagement
**Sequence:** 13 of 18 (approved 2026-11-23; see `docs/execution/wave-7/execution-sequence.md`). Needs no Wave 5 row: it may follow FIX-ENG-005 directly.
**Priority:** P1
**Owner:** platform
**Participating domains:** Engagement and Customer & Identity through the API
**Client applications:** Homeowner
**Dependencies:** FIX-ENG-002, FIX-ENG-004, FIX-ENG-005, FIX-ID-002, FIX-HO-001
**Required reading:** Homeowner App Specification (sections 4, 8, 13, 16, 17); Client Experience Standard sections 19 and 20; Engagement Domain Specification sections 6 to 8; Customer & Identity Domain Specification (`CommunicationPreference`, invariant 4); FD-14 statement 1; FIX-ID-002 and FIX-ID-006 records; ADR-0012, ADR-0013, ADR-0014; `docs/execution/wave-7/outline.md`; `docs/execution/wave-7/founder-decisions-needed.md`

> Early draft from the Wave 7 outline (`docs/execution/wave-7/outline.md`). **READY for planning: the owner approved the sequence and OD-W7-01 in founder round 19 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-19.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W7-C1 to W7-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W7-nn` stub in `docs/execution/wave-7/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Give the homeowner an in-app notification inbox and a preference screen, so they see what needs them and control what Fixora may send, with the server deciding both.

## User / Actor

Signed-in homeowners and household members, each for their own notifications and preferences.

## Preconditions

- Every dependency is DONE.
- OD-W7-18 (catalogue and topics) is decided; OD-W7-03 decides which channel settings appear.

## Primary Flow

1. Show the inbox (`GET /api/v1/notifications`) with unread state and a link to the record each notice concerns; mark read through the server.
2. Show a badge count that reconciles with the server (Homeowner App Specification section 6).
3. Show the preference screen over Customer & Identity's communication preferences, by topic and, for channels the founder switches on, by channel; a change is a server command and is confirmed.
4. Show marketing preference as today (needs marketing consent; withdrawal switches off every marketing channel), and send nothing marketing in Wave 7.

## Business Rules / Invariants

- Preferences are Customer & Identity's; the screen never stores them locally as truth.
- A preference cannot broaden legal consent (Customer & Identity invariant 4).
- Notices shown in-app follow the content-minimised templates of OD-W7-13; no price, address or safety detail beyond what counsel allows.
- Topics that cannot be turned off while a job is open (OD-W7-18) say so plainly.

## Policy Decisions

None: the client holds no policy. Server decisions are displayed, not recomputed.

## Authorization

Server-side. The client hides what the server refuses; it never grants.

## API Contracts

`GetNotifications` and the inbox reads of FIX-ENG-002; `GetCommunicationPreferences`, `UpdateCommunicationPreference` (Customer & Identity).

## Events Published

None (the server publishes `COMMUNICATION_PREFERENCE_CHANGED`).

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

None (client only; local cache and drafts follow the Client Experience Standard and are non-authoritative).

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Offline behaviour, realtime behaviour (polling or SSE through FIX-API-006), accessibility, feature flags and ops fallback are set by the plan against the Client Experience Standard. Server-confirmed state is authoritative; a local action is pending until confirmed.

## Acceptance Criteria

- [ ] The inbox lists only the actor's own notifications, from the server.
- [ ] A preference change is confirmed by the server and reflected before the next delivery (with FIX-ENG-004).
- [ ] No channel setting appears for a channel that is not switched on.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Email delivery (FIX-ENG-006); SMS and push are not in Wave 7 (OD-W7-03).
- Contact-address entry and verification (FIX-ID-008).
- Technician, contractor and operations notification screens.

## Open Decisions

OD-W7-03, OD-W7-12, OD-W7-13, OD-W7-18.

Register: `docs/execution/wave-7/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 2 to Wave 5 client requirement files, with independent review at tier STANDARD (presentation). DONE only by the reconciliation after merge.

## Note 2026-11-27 (FIX-HO-017 plan)

Built in two parts (`docs/implementation/FIX-HO-017-plan.md`, D-1). Part 1: the inbox, the unread badge and marking a notice read (acceptance criterion 1). Part 2: the preference screen (acceptance criteria 2 and 3). No server statement of the switched-on channels and the settable choices exists, and the client holds no such list, so Part 2 first builds G-HO-017-1 option A (lead-adopted 2026-11-27 at the Part 1 review): the Customer & Identity preference read with a server-stated choices list, at review tier HIGH. Under OD-ENG-002-02 placeholder A no topic is "not switch-off-able while a job is open", so the rule above is vacuous until counsel answers.

## Note 2026-11-27 (FIX-HO-017 Part 2)

Part 2 built, IN PROGRESS (`docs/implementation/FIX-HO-017-plan.md`, section 9): G-HO-017-1 option A (`choices` with `can_enable` on Customer & Identity's preference read; an additive contract change, review tier HIGH) and the homeowner preference screen `/account/preferences` over it (acceptance criteria 2 and 3). DONE only by the reconciliation after merge.

