# FIX-OPS-001 follow-up: the Operations held report in the ADR-0017 account-deletion run (G-OPS-001-1, reporting half)

**Status:** Built on the branch (implementation record in section 11). Not pushed; not merged.
**Branch:** `req/FIX-OPS-001-erasure-report`, worktree `/Users/nawaz/projects/fixora-wt-opsrep`, cut from `origin/train/2026-12-01` at `47a323b3`. Not pushed (the lead pushes).
**Decision that binds:** founder round 31 (2026-11-29; `docs/01-business/founder-decisions/founder-round-31.md`, on branch `docs/founder-round-31` at `ae079ac2`, not yet on the train): "G-SVC-DEL-1 and G-OPS-001-1 ... build the reporting now. The deletion run reports each Service Execution and Operations table as held and under which class. Nothing is erased and no retention period is named; erasure waits for counsel on FD-14 and OD-W5-11. Both gaps stay registered as blocking real customers until erasure is decided and built." Also binding: OD-W8-12 A (founder round 23: a deferred class for every `operations` table, Operations joins the ADR-0017 participant contract, no period), ADR-0017, ADR-0011 (T3, E1), ADR-0012 (system actors).
**Shared shape:** adopted unchanged from Service Execution's plan (`docs/implementation/G-SVC-DEL-1-plan.md` section 2, branch `req/G-SVC-DEL-1-held-report` at `6cfbdf0c`), approved by session A. Section 2 below restates it for Operations and says what does and does not fit.
**Review tier:** HIGH (privacy: a new consumer of an account-deletion event, an audit record about a person's erasure, a retention registry text change).

## 1. Facts read in code (train head `47a323b3`)

| Item | Finding |
| --- | --- |
| The participant contract | There is no participant type or interface in code. ADR-0017 participants are event consumers: Engagement's `domains/engagement/src/application/commands/erasure.ts` (four consumers, a tombstone table, a hard-delete pass) is the only follow-the-account participant. **No existing "held report" shape exists anywhere** (Engagement keeps suppressions and audit rows but reports nothing about them; its `engagement.erasure.deleted` audit row carries per-table counts of what it deleted). The shape is therefore new, and is the one agreed with session B |
| The trigger | `ACCOUNT_ERASURE_REQUESTED` v1 (`contracts/events/customer-identity/account_erasure_requested.v1.schema.json`): `intent_id`, `generation`, `user_id`, `trigger` (`ACCOUNT_DELETION`), `requested_at`; `additionalProperties: false`. Published by Customer & Identity when it records the account's intent; republished with the next generation on a re-open. Today nothing is due in any environment (the delay is the runbook's last switch), so a consumer of it is inert |
| Operations domain today | `domains/operations` has repositories and a type-only public contract; `src/application/` is empty (`.gitkeep`); `src/contracts/events.ts` is `export {}`; `manifest.yaml` `consumes` lists the seven section-10 events and not `ACCOUNT_ERASURE_REQUESTED`; no app depends on `@fixora/domain-operations`; `fixora-worker` composes nothing of Operations |
| The eight tables (migration `0095_operations-foundation.sql`) | `ops_queues`, `ops_cases` (`subject_type`, `subject_id`), `ops_assignments` (`assignee_user_id`, `assigned_by_user_id`), `ops_escalations` (`escalated_by_user_id`), `internal_notes` (`author_user_id`, free `body_text`, RESTRICTED), `manual_actions` (`target_type`, `target_id`, `proposed_by_user_id`, `authorized_by_user_id`), `slas` (refuses every row), `runbook_references`. Every table refuses DELETE and TRUNCATE |
| Their classes (`platform/retention/src/registry.ts`, `operationsRecord`) | Eight `deferred` classes, owner `@fixora/domain-operations`: `operations-queue`, `operations-case`, `operations-assignment`, `operations-escalation`, `operations-internal-note`, `operations-manual-action`, `operations-sla`, `operations-runbook-reference`, each `blockedBy: 'OD-W8-12 period (founder with counsel; FD-14 follow-up F-4)'`. `domains/operations/src/infrastructure/repositories/retention.test.ts` already holds every table of the migration to exactly one class, all deferred |
| Audit | `platform/audit/src/record.ts`: `after` is JSON, at most 16 384 bytes; resource `{ type, id }`. The staff audit read (`platform/audit/src/read.ts`) never selects `after_summary` |
| System actors | `contracts/schemas/system-actors.json` and its mirror `platform/events/src/actors.ts`, registry version 27 on the train. A consumer's actor key is its consumer name |
| Consumer markers | `consumeOnce` (`platform/idempotency/src/consume.ts`) claims one marker per consumer name and event id in `platform.idempotency_records`, inside the consumer's transaction; markers live under the active `consumer-dedupe-marker` class (FD-14 statement 8: 30 days) |

## 2. The report (shape of G-SVC-DEL-1 section 2, adopted unchanged)

One consumer, `operations.erasure-held-report`, on `ACCOUNT_ERASURE_REQUESTED` v1, run by the worker's router through `consumeOnce`. In that transaction it writes exactly one `platform.audit_events` row and nothing else: no `operations` row is read or written, no outbox event, no deletion.

| Field | Value |
| --- | --- |
| `actor_type`, `actor_id` | `system`, the registered actor `operations.erasure-held-report` |
| `action` | `account-erasure.held` (the same for every participant) |
| `resource_type`, `resource_id` | `user`, the payload's `user_id` |
| `before_summary`, `reason` | null |
| `correlation_id` | the event's correlation (the router continues it) |
| `after_summary` | the JSON below |

```json
{
  "report": "account-erasure-held.v1",
  "domain": "operations",
  "intent_id": "<payload intent_id>",
  "generation": 1,
  "erased": 0,
  "tables": [
    {
      "table": "operations.ops_queues",
      "retention_class": "operations-queue",
      "disposition": "HELD",
      "blocked_by": "OD-W8-12 period (founder with counsel; FD-14 follow-up F-4)"
    }
  ]
}
```

- `tables` is built at run time from `RETENTION_CLASSES` filtered by `owner === '@fixora/domain-operations'`, in registry order; never a literal list in the domain source. A `deferred` class gives `disposition: "HELD"` with `blocked_by` copied verbatim; an `active` class gives `disposition: "EXPIRES"` with `window` copied verbatim. No value the registry does not hold is written, so no period is named.
- `erased` is always 0 here.
- Ids and registry codes only: no row id, no row count, no subject or target, no note text, no name. Size for eight tables: about 1.6 KB.

**What fits Operations and what does not (as asked):**

- **All eight tables have a class, all deferred.** Every entry is `HELD` with the same `blocked_by` (OD-W8-12). No Operations table today has an `active` class, so `EXPIRES` is unreachable for Operations; the builder still handles it, because the shape is shared and the registry may activate a class later (that change would then report `EXPIRES` with its window without a code change). No Operations table lacks a class (the existing D-13 test), and the new integration test (section 6) equals the report's table set to `information_schema.tables WHERE table_schema = 'operations'`, so a future table without a class fails the build.
- **`operations.slas` refuses every row** (OD-W8-05). It is still reported `HELD` under `operations-sla`: the report is per table, not per row, and states the table's class. Not a misfit; noted so a reader does not take it as a claim that SLA rows exist.
- **`operations.internal_notes` free text.** A note may name a person in its text, which no erasure by user id can find (FIX-OPS-001 D-12). The shape has no field for that and none is added: the report says the table is held, which is true of every note; the free-text caveat stays in the runbook and in G-OPS-001-1. Adding a per-table caveat code would change the shared shape (question QB-3 for session B, informational only; no change proposed).
- **Rows that refer to the person indirectly** (a case whose subject is the person's work order; a manual action whose target is the person's home) are held like every other row of their table. The per-table report makes no claim about which rows concern the person, so it gives no false assurance either way. Not a misfit.
- **The domain field is `operations`** (the directory and schema name), the consumer `operations.erasure-held-report`.

## 3. Decisions

| Id | Decision | Pick | Rejected |
| --- | --- | --- | --- |
| R-1 | Trigger | `ACCOUNT_ERASURE_REQUESTED` v1 only (it carries the intent and generation; a re-open republishes it) | Also `USER_DELETION_DUE` (a second report with no intent id); the Trust & Risk decisions (Operations takes no part in veto or clearance; the data is held either way) |
| R-2 | Where the report is recorded | One `platform.audit_events` row per delivery (shared shape) | A shared table `platform.erasure_held_reports` (needs a migration and its own retention class, B's alternative B); a new event (not in the catalog; none may be invented); a log line (non-authoritative) |
| R-3 | Per-person facts | None: per table, never per row; the consumer reads no `operations` row | Row counts by user-id columns (reads CONFIDENTIAL columns for no decided purpose, misses indirect references and note text, and a 0 reads as "nothing held"); row ids (unbounded, and re-derivable by the erasure half) |
| R-4 | Idempotency on `intent_id`, `generation` and `domain` (lead instruction) | Two claims in the one transaction: the router's `consumeOnce` on the event id (as every consumer), and inside the handler a second `consumeOnce` under the operation namespace `operations.erasure-held-report.intent` whose key is a name-based UUID (v5, a fixed namespace UUID of this consumer) of `intent_id` and `generation`. The domain is the consumer namespace. A republished envelope with a new event id for the same intent and generation then writes nothing. No migration (markers are `platform.idempotency_records` rows). Limit, stated in the runbook: markers expire with the `consumer-dedupe-marker` class (30 days), after which a republish of the same generation would write a second, identical report | Event id only (B's section 1 item 4: a re-published envelope with a new id would write a second report); a read of earlier audit rows before writing (production code would select `after_summary` JSON, which the audit package's reader deliberately never does) |
| R-5 | Validation | The router already validates against the registered schema (ADR-0011 E1). The handler re-checks `intent_id` and `user_id` as UUIDs and `generation` as a positive safe integer, and throws `TypeError` otherwise (retries and parks, as Engagement) | Silent skip |
| R-6 | An empty held list | If the registry has no class owned by `@fixora/domain-operations`, the builder throws (the delivery fails and is recorded in `platform.job_failures`): a report must never state that nothing is held | Writing a report with `tables: []` |
| R-7 | Where the code lives | `domains/operations/src/application/erasure-held-report.ts` (pure builder `operationsHeldReport(registry, payload)` and `createOperationsConsumers(runtime)` returning the one consumer), exposed through a new `./application` export (`src/contracts/application.ts`), as Engagement's | A shared builder in `@fixora/platform-retention` (one implementation for both domains; question QB-1, not built now because session B's plan keeps a builder per domain) |
| R-8 | Runtime | Minimal: `{ audit(tx, input), actorId(key), clock }`, injected by the worker, as Engagement's runtime. No repository, no port to another domain | Importing `@fixora/platform-audit`'s writer inside the domain without injection |
| R-9 | System actor | `operations.erasure-held-report`, kind `consumer`, owner `G-OPS-001-1`, a fresh fixed UUID, `since: 29`; registry version 29 (session B takes 28; lead instruction) | Reusing another actor |
| R-10 | Who reads the row | Engineer and runbook by SQL (below). The staff audit read lists the row by action and resource but withholds `after_summary`, as for every row; it becomes readable through the OD-PLAT-009-01 per-row reveal (FIX-OPSW-012 / FIX-MGMT-013). **No special case** in `platform/audit/src/read.ts` (lead instruction) | Showing `after_summary` for this action |

Runbook query: `SELECT occurred_at, actor_id, after_summary FROM platform.audit_events WHERE action = 'account-erasure.held' AND resource_type = 'user' AND resource_id = $1 ORDER BY occurred_at`.

## 4. How the erasure half stays blocked

- **No DELETE guard changes.** Migration `0095` is untouched; every `operations` table still refuses DELETE and TRUNCATE. No `operations` row is read or written by the consumer (proved by row counts, section 6).
- **No erasure pass, tombstone or job.** Nothing is scheduled; the worker start-up test that no erasure or hard-delete job is scheduled keeps holding for Operations.
- **No retention change.** All eight classes stay `deferred`, blocked by OD-W8-12; the OD-W8-12 placeholder (register) stands as written. Only the registry's reason text is corrected from "no Operations account-erasure participant exists yet (G-OPS-001-1)" to "the Operations participant reports these records held and erases nothing (G-OPS-001-1)"; the D-13 test (`OD-W8-12 ... never purged automatically`) still holds.
- **The runbook precondition stays.** `docs/runbooks/account-erasure.md`, "Before step 4 for real users (FIX-OPS-001 ...; G-OPS-001-1)": rewritten to say the participant now reports held tables and erases nothing, and that erasure must still not be activated for real users while G-OPS-001-1's erasure half is open. The report is evidence of what is kept, never a signal that activation is safe.
- **The register stays open.** G-OPS-001-1 gains a line "Decided in part, founder round 31 (2026-11-29): the reporting half is built by this change; the erasure half (relaxing the guards under ADR-0017, the rule for notes naming a person, the privacy-export section after OD-W8-07) stays open and blocks real customers." The FIX-OPS-004 hand-off checkbox is amended the same way (the participant's erasure half only).
- **No veto path.** Operations does not consume the Trust & Risk decisions and cannot hold up or speed up Identity's erasure.

## 5. Files to touch

- `domains/operations/src/application/erasure-held-report.ts` (new), its unit test, its integration test; `src/contracts/application.ts` (new export); `src/contracts/events.ts` (`CONSUMED_EVENT_TYPES.ACCOUNT_ERASURE_REQUESTED`); `package.json` (export `./application`; dependencies `@fixora/event-types`, `@fixora/platform-audit` (types), `@fixora/platform-idempotency`, `@fixora/platform-retention` moved from devDependencies); `manifest.yaml` (`consumes` gains `ACCOUNT_ERASURE_REQUESTED`); the domain `boundary.test.ts` import allowance if it pins platform packages; `README.md`.
- `docs/04-domains/11-operations.md`: a dated amendment (2026-11-29, G-OPS-001-1, founder round 31) for section 10 (consumed event) and the report.
- `contracts/schemas/system-actors.json`, `platform/events/src/actors.ts` (version 29, one entry).
- `apps/worker`: `package.json` (dependency `@fixora/domain-operations`), `bootstrap.ts` (compose `...operations.consumers` with the audit writer and actor registry), its pinned tests.
- `platform/retention/src/registry.ts` (the OD-W8-12 reason text only), `platform/retention/README.md` (line 38).
- `docs/runbooks/account-erasure.md` (the Operations line, the query, the `platform.job_failures` name `event-consumer:operations.erasure-held-report`, the 30-day marker limit of R-4).
- `docs/execution/wave-8/founder-decisions-needed.md` (G-OPS-001-1 line); `docs/requirements/wave-8/FIX-OPS-004.md` (hand-off checkbox); `docs/implementation/FIX-OPS-001-plan.md` (a dated note under section 7 pointing here).
- `pnpm-lock.yaml` (workspace dependency edges; `pnpm install --frozen-lockfile --offline` after a lock update by `pnpm install --offline`).
- Not touched: `platform/database/migrations`, `platform/audit`, Customer & Identity, Trust & Risk, `contracts/api`, the event registry and catalog (the event exists; only consumption is new).

**Migration: none.** The audit row, the consumer markers and the classes already exist; no guard is relaxed; no tombstone is kept. No number is taken.

## 6. Tests

| Test | What it proves | Can fail by |
| --- | --- | --- |
| Unit `erasure-held-report.test.ts` | The builder returns the exact shape (`toEqual` on the whole object): `report`, `domain`, `intent_id`, `generation`, `erased: 0`, eight tables in registry order, each `HELD` with the registry's `blocked_by` verbatim; an injected active class gives `EXPIRES` with its `window` verbatim and no `blocked_by`; no other key anywhere (no `user_id`, no count); an empty owner set throws; malformed `intent_id`, `user_id` or `generation` throw | Dropping a table from the filter; adding a key; copying a different field |
| Unit, consumer definition | Name `operations.erasure-held-report`, event type `ACCOUNT_ERASURE_REQUESTED`, versions `[1]` | Renaming |
| Domain integration `erasure-held-report.integration.test.ts` (database `fixora_test_opsrep`, through `with-int-slot.sh`) | One delivery under `consumeOnce` writes one audit row with action `account-erasure.held`, resource `user`/`user_id`, actor the registered id, and the exact `after_summary` (read through the platform audit package's testing reader, never literal `platform.audit_events` SQL in domain tests); with seeded rows in every writable `operations` table (a case whose subject is the user, a note and an assignment by the user, a manual action) every table's row count is unchanged and the outbox count is unchanged; redelivery of the same event writes nothing; a new event id with the same intent and generation writes nothing (R-4); a higher generation writes a second report; the report's table set equals `information_schema.tables` of schema `operations`; a forced audit failure rolls back both markers so the retry writes the row | Removing either claim; writing a row; a table missing a class |
| Worker integration (the existing identity-deletion or deletion-protocol suite, or a new `operations-erasure-report.integration.test.ts`) | `ACCOUNT_ERASURE_REQUESTED` published by Identity's consumer reaches `operations.erasure-held-report` through the router; one report row; no Operations job scheduled | Not composing the consumer |
| Contract | `system-actors.contract.test.ts` (registry equals mirror, version 29); `validate-workspace` domain rules (`consumes` in the registry); the domain public contract test for the new export | Mirror drift |
| Architecture (whole suite) | No other domain imported; no literal foreign-schema SQL in domain source | A cross-domain import |

Break by hand (commit before each, restore after): drop one table from the owner filter (unit and the schema-equality integration test fail); add `user_id` to `after` (unit `toEqual` fails); remove the inner intent claim (the new-event-id test fails); insert a DELETE of a case in the handler (the guard raises and the row-count test fails); remove the empty-list throw (unit fails).

## 7. Count pins to recompute

- `contracts/schemas/system-actors.json` and `platform/events/src/actors.ts`: version 29, one entry (B owns 28; the lead resolves the order at the train).
- `apps/worker/src/bootstrap.integration.test.ts`: the consumer list (one more on `ACCOUNT_ERASURE_REQUESTED`) and `apps/worker/src/bootstrap.test.ts`; `apps/worker/src/consumers.integration.test.ts` if it pins the route set.
- `scripts/validate-workspace.*.test.mjs` (no new package; the domain `consumes` check); run `node --test scripts/*.test.mjs`.
- The architecture suite whole (`pnpm --filter @fixora/architecture-tests run test`, `pnpm test:architecture`).
- Not affected: API routes, permissions, staff routes, published operations, tables, retention classes, migration lists.

## 8. Checks to run (filtered)

`pnpm --filter @fixora/domain-operations... build typecheck lint test test:contract` and `pnpm --filter @fixora/worker...` the same (concurrency 2); `pnpm format:check`; `pnpm contracts:validate`; `pnpm events:validate`; `pnpm db:validate`; `node scripts/engineering-control/check-planning-docs.mjs`; the architecture suite whole; integration through the slot script for `domains/operations` and the touched worker files only.

## 9. Risks

- **False reassurance.** A report could be read as "Operations is covered". Mitigated by the runbook wording and the open register line; the report says HELD, `erased: 0`.
- **Audit rows outlive erasure.** The row keeps the internal user id and the intent id, which Identity's erasure makes anonymous like every audit row (FD-14 statements 2 and 3); it holds no content.
- **Shared-file collisions.** Session B edits the same system-actor files and the same worker bootstrap and pins; versions 28 and 29 are fixed by the lead. Lanes that later build FIX-OPS-002 to 004 create `domains/operations/src/application` runtime and `package.json` edits: this change keeps its runtime to one file so they can absorb it.
- **A parked delivery.** A failing report consumer does not block Identity; it shows as `event-consumer:operations.erasure-held-report` in `platform.job_failures` (runbook watch list).
- **Founder round 31 is on an unmerged branch.** The plan cites it; it must reach the train before or with this change.

## 10. Open questions

For the lead:
- **QL-1.** Founder round 31 is on `docs/founder-round-31`; confirm it merges before this change, or cite it as pending.
- **QL-2.** Is this tracked as a catalog row or as a FIX-OPS-001 follow-up with no status change? The plan changes no requirement `**Status:**`.
- **QL-3.** R-4's inner claim is an engineering mechanism for the instructed idempotency; confirm session B uses the same (otherwise the two participants differ on a republished envelope).

For session B (no shape change proposed; the shape is adopted as is):
- **QB-1.** Keep one builder per domain (as both plans now do), or move `heldReportFor(owner, payload)` into `@fixora/platform-retention` later so the shape has one implementation? Until then each domain's unit test pins the full shape by `toEqual`.
- **QB-2.** Your section 1 item 4 dedupes on the event id only; the lead asked for idempotency on intent, generation and domain. Will you add the same inner claim as R-4 (namespace `service-execution.erasure-held-report.intent`, v5 key of `intent_id` and `generation`)?
- **QB-3.** Operations has free-text notes the report cannot describe; does any Service Execution table hold free text naming a person? If so, both keep the caveat in the runbook and the register, not in the shape.

## 11. Implementation record (2026-11-29)

Built as planned, with the deviations below. No migration; no guard relaxed; no retention value changed.

**Files.**

- `domains/operations/src/application/commands/erasure-held-report.ts` (new): `heldReportRequestOf` (payload check, R-5), `operationsHeldReport(registry, request)` (the builder, R-6), `intentClaimKey` (RFC 4122 version 5 of `intent_id:generation` in a fixed name-space UUID of this consumer, R-4), `createOperationsConsumers(runtime)` (the one consumer; the router's `consumeOnce` on the event id, then the inner `consumeOnce` under `operations.erasure-held-report.intent`, then one audit row).
- `domains/operations/src/contracts/application.ts` (new, `./application` export): `createOperationsWorker({ systemActors?, retention? })`, which composes `recordAuditEvent` (with the test registry when given), `SYSTEM_ACTORS` and `RETENTION_CLASSES`; and the report names.
- `domains/operations/src/contracts/events.ts`: `CONSUMED_EVENT_TYPES.ACCOUNT_ERASURE_REQUESTED`. `manifest.yaml` `consumes` gains it. `package.json`: the `./application` export; dependencies `@fixora/event-types`, `@fixora/platform-audit`, `@fixora/platform-events`, `@fixora/platform-idempotency`, `@fixora/platform-retention` (moved from devDependencies).
- `domains/operations/src/infrastructure/repositories/boundary-scan.test-support.ts`: those five platform packages are allowed in `src/application/**` and `src/contracts/application.ts` only; the domain model, the repositories and the public contract stay on `platform-database`, `platform-errors` and `shared-types` (review finding 3; `boundary.test.ts` probes a repository, the model and `contracts/public.ts` importing `@fixora/platform-audit` and holds each refused). No other domain and no vendor package anywhere; the SQL-text scan is unchanged.
- `apps/worker`: dependency `@fixora/domain-operations`; `bootstrap.ts` spreads `createOperationsWorker().consumers` after Engagement's erasure consumers.
- `contracts/schemas/system-actors.json` and `platform/events/src/actors.ts`: version 27 to 29, one entry `operations.erasure-held-report` (actor id `83821baa-82e7-45ac-a927-6eed02a7b5c9`, kind `consumer`, owner `FIX-OPS-001`, since 29).
- `platform/retention/src/registry.ts`: the OD-W8-12 placeholder reason text only ("the Operations participant reports these records held and erases nothing (G-OPS-001-1)"); `platform/retention/README.md` and `domains/operations/README.md` the same.
- Docs: `docs/runbooks/account-erasure.md` (the report, the query, the 30-day marker limit, the watch line `event-consumer:operations.erasure-held-report`, erasure still not to be activated), `docs/04-domains/11-operations.md` (dated amendment), `docs/execution/wave-8/founder-decisions-needed.md` (G-OPS-001-1 "Decided in part" line; the erasure half stays open), `docs/requirements/wave-8/FIX-OPS-004.md` (hand-off item amended), `docs/implementation/FIX-OPS-001-plan.md` (dated note in section 7).
- `pnpm-lock.yaml`: the workspace link edges only.

**Deviations from the plan.**

1. **File location.** The consumer lives in `src/application/commands/`, not `src/application/` (R-7): the workspace validator requires `commands`, `queries` or `ports` under `application` (`REPO_DOMAIN_LAYOUT`).
2. **System actor owner.** `FIX-OPS-001`, not `G-OPS-001-1` (R-9): the registry schema's `owner` pattern admits a requirement id or a domain directory only. The description names G-OPS-001-1.
3. **Runtime.** `{ audit, systemActors, retention }` (no clock: the audit row's time is the database's). The audit writer is composed inside the domain's `./application` entry (`recordAuditEvent`), as Engagement's composition does, rather than injected by the worker (R-8 rejected that): the worker has no `@fixora/platform-audit` dependency, and adding one only to pass the same function adds an edge for nothing. A suite still injects its own writer through `createOperationsConsumers`.
4. **Worker integration.** No new worker test file: the existing `apps/worker/src/bootstrap.integration.test.ts` pins the consumer name in the composed runner, and the domain integration suite runs the consumer under `consumeOnce` exactly as the router does (the event's correlation, one transaction). The outbox count of section 6 is not asserted in the domain suite (it may not name a `platform` table, and the runtime is given no outbox, so it cannot append).
5. **The DELETE guard test** deletes from every table that holds a row (seeded) and checks the named guard (`<table>_no_delete`, or `<table>_append_only`); `operations.slas` holds no row, so its row trigger cannot fire there, and the schema suite already proves its TRUNCATE guard.

**Tests.** Unit `erasure-held-report.test.ts`: 10 (package 70, was 60 plus the contract test change). Contract `public.contract.test.ts`: 6 (the events entry now exports `CONSUMED_EVENT_TYPES`; a new test pins the `./application` export list). Integration `erasure-held-report.integration.test.ts`: 5 (one row of the exact shape and correlation, row counts of all eight tables unchanged with seeded rows naming the user; redelivery `duplicate`, a new envelope for the same intent and generation `skipped`, generation 2 a second report; table set equals `information_schema.tables` of `operations`; a failing audit write rolls back both claims and the retry writes the row; DELETE guards still refuse). Package integration 45 of 45.

**Break by hand** (committed first, each restored by `git checkout`, tree clean afterwards), 6 of 6 caught: M1 drop `operations-sla` from the owner filter (unit 1, integration 1 fail); M2 remove the inner intent claim (unit 1, integration 3); M3 add `user_id` to `after` (unit 1, integration 1); M4 remove the empty-list throw (unit 1); M5 delete a case in the handler (integration 2: the guard raises); M6 insert a queue row in the handler (integration 4).

**Count pins changed.** System-actor registry version 27 to 29, entries 71 to 72 (no test pins the entry count; `system-actors.contract.test.ts` and `scripts/contracts/system-actors-history.test.mjs` pass). Worker consumer list: `operations.erasure-held-report` added to the `arrayContaining` list of `apps/worker/src/bootstrap.integration.test.ts` (no total is pinned). Operations public contract: the events entry export list `[]` to `['CONSUMED_EVENT_TYPES']`, and the new `./application` export list. Not affected: API routes, permissions, staff routes, published operations, tables, retention classes (still 8 Operations classes), migrations.

**Open items.** (1) `pnpm install --frozen-lockfile` passes on the branch, with and without `--offline`, and changes nothing in the tree (lead check after review). (2) Actor version 29 assumes G-SVC-DEL-1 takes 28; the lead renumbers at the train if the order changes. (3) QL-1 to QL-3 and QB-1 to QB-3 (section 10) stand; Service Execution's builder should use the same inner claim (QB-2) or the two participants differ on a republished envelope.

**Review fix round (2026-11-29; review of `15be83e0`, no blockers).**

- Finding 3: the import allowance is scoped by file as above. Break by hand: a type import of `@fixora/platform-audit` added to `queue-repository.ts` fails `boundary.test.ts`.
- Finding 4: open item (1) corrected as above.
- Finding 2 (fixture part): the integration envelope now takes the registered example's fixed values (`contracts/events/customer-identity/account_erasure_requested.v1.examples.json`: `aggregate_type` `ErasureIntent`, the producer's actor id and `metadata`; `aggregate_id` is the payload's `intent_id`, as in the example), and every delivery is first checked with `validateEvent` against the contracts loaded by `loadEventContracts`, as the router does (ADR-0011 E1); a contract break fails the test before any write. Break by hand: `trigger: 'OTHER'` fails 4 of the 5 tests with `EVENT_PAYLOAD_INVALID /payload/trigger`.

