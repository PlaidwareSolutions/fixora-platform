# FIX-HOME-007 - Home Intelligence: automatic waitlist removal (FIX-HOME-005 part B)

**Status:** DONE  
**Wave:** 2 - Diagnosis  
**Sequence:** 15 of 20 (merges before FIX-VS-002)  
**Priority:** P0  
**Owner:** home-intelligence  
**Participating domains:** Home Intelligence; Customer & Identity (events); Trust & Risk (the veto and clearance consumer, additive; ADR-0017 replaced the hold-query port)  
**Client applications:** none  
**Dependencies:** FIX-HOME-005, FIX-ID-004, FIX-RISK-002, ADR-0011  
**Required reading:** Wave 1 execution sequence ("Founder decisions of 2026-11-03", Q4); FIX-HOME-005 requirement (AC-13 and the part B text); ADR-0011 ("Waitlist", "Account deletion"); FD-14 statement 2 and the 2026-11-02 amendment; FIX-HOME-006 and FIX-ID-004 records; Architecture Constitution (sections 3, 5, 6, 11, 14, 20, 21, 23, 31, 33); the Wave 2 execution sequence (`docs/execution/wave-2/execution-sequence.md`); `docs/execution/wave-2/founder-decisions-needed.md`

**Start:** OD-RISK-002-04 was decided by the founder on 2026-11-10 (ADR-0017, two-phase tombstone with a veto window), which gated this requirement. OD-0011-2 (deletion timing and erasure semantics, founder with counsel) is still open and blocks any **real** deletion: the build ships fail-closed and switched off, as FIX-DIAG-008 did.

**Plan amendments (2026-11-10, `docs/implementation/FIX-HOME-007-plan.md`):** ADR-0017 outranks this file. The primary flow below is read with these changes: (1) Home declares **no** hold-query port; the hold check is Trust & Risk's own consumer (`trust-risk.home-deletion-requested`). (2) Both triggers record a deletion intent and publish `HOME_WAITLIST_DELETION_REQUESTED` (the one new event; ADR-0017 requires the intent as a critical event); the entries are deleted by a hard-delete pass only for a cleared intent past its veto window. (3) The household-reference and provenance person-link clearing of FIX-HOME-005 AC-13 is **not built** and is open as `OD-HOME-007-01`.

## Business Objective

Remove a homeowner's waitlist entry when they withdraw the waitlist consent or when their account is deleted, as FD-14 statement 2 and the 2026-11-02 amendment require. Until it lands, `LeaveWaitlist` is the only removal.

## User / Actor

No end-user actor; Home Intelligence consumers as registered system actors.

## Preconditions

- FIX-HOME-005 part A is DONE.
- OD-0011-2 and OD-RISK-002-04 are decided.

## Trigger

Both open decisions are recorded and part A has merged.

## Primary Flow

1. Declare Home Intelligence's hold-query port (ADR-0011 S2; the Wave 1 graph already lists it) and its adapter in the composition root.
2. Consumer `home-intelligence.consent-withdrawn`: on `CONSENT_WITHDRAWN` for the waitlist consent, delete the user's waitlist entries in one Home transaction under `consumeOnce`.
3. Consumer `home-intelligence.account-deleted`: on `USER_DELETION_DUE`, ask the hold query, then delete or anonymise the user's waitlist entries and personal references in Home data, keeping anonymised property facts (FD-14 statement 2); a held subject or a failed query leaves everything in place and is retried.
4. Write an audit row for each deletion naming the system actor and the internal id.
5. Register nothing new unless the plan finds a gap; both events are registered.

## Alternative Flows

- None.

## Failure Flows

- Hold query failure: nothing deleted, retried.
- Event for an unknown user: acknowledged without effect.

## Owned / Referenced Entities

Waitlist entry (owned).

## State Transitions

None.

## Business Rules / Invariants

- Deletion is by the owning domain only.
- Nothing is deleted in a real environment before OD-0011-2 is decided; the placeholder delay applies.

## Policy Decisions

None.

## Authorization

System actors only.

## API Contracts

None.

## Events Published

`HOME_WAITLIST_DELETION_REQUESTED` v1 (ADR-0017 phase 1; identifiers and closed values only, never a ZIP code).

## Events Consumed

`CONSENT_WITHDRAWN`, `USER_DELETION_DUE`.

## Background Jobs

None.

## Data Changes

Migration `0046_home-waitlist-deletion-intents.sql` (provisional number; renumbered at merge): `home.waitlist_deletion_intents`, the tombstone table with its guard. No change to `home.waitlist_entries`.

## R2 Objects

None.

## Redis Usage

None.

## Idempotency

`consumeOnce`.

## Concurrency

None.

## Audit Requirements

As above.

## Observability

Consumer lag and deletion counts.

## Security / Privacy

No personal data in logs.

## Offline Behavior

None.

## Realtime Behavior

None.

## Ops Fallback

Failures appear as job failure records.

## Feature Flags

None.

## Acceptance Criteria

- [x] AC-01 Withdrawing the waitlist consent removes the user's waitlist entries (integration).
- [x] AC-02 A duplicate delivery changes nothing further.
- [x] AC-03 A deletion event removes waitlist entries when no hold applies and none when a hold applies or the query fails.
- [x] AC-04 Anonymised property facts remain.
- [x] AC-05 No Home package imports another domain's package (architecture test).
- [x] AC-06 The Wave 1 exit-gate item "account deletion" is cited as carried by this requirement in the completion report.

## Unit Tests

Consumer logic.

## Integration Tests

Consumers on PostgreSQL with the hold port faked and real.

## Contract Tests

None.

## E2E Tests

None.

## Failure Tests

Hold failure; duplicate; unknown user.

## Out of Scope

- Deleting other Home data classes beyond what the specification lists (decided in the plan).
- Export section for Home (FIX-ID-006 events).

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-0011-2 | Deletion timing | Founder with counsel | Any real deletion |
| OD-RISK-002-04 | Hold check-then-act protocol (the OD-W2-11 amendment) | Founder (ADR) | Decided 2026-11-10 (ADR-0017); no longer blocks |
| OD-HOME-007-01 | Clearing the household reference and provenance person links of a deleted account (FIX-HOME-005 AC-13, second half): needs the user's households from Customer & Identity and a rule for a household that keeps other members | Founder with counsel, then lead | The household-reference part only; nothing is cleared meanwhile |

Register IDs and recommendations are in `docs/execution/wave-2/founder-decisions-needed.md`. No value above is invented: where one is missing, a governed placeholder keeps the build going and stops only the part that depends on it.

## Definition of Done

- [x] Architecture rules satisfied: no cross-domain table write or repository/infrastructure import; vendor SDKs only behind adapters; authorization server-side
- [x] Migrations tested
- [x] Contracts updated: event schema and registry (no OpenAPI change)
- [x] Tests pass: unit, integration, contract, E2E and failure tests listed above
- [x] Observability: deletion counts are the pass summary and the audit rows; consumer lag is the runner's; no gauge added (stated in the completion record); no sensitive content in logs, events or analytics
- [x] Failure and Ops behaviour implemented as stated
- [x] Docs updated: package and app READMEs, `docs/runbooks/` where named
- [ ] Independent review recorded at tier STANDARD (operating model section 3): requested from the lead after the build
- [x] Progress report updated for this requirement on the branch (Operating Manual section 24); DONE only by the reconciliation after merge

## Completion Record (Operating Manual section 20)

Requirement: FIX-HOME-007, automatic waitlist removal (FIX-HOME-005 part B), under ADR-0017 (`docs/implementation/FIX-HOME-007-plan.md`). Single-part: DONE ships in its pull request. Wave 1 exit-gate item "account deletion" (AC-06): carried by this requirement for the waitlist half; the household-reference half is open as OD-HOME-007-01.

Implemented: the two-phase protocol for a user's waitlist entries. Home records an intent on `CONSENT_WITHDRAWN` (waitlist consent only) or `USER_DELETION_DUE` when the user has entries, publishes `HOME_WAITLIST_DELETION_REQUESTED`, stores Trust & Risk's clearance, veto and re-open, and a hard-delete pass removes only the entries created at or before the erasure cutoff (`entries_cutoff_at`, the withdrawal's own instant; a later withdrawal while an intent is open resets the protocol so the later cutoff gets a full veto window; a re-open never moves it), only for a cleared intent past its window, with one audit row per entry (no ZIP, no user id). Trust & Risk gains `trust-risk.home-deletion-requested`, the same decision as for Diagnosis. Position taken: waitlist removal is true erasure, so ADR-0017 applies to both triggers; Home declares no hold-query port (superseded by ADR-0017). Switched off: no deployable composes any of it; with no ACTIVE `trust-risk.deletion-veto-window` version nothing clears (fail closed; proven by test), so nothing is erased in any environment while OD-0011-2 is open.

Correction of the brief: the feature is consent-withdrawal and account-deletion removal, not conversion when a ZIP becomes served; no source records the latter and it is not built.

Files changed: `domains/home-intelligence` (value objects, repository, events, operations, consumers, tests, README, manifest, spec amendment), `domains/trust-risk` (second request consumer, README, manifest, spec amendment), `platform/events` (five system actors, registry v16), `platform/database` (migration, test lists), `packages/event-types`, contracts and registry, `apps/worker` (end-to-end suite, one dependency), `docs/runbooks/home-waitlist-deletion.md`.

Migration: `0046_home-waitlist-deletion-intents.sql` (owner `home-intelligence`; expand only; guard, exact erasure CHECK, cutoff guard, no delete, no truncate). Provisional number: the lead reserved 0047, but `db:validate` needs contiguous versions on this branch; renumber at merge (and the system-actor registry version 16 if another lane lands first).

Contracts/events: one registered v1 event, `HOME_WAITLIST_DELETION_REQUESTED`; five system actors; no route, no OpenAPI change.

Tests run/results: the complete lane battery in one pass at head `926c3039`, every step green (lint, format, typecheck, architecture, unit, build, bundles, contracts:validate, test:contract, events:validate, db:validate, integration on PostgreSQL 16 and 18, recovery, planning, e2e). Fix round after the combined review (plan section 8): M1 (a later withdrawal resets the protocol), M2 (the cutoff `entries_cutoff_at` is separate from the window anchor and never moved by a re-open) and four minors, each with a named test. Break-by-hand: removing the reset, using the window anchor as the cutoff, the old user-id CHECK, the cutoff guard, the cut-off, the consent-type filter, the window gate, and the unquoted-only scan regex each fail a named test.

Deployment/config changes: none.

Open decisions: OD-0011-2 blocks activation; OD-HOME-007-01 (household reference and provenance person links on account deletion).

Known follow-ups: composing the consumers, sweep and pass (owner-cued deployment change); a deletion-count gauge was not added (counts are the pass summary and audit rows); after a withdrawal the entry stays for the window.
