# FIX-HOME-005B - Home Intelligence: automatic waitlist removal (FIX-HOME-005 part B)

**Status:** READY  
**Wave:** 2 - Diagnosis  
**Sequence:** Carried in (no sequence number; merges before FIX-VS-002)  
**Priority:** P0  
**Owner:** home-intelligence  
**Participating domains:** Home Intelligence; Customer & Identity (events); Trust & Risk (hold query)  
**Client applications:** none  
**Dependencies:** FIX-HOME-005, FIX-ID-004, FIX-RISK-002, ADR-0011  
**Required reading:** Wave 1 execution sequence ("Founder decisions of 2026-11-03", Q4); FIX-HOME-005 requirement (AC-13 and the part B text); ADR-0011 ("Waitlist", "Account deletion"); FD-14 statement 2 and the 2026-11-02 amendment; FIX-HOME-006 and FIX-ID-004 records; Architecture Constitution (sections 3, 5, 6, 11, 14, 20, 21, 23, 31, 33); the Wave 2 execution sequence (`docs/execution/wave-2/execution-sequence.md`); `docs/execution/wave-2/founder-decisions-needed.md`

**Early start (analysis, not an approval):** CANNOT START before OD-0011-2 (deletion timing) and OD-RISK-002-04 (hold check-then-act protocol) are decided, by the founder's own condition (Wave 1 sequence, 2026-11-03 Q4). Once decided it MAY start before the Wave 1 exit gate: its code inputs (FIX-ID-004 runner and events) are DONE, but it needs FIX-HOME-005 part A merged first. The owner has not approved any early start.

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

None.

## Events Consumed

`CONSENT_WITHDRAWN`, `USER_DELETION_DUE`.

## Background Jobs

None.

## Data Changes

Deletion statements; no schema change expected.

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

- AC-01 Withdrawing the waitlist consent removes the user's waitlist entries (integration).
- AC-02 A duplicate delivery changes nothing further.
- AC-03 A deletion event removes waitlist entries when no hold applies and none when a hold applies or the query fails.
- AC-04 Anonymised property facts remain.
- AC-05 No Home package imports another domain's package (architecture test).
- AC-06 The Wave 1 exit-gate item "account deletion" is cited as carried by this requirement in the completion report.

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
| OD-RISK-002-04 | Hold check-then-act protocol (the OD-W2-11 amendment) | Founder (ADR) | Start |

Register IDs and recommendations are in `docs/execution/wave-2/founder-decisions-needed.md`. No value above is invented: where one is missing, a governed placeholder keeps the build going and stops only the part that depends on it.

## Definition of Done

- [ ] Architecture rules satisfied: no cross-domain table write or repository/infrastructure import; vendor SDKs only behind adapters; authorization server-side
- [ ] Migrations tested (or none, stated)
- [ ] Contracts updated: OpenAPI, event schemas and registry, generated client, as applicable
- [ ] Tests pass: unit, integration, contract, E2E and failure tests listed above
- [ ] Observability added; no sensitive content in logs, events or analytics
- [ ] Failure and Ops behaviour implemented as stated
- [ ] Docs updated: package and app READMEs, `docs/runbooks/` where named
- [ ] Independent review recorded at tier STANDARD (operating model section 3)
- [ ] Progress report updated for this requirement on the branch (Operating Manual section 24); DONE only by the reconciliation after merge
