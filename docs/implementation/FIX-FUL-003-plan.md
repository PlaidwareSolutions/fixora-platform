# FIX-FUL-003 - Implementation Record

**Requirement:** `docs/requirements/wave-4/FIX-FUL-003.md`. Review tier HIGH: it enforces the exclusivity and eligibility invariants and decides state moves the specification leaves open.
**Branch:** `req/FIX-FUL-003-state-machine`, worktree `/Users/nawaz/projects/fixora-ful3`, from `main` at `b88023ef` (FIX-FUL-001 merged). Not pushed; no pull request yet.
**Decisions that bind (not reopened):** ADR-0010 to ADR-0012; FD-14 statement 8. Every OD-W4-02 to 12 is open; each fail-closed placeholder is in section 4.
**Edits:** `domains/marketplace-fulfillment/**` (the rules, their tests, two flipped FIX-FUL-001 tests), this plan. **No migration** (D-14), no contract, no manifest, no route, no event, no `apps/**`.

## 1. Check before building

| Step          | Finding                                                                                                                                                                                                                                                           |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dependency    | FIX-FUL-001 is DONE on `main` (`b88023ef`): the nine tables, the vocabularies pinned to specification section 5 by a parsing test, the repositories, migration `0041`                                                                                             |
| Precedent     | FIX-SUP-003 (`docs/implementation/FIX-SUP-003-plan.md`): transition tables in one file, pure operations returning `{ state, transition }`, guards taking their inputs, a plan-table test, break-by-hand                                                           |
| Hand-offs     | FIX-FUL-001 plan section 7 item 8: withdrawn-admission behaviour (two characterization tests to flip), assignment needs an ACCEPTED offer (review n-1), the open-offer side effect, how an assignment ends, reschedule row model. Answered in sections 4, 5 and 7 |
| Specification | Section 5 draws three machines and gives no entering operation for `WITHDRAWN`, `UNFULFILLED`, `CONFIRMED`, `CANCELLED` (request) (ambiguity A-2, the Amendment block, and gap A-6 found here). Section 6 invariants 1 to 6                                       |
| Scope         | Pure rules only: no command (FUL-002), no event or outbox row (FUL-004), no authorization (FUL-005), no migration                                                                                                                                                 |

Nothing stops the work.

## 2. Primary flow mapped to work

| Flow step           | Work                                                                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 plan              | This record                                                                                                                                                                                                  |
| 2 machines          | `domain/state-machines/transitions.ts` (tables) and the operations of `service-request-`, `job-offer-`, `assignment-` and `appointment-operations.ts`: pure functions, one explicit operation per transition |
| 3 invariants 1 to 6 | `eligibility.ts` (1, 4, 6), `assignment-operations.ts` (2), `job-offer-operations.ts` (3), the schema of FIX-FUL-001 (5, unchanged)                                                                          |
| 4 refusal codes     | `errors/fulfillment-rule-errors.ts`: twelve stable codes (D-12)                                                                                                                                              |

## 3. Transition tables

The code table is `transitions.ts`; `plan-table.test.ts` reads these rows and the code and fails when they differ. A pair not listed is refused with `FULFILLMENT_INVALID_STATE_TRANSITION`.

### ServiceRequest

| From              | Operation                  | To                |
| ----------------- | -------------------------- | ----------------- |
| `CREATED`         | `startMatching`            | `MATCHING`        |
| `MATCHING`        | `beginOffering`            | `OFFERING`        |
| `OFFERING`        | `assignRequest`            | `ASSIGNED`        |
| `MANUAL_DISPATCH` | `assignRequest`            | `ASSIGNED`        |
| `ASSIGNED`        | `scheduleRequest`          | `SCHEDULED`       |
| `MATCHING`        | `escalateToManualDispatch` | `MANUAL_DISPATCH` |
| `OFFERING`        | `escalateToManualDispatch` | `MANUAL_DISPATCH` |
| `CREATED`         | `cancelRequest`            | `CANCELLED`       |
| `MATCHING`        | `cancelRequest`            | `CANCELLED`       |
| `OFFERING`        | `cancelRequest`            | `CANCELLED`       |
| `MANUAL_DISPATCH` | `cancelRequest`            | `CANCELLED`       |
| `ASSIGNED`        | `cancelRequest`            | `CANCELLED`       |
| `SCHEDULED`       | `cancelRequest`            | `CANCELLED`       |
| `MATCHING`        | `markUnfulfilled`          | `UNFULFILLED`     |
| `OFFERING`        | `markUnfulfilled`          | `UNFULFILLED`     |
| `MANUAL_DISPATCH` | `markUnfulfilled`          | `UNFULFILLED`     |

`assignRequest` and `scheduleRequest` are not exported operations: they run only inside `assignTechnician`, `dispatchTechnicianManually` and `scheduleAppointment`, after those check what the move depends on (`sources.test.ts` holds this).

### JobOffer

| From      | Operation       | To          |
| --------- | --------------- | ----------- |
| `CREATED` | `sendOffer`     | `OFFERED`   |
| `OFFERED` | `acceptOffer`   | `ACCEPTED`  |
| `OFFERED` | `declineOffer`  | `DECLINED`  |
| `OFFERED` | `expireOffer`   | `EXPIRED`   |
| `CREATED` | `withdrawOffer` | `WITHDRAWN` |
| `OFFERED` | `withdrawOffer` | `WITHDRAWN` |

### Appointment

| From          | Operation               | To            |
| ------------- | ----------------------- | ------------- |
| `UNSCHEDULED` | `scheduleAppointment`   | `SCHEDULED`   |
| `SCHEDULED`   | `confirmAppointment`    | `CONFIRMED`   |
| `CONFIRMED`   | `markTechnicianEnRoute` | `EN_ROUTE`    |
| `EN_ROUTE`    | `markTechnicianArrived` | `ARRIVED`     |
| `SCHEDULED`   | `rescheduleAppointment` | `RESCHEDULED` |
| `CONFIRMED`   | `rescheduleAppointment` | `RESCHEDULED` |
| `UNSCHEDULED` | `cancelAppointment`     | `CANCELLED`   |
| `SCHEDULED`   | `cancelAppointment`     | `CANCELLED`   |
| `CONFIRMED`   | `cancelAppointment`     | `CANCELLED`   |
| `SCHEDULED`   | `markNoShow`            | `NO_SHOW`     |
| `CONFIRMED`   | `markNoShow`            | `NO_SHOW`     |
| `EN_ROUTE`    | `markNoShow`            | `NO_SHOW`     |
| `ARRIVED`     | `markNoShow`            | `NO_SHOW`     |

### Assignment

An assignment has no status column (FIX-FUL-001 D-10); its two phases are derived from `ended_at`.

| From     | Operation       | To      |
| -------- | --------------- | ------- |
| `ACTIVE` | `endAssignment` | `ENDED` |

## 4. Decision list

Each decision stays inside the delegated boundary. The lead may overturn any of them; each is an expand-only change (a table row or a rule), and none needs a migration.

| ID   | Decision                                        | Adopted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Alternatives                                                                                                                                                                  | Permits                                                                                                       |
| ---- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| D-1  | Shape                                           | Pure functions of the loaded aggregate and explicit inputs. Each returns the change to save under the version it read (the compare-and-set of FUL-001 D-16) plus a `TransitionRecord` (aggregate, operation, id, version read, from, to: closed values and ids only), or throws having written nothing. No clock (`now` is an input), no database, no third-party import (`sources.test.ts`)                                                                                                                                                                                                                                                                                                       | Methods on aggregate classes; operations that save                                                                                                                            | FUL-002 loads, calls, saves in one transaction                                                                |
| D-2  | Where a rule lives                              | The domain rule layer, **not** the schema, for withdrawn-admission, eligibility, accepted-offer and open-offer rules (section 7). They depend on the request state and a fresh eligibility finding, which no constraint sees, and the repositories are domain-private so the rules are the only writer. The schema keeps the integrity it has (admission binding, one active assignment, one open offer, immutable identities)                                                                                                                                                                                                                                                                     | A trigger refusing an insert under a withdrawn admission (covers one precondition of five, splits the rule across two places, spends a migration number in a contested range) | A later requirement may add a backstop trigger as an expand migration                                         |
| D-3  | `ServiceRequest` table                          | The chain of the specification. `MANUAL_DISPATCH` is reachable from `MATCHING` and `OFFERING` only (section 17: automation could not match safely), and assigns from there (invariant 6). `CANCELLED` is reachable from every non-terminal state; `UNFULFILLED` only from the three states with no assignment. No state returns to an earlier one                                                                                                                                                                                                                                                                                                                                                  | `OFFERING -> MATCHING` for retry; `UNFULFILLED` from `ASSIGNED`                                                                                                               | A retry or re-assignment path is a row with its source (gap A-7)                                              |
| D-4  | `JobOffer` table                                | `CREATED -> OFFERED -> ACCEPTED, DECLINED, EXPIRED, WITHDRAWN`. `WITHDRAWN` is also reachable from `CREATED`, because the open-offer index counts `CREATED` and a `CREATED` offer left under a withdrawn admission would block the re-admission. `ACCEPTED` is final: an accepted offer is never withdrawn                                                                                                                                                                                                                                                                                                                                                                                         | `WITHDRAWN` only from `OFFERED`                                                                                                                                               |                                                                                                               |
| D-5  | `Appointment` table                             | The chain of the specification; `EN_ROUTE` only from `CONFIRMED` (no `SCHEDULED -> EN_ROUTE` shortcut: gap A-6). `RESCHEDULED`, `CANCELLED`, `NO_SHOW` are terminal. `CANCELLED` is not offered once the technician is on the way (consequences are OD-W4-10). `NO_SHOW` is allowed from the four live states after the window has started, and records no fault                                                                                                                                                                                                                                                                                                                                   | `NO_SHOW` only from `CONFIRMED`                                                                                                                                               | OD-W4-10 may narrow or widen by a row                                                                         |
| D-6  | Reschedule is a new row (FUL-001 hand-off)      | `rescheduleAppointment` retires the row (`RESCHEDULED`, terminal) and returns a replacement `NewAppointment` plus the new window; the caller creates it and runs `scheduleAppointment`. History is kept; the live-appointment rule (one live appointment per assignment) holds throughout                                                                                                                                                                                                                                                                                                                                                                                                          | Same row, `RESCHEDULED -> SCHEDULED`                                                                                                                                          | The window shape and lead time stay OD-W4-04: only an ordered pair of instants is checked, equal ends allowed |
| D-7  | Assignment                                      | `assignTechnician` (offer path, from `OFFERING`) requires an **ACCEPTED offer** of this request, technician and admission (review n-1), a current ELIGIBLE admission and a fresh eligible finding. `dispatchTechnicianManually` (from `MANUAL_DISPATCH`, an Operations actor, no offer) applies the same eligibility check (invariant 6). Both refuse while an active assignment is loaded (invariant 2; the unique index decides a race). `endAssignment` is legal only once the request is `CANCELLED`, because the request machine has no way back from `ASSIGNED` or `SCHEDULED`                                                                                                               | An assignment that ends on its own; a re-assignment path                                                                                                                      | OD-W4-10 decides what ends one; a re-assignment path needs a source                                           |
| D-8  | Acceptance is exclusive (invariant 3)           | `acceptOffer` returns a **request claim**: the request, unchanged in state, saved first under the version read. Two simultaneous acceptances both read version v; one claim wins the compare-and-set and the other gets `VERSION_CONFLICT`, or reads after the commit and meets its own offer already `WITHDRAWN`. The accepted offer withdraws every other open offer on the request. Idempotent: a retried acceptance of an accepted offer is `FULFILLMENT_INVALID_STATE_TRANSITION`, never a second acceptance; replaying a prior result by operation id is FUL-002's                                                                                                                           | An in-memory check; a new unique index on accepted offers (wrong once an assignment ends and the request re-offers)                                                           | OD-W4-02 option A, B or C all work                                                                            |
| D-9  | Eligibility before ranking (invariants 1 and 4) | `selectCandidates` decides each entry's eligibility **before** reading its rank and never reads a refused entry's rank. A finding that is missing, malformed, for another technician, contradictory or `UNDETERMINED` is refused as `FULFILLMENT_ELIGIBILITY_UNDETERMINED` with `details.ops_review` (section 17: fail closed, a person decides). The blocks are the six of invariant 4. Order among the eligible is the supplied rank, nulls last, input order within ties: no ordering rule is invented (OD-W4-03)                                                                                                                                                                               | Scoring weights in the domain                                                                                                                                                 | OD-W4-03 supplies the rank                                                                                    |
| D-10 | Manual override (invariant 6)                   | `OVERRIDE_PATH_AUTHORIZED = false` in `override-path.ts`. No source says who may authorise an override, by which policy, or how it is audited, so an `OVERRIDDEN` admission is refused by every dispatch rule (`FULFILLMENT_OVERRIDE_NOT_AUTHORIZED`). The input shape exists and a test (module mock) proves that once the constant is true only the admission's own override passes. No parameter, option or environment variable switches it (`override-path.test.ts`). An `OVERRIDDEN` admission can never be offered                                                                                                                                                                          | Accept the override as an input today                                                                                                                                         | The requirement that records the source flips the constant and replaces the pinned test                       |
| D-11 | Open-offer side effect (FUL-001 hand-off)       | `createJobOffer` refuses with `FULFILLMENT_OPEN_OFFER_EXISTS` (`details.other_admission` true when the open offer rests on another admission) and names the way out: `offersToWithdrawForAdmission` lists the open offers under an admission, and `withdrawOffer` closes each, so FUL-002 withdraws an admission and closes its offers in one transaction. The index `job_offers_one_open_per_technician_key` is not weakened and a test shows it still blocks a writer that bypasses the rules                                                                                                                                                                                                    | Relax the index to include the admission                                                                                                                                      |                                                                                                               |
| D-12 | Errors                                          | Twelve codes, owner `FIX-FUL-003`: `FULFILLMENT_INVALID_STATE_TRANSITION` (409; `details` aggregate, from, operation), `_PRECONDITION_NOT_MET` (409; `details.precondition`, one of a closed list), `_ADMISSION_WITHDRAWN` (409), `_NOT_ELIGIBLE` (422; block codes), `_ELIGIBILITY_UNDETERMINED` (422; `ops_review`), `_OVERRIDE_NOT_AUTHORIZED` (422), `_OFFER_NOT_ACCEPTED` (409), `_ACTIVE_ASSIGNMENT_EXISTS` (409), `_OFFER_EXPIRED` and `_OFFER_NOT_EXPIRED` (409), `_OPEN_OFFER_EXISTS` (409), `_ACTOR_NOT_PERMITTED` (403). Messages are fixed text; `details` hold closed values only. A malformed argument is a `TypeError` (the house pattern). FUL-002 lists these in the API contract |                                                                                                                                                                               |                                                                                                               |
| D-13 | Actor kinds                                     | A caller kind appears only where an invariant needs it: `{ kind: 'TECHNICIAN', technicianId }` must be the offer's technician (accept, decline) or the assignment's (en route, arrived); `{ kind: 'OPERATIONS', userId }` for manual dispatch. These are inputs the application layer authenticated; no role, permission or membership is named (ADR-0012 R8). Authorization is FUL-005                                                                                                                                                                                                                                                                                                            | Roles in the domain                                                                                                                                                           |                                                                                                               |
| D-14 | Migration                                       | **None.** The tables already hold every status, time and constraint these rules write; the new refusals are rule-layer (D-2). `db:validate` stays at 41 migrations                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | A backstop trigger (D-2)                                                                                                                                                      |                                                                                                               |
| D-15 | Observability                                   | The rules log nothing and count nothing: they are pure, and FUL-002 owns the command-level counters. A refusal carries a stable code and closed details, never an id, a position or a postal code (`sources.test.ts` scans for them)                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Counters in the rules                                                                                                                                                         |                                                                                                               |

## 5. Gaps recorded, not filled (fail closed)

| Gap       | What the specification leaves open                                                                                                                          | Built here                                                                                                                                       | Arrives with                                                                                                                                                                                                                                       |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A-2       | `WITHDRAWN` (offer) and `UNFULFILLED` (request) have no entering command                                                                                    | Internal legal moves `withdrawOffer`, `markUnfulfilled`; no command, no actor                                                                    | Triggers: FUL-002 (admission withdrawn, request closed) and FUL-004 (the time-driven unfulfilled escalation job)                                                                                                                                   |
| A-1       | No `CancelServiceRequest` command although `CANCELLED` is a state                                                                                           | Internal legal move `cancelRequest` with no actor and no cascade                                                                                 | Producer and who may cancel: FUL-002 amendment and OD-W4-10. A cancelled request keeps its offers, assignment and appointments until a requirement defines the consequences; `endAssignment` and `cancelAppointment` exist as separate legal moves |
| A-6 (new) | `CONFIRMED` has no entering command in section 7                                                                                                            | Internal legal move `confirmAppointment`; `EN_ROUTE` only from `CONFIRMED`                                                                       | A trigger from FUL-002 or a founder decision (OD-W4-04, appointment model). **Lead attention:** until a trigger exists no appointment can reach `EN_ROUTE`; the alternative is a `SCHEDULED -> EN_ROUTE` row                                       |
| A-7 (new) | The machines have no way back from `OFFERING` to `MATCHING`, from `ASSIGNED` or `SCHEDULED` to matching, or from a cancelled appointment to a request state | None built. A technician who declines leaves the request `OFFERING`; exhausted offers escalate to `MANUAL_DISPATCH` or `UNFULFILLED`             | A dispatch-retry or re-assignment row, with its source (FUL-004's `DispatchRetry`, OD-W4-10)                                                                                                                                                       |
| OD-W4-10  | Who cancels, what a cancellation or a no-show costs                                                                                                         | Legal moves only: no fee, no fault, no reason, no consequence is recorded                                                                        | The deciding requirement                                                                                                                                                                                                                           |
| OD-W4-02  | Offer expiry length and how many open offers a request may have                                                                                             | Expiry is an input (`expiresAt > offeredAt`); one open offer per technician per request is the database's; nothing limits the number per request | The policy kind of matching                                                                                                                                                                                                                        |

## 6. Mechanical guards

| Guard                                                                     | Test                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A state added to specification section 5 fails until a machine handles it | `machines.test.ts` parses section 5 itself: the machine states, the vocabulary and the specification must be equal; every state must be initial, entered by a row, and exactly one of left-by-a-row and declared terminal                                                                                                    |
| Every (state, operation) pair is driven through the real operation        | `machines.test.ts`: states from the specification times the operations; an operation must succeed exactly where the table has a row (to the table's target) and refuse with `FULFILLMENT_INVALID_STATE_TRANSITION` everywhere else. A `Record` keyed by the operation union fails to compile when an operation has no driver |
| Every state pair is legal or refused                                      | `machines.test.ts`: all from x to pairs of the specification states                                                                                                                                                                                                                                                          |
| Plan, table and code agree                                                | `plan-table.test.ts` reads this section 3                                                                                                                                                                                                                                                                                    |
| A status is set only by an operation                                      | `sources.test.ts`: no source outside `state-machines/` writes a `state: '<STATE>'` literal; inside, only `transitions.ts` names a target. The two request moves that need their dependencies are not exported as operations                                                                                                  |
| No bypass of eligibility or the override                                  | `eligibility.test.ts`, `override-path.test.ts` (constant false; a source scan finds no other switch)                                                                                                                                                                                                                         |
| No position, address or third-party import in the rules                   | `sources.test.ts`                                                                                                                                                                                                                                                                                                            |
| Acceptance, assignment, dispatch exclusivity on real rows                 | `state-machine-rules.integration.test.ts`                                                                                                                                                                                                                                                                                    |

## 7. FIX-FUL-001 hand-offs and the flipped tests

| Hand-off (FUL-001 plan section 7 item 8)                                                                                      | Answer                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| An offer and an assignment under a WITHDRAWN admission (two characterization tests in `offer-assignment.integration.test.ts`) | **Flipped deliberately.** The refusal is in the rule layer (D-2): `createJobOffer`, `sendOffer`, `acceptOffer`, `assignTechnician` and `dispatchTechnicianManually` raise `FULFILLMENT_ADMISSION_WITHDRAWN` and write nothing. The first test now asserts both refusals against rows read from the database; the schema is unchanged |
| The open-offer side effect                                                                                                    | The second characterization test is flipped: the rule names the obstacle (`FULFILLMENT_OPEN_OFFER_EXISTS`, `other_admission` true), the index still blocks a writer that bypasses the rules, and `withdrawOffer` (a legal move) closes the old offer so the re-admission can be offered (D-11)                                       |
| An assignment requires an ACCEPTED offer (review n-1)                                                                         | D-7. Refused for `CREATED`, `OFFERED`, `DECLINED`, `EXPIRED`, `WITHDRAWN` and for no offer (`FULFILLMENT_OFFER_NOT_ACCEPTED`); tested on unit fixtures and on real rows                                                                                                                                                              |
| The state machines and the guard on legal moves                                                                               | Sections 3 and 6. There is no database trigger on legal edges: the repositories remain the single writer (D-2)                                                                                                                                                                                                                       |
| How an assignment ends                                                                                                        | D-7: `endAssignment`, legal only after the request is `CANCELLED`                                                                                                                                                                                                                                                                    |
| Whether a reschedule is a new appointment row                                                                                 | D-6: yes                                                                                                                                                                                                                                                                                                                             |
| `JobOffer` `WITHDRAWN` and request `UNFULFILLED`                                                                              | Section 5, A-2                                                                                                                                                                                                                                                                                                                       |

Hand-offs onward: FIX-FUL-002 wires the operations (it must save `requestClaim` first, run the withdrawals in the same transaction, withdraw an admission together with `offersToWithdrawForAdmission`, supply eligibility findings and the actor kinds, and decide the triggers of section 5); FIX-FUL-004 publishes the events from the `TransitionRecord`s and owns the time-driven moves (`expireOffer`, `markUnfulfilled`).

## 8. Acceptance criteria mapped to tests

| Criterion                                                                                         | Test (all under `domains/marketplace-fulfillment/src`)                                                                       |
| ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Every allowed transition has a passing test and every disallowed pair a refusal test              | `domain/state-machines/machines.test.ts` (every state x operation, every state pair), plus the per-aggregate operation tests |
| Exactly one of two simultaneous acceptances wins                                                  | `infrastructure/repositories/state-machine-rules.integration.test.ts` (two technicians, five rounds; one technician twice)   |
| A low-ranked eligible candidate and a high-ranked ineligible one are treated by eligibility first | `domain/state-machines/eligibility.test.ts` (including a rank that throws if read)                                           |
| Manual dispatch of an ineligible technician is refused                                            | `assignment-operations.test.ts` and the integration test (nothing written)                                                   |
| Exactly one active assignment                                                                     | `assignment-operations.test.ts`; the integration test (two manual dispatches together, five rounds)                          |
| Architecture dependency tests pass                                                                | `pnpm test:architecture`                                                                                                     |

## 9. Open decisions

OD-W4-02, 03, 04 and 10 supply values to inputs only (D-8, D-9, D-6, section 5); OD-W4-05 (location) and OD-W4-09 (address) are not touched (no rule names a position or an address). Nothing is invented.

## 10. Break-by-hand record

Each rule was broken once by hand (a scripted one-edit mutation of the named file), the unit suite was run, and the integration suite too when the unit suite did not fail, on local PostgreSQL 16 against `fixora_test_ful3`; the file was restored after each. **37 of 37 caught**; the tree matched the pre-break content afterwards. The first run caught 35, missed one and could not apply one: the missed mutation (null rank sorting first) changed only one direction of a symmetric comparator, so it was a weak mutation rather than a weak test; it was re-run as the full swap and caught, and the other was re-pointed at the reformatted line and caught.

| Rule broken | Suite that failed |
| --- | --- |
| `MATCHING -> MANUAL_DISPATCH` row removed | `plan-table`, `service-request-operations` |
| Extra row `CREATED -> OFFERING` (skips matching) | `plan-table` |
| `UNFULFILLED` no longer declared terminal | `machines` |
| `SCHEDULED -> EN_ROUTE` shortcut added | `appointment-operations`, `plan-table` |
| Offer `CREATED -> WITHDRAWN` row removed | `job-offer-operations`, `plan-table` |
| **A new ServiceRequest state `PAUSED` added to specification section 5** | `machines`, `vocabulary` |
| A ServiceRequest row changed in this plan | `plan-table` |
| A rank of 1 lifts an ineligible block (invariant 4) | `eligibility` |
| `ELIGIBLE` with blocks accepted | `eligibility` |
| Null rank sorts first | `eligibility` |
| Override path switched on (invariant 6) | `override-path`, `eligibility`, `assignment-operations` |
| Manual dispatch skips the fresh eligibility check (invariant 6) | `eligibility`, `assignment-operations` |
| Assignment: ACCEPTED offer no longer required (n-1) | `assignment-operations` |
| Assignment: active assignment no longer checked (invariant 2) | `assignment-operations` |
| Assignment: withdrawn admission accepted | `assignment-operations` |
| Assignment: offer's technician not compared to the admission's | `assignment-operations` |
| Offer: withdrawn admission accepted for a new offer | `job-offer-operations` |
| Offer: open-offer check removed | `job-offer-operations` |
| Offer: an OVERRIDDEN admission may be offered | `job-offer-operations` |
| Offer: acceptance by another technician allowed | `job-offer-operations` |
| Offer: acceptance after expiry allowed | `job-offer-operations` |
| Offer: sibling offers not withdrawn on acceptance | `job-offer-operations` |
| Offer: expiry allowed before the expiry time | `job-offer-operations` |
| Offer: expiry not required to follow the offer time | `job-offer-operations` |
| **Acceptance: the request claim is not saved first (invariant 3)** | `state-machine-rules.integration` |
| Dispatch: Operations actor no longer required | `assignment-operations` |
| `endAssignment`: the request need not be `CANCELLED` | `assignment-operations` |
| Appointment: live-appointment rule removed | `appointment-operations` |
| Appointment: no-show before the window allowed | `appointment-operations` |
| Appointment: en route by any technician | `appointment-operations` |
| Appointment: window end before start allowed | `appointment-operations` |
| Appointment: the request is not moved to `SCHEDULED` | `appointment-operations`, `machines`, `sources` |
| A state literal outside the state machines | `sources` |
| `assignRequest` exported as an operation | `sources` |
| A position field named in a rule | `sources` |
| Duplicate error code | `fulfillment-rule-errors`, `job-offer-operations` |
| The invalid-transition refusal turned into a silent no-op | `appointment-operations`, `assignment-operations`, `job-offer-operations` and others |

Not broken by hand: the integration glue's loser-refusal assertion (it accepts either of two refusals by design, D-8), and `plan-table`'s row-count assertion (it fails with any row change already covered above).

## 11. Validation (real numbers)

Run on the branch head with a local PostgreSQL 16 (test database `fixora_test_ful3`); `db:validate` OK with 41 migrations (0001..0041), unchanged:

| Check | Result |
| --- | --- |
| Turbo build, lint, typecheck of the domain and its dependencies | 44 of 44 tasks successful |
| Domain unit tests | 19 files, 186 tests passed (was 58) |
| Domain contract tests | 1 file, 4 tests passed |
| Domain integration tests (real PostgreSQL) | 6 files, 61 tests passed (was 55): two characterization tests flipped, six new |
| `platform/database` integration (run alone) | 6 files, 54 tests passed |
| `pnpm test:architecture` | 27 tests passed |
| `scripts/validate-workspace.domains.test.mjs` and `workspace:validate` | 27 tests passed; structure valid |
| `pnpm contracts:validate` | OK, 135 operations, unchanged (no route, schema or contract file touched) |
| Prettier on every touched file | clean |
| Not run | The `apps/api` integration suite (nothing touched is composed by `apps/api`); PostgreSQL 18 (the CI battery runs it) |

## 12. Completion

Built in the Wave 4 sequence-02 lane. DONE only by the reconciliation after merge to `main`. No migration, route, event, permission or Railway variable. The progress report is the lead's.
