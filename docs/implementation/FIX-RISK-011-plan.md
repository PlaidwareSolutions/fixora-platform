# FIX-RISK-011 - Implementation Record (Trust & Risk: fraud signals)

**Requirement:** `docs/requirements/wave-6/FIX-RISK-011.md` (Wave 6, sequence 10, P1; owner `trust-risk`). Review tier **HIGH** (a fraud record and a staff read of it).
**Branch:** `local/risk-011`, worktree `/home/claude/wt-risk011`, from `origin/main` at `2fc62d22`. Migrations `0105` (the risk tables) and `0106` (the Customer & Identity permission row); the highest on `main` is `0104` and no fetched remote branch holds `0105` or higher (checked 2026-12-01). System actor registry version 34 to 35. All three numbers are provisional and are renumbered at merge if another lane lands first (H-1).
**Decision rule:** the owner auto-adopts the recommended answers on process and mechanics. Every decision below is **lead-adopted** (the lead's brief for this requirement). None sets a founder, legal or commercial value; every open item is absent or fails closed with its register ID.
**Binding:** Trust & Risk specification sections 3, 6 (invariants 5 and 6), 10, 14, 16 and 18; Commerce specification section 9; ADR-0010 (no scattered thresholds), ADR-0011 (T3, E1, S4, S5), ADR-0012 (R4 system actors, R11 permission rows by Identity, R12, R17); OD-W6-22 option A (record only); FIX-RISK-006 and FIX-RISK-010 (the table, consumer and permission patterns).
**Honesty note:** this file was written after the code, from the lead's adopted decisions and the build; section 5 is the critique those decisions were checked against, not a gate that preceded the first edit.

## 1. Check before building

| Source | Finding |
| --- | --- |
| FIX-COM-004 (dependency) | Not DONE in the ledger, but `PAYMENT_CAPTURED`, `PAYMENT_AUTHORIZATION_FAILED` and `PAYMENT_CAPTURE_FAILED` v1 are registered with schemas on `main` and published by Commerce. The dependency exists for those events, so the precondition is met in substance (D-13) |
| Commerce payloads | Each of the three carries `work_order_id` and `payment_id` (required, uuid) besides amounts, currency and capture or reconciliation ids. Only the two ids are needed; nothing monetary is read (D-6) |
| `@fixora/event-types` | Holds no Commerce payload types, and a domain imports no other domain's package (S4), so the consumer declares a local two-field type (D-6) |
| Specification section 3 | Lists `FraudSignal` with no shape, command, query, event or state (Wave 6 outline A-4); section 16 names `RiskSignalEvaluation` with no schedule |
| Invariant 6 | "No automated consequence without a founder-approved policy." OD-W6-22 option A (record only) is lead-adopted; option B (a consequence) is the founder's |
| "Repeated authorization failures" | Needs a count and a window: a founder number. Not built; stub OD-RISK-011-01 in the register (D-2) |
| Retention | OD-W6-14 is open: no period for Commerce-adjacent records. Deferred classes, nothing purged (D-10) |
| Guard functions | `risk.reject_append_only_change()` and `risk.reject_delete()` exist (FIX-RISK-006/008); reused, no new SQL function |
| Isolation | PostgreSQL at READ COMMITTED: two deliveries for one work order in parallel would each miss the other's uncommitted fact. A lock is needed for the derived signal (D-4) |

## 2. Decisions

| ID | Topic | Adopted (recommended) option | Alternatives rejected | What adopting it permits |
| --- | --- | --- | --- | --- |
| D-1 | Tables | Two tables. `risk.payment_facts`: one row per consumed Commerce event (closed `kind`, `work_order_id`, `payment_id`, unique `source_event_id`, `source_event_type` CHECK-paired with the kind, `occurred_at`, the recording system actor, `recorded_at`). `risk.fraud_signals`: closed `kind`, work order, payment, `source_event_id`, `source_fact_kind` (CHECK-paired with the kind), `detected_at`, the creating system actor, `created_at`. Identifiers, closed codes, instants and actors only: no amount, currency, provider reference, count, threshold or free text. Facts `CONFIDENTIAL`, signals `RESTRICTED` (table comments, schema test). **Lead-adopted** | One table holding signals only (a capture before its failure could never be derived later); storing the payload | AC-1, derivation in either order |
| D-2 | Closed signal kinds | `AUTHORIZATION_FAILED` (from each authorization failure), `CAPTURE_DECLINED` (from each declined capture) and the derived `CAPTURED_AFTER_AUTHORIZATION_FAILURE` (each captured payment whose work order has at least one recorded authorization failure that happened at or before the capture, by `occurred_at`; review MINOR-2). Database CHECK, factory and response enum. **No threshold or number**: "repeated N failures" is not a kind; it is register stub OD-RISK-011-01 and fails closed by being absent. **Lead-adopted** | `REPEATED_AUTHORIZATION_FAILURES` with an engineering N; a score | CLAUDE.md "do not invent thresholds"; ADR-0010 |
| D-3 | RiskSignalEvaluation | The derivation step each consumer runs **inside its `consumeOnce` transaction**: record the fact; if it was recorded before, stop; otherwise read the work order's facts and record every signal `signalsFor` makes due, each once (unique key), with one audit row `risk.fraud-signal.record` (signal id and kind). `signalsFor` is pure and order-independent (a failure also derives the signal of every capture already recorded). **Not a scheduled job**: a sweep would re-derive what each delivery already derived, needs a cursor and a schedule nobody decided, and leaves a window in which a fact exists without its signal; in-transaction derivation makes fact and signal commit together and keeps idempotency on two unique keys. **Lead-adopted** | A periodic sweep over facts; an outbox-driven second consumer | AC-1; section 16 without a schedule |
| D-4 | Per-work-order lock | `pg_advisory_xact_lock(hashtextextended('risk.fraud-signals:' \|\| work_order_id, 0))` before the fact insert, so a failure and a capture of one work order serialise and the second sees the first's committed fact. Released at commit or rollback. **Lead-adopted** | SERIALIZABLE for the consumer transaction (a platform-wide runner change); a row lock on a parent row (there is none in `risk`) | The derived signal under concurrency |
| D-5 | Table guards | Both tables append-only: UPDATE (`<table>_append_only`), DELETE (`<table>_no_delete`) and TRUNCATE refused by triggers over the existing guard functions. Unique `payment_facts_source_event_id_key` and `fraud_signals_kind_source_event_key (kind, source_event_id)`. Composite foreign key `fraud_signals_source_fact_fkey (source_event_id, source_fact_kind, work_order_id, payment_id)` to the fact, so a signal exists only for a recorded fact of the same work order and payment. Recorder `actor_type = 'system'` only. A source event id reused with different content is `RISK_WRITE_REJECTED`. **Lead-adopted** | Application checks only | Records cannot be edited or forged by hand |
| D-6 | Consumers | `trust-risk.payment-authorization-failed`, `trust-risk.payment-capture-failed`, `trust-risk.payment-captured` (v1) through `consumeOnce`. Each reads **only** `work_order_id`, `payment_id` and the envelope's `event_id` and `occurred_at`, declared as a local two-field type (Commerce types are not in `@fixora/event-types`; S4 forbids importing Commerce). A value that is not a uuid or an instant is a `TypeError` before any write (fail closed: the runner retries, then records the failure). Answers `applied` or `skipped`. Registered in `fixora-worker` after the two earlier Trust & Risk consumers. **Lead-adopted** | Importing Commerce's types; reading the amount for a "large capture" signal (a threshold) | AC-1; ADR-0011 E1, S4 |
| D-7 | System actor | One new actor `trust-risk.fraud-signals` (kind `consumer`, owner FIX-RISK-011, since 35); registry version 34 to 35 in `contracts/schemas/system-actors.json` and `platform/events/src/actors.ts` (append-only, R7). All three consumers and the evaluation act as it. **Lead-adopted** | One actor per consumer (three registry entries, no gain: the actor records, it does not authorise) | ADR-0012 R4 |
| D-8 | Invariant 6 | Nothing follows a signal: no event published, no outbox in the evaluation's dependencies, no hold, block, suspension, refusal, notification or call to another domain. Held by `fraud-signal-consequence.architecture.test.ts` (import allow-list over the six modules, a source scan for an outbox append or a consequence call, a scanner self-test, and the worker composing the evaluation without an outbox) and by the integration test that runs a burst of every kind with an outbox that rejects any append. **Lead-adopted** | A `FRAUD_SIGNAL_RECORDED` event "for later" (an invitation to a consequence nobody approved) | AC-2 |
| D-9 | Staff read | `GetFraudSignals({ workOrderId, actor })` on the application entry, in its own transaction: the work order's signals newest first, capped at 50 with a `truncated` flag, never the recording actor; one audit row `risk.fraud-signal.read` (resource `work_order`, after `{ count, truncated }`). Permission `risk.fraud-signal.read` (no resource type, no recovery mark), granted to `platform_admin` only by the Customer & Identity migration `0106` (R11, R12). **Lead-adopted** | Unaudited read; ops_agent access (a fraud record is not a triage tool until a policy says so) | AC-3 |
| D-10 | Retention | Deferred classes `risk-payment-fact` (`CONFIDENTIAL`) and `risk-fraud-signal` (`RESTRICTED`), blocked by OD-W6-14: every row kept, nothing purged, the schema refuses DELETE. Erasure removes nothing (references, closed codes, instants, a system actor id). **Lead-adopted** | An engineering period | No invented value |
| D-11 | Route and contract | `GET /api/v1/manage/fraud-signals?work_order_id=` (operation `getFraudSignals`), a staff route; a missing, repeated or malformed `work_order_id`, or any other parameter, is 400 `RISK_REQUEST_INVALID`. OpenAPI path and `FraudSignalListResponse`, `contracts:generate` output, the route and staff-route pins and the route counts updated. **Lead-adopted** | No route (the read would be unreachable by staff) | AC-3 end to end |
| D-12 | Specification, manifest, register | Dated amendment 2026-12-01 in `docs/04-domains/08-trust-risk.md` (entity, consumed events, the job as an in-transaction step, the query, invariant 6, authorization, retention, not decided); manifest adds `GetFraudSignals` and the two failure events (PAYMENT_CAPTURED was already listed); register: OD-W6-22 "built" bullet and the stub OD-RISK-011-01. Requirement stays **IN PROGRESS**. **Lead-adopted** | - | Workspace validator |
| D-13 | Precondition deviation | Build although FIX-COM-004 is not DONE: its three events are registered on `main` with schemas and the consumers bind to the registered contract only, so the dependency is met in substance. Recorded as a deviation; if Commerce changes a payload before FIX-COM-004 completes, a new event version is required anyway (E1). **Lead-adopted** | Wait for FIX-COM-004 | Parallel lane |

None of D-1 to D-13 is a Constitution section 31 trigger: no new technology, deployable, database, queue, vendor or cross-domain dependency. No ADR.

## 3. Acceptance criteria mapped to tests

| AC | Test (kind) |
| --- | --- |
| AC-1 Each signal kind is recorded once per source event; duplicate delivery records nothing new | `fraud-signal-consumers.integration.test.ts` ("AC-1: each signal kind is recorded once per source event", "AC-1: a duplicate delivery records nothing new": redelivery per kind, past the runner marker, a reused event id refused, two racing deliveries; the derived signal in both arrival orders; the per-work-order lock); `fraud-signal-repository.integration.test.ts` (unique keys, foreign key, CHECKs, append-only); `fraud-signal.test.ts` (closed sets, factory, `signalsFor`, all 24 arrival orders give the same signals) |
| AC-2 No signal causes any hold, block or refusal | `fraud-signal-consequence.architecture.test.ts` (allow-list, source scan, scanner self-tests, worker without outbox); `fraud-signal-consumers.integration.test.ts` "AC-2: ... (invariant 6)" (no outbox append, no row in any other risk table) |
| AC-3 Reads are staff-only and audited with a count | `get-fraud-signals.integration.test.ts` (order, no actor, audit with count in its own transaction, bound of 50, malformed id); `apps/api/src/risk-fraud-signal-routes.integration.test.ts` (grant platform_admin only; 200 with audit count; 401 and 403 with no audit row; 400 cases); `permissions.test.ts`, `risk-permissions.integration.test.ts`, the authorization matrix |
| Consumers fail closed | `fraud-signal-consumers.test.ts` (every malformed field is a `TypeError` before evaluate); integration "fail closed: nothing is half written" (no write, a failing audit rolls back fact and signal) |
| Break by hand | Section 6 |

## 4. Files

New: migrations `0105_risk-fraud-signals.sql`, `0106_identity-fraud-signal-permission.sql`; in `domains/trust-risk/src`: `domain/aggregates/fraud-signal{,-repository}.ts` (+ unit test), `infrastructure/repositories/fraud-signal-repository.ts` (+ integration test), `application/commands/risk-signal-evaluation.ts`, `fraud-signal-consumers.ts` (+ unit, integration and architecture tests), `application/queries/get-fraud-signals.ts` (+ integration test); `apps/api/src/risk-fraud-signal-routes.integration.test.ts`.
Changed: `contracts/schemas/system-actors.json`, `platform/events/src/actors.ts`, `platform/database/src/testing.ts`, `platform/retention/src/registry.ts` (+ contract test), `domains/trust-risk` (`contracts/application.ts`, `permissions.ts`, `command-support.ts`, `request-bodies.ts`, `responses.ts`, manifest, README, schema and consumer-list tests), `apps/api` (route, pins, counts, authorization matrix), `apps/worker` (bootstrap comment and tests), `contracts/api/openapi.yaml` and generated files, `docs/04-domains/08-trust-risk.md`, `docs/execution/wave-6/founder-decisions-needed.md`, the requirement and the progress report.
Shared with other lanes: `system-actors.json` and `actors.ts` (version 35), migration numbers, `platform/database/src/testing.ts`, `platform/retention/src/registry.ts`, `openapi.yaml`, the API pins and counts.

## 5. Plan critique

1. **A capture before its failure.** If the signal were derived only on the capture, the reverse order would miss it. Holding the facts and deriving on the failure too (D-1, D-3) makes the rule order-independent; the permutation test proves it on the pure rule and two integration tests on the tables.
2. **Concurrency.** Without the lock, a failure and a capture committed in parallel could both miss each other at READ COMMITTED (BH-2 shows it). The lock is per work order, so unrelated work orders never wait.
3. **Signals are not consequences.** A staff reader may still act on a signal by hand; that is a person's decision through other audited commands, not an automated consequence, and invariant 6 is about the latter.
4. **The derived signal names the capture, not the failure.** One capture after two failures is one signal (no count); the failures each have their own signal.
5. **`CAPTURE_DECLINED` derives nothing on a capture.** Only an authorization failure precedes a "captured anyway" pattern; a declined capture is its own signal.
6. **Two migrations and a registry bump** collide easily with parallel lanes (H-1).
7. **No route-level resource check.** The key has no resource type; any platform_admin reads any work order's signals. Acceptable for the one staff role; a narrower role needs a policy.

## 6. Break-by-hand table

Each key rule was broken once in the source, the named test run against PostgreSQL 16, and the change reverted with `git checkout`; every row failed as it must (nine of nine).

| # | Rule broken | Mutation | Named test that failed |
| --- | --- | --- | --- |
| BH-1a | A fact recorded before writes nothing | the evaluation ignores `recorded` and derives again | `fraud-signal-consumers.integration.test.ts`: the same event handled again past the runner marker is skipped |
| BH-1b | A signal is unique by kind and source event | `fraud_signals_kind_source_event_key` dropped from `0105`, `ON CONFLICT` made target-less | `fraud-signal-repository.integration.test.ts`: records a signal once per kind and source event; a second signal of one kind for one source event is refused by the unique key; `fraud-signal-consumers.integration.test.ts`: two failures around one capture derive one signal for the capture, not two; many deliveries for one work order at once leave each signal once |
| BH-2 | Deliveries of one work order serialise | the advisory lock call removed | a failure and a capture delivered concurrently still derive the signal, exactly once (with the lock: 5 of 5 reruns pass) |
| BH-3 | The rule is order-independent | the failure branch no longer derives the signal of recorded captures | `fraud-signal.test.ts`: order-independent ...; integration: a capture then a failure: the same signals as the other order |
| BH-4 | The evaluation publishes nothing | an outbox import added to `risk-signal-evaluation.ts` | architecture: imports only the allow-listed modules; holds no outbox, publishing or consequence call |
| BH-4b | No consequence follows a signal | an import of the eligibility-block command added to the consumers | architecture: the same two tests for `fraud-signal-consumers.ts` |
| BH-5 | The read is staff-only | `0106` also grants the key to `homeowner` | `risk-fraud-signal-routes.integration.test.ts`: the migration grants the key to platform_admin only ...; anonymous is 401 and a homeowner 403, with no audit row; `risk-permissions.integration.test.ts`: platform_admin holds all twenty-eight ... |
| BH-6 | The read is audited with a count | the count dropped from the audit row | `get-fraud-signals.integration.test.ts`: audits every read with the work order and the count ...; is bounded at fifty ... |
| BH-7 | A consumer fails closed | the work order uuid check removed | `fraud-signal-consumers.test.ts`: fails closed on a work order that is not a uuid |

## 7. As built

### 7.1 Deltas

- **Extra test surfaces.** `schema.integration.test.ts` (two tables, columns, indexes, classes, triggers 55 to 61, the foreign key), the credential-expired consumer list (five consumers), the worker bootstrap and router tests, the retention contract test and the API counts (39 risk routes, 17 queries, 28 permissions) changed with the new tables, consumers and route.
- **Architecture self-test spelling.** The invariant 6 scanner's self-test first spelled a Supply import; FIX-RISK-010's domain-wide scan (no file of the domain names a Supply package) caught it. The case now spells `@fixora/domain-engagement`, which tests the same allow-list rule.
- **Audit of the evaluation.** One `risk.fraud-signal.record` row per signal this run recorded (resource `fraud_signal`), none for a fact without a signal.

### 7.2 Validation (PostgreSQL 16 on localhost, database `fixora_test`, Redis database 10)

| Check | Result |
| --- | --- |
| `npx turbo run typecheck lint` (trust-risk, api, worker, api-client, platform events, retention, database and their dependencies) | 53 of 53 tasks successful |
| `npx prettier --check .` | clean |
| `node scripts/engineering-control/check-planning-docs.mjs` | OK (233 files) |
| `node --test scripts/validate-workspace.domains.test.mjs` | 28 of 28 |
| `domains/trust-risk` unit | 71 files, 1221 tests passed |
| `domains/trust-risk` contract | 8 files, 146 tests passed |
| `domains/trust-risk` integration | 42 files, 751 tests passed |
| `apps/api` unit | 64 files, 1387 tests passed |
| `apps/api` integration | 101 files, 929 passed, 1 todo |
| `apps/worker` unit / integration | 15 files, 102 / 19 files, 94 passed |
| `platform/events`, `platform/retention`, `platform/database` unit | 9/54, 9/81, 25/407 passed |
| `platform/database` `node dist/cli.js validate` | OK: 106 migrations (0001..0106) |
| `node scripts/reconcile.mjs --sync` | progress report regenerated (FIX-RISK-011 in progress) |

Not run here: the full monorepo `turbo run test` across every package (the touched packages and their consumers were run), the CI pipeline itself, and any client application suite (no client changed).

### 7.3 Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | Migrations `0105`, `0106` and system actor registry 35: renumber if another lane lands first | lead |
| H-2 | OD-RISK-011-01: any signal that needs a number (repeated authorization failures within a window) | founder |
| H-3 | OD-W6-22 option B: any consequence of a signal needs a founder-approved policy and its own amendment | founder |
| H-4 | OD-W6-14: retention periods of the two deferred classes | founder |
| H-5 | FIX-COM-004 completion: re-run the consumer suites if a payment payload gains a version | FIX-COM-004 |

## 8. Completion record

**Status: IN PROGRESS on this branch** (not DONE: the requirement is completed by the pull request that merges it, after review).

## Review round (independent HIGH review: no blocker or major; two minors, four notes)

| Finding | Change |
| --- | --- |
| MINOR-1 (the completing pull request must set DONE) | Done in the pull request itself once its number is known: bare `**Status:** DONE`, the ledger row, `reconcile.mjs --sync` |
| MINOR-2 (`CAPTURED_AFTER_AUTHORIZATION_FAILURE` was derived for a failure that happened after the capture) | `signalsFor` derives it only when the failure's `occurred_at` is at or before the capture's (one clock, Commerce's), still independent of arrival order; test "review MINOR-2" in `fraud-signal.test.ts`; break-by-hand BH-R1 (the time check off: that test fails); specification amendment and D-2 reworded |
| NOTES | A version 2 event is refused by the runner (its own tests); the per-work-order facts read is unbounded but indexed and small; ops-agent access is held by the grant and the authorization matrix; migration numbers and registry version are renumbered at merge |
