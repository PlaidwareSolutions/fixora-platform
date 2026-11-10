# FIX-FUL-001 - Implementation Record

**Requirement:** `docs/requirements/wave-4/FIX-FUL-001.md` (DRAFT). Review tier HIGH: a migration, personal location data and an exclusivity constraint.
**Branch:** `req/FIX-FUL-001-fulfillment-foundation`, worktree `/Users/nawaz/projects/fixora-ful1`, from `main` at `d47793b3`. Not pushed; no pull request yet.
**Early start:** the founder's Wave 4 round 11 (2026-11-10) approved the Wave 4 sequence and the early start of this lane. Corrections W4-C1 to W4-C4 and the section 9 amendments of `docs/execution/wave-4/outline.md` are approved and honoured here; a parallel docs lane records them on `main`.
**Decisions that bind (not reopened):** ADR-0010 to ADR-0012 Accepted; FD-14 statement 8 (idempotency keys 30 days). Every OD-W4-02 to 12 is open and has a fail-closed placeholder below.
**Edits:** `domains/marketplace-fulfillment/**`, one migration, the bundled-migration lists, `turbo.json` (one task entry) and `pnpm-lock.yaml`. The Fulfillment specification, the manifest, `apps/**` and every other domain are not touched.

## 1. Check before building

| Step | Finding |
| --- | --- |
| Dependencies | FIX-DATA-002, 003, 004, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012 DONE; FIX-SUP-001 to 005 DONE. The `fulfillment` schema is in migration `0001` and is an approved schema owned by `marketplace-fulfillment` |
| The stub | `domains/marketplace-fulfillment` held `manifest.yaml` (unchanged), the README, `package.json` with only the lint, typecheck and build tooling, `library.json` tsconfig and base lint, `src/contracts/public.ts` and `events.ts` (both `export {}`) and `.gitkeep` files in `application/`, `domain/` and `infrastructure/`. No migration, no code, no test |
| Precedent | FIX-SUP-001 (`docs/implementation/FIX-SUP-001-plan.md`, migration `0029`) and FIX-RISK-001: aggregates with a version, domain-private repositories taking the caller's `Transaction`, type-only public contract, schema suite, break-by-hand record |
| Section 5 of the specification | Defines the states of `ServiceRequest`, `JobOffer` and `Appointment`. `Assignment` has no machine: "active" is defined only by invariant 2 (D-10) |
| Section 3 entities | Nine. None has columns in a source: Data Architecture "defines exact columns" only in general rules (sections 5 to 10, 15, 25). Every column below is an engineering choice the lead can overturn, and a column no source defines is omitted (D-14) |
| Open decisions | OD-W4-02 to 12 open: each placeholder is in section 4. OD-W4-05 and OD-W4-08, the two the requirement names, are D-9 and D-14 |

Nothing stops the work.

## 2. Primary flow mapped to work

| Flow step | Work |
| --- | --- |
| 1 plan | This record |
| 2 aggregates | Five aggregate parts, ten repository objects (D-1) |
| 3 migration | `platform/database/migrations/0042_fulfillment-foundation.sql`, owner `marketplace-fulfillment`: nine entity tables plus `aggregate_operations` |
| 4 contract | `contracts/public.ts` exports type-only DTOs and the five closed vocabularies; `events.ts` stays empty |
| 5 tests and README | Unit, integration on real PostgreSQL, contract surface, README. `manifest.yaml` unchanged |

## 3. Files and shared-file ownership

| Area | Files | Shared with |
| --- | --- | --- |
| Domain | `domains/marketplace-fulfillment/**` | nobody |
| Migration | `platform/database/migrations/0042_fulfillment-foundation.sql` | the lead renumbers at merge (D-23) |
| Registry | one block each in `BUNDLED_MIGRATION_TABLES` and `BUNDLED_MIGRATION_FUNCTIONS` (`platform/database/src/testing.ts`) | every lane that adds a table; list-only conflicts |
| Turbo | one `@fixora/domain-marketplace-fulfillment#test` entry in `turbo.json` (the vocabulary test reads the specification) | none expected |
| Lockfile | `pnpm-lock.yaml` for the domain's workspace links | every lane; regenerate at merge |
| Not touched | `apps/**`, the specification, `manifest.yaml`, `contracts/**`, the retention registry, the permission seed, the progress report | |

## 4. Decision list

Each decision stays inside the delegated boundary. The lead may overturn any of them.

| ID | Decision | Adopted | Alternatives | Permits |
| --- | --- | --- | --- | --- |
| D-1 | Aggregates and repositories | Five parts. **ServiceRequest** (root `service_requests`; children `match_candidates`, `dispatch_attempts`, `fulfillment_decisions`), **JobOffer**, **Assignment**, **Appointment**, and two ephemeral projections (**TechnicianOperationalLocation**, **ETARecord**). Ten repository objects: one per entity (so each of the nine is reachable), plus `operationRepository`. Roots carry `version` and are saved by compare-and-set. A child write that must not race (candidates) compares and bumps the root version (D-15) | One repository per table with no root; one giant repository | FIX-FUL-002 loads one root per command; FIX-FUL-003 saves a state under a version |
| D-2 | `ServiceRequest` columns | `state`, `state_changed_at`, `requested_at`, `requester_user_id`, `property_id`, `diagnostic_case_id` (all by reference, D-18), `trade_code` (opaque, D-12), `service_region_id` and `postal_code` (at least one: the same shape as `supply.service_zones`, FD-01 statement 6 makes ZIP coverage data), `version`. A trigger fixes everything but the state after insert, because candidates, offers and decisions were made for those values. No address (OD-W4-09), no urgency (OD-W4-12), no market id (no source), no cancellation reason (OD-W4-10) | Copying the diagnostic summary or address | Offers show area-level fields only |
| D-3 | Hard eligibility in the schema (invariants 1 and 4) | A `match_candidates` row stores `eligibility_result` (`ELIGIBLE`, or `OVERRIDDEN` with `override_id`, the audited policy override of invariant 6), `eligibility_evaluated_at` and an optional `rank` (null: no ordering rule, OD-W4-03). The result CHECK has no value for an ineligible technician. **`job_offers` and `assignments` have a composite foreign key `(service_request_id, technician_id)` to the candidates**, so a technician who was never admitted cannot be offered or assigned, at the database, whatever the caller does. No score or weight column exists, so ranking cannot encode a block | Eligibility as a repository check only; a `score` column | FIX-FUL-002 fills candidates behind hard eligibility; manual dispatch (invariant 6) goes through `OVERRIDDEN` |
| D-4 | State vocabularies | The values of specification section 5 as named `CHECK`s; a unit test parses section 5 and holds each vocabulary equal to it. `CANCELLED/UNFULFILLED` are two values. Moves between them are FIX-FUL-003's: no state-machine trigger exists | A legal-edge trigger now (that is FIX-FUL-003) | FIX-FUL-003 builds pure rules, then a guard |
| D-5 | `DispatchAttempt` | Append-only (UPDATE, DELETE, TRUNCATE refused): `attempt_number` (unique per request, taken in the insert, a racing append loses with a conflict), `mode` (`AUTOMATED`, `MANUAL`), `outcome_code` (opaque, D-12), `actor_user_id` (exactly when `MANUAL`), `attempted_at` | Updatable attempt rows | DispatchRetry and the manual path write a record |
| D-6 | `FulfillmentDecision` | The policy decision record of specification section 14 and Data Architecture section 7: `policy_name` and `policy_version` (both or neither: a decision with no active policy, OD-W4-02, names none), optional `technician_id`, `decision_code`, `reason_codes` (opaque codes, array), `evaluated_at`. Append-only | A jsonb payload | The policy kind of matching arrives with FIX-FUL-002 |
| D-7 | `JobOffer` | `state`, `state_changed_at`, `offered_at`, `expires_at` (pair; no default and no length: the expiry is a versioned-policy value, OD-W4-02), `responded_at` (exactly on `ACCEPTED` and `DECLINED`), `version`. Named CHECKs keep an offered offer dated. A partial unique index allows one open offer per technician per request; how many open offers a request may have is OD-W4-02 and is not constrained. Identity and the times are fixed once set (trigger). No decline reason (OD-W4-10) | A single-open-offer-per-request index (decides OD-W4-02 option A early) | FIX-FUL-003 sets the state; A, B or C of OD-W4-02 are all expressible |
| D-8 | `Appointment` | `assignment_id` (composite foreign key to `(id, service_request_id)` of the assignment, so an appointment cannot follow another request's assignment), `state`, `window_starts_at` and `window_ends_at` (a pair; equal ends are an exact time; OD-W4-04 is open), `en_route_at`, `arrived_at`, `cancelled_at` (each required by its state), `version`. No lead time, overlap rule or reschedule count. Whether a reschedule is the same row or a new one is FIX-FUL-003's: nothing limits the appointments of an assignment | A unique active appointment per assignment; an overlap exclusion constraint (the OD-W4-04 recommendation, not a decision) | Option A, B or C of OD-W4-04 |
| D-9 | `TechnicianOperationalLocation` and `ETARecord` | Location: one current row per technician (`UNIQUE (technician_id)`), `latitude`, `longitude`, `observed_at`, `expires_at` (after the observation), `retention_class` fixed to the one placeholder `FULFILLMENT_LOCATION_RETENTION_UNDECIDED` with no duration. No user id, name or role: it holds no identity truth (invariant 5). The repository can upsert, load and delete expired rows, but **nothing calls the upsert**: `UpdateOperationalLocation` refuses until OD-W4-05 is decided (FIX-FUL-002). RESTRICTED. ETA: append-only rows `expected_arrival_at`, `source_code` (opaque, OD-W4-06), `computed_at`, linked to the appointment; the latest `computed_at` is current. No public DTO exists for either | Writing nothing and omitting the table (the requirement allows the table) | OD-W4-05 option A needs no change; B adds a writer and a duration |
| D-10 | `Assignment` | No state: **active means `ended_at IS NULL`**. A partial unique index `assignments_one_active_per_request_key` gives exactly one active assignment per request (invariant 2, AC-4). Every request is exclusive: no source defines a non-exclusive one, so no column says otherwise; a later expand migration adds one and rewrites the index. `job_offer_id` is null for a manual dispatch without an offer; `UNIQUE (job_offer_id)` means one offer yields at most one assignment, so a retried or racing acceptance adds nothing (invariant 3); a composite foreign key ties the offer to the same request and technician. An ended assignment stays ended and its identity is fixed (trigger). No end reason: no source defines what ends one (FIX-FUL-003) | A `status` column with invented values | FIX-FUL-003 defines how an assignment ends |
| D-11 | Boundary guard | A unit test reads every repository source: no SQL names another schema, every `FROM/INTO/UPDATE/JOIN` table is `fulfillment.*`, and the only imports are own modules, `node:crypto`, `platform-database`, `platform-errors` and `shared-types`. The architecture suite checks imports across the workspace; this test checks the SQL text it cannot see | Convention | A new cross-schema statement fails a test |
| D-12 | Opaque codes | `trade_code`, `outcome_code`, `decision_code`, reason codes and ETA `source_code` match `^[A-Z][A-Z0-9_]{0,63}$`. No list is seeded (OD-W4-03, OD-W4-06, OD-W4-10, OD-W4-12) | Invent lists | The lists arrive as data or policy |
| D-13 | Idempotency-key expiry hand-off | `fulfillment.aggregate_operations` is kept 30 days (FD-14 statement 8). Registering its retention class is FIX-FUL-004's (as FIX-SUP-004 did for Supply). A unit test (`boundary.test.ts`) holds a `PENDING_EXPIRY` list against the retention registry: the day the registry registers the table, the test fails until the entry is removed, and a registered table cannot also be pending | A comment | FIX-FUL-004 cannot register silently or forget silently |
| D-14 | Columns deliberately absent | No fee, price, payment, charge, estimate (OD-W4-08, Commerce is Wave 6), no address (OD-W4-09), no role, permission or membership (ADR-0012 R8), no ranking score or weight (invariant 4), no urgency (OD-W4-12), no retention duration (OD-W4-05), no offer count, expiry length or retry count (OD-W4-02), no lead time, overlap or reschedule count (OD-W4-04), no cancellation reason or no-show consequence (OD-W4-10), no assignment end reason. The schema suite scans every column name against these words | Columns "for later" | Each arrives as an expand migration with its decision |
| D-15 | Child writes under the root version | `addCandidates` compares and bumps the request version, then inserts, so two commands cannot silently both add (the FIX-SUP-001 D-15 pattern). It returns the new version. Candidates are never replaced: a candidate may be the target of an offer, and history is kept | Delete and re-insert | FIX-FUL-002's GenerateMatchCandidates is one call |
| D-16 | Version columns | `version` on `service_requests`, `job_offers`, `assignments`, `appointments` only (a test holds the list). A stale save is `VERSION_CONFLICT` (409) from `versionedUpdate`; `state_changed_at` moves only when the state does | Version everywhere | Invariant 3 and the expected-version step of the command shape |
| D-17 | Idempotency key | `fulfillment.aggregate_operations (aggregate_type, aggregate_id, operation_id)` primary key with `command`; `recordOperation` inserts `ON CONFLICT DO NOTHING` and says whether it recorded. `aggregate_type` is one of the four roots. The HTTP store stays FIX-API-003's | One table per aggregate | FIX-FUL-002 replays safely |
| D-18 | Cross-schema ids | `requester_user_id`, `property_id`, `diagnostic_case_id`, `service_region_id`, `technician_id`, `override_id`, `actor_user_id` are bare uuids; the migration names no other schema; a test reads `pg_constraint` | Foreign keys | Service extraction |
| D-19 | Classification | Table comments: requests and appointments and ETA CONFIDENTIAL, the location table RESTRICTED, the rest INTERNAL; a test requires a comment on every table and RESTRICTED on the location table | | Review by query |
| D-20 | Observability | Repositories take no logger. `fulfillmentLogContext(aggregateType, id)` for the commands. A test proves that neither a successful statement nor a refused one (the database quotes the failing row in its detail) puts a position or a postal code in a log record | A logger in repositories | |
| D-21 | Errors | `FULFILLMENT_SERVICE_REQUEST_NOT_FOUND`, `_JOB_OFFER_`, `_ASSIGNMENT_`, `_APPOINTMENT_NOT_FOUND` (404), `FULFILLMENT_WRITE_CONFLICT` (409: a named unique constraint, including the second active assignment), `FULFILLMENT_WRITE_REJECTED` (500). Version conflicts use `VERSION_CONFLICT`. FIX-FUL-002 lists these in the API contract | | |
| D-22 | Package preset | Moves from `library.json` and base lint to `node` (as FIX-SUP-001 D-22); the Node crypto and the database client need it. Test scripts and three vitest configs copied from Supply | | |
| D-23 | Migration number | `0042`. `0041` is reserved by a parallel security lane. The migration gate refuses gaps, so this branch fails `db:validate` until 0041 exists on the branch. Locally an untracked 0041 placeholder (one `COMMENT ON`) stood in; it is not committed. **Renumber at merge if the order changes** (the file name, its first header line, the bundled-list comment in `platform/database/src/testing.ts` and the README mention) | | |
| D-24 | Immutability guards | Triggers (named CHECK errors) fix the identity of a request, an offer, an assignment and an appointment after insert; offer times once set; an ended assignment; the append-only tables refuse UPDATE, DELETE and TRUNCATE; ETA refuses UPDATE | Rely on the repository | A direct SQL edit cannot rewrite history |
| D-25 | Permissions | No permission, role or grant is added, so the identity census seeds test (`seeds.integration.test.ts`) is unchanged | | Authorization is FIX-FUL-002 and 005 |

## 5. Acceptance criteria mapped to tests

| Criterion | Test (all in `domains/marketplace-fulfillment/src`) |
| --- | --- |
| One migration passes `pnpm db:validate` and expand-then-contract | `pnpm db:validate` (with the 0041 stand-in), platform-database `migrations-gate.integration.test.ts` (the bundled lists equal the catalogue). One new migration, expand only (no drop, no rewrite) |
| Every entity has a repository; none is reachable from another domain | `schema.integration.test.ts` (nine tables); `transaction-required.test.ts` (ten repositories walked); `boundary.test.ts` (imports and SQL); `public.contract.test.ts`; `pnpm test:architecture` |
| A repository call outside a transaction is refused | `transaction-required.test.ts`: every method of every repository, walked, so a new unchecked method fails |
| The exclusivity constraint rejects a second active assignment | `offer-assignment.integration.test.ts`: sequential refusal, three-way race (exactly one wins), ended assignment frees the request |
| The contract surface lists only identifiers, DTOs and vocabularies | `public.contract.test.ts` (runtime list, source scan, empty events entry); `dto.test.ts` |
| Architecture dependency tests pass | `pnpm test:architecture` |
| Hard eligibility cannot be expressed in ranking (invariants 1 and 4) | `service-request-repository.integration.test.ts` (no ineligible value, override pairing); `offer-assignment.integration.test.ts` (offer and assignment need an admitted candidate); `schema.integration.test.ts` (no score or weight column) |
| Location is ephemeral projection data (invariant 5) | `schema.integration.test.ts` (exact column list), `appointment-projection.integration.test.ts` |
| No fee, price, payment or estimate column | `schema.integration.test.ts` over every column name |

## 6. Open decisions

OD-W4-05 (retention class named, no duration: D-9) and OD-W4-08 (no price column: D-14), as the requirement names them; OD-W4-02, 03, 04, 06, 09, 10 and 12 by the placeholders of D-2, D-3, D-7, D-8, D-9 and D-14. Nothing is invented.

## 7. Plan critique (fresh pass before code)

1. D-3 makes the database refuse an offer to a non-candidate. The alternative (a repository check) leaves a second writer free to skip it; the cost is that a candidate must exist before an offer, which invariant 1 requires anyway. Kept.
2. `OVERRIDDEN` is an engineering reading of invariant 6 ("unless an explicitly authorized/audited policy override exists"). The requirement draft says a candidate stores "the eligibility result it was admitted under"; the override reference is Trust & Risk's by id. If counsel or the founder wants no override path at all, one CHECK narrows it.
3. D-10 treats every request as exclusive. The draft says "per exclusive service request"; no source defines the other kind. If one exists the index gains a predicate in an expand migration.
4. The partial unique index on open offers (D-7) is per technician, not per request, so it decides nothing about OD-W4-02.
5. The location repository has a write method no caller uses. Removing it would make FIX-FUL-002 add one; the fail-closed behaviour belongs to the command, which refuses.
6. `dispatch_attempts.attempt_number` is computed in the insert. Two racing appends can both read the same maximum; the unique key makes the loser a conflict, and the caller retries. Tested with three racers.
7. Append-only tables stay deletable only by the owner role through DDL; a privacy deletion path (FD-14) would be an expand migration with its own guard. `TRUNCATE` is refused by trigger.
8. Hand-offs, not built here: the state machines and the guard on legal moves (FIX-FUL-003), the commands, ports and the matching policy kind (FIX-FUL-002), the events, consumers and the `aggregate_operations` expiry registration (FIX-FUL-004, held by D-13), authorization and the permission seed (FIX-FUL-002 and 005), the list queries and the `SERVICE_REQUEST_CANCELLED` producer (W4-C2, at FIX-FUL-002 planning).

## 8. Break-by-hand record

Each rule was broken once by hand (a scripted one-edit mutation of the named file), the named suite was run on local PostgreSQL 16 against `fixora_test_ful1`, the suite failed (exit non-zero, at least one test failed), and the file was restored. 23 of 23 caught; the tree matched the pre-break content afterwards.

| Rule broken | Suite that failed |
| --- | --- |
| Exclusive-assignment partial unique index removed | `offer-assignment.integration` |
| Offer's candidate foreign key removed | `offer-assignment.integration` |
| Assignment's candidate foreign key removed | `offer-assignment.integration` |
| `INELIGIBLE` added to the eligibility-result CHECK | `service-request-repository.integration` |
| Candidate append-only trigger removed | `service-request-repository.integration` |
| One assignment per offer key removed | `offer-assignment.integration` |
| `score` column added to candidates | `schema.integration` |
| `price_minor` column added to requests | `schema.integration` |
| `retention_days` column added to locations | `schema.integration` |
| Request identity guard trigger removed | `service-request-repository.integration` |
| Offer times guard disabled | `offer-assignment.integration` |
| Ended assignment may be reopened | `offer-assignment.integration` |
| Dispatch-attempt append-only trigger removed | `service-request-repository.integration` |
| Decision append-only trigger removed | `service-request-repository.integration` |
| Override pairing CHECK removed | `service-request-repository.integration` |
| Appointment's assignment foreign key removed | `appointment-projection.integration` |
| ETA append-only trigger removed | `appointment-projection.integration` |
| A state added to `SERVICE_REQUEST_STATES` | `vocabulary.test` |
| Transaction check dropped from `loadAssignment` | `transaction-required.test` |
| Save ignores the version | `service-request-repository.integration` |
| A repository exported from `public.ts` | `public.contract` |
| Request DTO leaks the requester | `dto.test` |
| A repository statement joins another schema | `boundary.test` |

Not broken by hand: the log-needle test (no repository logs row content, so there is nothing to break), and the retention hand-off test (it passes only while the registry lacks the table, which it already asserts).

## 9. Validation (real numbers)

Run on the branch head with a local PostgreSQL 16 (test database `fixora_test_ful1`) and the 0041 stand-in:

| Check | Result |
| --- | --- |
| Turbo build, lint, typecheck of the domain and platform-database | 18 of 18 tasks successful |
| Domain unit tests | 9 files, 54 tests passed |
| Domain contract tests | 1 file, 4 tests passed |
| Domain integration tests (real PostgreSQL) | 5 files, 44 tests passed |
| `platform/database` unit | 24 files, 397 tests passed |
| `platform/database` integration (migration gate, bundled lists) | 6 files, 54 tests passed |
| `pnpm test:architecture` | 27 tests passed |
| `scripts/validate-workspace.domains.test.mjs` and `workspace:validate` | 27 tests passed; structure valid |
| `pnpm contracts:validate` | OK, 135 operations, unchanged (no route, no schema, no contract file touched) |
| Not run | The `apps/api` integration suite: nothing this requirement touches is composed by `apps/api`. PostgreSQL 18: the CI battery runs it |

## 10. Completion

Built in the Wave 4 early start; no review has run yet. DONE only by the reconciliation after merge to `main`. After merge: migration `0042` applies on Development and Staging before the workers start, so the smoke ledger moves to 0042 (or the renumbered value). No route, no Railway variable, no permission.
