# FIX-PROD-006 - Operational runbooks and escalation ownership

**Status:** IN PROGRESS (Part 1 of 2, the runbooks for dependencies that exist, on branch `claude/project-thread-ro7bgx`; plan `docs/implementation/FIX-PROD-006-plan.md`)
**Wave:** 11 - Production Hardening / Controlled Paid Pilot
**Sequence:** 03 of 9 (approved, founder round 28 (2026-11-28); see `docs/execution/wave-11/execution-sequence.md`). Runbooks for dependencies that exist may start in group 1; escalation names wait for FD-15.
**Priority:** P0
**Owner:** platform
**Participating domains:** none changed
**Client applications:** -
**Dependencies:** FIX-DATA-006, FIX-OBS-002, FIX-OBS-003, FIX-EVT-003B, FIX-HO-001, FIX-DIAG-007; OD-W11-19 (they gate the runbooks for dependencies that exist); payment and messaging: FIX-COM-006 (Wave 6, not merged), FIX-ENG-006 (Wave 7, not merged); Production rollback: FIX-DEP-008; live: OD-W11-09 (the FD-15 values, which round 23 left to before the pilot, OD-W8-05 B; they gate the escalation names). The prefixes follow outline section 2
**Required reading:** IDS section 57 (the twelve runbooks), sections 19, 45 to 49; `docs/runbooks/README.md` and every runbook in it; `deploy/railway/README.md` ("A bad Staging deployment"); the FIX-DATA-006 record (D8, D11 hand-offs); `docs/runbooks/staff-script.md`; FD-15 (`docs/01-business/master-business-plan.md` section 16); `docs/execution/wave-11/outline.md`; `docs/execution/wave-11/founder-decisions-needed.md`

> Early draft from the Wave 11 outline (`docs/execution/wave-11/outline.md`). **READY for planning: the owner approved the Wave 11 sequence in founder round 28 (2026-11-28), for its no-cost preparation, and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 9 drafts did.** Approval creates nothing: Production, every account and every key stay the owner's decisions (OD-W11-03, OD-W11-06). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W11-C1, approved in founder round 28 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W11-nn` stub in `docs/execution/wave-11/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Give whoever is on call during the pilot a written, tested procedure for each failure IDS section 57 names and a named person to escalate to, so that an outage is handled the same way every time and nobody improvises with real data.

## User / Actor

The person on call (named by FD-15); the engineering lead (writes and maintains the runbooks); the owner (names escalation owners and hours).

## Who Does What

| Engineering | Owner |
| --- | --- |
| The nine missing runbooks, Production versions of the three existing ones, each step that needs the owner's approval marked, alert-to-runbook links | Names each runbook's escalation owner and the support hours (FD-15, OD-W11-09); approves owner-marked steps when they are run |

## Preconditions

- Every dependency is DONE for the runbook in question (payment and messaging runbooks need FIX-COM-006 and FIX-ENG-006, Waves 6 and 7, not merged).
- OD-W11-19 adopted (template and cadence) or overruled.

## Primary Flow

1. List the IDS section 57 runbooks against what exists: PostgreSQL restore and R2 upload failure exist (`docs/runbooks/postgresql-restore.md`, `r2-upload-failure.md`); bad deployment rollback exists for Staging only (`deploy/railway/README.md:675`) and becomes FIX-DEP-008's Production runbook.
2. Write the nine missing ones: PostgreSQL unavailable, Redis unavailable (handed here by FIX-DATA-006, `docs/runbooks/README.md:19`), worker queue backlog, AI provider outage, payment provider outage, messaging provider outage, authentication provider outage, Cloudflare issue, Railway service outage.
3. Each follows the template of OD-W11-19: symptom, how it is detected (the FIX-OBS-002/003 metric or alert, OD-W11-22), first five minutes, steps with the owner-approval markers, verification, escalation role and person, last drilled.
4. Each customer-facing outage names what customers are told and by whom (wording with counsel where it is a legal statement).
5. Update `docs/runbooks/README.md`'s index with every runbook and owner, including those not indexed today (account erasure, diagnosis media deletion, home waitlist deletion).

## Business Rules / Invariants

- A runbook never tells anyone to edit a table by hand; state changes go through the owning domain's operations or the audited staff script (`CLAUDE.md` core rules; `docs/runbooks/staff-script.md`).
- Destructive and Production steps are marked as the owner's.
- Escalation names a role always and a person only once FD-15 names one.

## Policy Decisions

Support hours and escalation owners: FD-15 (OD-W11-09).

## Authorization

As each runbook's steps require; no new permission.

## API Contracts

None.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

Documentation only.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan. Runbooks name the metrics and alerts they rely on; a missing alert is a finding for OD-W11-22.

## Acceptance Criteria

- [ ] Every IDS section 57 runbook exists for Production and is indexed with its owner.
- [ ] Each runbook names its detection signal, its owner-approval steps and its escalation role; the person is named or marked "not named (FD-15)".
- [ ] No runbook contains a direct table edit, a secret or personal data (review checklist).

## Tests

Set by the plan. FIX-PROD-004's drills are the runbooks' tests.

## Out of Scope

- The Operations console and Ops cases (Wave 8).
- A paging tool (vendor, OD-W11-06 and OD-W11-09).

## Open Decisions

OD-W11-09, OD-W11-19, OD-W11-22; carried FD-15.

Register: `docs/execution/wave-11/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

Plan approved, independent review at the tier the plan assigns, CI on the exact head (docs checks), runbooks and the index on `main`, completion record. DONE only by the reconciliation after merge to `main`.
