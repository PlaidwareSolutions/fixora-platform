# FIX-SUP-001 - Implementation Record

**Requirement:** `docs/requirements/wave-3/FIX-SUP-001.md` (on `docs/wave-3-plan`, DRAFT). Review tier HIGH: a migration and personal data.
**Branch and PR:** `req/FIX-SUP-001-supply-foundation`, worktree `/Users/nawaz/projects/fixora-sup001`, draft pull request.
**Early start:** the owner's Wave 3 early-start session of 2026-11-06. Wave 2 has priority; the Wave 2 lead merges. Edits `domains/marketplace-supply`, one migration, the bundled-migration lists and the Supply specification (one dated amendment).
**Decisions that bind (not reopened):** ADR-0010 to ADR-0012 Accepted; FD-14 statement 8 (idempotency keys 30 days); FD-01 statement 6 (ZIP coverage is data).

## 1. Check before building

Walked against `main` at `b547293`. The branch now includes `main` at `4a984e6` (merged 2026-11-06 at the re-review fixes), and `0029` is still the next free migration number there.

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
| D-15 | Child writes | `replace*` methods delete and re-insert a set, and take the root version the caller read: they compare it and bump it, as a save does, so two commands cannot silently overwrite each other's set (review finding). Technician sets use the technician version; zones use the contractor version. Each returns the new version | Row diffing; a lock without a version | One statement pair per set, and a stale caller is told |
| D-16 | Version columns | `version` on `contractors`, `technicians`, `credentials`. Compare-and-set through `versionedUpdate`; a stale save is `VERSION_CONFLICT` (409) | Version everywhere | |
| D-17 | Idempotency key | `aggregate_operations (aggregate_type, aggregate_id, operation_id)` primary key with `command`. `recordOperation` inserts `ON CONFLICT DO NOTHING`. No expiry here: FD-14 statement 8 keeps keys 30 days, so FIX-SUP-004 must register it with the retention job, as `case_operations` needs | One table per aggregate | FIX-SUP-003 replays safely |
| D-18 | Cross-schema ids | `user_id`, `decided_by_user_id`, `approved_by_user_id`, `recorded_by_user_id`, `uploaded_by`, `service_region_id` are bare uuids; the migration names no other schema | Foreign keys | Service extraction |
| D-19 | Classification | Column comments and the README: everything about credentials, licences, insurance, background checks, training and evidence, evidence metadata included, is RESTRICTED; `legal_name` and `user_id` columns CONFIDENTIAL; trades and skills INTERNAL | | Review by grep |
| D-20 | Observability | Repositories take no logger. `supplyLogContext(aggregateType, aggregateId)` for the commands. Tests prove that neither a successful statement nor a refused one, whose PostgreSQL detail quotes the row, puts a parameter in a log line or the public error message. The FIX-DATA-003 error stays on `cause`, which is server-side only | A logger in repositories | |
| D-21 | Errors | `SUPPLY_CONTRACTOR_NOT_FOUND`, `SUPPLY_TECHNICIAN_NOT_FOUND`, `SUPPLY_CREDENTIAL_NOT_FOUND` (404), `SUPPLY_WRITE_CONFLICT` (409, a named unique constraint), `SUPPLY_WRITE_REJECTED` (500); conflicts on versions use `VERSION_CONFLICT` | | |
| D-22 | Package preset | Moves from `library.json` and `base` lint to `node` and the test scripts, as FIX-DIAG-001 did; the Node crypto and the database client need it | | |
| D-23 | Migration number | `0029`, the next free number on 2026-11-06; renumber at the lead's request | | |
| D-24 | Detail columns | No source lists them, so these are engineering choices the lead can overturn. Licence: `license_number`, `issuing_authority`, `jurisdiction` (ISO 3166-2, the form markets use), optional `trade_id`. Insurance: `carrier_name`, `policy_number`, `effective_at`. Background check: `provider_reference`. Training: `recorded_by_user_id`. They are the facts needed to identify the document; none is a rule, a value of a policy or a threshold. Coverage amounts and additional-insured status stay out (OD-W3-03) | Opaque `jsonb` detail | A reviewer can identify the document |
| D-25 | Expiry on verified states | `credentials_verified_expiry_check` requires `expires_at` on `VERIFIED`, `EXPIRING` and `EXPIRED`. It reads the machine of specification section 5, which ends in `EXPIRED`, and fails closed on the open question OD-SUP-003-03. A different answer loosens it by dropping one `CHECK`, an expand step | No `CHECK`, guard in code only | Eligibility never meets a verified credential with no expiry |
| D-26 | Fixed columns | A trigger fixes a credential's `contractor_id`, `technician_id` and `kind`, because the evidence key and detail rows derive from them (review finding). Once an object is verified its size, checksum and times are fixed, and a `DELETED` object stays deleted | Rely on the repository | AC-4 holds at the database after insert too |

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
7. D-8 leaves delete open, so deleting and re-inserting a background or training record is a rewrite path, and `TRUNCATE` is not guarded. Accepted until OD-W3-09 says what may be deleted; only the repositories write these tables, and they have no delete method.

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

Second pass after the review fixes, commit `c1af2c2`, same method, 7 of 7 caught:

| Rule broken | Test that failed |
| --- | --- |
| Credential holder trigger removed | `credential-repository`: fixed once it exists |
| Verified size made free | `credential-repository`: stays as verified |
| Deleted object allowed back | `credential-repository`: stays as verified |
| Upload confirmation ignores status | `credential-repository`: only a pending active |
| A replace ignores the version | `technician-repository`: one wins |
| Retried create not a conflict | `technician-repository`: retried create |
| Unknown technician record unchecked | `technician-repository`: unknown technician |

Not broken by hand: the two log-needle tests, which need a repository or platform layer that logs row content, and none does.

## 9. Independent review

One reviewer, tier HIGH, three lenses, read only, at `ed828d1`, in a detached worktree. It ran nothing. No blocker. Seven should-fix findings, the rest minor.

| Finding | Severity | Resolution |
| --- | --- | --- |
| Evidence key guard holds only at insert; a credential's holder and kind could change | Should-fix | Fixed: `credentials_guard` (D-26), test |
| `confirmEvidenceUpload` had no preconditions and the wrong not-found | Should-fix | Fixed: pending and active only, order checked, `SUPPLY_EVIDENCE_NOT_FOUND`, `SUPPLY_EVIDENCE_NOT_PENDING`, tests |
| `replace*` outside compare-and-set; no concurrency test | Should-fix | Fixed: D-15, concurrency tests for a replace and a save |
| Detail columns with no decision | Should-fix | Recorded: D-24 |
| Expiry `CHECK` bakes in an open decision | Should-fix | Recorded: D-25. Kept, as the fail-closed reading |
| Verified size and checksum rewritable; `DELETED` reversible; `UPLOADED` without a time | Minor | Fixed: guard and `evidence_objects_uploaded_status_check` |
| Indexes on `trade_id` missing | Minor | Fixed: three indexes |
| A comment named another schema | Minor | Fixed |
| `OTHER` not in the amendment | Minor | Fixed in the amendment. The finding's other half was wrong: D-5 lists it |
| Evidence classification split unrecorded; test covers 4 objects | Minor | Fixed: metadata RESTRICTED, test covers 6 |
| D-20 claimed more than the test showed | Minor | Fixed: failing-statement test, D-20 reworded |
| Expected refusals surface as 500 | Minor | Partly fixed: retried creates are 409, a record for an unknown technician is 404. Not changed: an unknown skill or trade id, a place-less zone and an inverted window stay `SUPPLY_WRITE_REJECTED`; FIX-SUP-002 validates its inputs and must map them |
| `replaceZones` does not dedupe its input | Minor | Not changed: a duplicate is a caller fault and answers 409, tested |
| Delete then re-insert rewrites an append-only record; `TRUNCATE` unguarded | Minor | Accepted: critique item 7 |
| Forbidden-column test is a name regex | Minor | Widened; it remains a name check |
| "No seed" test passes only on a reset database | Minor | Not changed: a just-migrated database is what it tests |
| Surface test for update methods is shallow | Minor | Not changed: the trigger test is the proof |
| No recorded PostgreSQL 18 run | Caveat | The battery runs it on the final head |

## 10. Re-review

A second review of `e45a9f7` returned two findings that belong to this branch (M2 and M6; M1, M3, M4 and M5 are in the operations and tests of FIX-SUP-003). Fixed at `7946120`, with `main` at `4a984e6` merged.

| Finding | Severity | Resolution |
| --- | --- | --- |
| M2: nothing fixed a credential's code or dates after a decision | Should-fix | Fixed. No operation changes `credential_code`, `submitted_at`, `issued_at` or `expires_at` (FIX-SUP-003 has no renewal or resubmission; a renewal would be a new credential), so `credentials_guard` now fixes all four from the moment the row exists (`credentials_code_dates_fixed`), and `saveCredential` no longer writes `issued_at` or `expires_at`: they are gone from `UPDATE_SQL` and from `CredentialState`. Migration `0029` edited in place; no new migration. Test: a direct `UPDATE` of each of the four is refused and the row is unchanged |
| M6: tests that read outside their package replayed from the Turbo cache | Should-fix | Fixed with declared `inputs` in `turbo.json` (Turbo 2.11.4 takes root-relative `$TURBO_ROOT$` globs): `@fixora/domain-diagnosis-ai#test` (the release-gate scan reads every source file in the repository, the plan tables, the runbook, the event contracts and a migration) and `@fixora/domain-marketplace-supply#test` (the plan table). Checked with `turbo run test --dry=json`: editing a Supply plan or an `apps/api` source file changes the task hash. No parallel job added; a change to a source file elsewhere reruns the Diagnosis unit tests, a few seconds. The false comment in `.github/workflows/ci.yml` is corrected |

Hand-off, not changed: the Diagnosis release-gate scan is not narrowed. It still walks the whole repository, which is why its inputs are broad.

Break-by-hand for M2, after the fix was committed, on local PostgreSQL 16 on a fresh database:

| Rule broken | Test that failed |
| --- | --- |
| The `expires_at` clause removed from `credentials_guard` | `credential-repository`: the code, the submitted time and the dates of a credential are fixed once it exists (1 failed, 45 passed); the file was restored with `git checkout` and the suite passed again, 46 of 46 |

## 11. Completion

Built in the Wave 3 early start, taken over by the Wave 2 lead on 2026-11-06. Independent HIGH review, then a second review of the fixes at `e45a9f7` (no blocker, no major; M2 and M6 belong here, both fixed), read by the lead at the fixed head. Security review of `af4963a..7d556f2`: no findings; its obligations are in the FIX-SUP-002 requirement. The planning sequence stays DRAFT: merging this does not approve Wave 3.

**After merge:** migration `0029` applies on Development and Staging before the workers start, so the smoke ledger moves to 0029. No route, no new Railway variable. `service_profiles.approved_at` has no writer until FIX-SUP-002, and `supply.aggregate_operations` is not registered for its 30-day expiry until FIX-SUP-004.
