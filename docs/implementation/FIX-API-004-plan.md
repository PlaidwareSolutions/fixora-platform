# FIX-API-004 - Implementation Record

**Requirement:** `docs/requirements/wave-0/FIX-API-004.md` (optimistic concurrency and version conflict standard; Wave 0, sequence 27 of 41, P0; owner `api`; dependencies FIX-API-001 and FIX-DATA-003, both DONE).
**Branch and PR:** `req/FIX-API-004-version-conflicts`, from `main` `140c473` (after the FIX-API-003 reconciliation, pull request #91).
**Decision rule:** the owner removed the per-requirement plan approval on 2026-10-31 (operating model section 2 step 3). The recommended option of every decision in section 1.2 lies inside the delegated boundary and is adopted by the engineering lead; implementation follows at once on this branch. The owner may object or redirect on this pull request at any time.

## 1. Phase 1 plan (2026-10-31)

### 1.1 Understanding

Concurrency-sensitive mutations must protect against stale updates (Constitution section 10 item 5; Day-4 section 10.1): assignment, scope approval, payment, credential decisions, policy-sensitive changes. The API & Contract Specification section 9 fixes the protocol: a command carries `expected_version`, or an immutable version reference such as `scope_version_id`, and a stale command returns 409 with a stable conflict code; the error envelope's example (section 6) is `SCOPE_VERSION_CONFLICT` with `details.current_scope_version_id`. The Data Architecture section 6 gives mutable records a `version` column "when optimistic concurrency is required", and section 7 keeps referenced versions immutable. AC-01 asks that a stale version return the standard conflict without overwriting. What Wave 0 owes is the standard every domain then applies: the column convention, one way to perform a versioned update that cannot silently overwrite, the conflict error, how the expected version reaches a handler over HTTP, and how the contract declares it. No business table exists yet; a probe table proves the standard.

Sources read: Constitution sections 9, 10 and 23; Day-4 section 10.1; API & Contract Specification sections 6, 7, 9 and 24; Data Architecture sections 6 and 7; the FIX-DATA-003 record (one transaction per unit of work, the closed error mapping, plain parameterised SQL in the owning domain), the FIX-API-001 to FIX-API-003 records; `platform/database`, `apps/api/src/http`, `platform/api-contract`; the FIX-API-004 Claude prompt.

### 1.2 Decisions

| ID | Decision | Option |
| --- | --- | --- |
| D1 | Placement | The data-level standard lives in `@fixora/platform-database` beside the transaction foundation (`src/concurrency.ts`): `versionedUpdate` and the conflict error. The HTTP part (reading the expected version) lives in `apps/api/src/http`; the contract part in `@fixora/platform-api-contract`. No new package, no migration (no business table exists). Adopted |
| D2 | Version column | A record that needs optimistic concurrency carries `version integer NOT NULL DEFAULT 1 CHECK (version >= 1)`, incremented by exactly one on every successful update and never set by a client (Data Architecture section 6). An immutable version record (section 7) is referenced by its id instead, and the domain declares its own conflict code for it, as `SCOPE_VERSION_CONFLICT` does. Adopted |
| D3 | Versioned update | `versionedUpdate(tx, { update, current, conflict? })` in the caller's transaction. `update` is the domain's own statement and must, by a static check before it runs, set `version = version + 1`, compare `version = $n` in its `WHERE` clause and `RETURNING version`; a statement that does not is a `TypeError` (the deliberate-violation guard of AC-03). One row: `{ outcome: 'updated', version }`. No row: `current` (the domain's read of the record's version) decides: absent is `{ outcome: 'not-found' }` for the domain to answer with its own not-found code; present means the expected version was stale, `VERSION_CONFLICT` (or the domain's `conflict` definition) with `details.current_version`, and nothing was written (AC-01). More than one row is a programming error. Adopted |
| D4 | Expected version over HTTP | A route declares `concurrency: 'expected-version'` (only with a `json` body on POST, PUT, PATCH or DELETE). The pipeline requires the body to be an object carrying `expected_version`, an integer of at least 1 (section 9 names the field): absent is `EXPECTED_VERSION_REQUIRED`, anything else `EXPECTED_VERSION_INVALID` (both VALIDATION, 400); the value reaches the handler as `request.expectedVersion`. No `If-Match` or `ETag`: the specification names the body field. Adopted |
| D5 | Errors | Owned by FIX-API-004: `VERSION_CONFLICT` (CONFLICT, 409, not retryable unchanged: the client must re-read), `EXPECTED_VERSION_REQUIRED` and `EXPECTED_VERSION_INVALID` (VALIDATION, 400). Messages carry no values; `details.current_version` is the only per-occurrence data. Adopted |
| D6 | Contract | An operation whose request body schema requires the `expected_version` property is versioned; it must declare a 409 response (`OAS_ERROR_RESPONSE` otherwise). The operation summary gains `versioned`, and the API's contract test requires it to equal the route option. Adopted |
| D7 | Interaction with idempotency | An idempotent route replays a completed request before its handler runs, so a retried command with an old `expected_version` gets its original result, not a conflict; a new request with a stale version gets the conflict. Both options may be declared on one route. Adopted |
| D8 | Tests | Unit: the static guard (each missing clause refused), the three outcomes and the conflict details over a fake transaction, the route option's refusals, the pipeline's reading of `expected_version`, the contract rule. Integration against PostgreSQL: a probe table with the D2 column; a stale update refused with the current version and the row unchanged (AC-01); two concurrent updates with the same expected version, one wins and one conflicts; not-found; the API end to end on a test route, versioned and idempotent together. Adopted |

Boundary check: no vendor, no founder, legal or commercial threshold, no section 31 trigger, no change to sequence, ownership, deployables, infrastructure or spend, no security control relaxed.

### 1.3 Scope

Created: `platform/database/src/concurrency.ts` with tests and `src/concurrency.integration.test.ts`; `apps/api/src/http/concurrency.test.ts`, `apps/api/src/concurrency.integration.test.ts`. Modified: `platform/database/src/index.ts`, `README.md`; `apps/api/src/http/{router,pipeline}.ts`, `README.md`; `platform/api-contract/src/rules.ts` with tests and regenerated artefacts; `apps/api/src/api.contract.test.ts`; `contracts/api/README.md`; the requirement record, the progress report (own rows), this record.

### 1.4 Design

```text
PATCH /api/v1/... { ..., "expected_version": 7 }   (route concurrency: 'expected-version')
  -> pipeline: expected_version required integer >= 1 -> request.expectedVersion
  -> handler, in its transaction:
       versionedUpdate(tx, { update: UPDATE ... SET ..., version = version + 1 WHERE id = $1 AND version = $2 RETURNING version,
                             current: SELECT version FROM ... WHERE id = $1 })
         1 row  -> updated, new version
         0 rows -> current absent: not-found (domain code) | present: 409 VERSION_CONFLICT { current_version }
```

### 1.5 Size and risks

Target under about 1,000 lines. Risks: the static guard is textual, so it proves the clauses are present, not that they compare the right row; the domain's review of its own SQL remains required (recorded, as for the FIX-DATA-003 schema guard). A conflict is decided after the update matched no row, inside the same transaction, so a concurrent delete between the two statements reads as not-found, which is the truthful answer at that moment.

## 2. Phase 2 implementation record (2026-10-31)

Implemented on `req/FIX-API-004-version-conflicts` from `main` `140c473`, in the same pull request (#92) as the plan, in three implementation commits: the standard and its wiring, the code-review fixes, the adversarial-review fixes. The section 1.2 decisions were adopted under the delegated-decision rule; D3 and D4 were amended in review (below). Verification ran on macOS with pnpm 12.6.0 and the pinned Node v24.21.0 against the local PostgreSQL 16 (dedicated database `fixora_test`) and Redis, and on GitHub by the CI gate.

### 2.1 Files created

| Path | Purpose |
| --- | --- |
| `platform/database/src/concurrency.ts` | D2 to D5: `VERSION_CONFLICT`, `EXPECTED_VERSION_REQUIRED`, `EXPECTED_VERSION_INVALID`, `CONCURRENCY_ERRORS`, `MAX_VERSION`, `readExpectedVersion`, the static guard `versionedUpdateProblems` and `versionedUpdate` with its `updated`, `not-found` and `not-applied` outcomes and the conflict with `details.current_version` |
| `platform/database/src/concurrency.test.ts`, `concurrency.integration.test.ts` | the standard's unit tests over a fake transaction, and its real-database proof on a probe table with the D2 column (section 2.4) |
| `apps/api/src/http/concurrency.test.ts`, `apps/api/src/concurrency.integration.test.ts` | versioned routes end to end over `node:http`: the reading of `expected_version`, and a versioned and idempotent route against the real database |

### 2.2 Files modified

| Path | Change |
| --- | --- |
| `platform/database/src/index.ts`, `index.test.ts`, `README.md` | the concurrency exports; the public-surface list; the "Optimistic concurrency (FIX-API-004)" section |
| `apps/api/src/http/router.ts`, `router.test.ts` | D4: `RouteConcurrency`, the `concurrency` option (refused unless the route is a POST, PUT, PATCH or DELETE with a `json` body), `ApiRequest.expectedVersion` |
| `apps/api/src/http/pipeline.ts`, `README.md` | D4: `expected_version` read after the body for a versioned route and handed to the handler; pipeline step 7 and the renumbering |
| `platform/api-contract/src/rules.ts`, `rules.test.ts` and the other contract tests, `contracts/generated/api/operations.json`, `contracts/api/README.md` | D6: an operation whose request schema requires `expected_version`, itself or through an `allOf` member, is `versioned` and must declare 409; the regenerated artefact; the rule's row |
| `apps/api/src/api.contract.test.ts` | the router's `concurrency` option compared with the contract's `versioned` flag |
| `docs/requirements/wave-0/FIX-API-004.md`, `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`, this record | status DONE with the eleven boxes ticked; this requirement's own rows only (IN PROGRESS, awaiting merge); section 2 |

As planned in section 1.3; no migration (no business table exists yet), no new package.

### 2.3 Size

About 1,090 lines across 23 files, roughly 60 per cent of them tests, against the plan's target of about 1,000.

### 2.4 Tests

- `@fixora/platform-database` unit: 10 new (358 in the package): the three definitions; `readExpectedVersion` accepting 1 to 2147483647 and refusing absent, zero, negative, fractional, string, boolean and out-of-range values; the guard accepting the standard statement and naming each missing clause and an `OR` in the `WHERE` clause; a refused statement never sent; one row updated without a read; not-found; a stale version raising `VERSION_CONFLICT` with the current version; a record still at the expected version, given as a number, a numeric string or a bigint, answered `not-applied`; a domain conflict code; the programming errors.
- `@fixora/platform-database` integration against PostgreSQL: 3 new (44 in the package): a stale update refused with the current version and the row unchanged, and not-found (AC-01); two concurrent updates with the same expected version, exactly one applied and the other `VERSION_CONFLICT` (AC-03); an update refused by its status filter at the expected version answered `not-applied` with the row unchanged.
- `@fixora/api` unit: 65 (3 new): the route option's refusals; a missing, ill-formed or out-of-range `expected_version` refused before the handler and a valid one handed to it.
- `@fixora/api` integration against PostgreSQL: 5 (1 new): a versioned and idempotent PATCH applied, a stale command answered `VERSION_CONFLICT` with the current version, a retried command replaying its original result, a missing record answered 404.
- `@fixora/platform-api-contract`: 42 (2 new): a request requiring `expected_version` marks the operation versioned and needs a 409; the same through an `allOf` member, inline or referenced, including a self-referencing schema.
- The API contract tests: the `versioned` flag equals the route option on every route.

### 2.5 Review

- `/code-review` (medium): nine findings. Applied: an `expected_version` above the 32-bit column limit passed validation and failed in PostgreSQL as a statement error (capped at `MAX_VERSION`, a 400); an update refused by another of its conditions while the record was at the expected version raised a conflict the client could never clear by re-reading (now `not-applied`, D3 amended); the guard accepted an `OR` in the `WHERE` clause that could match a row without the version comparison (refused); the contract rule missed an `allOf` composition (followed); a redundant category check (removed). Not applied: inline request schemas (already refused by `OAS_DTO_NAME`); the requirement record marked DONE on the branch (the project's convention, the progress report's own rows say IN PROGRESS); a generic body-validator for immutable version references such as `scope_version_id` (left to the first domain that needs one, with its own conflict code); the local `isRecord` helper (the package has no `@fixora/shared-types` dependency by design); the missing completion evidence (this section).
- Adversarial review workflow (ultracode: four lenses, correctness, the API pipeline, the contract, tests and documentation; six findings, one refuter each): one confirmed and five refuted. Applied, confirmed: an expected version bound as a bigint never reached the `not-applied` branch (converted; unit case added). Applied, refuted but improved: the README now says where a versioned route that is not idempotent gets its transaction (its domain opens one) and that `expected_version` is checked with the body, before the idempotency key is looked up; a real-database `not-applied` case was added. Recorded, refuted: a negated comparison (`NOT version = $2`) passes the textual guard, as a subquery does (documented as the guard's limit; the owning domain's review of its SQL remains required); the contract rule does not check the `expected_version` property's own schema or require the 400, as the FIX-API-003 header rule does not (a follow-up for the contract linter).

### 2.6 Commands executed and results

| Command | Result |
| --- | --- |
| `vitest run` in `platform/database`, `apps/api`, `platform/api-contract` | passed; 358, 65 and 42 tests |
| integration suites of `platform/database` and `apps/api` against `fixora_test` | passed; 44 and 5 tests |
| Root `pnpm lint`, `format:check`, `typecheck`, `test:architecture`, `test`, `build`, `bundles:check`, `contracts:validate`, `db:validate`, `events:validate`, `test:contract`, `test:integration --concurrency=1`; the CI workflow and planning-doc checkers; `pnpm progress-site:build` | all passed on the final tree |
| `node scripts/progress-metrics.mjs --check` | the branch-state findings only; they clear at the section 24 reconciliation |
| GitHub Actions `CI` on pull request #92 | the run on the final head is the merge precondition under the delegated-merge rule |

### 2.7 Lifecycle, open decisions and follow-ups

- Requirement record: DONE with 11 of 11 boxes ticked; founder-facing DONE arrives at merge, followed by the section 24 reconciliation.
- ADR: none created or needed; no section 31 trigger; no migration.
- Decisions amended during review, within the delegated boundary: D3 (the guard also refuses `OR` in the `WHERE` clause; a record still at the expected version is `not-applied`, answered with the domain's own code); D4 (`expected_version` is at most 2147483647, the column's limit).
- No owner decision is open for this requirement.
- Follow-ups: the contract linter could check the `expected_version` property's schema and require the 400; the first business domains adopt the column and `versionedUpdate` with their tables (job, scope, estimate, schedule); an immutable version reference (`scope_version_id`) is validated by its domain with its own conflict code.
