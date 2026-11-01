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

## 2. Phase 2 implementation record

Appended after the implementation is verified.
