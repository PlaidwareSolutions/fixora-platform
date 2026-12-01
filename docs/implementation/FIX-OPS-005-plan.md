# FIX-OPS-005 - Implementation Record (Operations: authorization, policy, audit and failure tests)

**Requirement:** `docs/requirements/wave-8/FIX-OPS-005.md` (READY; IN PROGRESS on this branch). Wave 8, sequence 05, P0, owner `operations`. Review tier **HIGH**: it is the proof of FIX-OPS-002's staff authority and of the manual actions that change other domains.
**Branch:** `claude/project-thread-fid5kg`, from `main` at `a5a81d0e` (FIX-OPS-002 merged as #547).
**A proving requirement** (the FIX-SVC-005 and FIX-ENG-005 shape): the deliverable is test evidence. A source change is made only where a proof finds a real defect; each is listed in section 6.
**Plan gate:** removed by the owner (2026-10-31); every recommended option is adopted and built, marked **lead-adopted**. The owner's standing rule of 2026-12-01 applies (the recommended option, reported).
**Binding:** FIX-OPS-002 (D-6, D-7, D-10, D-14, D-19 to D-28), FIX-OPS-003 (the machines, invariants 1 to 6, D-7 to D-10), FIX-OPS-004 Part A1 (D-2 to D-16), ADR-0011 (T1, S3 and its manual-action amendment, S6), ADR-0012, ADR-0014; OD-W8-03 B, OD-W8-04 B, OD-W8-24 A; G-OPS-002-5 (placeholder C: `platform_admin` only).

## 0. Precondition

The requirement names FIX-OPS-004 Part A DONE. Part A1 (the producers and the five intake consumers) is on `main`; Part A2 (the timeline projection and its consumers, G-OPS-004-5) is not built. **Adopted:** this row proves every Operations route and every consumer and job on `main`; the Part A2 consumers join their own row's battery, as the requirement already says of Part B ("Part B consumers join as Part B lands"). Recorded in the register under G-OPS-004-5.

## 1. Facts read in code (`main` at `a5a81d0e`)

| Item | Finding |
| --- | --- |
| Routes | 14 under `/api/v1/manage/ops` (`routes/operations.ts`): 6 reads, 8 commands; every one a staff route; `executeOpsManualAction` the one power action |
| Roles | five seeded: `homeowner`, `technician`, `contractor_admin` (partner), `ops_agent` and `platform_admin` (staff). `ops_agent` holds the eight `ops-case.*` and `ops-queue.read` keys and none of the three manual-action keys (G-OPS-002-5) |
| Consumers | the five intake consumers (`MANUAL_DISPATCH_REQUIRED`, `CREDENTIAL_REJECTED`, `CREDENTIAL_EXPIRED`, `NOTIFICATION_FAILED`, `SAFETY_ESCALATED`); duplicates per consumer proved in the domain (`case-intake.integration`) and through the queue (`apps/worker` `operations-intake.integration`); out of order for one consumer only |
| Jobs | `QueueRouting` runs inside case creation; `SLAMonitor` and `StaleCaseReminder` compute nothing and are not scheduled (OD-W8-05 B); `TimelineProjection` is Part A2 |
| Audit | 15 actions written by the domain (section 4), one of them the shared `account-erasure.held` of the erasure-held consumer; refusals write none (the platform rule since FIX-PLAT-005: an audit row records a change) |
| Fault tools | the API harness's `faults` database refuses transactions, runs a hook per statement and before commit; the harness takes fake manual-action ports |

## 2. Decisions

| ID | Decision | Adopted | Rejected alternative |
| --- | --- | --- | --- |
| D-1 | Where the tests live | The HTTP matrix, the forced failures over the real pipeline and the audit chain in `apps/api` (`operations-matrix.integration.test.ts`); the invariant battery in the domain's composed manual-action suite over real PostgreSQL (`manual-action-commands.integration.test.ts`, which already holds the test kinds and their fake ports), the out-of-order battery per consumer in the intake suite (`case-intake.integration.test.ts`); the audit inventory as a source scan in the domain (`audit-inventory.test.ts`). The queue-delivered duplicates stay where FIX-OPS-004 proved them | One file |
| D-2 | Actor kinds (step 1) | 13: anonymous; homeowner; technician; contractor administrator; signed in with no role; `ops_agent`, and `ops_agent` with one factor, a session over 8 hours, a sign-in over 15 minutes; `platform_admin`, and the same three session faults. Beyond the product: a suspended staff account | Fewer kinds |
| D-3 | Two-way inventory | The matrix rows equal the operation ids and keys of every API route under `/api/v1/manage/ops`, whichever module declares it (`apiRoutes(stub)`, review minor 2); every route requires two factors and the staff session age; the power rows are exactly `executeOpsManualAction`; the seeded role set equals the Customer & Identity pins (review minor 3). A 15th route without a row, or a row for a vanished route, fails | A count |
| D-4 | Nothing written | A fingerprint of every `operations`, `fulfillment` and `service` table, and the count of every audit and outbox row (any domain; review M3). Equal before and after every deny sweep and every forced failure. In the domain, a refused step's trace holds the action and its case (state and version), every audit row of the actors and every outbox row of the action and its case | Prefix-filtered counts (the first round's; a refusal writing another domain's row would pass) |
| D-5 | Enumeration resistance | Within a row every 403 is one answer byte for byte (status, the error block without `meta`, `content-type`, `cache-control`, no `idempotency-replayed`); an unknown case or action id asked by a kind without the key answers the same | Status only |
| D-6 | "Refused and audited" (step 2) | A refusal writes no audit row (the platform rule; an audit row records a change) and is recorded in the request log with its stable code and no body text. The suite asserts both, for every authorization refusal of the matrix and for the HTTP invariant refusals (target type, missing reason). A deviation from the requirement's wording, recorded for the owner as G-OPS-005-1 | An audit row per refusal (contradicts FIX-PLAT-005 and every earlier domain battery) |
| D-7 | Invariant battery (step 2; specification section 6) | Over the composed application with test kinds: a kind with no port, an undeclared kind, a target type the kind does not declare, executing an action that was not authorized, a proposal without a reason, an authorization by the proposer of a second-person duty, money with no named amount, a proposal on a case that is not working; each refused with its stable code and nothing written. Over HTTP: the target type and the missing reason on the real kinds (`operations-matrix.integration`), and invariant 5 (a person assigned a case who holds no key; `operations-routes.integration`, FIX-OPS-002) | Domain only |
| D-8 | Duplicate and out of order (step 3) | For each of the five consumers: a signal older than the case's resolution, delivered after it, opens a new case; both signals redelivered after their markers expired are skipped; one `OPS_CASE_CREATED` per case | One consumer |
| D-9 | Failure battery (step 4) | Over HTTP with the real ports unless named, against a real Fulfillment request the takeover can change (review M1; seeded `SCHEDULED`, assigned, its appointment confirmed): the success path first (the action `SUCCEEDED`, the request moved once, its assignment ended `STAFF_TAKEOVER`, as the owning route moves it); a failure inside the owning transaction (the request byte for byte unchanged, the action `EXECUTING`); and (a) a database failure in the claim's transaction: 5xx, the action `AUTHORIZED`, no port called; (b) a failure recording the answer: the action `EXECUTING`, logged for a person; on a real target the owning command has committed once (the unresolved case of G-OPS-003-3, asserted as such, not as unchanged); (c) an outbox failure on a case command: 5xx, the case, its audit and its events unchanged; (d) a port that never answers within the timeout (a fake port, a short timeout through the harness): `EXECUTING`, logged, and no port-failure line; (e) a port that throws a retryable error: `EXECUTING`, logged with a port-failure line. Waits poll the log, never a fixed time. In each the owning domains' records are unchanged (D-4) | The domain-level port tests only (FIX-OPS-002 has them) |
| D-10 | Audit inventory (step 5) | The list of section 4, held two ways: every audit action literal in the domain's sources is in the list and every listed action is written by a test; each row's summaries hold ids, states, versions and closed codes only (a note's text and a case subject never appear; a manual action's target is a record id, which the requirement's audit line names) | Spot checks |
| D-11 | Jobs | `QueueRouting` is proved by every create (the case lands in its kind's queue); `SLAMonitor` and `StaleCaseReminder` by FIX-OPS-004 D-11 (nothing computed, not scheduled); every consumer's system actor is registered (FIX-OPS-004). No job needs authorization beyond its registered system actor | Scheduling no-op jobs to test them |
| D-12 | Break by hand | Each key rule broken once in the source, the named suite run, the file restored; section 5 | |

## 3. Matrix (14 routes x 13 kinds)

`platform_admin` is allowed every route (the execute needs a sign-in within 15 minutes); `ops_agent` the eleven case and queue routes; every other kind is refused: 401 `AUTH_REQUIRED` anonymous, 401 `AUTH_MULTI_FACTOR_REQUIRED` one factor, 401 `AUTH_SESSION_TOO_OLD` over 8 hours, 401 `AUTH_RECENT_SIGN_IN_REQUIRED` on the execute for a sign-in over 15 minutes, otherwise 403 `AUTH_FORBIDDEN`.

## 4. Audit inventory

`operations.case.created`, `.signal-recorded`, `.viewed`, `.assigned`, `.escalated`, `.note-added`, `.resolved`, `.closed`; `operations.manual-action.proposed`, `.authorized`, `.execution-started`, `.succeeded`, `.rejected`, `.failed`; `account-erasure.held` (the erasure-held consumer, the shared participant shape).

Held two ways by `domains/operations/src/application/commands/audit-inventory.test.ts` (a source scan of `action:` literals, the state commands' actions and the manual action's finishing template). Content: `operations-matrix.integration` reads every `operations.*` row the matrix wrote (every route-written action is among them) and holds each summary key to ids, states, versions, kinds, types, codes, times, the basis, the effect and the `taken` flag, with no note text; the intake suite holds that a case subject is never audited (FIX-OPS-004 D-14). A manual action's `target_id` is audited: it names a service request or work order (a record, never a person) and the requirement's audit line asks for the target.

## 5. Break-by-hand record

Each rule broken once by a one-edit mutation, the named suite run (local PostgreSQL 16, Redis), the file restored; `git status` clean after each. **12 of 12 caught.**

**Section 6, one break per invariant (review M2):**

| Invariant | Rule broken | Suite that failed |
| --- | --- | --- |
| 1 Operations owns the case, not the entity | An Operations repository names `fulfillment.service_requests` | `test:architecture` (foreign-schema reference) |
| 2 Manual actions only through owning operations | The takeover adapter answers without calling its owning command | `operations-matrix.integration` (the real port, success: the request did not move) |
| 3 A high-impact action records actor, reason, authorization and result | The proposal's reason check removed | `manual-action-commands.integration` (no reason refused); the HTTP cell of `operations-matrix.integration` names it too |
| 4 The timeline is a projection | A state-machine module names a timeline | `state-machines/sources.test` (the purity scan). The timeline itself is not built (G-OPS-004-5); Part A2 brings its own proof |
| 5 Assignment grants no permission | `effectivePermissions` adds a key for the current assignee | `invariants.test`; over HTTP `operations-routes.integration` (FIX-OPS-002) holds an assigned person with no key refused |
| 6 Forced transitions only as the owning domain declares them | `startExecution` no longer checks the kind's declared record type | `state-machines` unit suite |

**Other key rules:**

| # | Rule broken | Suite that failed |
| --- | --- | --- |
| P1 | `assignOpsCase` authorises `ops-case.read` | `operations-matrix.integration` (the inventory) |
| P2 | The execute is not a power action | `operations-matrix.integration` (the inventory) |
| P3 | A second-person duty accepts its proposer | `manual-action-commands.integration` (invariant 3) |
| P4 | Money with no named amount is no longer refused | `manual-action-commands.integration` (OD-W8-04) |
| P5 | The working-case read also returns `RESOLVED` and `CLOSED` cases | `case-intake.integration` (all five out-of-order tests) |
| P6 | The view's audit action renamed | `audit-inventory.test` |

The matrix cells themselves are held by the cross product: a kind wrongly allowed or refused fails its row by name, and a deny cell that writes anything fails the fingerprint.

## 6. Production changes

None. Test support only: the API harness gains `operationsManualActionPortTimeoutMs` and `operationsPorts` (each composed port replaceable per kind and counted), for D-9 (d) and (e).

## 7. Open decisions and gaps

None new. G-OPS-002-5, G-OPS-003-3, G-OPS-004-5 unchanged; the Part A2 consumers join G-OPS-004-5's row.

## 8. Review (HIGH, independent reviewer, 2026-12-01)

No blocker. Held: every matrix cell against the seeded keys and the pipeline's order (age, factors, recency, then the key); deny sweeps cannot write idempotency rows; the execute checks its own key before reading the action; a missing log line is a mismatch; the cell counter; D-9 (a) to (d) cannot pass without their fault firing; every consumer has the out-of-order case; the harness change leaves production untouched.

| Finding | Resolution |
| --- | --- |
| M1: "owning record unchanged" was vacuous (no target existed) | A real takeover target; the success path, a failure inside the owning transaction and D-9 (b) on it (D-9) |
| M2: not every section-6 invariant was broken by hand | One break per invariant, section 5 |
| M3: the fingerprints counted only some audit and outbox rows | Every row counted; the domain trace adds the case and the outbox (D-4) |
| Minor 1: the execute's after-commit write could race the next fingerprint | The allow loop waits for the action to settle |
| Minor 2: the inventory read one module's routes | `apiRoutes` filtered by the prefix; factors and session age asserted |
| Minor 3: the role set was hard-coded | Compared with the seed pins |
| Minor 4: D-6 departs from the wording | G-OPS-005-1 in the register; log assertions added for the HTTP invariant refusals |
| Minor 5: the plan named HTTP cells that did not exist | Added (target type, missing reason) |
| Minor 6: the inventory scan missed other spellings | Any other `action:` value in a value position fails the scan |
| Minor 7: the Part A2 obligation sat only in the register | A hand-off line in FIX-OPS-004's requirement file |
| Nits: fixed waits; (d) and (e) indistinguishable; the key allowlist is top-level | Waits poll the log; the port-failure line tells (d) from (e); summaries are flat objects today (accepted) |

