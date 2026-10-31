# FIX-EVT-001 - Implementation Record

**Requirement:** `docs/requirements/wave-0/FIX-EVT-001.md` (Canonical event registry and schema validation; Wave 0, sequence 19 of 41, P0; owner `events`; dependency FIX-REPO-003, DONE).
**Branch and PR:** `req/FIX-EVT-001-event-contracts`, from `main` `d9ebd34d93439584272db7b828ae967da7777d4a` (after the FIX-PLAT-008 reconciliation, PR #66).
**History:** an earlier implementation (PR #56; 69 files, about 6,000 lines; founder decisions D3 and D4 of 2026-10-23 including an Ajv dependency) was removed by the intentional rollback of 2026-10-31 and is reference material only. This plan is written afresh in a bounded scope. Where it re-proposes a choice the founder made then, the table says so and asks again, because those decisions live only in rolled-back documents.

## 1. Phase 1 plan (2026-10-31)

### 1.1 Understanding

Canonical events are versioned business contracts, not log messages (Architecture Constitution section 6; Canonical Event Architecture & Catalog). The repository already holds the identities of 161 events in `docs/05-platform/canonical-event-registry.yaml` (constant, type, owner, version, classification); the catalog's envelope (section 3), naming (section 4), versioning (section 5), correlation (section 9) and payload (section 10) rules in prose; thirteen domain manifests whose `publishes` and `consumes` lists the workspace validator checks against that registry; and two empty entry points reserved for this requirement, `@fixora/event-types` and every domain's `./events` contract. Missing: the machine-readable envelope schema, a home for per-event payload schemas and canonical examples, a validator that checks an event against them, and the root command and contract test that run that validation in CI (AC-01: "registered event/envelope examples validate in CI").

Sources read: Constitution sections 6, 10, 23, 30, 31; Catalog sections 2 to 11 and 12; Day-4 architecture section 13.1 (envelope field names, flat `actor_type` and `actor_id`); Initial Deployment Specification section 14 (envelope example with a nested `actor`); Repository and Workspace Specification sections 2, 6, 10 and 14; `contracts/README.md`; `domains/README.md` (the registry repointing note); `platform/README.md`; `scripts/validate-workspace.mjs` (`EVENT_REGISTRY_PATH`, `REPO_DOMAIN_EVENT_REGISTRY`); the rolled-back record for its findings.

### 1.2 Decisions for the owner

| ID | Decision | Recommendation | Previously decided? |
| --- | --- | --- | --- |
| D1 | Where the code lives | New Node-only package `platform/events` (`@fixora/platform-events`): loads the contracts from disk, validates events, exposes a CLI; browser-safe types (`EventEnvelope`, `EventMetadata`, `EventType`) in the existing `@fixora/event-types` | same placement as the rolled-back plan |
| D2 | JSON Schema evaluator | **Ajv 8, pinned exactly in the catalog, strict mode, `uuid` and `date-time` formats registered explicitly, no dynamic or remote schema loading.** Alternative: a hand-written validator for the envelope and the first payload, no JSON Schema and no new dependency (smaller now; every later payload rule becomes code, and `contracts/events` stops being machine-readable for other tools). A new external runtime dependency needs the owner's approval under the single-version catalog policy | founder approved Ajv 8.20.0 on 2026-10-23 (rolled-back record D4); re-approval requested |
| D3 | Registry model | **One machine-readable registry, `contracts/events/registry.json`, listing all 161 identities with a `status` of `pending` or `registered`; a registered entry names its payload schema and examples.** The documentation registry (`docs/05-platform/canonical-event-registry.yaml`) stays the human-maintained catalog of identities and the input of the domain-manifest check; a root tooling test asserts the two agree, so drift fails closed. No YAML parser enters the platform package (a platform package may not import from `scripts/`, and porting the reader was 250 lines of the rolled-back version). Alternative: repoint the validator to the JSON registry and retire the YAML (one source, but a governance-document change) | two-level model approved as D3 (2026-10-23); the JSON mirror with an equality test is new |
| D4 | Naming | `fixora.<domain_segment>.<fact>`: segment = owning domain directory with `-` as `_`; fact = the constant in lower case; derived from the existing 161 identifiers, which all satisfy it; nothing is renamed | founder D3; re-proposed |
| D5 | Envelope v1 | Fourteen required top-level fields, no others: `event_id` (uuid), `event_type`, `event_version` (integer, 1 or more), `aggregate_type`, `aggregate_id` (uuid), `occurred_at`, `recorded_at` (RFC 3339 with offset), `actor_type`, `actor_id` (uuid), `market_id` (uuid or null), `correlation_id` (uuid), `causation_id` (uuid or null), `payload` (object), `metadata` with exactly `producer` (owning domain directory) and `schema` (`<event_type>.v<event_version>`). Flat actor fields follow Day-4 section 13.1, the highest-ranked source that names them; the validator checks that `metadata.producer` equals the registry owner and `metadata.schema` matches the type and version | founder D3 (D-4, D-5); re-proposed |
| D6 | First registered event | `CONSENT_GRANTED` v1 (customer-identity): payload `user_id` (uuid), `household_id` (uuid or null), `consent_type`, `scope`, `status`, `policy_or_terms_version` (optional), `effective_at` (RFC 3339), per Catalog section 12; two canonical examples. One real contract proves the mechanism end to end; every other event stays `pending` until its owning domain registers it | same as the rolled-back plan |
| D7 | Documentation reconciliation | Correct the two lower-ranked envelope examples (Catalog section 3, Initial Deployment Specification section 14) to the flat actor fields of Day-4 13.1, and the two catalog `event_type` examples that contradict the registry's segments, each with a one-line note; nothing else in the specifications changes | narrower than the rolled-back plan's six edits |

Decisions D1, D4, D5, D6 are engineering choices restated for the record; D2, D3 and D7 need the owner's explicit answer (D2 adds a dependency; D3 and D7 touch governance documents).

### 1.3 Scope

**In:** `platform/events` (loader, registry and envelope checks, validator, `EVENT_CONTRACT_VIOLATION` error, CLI, `./testing` fixtures); `contracts/events/` (README, `registry.json`, `registry.schema.json`, `envelope.v1.schema.json`, `customer-identity/consent_granted.v1.schema.json` and `.examples.json`); `@fixora/event-types` public types; root `events:validate` and `turbo.json` task; a `test:contract` suite in `platform/events` that validates every registered example against the envelope and its payload schema (AC-01) and asserts the JSON and YAML registries agree; the two documentation corrections of D7; README rows; this record; requirement status in the implementation commit.

**Out:** outbox, dispatcher, publishing, consumer dedupe (FIX-EVT-002 to 004); wiring into any process; payload schemas for the other 160 events; changes to identities or domain manifests; the `scripts/validate-workspace.mjs` registry input (unchanged under the recommended D3).

### 1.4 Design

```ts
// @fixora/platform-events (Node.js preset)
loadEventContracts({ repositoryRoot }): EventContracts         // reads registry.json, envelope and every registered schema and example once;
                                                               // throws EventContractsError listing every finding (EVT_*): a broken tree is never partly usable
validateEvent(contracts, candidate: unknown): EventValidationResult
  // pure, never throws; { ok: true, event } (frozen copy typed EventEnvelope) or { ok: false, issues }
  // issue order: EVENT_ENVELOPE_INVALID -> EVENT_TYPE_UNREGISTERED | EVENT_TYPE_PENDING -> EVENT_VERSION_UNSUPPORTED
  //              -> EVENT_METADATA_MISMATCH -> EVENT_PAYLOAD_INVALID; each issue carries a JSON pointer, never the value
assertValidEvent(contracts, candidate): EventEnvelope           // throws AppError EVENT_CONTRACT_VIOLATION (INTERNAL, 500, not retryable, owner FIX-EVT-001)
// CLI: node dist/cli.js validate [--root <dir>]  -> root `pnpm events:validate`; exit 0 clean, 1 findings, 2 unreadable
// ./testing: createFixtureEventContracts(...) for producer tests of later requirements
```

A `pending` type is distinguished from an unknown one so a producer learns "register the contract" rather than "typo". An unsupported version is never read as another version. Issues and findings carry codes and paths only, never payload values (Catalog section 10; secrets never enter contracts or logs).

### 1.5 Tests

Envelope: every field's positives and negatives, nullability of `market_id` and `causation_id`, an extra field and a nested `actor` refused, formats enforced. Naming grammar over all 161 identities (derived from the registry, no hard-coded counts). Registry rules: unknown owner, duplicate type, non-integer version, registered entry without schema or examples, example not matching its schema. Validator: issue order, pending versus unregistered, version, metadata cross-checks, payload, non-disclosure of values, hostile input (proxy, `__proto__`). CLI exit codes. Contract suite over the real `contracts/events` tree, plus the JSON-to-YAML registry equality test in `scripts/` (AC-01, AC-03: a mutated example and a drifted registry both fail).

### 1.6 Architecture gate

No table, endpoint, job or runtime wiring; no vendor; no secret; the platform package imports no domain; `@fixora/event-types` stays browser-safe; `platform/events` is Node-only (file reads). No Constitution section 31 trigger: the event-delivery model is untouched (outbox and dispatcher are later requirements). D2's dependency is a library, not an infrastructure technology; it still needs the owner's approval under the catalog policy.

### 1.7 Size and risks

Target under about 2,000 lines including schemas and tests (one third of the rolled-back version). Risks: a schema evaluator in strict mode rejecting a format the catalog uses (handled by registering `uuid` and `date-time` explicitly and testing both); registry drift between JSON and YAML (equality test); the temptation to register more events now (out of scope by D6; each domain registers its own).

## 2. Phase 2 implementation record (2026-10-31)

The owner recorded "Approved D1-D7" on pull request #68 on 2026-10-31. Implemented on `req/FIX-EVT-001-event-contracts`, rebased onto `main` `3f3d089` (after the FIX-DEP-006 reconciliation, PR #69), in the same pull request as the plan. Verification ran on macOS with pnpm 12.6.0 and the pinned Node v24.21.0, and on GitHub by the CI gate.

### 2.1 Files created

| Path | Purpose |
| --- | --- |
| `platform/events/package.json`, `tsconfig.json`, `tsconfig.build.json`, `eslint.config.js`, `vitest.config.ts`, `vitest.contract.config.ts`, `turbo.json` | `@fixora/platform-events`, Node.js preset; entries `.` and `./testing`; runtime dependencies `@fixora/event-types`, `@fixora/platform-errors`, `@fixora/shared-types` and `ajv` (catalog `8.20.0`, D2); scripts `test:contract` and `events:validate`; the package-level `turbo.json` adds `../../contracts/events/**` to the inputs of `test` and `test:contract` so a contract-only change can never replay a cached pass (review finding, section 2.5) |
| `src/schema.ts` | Ajv 2020 in strict mode (`strictRequired` off for the registry's if/then rule, with the documented consequence), every error reported, union types allowed for the nullable identifiers, exactly two formats registered (`uuid`, RFC 3339 `date-time` with a real calendar check). The compiler is private: it returns `SchemaValidator` functions (`(value) => readonly SchemaIssue[]`, pointer and keyword only), so nothing of the evaluator's API is public (review finding 6) |
| `src/registry.ts` | `EVENT_TYPE_PATTERN`, `expectedEventType` (D4), `readRegistry`: unique (constant, version) and (type, version), the naming rule against the owner, and the `<owner>/<fact>.v<n>` file convention for a registered entry's schema and examples (review finding 4) |
| `src/assemble.ts` | `assembleEventContracts(sources)`: registry schema, registry rules, envelope and payload schema compilation, examples read and re-validated with the full validator, each example required to belong to its entry's type and version; every finding collected, then one `EventContractsError`; `isContractPath` (pattern-based traversal guard). A type's `identity` is separate from its registered `versions`, so status is a property of a version (review finding 7) |
| `src/load.ts` | `loadEventContracts({ repositoryRoot })`, `fileContractSources`, `findRepositoryRoot` |
| `src/validate.ts` | `validateEvent`: copies the candidate first and runs every stage on the copy, so the caller's object is read exactly once and an accessor cannot change a value after validation (review finding 1); pure, never throws, six issue codes in pipeline order, the frozen copy returned on success. `assertValidEvent` throws `EVENT_CONTRACT_VIOLATION` with codes and pointers only |
| `src/errors.ts` | `EVENT_CONTRACT_VIOLATION` (INTERNAL, 500, not retryable), the nine `EVT_*` finding codes, `EventContractsError` |
| `src/cli.ts` | `events:validate`: exit 0 clean, 1 findings, 2 usage or unreadable; finds the repository root from any package directory |
| `src/testing.ts` | `createFixtureEventContracts` and the two fixture schema copies, kept in step with the real files by the contract suite |
| `src/index.ts` | root entry: 15 runtime exports and the public types; the compiler, the format functions and the file-source helpers are internal |
| `src/*.test.ts` (7 files), `src/test-support/fixtures.ts` | 39 tests (section 2.4) |
| `contracts/events/README.md`, `registry.json`, `registry.schema.json`, `envelope.v1.schema.json` | D3 and D5: the 161 identities mirrored from the YAML catalog with `status` (160 `pending`, 1 `registered`), the registry shape, the fourteen-field envelope |
| `contracts/events/customer-identity/consent_granted.v1.schema.json`, `.examples.json` | D6: the first registered contract and two canonical examples (one with `market_id` and `causation_id` null and a `Z` offset; one with both identifiers set, a `+02:00` offset and the optional `policy_or_terms_version`) |
| `scripts/event-registry-mirror.test.mjs` | D3: the JSON mirror equals the YAML catalog's identities in content and order; status and file fields are the only additions; every owner is a domain directory |

### 2.2 Files modified

| Path | Change |
| --- | --- |
| `packages/event-types/src/index.ts`, `README.md` | `EVENT_ENVELOPE_VERSION`, `EventRegistrationStatus`, `EventMetadata`, `EventEnvelope`, `ConsentGrantedPayloadV1`; browser-safe, types only |
| `pnpm-workspace.yaml`, `pnpm-lock.yaml` | catalog `ajv: 8.20.0` with the D2 note; the `platform/events` importer and the Ajv dependency tree (+66 lines) |
| `package.json`, `turbo.json` | root `events:validate`; the `events:validate` task (`dependsOn: build`, no cache) |
| `docs/05-platform/canonical-event-catalog.md` | D7: the section 3 example (flat actor fields, owner-derived type, matching metadata schema) and the three section 4 examples that contradicted the registry's segments, each with a one-line note; and, under section 24, a note recording how the registry as built maps to that section's prescription (`registry.json` rather than `registry.yaml`; `payload_schema` for `schema_path`; `description`, `pii_classification` and `retention_class` deferred, see 2.7). The owner is asked to acknowledge that third note on the pull request (review finding 2) |
| `docs/02-architecture/initial-deployment-specification.md` | D7: the section 14 example (flat actor fields, `market_id` nullable, populated metadata) with a one-line note |
| `README.md`, `platform/README.md`, `contracts/README.md`, `contracts/events/README.md`, `domains/README.md` | command table (`events:validate` implemented with the command's own exit codes and Turborepo's flattening noted; `test:contract` first suite), layout row, the `events/` row, the contracts and registry notes; the versioning rule qualified with what a second version additionally needs (review finding 3) |
| `scripts/validate-workspace.packages.test.mjs` | one line, `'platform/events'` |
| `scripts/validate-workspace.mjs` | the `EVENT_REGISTRY_PATH` comment: the YAML stays the catalog, the JSON mirrors it (review finding 2); no rule changed |
| `docs/requirements/wave-0/FIX-EVT-001.md` | status DONE; six acceptance criteria and five Definition-of-Done boxes ticked, in the implementation commit |
| `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` | this requirement's own row only: IN PROGRESS, implemented on this branch and awaiting merge (Operating Manual section 24 branch rule); the claims block's `awaiting_merge` |
| this record | section 2 |

Untouched: `docs/05-platform/canonical-event-registry.yaml` (the identities are unchanged; it stays the catalog and the domain-manifest check input), the thirteen domain manifests and `domains/*/src/contracts/events.ts`, `scripts/validate-workspace.mjs`, `tests/architecture`, every other platform package, every environment template.

### 2.3 Size

3,934 insertions in 49 files: 1,009 lines of package source, 968 of tests, 185 of schemas and examples, 57 of public types, 64 of the mirror test, and 1,299 lines of `registry.json`, which is data generated once from the YAML catalog and checked for parity. Excluding that data file the code, tests, schemas and types are about 2,300 lines, against the plan's target of about 2,000 (the two reviews added roughly 250 lines of tests) and the rolled-back version's 6,000.

### 2.4 Tests

`@fixora/platform-events`: 7 files, 39 tests, all passing.

- `schema.test.ts` 4: the two formats' positives and negatives (calendar dates, 24:00, 60 seconds, impossible offsets, a date without an offset); pointers and keywords without values; strict mode refusing an unknown keyword, an unknown format and an unresolved `$ref`.
- `registry.test.ts` 6: the naming rule; a valid document read into frozen entries; a second version as a new entry; duplicates and a naming violation as findings; a registered entry whose files do not follow the convention; non-registries as one finding.
- `assemble.test.ts` 7: a registered event needs a schema and valid examples; an invalid example fails the tree naming the example and the issue, not the value; empty examples, a broken schema and a duplicate reported together; an example that belongs to another event refused; a registry failing its own schema; pending types; the path guard.
- `validate.test.ts` 11: success returns a frozen deep copy; nullable identifiers and offsets; envelope issues stop the pipeline with pointers only; unregistered, pending and unsupported version distinct; a pending v1 beside a registered v2; metadata cross-checks; payload pointers; the caller's object is read exactly once (an accessor that changes its answer cannot inject an unvalidated value); a prototype key on an otherwise valid envelope or payload is an extra property; never throws on `null`, primitives, functions and a hostile proxy; the six codes in order; `assertValidEvent` and its `AppError`.
- `repository.contract.test.ts` 5 (AC-01, AC-03): the real tree loads with every identity following the naming rule and at least one registered contract; every example re-validates; the real `consent_granted` v1 schema rejects a revoked status, an extra property, an upper-case consent type, a null policy version, an offset-less time, a non-uuid household and a missing household at the expected pointers; a mutated copy of the tree fails with the exact issue; the fixture schema copies equal the real files.
- `cli.test.ts` 3: exit 0 on the repository with counts only; exit 1 with one line per finding on an invalid tree; exit 2 for usage errors and an unreadable registry.
- `index.test.ts` 2: the exact export surface of both entries.

`scripts/event-registry-mirror.test.mjs`: 3 tests under `pnpm test` (identity parity in content and order; status and file fields; every owner is a domain directory). The root `pnpm events:validate` reports `161 catalogued event types, 1 registered contracts with valid examples, envelope v1`.

No integration, E2E or database test applies: the package reads files and compiles schemas.

### 2.5 Review

- `/code-review` (medium): seven findings, all applied. The important one: Turborepo hashed only `platform/events` for the `test` tasks, so a change to `contracts/events/**` alone replayed a cached pass (verified by the reviewer with a broken example); fixed with the package-level `turbo.json` inputs. Also: uniqueness was per constant and type, which made a second version impossible (now per version, with `EVENT_TYPE_PENDING` only when no version is registered); an example was not required to belong to its own entry (now checked); hard-coded catalog counts in two tests (now derived or bounded, the mirror test being the parity gate); the naming rule duplicated in the fixture builder (now `expectedEventType`); a duplicated reader prelude (extracted); a dead traversal clause (removed, the pattern documented as the guard); the progress-report row for this requirement on the branch (added per the section 24 branch rule).
- Independent fresh-context reviewer (adversarial; re-ran every check and probed with getters, proxies, deep nesting, prototype keys, duplicate `$id`s and a Turborepo dry run): verdict "request changes", no bug in the contracts themselves. Blocking items, all applied: (1) `validateEvent` validated the caller's live object and cloned afterwards, so an accessor could return a different value to the clone than to the validator (reproduced with a getter); the copy is now taken first and every stage runs on it, with a test; (2) Catalog section 24 prescribed `registry.yaml` with `description`, `pii_classification` and `retention_class`, which D3's registry overrides silently; a note under section 24 and the entry in 2.7 record the mapping and the deferral, and the stale `validate-workspace.mjs` comment is corrected; (3) the contracts README promised a second-version entry that the YAML catalog and the workspace validator cannot yet accept; the sentence now says what else that needs. Recommended items applied: registered file paths tied to their entry (4); negatives against the real payload schema, a meaningful prototype-key test and the owner-directory assertion (5); the public surface narrowed so the evaluator's types are internal (6); `identity` separated from per-version registration (7); README exit-code wording (8); the `strictRequired` consequence documented (10); the tautological drift test replaced (12). Left as recorded follow-ups: a malformed `registry.json` surfaces as a raw parse error with exit 2 rather than a finding (9, both fail closed); duplicate `$id`s across schemas are not detected (11, hygiene).

### 2.6 Commands executed and results

| Command | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | passed; `platform/events` importer and the `ajv` tree only |
| `pnpm --filter @fixora/platform-events typecheck`, `lint`, `test` | passed; 35 of 35 |
| `pnpm --filter @fixora/event-types build`, `lint`, `typecheck` | passed |
| `node --test scripts/event-registry-mirror.test.mjs` | 3 of 3 |
| `pnpm events:validate` | OK: 161 catalogued event types, 1 registered contract, envelope v1 (42 tasks) |
| `pnpm test:contract` | passed: 4 of 4 in the first contract suite |
| Root `pnpm lint`, `format:check`, `typecheck`, `test:architecture`, `build`, `bundles:check`, `db:validate`, `events:validate` (before the rebase) | all passed; `pnpm lint` reports 43 workspace packages |
| Root suite after the review fixes: `pnpm lint`, `format:check`, `typecheck`, `test:architecture`, `test`, `build`, `bundles:check`, `db:validate`, `events:validate` | all nine passed on the final head: lint 41 tasks (validator 34 rules, 43 packages; secret scan OK), format check, typecheck, architecture suite 13 of 13, `pnpm test` 290 root tooling tests and every package suite (23 tasks), build 51 tasks, bundle check, migration validation, `events:validate` OK. Before the rebase onto `3f3d089` the only failure had been the progress-metrics evidence test that PR #69 fixed on `main` |
| `pnpm exec prettier --check .`; `node scripts/scan-secrets.mjs` after staging; `pnpm progress-site:build` | clean; OK over 853 indexed files; OK |
| `node scripts/engineering-control/check-planning-docs.mjs` | Planning docs OK |
| GitHub Actions `CI` on pull request #68 | green on `2dfbb8e` (run 41213676204), the head before the independent review's fixes; the run on the final head is linked from the pull request's checks and is a precondition of the merge under the delegated-merge rule |

### 2.7 Lifecycle, open decisions and follow-ups

- Requirement record: DONE with 11 of 11 boxes ticked in this commit; founder-facing DONE arrives at merge, followed by the section 24 reconciliation.
- ADR: none created or needed; no section 31 trigger. D2's dependency is recorded in the catalog with its decision.
- Open decisions for the owner: none beyond acknowledging the Catalog section 24 note (2.2). Deferred, recorded here so nothing is silently decided: the per-event `description`, `pii_classification` and `retention_class` fields that Catalog section 24 lists are not in the registry; `retention_class` awaits founder decision FD-14 (Constitution section 33), and the other two are added by each owning domain as it registers its contract. Limitation: a second version of an event is supported by the loader and validator, but the first such entry also needs a matching entry in the YAML catalog and a change to `scripts/validate-workspace.mjs`, which keys the catalog by constant alone; that change belongs to the requirement that first needs a second version. Follow-ups: each owning domain registers its remaining events (160 pending) as its requirements arrive, adding payload types to `@fixora/event-types`; whether the outbox (FIX-EVT-002) validates at write time and how unknown versions are counted (Catalog section 29) belong to FIX-EVT-002 and FIX-OBS-003; a malformed `registry.json` surfaces as a raw parse error (exit 2) rather than a finding; duplicate `$id`s across schemas are not detected.
