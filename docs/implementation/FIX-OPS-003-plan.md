# FIX-OPS-003 - Implementation Record

**Requirement:** `docs/requirements/wave-8/FIX-OPS-003.md` (READY; IN PROGRESS on this branch). Wave 8, sequence 02 of 30, P0, owner `operations`. Review tier HIGH (the requirement's expectation: staff authority, the separation-of-duties rule of OD-W8-04).
**Branch:** `req/FIX-OPS-003-manual-actions`, worktree `/Users/nawaz/projects/fixora-wt-ops003`, cut from `origin/train/3-base` at `5dc8f6ac` (FIX-OPS-002 Part 1 included). Not pushed (the lead pushes).
**Decisions that bind (not reopened):** founder round 23 (2026-11-27): OD-W8-01 A (W8-C14: specification amendments land as dated notes with wording closed at planning), OD-W8-04 B with the founder's list (a second person who did not propose it for **policy version approval** and **staff role changes**; **account closure** and an **eligibility override** one person with a recorded reason and a fresh sign-in; money follows OD-W6-08 unchanged, the amount for a second person not named), OD-W8-17 A (lead-adopted: a closed list of kinds, each mapped to exactly one owning-domain command through a declared port; an ambiguous answer is `EXECUTING` until reconciled, never success).
**Edits:** `domains/operations/src/domain/**` (two machines, the separation-of-duties check, the invariants, their errors and tests), `domains/operations/src/application/commands/case-commands.ts` (calls the new case machine; resolve takes the assignment fact), the FIX-OPS-002 case-move test replaced, one exported error list, one error code added to one existing route's contract (`resolveOpsCase`: `OPERATIONS_CASE_NOT_TAKEN`; `contracts/api/openapi.yaml`, the regenerated `contracts/generated/api/*`, `apps/api/src/routes/operations.ts`, `apps/api/src/api.contract.test.ts`), `OPERATIONS_RULE_ERRORS` exported from the application entry, one dated amendment in `docs/04-domains/11-operations.md`, register entries in `docs/execution/wave-8/founder-decisions-needed.md`, the requirement status line, this plan. **No migration** (D-12), no route, no event, no permission key, no job, no port, no manifest change.

## 1. Facts read in code (train head `5dc8f6ac`)

| Item | Finding |
| --- | --- |
| Section 5 drawing, `OpsCase` | Line 1 `OPEN -> ASSIGNED -> IN_PROGRESS -> WAITING_EXTERNAL/WAITING_CUSTOMER`; line 2 continues the chain `-> RESOLVED -> CLOSED`; line 3 `\-> ESCALATED` with the backslash at column 6, which lies under `RESOLVED` (columns 3 to 10) of line 2. Read by the column rule of the FIX-ENG-003 parser, the drawn arrows are the seven of the chain plus `RESOLVED -> ESCALATED` (D-2) |
| Section 5 drawing, `ManualAction` | `PROPOSED -> AUTHORIZED -> EXECUTING -> SUCCEEDED`; `\-> FAILED / REJECTED` with the backslash at column 33, under `EXECUTING` (columns 26 to 34): five arrows, `EXECUTING -> FAILED` and `EXECUTING -> REJECTED` |
| Interim case moves | `domain/state-machines/case-moves.ts` (FIX-OPS-002 D-4, G-OPS-002-2): five functions, one per command; amendment 2026-11-30 of the specification. Its two open observations: (a) `OPEN -> ESCALATED -> RESOLVED` resolves a case nobody took; (b) resolve and close never end the current assignment |
| `manual_actions` schema | `0095_operations-foundation.sql`: every step written once and never cleared (`manual_actions_guard`); an execution needs an authorization; `manual_actions_state_steps_check` allows `REJECTED` with or without authorization or execution (a finish is all it needs). No column records who declined a proposal |
| `ManualActionChange`, `saveAction` | `domain/aggregates/model.ts`, `infrastructure/repositories/manual-action-repository.ts`: the save writes the state and every step under a compare-and-set; it does not decide legality ("FIX-OPS-003's") |
| Manual-action commands | None (FIX-OPS-002 Part 2, G-OPS-002-1). No kind exists; `GetManualActionHistory` reads an empty list |
| Errors | `OPERATIONS_ERRORS` (FIX-OPS-001), `OPERATIONS_APPLICATION_ERRORS` (FIX-OPS-002); `OPERATIONS_CASE_MOVE_NOT_ALLOWED` (409, `details.state`) is in the contract of the five case commands |
| Precedent | FIX-ENG-003 and FIX-SVC-003: transition tables, one pure operation per row, a test that parses section 5 and its amendments and holds the table equal, every (state, operation) pair driven through the real operation, a source scan for the pure modules |
| Claude prompt | None for Wave 8; the requirement, the specification, round 23, the register and the precedents stand in |

## 2. Specification section 24 list

| Item | For FIX-OPS-003 |
| --- | --- |
| aggregate | `OpsCase`, `ManualAction` |
| command/query | None new. Pure operations the FIX-OPS-002 commands (Part 1 now, Part 2 later) and FIX-OPS-004 jobs call |
| state transition | Section 3 tables |
| invariants | Section 5: 1 to 6 as pure rules |
| authorization | None (rules only). The separation-of-duties check is a pure rule over ids the command supplies (D-7) |
| policy | None evaluated; the money amount is an empty slot (D-8) |
| persistence owner | `operations`; no migration (D-12) |
| sync dependencies | None |
| published / consumed events | None |
| idempotency | `startExecution` names the action's `execution_operation_id` as the owning command's idempotency key (D-10) |
| audit | None written here; each manual-action operation returns a transition record for the command's audit row (D-11) |
| failure behavior | Stable refusal codes (D-13); an unknown execution answer leaves the action `EXECUTING` (D-9) |
| tests | Section 6 |

## 3. Transition tables

Code: `domains/operations/src/domain/state-machines/case-machine.ts` and `manual-action-machine.ts`. `machines.test.ts` parses section 5 and the dated amendments and holds each table's (from, to) pairs equal to the arrows, the one drawn arrow not adopted (D-2) named. A pair not listed is refused with the machine's code.

### OpsCase

| From | Operation | To | Source |
| --- | --- | --- | --- |
| `OPEN` | `assignCase` | `ASSIGNED` | Drawn |
| `ASSIGNED` | `startCaseWork` | `IN_PROGRESS` | Drawn |
| `IN_PROGRESS` | `awaitExternal` | `WAITING_EXTERNAL` | Drawn |
| `IN_PROGRESS` | `awaitCustomer` | `WAITING_CUSTOMER` | Drawn |
| `WAITING_EXTERNAL`, `WAITING_CUSTOMER` | `resolveCase` | `RESOLVED` | Drawn |
| `RESOLVED` | `closeCase` | `CLOSED` | Drawn |
| `WAITING_EXTERNAL`, `WAITING_CUSTOMER` | `resumeCaseWork` | `IN_PROGRESS` | Amendment (D-3) |
| `ASSIGNED`, `IN_PROGRESS`, `ESCALATED` | `resolveCase` | `RESOLVED` | Amendment (D-3) |
| `OPEN`, `ASSIGNED`, `IN_PROGRESS`, `WAITING_EXTERNAL`, `WAITING_CUSTOMER` | `escalateCase` | `ESCALATED` | Amendment, the reading of the branch (D-2) |

Operations that make no move (a stay, not an arrow): `reassignCase` in `ASSIGNED`, `IN_PROGRESS`, `WAITING_EXTERNAL`, `WAITING_CUSTOMER`, `ESCALATED`; `noteCase` in every state but `CLOSED`. `OPEN` is initial; `CLOSED` is terminal. `startCaseWork`, `awaitExternal`, `awaitCustomer`, `resumeCaseWork` and `resolveCase` need the case taken (a current assignment, D-4).

### ManualAction

| From | Operation | To | Source |
| --- | --- | --- | --- |
| `PROPOSED` | `authorizeAction` | `AUTHORIZED` | Drawn; the separation-of-duties check inside (D-7) |
| `AUTHORIZED` | `startExecution` | `EXECUTING` | Drawn; answers the one owning-domain call (D-10) |
| `EXECUTING` | `recordSucceeded` | `SUCCEEDED` | Drawn; only on an `APPLIED` answer (D-9) |
| `EXECUTING` | `recordFailed` | `FAILED` | Drawn; only on a `FAILED` answer |
| `EXECUTING` | `recordRejected` | `REJECTED` | Drawn; only on a `REFUSED` answer |

`PROPOSED` is initial (the insert's default; `proposeAction` validates the proposal, D-6); `SUCCEEDED`, `FAILED` and `REJECTED` are terminal. No arrow is added to this machine (D-5).

## 4. Decision list

Each decision stays inside the delegated boundary (engineering mechanics and readings of the drawing, by dated amendment under W8-C14). The lead may overturn any of them.

| ID | Decision | Adopted | Rejected alternative |
| --- | --- | --- | --- |
| D-1 | Shape | The FIX-ENG-003 shape, reduced: transition tables (`machine.ts` helpers), one pure function per operation; the case operations take the state and the facts they need and answer the next state (the FIX-OPS-002 commands already write the state with their child writes under one version); the manual-action operations take the loaded `ManualAction` and answer `{ change, transition }` (a `ManualActionChange` for `saveAction`, and a transition record), plus the owning-domain call for `startExecution`. No clock, no database, no IO import (`sources.test.ts`). No minted-change registry: there is no manual-action command yet, and FIX-OPS-002 Part 2 is the only writer; the source scan holds that no non-test source outside the machine modules names a target state | The engagement minted-change `WeakSet` (useful once several writers exist; Part 2 can add it); methods on aggregate classes |
| D-2 | The `\-> ESCALATED` branch | **Not read as `RESOLVED -> ESCALATED`.** The column rule puts the branch under `RESOLVED`, but escalation asks for more help with open work, and a resolved case has none: the drawing hangs `ESCALATED` off the line without a credible source. The amendment states the reading: escalation from every open working state (`OPEN`, `ASSIGNED`, `IN_PROGRESS`, `WAITING_EXTERNAL`, `WAITING_CUSTOMER`), as FIX-OPS-002's interim set already did; not from `ESCALATED` itself, `RESOLVED` or `CLOSED`. `machines.test.ts` holds the drawn set (with `RESOLVED>ESCALATED`) and the table (without it) both literally, so the reading cannot drift. Registered as **G-OPS-003-1**; **lead-ratified 2026-11-30 (option A), reversible by a dated amendment; not an owner decision** | The literal column reading (escalating finished work; reopening is FIX-OPS-004's); escalation from `OPEN` refused (an untaken case is exactly what an SLA or stale-case escalation is for) |
| D-3 | Arrows the drawing leaves implicit | Added by the amendment: `WAITING_* -> IN_PROGRESS` (`resumeCaseWork`; the requirement's own example; without it a case that waited could never be worked again); `ASSIGNED -> RESOLVED` and `IN_PROGRESS -> RESOLVED` (work finished without waiting on anyone; the drawing's chain through a waiting state is not read as mandatory, and FIX-OPS-002 Part 1 has no command into `IN_PROGRESS`, so without `ASSIGNED -> RESOLVED` no case could be resolved today); `ESCALATED -> RESOLVED` (the escalated work done). Not added: any arrow out of `CLOSED` or back out of `RESOLVED` (reopening is FIX-OPS-004's, OD-W8-14), `ESCALATED -> IN_PROGRESS` or a de-escalation (no source asks; FIX-OPSW-010 may add one by amendment), `OPEN -> IN_PROGRESS` (someone must take the case first) | Requiring a waiting state before resolve (a case that never waits could not be resolved) |
| D-4 | Observation (a): a case nobody took reaches `RESOLVED` through `ESCALATED` | **The drawing forbids it:** every drawn path to `RESOLVED` runs through `ASSIGNED`, so a resolved case was taken by someone. Fixed: `resolveCase` (and the other work moves, `startCaseWork`, `awaitExternal`, `awaitCustomer`, `resumeCaseWork`) need the fact that the case has a current assignment, refused otherwise with **`OPERATIONS_CASE_NOT_TAKEN`** (409, `details.state`). `ResolveOpsCase` reads the current assignment and passes the fact; the code is added to `resolveOpsCase`'s contract (the only route that can meet it). **Unreachable over HTTP today (review N4):** every escalation is refused (OD-OPS-002-01) and no command leaves a case unassigned, so a case is in a work state only with a current assignment; the code becomes reachable once escalation reasons exist or a command (FIX-OPS-002 Part 2, FIX-OPS-004) can end an assignment. Tested in the domain integration suite with a composed reason list | Refusing `OPEN -> ESCALATED` (D-2); checking only `ESCALATED` (a uniform guard costs nothing and covers a future de-assignment) |
| D-5 | Observation (b): resolve and close never end the current assignment | **The drawing does not forbid it:** section 5 says nothing about assignments, and no other source does. Kept as built: the current assignment of a `RESOLVED` or `CLOSED` case records who held it last; it grants nothing (invariant 5) and a `CLOSED` case takes no command (every case operation refuses on `CLOSED`). Hand-off: a "my cases" read (FIX-OPSW-010) filters by state, and FIX-OPS-004's reopening decides whether a reopened case keeps its holder | Ending it at close (a behaviour change no source asks for, and it loses the last holder from the current-assignment read) |
| D-6 | Where `REJECTED` is reached from (FIX-OPS-001 hand-off) | **Only `EXECUTING`, as drawn:** `REJECTED` is the owning domain refusing the command it was asked to run (a refusal answer); `FAILED` is the owning domain answering a definite failure with nothing committed. A person declining a proposal has **no arrow**: it would need `PROPOSED -> REJECTED` (and perhaps `AUTHORIZED -> REJECTED`) by amendment and a column naming who declined (an expand migration), which belong with the screen that offers the decline. Until then a proposal nobody authorizes stays `PROPOSED` and nothing runs (fail closed). Registered as **G-OPS-003-2**. The schema stays looser than the machine (it allows `REJECTED` without an execution); the machine never writes that | `PROPOSED -> REJECTED` now with migration `0102` (decides the decline control's mechanics without its screen); a decline as a `REJECTED` with no recorded person (breaks invariant 3) |
| D-7 | Separation of duties (OD-W8-04 B, round 23) | A pure check, `checkAuthorizationDuty`, run inside `authorizeAction` so no path to `AUTHORIZED` skips it. Each kind declares one **duty**: `POLICY_VERSION_APPROVAL` and `STAFF_ROLE_CHANGE` (the founder's list, `SECOND_PERSON_DUTIES`): the authorizer must not be the proposer (`OPERATIONS_SECOND_PERSON_REQUIRED`); `ACCOUNT_CLOSURE` and `ELIGIBILITY_OVERRIDE`: one person with a recorded reason and a fresh sign-in (`OPERATIONS_FRESH_SIGN_IN_REQUIRED` when the command's `signedInRecently` fact is not true; the window is the existing staff power-action window, computed by the route); `STANDARD` (every other kind): one person with a recorded reason. Every duty needs the recorded reason (`OPERATIONS_MANUAL_ACTION_REASON_REQUIRED`). Nothing else is an input: the authorizer's assignment to the case is not (invariant 5) | A second person for every kind (option C, not chosen by the founder); the fresh sign-in left to the route alone (a Part 2 route could forget it) |
| D-8 | Money (OD-W8-04 amount; OD-W6-08 unchanged) | **No money rule.** `MONEY` is a duty with an **empty slot**: `MONEY_SECOND_PERSON_AMOUNT` is typed `null` and is `null`. While it is empty, a `MONEY` kind is refused at authorization (`OPERATIONS_MONEY_AMOUNT_UNNAMED`) whoever authorizes: money actions stay on the OD-W6-08 path (the audited staff script, test money only), and no second-person rule for money is applied (the refusal is the same for the proposer and for a second person). No `MONEY` kind exists (OD-W8-17 A lists none). **Lead-ratified 2026-11-30, reversible by a dated amendment; not an owner decision** (the amount stays the owner's under OD-W8-04). Naming the amount, and the rule above it, is the owner's, under the existing OD-W8-04 entry; nothing new is registered | A second person for every money action (assumes the founder's amount); one person for money through manual actions (opens a path OD-W6-08 does not have) |
| D-9 | Ambiguous execution answers (section 17; Constitution section 23) | `classifyExecutionAnswer(action, answer)` is total: an answer is resolved only when it is an object whose `result` is exactly `APPLIED`, `REFUSED` or `FAILED`, whose `outcomeCode` is a code and whose `executionOperationId` is the action's own; anything else (a timeout, `undefined`, an unknown result, another action's operation id, a malformed code) is `UNRESOLVED`. `recordSucceeded` needs `APPLIED`, `recordFailed` `FAILED`, `recordRejected` `REFUSED`; an unresolved answer refuses all three (`OPERATIONS_EXECUTION_ANSWER_UNRESOLVED`), a resolved answer of another kind refuses with `OPERATIONS_EXECUTION_ANSWER_MISMATCH`; the action stays `EXECUTING`. `executionAnswerStep` names the due operation, or `AWAIT_RECONCILIATION` with `escalate: true` for an unresolved answer. **No arrow out of `EXECUTING` for an unresolved answer:** reconciliation (asking the owning domain again by the operation id) is FIX-OPS-002 Part 2 and FIX-OPS-004's, registered as **G-OPS-003-3** | Treating a timeout as `FAILED` (the owning domain may have committed); a time-out arrow (invents a window) |
| D-10 | `REJECTED` and `FAILED` change nothing in the owning domain | The only operation that answers an owning-domain call is `startExecution` (exactly one call: the kind's declared domain and operation, the target, the idempotency key `execution_operation_id`). `recordFailed` and `recordRejected` answer no call, and their change writes only `state`, `outcome_code` and `finished_at`: no compensation, no retry, no second call. The answers they accept are the owning domain's statement that it committed nothing (`REFUSED`, `FAILED`); an answer that might mean a commit is `UNRESOLVED` and stays `EXECUTING`. The FIX-OPS-002 Part 2 port contract must keep that meaning (hand-off) | A retry call from `recordFailed` (a second write the action did not authorize) |
| D-11 | Invariants 1 to 6 as rules (`invariants.ts`) | (1) `caseSubjectReference`: a case's subject is a kind's allowed subject type and an id, by reference only; the case machine takes only Operations states (the scan holds it). (2) `declaredKind` and `validateKindDeclarations`: an action kind names exactly one declaration, which names one owning domain other than Operations, one operation and one target type; `proposeAction` and `startExecution` refuse an undeclared kind (`OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN`) and a target type other than the declared one (`OPERATIONS_MANUAL_ACTION_TARGET_NOT_ALLOWED`). The list of declarations is empty on `main` (`MANUAL_ACTION_KINDS`; FIX-OPS-002 Part 2 adds kinds with their ports, OD-W8-17 A); tests compose their own. (3) `requireAccountable`: every terminal action names its proposer, reason, authorizer and authorization time, execution operation, outcome and finish; each `record*` operation checks it on the record it answers. (4) The timeline decides nothing: no operation takes a timeline input, and the scan holds that no machine module names one (FIX-OPS-004 builds the projection). (5) `effectivePermissions`: the keys an actor may use are the keys their roles hold; an assignment adds none. (6) A forced transition only through `startExecution`'s one declared call, with the audit record of D-11 | |
| D-12 | Migration | **None.** Every rule is enforceable in code; the schema already fixes steps once written. The column a person's decline would need is D-6's, not built | `0102` for a decliner column (D-6) |
| D-13 | Errors | New list `OPERATIONS_RULE_ERRORS`, owner `FIX-OPS-003`: `OPERATIONS_CASE_NOT_TAKEN` (409), `OPERATIONS_MANUAL_ACTION_MOVE_NOT_ALLOWED` (409, `details.state`), `OPERATIONS_MANUAL_ACTION_KIND_UNKNOWN` (400), `OPERATIONS_MANUAL_ACTION_TARGET_NOT_ALLOWED` (400), `OPERATIONS_MANUAL_ACTION_REASON_REQUIRED` (400), `OPERATIONS_MANUAL_ACTION_CASE_NOT_OPEN` (409, `details.state`), `OPERATIONS_SECOND_PERSON_REQUIRED` (403, AUTH), `OPERATIONS_FRESH_SIGN_IN_REQUIRED` (403, AUTH), `OPERATIONS_MONEY_AMOUNT_UNNAMED` (422, POLICY), `OPERATIONS_EXECUTION_ANSWER_UNRESOLVED` (409), `OPERATIONS_EXECUTION_ANSWER_MISMATCH` (409). Undrawn case moves keep FIX-OPS-002's `OPERATIONS_CASE_MOVE_NOT_ALLOWED`. `details` hold a state code only, never an id. A malformed argument (a non-date time, a step before the one it follows, a bad registry) is a `TypeError` | Reusing `OPERATIONS_CASE_MOVE_NOT_ALLOWED` for "not taken" (the client cannot tell "take it first" from "wrong state") |
| D-14 | A proposal and the case (FIX-OPS-001 hand-off, FIX-OPS-002 D-17) | Stated as a rule: a manual action serving a case may be proposed, authorized and executed only while the case is in a working state (not `RESOLVED`, not `CLOSED`): `OPERATIONS_MANUAL_ACTION_CASE_NOT_OPEN`. The answer of an action already `EXECUTING` is always recorded, whatever the case did meanwhile. The case **version** is compared by FIX-OPS-002 Part 2's command (`expected_version`, as every case command, FIX-OPS-002 D-14) | Comparing a version in a pure rule (it has no version to compare against) |
| D-15 | FIX-OPS-002 behaviour | The commands call the new machine. Unchanged: every cell of the FIX-OPS-002 interim table (its test is replaced by the full matrix, which holds the same cells for the five commands). Changed deliberately: `ResolveOpsCase` refuses a case with no current assignment (`OPERATIONS_CASE_NOT_TAKEN`, D-4). `case-moves.ts` and its test are removed | |

## 5. Invariants and where each is enforced

| Invariant | Pure rule | Elsewhere |
| --- | --- | --- |
| 1 Operations owns the case, not the entity | `caseSubjectReference`; case operations take Operations states only | Schema: subject by reference (FIX-OPS-001) |
| 2 Manual actions invoke owning-domain operations | `declaredKind`, `validateKindDeclarations`; `startExecution` answers exactly the declared call | Part 2: one port per kind |
| 3 High-impact action records actor, reason, authorization, result | `requireAccountable` on every terminal record; reason required at proposal and authorization | Schema: steps written once |
| 4 Timeline is a projection | No input; source scan | FIX-OPS-004 |
| 5 Assignment grants nothing | `effectivePermissions`; the duty check takes no assignment | Routes authorize the caller's own key |
| 6 Forced transitions need owning-domain support and audit | Only `startExecution` answers a call, to the declared operation, with the idempotency key; transition records for the audit | Part 2 audit row |
| Section 17 ambiguity | `classifyExecutionAnswer`; `SUCCEEDED` only on an exact `APPLIED` answer | |

## 6. Acceptance criteria mapped to tests

All under `domains/operations/src/domain/state-machines/`.

| Criterion | Test |
| --- | --- |
| Every drawn transition passes; every undrawn one refuses with its code | `machines.test.ts`: the drawn arrows parsed from section 5 (literal sets), the amendment arrows, each table equal to them; the exhaustive matrix (8 states x 10 case operations, 6 states x 5 action operations) driven through the real operations with satisfying facts against a literal table, every refusal its code with `details.state`; every (from, to) pair legal or refused; initial and terminal states; a seeded random walk (property test) over both machines never leaves the table and never reaches `SUCCEEDED` without an `APPLIED` answer |
| An unknown execution answer leaves the action `EXECUTING`, never `SUCCEEDED` | `manual-action-machine.test.ts`: every unresolved answer (undefined, null, timeout, unknown result, foreign operation id, malformed code) refuses `recordSucceeded`, `recordFailed` and `recordRejected` and `executionAnswerStep` answers `AWAIT_RECONCILIATION` |
| Proposer refused for every listed kind; other kinds allowed with a reason; no second-person rule for money while no amount is named | `separation-of-duties.test.ts`: each duty x {proposer, second person} x {reason, none} x {fresh, not}; `MONEY` refused identically for both; `MONEY_SECOND_PERSON_AMOUNT` is `null`; through `authorizeAction` too |
| `REJECTED` and `FAILED` change nothing | `manual-action-machine.test.ts`: only `startExecution` answers a call; the `FAILED` and `REJECTED` changes differ from the action only in `state`, `outcome_code`, `finished_at`; an `APPLIED` answer is refused by both |
| Invariants 1 to 6 | `invariants.test.ts` |
| Pure modules have no IO imports | `sources.test.ts`: the machine, duty and invariant modules import only `@fixora/platform-errors` and own domain modules; no state literal of a target outside the machine modules in non-test source; no timeline name |
| FIX-OPS-002 commands on the new machine | `case-commands.integration.test.ts` (existing suite, plus resolve refused with `OPERATIONS_CASE_NOT_TAKEN` on an escalated case nobody took) |

## 7. Open decisions and gaps (registered in section 10 of the Wave 8 register)

| Id | Gap | Fails closed meanwhile |
| --- | --- | --- |
| **G-OPS-003-1 (new; lead-ratified 2026-11-30, option A, reversible by a dated amendment)** | The reading of the `\-> ESCALATED` branch (D-2) | Escalation from the open working states only; never from `RESOLVED` |
| **G-OPS-003-2 (new)** | No arrow or column for a person declining a proposal (D-6) | A proposal nobody authorizes stays `PROPOSED`; nothing runs without an authorization |
| **G-OPS-003-3 (new)** | No reconciliation arrow for an `EXECUTING` action whose answer is unresolved (D-9) | It stays `EXECUTING`, flagged for a person |
| OD-W8-04 (decided B; amount open) | The money amount | `MONEY` refused at authorization; OD-W6-08 unchanged |
| OD-W8-17 (adopted A) | The kinds | No kind declared on `main` |
| OD-OPS-002-01 | Escalation reasons | Every escalation refused (unchanged) |

Nothing is invented: no kind, no reason code, no amount, no window.

## 8. Out of scope

Commands and persistence wiring of manual actions, ports, routes, permission keys (FIX-OPS-002 Part 2); jobs that move cases, reopening (FIX-OPS-004); screens (FIX-OPSW rows).

## 9. Break-by-hand record

Each rule was broken once by a scripted one-edit mutation of the named file on a committed tree, the domain unit suite (`src/domain`) was run, and the file was restored with `git checkout`; `git status` was clean after every run. The integration break (I1) ran through the shared slot script on PostgreSQL 16 (`fixora_test_ops003`). **20 of 20 caught**, each by failed assertions (no compile or load error).

| # | Rule broken | Suite(s) that failed |
| --- | --- | --- |
| M1 | An unknown answer (not an object) classified `APPLIED` | `machines.test` (walk), `manual-action-machine.test` |
| M1b | An answer to another call (foreign operation id) accepted | `machines.test`, `manual-action-machine.test` |
| M1c | The finish ignores an `UNRESOLVED` answer | `machines.test`, `manual-action-machine.test` |
| M2 | The proposer may authorize policy version approval | `separation-of-duties.test` |
| M2b | `authorizeAction` skips the duty check | `separation-of-duties.test`, `manual-action-machine.test` |
| M3a | Undrawn case arrow `RESOLVED -> ESCALATED` added | `machines.test` |
| M3b | Undrawn action arrow `AUTHORIZED -> REJECTED` added | `machines.test`, `manual-action-machine.test` |
| M3c | Reassignment allowed on `OPEN` (a stay widened) | `machines.test` |
| M4a | `recordFailed` answers an owning-domain call | `manual-action-machine.test` |
| M4b | `recordRejected` accepts an `APPLIED` answer | `manual-action-machine.test` |
| M4c | `recordFailed` rewrites an execution step | `manual-action-machine.test`, `machines.test`, `invariants.test` |
| M5 | The not-taken guard removed | `machines.test` |
| M6 | Money authorized by one person (slot ignored) | `separation-of-duties.test` |
| M7 | The fresh sign-in not checked | `separation-of-duties.test` |
| M8 | The case-open check removed (D-14) | `manual-action-machine.test` |
| M9 | `requireAccountable` not called on a finish | `manual-action-machine.test` |
| M10 | A `node:fs` import in `case-machine.ts` | `sources.test` |
| M11 | The reason not required | `separation-of-duties.test` |
| M12 | An undeclared kind accepted | `invariants.test`, `manual-action-machine.test` |
| I1 | `ResolveOpsCase` passes `taken: true` always | `case-commands.integration` ("an escalated case nobody took is not resolved") |

**HIGH review fix round (2026-11-30): 1 of 1 caught.** N1: the fresh sign-in check reverted to `!input.signedInRecently` (a string `"false"` or `1` counts as signed in): `separation-of-duties.test` ("N1: a recent sign-in counts only as an exact true") failed; restored. After the fix round: operations unit 332, domain integration 65, api `operations-routes` integration 7, `contracts:validate` OK (297), `node --test scripts/*.test.mjs` 240 of 240, lint and typecheck clean.

## 10. Validation (real numbers)

On the branch head, local PostgreSQL 16 (`fixora_test_ops003`), Redis database 5. Only filtered runs (the lane rule); CI is the full gate.

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile --offline` | done; no lockfile change |
| `turbo run typecheck lint test test:contract` filtered to `domain-operations`, `api`, `worker` (`--concurrency=2`) | 50 of 50 tasks: `domain-operations` 331 unit (17 files) and 7 contract, `api` 1367 unit (64 files) and 7 contract, `worker` 102 |
| `prettier --check` on every changed file | pass |
| Domain integration (`domains/operations`, real PostgreSQL, slot script) | 6 files, 65 tests passed |
| `apps/api` integration: `operations-routes`, `bootstrap` (slot script) | 2 files, 10 tests passed |
| `pnpm --filter @fixora/architecture-tests run test`; `pnpm test:architecture` | 251 passed (38 files); 42 of 42 tasks |
| `pnpm contracts:generate`; `contracts:validate` | regenerated (`contracts/generated/api/openapi.json`, `operations.json`: one error code); OK, 297 operations, generated artefacts current, baseline compared |
| `events:validate` | OK, 184 catalogued event types, 130 registered contracts (unchanged) |
| `db:validate` | OK, 101 migrations (0001..0101); none added |
| `node --test scripts/*.test.mjs` | 240 passed. It failed 1 on the train base before this change (`every committed manifest transcribes its domain specification`: the FIX-OPS-002 amendment bullet `**Section 8, ListOpsQueues.**` gave `CLOSED` as a query name); fix round: the bullet keeps its label `**Section 8, ListOpsQueues.**` and its wording is made byte-identical to the separate train fix (`fix/ops-manifest-queries`, `3792a295`: no code span, so no false query name), so both merge cleanly; this plan's own section 7 bullet is labelled `Sections 5 and 7` for the same reason |
| `check-planning-docs.mjs` | OK (222 files) |
| Not run | the repository-wide `pnpm test:integration`, `pnpm build` and browser suites (no client change); PostgreSQL 18 (CI) |

**Count pins:** no route, permission key, staff route, published operation, table, retention class, system actor or package added; none changes. The application entry exports one more name (`OPERATIONS_RULE_ERRORS`, pinned in `public.contract.test.ts`).

## 11. Completion

Built. Review tier HIGH (staff authority: the OD-W8-04 check; one error code added to an existing staff route's contract). DONE only by the reconciliation after merge to `main`. Owner actions: none. G-OPS-003-1 and the D-8 money reading were lead-ratified on 2026-11-30. Hand-offs to FIX-OPS-002 Part 2: declare kinds in `MANUAL_ACTION_KINDS` with their ports; call `proposeAction`, `authorizeAction` (passing `signedInRecently` from the staff session), `startExecution` (save, then call), and `executionAnswerStep` with the `record*` operations; the port contract keeps `REFUSED` and `FAILED` meaning nothing was committed; list `OPERATIONS_RULE_ERRORS` codes on the new routes.
