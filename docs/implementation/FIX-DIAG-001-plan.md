# FIX-DIAG-001 - Implementation Record

**Requirement:** `docs/requirements/wave-2/FIX-DIAG-001.md` (Diagnosis & AI: schema, aggregate and repository foundation; Wave 2, sequence 01 of 12, P0; owner `diagnosis-ai`). Prompt: `docs/prompts/wave-2/FIX-DIAG-001_CLAUDE_PROMPT.md`. Review tier STANDARD.
**Branch and PR:** `req/FIX-DIAG-001-diagnosis-foundation`, worktree `/Users/nawaz/projects/fixora-diag001`, draft pull request #196 with base `docs/wave-2-plan` (the branch that holds the Wave 2 requirement files), `origin/main` merged before any code.
**Early start:** lane A, approved by the founder on 2026-11-03 (`docs/execution/wave-2/founder-decisions-needed.md` section 1). Wave 1 merges come first; this lane pauses first. It edits `domains/diagnosis-ai`, one migration, and the registry lines named in section 3, nothing a Wave 1 lane owns.
**Decisions that bind (not reopened):** ADR-0010 to ADR-0012 Accepted; FD-14 statements 2, 5 and 7; OD-W2-06 (the versioned estimate record is built, no figure is shown in Wave 2).

## 1. Sources read and what they fix

Domain specification sections 3 to 7, 12, 13, 17 to 19 and 22; Data Architecture sections 5 to 8, 10, 15 to 17 and 25; `platform/storage/src/metadata.ts` (the `ObjectMetadata` columns); the FIX-HOME-001 and FIX-RISK-001 layers (`0008`, `0010`: named constraints, append-only triggers, `sql.ts`, repository test support, `BUNDLED_MIGRATION_TABLES`); the FIX-DATA-004 follow-up (the first owning domain creates `diagnosis.media_assets`); the migration owner rule (`-- owner: diagnosis-ai`, only the `diagnosis` schema may be named).

## 2. Primary flow mapped to work

| Flow step | Work |
| --- | --- |
| 2 aggregates | Four repositories over transaction boundaries, not one per table: `DiagnosticCaseRepository` (case, intake answers, media assets with transcripts), `AnalysisRepository` (AI analysis with hypotheses and safety findings, append-only), `HumanReviewRepository` (review, versioned), `ResultRepository` (recommendations, preliminary scopes, estimates with versions). `VersionRecordRepository` for model, prompt and rule versions. |
| 3 migration | `platform/database/migrations/0021_diagnosis-foundation.sql`, owner `diagnosis-ai`, fifteen tables for the fifteen entities plus `case_operations` (idempotency key). |
| 4 AIAnalysis | Provider, model, prompt and rule version references, input references and property-context version are `NOT NULL`, with checks; separate table from `human_reviews`; no technician or final-outcome column anywhere. |
| 5 contract | `contracts/public.ts` exports identifier and DTO types and the closed vocabularies only. |
| 6 manifest | Not changed: it already lists the fifteen entities (specification section 3); no entity is added. |
| 7 tests | Unit, integration on a real PostgreSQL, the architecture suite, the contract surface snapshot, the README. |

## 3. Files and shared-file ownership

| Area | Files | Shared with |
| --- | --- | --- |
| Domain | `domains/diagnosis-ai/**` (package.json scripts and dependencies, vitest configs, `src/domain`, `src/infrastructure/repositories`, `src/contracts/public.ts`, README) | nobody |
| Migration | `platform/database/migrations/0021_diagnosis-foundation.sql` | FIX-RISK-005 holds `0020`; the lead renumbers an unapplied file at merge (FIX-ID-001 D3) |
| Registry | one block in `BUNDLED_MIGRATION_TABLES` and `BUNDLED_MIGRATION_FUNCTIONS` (`platform/database/src/testing.ts`) | every lane that adds a table touches the same constants; merge conflicts are list-only |
| Lockfile | `pnpm-lock.yaml` for the new workspace links of the domain package | every lane; regenerated at merge |
| Not touched | `apps/api/src/bootstrap.ts`, `domains/diagnosis-ai/manifest.yaml`, any other domain, the specifications | |

## 4. Decision list

Each: recommended option (adopted inside the delegated boundary), alternatives, what adopting it permits.

| ID | Decision | Adopted | Alternatives | Permits |
| --- | --- | --- | --- | --- |
| D-1 | Case status values | The ten values of the requirement; `SERVICE_REQUESTED`, `DIY_RESOLVED`, `ESCALATED` are not added (requirement D-1; proposed amendment A-1). Status is a named `CHECK`, so a later value is a one-line expand migration | Add the three | Wave 4 adds `SERVICE_REQUESTED` by widening the check |
| D-2 | Transcript text and FD-14 statements 2 and 5 | `transcripts` is a separate table whose rows may be deleted; no deletion path is written here. FD-14 "Consequences by data class" answers statement 2 against 5: account deletion deletes the transcript, and FIX-DIAG-004's deletion consumer is not blocked. OD-DIAG-001-01 is narrowed to one question, whether a transcript can ever be an anonymised property fact (FD-14 F-1 counsel item 6). A media asset has numbered revisions, `unique (media_asset_id, revision)`: the AI original is revision 1 and a human correction a later revision, both kept; a replay of a stored id is compared and a different content is `DIAGNOSIS_TRANSCRIPT_CONFLICT` (409), as the version records do | Keep the transcript on the media row (couples two retention classes); one transcript per asset (a correction cannot be stored) | Either answer to the narrowed question needs no schema change |
| D-3 | Repositories per aggregate | Four aggregate repositories plus the version-record repository (section 2) | One per table | FIX-DIAG-002 loads one aggregate per command |
| D-4 | Version column | `version` on `diagnostic_cases` and `human_reviews` only (requirement Concurrency). Save is compare-and-set through `versionedUpdate`; a stale save is `VERSION_CONFLICT` (409, `details.current_version`) and writes nothing | A version on every table | Children are written as a difference under the aggregate row lock, as FIX-HOME-001 D9 |
| D-5 | Append-only records | `model_versions`, `prompt_versions`, `rule_versions`, `estimate_versions`, `preliminary_scopes`, `ai_analyses`, `ai_hypotheses` and `safety_findings` refuse `UPDATE`, `DELETE` and `TRUNCATE` by trigger. They hold opaque codes and references, not personal data, and invariant 2 needs the AI-versus-human trace kept. The personal data of the schema is in `intake_answers`, `transcripts`, `human_reviews.reviewer_notes` and `media_assets` (confirmed against the migration); those stay deletable for FD-14 statements 2 and 5 | Leave delete open on analyses for the privacy workflow (the trace could then be erased) | "Version records have no update path" is a database fact, tested through SQL, and the repository exposes no update method |
| D-6 | Version-record content | `model_versions` (provider key, model key, version label), `prompt_versions` and `rule_versions` (key, version number, SHA-256 of the governed content). The prompt and rule text live in governed content, not in a column (Constitution section 33: no rule or threshold is invented). Provider key is an opaque lower-case token; no vendor name is chosen (OD-W2-01) | Store the prompt text | A provider adapter (FIX-DIAG-004) fills the keys |
| D-7 | `AIAnalysis` evidence | `provider_key` (a composite foreign key `(model_version_id, provider_key)` to `model_versions (id, provider_key)` keeps it equal to the model version's provider), the three version references (foreign keys), `input_references` (non-empty `jsonb` array of `{kind, id}`), `property_context_version >= 1` (the Home Intelligence property version read when the analysis ran; an opaque integer), `outcome` (the five values of specification section 5), `source_type = 'AI_INFERRED'`, `confidence` optional in 0..1, `recorded_at` | Nullable versions | Invariant 2 is a `NOT NULL` and `CHECK` fact, tested with each column null |
| D-8 | Human review kept apart | `human_reviews` is its own table with `source_type = 'HUMAN_REVIEWED'`; it names the analysis it reviews and carries the reviewer and notes. No AI column lives there and no review column lives on `ai_analyses` | One `reviews` table with a kind | Invariant 1 |
| D-9 | `HumanReview` status | `REQUESTED`, `IN_PROGRESS`, `COMPLETED`, a named `CHECK` (the specification names the entity and its version column but not its states; the case states `REVIEW_REQUIRED` and `REVIEWING` are the mirror). `outcome` is required when `COMPLETED`, absent before; at most one non-completed review per case. Transitions are FIX-DIAG-003's. Proposed amendment A-2: write the review states into the specification | Omit the column | FIX-DIAG-003 owns moves |
| D-10 | Provenance on AI-derived records | `source_type`, `confidence`, `recorded_at` on hypotheses, findings, recommendations and transcripts; the `source_reference` of a hypothesis or finding is its `analysis_id` foreign key, of a recommendation its analysis or review. `AI_INFERRED` needs an analysis (or a model version for a transcript), `HUMAN_REVIEWED` needs a review. The columns `observed_at`, `status`, `created_by`, `supersedes_reference` of Data Architecture section 8 are not stored on these rows: they are immutable results with their actor in the analysis or review row | All nine columns everywhere | No invented provenance |
| D-11 | Meaning not defined by the specification | `AIHypothesis` is a rank, an opaque `hypothesis_code` and a confidence; `SafetyFinding` an opaque `finding_code` (hazard list = OD-W2-04, severity not stored); `Recommendation` an opaque `recommendation_code`; `PreliminaryScope` and `EstimateVersion` carry a `content jsonb` object whose shape FIX-DIAG-002 defines, a `finality` column that can only hold `NON_FINAL` (invariant 5), and no price column (OD-W2-06, FD-12). Codes are `^[A-Z][A-Z0-9_]{0,63}$` | Invent vocabularies | Trade list, hazard list and DIY rules arrive as data with their open decisions |
| D-12 | `media_assets` | The seventeen columns of Data Architecture section 17 (renaming `asset_id` to `id`, with `owner_domain = 'diagnosis-ai'`, `owner_entity_type = 'DiagnosticCase'`, `owner_entity_id` = the case id, a foreign key); `object_key` unique; `classification` fixed at `RESTRICTED`; `bucket` text; key shape checked against the four prefixes of Data Architecture section 16 (`diagnostics/{case}/original|frames|audio|processed/`); `retention_policy`, `deletion_status`, `processing_status` closed vocabularies below. No byte, no URL, no signed link is stored | Free text vocabularies | Authorization uses the row, not the key |
| D-13 | Media vocabularies | `retention_policy`: `DIAGNOSTIC_RAW_MEDIA` (original video and audio only, as FD-14 statement 5 says; bound to that class by FIX-DIAG-004) and `DIAGNOSTIC_DERIVED` (key frames, diagnosis photos and processed objects). The founder decided on 2026-11-04 (round 2) that photos are treated like key frames, so a photo takes `DIAGNOSTIC_DERIVED`; the extracted audio track stays open (OD-DIAG-001-02 below); no duration is stored or computed. `deletion_status`: `ACTIVE`, `DELETION_PENDING`, `DELETED`; there is no `HELD`, because a legal or claim hold is Trust & Risk's `RetentionHold` (ADR-0010) and a copy here would be a second source of truth. `processing_status`: `PENDING_UPLOAD`, `UPLOADED`, `PROCESSING`, `PROCESSED`, `REJECTED`, `FAILED`. `verified_at` is null until `verifyUpload` confirms (Constitution section 23). Content type, size and count limits are not checked: OD-W2-02 | Defer vocabulary | FIX-DIAG-004 binds retention; no limit invented |
| D-14 | Idempotency key | `case_operations (diagnostic_case_id, operation_id)` primary key plus `command` text; `recordOperation` inserts `ON CONFLICT DO NOTHING` and returns `{ recorded: false }` for a replay. The HTTP store stays FIX-API-003's. The table has no expiry; FD-14 statement 8 keeps idempotency keys 30 days, so the retention requirement must cover `case_operations` | A column on each table | FIX-DIAG-002 retries without duplicates |
| D-15 | Cross-schema ids | `user_id`, `household_id`, `property_id`, `equipment_id`, `reviewer_user_id` are bare uuids, no foreign key; the migration names no other schema | Foreign keys | Service extraction (Data Architecture section 10) |
| D-16 | Classification | Recorded in the column comments (`COMMENT ON COLUMN`) and in the README: transcripts, media metadata, safety findings, reviewer notes and intake answers CONFIDENTIAL; the object itself RESTRICTED | Not recorded | Review by grep |
| D-17 | Observability | The repositories take no logger and log nothing (the FIX-HOME-001 D10 pattern: the `database.transaction` line of FIX-DATA-003 is the record). `diagnosisLogContext(aggregateType, aggregateId)` returns `{ domain: 'diagnosis-ai', aggregate_type, aggregate_id }` for the commands of FIX-DIAG-002; a test proves no repository statement parameter text reaches a log line | A logger in the repository | No media, transcript or answer text in a log |
| D-18 | Errors | `DIAGNOSIS_CASE_NOT_FOUND` (404), `DIAGNOSIS_REVIEW_NOT_FOUND` (404), `DIAGNOSIS_WRITE_REJECTED` (500, constraint violation or guard refusal, FIX-DATA-003 error on `cause`); conflicts use `VERSION_CONFLICT` | New conflict code | A stable machine-readable set |
| D-19 | Transaction | Every repository method asserts a `Transaction`; a call outside one is a `TypeError` (the FIX-DATA-003 helper refuses the write; no method opens its own transaction) | Pool handle | AC "write outside a transaction is refused" |
| D-20 | Public contract | `contracts/public.ts` exports type-only identifiers and DTOs and the closed vocabulary constants; no repository, row, SQL or `Transaction` type. A snapshot test holds the runtime export list | Export repositories | Other domains cannot import persistence |
| D-21 | Migration numbering | `0021`; renumber at merge | | |

## 5. Acceptance criteria mapped to tests

| Criterion | Test (all in `domains/diagnosis-ai/src`) |
| --- | --- |
| Migrations create every owned entity; `db:validate` passes statically and on PostgreSQL 16 and 18 | `schema.integration.test.ts` (fifteen tables present, no foreign key crosses a schema, comments); `pnpm db:validate`; the PostgreSQL 18 run on the lane cluster |
| No foreign key crosses a schema; the architecture suite refuses cross-domain access | `schema.integration.test.ts` reads `pg_constraint`; `pnpm test:architecture` |
| An `AIAnalysis` cannot be stored without versions, inputs and property-context version | `analysis-repository.integration.test.ts`: each column null or empty, each refused by name |
| Version records and estimate versions have no update path | `append-only.integration.test.ts` through SQL and the repository surface (no update method) |
| Human review and AI analysis are separate rows; no column mixes them | `schema.integration.test.ts` column sets; `review-repository.integration.test.ts` |
| `media_assets` has the section 17 columns and a unique object key | `schema.integration.test.ts`, `case-repository.integration.test.ts` |
| Create, load, compare-and-set conflict and rollback | `case-repository.integration.test.ts`, `review-repository.integration.test.ts`, `rollback.integration.test.ts` |
| Public contract exports no repository or persistence type | `public.contract.test.ts` (runtime export snapshot) and the architecture suite |
| Failure tests | `rollback.integration.test.ts`: rolled-back write leaves nothing; stale version is `VERSION_CONFLICT` |
| Unit tests | vocabulary, DTO mapping, errors, log context, SQL helper |

## 6. Open decisions this requirement records, none invented

| ID | Owner | Effect here |
| --- | --- | --- |
| OD-W2-01 AI vendor | Founder (vendor choice) | `provider_key` is an opaque token; no vendor, no SDK |
| OD-W2-02 media limits | Founder | no content-type, size, duration or count check |
| OD-W2-03 trades | Founder | `hypothesis_code` is opaque |
| OD-W2-04 safety rules and DIY | Founder, counsel | `finding_code` and `recommendation_code` are opaque; no threshold |
| OD-W2-06 estimates | Decided (build, show nothing) | no price column |
| OD-DIAG-001-01 transcript as an anonymised property fact | Founder with counsel (FD-14 F-1 item 6); the single question left, since FD-14 "Consequences by data class" settles that account deletion deletes the transcript | none; it does not block FIX-DIAG-004's deletion of transcripts |
| OD-DIAG-001-02 photos and the extracted audio track | Photos: decided 2026-11-04 (founder, round 2): treated like key frames, kept with the home record, deleted with personal media on account deletion. Audio track: founder with counsel (FD-14 statement 5 names raw audio deleted at one year and lists key frames, transcript and findings as kept) | Photos are `DIAGNOSTIC_DERIVED` (D-13). `DIAGNOSTIC_RAW_MEDIA` is original video and audio; the default reading is that the extracted `audio/` track is deleted with the raw media, which counsel may confirm. FIX-DIAG-004 binds the classes |

Proposed amendments (written here, specifications untouched): A-1 the case status set (requirement); A-2 the `HumanReview` states of D-9; A-3 the media retention, deletion and processing vocabularies of D-13 become part of the Data Architecture section 17.

## 7. Plan critique (fresh pass before code)

1. A foreign key from `ai_analyses` to the version records blocks deleting a version, which is the intended meaning of immutable once referenced; the three version tables refuse delete anyway, so no ordering problem arises. Kept.
2. Refusing delete on `ai_analyses` does not block the FD-14 deletion path: analyses, hypotheses, findings and scopes hold opaque codes and references, and the personal data (transcripts, intake answers, reviewer notes, media metadata) stays deletable. Review fix: delete and truncate are now refused (D-5).
3. `property_context_version` could be misread as a foreign key. It is a plain integer with no schema reference, so the migration names no `home` object. Kept, stated in the column comment.
4. `human_reviews` "at most one open per case" is a business rule not in the specification. It strengthens the data shape and is removable by dropping one index; recorded as a choice of D-9, not a state rule. Kept.
5. A repository per aggregate exposes four classes where FIX-DIAG-002 may want one unit of work. All methods take the caller's `Transaction`, so commands compose them. Kept.
6. Risk of silently inventing vocabulary: every closed set is a named `CHECK` that a later expand migration widens; each is listed in the README. Kept.
7. CI uses PostgreSQL 16 with glibc `en_US`; any SQL ordering compared with a JavaScript sort uses `COLLATE "C"`, and the repository orders by key columns with an explicit `COLLATE "C"` where text sorts.

## 7a. Review follow-ups recorded for later requirements (no code here)

- FIX-DIAG-004: the "one year after the job closes" clock of FD-14 statement 5 has no anchor column yet. FIX-DIAG-004 adds it by an expand migration. It also deletes transcripts on account deletion without waiting for OD-DIAG-001-01.
- FIX-DIAG-003: guard `COMPLETED` reviews against change (`review-repository.ts` `saveReview` accepts any state today). It must also say which of `SERVICE_REQUESTED`, `DIY_RESOLVED` and `ESCALATED` Wave 2 can reach; the next state after `SAFETY_ESCALATION` decides `ESCALATED`.
- Retention requirement: `case_operations` has no expiry (FD-14 statement 8, 30 days); that requirement covers it.
- FIX-DIAG-002: the OD-W2-06 no-figures guard on `content jsonb` of preliminary scopes and estimate versions belongs to its shape validator.
- Transcripts are not append-only in the database; corrections are new revisions by repository contract, and the transcript rows stay deletable for FD-14.

## 8. As built (deltas from the plan above)

- Layout follows the workspace validator (`REPO_DOMAIN_LAYOUT`): value objects, checks, media key and log context under `src/domain/value-objects/`, aggregate types, repository interfaces and DTOs under `src/domain/aggregates/`, errors under `src/domain/errors/`.
- Test files: `schema`, `case-repository`, `analysis-repository`, `review-repository`, `results-repository`, `append-only` and `rollback` integration suites, unit suites for vocabulary, DTOs and the SQL helpers, and `contracts/public.contract.test.ts`. Rollback includes the log assertion of D-17.
- The suite lifecycle takes the `@fixora/platform-database/testing` entry as an argument, because only test files may import it.
- `listCasesByStatus` and `listReviewsByStatus` serve the status/time indexes; they return DTO-free domain objects and are not exported.
- Verification run: `pnpm test` and `pnpm test:integration` of the domain, `pnpm test:contract`, `pnpm test:architecture`, `pnpm db:validate`, lint, typecheck and build of the domain, lint and typecheck of `platform/database`, the `platform/database` unit and integration suites (the migration gate holds `BUNDLED_MIGRATION_TABLES` equal to the catalogue), on PostgreSQL 16 and 18. The full battery ran later; section 9.2 records it.
- Not done here by design: progress-report edit (outside the lane's file boundary; the lead updates it with the merge), manifest change (none needed), `apps/api/src/bootstrap.ts` (not touched).

## 9. Completion evidence

Written at the end of implementation (2026-11-04), on this branch, for PR #196. The requirement started early by founder decision (2026-11-03, lane A); Wave 1 merges come first. This branch sets no row of the progress report: DONE there means merged to `main`, and the post-merge reconciliation sets the row. The requirement file is marked DONE here as the completion step, as FIX-HOME-004's was (PR #180), with every box ticked that this record proves; the progress-report box stays open.

### 9.1 What was built

- **Migration** `platform/database/migrations/0021_diagnosis-foundation.sql` (owner `diagnosis-ai`): the fifteen owned entities of specification section 3 plus `case_operations` (the per-case operation key), named `CHECK` vocabularies, append-only triggers on the version records, estimate versions, analyses, hypotheses, findings and scopes. The migration ledger goes from 20 to 21.
- **Domain** (`domains/diagnosis-ai`): value objects and closed vocabularies, aggregate types and DTOs, four repositories plus the version-record repository over a caller-supplied transaction, the stable error codes, the log context, and the README.
- **Public contract:** `src/contracts/public.ts` exports identifiers, DTO types and the closed vocabularies only.
- **Registry:** one block in `BUNDLED_MIGRATION_TABLES` and `BUNDLED_MIGRATION_FUNCTIONS` (`platform/database/src/testing.ts`).
- **Not changed:** the manifest, `apps/api/src/bootstrap.ts`, any other domain, the specifications. No API route, event, job, Redis key, R2 object or Railway variable. The domain has no routes yet, so nothing is exposed.

### 9.2 Battery (branch head `23dfc0d`, 2026-11-04)

Logs are kept in the lead's scratchpad `diag001-battery` directory. All 15 steps exited 0.

| Check | Result |
| --- | --- |
| `pnpm lint` (82 tasks), `typecheck` (80), `build` (53), `contracts:validate` (64 operations, contract version 1.0.0), `events:validate` (164 catalogued event types, 27 registered contracts), `db:validate` (21 migrations, 0001..0021), `bundles:check`, `format:check`, planning docs (67 files) | all exit 0 |
| `pnpm test:architecture` | 27 passed (28 tasks) |
| `pnpm test` | 63 Turbo tasks; root `node:test` 1,293 pass, 0 fail; Vitest 3,132 passed across 36 packages, 1 skipped (pre-existing, `platform-policy`); Diagnosis & AI 24 passed in 4 files |
| `pnpm test:contract` (35 tasks) | 63 passed across 8 packages, of which Diagnosis & AI 3 |
| `pnpm test:integration`, local PostgreSQL | 42 of 42 tasks; 1,219 passed across 15 packages; Diagnosis & AI 48 passed in 7 files |
| `pnpm test:integration`, PostgreSQL 18 | 42 of 42 tasks; 1,219 passed; Diagnosis & AI 48 passed in 7 files |
| `pnpm test:integration:recovery` | 9 pass, 0 fail |

### 9.3 Acceptance criteria to proof

| AC | Proof |
| --- | --- |
| AC-1 migrations create every owned entity; `db:validate` passes | `pnpm db:validate` OK (21 migrations). `schema.integration.test.ts` "AC-1" (fifteen entity tables plus the operation key) and "the domain vocabularies equal their named CHECK constraints" run on local PostgreSQL and on PostgreSQL 18, where the migration is applied |
| AC-2 no foreign key crosses a schema; the architecture suite refuses cross-domain writes and imports | `schema.integration.test.ts` "AC-2" (in or out of `diagnosis`); `pnpm test:architecture` 27 passed, including `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE` |
| AC-3 an `AIAnalysis` cannot be stored without provider, model, prompt, rule versions, input references and property-context version | `analysis-repository.integration.test.ts`: the repository refuses each as a `TypeError`, and the table refuses a row written without them, by constraint name (a write that bypasses the repository) |
| AC-4 version records and estimate versions have no update path | `append-only.integration.test.ts`: no update or delete method on any repository; model, prompt and rule versions refuse UPDATE, DELETE and TRUNCATE by named trigger; estimate versions, analyses and scopes likewise |
| AC-5 a human review and an AI analysis are separate rows; no column mixes them | `schema.integration.test.ts` "AC-5" (no shared column; no technician or final-outcome column); `review-repository.integration.test.ts` "a review of an analysis is a separate row from it" |
| AC-6 `media_assets` carries the section 17 columns and a unique object key | `schema.integration.test.ts` "AC-6"; `case-repository.integration.test.ts` "media: the object key is unique, a verification needs an upload, and the identity columns are fixed" |
| AC-7 repository tests cover create, load, compare-and-set conflict and rollback | `case-repository` (create, load, save, stale version, two concurrent saves), `review-repository` and `results-repository` suites; `rollback.integration.test.ts` (a throw after a write leaves nothing; a failed child write rolls back the case row; `VERSION_CONFLICT` with no partial row) |
| AC-8 the public contract exports no repository or persistence type | `public.contract.test.ts` (3 tests): runtime exports are the closed vocabularies only; the source names no repository, row, SQL, `Transaction` or infrastructure module; the events entry stays empty |

Failure tests besides: a write outside a transaction is a `TypeError` (the repository opens none); the log assertion of D-17 (no answer, transcript, reviewer note or object key in a log line).

### 9.4 Review record

One independent STANDARD review ran. It found no blocker and no data-leak finding. Its ten findings were closed at `9a3376b` (transcript revisions, append-only analyses, the provider foreign key, conflict codes, no `HELD`, typed fixtures; section 7a records the follow-ups for later requirements).

- **No mutation proof.** The new tests were not run against the old code: they depend on new columns, codes and constraints, so they cannot compile or run without the new code. The proof is the passing suites at `23dfc0d`, not a failing-then-passing pair.

### 9.5 Open limitations and decisions, stated plainly

- **OD-DIAG-001-01** (a transcript as an anonymised property fact) stays with the founder and counsel; it does not block the deletion of transcripts.
- **OD-DIAG-001-02:** photos decided 2026-11-04 (treated like key frames, `DIAGNOSTIC_DERIVED`); the extracted audio track stays open.
- **OD-W2-01, OD-W2-02, OD-W2-04** (vendor, media limits, safety thresholds) stay open; no limit, vendor or threshold is invented.
- **Contracts box:** no OpenAPI, event schema or generated client applies; there is no route or event here.
- Follow-ups for FIX-DIAG-003 and FIX-DIAG-004 are in section 7a.

### 9.6 Lifecycle and after merge

- The requirement file is marked DONE on this branch; the progress report is not edited here, and its DONE comes after merge through reconciliation.
- After merge: migration `0021` takes the ledger to 21 (renumber at merge if another lane took the number); no new Railway variables; the smoke check must pass on Development and Staging. Nothing is exposed: the domain has no routes.
