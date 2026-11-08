# Wave 2 consolidated development backlog

**Derived view, not authority.** The requirement files in `docs/requirements/wave-2/` and `execution-sequence.md` are authoritative. Rows FIX-DIAG-001 (PR #196, `d350481`) and FIX-DIAG-003 (PR #199, `a7b598d`) are DONE (2026-11-04, lane A), and FIX-EVT-003B (PR #208, `ce69f84`) is DONE (2026-11-04), and FIX-DIAG-002 (PR #207, `2559d83`), FIX-DIAG-004 Part A (PR #214, `8abcdc5`), FIX-DIAG-006 (PR #216, `2a75ade`), FIX-RISK-006 (PR #217, `83139ba`), FIX-DIAG-005 (PR #219, `8c15c4f`) FIX-HO-004 (PR #221, `dcece01`) are DONE (2026-11-05), and FIX-OPSW-001 (PR #224, `0263419`) FIX-HO-005 (PR #222, `d9fabf6`) FIX-HO-006 (PR #229, `4a984e6`) FIX-HO-007 (PR #235, `841b440`) and FIX-OPSW-005 (PR #233, `a4c5857`) are DONE (2026-11-07); all other rows are READY and NOT STARTED (FIX-SEC-004 was added to Wave 2 on 2026-11-07); nothing else is eligible until the Wave 2 entry gates hold (the Wave 1 exit gate and the owner's approval of the sequence). Exception: lane A (FIX-DIAG-001 and FIX-DIAG-003) is approved to start alongside Wave 1 (2026-11-03).

Readiness vocabulary follows Wave 1: `done`, `ELIGIBLE` (every dependency DONE and every ADR Accepted), `blocked by <IDs>`. The early-start column is the analysis of the sequence, not an approval.

| Seq | ID | Title | Early start (analysis) | Blocking decision |
| --- | --- | --- | --- | --- |
| 01 | FIX-DIAG-001 | Diagnosis & AI: schema, aggregate and repository foundation | done: merged 2026-11-04, PR #196 (`d350481`), migration 0021 | OD-DIAG-001-01 (anonymised transcript as a property fact), OD-DIAG-001-02 (extracted audio track; photos decided), not blocking the build or the deletion of transcripts |
| 02 | FIX-DIAG-003 | Diagnosis & AI: state-machine and invariant enforcement | done: merged 2026-11-04, PR #199 (`a7b598d`) | RELEASE BLOCKER OD-W2-04: an escalated case cannot be concluded by any actor; OD-DIAG-003-01 setting only |
| 03 | FIX-DIAG-002 | Diagnosis & AI: command/query application layer | done: merged 2026-11-05, PR #207 (`2559d83`), migrations 0023 and 0024 | OD-W2-02, OD-W2-03, OD-W2-04 (placeholders keep it moving) |
| 04 | FIX-DIAG-004 | Diagnosis & AI: canonical events and consumers (Part A) | done: merged 2026-11-05, PR #214 (`8abcdc5`) | None |
| 05 | FIX-DIAG-006 | Diagnosis & AI: media processing jobs (Part B) | done: merged 2026-11-05, PR #216 (`2a75ade`), migration 0025 | OD-W2-02 limits (placeholders) |
| 06 | FIX-RISK-006 | Trust & Risk: risk findings | done: merged 2026-11-05, PR #217 (`83139ba`), migrations 0026 and 0027 | OD-W2-04 for real severity |
| 07 | FIX-DIAG-005 | Diagnosis & AI: authorization, policy, audit and failure tests | done: merged 2026-11-05, PR #219 (`8c15c4f`), migration 0028 | OD-W2-05 (operational half; turnaround open) |
| 08 | FIX-HO-004 | Start diagnostic intake | done: merged 2026-11-05, PR #221 (`dcece01`), no migration | OD-W2-03, OD-W2-04 |
| 09 | FIX-HO-005 | Guided video capture and upload | done: merged 2026-11-06, PR #222 (`d9fabf6`), no migration; no deployed upload until OD-W2-02 and storage settings | OD-W2-02, OD-W2-07, OD-DEP-005-05 |
| 10 | FIX-HO-006 | Diagnostic processing status | done: merged 2026-11-06, PR #229 (`4a984e6`), no migration; AC-03 without a reason code; no turnaround shown | OD-W2-05 (turnaround target still open) |
| 11 | FIX-HO-007 | Diagnostic result and safety guidance | done: merged 2026-11-07, PR #235 (`841b440`), no migration; placeholder wording; household close not built; AC-07 unticked | OD-W2-04, OD-W2-07 (OD-W2-06 decided: no figures) |
| 12 | FIX-HO-021 | Password sign-up, email verification, password reset and passkey registration | Could, when a slot and `apps/homeowner` are free; before the first invited users | OD-HO-021-01 (Google, Apple; Apple is a spend), OD-HO-021-02 (Stytch `Manage user data`, owner action) for live proof |
| 13 | FIX-DIAG-007 | Diagnosis & AI: AI provider adapters and orchestrator (Part C) | part 1 merged 2026-11-06, PR #223 (`af4963a`), no vendor; part 2 cannot start (real adapter) | OD-W2-01, OD-W2-09, OD-W2-12 |
| 14 | FIX-DIAG-008 | Diagnosis & AI: raw-media retention and deletion (Part D) | Cannot | OD-W2-11, OD-0011-2, OD-DIAG-001-02 |
| 15 | FIX-HOME-007 | Home Intelligence: automatic waitlist removal (FIX-HOME-005 part B) | Cannot until OD-0011-2 and OD-RISK-002-04 are decided | OD-0011-2, OD-RISK-002-04 |
| 16 | FIX-ID-006 | Customer & Identity: homeowner privacy controls and data export | Cannot (as a whole) | OD-0011-2, OD-W2-08, OD-W2-11 |
| 17 | FIX-EVT-003B | Events: redispatch of a job lost from Redis after publication | done: merged 2026-11-04, PR #208 (`ce69f84`) | None (decided 2026-11-03) |
| 18 | FIX-OPSW-001 | Authentication/role-gated shell (moved from Wave 8) | done: merged 2026-11-06, PR #224 (`0263419`), no migration; proved against stubs, not usable by staff; requirement file `docs/requirements/wave-2/FIX-OPSW-001.md`. The shell alone showed no data; from FIX-OPSW-005 it carries the review screens, so it no longer deploys harmlessly once sign-in is configured: **hand-off H-3 (the provider configuration on `operations-web`) must not happen before H-5a.** No new manifest check. **Rule R-1: FIX-OPSW-005 must not go live, and no staff may use real data, before the review routes declare staff multi-factor (plan H-5a) and the founder has chosen the staff session transport (OD-OPSW-001-05)** | Before the invited beta (OD-W2-05); OD-OPSW-001-01 to -06 |
| 19 | FIX-OPSW-005 | AI review queue/workbench (moved from Wave 8) | done: merged 2026-11-07, PR #233 (`a4c5857`), no migration; not live: rule R-1, OD-OPSW-005-03 and H-13f | Before the invited beta (OD-W2-05); OD-OPSW-001-03 to -05 |
| 20 | FIX-VS-002 | Video-first Diagnose end-to-end | Cannot | OD-W2-01, OD-W2-09 (real provider part); beta checklist |
| 21 | FIX-SEC-004 | Staff sign-in hardening: multi-factor, session age and backend-for-frontend (added 2026-11-07, founder rounds 6 and 7) | Part 1 (server enforcement on every staff route, with the 8-hour session-age check) could start in a free slot; Part 2 (TOTP setting, owner action at the lead's cue) after Part 1; Part 3 (enrol and challenge screens) after Part 2; Part 4 (backend-for-frontend inside `apps/operations`, no new deployable proposed, Constitution check owed) last. **The order is fixed and rule R-1 stands until all four parts are done.** Requirement file `docs/requirements/wave-2/FIX-SEC-004.md`, Parts 1 and 3 complete on branch `req/FIX-SEC-004-staff-signin-hardening` (PR #242, HIGH review fixes accepted 2026-11-08), DONE only by the reconciliation after merge; Part 2 (owner) not done, its Development cue at merge; Part 4 assessed, not built, its own pull request; plan `docs/implementation/FIX-SEC-004-plan.md` | OD-SEC-002-06 and OD-SEC-002-07 (edge access, open) for a hostname; OD-OPSW-001-01, -02, -06 (open) |

## Follow-ups from FIX-OPSW-001 (not catalog rows)

- A shared client-foundation package for the code the operations app copied from the homeowner app (reporter, security headers, settings, state view, notices, app context). Needs `apps/homeowner` to be free; no row, no ID until the lead decides (FIX-OPSW-001 plan M-4).

## Founder and counsel items by register ID

See `founder-decisions-needed.md`: OD-W2-01 to OD-W2-13 (Wave 2) and OD-W3-01 to OD-W3-14 (Wave 3).
