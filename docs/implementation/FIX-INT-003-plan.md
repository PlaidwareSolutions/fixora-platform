# FIX-INT-003 - Implementation Record

**Requirement:** `docs/requirements/wave-9/FIX-INT-003.md` (READY; IN PROGRESS on this branch). Wave 9, sequence 05 of 16, P0, owner `intelligence`. Review tier **STANDARD** (operating model section 13): pure domain rules with no migration, route, permission, event, job, contract, provider call or personal-data store; the one specification change (the amendment of D-3) is a dated proposed note the lead ratifies at review, as FIX-ENG-003 D-3, FIX-ECO-003 D-3 and FIX-GROW-003 D-3.
**Branch:** the builder worktree branch, from `main` at `f53e92c2` (pull request #551) with the local branch `worktree-agent-acfe84a4acf195889` merged (FIX-INT-001, reviewed, not yet on `main`; it carries FIX-GROW-001 and its migration `0105_growth-foundation.sql`, and its own `0106_intelligence-foundation.sql`, both provisionally numbered and renumbered by the lead at merge). The one merge conflict (`platform/retention/src/registry.contract.test.ts`) was resolved by keeping both sides' class lists; the progress report kept `main`'s copy (a builder does not edit `docs/progress/**`). Not pushed; no pull request (the lead pushes).
**Decisions that bind (not reopened):** founder round 27 (2026-11-28): OD-W9-11 A ("No experiment can reach `RUNNING`"), OD-W9-16 A (forecasts not built). FD-16 (thresholds, targets, bands) is Wave 11. FIX-INT-001 decisions D-1 to D-24 and its review round; lead item G-INT-001-2 (no variant list or split is stored).
**Edits:** `domains/intelligence/src/domain/state-machines/**` (new: tables, operations, the assignment rule, invariant rules, minted changes, their tests), `domains/intelligence/src/domain/errors/intelligence-rule-errors.ts` (+ test), the minted-change check and the expected-state compare in `projection-repository.ts` and `experiment-repository.ts` (with `notApplied` in `sql.ts` and the two change types in `model.ts`), the matching edits of the FIX-INT-001 repository suites (persistence probes minted through `testChange`) and one new suite `state-save.integration.test.ts`, the domain README, `turbo.json` (this plan as a test input), one dated amendment note in `docs/04-domains/12-intelligence.md`, one lead item and a status line in the Wave 9 register, the requirement status line, this plan. **No migration** (D-12), no contract, no manifest change, no route, no event, no job, no `apps/**`, no `docs/progress/**`.

## 1. Check before building (facts read on the branch)

| Step | Finding |
| --- | --- |
| Dependency | FIX-INT-001 (merged into this branch): `event_projections.state` and `experiments.state` are named CHECKs over the four section 5 states each; both roots carry `version`; `saveProjectionState` and `saveExperimentState` wrote any state they were given under compare-and-set ("which moves are legal is FIX-INT-003's", D-1); entering `REBUILDING` clears the watermark and derived rows are deletable only while `REBUILDING` (D-5); `RUNNING` is refused by `experiments_running_gated_check` and an assignment needs `RUNNING` (D-4, D-10). Hand-offs to this row: the `Projection` and `Experiment` edges, the deterministic assignment rule (G-INT-001-2) |
| Specification section 5 | `Projection`: `PENDING -> CURRENT` and a second line `-> STALE -> REBUILDING -> CURRENT` indented to column 8, right after `PENDING` (columns 0 to 6): by its column it branches from `PENDING`, by its syntax it continues from `CURRENT`: the source of `STALE` is ambiguous (A-1). `Experiment`: `DRAFT -> RUNNING -> PAUSED -> COMPLETED`, all sure. `Forecast`: `GENERATED -> ACTIVE -> SUPERSEDED` (not built, OD-W9-16 A) |
| Sections 6, 13, 17 | Six invariants; concurrency-sensitive transitions use a version check or compare-and-set; "Use stable machine-readable error codes. Provider/network ambiguity never becomes assumed success" |
| Requirement | Reads the projection drawing as `PENDING -> CURRENT, CURRENT -> STALE -> REBUILDING -> CURRENT`; "A stale projection is marked `STALE`, never silently served as current"; "No rule holds a threshold, target or band"; AC-3 "the same variant for the same subject and version across processes (tested)" |
| Register | OD-W9-11 A placeholder: "No experiment can reach `RUNNING`"; G-INT-001-2 placeholder: "FIX-INT-003's pure rule takes the variant list as its input" |
| Precedents | FIX-GROW-003 (local branch `worktree-agent-a7f29dcafa07858cb`, with its review record: approvals tied to validated content, no invented resume edges, expected-state compare in saves, fail-closed inputs not terminal states), FIX-ECO-003 and FIX-ENG-003 (minted changes): tables in `transitions.ts`, pure operations returning `{ change, transition }`, minted changes checked by the repositories, `machines.test.ts` parsing section 5 and driving every (state, operation) pair through the real operation, `plan-table.test.ts`, `sources.test.ts`, a `state-save.integration.test.ts`, no migration |
| Claude prompt | None for Wave 9; the requirement, the specification, the register and the precedents are the inputs |

Nothing stops the work. No ADR is needed: no technology, vendor, boundary or deployable changes; the one specification reading is a dated amendment under the standing delegation (D-3).

## 2. Specification section 24 decision list

| Item | For FIX-INT-003 |
| --- | --- |
| aggregate | `EventProjection` and `Experiment` (FIX-INT-001 D-1); `MetricValue`, `AnalyticsFact` and `ModelEvaluation` for the invariant rules |
| command/query | None. Pure operations the FIX-INT-002 commands and FIX-INT-004 consumers and jobs call |
| state transition | Section 3: four projection rows, three experiment rows |
| invariants | Section 4 (D-7 to D-10): 1 to 6 as pure rules or structural scans |
| authorization | None (no route) |
| policy | None evaluated. The variant list and split (G-INT-001-2) and the source head are inputs; absent, each fails closed |
| persistence owner | `intelligence`; no migration (D-12) |
| sync dependencies | None called |
| published events | None (FIX-INT-004); each operation returns a transition record |
| consumed events | None |
| idempotency | The FIX-INT-001 keys; a move saved twice from one read is a `VERSION_CONFLICT`, from a row moved under the same version `INTELLIGENCE_WRITE_CONFLICT` |
| audit | None written; records carry closed values and Intelligence ids only |
| failure behavior | Stable refusals (D-11); an unknown source head never completes a build; no variant list is no assignment |
| tests | Section 5 |

## 3. Transition tables

The code tables are `domains/intelligence/src/domain/state-machines/transitions.ts`; `plan-table.test.ts` reads these rows and the code and fails when they differ. `machines.test.ts` parses specification section 5 and the dated amendment and holds each table's (from, to) pairs **equal** to the drawing's unambiguous arrows plus the amendment's, with the ambiguous projection branch resolved explicitly. A pair not listed is refused with `INTELLIGENCE_INVALID_STATE_TRANSITION`.

### Projection

| From | Operation | To | Source |
| --- | --- | --- | --- |
| `PENDING` | `completeBuild` | `CURRENT` | Section 5 first line; complete only at the source head (invariant 6, D-8) |
| `STALE` | `startRebuild` | `REBUILDING` | Section 5 second line (sure); the save clears the watermark (FIX-INT-001 D-5) |
| `REBUILDING` | `completeRebuild` | `CURRENT` | Section 5 second line (sure); complete only at the source head (invariant 6, D-8) |
| `CURRENT` | `markStale` | `STALE` | Amendment 2026-12-01 resolves A-1 by the syntax reading, the requirement's own (D-3) |

`PENDING` is initial. No state is terminal: a current projection may go stale and be rebuilt any number of times. Only `CURRENT` is served as current (D-7).

### Experiment

| From | Operation | To | Source |
| --- | --- | --- | --- |
| `DRAFT` | `startExperiment` | `RUNNING` | Section 5 chain; refused for every experiment while OD-W9-11 A stands (D-5) |
| `RUNNING` | `pauseExperiment` | `PAUSED` | Section 5 chain |
| `PAUSED` | `completeExperiment` | `COMPLETED` | Section 5 chain |

`DRAFT` is initial, `COMPLETED` terminal. No resume, no completion from `RUNNING`, no ending a draft (D-4; lead item G-INT-003-1). The `Forecast` machine is not built (D-6).

## 4. Decision list

Each decision stays inside the delegated boundary. The lead may overturn any of them.

| ID | Decision | Adopted | Rejected alternative | Permits |
| --- | --- | --- | --- | --- |
| D-1 | Shape | The FIX-GROW-003 shape: pure functions of the loaded aggregate and explicit inputs, each returning the minted change (`id`, `expectedVersion`, `expectedState`, `state`) and one frozen `TransitionRecord` (aggregate, operation, id, the version read, from, to), or throwing having written nothing. The table is checked first, so an illegal pair is always the transition refusal. No clock, no database, no environment, no randomness, no import beyond `@fixora/platform-errors` and own modules (the assignment rule: `node:crypto` only) (`sources.test.ts`) | Methods on aggregate classes | FIX-INT-002 and FIX-INT-004 load, call, save, audit, in one transaction |
| D-2 | No status written except through an operation (section 5: "Controllers MUST NOT set status fields directly") | **Minted changes** (FIX-ENG-003 D-2, FIX-ECO-003 D-2, FIX-GROW-003 D-2): every change is frozen and registered in a module-private `WeakSet`; `saveProjectionState` and `saveExperimentState` refuse any other with a `TypeError` before any statement. **Both saves compare the version and the state read** (`AND state = $n`; the FIX-GROW-003 review m-2 lesson from the start): a row moved under the same version is `INTELLIGENCE_WRITE_CONFLICT`. `sources.test.ts`: only the two operation modules import `mintChange`, the repositories take only `isMintedChange`, only tests reach `minted.test-support.ts`, no non-test source outside `transitions.ts` names a target state, and no SQL but the two saves writes a `state` column. The FIX-INT-001 suites mint their persistence probes through `testChange`. Every Intelligence state setter of a section 5 machine is routed now | A legal-edge trigger duplicating the table in SQL (FIX-ENG-003 D-12; it would need a migration) | FIX-INT-002 and FIX-INT-004 can persist only what a rule returned |
| D-3 | A-1, the `Projection` edges | The drawing's three sure arrows plus, by amendment, **`CURRENT -> STALE`** only: the syntax reading of the indented line, which is the requirement's own reading ("`CURRENT -> STALE -> REBUILDING -> CURRENT`"). `spec-states.test-support.ts` reports the branch ambiguous (`PENDING` or `CURRENT`), never guessed, and the test holds that the amendment picks `CURRENT` only. **`PENDING -> STALE` is not admitted** (fail-closed: a projection never built has served nothing that could go stale, and the column reading alone would leave a current projection no way to become stale, against the requirement's rule). No `REBUILDING -> STALE` (a failed rebuild stays `REBUILDING`, not served, and is retried: nothing in any source draws a way back), no `PENDING -> REBUILDING` | The column reading (`PENDING -> STALE` only); both readings at once | FIX-INT-004's consumers and rebuild job |
| D-4 | The `Experiment` edges | The chain as drawn, nothing added (the FIX-GROW-003 review M-2 lesson: no invented resume edge). A pause is final and leads only to `COMPLETED`; a running experiment completes only through a pause; a draft stays a draft. Whether any of these is wanted is lead item G-INT-003-1; moot while OD-W9-11 A stands | `PAUSED -> RUNNING`, `RUNNING -> COMPLETED`, `DRAFT -> COMPLETED` | The first founder-approved experiment |
| D-5 | OD-W9-11 A in the pure rule | `startExperiment` checks the table, then `assertMayRun()` refuses **unconditionally** with `INTELLIGENCE_EXPERIMENT_GATED`, the code the schema's `experiments_running_gated_check` already gives (FIX-INT-001 D-16): every experiment assigns Customer & Identity users, that is real people, so "any experiment on real people" is every experiment. The row stays in the table (the edge is drawn); the machine test expects the gate's refusal for it and the transition refusal everywhere else. A founder-approved live experiment changes `assertMayRun` and drops the CHECK by expand migration together | An approval input the rule accepts (an invented mechanism and a path to `RUNNING` the founder has not opened); removing the row (the drawing has it) | The first approved experiment |
| D-6 | `Forecast` (OD-W9-16 A) | Not built: no table (FIX-INT-001 D-3), no state, no operation. `machines.test.ts` holds that the drawing exists and that no machine or state of it is built | Building the machine without tables | A later decision |
| D-7 | "A stale projection is marked `STALE`, never served as current" | `markStale` (`CURRENT -> STALE`) marks it; `servedAsCurrent(projection)` returns the projection only in `CURRENT` and otherwise refuses `INTELLIGENCE_PROJECTION_NOT_CURRENT` with `details.state`, so a reader can show "stale" or "not ready" but never present it as current. Which conditions make a projection stale (a definition changed, a gap) is FIX-INT-004's, so `markStale` takes no reason input (no invented vocabulary) | A reason code list now | FIX-INT-002 queries call `servedAsCurrent`; FIX-INT-004 calls `markStale` |
| D-8 | Invariant 6, "replaces only when complete" | `completeBuild` and `completeRebuild` take a `SourceHead`, the caller's account of the newest canonical event the projection must have applied, read from the source in the transaction of the move: `{ kind: 'EMPTY' }` or `{ kind: 'AT', eventId, occurredAt }` with exactly those keys. **Complete** means the watermark is exactly that event at that instant (or both empty); anything else is `INTELLIGENCE_PROJECTION_INCOMPLETE` with `WATERMARK_NOT_AT_HEAD`, and an absent, partial or malformed head is `SOURCE_HEAD_UNKNOWN` (section 17: ambiguity never becomes success). Since entering `REBUILDING` clears the watermark, a rebuild is complete only after it re-applied up to the head; until then the projection is `REBUILDING`, not served, and its old content is not replaced. The same rule applies to the first build (a half-built projection is not served as current either) | A caller-supplied `complete: true` flag; a count of applied events (a number with no source) | FIX-INT-004's rebuild job and consumers |
| D-9 | Invariant 4, the deterministic assignment (G-INT-001-2) | `variantFor(experimentKey, experimentVersion, subjectUserId, variants)` in `assignment.ts`, self-contained (`node:crypto` only): the variants are ordered by code; the bucket is SHA-256 of the JSON array `[experimentKey, experimentVersion, subjectUserId]` as an unsigned integer modulo the sum of the weights; the variant is the first whose running total exceeds the bucket. The **variant list and split are an input** (no list or split is stored, G-INT-001-2; none is invented): `assignmentFor(experiment, subject, variants)` refuses `INTELLIGENCE_EXPERIMENT_VARIANTS_UNDECIDED` (`ABSENT`, or `MALFORMED` for an empty list, a duplicate or lower-case code, a weight that is not a whole number from 1, an extra key, an unsafe total) and `INTELLIGENCE_EXPERIMENT_NOT_RUNNING` unless the experiment is `RUNNING` (so nobody under OD-W9-11 A). The experiment key and version, not the row id, enter the hash, so the same assignment holds in every environment. Determinism per version holds while that version's list is fixed: recording the list per version is G-INT-001-2's (section 7) | A stored default split (50/50); a random draw recorded once (idempotent but not deterministic); hashing the row id | FIX-INT-002 `AssignSubject` (with the stored list, once G-INT-001-2 is answered) |
| D-10 | Invariants 1, 2, 3, 5 | **1** (structural): no source imports another domain, a queue, a job runner or a transport, names a table outside `intelligence` or calls a network, socket or child process; the public contract exports no callable; every machine names an Intelligence aggregate and the outputs carry Intelligence ids only (`invariants.test.ts`, beside FIX-INT-001's `boundary.test.ts`). **2**: `derivedFact(input)` refuses a fact without its source event id, type or instant with `INTELLIGENCE_SOURCE_EVENT_MISSING` (`details.field`); `metricValueFor` refuses a value that counted anything (a numerator **or denominator** above zero) without at least one source event, stricter than the schema for a ratio (FIX-INT-001 review m-1 checks the numerator only). **3**: `metricValueFor(definition, computedWith, input)` returns the value naming the loaded definition by id only when `computedWith` names exactly that metric key and version (`INTELLIGENCE_DEFINITION_VERSION_NOT_NAMED`: `MISSING`, `OTHER_VERSION`) and the shape is the version's kind (`KIND_MISMATCH`). **5**: `stageRecordFor(evaluation, stage, value)` refuses `INTELLIGENCE_STAGES_MERGED` for a write that carries another stage (or more than one) and for a stage naming the source event of the prediction or of another stage; write-once and the order after the prediction stay the schema's (FIX-INT-001 D-11, review m-2) | Wiring the rules into the FIX-INT-001 repositories now (changes their `TypeError` contract; FIX-INT-004 calls the rules before the repository) | FIX-INT-004's consumers |
| D-11 | Errors | Seven codes, owner `FIX-INT-003`, list `INTELLIGENCE_RULE_ERRORS`: `INTELLIGENCE_INVALID_STATE_TRANSITION` (409; aggregate, from, operation), `INTELLIGENCE_PROJECTION_NOT_CURRENT` (409; state), `INTELLIGENCE_PROJECTION_INCOMPLETE` (409; reason), `INTELLIGENCE_SOURCE_EVENT_MISSING` (422 VALIDATION; field), `INTELLIGENCE_DEFINITION_VERSION_NOT_NAMED` (422 VALIDATION; reason), `INTELLIGENCE_EXPERIMENT_VARIANTS_UNDECIDED` (422 POLICY; reason), `INTELLIGENCE_STAGES_MERGED` (422 VALIDATION; stage). Reused: `INTELLIGENCE_EXPERIMENT_GATED`, `INTELLIGENCE_EXPERIMENT_NOT_RUNNING`, `INTELLIGENCE_WRITE_CONFLICT`. Fixed messages; closed `details`, never an id. A malformed argument is a `TypeError` | | FIX-INT-002 lists them in the API contract |
| D-12 | No migration; no number | The schema already holds the state sets, the versions, the gate, the watermark and the stage shape; every rule is enforceable in code (D-2). The definitions hold states and operations only (`machines.test.ts` finds no number), and no rule source holds a numeric literal but 0 and 1 (`sources.test.ts`, with plants; anchored pattern literals excepted). The variant weights are inputs | A `0107` legal-edge trigger | |

## 5. Acceptance criteria mapped to tests

All under `domains/intelligence/src`.

| Criterion | Test |
| --- | --- |
| AC-1 Every transition in scope has an explicit operation and a test; illegal transitions are refused with stable codes | `domain/state-machines/machines.test.ts` (tables equal section 5 + amendment; 16 projection and 12 experiment (state, operation) pairs through the real operations; every (from, to) pair; terminal and initial states; no number in a definition; the Forecast drawing not built); `plan-table.test.ts`; `projection-operations.test.ts`, `experiment-operations.test.ts` (each edge's evidence and refusals) |
| AC-2 Each invariant has a test that fails when the rule is broken by hand | `invariants.test.ts` (one block per invariant 1 to 6), `projection-operations.test.ts` (6), `experiment-operations.test.ts` and `assignment.test.ts` (4), `state-save.integration.test.ts` (D-2 and 6 in PostgreSQL); section 8 |
| AC-3 Deterministic assignment returns the same variant for the same subject and version across processes (tested) | `assignment.test.ts` "AC-3": 200 subjects, two experiments, computed here and in a fresh Node process loading the same `assignment.ts`; pinned vectors checked independently with Python `hashlib`; order independence; another version reassigns |
| Business rule: a stale projection is never served as current | `projection-operations.test.ts` "a stale projection is marked STALE, never served as current"; `state-save.integration.test.ts` (the whole machine in PostgreSQL) |
| OD-W9-11 A: `RUNNING` refused for any experiment on real people | `experiment-operations.test.ts`, `machines.test.ts` (the gated row), `state-save.integration.test.ts` (no operation yields a `RUNNING` change; a hand-minted one is refused by the schema) |
| No status written directly | `sources.test.ts`; `state-save.integration.test.ts` (forged and copied changes refused before any statement; two moves from one read: `VERSION_CONFLICT`; a row moved under the same version: `INTELLIGENCE_WRITE_CONFLICT`) |
| No route, event or job | No file under `apps/**`, `contracts/**` or `domains/intelligence/src/contracts/**` changes; `public.contract.test.ts` (FIX-INT-001) still holds the runtime exports to the vocabularies and the events entry empty |

## 6. Open decisions

| Id | State | Fails closed meanwhile |
| --- | --- | --- |
| OD-W9-11 A (adopted) | No live experiment | Applied: `startExperiment` always refuses `INTELLIGENCE_EXPERIMENT_GATED` (D-5); the schema CHECK stays |
| OD-W9-16 A (adopted) | Forecasts not built | Applied (D-6) |
| G-INT-001-2 (lead item, carried) | Where the variant list and split are stored | Input to `assignmentFor`; absent is `INTELLIGENCE_EXPERIMENT_VARIANTS_UNDECIDED`; no default (D-9). Status line added to the register |
| **G-INT-003-1 (new, lead item)** | How an experiment ends other than by pause: resume, completion from `RUNNING`, closing a draft; and for projections, no way out of `PENDING` except `completeBuild` (review m-3) | The chains as drawn (D-3, D-4) |
| Amendment (D-3, **for the lead to ratify**) | The proposed reading of section 5 (`CURRENT -> STALE`) | Applied as drafted; a different ruling changes the table and the amendment together (the machine tests hold them equal) |

Registered in `docs/execution/wave-9/founder-decisions-needed.md` section 2 (d). Nothing is invented: no threshold, target, band, split or reason vocabulary.

## 7. Hand-offs

- **FIX-INT-002:** queries that return a projection's content call `servedAsCurrent` and show a non-current projection as such (D-7); commands load, call these operations, save the minted change under the version and state read, and audit the transition record; `AssignSubject` (once G-INT-001-2 and an approved experiment exist) calls `assignmentFor` with the stored list and saves through the idempotent `assignSubject`.
- **FIX-INT-004:** consumers call `derivedFact` and `metricValueFor` before the repository and `stageRecordFor` before `recordStage`; the staleness conditions call `markStale`; the rebuild job calls `startRebuild`, **clears the facts and metric values in the transaction of the move or before completing** (the replacement is complete only then: `completeRebuild` checks the watermark, not the derived rows), re-applies up to the source head and calls `completeRebuild` with the head read in the completing transaction. **The watermark moves only in source order and only after every event up to it is applied** (the consumer advances it per applied event, never ahead of a gap), since D-8's completeness check reads the watermark alone; and **the old derived rows must be cleared before `completeRebuild`** (review m-2).
- **G-INT-001-2 (whoever answers it):** the variant list is fixed per experiment version (a changed list or split is a new experiment version), or a subject's variant could change within one version.
- **The lead:** ratify the amendment (D-3) and answer G-INT-003-1.

## 8. Break-by-hand record

Each rule broken once by a scripted one-edit mutation (`int3-break.py` in the builder scratchpad: the file is copied to the scratch directory, edited, the named test file run with the vitest JSON reporter, and restored from the copy). A case counts only when the JSON report shows a failed test **in the named file**; a suite failing in setup counts as no catch. The PostgreSQL cases run in a scratch copy of the worktree whose two provisional migrations are renumbered there only (see section 9). Before and after the run the hash of the working-tree diff was identical (the tree was restored).

**33 of 33 caught** (B33 added at the review round). Working-tree diff and status hashed before and after the run: identical (`0d4dbe42...` and `4970ab80...`).

| # | Rule | Mutation | Test that failed |
| --- | --- | --- | --- |
| B1 | Table equals the amended specification | `CURRENT -> STALE` row dropped | `machines.test.ts` |
| B2 | A-1: no `PENDING -> STALE` | a `PENDING -> STALE` row added | `machines.test.ts` |
| B3 | D-4: no resume | a `PAUSED -> RUNNING` row added | `machines.test.ts` |
| B4 | The amendment drives the table | `CURRENT -> STALE` removed from the amendment text | `machines.test.ts` |
| B5 | D-12: a definition holds no number | a count added to the experiment definition | `machines.test.ts` |
| B6 | Invariant 6: a rebuild completes only at the head | the completeness check removed from `completeRebuild` | `projection-operations.test.ts` |
| B7 | Invariant 6: the first build completes only at the head | the completeness check removed from `completeBuild` | `projection-operations.test.ts` |
| B8 | Section 17: an unknown head never completes | the head shape check reduced to `head === undefined` | `projection-operations.test.ts` |
| B9 | Invariant 6: the head instant is compared | the instant comparison made always true | `projection-operations.test.ts` |
| B10 | D-7: only `CURRENT` is served as current | the served check refuses only `PENDING` | `projection-operations.test.ts` |
| B11 | OD-W9-11 A: `RUNNING` refused | the gate's `throw` removed | `experiment-operations.test.ts` |
| B12 | Assignment only while `RUNNING` | the state check made unreachable | `experiment-operations.test.ts` |
| B13 | G-INT-001-2: no default split | a default one-variant list when none is passed | `experiment-operations.test.ts` |
| B14 | Invariant 4: no clock in the hash (AC-3) | `performance.now()` added to the hashed input | `assignment.test.ts` (four tests, the cross-process one included) |
| B15 | Invariant 4: the listed order does not matter | the sort by code removed | `assignment.test.ts` |
| B16 | Invariant 4: the experiment version is an input | the version dropped from the hashed input | `assignment.test.ts` |
| B17 | Invariant 2: a fact names its source event | the source event id check removed | `invariants.test.ts` |
| B18 | Invariant 2: a ratio denominator counts events | sources required for a non-zero numerator only | `invariants.test.ts` |
| B19 | Invariant 3: the version computed with is the one named | the version comparison made unreachable | `invariants.test.ts` |
| B20 | Invariant 3: the value has the version's kind | the kind check removed | `invariants.test.ts` |
| B21 | Invariant 5: no stage shares another's event | the shared-event check removed | `invariants.test.ts` |
| B22 | Invariant 5: one write carries one stage | only a `prediction` key refused | `invariants.test.ts` |
| B23 | Invariant 1: no transport | a `fetch(` planted in `invariant-rules.ts` | `invariants.test.ts` |
| B24 | Invariant 1: no other domain imported | a type-only import of `@fixora/domain-growth` planted in `invariant-rules.ts` (erased at run time, so only the scan sees it; the first attempt, a side-effect import, failed the suite at load and counted as no catch) | `invariants.test.ts` |
| B25 | D-2: minted projection change only | `isMintedChange(change) \|\| true` | `state-save.integration.test.ts` (PostgreSQL) |
| B26 | D-2: minted experiment change only | the same | `state-save.integration.test.ts` (PostgreSQL) |
| B27 | D-2: the projection save compares the state read | `AND state = $5` removed | `state-save.integration.test.ts` (PostgreSQL) |
| B28 | D-2: the experiment save compares the state read | `AND state = $4` removed | `state-save.integration.test.ts` (PostgreSQL) |
| B29 | D-2: no state literal outside the tables | `{ state: 'RUNNING' }` planted in a repository | `sources.test.ts` |
| B30 | D-2: repositories never mint | `mintChange` imported by the projection repository | `sources.test.ts` |
| B31 | D-12: no number in a rule | a minimum group size constant planted in a rule | `sources.test.ts` |
| B32 | The plan table equals the code | a plan row's target changed | `plan-table.test.ts` |
| B33 | m-1: the head event id is compared, not only its instant | the event id comparison made always true | `projection-operations.test.ts` |

Not broken by hand: the parser's own plant tests and the error-list test (each asserts a fixed list); the scanners' plant tests.

## 9. Validation (real numbers)

Run on 2026-12-01 in the builder worktree, Node 24.21.0, PostgreSQL 16 (database `fixora_test_int`, recreated for this run; Redis db 10 unused).

**Migration numbering (read this first).** `main` now carries `0105_identity-operations-manual-action-permissions.sql`, `0106_risk-fraud-signals.sql` and `0107_identity-fraud-signal-permission.sql`, so the two provisional migrations this branch inherits (`0105_growth-foundation.sql`, `0106_intelligence-foundation.sql`) collide and `pnpm run db:validate` reports `MIGRATION_VERSION_DUPLICATE` twice on the branch. This change adds no migration and renumbers nothing (task instruction). The PostgreSQL suites and break cases were therefore run in a scratch copy of the worktree in which the two files were renamed `0108_` and `0109_` (there only; `db:validate` there: OK, 109 migrations). The lead's renumbering at merge clears the branch finding. **At merge (2026-12-01):** the lead re-applied this requirement's two commits onto `main` after pull request #570 merged FIX-INT-001 (`0108_growth-foundation.sql` and `0124_intelligence-foundation.sql`); `db:validate` passes on that numbering and the intelligence suites pass on the real numbering (unit and contract 18 of 18 tasks, integration 49).

| Gate | Result |
| --- | --- |
| `domains/intelligence` lint, typecheck, build | clean |
| `domains/intelligence` unit (`pnpm test`) | 17 files, 172 tests passed (FIX-INT-001: 9 files, 62 tests) |
| `domains/intelligence` contract (`pnpm test:contract`) | 1 file, 4 tests passed |
| `domains/intelligence` integration (`DATABASE_URL=.../fixora_test_int`, scratch copy, migrations renumbered there) | 6 files, 49 tests passed (FIX-INT-001: 5 files, 44; the new `state-save.integration.test.ts`: 5) |
| `pnpm format:check` | all files pass |
| `pnpm test:architecture` | 42 of 42 tasks; 36 tests passed |
| `pnpm run workspace:validate` | OK (34 rules, 60 packages) |
| `node scripts/engineering-control/check-planning-docs.mjs` | OK (239 files) |
| `pnpm run events:validate` | OK, 184 catalogued event types, 135 registered contracts (unchanged) |
| `pnpm run contracts:validate` | OK, 311 operations, baseline compared (unchanged) |
| `node --test scripts/*.test.mjs` (`turbo.json` changed) | 304 tests: 301 passed, 2 failed (see the note below) |
| `pnpm run db:validate` | branch: 2 `MIGRATION_VERSION_DUPLICATE` findings, both the inherited provisional numbers above (not this change); scratch copy with them renumbered: OK |
| Break-by-hand | 32 of 32 (section 8); tree restored (diff and status hashes identical before and after) |
| Migrations gate, retention, worker pin | not run: no migration, no retention class, no worker change (D-12) |

Note on `node --test scripts/*.test.mjs`: 304 tests, 301 passed, 2 failed (and 1 parent suite): both are the progress-report reconciliation (`PROGRESS_*_MISMATCH`, `PROGRESS_LEDGER_EVIDENCE_MISSING`). The merged FIX-INT-001 branch carries FIX-GROW-001 as DONE and FIX-INT-001 as IN PROGRESS while `main`'s progress report (kept at the merge) does not list them, and this requirement is IN PROGRESS. A builder does not edit `docs/progress/**`; the lead's `node scripts/reconcile.mjs --sync` in the pull request clears it.

## 10. Review record (tier STANDARD)

Independent review on 2026-12-01: approved, no blocker, no major, four minors, all applied in one review-round commit (no migration, route, event or job; `main` not merged; nothing renumbered):

| Finding | Ruling | Applied |
| --- | --- | --- |
| m-1 No case for a watermark at the head's instant but on another event | Add the case, break by hand | `projection-operations.test.ts` (invariant 6 block); B33 |
| m-2 The completeness check relies on watermark order and on the old rows being cleared, unstated | State both in the amendment and the FIX-INT-004 hand-off | `12-intelligence.md` amendment (completion bullet); section 7 |
| m-3 G-INT-003-1 silent on `PENDING` | Add "no way out of `PENDING` except `completeBuild`" | Register G-INT-003-1; section 6 |
| m-4 The (from, to) test compared `isLegalMove` with the same table it reads (tautological) | Replace with an independent check | `machines.test.ts`: every pair is legal exactly when the parsed, amended specification draws it |

Gates after the round: intelligence unit 17 files, 172 tests passed (m-1 is a new assertion in an existing test); integration (scratch copy, migrations renumbered there only) 6 files, 49 tests passed; `pnpm format:check` pass; planning docs OK; B33 caught (1 of 1).
