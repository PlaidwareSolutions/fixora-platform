# FIX-OPSW-009 - Phase 1 Plan and Implementation Record (Complaint/claim workbench, Part 1: claims)

**Requirement:** `docs/requirements/wave-8/FIX-OPSW-009.md` (Wave 8, sequence 25 of 30, P1; owner platform; client Operations; dependencies FIX-RISK-007, FIX-RISK-008, FIX-RISK-009, FIX-OPS-004 Part B, FIX-OPSW-010). Review tier **HIGH** (staff authority over a claim that holds a payout; two power actions). `/security-review` before ready.
**Branch:** `claude/project-thread-olg6rj-b` (the Operations overflow thread), from `main`.
**Decision rule:** the owner's standing rule (2026-11-30, 2026-12-02): every decision below is the recommended option, adopted and reported; the owner may reopen. No founder, legal or commercial value is set: no claim category, outcome list, remediation rule or wording of a legal kind.
**Binding:** rule R-1 (`apps/operations/README.md`: built and proven on stubs; no real data before FIX-SEC-005 and its live proof); OD-W6-16 placeholder (staff only; an open claim holds payout; no automatic remediation); OD-RISK-009-03 placeholders (the opener may not decide; deciding, closing and withdrawing need a sign-in within 15 minutes); OD-RISK-009-04 A (a claim opened in error is withdrawn from `OPEN` or `EVIDENCE_GATHERING`); OD-W8-04 B (one person with the server's separation rules; no second person for a claim); OD-W8-06 A (identifiers and states; no evidence content); OD-W8-26 A (section 15 names, identifiers and categories only; axe on every data screen).
**Server, contract, migration, event:** none. Client only.

## 1. Split

| Part | Holds | Blocked by |
| --- | --- | --- |
| **1 (this branch)** | Claims: `/ops/claims` (the claims in one state, open a claim) and `/ops/claims/{claimId}` (the claim workbench: record, evidence references, steps, every claim command the merged routes offer, the payout-hold statement); the case workspace links a `CLAIM` case to it | FIX-OPS-004 Part B (#664) for a `CLAIM` case to exist on `main`; the link is a plain route, so nothing breaks before |
| 2 | Complaints and incidents: their lists by work order and their workbenches (triage, investigate, propose, resolve, close; open an incident) | nothing; the next pull request |

The row is DONE when Part 2 merges.

## 2. Facts verified in the code (base `cffb9548`)

| # | Fact | Consequence |
| --- | --- | --- |
| F1 | Nine claim routes under `/api/v1/manage/claims` (`openClaim`, `listClaims` by `work_order_id` or `status`, at most 50 and `truncated`, `getClaim` with evidence and steps, `recordClaimEvidence`, `submitClaimForReview`, `decideClaim`, `startClaimRemediation`, `closeClaim`, `withdrawClaim`); keys `risk.claim.read`, `.open`, `.progress`, `.decide`, `platform_admin` only | Nine forwarded operations; the page mounts on `risk.claim.read` |
| F2 | One chain `OPEN -> EVIDENCE_GATHERING -> REVIEW -> DECISION -> REMEDIATION -> CLOSED`; evidence in `OPEN` and `EVIDENCE_GATHERING` (the first moves to `EVIDENCE_GATHERING`); withdrawal from `OPEN` or `EVIDENCE_GATHERING` straight to `CLOSED` with no outcome (`domains/trust-risk/src/domain/aggregates/claim.ts`) | The offer table (D-4), tied by a contract test to `nextClaimStatus` and `WITHDRAWABLE_CLAIM_STATUSES` |
| F3 | `decideClaim`, `closeClaim`, `withdrawClaim` answer `AUTH_RECENT_SIGN_IN_REQUIRED`; `decideClaim` answers `CLAIM_DECISION_SEPARATION_REQUIRED`, `CLAIM_OUTCOMES_NOT_APPROVED`, `CLAIM_OUTCOME_NOT_LISTED`; `withdrawClaim` `CLAIM_WITHDRAWAL_SEPARATION_REQUIRED` | The step-up of FIX-OPSW-007 D-10; one refusal text per code |
| F4 | No approved outcome list exists (OD-W6-16); the outcome code is an opaque upper-case token the server checks against the active `trust-risk.claim-outcomes` version | The outcome is typed and pattern-checked; with no active version the server's refusal is shown (G-OPSW-009-1) |
| F5 | `startClaimRemediation` is a step with no content (FIX-RISK-009 D-2; every claim passes `REMEDIATION`, OD-RISK-009-01) | AC-2 "offers no remediation" is read as: the step is offered as a step only, and no rework, refund, credit or insurance action exists on the screen (D-6) |
| F6 | The payout hold is Commerce's, from `CLAIM_OPENED` (FIX-COM-004); no client read states it per payout | The screen states the placeholder rule while the claim is not `CLOSED`, without a payout figure (D-6) |

## 3. Decisions

| ID | Topic | Adopted option | Rejected |
| --- | --- | --- | --- |
| D-1 | Routes and navigation | `/ops/claims` (the claims in one state, `OPEN` first, a state selector; "Open by id"; "Open a claim") and `/ops/claims/{claimId}`. A navigation entry "Claims" on `risk.claim.read` (presentation only) and a home link | Only the Operations `COMPLAINT_CLAIM` queue (it lists cases, not claims in a state; it stays the queue staff work from, and the case links here) |
| D-2 | Calls | `src/lib/claims/claim-api.ts`, the FIX-OPSW-007 mechanics (renewal once, one `Idempotency-Key` per submission from the draft store, the person-bound retry) | A second runner |
| D-3 | Data | The list and the claim are read on open, refresh, tab visible and back online; a failed re-read keeps what is shown, says so and switches actions off; offline and a read in flight switch actions off (amendment A-43) | A timer |
| D-4 | What is offered | `claimOffer(status)` in `src/lib/claims/offer.ts`: `OPEN` evidence, withdraw; `EVIDENCE_GATHERING` evidence, submit for review, withdraw; `REVIEW` decide; `DECISION` the remediation step; `REMEDIATION` close; `CLOSED` nothing. A test ties it to the domain's chain. The server decides every command | Offering every command always |
| D-5 | Confirmation and versions | The shared `ActionPanel`: the effect first, nothing sent before Confirm, fields locked, the expected version from the last read, the panel keyed by it; `VERSION_CONFLICT` and every state refusal re-read | |
| D-6 | Payout and remediation (AC-2) | While the claim is not `CLOSED` the screen says: "While this claim is open, the payout of its work order is held (the placeholder rule: any open claim holds the payout). This screen shows no payout and moves no money." The remediation step's statement says it records only that the claim moved to its remediation step and that no rework, refund, credit or insurance action exists here. No money or payout control exists | Hiding the remediation step (the claim could never close: every claim passes it) |
| D-7 | Outcome and references | The outcome code is typed and checked against the server's pattern; evidence is a kind (`WORK_ORDER`, `INCIDENT`) and an id checked as a uuid; open takes a work order id and an optional incident id. Nothing else is taken (no free text: OD-W6-16) | A pick list (none exists: G-OPSW-009-1) |
| D-8 | Refusals | `src/lib/claims/refusals.ts`: a closed id, an effect and plain text per claim code (not found, transition, conflict, evidence already recorded or unknown, incident unknown or mismatched, work order unknown, outcomes not approved, outcome not listed, decision and withdrawal separation, input source unavailable); the generic codes fall back to the review mapping (deny by default) | Server prose |
| D-9 | Power actions | Decide, close and withdraw: on `AUTH_RECENT_SIGN_IN_REQUIRED` the shared notice and the gate's sign-in, the typed outcome kept, the same key resent (FIX-OPSW-007 D-10) | |
| D-10 | Case link | The case workspace shows "Open the claim workbench" for a case whose subject is a `CLAIM`, to `/ops/claims/{subject_id}` (a route, no call) | |
| D-11 | Analytics | `queue_opened` (`/ops/claims`), `case_opened` (the workbench), `claim_action_completed` (`<action>:ok`) and `claim_action` errors with the correlation id; no id, code or outcome | |
| D-12 | Browser suite | `e2e/claim-stub.ts` (a stateful real-shaped stub of the nine routes: bearer, keys, closed body fields, versions, replays, the chain, the separations, the fresh sign-in) and `e2e/specs/claims.spec.ts` with axe on both screens | |

## 4. Acceptance criteria to tests

| Criterion | Tests |
| --- | --- |
| Every allowed claim action is reachable and server-confirmed | `claims.spec.ts` "a claim from open to closed through every step" (open, evidence, review, decide, remediation step, close; each request's path, body and key asserted) and "withdraw a claim opened in error"; `offer.test.ts` |
| With OD-W6-16 on its placeholder, the screen shows that an open claim holds payout and offers no remediation | `claims.spec.ts` "the payout hold is stated while open and no money control exists"; `claim-workbench.test.tsx` |
| Separation and fresh sign-in | `claims.spec.ts` "the opener's decision is refused and shown", "a decision without a fresh sign-in asks for it and sends once after" |
| Versions, nothing sent before Confirm, offline | `claims.spec.ts`; `claim-workbench.test.tsx` |

## 5. Gaps (Wave 8 register, section 31)

- **G-OPSW-009-1** (owner list): no approved claim outcome list (OD-W6-16); the outcome is typed and the server refuses all while no version is active. Placeholder: typed, refused.
- **G-OPSW-009-2** (lead): no read states a payout's hold per claim; the screen states the placeholder rule only.

## 6. Out of scope

Part 2 (complaints, incidents); claims policy, categories and targets (OD-W6-16); any payout or money action (FIX-OPSW-008).

## 7. Implementation record (Part 1)

| Area | Files |
| --- | --- |
| Calls, offers, refusals | `apps/operations/src/lib/claims/claim-api.ts` (nine operations, one literal call each), `offer.ts`, `refusals.ts`, `use-claim-data.ts`, `fixtures.ts` |
| Screens | `src/app/ops/claims/page.tsx`, `src/app/ops/claims/[claimId]/page.tsx`; `src/components/claims/` (`claim-list.tsx`, `claim-workbench.tsx`, `claim-forms.tsx`, `claim-notice.tsx`, `labels.ts`) |
| Access and navigation | `CLAIM_*_PERMISSION` and the "Claims" entry in `src/lib/access.ts`; `ClaimsOnly` in `src/components/require-permission.tsx`; the home link; the nine ids in `src/lib/server/forwarded-operations.ts` |
| Case link (D-10) | `src/components/cases/case-workspace.tsx` |
| Unit and contract tests | `src/lib/claims/*.test.ts` (offer tied to the domain chain, refusals, bodies), `src/components/claims/claim-workbench.test.tsx`, `src/components/cases/cases.test.tsx` (the link), `src/lib/seed.contract.test.ts` (the four keys: declared once, `platform_admin` only, no household cell; each operation's key in the contract), `src/lib/access.test.ts`, `src/lib/source-scan.test.ts` |
| Browser suite | `e2e/claim-stub.ts`, `e2e/specs/claims.spec.ts` (15 tests, axe on the list and the workbench) |

Deviations from section 3, adopted under the standing rule:

- **D-1.** A new claim is not opened by a redirect: the source scan forbids programmatic navigation, so the list shows a link to the claim it just opened.
- **D-9 wording.** The decide and withdraw statements say that the opener is refused in Production: the server relaxes both separations in Development and Staging (`relaxesProductionRules`).
- **D-4 by key.** Each form is shown only to a holder of its route's key (`ACTION_KEY`, tied to the contract by `offer.test.ts`): open on `risk.claim.open`, decide on `risk.claim.decide`, the rest on `risk.claim.progress`. A person whose keys allow nothing in the state is told so. Presentation only.
- **D-3 on the list.** Opening a claim does not depend on the list, so only a lost connection switches the open form off; a successful open reads the list again.

### Review record (HIGH, independent)

No critical or high finding. Medium: the unknown-reference text named a work order for an unknown incident (now neutral); the claim keys did not gate the forms (now they do). Low, all applied: an exact forward-step check in `offer.test.ts`; the stub's unknown incident on open, the evidence refusal's `kind` and the version of a later evidence reference now match the server; the list re-reads after an open; the evidence fields clear after a recorded reference; "the placeholder rule" in the payout statement. Four browser tests added (open with no incident, a reader alone, the withdrawal's separation and fresh sign-in, an unknown incident reference).

### Hand-breaks (each caught, then restored)

1. `REVIEW` also offers withdraw: `offer.test.ts`, `claim-workbench.test.tsx` fail.
2. A step sends `expected_version + 1`: `claim-api.test.ts` fails.
3. The payout hold only while `OPEN`: five unit tests fail.
4. `withdrawClaim` dropped from the forwarded list: `source-scan.test.ts` fails.
5. The step-up notice not raised: the browser test of the decision's fresh sign-in fails.
