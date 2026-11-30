# G-ECO-DEL-1 plan: the Ecosystem held report in the ADR-0017 account-deletion run (reporting half)

Status: Phase 1 plan, 2026-11-29. Branch `req/FIX-ECO-001-erasure-report`, cut from `train/2-base` (`de5cc413`), which already holds the Service Execution (G-SVC-DEL-1) and Operations (G-OPS-001-1) held reports.

Gap: G-ECO-DEL-1 (`docs/execution/wave-5/founder-decisions-needed.md`). The register says "at minimum a Ecosystem participant that REPORTS each table as held under its class in the deletion run, on the shape of G-SVC-DEL-1"; founder round 31 decided that reporting half for Service Execution and Operations. This change builds the same reporting half for Ecosystem on the lead's brief; the erasure half stays open and blocks real customers.

Sources read: `docs/implementation/G-SVC-DEL-1-plan.md` (section 2, the shared report shape); `docs/implementation/FIX-OPS-001-erasure-report-plan.md` (the model this change copies, section 11 especially); the Operations code (`domains/operations/src/application/commands/erasure-held-report.ts`, its unit and integration tests, `src/contracts/application.ts`, the file-limited import allowance in `boundary-scan.test-support.ts`); `platform/retention/src/registry.ts` (the eleven Ecosystem classes) and `erasure-coverage.contract.test.ts`; `platform/database/migrations/0094_ecosystem-foundation.sql` (tables and guards); `docs/runbooks/account-erasure.md`; `docs/execution/wave-10/founder-decisions-needed.md` (OD-W10-04, OD-W10-07); `docs/requirements/wave-10/FIX-ECO-004.md`.

## 1. Facts verified in code

- F-1. The `ecosystem` schema has eleven tables (`0094_ecosystem-foundation.sql`): `partners`, `partner_organizations`, `integrations`, `webhook_endpoints`, `integration_credential_refs`, `partner_entitlements`, `webhook_deliveries`, `external_identifiers`, `external_catalog_refs`, `sync_checkpoints`, `aggregate_operations`.
- F-2. The retention registry holds eleven classes owned by `@fixora/domain-ecosystem`, one per table, all `deferred` (`registry.ts`, the FIX-ECO-001 D-17 block): ten record classes blocked by `OD-W10-07 (counsel annex when a real partner exists; FD-14 follow-up F-4)` and `ecosystem-aggregate-operation` blocked by `FIX-ECO-002 (the expiry operation and its worker binding; FIX-ECO-001 plan section 7)`. So today every row of the report is `HELD`; none is `EXPIRES`.
- F-3. Guards: `partners`, `partner_organizations`, `webhook_endpoints` are append only (`<table>_append_only`); the other seven entity tables refuse DELETE (`<table>_no_delete`); every one refuses TRUNCATE. `aggregate_operations` has no DELETE guard (its class will expire it).
- F-4. What Ecosystem holds about a person: staff user ids by reference only (`partner_entitlements.granted_by_user_id`, `revoked_by_user_id`), kept anonymous like an audit actor (FD-14 statements 2 and 3); the rest is company data. No row names a homeowner or a property (OD-W10-04 A). `webhook_deliveries` holds no payload today.
- F-5. The domain has no application layer (`src/application/.gitkeep`), no `./application` export, `consumes: []` in the manifest and an events entry that exports nothing. The import scan allows `platform-database`, `platform-errors`, `shared-types` only, for every file.
- F-6. `checks.ts` already exports `isUuid` and `isVersionNumber` with the same rules as Operations'.
- F-7. System-actor registry: version 29 on this base (28 Service Execution, 29 Operations). The brief reserves 30 and 31 for session B and 32 for session A's Commerce report; Ecosystem takes 33. No test requires contiguous versions (`system-actors.contract.test.ts` checks `since <= version` only).
- F-8. `erasure-coverage.contract.test.ts` marks `ecosystem` exempt (`GAP('G-ECO-DEL-1')`); a held reporter needs `ACCOUNT_ERASURE_REQUESTED` in the manifest and a registered consumer actor `ecosystem.erasure-held-report`.

## 2. Decisions

- D-1. Copy the Operations participant unchanged in behaviour: consumer `ecosystem.erasure-held-report` on `ACCOUNT_ERASURE_REQUESTED` v1, under the router's `consumeOnce` on the event id, then the inner `consumeOnce` under `ecosystem.erasure-held-report.intent` keyed by an RFC 4122 version 5 uuid of `intent_id:generation` in a fixed name-space of this consumer, then one audit row. Rejected: the outer claim alone (a republished envelope would write a second row; Operations plan R-4 and QB-2 want the participants to agree).
- D-2. The report is the shared shape of G-SVC-DEL-1 section 2 (`account-erasure-held.v1`, domain `ecosystem`, `erased: 0`, tables built from `RETENTION_CLASSES` filtered to `@fixora/domain-ecosystem` in registry order; `HELD` with `blocked_by` verbatim, `EXPIRES` with `window` verbatim; an empty set throws). No count, row id, content or period.
- D-3. File placement: `src/application/commands/erasure-held-report.ts` (the workspace layout requires `commands`, `queries` or `ports`) and a new `./application` entry `src/contracts/application.ts` with `createEcosystemWorker`. Rejected: a shared participant package across domains (an architecture change; three copies of one small function are accepted until an ADR says otherwise).
- D-4. Imports: `event-types`, `platform-audit`, `platform-events`, `platform-idempotency`, `platform-retention` are allowed in `src/application/**` and `src/contracts/application.ts` only (the Operations file-limited allowance); the model, repositories and public contract stay on the three packages. The scan also learns side-effect and dynamic imports, as Operations'.
- D-5. System actor `ecosystem.erasure-held-report`, kind `consumer`, owner `ecosystem` (the domain directory, as G-SVC-DEL-1's actor: this is a cross-domain register gap, not a FIX-ECO-001 requirement item), since 33, registry version 33 (gap 30 to 32 reserved for sessions B and A; the lead renumbers at the train if needed).
- D-6. No migration, no registry value or reason changed, no guard touched.
- D-7. Worker: `apps/worker` gains `@fixora/domain-ecosystem` and spreads `createEcosystemWorker().consumers` after the Operations report.

## 3. Acceptance mapped to tests

| Criterion | Test |
| --- | --- |
| Report shape, registry order, HELD verbatim | unit `erasure-held-report.test.ts` "the report is exactly the shared shape" |
| Derived from the registry; other owners never listed | unit "derived from the registry" |
| Active class becomes EXPIRES with its window | unit "an active class is EXPIRES" |
| No person, count or content | unit "no personal or row-level field" |
| Empty set refused | unit "an empty Ecosystem class set is refused" |
| Strict payload | unit "the payload is read strictly" |
| One row per delivery, exact audit row, no ecosystem row changed | integration "one delivery writes one audit row" (row counts of all eleven tables with seeded rows naming the user) |
| Redelivery and same intent and generation write nothing; generation 2 reports again | integration "a redelivery and a new envelope ..." |
| Report tables equal the ecosystem schema | integration "table set equals every table of the ecosystem schema" |
| Failed audit write rolls back both claims | integration "a failed audit write rolls back" |
| Guards untouched | integration "the DELETE guards still refuse" |
| Each delivery valid against the registered contract | integration `deliver` runs `validateEvent` with `loadEventContracts` first |
| Coverage row | `platform/retention/src/erasure-coverage.contract.test.ts` (`ecosystem` held-report) |
| Worker composition | `apps/worker/src/bootstrap.integration.test.ts` consumer list |
| Import allowance by file | `boundary.test.ts` probes |

## 4. Open items and caveats

- O-1. The erasure half of G-ECO-DEL-1 stays open: the counsel annex OD-W10-07 and the domain's retention rule. Account erasure is not activated for real people.
- O-2. Staff ids on entitlements are kept by reference and anonymous like audit actors; the report states the table held and does not say whether a given person appears.
- O-3. FIX-ECO-004 payload contract: no delivery stores a payload today (F-4). If FIX-ECO-004 or later ever stores a delivery payload, or an inbound payload, that can carry personal text, this report alone is not enough: a participant must erase or tombstone it, and FIX-ECO-004 must say so.
- O-4. Whether the owner ratifies building the reporting half now (the register left it to the owner, session A to ask).
- O-5. Actor version 33 assumes 30 to 32 land first.

## 5. Out of scope

Erasure of any Ecosystem row, relaxing guards, the FIX-ECO-002 expiry operation, any API route, any event publication, any registry change.

## 6. Implementation record (2026-11-29)

Built as planned. No migration; no guard relaxed; no retention value or reason changed.

**Files.**

- `domains/ecosystem/src/application/commands/erasure-held-report.ts` (new; replaces `src/application/.gitkeep`): `heldReportRequestOf`, `ecosystemHeldReport(registry, request)`, `intentClaimKey` (name-space `4e09a243-77c8-49dc-ae34-7b44caf1dba9`, never changed), `createEcosystemConsumers(runtime)`.
- `domains/ecosystem/src/contracts/application.ts` (new, `./application` export): `createEcosystemWorker({ systemActors?, retention? })` and the report names.
- `domains/ecosystem/src/contracts/events.ts`: `CONSUMED_EVENT_TYPES.ACCOUNT_ERASURE_REQUESTED`; `manifest.yaml` `consumes` gains it; `package.json`: the `./application` export, dependencies `@fixora/event-types`, `@fixora/platform-audit`, `@fixora/platform-events`, `@fixora/platform-idempotency`, `@fixora/platform-retention` (moved from devDependencies).
- `domains/ecosystem/src/infrastructure/repositories/boundary-scan.test-support.ts` and `boundary.test.ts`: the file-limited allowance (D-4), side-effect and dynamic imports scanned, probes for each file class.
- `domains/ecosystem/src/contracts/public.contract.test.ts`: the events entry export list and the new `./application` export list.
- `apps/worker`: dependency `@fixora/domain-ecosystem`; `bootstrap.ts` spreads `createEcosystemWorker().consumers` after the Operations report; `bootstrap.integration.test.ts` names the consumer.
- `contracts/schemas/system-actors.json`, `platform/events/src/actors.ts`: version 29 to 33, one entry `ecosystem.erasure-held-report` (actor id `980b70fd-d8a7-4766-897f-4d6cf36f19e0`, kind `consumer`, owner `ecosystem`, since 33).
- `platform/retention/src/erasure-coverage.contract.test.ts`: `ecosystem` from exempt to `held-report`.
- `pnpm-lock.yaml`: the workspace link edges only (hand-written in the Operations form: `pnpm install` cannot re-run its supply-chain check offline on a changed lockfile, see open item 1).
- Docs: `docs/runbooks/account-erasure.md` (the Ecosystem paragraph with the staff-id and payload caveats, the expected-domain list, the watch line), `docs/04-domains/13-ecosystem.md` (dated amendment), `docs/execution/wave-5/founder-decisions-needed.md` (G-ECO-DEL-1 "reporting half built, erasure half open" line), `docs/requirements/wave-10/FIX-ECO-004.md` (hand-off item on stored payloads), `platform/retention/README.md`, `domains/ecosystem/README.md`.

**Tests.** Unit `erasure-held-report.test.ts`: 10 (package 60 to 71 with the new contract test). Contract `public.contract.test.ts`: 6. Integration `erasure-held-report.integration.test.ts`: 5 (seeded rows in all eleven tables, the staff member granting and revoking; counts unchanged; redelivery `duplicate`, same intent and generation `skipped`, generation 2 a second report; table set equals `information_schema.tables` of `ecosystem`; failing audit write rolls back both claims; DELETE guards of the ten entity tables still refuse by name). Package integration 45 of 45 (was 40).

**Break by hand** (committed first, each restored by `git checkout`, tree clean afterwards), 8 of 8 caught: M1 drop `ecosystem-sync-checkpoint` from the owner filter (unit 1, integration 1); M2 remove the inner intent claim (integration 1); M3 add `user_id` to `after` (unit 1, integration 1); M4 remove the empty-list throw (unit 1); M5 insert an `aggregate_operations` row in the handler (integration 1, row counts); M6 `ecosystem` back to exempt in the coverage test (coverage 1: the manifest now consumes the event); M7 a type import of `@fixora/platform-audit` in `partner-repository.ts` (boundary 1); M8 `trigger: 'OTHER'` in the fixture (integration 4, `EVENT_PAYLOAD_INVALID /payload/trigger`).

**Count pins.** System-actor registry version 29 to 33, entries 73 to 74 (no test pins the entry count). Worker consumer list: `ecosystem.erasure-held-report` added to the `arrayContaining` list (no total pinned). Ecosystem public contract: events export list `[]` to `['CONSUMED_EVENT_TYPES']`, new `./application` export list. Not affected: API routes, permissions, staff routes, published operations, tables, retention classes (still eleven Ecosystem classes), migrations, port-graph edges.

**Open items.** (1) `pnpm install --frozen-lockfile` passes on the branch, with and without `--offline`, and changes nothing in the tree (re-checked in the review fix round, 2026-11-29). The first offline attempt failed only because the supply-chain policy check had not yet verified the changed lockfile; once verified it passes offline. (2) Actor version 33 assumes 30 to 32 land first; the lead renumbers at the train if not. (3) O-3 and O-4 above stand.

**Review fix round (2026-11-29; review of `53a01a34`, no blockers, four low findings).**

- Finding 1: unit test "an upper-case user id is written lower-case as the audit resource id". Break by hand: removing `lower()` on `user_id` fails it.
- Finding 2: integration test "an injected system-actor registry reaches both the consumer and the audit writer" (the key under an actor id only the injected registry holds). Break by hand: passing `{}` to `recordAuditEvent` instead of the injected registry fails it.
- Finding 3: the import scan reads single-quoted, double-quoted and template-literal specifiers (`IMPORT_SPECIFIER`), and a parenthesis only after `import`, never after a dot or identifier character; probes cover both new forms and the non-matches (`Array.from('abc')`, `loader.import('pg')`, `reimport`, a computed template specifier, an own module). Break by hand: the old pattern fails the boundary probe test.
- Finding 4: the runbook names the `aggregate_operations` blocker (FIX-ECO-002); FIX-ECO-004 Required reading names the manifest's `consumes`; open item (1) corrected as above.

Counts after the round: unit 72 (was 71), integration file 6 (was 5), package integration 46.
