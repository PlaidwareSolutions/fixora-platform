# FIX-SUP-003 - Implementation Record

**Requirement:** `docs/requirements/wave-3/FIX-SUP-003.md` (on `docs/wave-3-plan`, DRAFT). Review tier HIGH: eligibility and credential decisions.
**Branch and PR:** `req/FIX-SUP-003-supply-state-machines`, worktree `/Users/nawaz/projects/fixora-sup003`, draft pull request stacked on `req/FIX-SUP-001-supply-foundation`.
**Early start:** the owner's Wave 3 early-start session of 2026-11-06. Wave 2 has priority; the Wave 2 lead merges. Edits `domains/marketplace-supply` and the Supply specification (one dated amendment). No migration.

## 1. Check before building

| Step | Finding |
| --- | --- |
| Dependency | FIX-SUP-001 on this branch |
| Who is a contractor administrator (invariant 4) | Partner roles are open (OD-W3-07) and Identity has no membership yet. **Not needed:** the guard reads a supplied scope, the contractors the decider acts for. Any member of the technician's contractor is refused, whatever the role is called. That is at least as strict as the invariant under every answer to OD-W3-07. Unknown scope is refused |
| Required credentials (OD-W3-02) | An input, as the requirement says. With none supplied, nobody is eligible and nobody activates |
| Payment, training, sandbox content (OD-W3-05, OD-W3-10) | The steps exist; each takes a step gate. What satisfies a gate is FIX-SUP-002's and the founder's. Absent answers refuse |
| Revocation (invariant 3) | **Cannot be built:** the machine has no revoked state. OD-SUP-003-01 |
| Leaving `SUSPENDED`, `INACTIVE`, `REJECTED` | No source defines it. No row is added. OD-SUP-003-02 |
| Entry to the exception states | No source says from which states. Section 2 takes the narrow reading, as a dated amendment |
| Credential without expiry | The machine ends in `EXPIRED`; `verifyCredential` refuses a missing expiry. OD-SUP-003-03 |

Nothing stops the work. Only the revocation record waits on a decision.

## 2. Transition tables

### Technician

| From | Operation | To | Guard |
| --- | --- | --- | --- |
| `INVITED` | `startProfile` | `PROFILE_STARTED` | G-1 |
| `PROFILE_STARTED` | `submitProfile` | `IDENTITY_PENDING` | |
| `IDENTITY_PENDING` | `confirmIdentity` | `DOCUMENTS_PENDING` | G-2 |
| `DOCUMENTS_PENDING` | `confirmDocuments` | `PAYMENT_PENDING` | G-2 |
| `PAYMENT_PENDING` | `confirmPaymentReadiness` | `TRAINING_PENDING` | G-2 |
| `TRAINING_PENDING` | `completeTraining` | `SANDBOX_TEST` | G-2 |
| `SANDBOX_TEST` | `passSandboxTest` | `REVIEW` | G-2 |
| `REVIEW` | `approveTechnician` | `APPROVED` | G-2, G-3 |
| `REVIEW` | `rejectTechnician` | `REJECTED` | G-3, G-6 |
| `APPROVED` | `activateTechnician` | `ACTIVE` | G-4 |
| `APPROVED` | `suspendTechnician` | `SUSPENDED` | G-6 |
| `ACTIVE` | `suspendTechnician` | `SUSPENDED` | G-6 |
| `INVITED` | `deactivateTechnician` | `INACTIVE` | |
| `PROFILE_STARTED` | `deactivateTechnician` | `INACTIVE` | |
| `IDENTITY_PENDING` | `deactivateTechnician` | `INACTIVE` | |
| `DOCUMENTS_PENDING` | `deactivateTechnician` | `INACTIVE` | |
| `PAYMENT_PENDING` | `deactivateTechnician` | `INACTIVE` | |
| `TRAINING_PENDING` | `deactivateTechnician` | `INACTIVE` | |
| `SANDBOX_TEST` | `deactivateTechnician` | `INACTIVE` | |
| `REVIEW` | `deactivateTechnician` | `INACTIVE` | |
| `APPROVED` | `deactivateTechnician` | `INACTIVE` | |
| `ACTIVE` | `deactivateTechnician` | `INACTIVE` | |
| `SUSPENDED` | `deactivateTechnician` | `INACTIVE` | |

`REJECTED` and `INACTIVE` are terminal. `SUSPENDED` leaves only for `INACTIVE` (OD-SUP-003-02).

### Credential

| From | Operation | To | Guard |
| --- | --- | --- | --- |
| `SUBMITTED` | `startVerification` | `VERIFYING` | |
| `VERIFYING` | `verifyCredential` | `VERIFIED` | G-3, G-5 |
| `VERIFYING` | `rejectCredential` | `REJECTED` | G-3, G-6 |
| `VERIFIED` | `markCredentialExpiring` | `EXPIRING` | |
| `EXPIRING` | `expireCredential` | `EXPIRED` | G-7 |

`REJECTED` and `EXPIRED` are terminal. There is no `VERIFIED` to `EXPIRED` row, because the specification has none: a scan takes both steps. Eligibility does not wait for it (G-4 reads the time).

### Guards

| Guard | Rule | Refusal |
| --- | --- | --- |
| G-1 | A user id is supplied | `TypeError`: a caller fault |
| G-2 | A step gate is supplied, well formed and `SATISFIED`. `NOT_SATISFIED` refuses. `UNDETERMINED`, malformed or missing refuses with the Ops-review signal (specification section 17) | `SUPPLY_STEP_GATE_NOT_SATISFIED`, `SUPPLY_STEP_GATE_UNDETERMINED` |
| G-3 | Invariant 4: the decider's scope is known, the scope does not contain the subject's contractor, and the decider is not the technician | `SUPPLY_DECIDER_SCOPE_UNKNOWN`, `SUPPLY_SELF_APPROVAL_REFUSED` |
| G-4 | Invariants 1 and 3: no eligibility problem in the supplied inputs (D-5) | `SUPPLY_NOT_ELIGIBLE`, `details.reason_codes` |
| G-5 | An expiry in the future, and one active evidence object whose upload was verified (Constitution section 23; this shows a document exists, not that the decider read it) | `SUPPLY_CREDENTIAL_EXPIRY_INVALID`, `SUPPLY_CREDENTIAL_EVIDENCE_MISSING` |
| G-6 | A reason code is supplied | `TypeError` |
| G-7 | The expiry time has passed | `SUPPLY_CREDENTIAL_NOT_EXPIRED` |

## 3. Decision list

| ID | Decision | Adopted | Alternatives | Permits |
| --- | --- | --- | --- | --- |
| D-1 | Operation names | Internal domain operations, not specification commands. `activateTechnician`, `suspendTechnician`, `deactivateTechnician`, `verifyCredential`, `rejectCredential` match section 7; the rest are the moves the specification requires ("every state transition MUST have an explicit command/operation") and no public command yet. The manifest is unchanged. FIX-SUP-002 decides which become commands | Add them all to section 7 now | No contract change here |
| D-2 | Exception entry states | `REJECTED` from `REVIEW` only. `SUSPENDED` from `APPROVED` and `ACTIVE`, the states that can receive work or are about to. `INACTIVE` from every non-terminal state, so an invitation can be withdrawn and a person can leave. Dated amendment | Any state to any exception | Every case can end. These are operating choices, flagged to the founder under OD-SUP-003-02: a suspension ends only in termination, and onboarding has no hold |
| D-3 | No way back | No row leaves `REJECTED` or `INACTIVE`, and `SUSPENDED` leaves only for `INACTIVE` (OD-SUP-003-02). A later requirement adds a row | Reinstate by `activateTechnician` (invents a rule) | Fails closed |
| D-4 | Step gate | `{ policyName, policyVersion, decision, reasonCodes }`, `decision` one of `SATISFIED`, `NOT_SATISFIED`, `UNDETERMINED` (specification section 14 record). The same input shape serves a policy and, if OD-W3-05 and OD-W3-10 say so, a person's attestation recorded as a governed policy. No gate is optional | A boolean | The transition record carries what was decided, for audit |
| D-5 | Eligibility | `eligibilityProblems(input)` in `eligibility.ts`, pure, returning closed reason codes. Inputs: `credentials`, `requirements` (`policyName`, `policyVersion`, `requiredCredentialCodes`, `requiredSkillIds`, or `null`), `skillIds`, `blockState` (`CLEAR`, `BLOCKED`, `UNKNOWN`), `serviceArea` (`COVERED`, `NOT_COVERED`, `UNKNOWN`), `now`. Unknown is a problem, never a pass. `evaluateEligibility` adds the `ACTIVE` account check; `activateTechnician` uses the problems alone, because the technician is `APPROVED` at that point | Status inside the shared check (a technician could never activate) | FIX-SUP-002's `GetTechnicianEligibility` reads one function |
| D-6 | A current credential | `status` in `VERIFIED`, `EXPIRING` **and** `expiresAt` after `now`. Status alone is never enough (invariant 3): a credential whose scan has not run counts as expired | Trust the status | The stale case is a unit test |
| D-7 | Decider | `{ userId, contractorIds }`, `contractorIds` the contractors the person acts for, `null` when unknown. Applies to `approveTechnician`, `rejectTechnician`, `verifyCredential`, `rejectCredential`. A rejection is included because it is a decision on the same record, and a contractor must not be able to reject, then resubmit, around a reviewer | Approve only | Holds under any OD-W3-07 answer |
| D-8 | Credential guards read the aggregate | `verifyCredential` takes the `CredentialAggregate`; the service loads the technician to learn the holder's user | Pass flags in | G-3 cannot be skipped by a caller |
| D-9 | Time | Every time is an input (`now`). Operations read no clock | | Pure and tested |
| D-10 | Service | One service, `run*(tx, request)`, as FIX-DIAG-003: record `(aggregate, operation id)`, replay or mismatch, load, compare the expected version, apply, save by compare-and-set. It opens no transaction, writes no audit row and no event. A refusal must roll the caller's transaction back | | Same contract as Diagnosis |
| D-11 | Decision storage | A credential decision is stored on the row (`decided_at`, `decided_by_user_id`, `decision_reason_code`). A technician decision has no row of its own: the transition record carries it for FIX-SUP-002's audit (invariant 6). The record holds closed values and ids only | A new table (no migration is needed for this requirement) | |
| D-12 | Service profile approval | Not a guard here. `service_profiles.approved_at` has no writer until FIX-SUP-002, which supplies it through the approval gate. Noted for that requirement | A guard no one can pass | |
| D-13 | Errors | Owner `FIX-SUP-003`, in a separate list `SUPPLY_TRANSITION_ERRORS`. Details are closed values. `SUPPLY_INVALID_STATE_TRANSITION` (409, `details.from`, `details.operation`), `SUPPLY_IDEMPOTENCY_MISMATCH` (409), the guard codes above (422; decider codes 403) | | |
| D-14 | Observability | `supply.technician_transition` and `supply.credential_transition` counters, closed labels (`operation`, `from`, `to`, `result`). Adds `@fixora/platform-observability` as a runtime dependency | | |
| D-15 | Plan-table test | `plan-table.test.ts` reads this file, outside the package, so **Turbo replays it from cache** unless the package inputs change. It is a local check, stated here as the brief asks | Generate the table | AC-8 |

## 4. Acceptance criteria mapped to tests

| Criterion | Test (all in `domains/marketplace-supply/src`) |
| --- | --- |
| Every legal transition implemented once and tested | `technician-operations.test.ts`, `credential-operations.test.ts`, table-driven |
| Every illegal pair refused, no write | property test over statuses x operations; integration: row, version and operation id unchanged |
| A missing, unsatisfied or undetermined gate never moves a technician | `technician-operations.test.ts`, each gated row |
| Own contractor, the technician, unknown scope refused | `decider.test.ts`, operations tests, integration through the service |
| Past expiry never counts, whatever the status | `eligibility.test.ts` |
| No requirement set, unknown block, inactive technician | `eligibility.test.ts` |
| Two concurrent exclusive transitions apply once | `transition-service.integration.test.ts` |
| Plan tables match the code | `plan-table.test.ts` |

## 5. Plan critique (fresh pass before code)

1. `SUSPENDED` from `APPROVED` is a reading. Without it an approved technician with a lapsed credential could only be deactivated. Kept, in the amendment.
2. G-3 refuses a sole proprietor deciding their own record, which is the invariant. Under the proposed one-person organization they are always in their own contractor's scope, so a Fixora person must decide. Kept.
3. G-5 needs evidence, which FIX-SUP-002 has to confirm through `verifyUpload` first. A manually checked credential with no document cannot be verified. Fails closed; `OD-W3-11` decides the review path.
4. The operation id is recorded before the operation, so a caller that swallows a refusal and commits would replay a transition that never happened. Same contract as FIX-DIAG-003, stated on the service.
5. `markCredentialExpiring` has no time guard, because the warning window is a value nobody has set. The scan in FIX-SUP-004 owns the setting.
6. Decisions for a contractor-held credential have no technician user; G-3 then checks the contractor only.

## 6. As built (deltas from the plan above)

Changes made after the review are in section 8.


- Files: `src/domain/state-machines/{transitions,technician-operations,credential-operations,guards,eligibility,metrics}.ts` and tests beside them; `src/application/commands/transition-service.ts` and its integration test; the added codes in `supply-errors.ts`; `@fixora/platform-observability` moved to runtime dependencies.
- `activateTechnician` through the service reads the technician's and the contractor's credentials and the technician's skills itself, so a caller cannot pass in a stale list. Only the requirement set, the block state and the service area come from the caller.
- Not done by design: progress report, manifest change, migration, routes, events, audit rows.


## 7. Break-by-hand record

Commit `7ac0477`, 2026-11-06. Each rule was broken once by hand, the named suite was run (integration on local PostgreSQL 16), the named test failed with exit 1, and the file was restored with `git checkout`. 23 of 23 caught; the tree was clean afterwards.

| Rule broken | Test that failed |
| --- | --- |
| A row added from `SUSPENDED` to `ACTIVE` | `transitions`: no way back |
| A row removed, so plan and code differ | `plan-table`: the technician rows |
| Gate accepts `UNDETERMINED` | `guards`: goes to a person |
| Gate accepts `NOT_SATISFIED` | `guards`: a plain refusal |
| A gated step skips the gate | `technician-operations`: never moves (5 steps) |
| Invariant 4: contractor not checked | `guards`: whatever their role is called |
| Invariant 4: technician not checked | `guards`: the technician is refused |
| Unknown scope passes | `guards`: fails closed |
| Approval skips the decider | `technician-operations`: invariant 4 |
| Verification skips the decider | `credential-operations`: invariant 4 |
| Expiry time ignored | `eligibility`: a stale VERIFIED |
| No requirement set passes | `eligibility`: never a pass |
| Unknown block passes | `eligibility`: an unknown block state |
| Unknown service area passes | `eligibility`: an unknown service area |
| Inactive counts as eligible | `eligibility`: not ACTIVE |
| Activation skips eligibility | `technician-operations`: G-4 |
| Verification needs no evidence | `credential-operations`: nothing unseen |
| Verification accepts a past expiry | `credential-operations`: G-5 |
| Expiry before its time | `credential-operations`: G-7 |
| Service skips the version check | `transition-service`: a stale version |
| Service misses an id reuse | `transition-service`: a repeated operation id |
| Service drops the holder's user | `transition-service`: holder cannot verify |
| Service ignores contractor-held credentials | `transition-service`: a contractor-held credential |

## 8. Independent review

One reviewer, tier HIGH, three lenses, read only, at `b23783e`, in a detached worktree. It ran nothing. No blocker by its strict definition. Seven should-fix, five minor. It found no path to `APPROVED`, `ACTIVE` or `VERIFIED` without its guard.

| # | Finding | Severity | Resolution |
| --- | --- | --- | --- |
| 1 | An empty requirement set made everyone eligible; the set was not validated | Should-fix | Fixed: an empty or malformed set counts as `NO_ACTIVE_REQUIREMENTS`, tests. A trade with truly no required credential is a question for OD-W3-02 |
| 2 | A verifier could supply the expiry, sidestepping OD-SUP-003-03 | Should-fix | Fixed: the override is removed; the expiry is the one submitted |
| 3 | Operation id recorded before the operation; a replay does not compare the payload | Should-fix | Not changed: same contract as FIX-DIAG-003, stated on the service. Recording after the apply would turn a same-id race into a conflict. FIX-SUP-002 must let refusals roll back |
| 4 | Invariant 4 rested on the caller's scope; `[]` passes | Should-fix | Partly fixed: the service also refuses any technician of the contractor from Supply's own rows. An administrator with an empty scope still depends on FIX-SUP-002 reading membership correctly: an obligation for FIX-SUP-005's matrix. Described as an extension of invariant 4 |
| 5 | A gate was not bound to a step or subject | Should-fix | Fixed: a gate names its step and technician; a mismatch is undetermined. The expected policy name per step stays with FIX-SUP-002, because no policy name exists yet |
| 6 | No actor on suspend, deactivate and activate | Should-fix | Fixed: actor required on all three, reason on suspend and deactivate. The requirement's gated steps stay without an actor: FIX-SUP-002 audits the caller |
| 7 | D-2 and D-3 are operating rules; suspension is a dead end | Should-fix | Reworded here and in the amendment; raised under OD-SUP-003-02, with G-5 raised beside OD-W3-11 |
| 8 | Evidence and credential reads are outside the compare-and-set | Minor | Not changed: no evidence deletion path exists. Whoever adds one locks the credential row |
| 9 | Operation name not validated before the id is recorded | Minor | Fixed, test |
| 10 | `now` not validated in `eligibilityProblems` | Minor | Fixed, test |
| 11 | Weak tests | Minor | Fixed: distinct-caller activation race, contractor-scope refusal through the service, the listed negatives, row counts independent of the plan file. The property tests still derive from the table; the row counts and the named-row tests are the independent check |
| 12 | `EXPIRING` counting as current is unstated | Minor | Stated in the amendment and D-6 |

Second break-by-hand pass: section 9.

## 9. Second break-by-hand record

Commits `2be6b42` and after, same method, 10 of 10 caught in the end. One break first went uncaught: with the policy-name check removed the suite still passed, because the "no policy name" case also lacked `requiredSkillIds` and failed for that reason. The case was corrected so only the name is wrong, and the break then failed the test.

| Rule broken | Test that failed |
| --- | --- |
| Empty requirement set allowed | `eligibility`: an empty set |
| Policy-name check removed | `eligibility`: no policy name (after the test fix) |
| `now` unchecked | `eligibility`: an invalid time |
| Gate step ignored | `guards`: a gate of another step |
| Gate technician ignored | `guards`: a gate of another technician |
| Scope ids unchecked | `guards`: fails closed |
| Deleted evidence counts | `credential-operations`: confirmed evidence |
| Actor unchecked on suspend and deactivate | `technician-operations`: name who did it |
| Colleague check off | `transition-service`: a colleague with an empty scope |
| Unknown operation recorded | `transition-service`: an unknown operation name |

## 10. CI finding on `d12c312`

CI failed in `@fixora/domain-diagnosis-ai#test`. Its `release-gate.test.ts` scans the whole repository for the text `createTransitionService(` outside Diagnosis and requires Diagnosis's `assertReleaseSettings` beside it, so this domain's factory of the same name tripped it. The local run had not shown it: the test reads outside its package, so Turbo replayed it from cache. Fixed on this side by naming the factory `createSupplyTransitionService`; no assertion was changed and `domains/diagnosis-ai` was not touched. The Diagnosis test could be narrowed by its owner.


## 11. Re-review

A second review of `7d556f2` returned six findings (M1 to M6). M2 and M6 are fixed on FIX-SUP-001 (its plan section 10) and reach this branch by a merge of FIX-SUP-001 (which includes `main` at `4a984e6`). The rest are fixed here, in `32bd52d`. The branch is stacked on FIX-SUP-001; both branches include `main` at `4a984e6`, and `0029` is still the next free migration number on it.

| Finding | Severity | Resolution |
| --- | --- | --- |
| M1: a requirement list with a hole (`new Array(1)`) passed the length check, and `every` and `some` skip holes, so the technician was eligible with no credential | Should-fix | Fixed: the lists are walked by `isEveryElement`, which copies with `Array.from` so a hole becomes `undefined` and fails; the same check covers `requiredSkillIds`. The result is `NO_ACTIVE_REQUIREMENTS`. Test: holes in both lists, alone and beside a real code |
| M2: a credential's code and expiry could change after a decision | Should-fix | Fixed on FIX-SUP-001 (the guard, the repository, a direct-`UPDATE` test). Here: `CredentialState` no longer carries `issuedAt` or `expiresAt`, so the operations cannot write them; the one service test that moved an expiry with a direct `UPDATE` now submits a short expiry and waits for it to pass |
| M3: evidence rejected after verification counted as something to review | Should-fix | Fixed: `verifyCredential` also requires `processingStatus === 'UPLOADED'`. Test: `REJECTED` and `PENDING_UPLOAD` objects with a verified time are refused, and a rejected object beside a good one does not block |
| M4: `decidedByUserId` mixed an unchecked actor with a G-3 checked decider | Should-fix | Fixed: the transition record has a separate `actorUserId`, set by activate, suspend and deactivate; `decidedByUserId` is set only by approve and reject, where G-3 checked the person. The technician record is not persisted, so no migration or repository change; the credential row's `decided_by_user_id` was already G-3 only. Tests assert both fields for all five operations |
| M5: gaps in the tests | Should-fix | Fixed: `rejectCredential` through the service (colleague refused); a colleague deciding a credential another technician holds, for verify and reject, asserting the row, the version and the operation id are unchanged; malformed `blockState` and `serviceArea` (`'CLEARED'`, `undefined`, `null`) in the domain and through the service |
| M6: tests reading outside their package replayed from the Turbo cache | Should-fix | Fixed on FIX-SUP-001: declared `inputs` in `turbo.json`. The Supply plan-table test of this branch is covered by `@fixora/domain-marketplace-supply#test` |

Break-by-hand, after the fix was committed (`32bd52d`), local PostgreSQL 16 on a fresh database for the integration runs, restored with `git checkout` each time and the tree clean afterwards. One break first went uncaught: iterating with `for...of` instead of `Array.from` still fails a hole (it yields `undefined`), so that was not a bug; the break that restores the original `every` was caught.

| Rule broken | Test that failed |
| --- | --- |
| Lists checked with `every` again (holes skipped) | `eligibility`: a hole in a required list is refused |
| The `expires_at` clause removed from `credentials_guard` | `credential-repository`: the code, the submitted time and the dates are fixed (FIX-SUP-001; 1 failed, 45 passed) |
| `UPLOADED` no longer required of evidence | `credential-operations`: evidence that was confirmed and then rejected does not count |
| Colleague check removed from `rejectCredential` | `transition-service`: a colleague with an empty scope; a colleague cannot decide a credential another technician holds (2 failed, 64 passed) |
| Colleague check removed from `verifyCredential` | the same two tests (2 failed, 64 passed) |

Hand-off, not changed: the Diagnosis release-gate scan is not narrowed; its Turbo inputs are broad because the scan reads the whole repository.

## 12. Completion

Built in the Wave 3 early start, taken over by the Wave 2 lead on 2026-11-06. Independent HIGH review, then a second review of the fixes at `7d556f2` (no blocker, no major; M1, M3, M4 and M5 belong here, all fixed), read by the lead at the fixed head. Security review of `af4963a..7d556f2`: no findings; its obligations are in the FIX-SUP-002 requirement. The planning sequence stays DRAFT: merging this does not approve Wave 3.

**After merge:** no migration of its own, no route, no new Railway variable. Open founder questions OD-SUP-003-01 to -03 stand: a credential cannot yet be recorded as revoked, and a suspension can end only in termination. No real technician before those are answered.
