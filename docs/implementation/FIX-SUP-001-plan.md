# FIX-SUP-001 - Implementation Record

**Requirement:** `docs/requirements/wave-3/FIX-SUP-001.md` (on `docs/wave-3-plan`, DRAFT). Review tier HIGH: a migration and personal data.
**Branch and PR:** `req/FIX-SUP-001-supply-foundation`, worktree `/Users/nawaz/projects/fixora-sup001`, draft pull request.
**Early start:** the owner's Wave 3 early-start session of 2026-11-06. Wave 2 has priority; the Wave 2 lead merges. Edits `domains/marketplace-supply`, one migration, the bundled-migration lists and the Supply specification (one dated amendment).
**Decisions that bind (not reopened):** ADR-0010 to ADR-0012 Accepted; FD-14 statement 8 (idempotency keys 30 days); FD-01 statement 6 (ZIP coverage is data).

## 1. Check before building

Walked against `main` at `b547293`.

| Step | Finding |
| --- | --- |
| Dependencies | FIX-DATA-002, 003, 004, FIX-SEC-003, FIX-ID-001 DONE; the `supply` schema is in migration `0001`; `supply` is an approved schema with owner `marketplace-supply` |
| ADR-0012 partner roles (OD-W3-07) | **Not needed.** A role is a Customer & Identity assignment (R8): no Supply table holds a role, a permission or a membership, and this requirement seeds none, so R9's amendment trigger ("the first requirement that seeds such a role") is not met. No placeholder is used. The one schema fact near the question is D-3 |
| Organization identity | ADR-0012 needs an `organization` scope id and no source says which record it is. Nothing here needs it: OD-SUP-001-02 |
| `MinimumTicket` | An owned entity, but FD-12 lists it as open: D-10 stores no figure |
| `InsurancePolicy` state | The specification has no insurance machine, though `InsuranceExpirationScan` and "uploaded does not mean approved" apply: D-5 |
| Contractor status | No source defines one: omitted (D-2) |
| Credential evidence retention | Open (OD-W3-09): a named placeholder class (D-7) |

Nothing stops the work.

## 2. Primary flow mapped to work

| Flow step | Work |
| --- | --- |
| 2 aggregates | `ContractorRepository`, `TechnicianRepository` (technician with its profile children and records), `CredentialRepository` (credential, licence or insurance detail, evidence objects), `ServiceZoneRepository`, `ReferenceRepository` (trades, skills), and `recordOperation` on the operation repository |
| 3 migration | `platform/database/migrations/0029_supply-foundation.sql`, owner `marketplace-supply`: the fifteen entity tables plus `technician_skills`, `evidence_objects`, `aggregate_operations` |
| 4 contract | `contracts/public.ts` exports type-only identifiers and DTOs and the closed vocabularies |
| 5 manifest | Not changed |
| 6 tests | Unit, integration on real PostgreSQL, contract surface, README |

## 3. Files and shared-file ownership

| Area | Files | Shared with |
| --- | --- | --- |
| Domain | `domains/marketplace-supply/**` | nobody |
| Migration | `platform/database/migrations/0029_supply-foundation.sql` | the lead renumbers at merge if needed |
| Registry | one block each in `BUNDLED_MIGRATION_TABLES` and `BUNDLED_MIGRATION_FUNCTIONS` (`platform/database/src/testing.ts`) | every lane that adds a table; list-only conflicts |
| Lockfile | `pnpm-lock.yaml` for the domain's workspace links | every lane; regenerate at merge |
| Specification | `docs/04-domains/04-marketplace-supply.md`, one dated amendment | nobody |
| Not touched | `apps/**`, any other domain, `contracts/schemas/system-actors.json`, the catalog, the progress report | |

## 4. Decision list

Each decision stays inside the delegated boundary. The lead may overturn any of them.

| ID | Decision | Adopted | Alternatives | Permits |
| --- | --- | --- | --- | --- |
| D-1 | Repositories per aggregate | Section 2 | One per table | FIX-SUP-002 loads one aggregate per command |
| D-2 | `Contractor` columns | `legal_name` only, plus the standard columns. No status, no organization id, no market, no agreement record: no source defines them (OD-W3-01, OD-SUP-001-02). Proposed amendment if a contractor lifecycle is wanted | A status now | Later expand migrations |
| D-3 | `technicians.contractor_id` | `NOT NULL`: every technician belongs to one contractor, which fits ADR-0012's proposed default for a sole proprietor. `user_id` is nullable, because `INVITED` precedes an account, and required outside `INVITED` and `INACTIVE` (named `CHECK`). Unique on (contractor, user), not on user alone: whether a person may work for two contractors is undefined, so nothing forbids it. No contact column: an invitee's address belongs to Identity's invitation | Nullable contractor | Another OD-W3-07 answer is one expand migration |
| D-4 | Technician and credential status | The thirteen and six values of specification section 5, as named `CHECK`s; moves are FIX-SUP-003's | | |
| D-5 | `License` and `InsurancePolicy` | Each is a detail row of one `credentials` row, which holds the state, the expiry and the decision. `kind` (`LICENSE`, `INSURANCE`, `OTHER`) on the credential, and a composite foreign key `(credential_id, kind)` from each detail table with `kind` fixed by `CHECK`, so a detail can only sit on a credential of its kind. One machine, so no insurance state is invented. Insurance is contractor-held: Data Architecture section 16 has a contractor prefix only. Dated amendment in the specification | A separate insurance state set (invented); no state on insurance (expiry and approval have nowhere to live) | FIX-SUP-003 has one credential machine |
| D-6 | Credential holder | `contractor_id` always; `technician_id` when the holder is a technician. Composite foreign key `(technician_id, contractor_id)` to `technicians (id, contractor_id)` keeps them consistent | Polymorphic holder column | AC-3 is a database fact |
| D-7 | `evidence_objects` | The sixteen Data Architecture section 17 columns (`asset_id` named `id`), `owner_domain = 'marketplace-supply'`, `owner_entity_type = 'Credential'`, `owner_entity_id` a foreign key to the credential. `object_key` is `{prefix}/{id}`, and a trigger requires the prefix to match the credential's holder and kind, because a `CHECK` cannot read the credential. Identity columns are fixed after insert, as `media_assets` does. `classification` fixed at `RESTRICTED`. `retention_policy` has one value, `SUPPLY_RETENTION_UNDECIDED` (OD-W3-09): no duration, nothing expires. `deletion_status`: `ACTIVE`, `DELETION_PENDING`, `DELETED`. `processing_status`: `PENDING_UPLOAD`, `UPLOADED`, `REJECTED`. `verified_at` is null until `verifyUpload` confirms | A key `CHECK` without the holder match | Authorization reads the row |
| D-8 | Append-only records | `background_checks` and `training_records` refuse `UPDATE`. They stay deletable: whether and when they go is OD-W3-09 | Refuse delete too (would block a future privacy path) | "No update path" is a database fact |
| D-9 | `BackgroundCheck` and `TrainingRecord` content | No state: each row records one result. Background check: `provider_key` (opaque token, no vendor, OD-W3-04), `provider_reference`, `outcome_code` (opaque), `occurred_at`. Training: `training_code` (opaque, OD-W3-10), `completed_at`, `recorded_by_user_id`. No report body or finding is stored | A status set (invented) | `RecordBackgroundCheck` appends a row |
| D-10 | `MinimumTicket` | `technician_id`, optional `trade_id`, no amount or currency column (FD-12, OD-SUP-001-01). An expand migration adds the figure | Amount column now (invents the shape of an open commercial value) | The entity exists; no value is implied |
| D-11 | `ServiceProfile` | One per technician. Holds `approved_at` and `approved_by_user_id` (both or neither): business plan section 8.8 makes an approved service profile an activation condition. Its content is the child tables (skills, zones, schedule, minimum ticket, exclusions, availability) | Copy the children into `jsonb` | FIX-SUP-003's gate input |
| D-12 | Opaque codes | `credential_code`, `trade_code`, `skill_code`, `equipment_code`, `preference_code`, `training_code`, `outcome_code` and `decision_reason_code` are `^[A-Z][A-Z0-9_]{0,63}$`. No list is seeded (OD-W2-03, OD-W3-02, OD-W3-10) | Invent lists | The lists arrive as data |
| D-13 | `ServiceZone` | `contractor_id`, optional `technician_id`, optional `trade_id`, and at least one of `service_region_id` (bare uuid of Home Intelligence) and `postal_code` (five digits, as `home.service_region_postal_codes`). Radius is omitted: only the business plan names it and nothing defines it. Zone status is omitted: "policy/ops validation" (contractor specification) has no states | A radius column | FIX-CON-007 sends ZIP lists |
| D-14 | `Availability` | Dated windows `starts_at`, `ends_at` (`ends_at` after `starts_at`) per technician. No assignment column (invariant 5). A recurring schedule has no source; G-3 is open | Weekly rules | An expand adds recurrence |
| D-15 | Child writes | `replace*` methods delete and re-insert a set under a `FOR UPDATE` lock on the technician row. Children have no outside references, and the caller's compare-and-set on the root orders commands | Row diffing | Simple, one statement pair per set |
| D-16 | Version columns | `version` on `contractors`, `technicians`, `credentials`. Compare-and-set through `versionedUpdate`; a stale save is `VERSION_CONFLICT` (409) | Version everywhere | |
| D-17 | Idempotency key | `aggregate_operations (aggregate_type, aggregate_id, operation_id)` primary key with `command`. `recordOperation` inserts `ON CONFLICT DO NOTHING`. No expiry here: FD-14 statement 8 keeps keys 30 days, so FIX-SUP-004 must register it with the retention job, as `case_operations` needs | One table per aggregate | FIX-SUP-003 replays safely |
| D-18 | Cross-schema ids | `user_id`, `decided_by_user_id`, `approved_by_user_id`, `recorded_by_user_id`, `uploaded_by`, `service_region_id` are bare uuids; the migration names no other schema | Foreign keys | Service extraction |
| D-19 | Classification | Column comments and the README: everything about credentials, licences, insurance, background checks, training and evidence is RESTRICTED; `legal_name` and `user_id` columns CONFIDENTIAL; trades and skills INTERNAL | | Review by grep |
| D-20 | Observability | Repositories take no logger. `supplyLogContext(aggregateType, aggregateId)` for the commands. A test proves a statement parameter never reaches a log line | A logger in repositories | |
| D-21 | Errors | `SUPPLY_CONTRACTOR_NOT_FOUND`, `SUPPLY_TECHNICIAN_NOT_FOUND`, `SUPPLY_CREDENTIAL_NOT_FOUND` (404), `SUPPLY_WRITE_CONFLICT` (409, a named unique constraint), `SUPPLY_WRITE_REJECTED` (500); conflicts on versions use `VERSION_CONFLICT` | | |
| D-22 | Package preset | Moves from `library.json` and `base` lint to `node` and the test scripts, as FIX-DIAG-001 did; the Node crypto and the database client need it | | |
| D-23 | Migration number | `0029`, the next free number on 2026-11-06; renumber at the lead's request | | |

## 5. Acceptance criteria mapped to tests

| Criterion | Test (all in `domains/marketplace-supply/src`) |
| --- | --- |
| Every owned entity; `db:validate` on PostgreSQL 16 and 18 | `schema.integration.test.ts`; `pnpm db:validate`; the PostgreSQL 18 run |
| No foreign key crosses a schema; architecture suite | `schema.integration.test.ts` reads `pg_constraint`; `pnpm test:architecture` |
| Credential holder and insurance holder | `credential-repository.integration.test.ts` |
| Evidence metadata | `schema.integration.test.ts`, `credential-repository.integration.test.ts` |
| No update path on background and training records | `append-only.integration.test.ts` |
| No role, assignment, price, insurance minimum or retention duration column | `schema.integration.test.ts` over every column name |
| Create, load, conflict, rollback | the repository suites and `rollback.integration.test.ts` |
| Public contract | `public.contract.test.ts` |

## 6. Open decisions

OD-W3-02, 03, 04, 07, 09, 10; OD-SUP-001-01; OD-SUP-001-02. Their effect is in `docs/execution/wave-3/founder-decisions-needed.md` and in section 4 above. Proposed: a contractor lifecycle (D-2), the radius and recurring schedule (D-13, D-14).

## 7. Plan critique (fresh pass before code)

1. D-5 reads three specification entities as one state holder. The alternative invents a state set, and `INSURANCE_RECORDED` still fits. Kept; it is a dated amendment the lead can refuse.
2. `kind = 'OTHER'` is a neutral bucket, not a credential category: it means "no detail table". Kept.
3. D-3's `CHECK` allows `INACTIVE` without a user, so a withdrawn invitation can end. FIX-SUP-003 needs that row.
4. A required `expires_at` is left to FIX-SUP-003's guard and a `CHECK` on verified states, so a submitted credential can still lack it.
5. D-7's trigger reads `credentials` inside the schema only, so the migration still names one schema.
6. `aggregate_operations` has no foreign key: it serves three roots. A wrong id only wastes a row.

## 8. Break-by-hand record

Commit `529f557`, 2026-11-06. Each rule was broken once by hand, the named suite was run on local PostgreSQL 16, the named test failed with exit 1, and the file was restored with `git checkout`. 17 of 17 caught; the tree was clean afterwards.

| Rule broken | Test that failed |
| --- | --- |
| Credential holder foreign key removed | `credential-repository`: cannot name another contractor |
| Insurance holder `CHECK` removed | `credential-repository`: held by a contractor only |
| Detail-kind foreign key removed | `credential-repository`: sit on a credential of its kind |
| Evidence key guard off | `credential-repository`: the guard refuses a key |
| Evidence identity guard off (`bucket`) | `credential-repository`: identity of an object is fixed |
| Training update trigger removed | `append-only`: training record |
| Background update trigger removed | `append-only`: background check |
| `amount_minor` column added | `schema`: no column stores |
| `partner_role` column added | `schema`: no column stores |
| User-required `CHECK` removed | `technician-repository`: past INVITED |
| Decided-status `CHECK` removed | `credential-repository`: a decided state needs |
| `REVOKED` added to the vocabulary | `schema`: every vocabulary equals |
| A conflict constraint dropped from the list | `technician-repository`: unique opaque codes |
| `status_changed_at` always moves | `technician-repository`: status_changed_at |
| A repository exported from `public.ts` | `public.contract`: runtime exports |
| The credential DTO leaks the decider | `dto`: no decider |
| The evidence key loses the holder | `evidence-key`: three private prefixes |

Not broken by hand: the log-needle test, which needs a repository that logs, and none does.
