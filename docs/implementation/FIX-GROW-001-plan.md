# FIX-GROW-001 - Implementation Record

**Requirement:** `docs/requirements/wave-9/FIX-GROW-001.md` (READY; IN PROGRESS on this branch). Wave 9, sequence 01 of 16, P0, owner `growth`. Review tier STANDARD (schema and aggregates; no route, event or job), kept at the FIX-ENG-001 and FIX-ECO-001 rigor for tests and break-by-hand.
**Branch:** the builder worktree branch, from `main` at `2fc62d22`. Not pushed; no pull request yet (the lead pushes).
**Decisions that bind (not reopened):** founder round 27 (2026-11-28, `docs/execution/wave-9/founder-decisions-needed.md`): OD-W9-01 A and OD-W9-02 A (sequence approved, start now), OD-W9-04 (i) (the seasonal maintenance reminder is the only campaign type; staff pick the date per run), OD-W9-07 (the allowlist open service region, marketing consent, communication preference, equipment type and past service; the last two gated, fail-closed, until counsel answers OD-W9-22), OD-W9-08 A (information-only: no monetary offer), OD-W9-21 A (counsel asked in the annex; meanwhile deferred classes, erasure of person-linked rows). Lead-adopted in the same round: OD-W9-06 A, OD-W9-11 A (no live experiment), OD-W9-20 A (no AI-written content), OD-W9-24 A, OD-W9-26 A (lifecycle states derivable from registered events only; never a score). FD-14 statement 1 (contact addresses, consents and preferences are Customer & Identity's) and statement 8 (idempotency keys 30 days). ADR-0011, ADR-0012, ADR-0017 Accepted.
**Edits:** `domains/growth/**`; one migration `0105_growth-foundation.sql` (main ends at `0104`; the lead renumbers at merge); the bundled drop lists (`platform/database/src/testing.ts`); one upgrade case in `platform/database/src/migrations-gate.integration.test.ts`; the retention registry (`platform/retention`: registry, contract test, README, the erasure-coverage row of `growth`); the worker start-up pin that lists deferred classes (`apps/worker/src/bootstrap.integration.test.ts`); `turbo.json` (one task entry); `pnpm-lock.yaml` (the domain importer); the requirement status line; three lead items in the Wave 9 register; dated amendment notes in the Growth specification and the Initial Deployment Specification; one pre-activation line in `docs/runbooks/account-erasure.md`. Not touched: `contracts/**`, `apps/api/**`, the event registry, the permission seed, the manifest's declared boundary, `docs/progress/**`.

## 1. Check before building (facts read on `main` at `2fc62d22`)

| Step | Finding |
| --- | --- |
| Dependencies | FIX-DATA-002, 003, 007, FIX-SEC-003, FIX-ID-001 DONE; ADR-0011, ADR-0012 and ADR-0017 Accepted. OD-W9-01 A and OD-W9-02 A decided |
| The schema | `growth` is an approved schema owned by `growth` (`platform/database/src/schemas.ts:31,54`), created empty by the baseline migration; no migration up to `0104_operations-case-signals.sql` names a `growth.` table |
| The stub | `domains/growth` holds the manifest, the README, `package.json` with lint, typecheck and build only, the `library.json` preset and base lint, empty `contracts/public.ts` and `events.ts`, empty layer folders. No migration, code or test |
| Precedents | FIX-ECO-001 (the newest foundation, `0094_ecosystem-foundation.sql`) and FIX-ENG-001 (`0059_engagement-foundation.sql`): versioned roots saved by compare-and-set, every child written under the root's expected version, domain-private repositories taking the caller's `Transaction`, guard triggers, `aggregate_operations`, named constraints each with a named test, an exact column pin, a deferred retention class per table, a boundary scan, a break-by-hand record. FIX-ECO-001's conventions are followed where the two differ (exact column pin, test-support split, slug-only references in code) |
| Specification section 3 | Fourteen entities; "The Data Architecture Specification defines exact columns", but `docs/05-platform/data-architecture.md` has no Growth section. Every column below is an engineering choice the lead can overturn |
| Specification section 5 | `Campaign`: `DRAFT, VALIDATED, SCHEDULED, RUNNING, PAUSED, COMPLETED, CANCELLED`. `Recipient`: `CANDIDATE, ELIGIBLE, SEND_REQUESTED, SENT, CONVERTED, SUPPRESSED, INELIGIBLE, FAILED`. The edges are FIX-GROW-003's; no run state machine exists |
| Initial Deployment Specification | The `growth` list names 13 tables, among them `offers` and `promotions`, and no `experiment_variants` (outline G-15, A-5) |
| Erasure | `platform/retention/src/erasure-coverage.contract.test.ts` lists `growth` as owning no table. With classes registered it becomes an `exempt` row naming the gap (D-17) until FIX-GROW-004's participant exists |
| Migration numbering | `0105` is the next number on `main`; the lead renumbers at merge. Code and tests name the migration by its slug only |
| Claude prompt | None for Wave 9; the requirement, the specification, the register and the precedents are the inputs |

Nothing stops the work. No ADR is needed: the schema is approved, no technology, vendor or deployable is added, and the layout follows ADR-0011 (no cross-schema reference; one domain per transaction) and ADR-0012 R8 (no role or permission stored in a domain).

## 2. Specification section 24 decision list

| Item | For FIX-GROW-001 |
| --- | --- |
| aggregate | Seven: AudienceDefinition (with segments), Campaign (versioned, with versions, triggers and rules), CampaignRun (versioned), CampaignRecipient, Attribution, LifecycleState, and the operation key (D-1) |
| command/query | None. Repositories only; commands and queries are FIX-GROW-002 |
| state transition | None. The section 5 state sets and OD-W9-26's lifecycle states are named CHECKs; the repository writes the state it is given under compare-and-set; legal moves are FIX-GROW-003's |
| invariants | Shaped in storage, not enforced as state logic: 1 by D-16 (no content, channel or address column: Growth cannot deliver); 2 by D-11 (no send request without the instant of the live read); 4 by D-6 and D-26 (the schema refuses changing a version a run references); 5 by D-12 (attributions are append only and name events by reference). 3 and 6 are FIX-GROW-003's |
| authorization | None: no route |
| policy | None evaluated; no policy value stored (OD-W9-05) |
| persistence owner | `growth`, schema `growth`, migration `0105` (provisional) |
| sync dependencies | None called. Users, properties and canonical events are bare references (D-15) |
| published events | None (FIX-GROW-004). `events.ts` stays empty |
| consumed events | None (FIX-GROW-004). The recipient key `(campaign_run_id, recipient_user_id)` and the attribution key `(campaign_recipient_id, source_event_id)` make the later consumers and jobs idempotent by constraint |
| idempotency | `growth.aggregate_operations` (D-14) |
| audit | None written by a repository; commands audit (FIX-GROW-002) |
| failure behavior | Stable errors (D-18); every write the database refuses is a named conflict or a rejected write; nothing is deleted (D-17) |
| tests | Section 5 |

## 3. Decision list

Each decision stays inside the delegated boundary. The lead may overturn any of them.

| ID | Decision | Adopted | Rejected alternative | Permits |
| --- | --- | --- | --- | --- |
| D-1 | Aggregates and repositories | **AudienceDefinition** (root `audience_definitions`, child `segments`; both append only, no version: a definition is frozen once a campaign version names it, so nothing races on it). **Campaign** (root `campaigns` with `version`; children `campaign_versions`, `campaign_triggers`, `eligibility_rules`, `suppression_rules`): every child write compares and bumps the campaign version in the same transaction (the FIX-ENG-001 D-7 lesson). **CampaignRun** (`campaign_runs`, `version`): created under the campaign's expected version (it bumps it), so a run start and a version edit read at one campaign version cannot both commit. **CampaignRecipient** (`campaign_recipients`): one row per person per run, saved by compare-and-set on the **expected state** (every recipient move changes the state, specification section 13 "compare-and-set update"), so recipients of one run never serialize on the run version during fan-out. **Attribution** (append only). **LifecycleState** (one row per person, compare-and-set on the expected state). Seven repository objects: `audienceRepository`, `campaignRepository`, `campaignRunRepository`, `recipientRepository`, `attributionRepository`, `lifecycleRepository`, `operationRepository` | One repository per table; a version on recipients (the requirement names the two versioned roots; a run-level version would serialize the fan-out) | FIX-GROW-002 loads one root per command; FIX-GROW-003 saves a state under a version or an expected state |
| D-2 | Tables created (outline A-5, G-15) | Eleven entity tables and the key table: `campaigns`, `campaign_versions`, `audience_definitions`, `segments`, `campaign_triggers`, `eligibility_rules`, `suppression_rules`, `campaign_runs`, `campaign_recipients`, `attributions`, `lifecycle_states`, `aggregate_operations`. This is the Initial Deployment Specification list without `offers` and `promotions` (D-3); `experiment_variants` is not added (D-4). Recorded as dated amendments of both specifications | The fourteen specification entities; the deployment list verbatim | |
| D-3 | `Offer` and `Promotion` (OD-W9-08 A) | **Not created.** The register's placeholder is adopted as written: "No offer or promotion table holds an amount; `CreateOffer` is not built". An information-only offer (a description and a link) would be campaign content, which Growth does not hold (invariant 1; D-16), and no command or event would write it while `CreateOffer` is not built, so a table would be dead weight with a retention class. An offer arrives with a founder answer that brings it in, by expand migration | An `offers` table with description and link only (no writer; content in Growth); empty tables kept for the entity list | A later founder answer |
| D-4 | `ExperimentVariant` (OD-W9-11 A; outline A-4) | **Not created.** No experiment can run on real people; Intelligence owns experiments and assignment (A-4), and Growth's variant is "the campaign version a variant uses", which a later expand migration adds as a reference from a campaign version when a founder-approved experiment exists | A `experiment_variants` table now (nothing could write it) | FIX-INT-001; a later founder approval |
| D-5 | `campaigns` (OD-W9-04 (i)) | Root with `version`: `id`, `campaign_type` (named CHECK `campaigns_campaign_type_check` admitting **`SEASONAL_MAINTENANCE_REMINDER` only**: a capacity, re-engagement or post-job campaign is refused by the schema until a founder answer and an expand migration add it), `display_name` (staff-facing, one line, 1 to 200), `state` (the seven section 5 values, default `DRAFT`), `state_changed_at`, `version`, `created_at`, `updated_at`. Type and identity fixed after insert. **No drafter, approver, amount, channel, template or content column** (G-GROW-001-1, G-GROW-001-2) | A free campaign type (OD-W9-04 decided one) | FIX-GROW-002 `CreateCampaign`; FIX-GROW-003 machine |
| D-6 | `campaign_versions` (invariant 4) | Child of the campaign: `id`, `campaign_id`, `version_number` (from 1, unique per campaign, taken as the next number under the campaign's compare-and-set), `audience_definition_id` (optional while a draft), `created_at`, `updated_at`; unique `(id, campaign_id)` as the target of the run key. **The schema refuses changing a version a run references** (`campaign_versions_run_started`), and refuses adding a trigger or rule to it (`campaign_triggers_run_started`, `eligibility_rules_run_started`, `suppression_rules_run_started`). DELETE and TRUNCATE refused | Append-only versions with every child written in the insert (cannot be held by the schema across statements); a "locked" flag (a second source of truth) | FIX-GROW-003's pure rule; FIX-GROW-002 `CreateCampaignVersion` |
| D-7 | `audience_definitions` and `segments` (OD-W9-07) | A definition is a named set of segments; a recipient must match every segment. Both **append only**. A segment is one criterion: `attribute` (named CHECK equal to the founder's allowlist: `OPEN_SERVICE_REGION`, `MARKETING_CONSENT`, `COMMUNICATION_PREFERENCE`, `EQUIPMENT_TYPE`, `PAST_SERVICE`) and `attribute_value` (an upper-case code or a lowercase uuid reference, never free text, absent exactly for marketing consent; review m-4). **The gate is held by its own named CHECK** `segments_attribute_gated_check`, refusing `EQUIPMENT_TYPE` and `PAST_SERVICE` until counsel answers (OD-W9-22); the answer drops that one constraint by expand migration. A definition **gains no segment once a campaign version names it** (`segments_definition_in_use`), so invariant 4 holds through the audience too | A standalone reusable segment with a join table (a table no source names); a free-form criteria document (`jsonb`: OD-W9-07 "never free-form queries"); refusing the gated attributes only in code | FIX-GROW-002 `CreateSegment`, `GetSegment`, `EvaluateRecipient` |
| D-8 | `campaign_triggers` (OD-W9-04 (i); outline G-8) | One per version (`campaign_triggers_version_key`): `trigger_type` admits `STAFF_SCHEDULED` only ("staff pick the date per run"; the date is the run's `scheduled_for`, D-10). Event triggers (`MAINTENANCE_DUE`, `WARRANTY_EXPIRING`, ...) have no producer and arrive by expand migration with FIX-GROW-004 when one exists | Event trigger types now | FIX-GROW-004 |
| D-9 | `eligibility_rules`, `suppression_rules` | Children of a version: `rule_code` (an opaque code; the rules themselves are FIX-GROW-003's pure rules, no list seeded and **no query stored**), unique per version and code. Append only | A rule expression column | FIX-GROW-003 |
| D-10 | `campaign_runs` | Root with `version`: `id`, `campaign_id`, `campaign_version_id` (composite key to a version **of the same campaign**), `scheduled_for` (the date staff pick, OD-W9-04), `started_at`, `ended_at` (each written once; an end needs a start and is not before it), `version`, `created_at`, `updated_at`. **No run state column**: the specification has no run machine; the campaign's own state carries `RUNNING`, `PAUSED`, `COMPLETED` (G-GROW-001-3) | A run state set no source defines | FIX-GROW-002 `StartCampaignRun`, `GetCampaignRun` |
| D-11 | `campaign_recipients` (invariants 1, 2; FD-14 statement 1; suppression evidence, OD-W9-21) | `id`, `campaign_run_id`, **`recipient_user_id`** (the person, a Customer & Identity user by reference: the recipient is identified without any contact address; Engagement resolves the address at delivery), `property_id` (optional Home Intelligence property, by reference), `state` (the eight section 5 values, default `CANDIDATE`), `state_changed_at`, `reason_code` (present exactly in `SUPPRESSED`, `INELIGIBLE`, `FAILED`: the suppression evidence kept for consent proof, as a code), `consent_checked_at` (the instant consent, preference and suppression were read live; required in `SEND_REQUESTED`, `SENT`, `CONVERTED`: invariant 2 shaped in storage), `created_at`, `updated_at`. One recipient per person per run (`campaign_recipients_run_user_key`) with an idempotent create (`ON CONFLICT DO NOTHING` returning the existing row) for the audience job. Identity fixed | A contact address or consent snapshot (FD-14 statement 1); a version column (D-1) | FIX-GROW-003 machine; FIX-GROW-004 jobs |
| D-12 | `attributions` (invariant 5; OD-W9-10 placeholder) | Append only: `id`, `campaign_recipient_id`, `source_event_id` (the canonical event observed, by reference), `source_event_type` (an opaque code; which events count is FIX-GROW-004's), `occurred_at`, `created_at`; one fact per event per recipient (`attributions_event_key`), idempotent create. **Facts only: no window, weight, credit, revenue or score** (OD-W9-10 deferred) | An attribution window or model column | FIX-GROW-004 `AttributionProjection` |
| D-13 | `lifecycle_states` (OD-W9-26 A) | One row per person (`lifecycle_states_user_key`): `user_id` by reference, `state` (named CHECK: `REGISTERED`, `PROPERTY_CREATED`, `FIRST_DIAGNOSIS`, `FIRST_SERVICE_REQUEST`, `FIRST_COMPLETED_JOB`, parsed by the vocabulary test from the register's option A), `state_changed_at`, `created_at`, `updated_at`; saved by expected-state compare-and-set; **no score column**. The table exists empty: the placeholder "no lifecycle state is recorded" holds until FIX-GROW-004's `LifecycleRecalculation` writes one | Not creating the table (the vocabulary is adopted) | FIX-GROW-002 `UpdateLifecycleState`, `GetLifecycleState`; FIX-GROW-004 |
| D-14 | Idempotency key | `growth.aggregate_operations (aggregate_type, aggregate_id, operation_id)` with `command`, `recorded_at`; `aggregate_type` in `AudienceDefinition`, `Campaign`, `CampaignRun`, `CampaignRecipient`, `Attribution`, `LifecycleState`. No delete guard: the expiry FIX-GROW-002 exports removes keys 30 days old (FD-14 statement 8) | One table per aggregate | FIX-GROW-002 replays safely |
| D-15 | Cross-schema ids | Only four columns name another domain's record: `campaign_recipients.recipient_user_id`, `lifecycle_states.user_id` (Customer & Identity users), `campaign_recipients.property_id` (a Home Intelligence property), `attributions.source_event_id` (a canonical event). Each is a bare uuid with no foreign key and no cross-schema name (Data Architecture section 10; ADR-0011); a test reads `pg_constraint` | Foreign keys into `identity`, `home` or `platform` | Service extraction |
| D-16 | No contact, consent, preference, money, content or score column (FD-14 statement 1; OD-W9-08 A; OD-W9-20 A; OD-W9-26 A) | Held three ways, as FIX-ECO-001 D-16. (1) **Exact column pin:** `column-scan.test-support.ts` holds the exact (table, column, type) set; the static test holds the migration text equal to it and the schema test holds `information_schema.columns` equal to it, so any later column fails until it is reviewed and added on purpose. (2) **Names:** no column name says email, phone, address, contact, consent (except the read instant `consent_checked_at`), preference, amount, price, discount, credit, fee, currency, minor, score, rank, content, body, subject, payload, message, template, offer, promotion, experiment or variant. (3) **Types:** no `numeric`, `money`, `bigint`, `json`, `jsonb` or `bytea` column; the only integers are the two `version` columns and `version_number` | A name scan alone | Later columns by reviewed change |
| D-17 | Retention and erasure (OD-W9-21 A placeholder; ADR-0017) | Twelve **deferred** classes, one per `growth` table, owner `@fixora/domain-growth`, each with its table's classification and the placeholder as the register states it: "Deferred retention class: nothing is deleted by a job; erasure removes person-linked rows and keeps only de-identified counts". The eleven entity classes are blocked by OD-W9-21; the key class by FIX-GROW-002 (its expiry). Every entity table refuses DELETE and TRUNCATE. **Account erasure:** three tables are person-linked (`campaign_recipients`, `attributions` through the recipient, `lifecycle_states`). **FIX-GROW-004 owns the Growth erasure participant** (its requirement consumes `USER_DELETION_DUE`, amendment A-2) and needs an expand migration that relaxes exactly the delete guards the erasure path needs, as FIX-ENG-001 D-12 handed Engagement's to FIX-ENG-004. **Consequence, stated plainly:** if erasure were activated before that participant exists, Growth would keep rows keyed by the erased user's id; the tables are empty until FIX-GROW-002 and 004 write them, and `docs/runbooks/account-erasure.md` now says: do not activate erasure for real users before FIX-GROW-004's participant is merged. `erasure-coverage.contract.test.ts` moves `growth` from `no-tables` to `exempt` with that reason (the check fails the moment Growth's manifest consumes an account event without the row changing) | Active classes; a held report now (an event consumer is FIX-GROW-004's) | FIX-GROW-004's participant; the OD-W9-21 periods |
| D-18 | Errors | `GROWTH_AUDIENCE_DEFINITION_NOT_FOUND`, `GROWTH_CAMPAIGN_NOT_FOUND`, `GROWTH_CAMPAIGN_VERSION_NOT_FOUND`, `GROWTH_CAMPAIGN_RUN_NOT_FOUND`, `GROWTH_CAMPAIGN_RECIPIENT_NOT_FOUND`, `GROWTH_LIFECYCLE_STATE_NOT_FOUND` (404), `GROWTH_CAMPAIGN_VERSION_IMMUTABLE` (409: invariant 4, the version a run references), `GROWTH_WRITE_CONFLICT` (409: a named unique key or a once-only guard, or a recipient or lifecycle state that is no longer the expected state), `GROWTH_WRITE_REJECTED` (500). Version conflicts use `VERSION_CONFLICT`. Owner `FIX-GROW-001`; no error carries `details` | | FIX-GROW-002 lists them in the API contract |
| D-19 | Observability | Repositories take no logger. `growthLogContext(aggregateType, id)` for the commands (domain `growth`, aggregate type and id; never a user, property or segment value). A test proves neither a successful statement nor a refused one (PostgreSQL quotes the failing row in its detail) puts a user id, property id or segment value into a log record | | |
| D-20 | Boundary guard and dependencies | A unit test reads every non-test source under `src/`: no SQL names another schema, every `FROM/INTO/UPDATE/JOIN` table is `growth.*`, no `search_path` change, and the only imports are own modules, `node:crypto`, `platform-database`, `platform-errors` and `shared-types`. Probe tests show the scanner reports each violation | Convention | |
| D-21 | Text bounds | Display names 1 to 200 code points on one line; segment values a code or a lowercase uuid (review m-4); codes `^[A-Z][A-Z0-9_]{0,63}$`. Storage bounds, not product rules (FIX-ECO-001 D-21) | Unbounded text | FIX-GROW-002 validates the same bounds at the edge |
| D-22 | Package preset | Moves from `library.json` and base lint to `node` (FIX-ENG-001 D-22); test scripts and three vitest configs copied from Ecosystem; one `turbo.json` test entry so the vocabulary test reruns when the specification or the Wave 9 register changes | | |
| D-23 | Migration number | `0105`, the next number on `main` (`0104` is the last). At merge the lead renumbers if needed: the file name, its first header line, the `testing.ts` lists need no change (sorted, unnumbered), the two amendment notes, the runbook line and this record. Code comments and tests name the migration by its slug (`_growth-foundation.sql`) | | |
| D-24 | Permissions | No permission, role or grant is added (OD-W9-06's permissions are FIX-GROW-002's) | | |
| D-25 | Latest-data upgrade (AC-1) | `migrations-gate.integration.test.ts` gains one case: every bundled file below `_growth-foundation.sql` (found by slug) is applied, the latest merged data is written by raw SQL (an Operations case, Wave 8; an Ecosystem partner, Wave 10), the rest is applied, the plan finds nothing pending and no drift, those rows read back unchanged and the twelve `growth` tables exist and are empty | Proving only the clean case | |
| D-26 | Invariant 4 under concurrency | Two layers. (1) Repository: a run is created under the campaign's expected version, and every version edit or child write bumps the same version, so of two commands that read one campaign version only one commits. (2) Schema, for a writer that bypasses the repository: a run insert locks its version row `FOR UPDATE`; a version update locks it by updating, and a trigger or rule insert locks it `FOR SHARE` before checking for a run; the check runs on a fresh snapshot after the lock, so an edit racing a run start waits for the run and is then refused (tested with two open transactions). The same pair of locks (`FOR UPDATE` when a version names a definition, `FOR SHARE` before a segment insert) keeps a definition from gaining a segment once named **Assumption (review m-1):** the schema layer holds only under READ COMMITTED, the platform's isolation level (a later snapshot could miss a run committed while it waited). Every invariant-4 guard therefore refuses a write made at any other level (`<table>_read_committed`, via `growth.require_read_committed`) | Only the repository's version check | |

## 4. Acceptance criteria mapped to tests

All domain tests are under `domains/growth/src`.

| Criterion | Test |
| --- | --- |
| AC-1 The migration applies and rolls forward on a clean database and on one with the latest `main` data | `pnpm run db:validate`; every integration suite applies the bundled set to a clean database; `platform/database` `migrations-gate.integration.test.ts` (bundled lists equal the catalogue; the D-25 case). Expand only |
| AC-2 Repositories exist for each aggregate and are tested against real PostgreSQL | `infrastructure/repositories/campaign-repository.integration.test.ts` (children under the campaign version, compare-and-set, races, invariant 4), `audience-repository.integration.test.ts`, `run-and-recipient.integration.test.ts`, `attribution-and-lifecycle.integration.test.ts`, `schema.integration.test.ts` (twelve tables, exact columns, vocabularies equal their CHECKs, no cross-schema key, comments, indexes, guards), `transaction-required.test.ts` |
| AC-3 A version referenced by a run cannot be changed | `campaign-repository.integration` (repository: `GROWTH_CAMPAIGN_VERSION_IMMUTABLE` on audience change, trigger and rules; schema: raw UPDATE and child INSERT refused by name; the two-transaction race) |
| AC-4 Domain manifest and architecture dependency tests pass; no cross-domain repository import | `pnpm test:architecture`; `boundary.test.ts`; `public.contract.test.ts`; `scripts/validate-workspace.*` |
| AC-5 No client, route, event or job exists | `public.contract.test.ts` (events entry exports nothing; runtime exports are the vocabularies only); no file under `apps/**` (other than the worker pin) or `contracts/**` changes |
| OD-W9-04, 07, 08, 11, 26 | `schema.integration` (campaign type and trigger type CHECKs; gated attributes refused by `segments_attribute_gated_check`; no offers, promotions or experiment table; lifecycle CHECK); `vocabulary.test` (states from specification section 5, lifecycle states from the register's OD-W9-26 option A, allowlist from OD-W9-07) |
| FD-14 statement 1; D-16 | `forbidden-columns.test.ts` (static) and `schema.integration` (live): exact columns; no contact, consent, preference, money, content or score column; no numeric, json or bytea type |
| Retention (OD-W9-21) | `retention.test.ts`; `platform/retention` `registry.contract.test.ts`, `table-coverage.contract.test.ts`, `erasure-coverage.contract.test.ts`; `apps/worker` `bootstrap.integration.test.ts` pin |

Break-by-hand: each rule in section 7 is broken once by a one-edit mutation, the named suite is run and must fail, and the file is restored.

## 5. Open decisions and new register entries

| Id | Decision | Fails closed meanwhile |
| --- | --- | --- |
| OD-W9-04 (i) (decided) | Seasonal maintenance reminder only | Applied: D-5, D-8 |
| OD-W9-07 (decided; two attributes gated) | The allowlist | Applied: D-7; `EQUIPMENT_TYPE` and `PAST_SERVICE` refused by the schema until counsel answers OD-W9-22 |
| OD-W9-08 A (decided) | No monetary offer | Applied: D-3, D-16 |
| OD-W9-10 (deferred) | Attribution rule and window | Facts only (D-12) |
| OD-W9-11 A (adopted) | No live experiment | Applied: D-4 |
| OD-W9-21 A (decided; periods open) | Retention and erasure | Applied: D-17 |
| OD-W9-26 A (adopted) | Lifecycle vocabulary | Applied: D-13 |
| **G-GROW-001-1 (new, lead item)** | OD-W9-06's second person (a staff member other than the drafter approves each send) needs the drafter and approver recorded; no specification entity or state names the approval step (outline section 9: "the approval step OD-W9-06 adds between `VALIDATED` and `SCHEDULED`, if any") | No drafter or approver column exists; FIX-GROW-002 adds them (or an approval record) by expand migration with the approval design. Until then no campaign can be approved (no permission is seeded, OD-W9-06 placeholder) |
| **G-GROW-001-2 (new, lead item)** | Which Engagement message a campaign version uses ("Growth decides WHO/WHY/WHEN; Engagement decides HOW"); the promotional template class is FIX-ENG-007's | No template, channel or content column exists in `growth`; FIX-GROW-002 or FIX-ENG-007 records the reference (an opaque template key on the version, by expand migration) when the promotional class exists |
| **G-GROW-001-3 (new, lead item)** | The specification has no `CampaignRun` state machine; a run has only `scheduled_for`, `started_at`, `ended_at` | No run state is stored; FIX-GROW-003 reads the campaign's state (`RUNNING`, `PAUSED`, `COMPLETED`) and OD-W9-24's "a failed run stops (`PAUSED`)" as the campaign's state, or proposes a run machine by amendment |

Registered in `docs/execution/wave-9/founder-decisions-needed.md` section 2 (d). Nothing is invented.

## 6. Plan critique and hand-offs

1. A unique violation aborts the PostgreSQL transaction, so a job must not rely on catching `campaign_recipients_run_user_key` or `attributions_event_key`: the repositories' `createRecipient` and `recordAttribution` use `ON CONFLICT ... DO NOTHING` and return the existing row with `created: false` (tested).
2. The expected-state compare-and-set on recipients and lifecycle states proves only that the state did not move under the caller; which moves are legal is FIX-GROW-003's.
3. `consent_checked_at` records when the live read happened, not what it returned; the read and its freshness bound are FIX-GROW-002 and 003's (invariant 2).
4. Hand-offs, not built here:
   - **FIX-GROW-003:** the `Campaign` and `Recipient` edges over the state CHECKs; invariant 4 as a pure rule beside the schema guard; the eligibility and suppression rule codes; G-GROW-001-3.
   - **FIX-GROW-002:** commands and queries over these repositories, each passing the expected campaign version to every child write and to the run create; G-GROW-001-1 and 2; **activating `growth-aggregate-operation`** (export the expiry operation, bind it in `apps/worker`, activate the class with FD-14 statement 8's 30 days; the domain's `retention.test.ts` pins it deferred and cannot detect it never being activated).
   - **FIX-GROW-004:** **the ADR-0017 erasure participant** (consume `USER_DELETION_DUE` and the erasure events; an expand migration relaxing exactly the delete guards of `campaign_recipients`, `attributions` and `lifecycle_states` for that path; the runbook line then changes; the `growth` row of `erasure-coverage.contract.test.ts` becomes `participant`); the event trigger types (D-8); the attribution event types (D-12).
   - **Counsel's answer to OD-W9-22:** an expand migration dropping `segments_attribute_gated_check`.
   - **The lead's merge step:** renumber `0105` if needed (D-23).

## 7. Break-by-hand record

Each rule was broken once by a scripted one-edit mutation of the named file (the migration, a repository, `sql.ts`, the vocabulary, `public.ts`, the retention registry, the erasure-coverage row or the `testing.ts` drop list). The named suite was run against local PostgreSQL 16 (`fixora_test_grow`), it failed, and the file was restored from a byte copy. Afterwards no backup file was left and the diff matched the pre-run tree. **29 of 29 caught.**

**Correction (review round, 2026-12-01).** The first driver run kept its byte copy of the migration beside it, in `platform/database/migrations/`, and the migration reader refuses a set with a foreign file. So rows 1 to 14 of that run failed in suite setup ("The migration set is invalid"), not on their tests. The driver was fixed (copies kept in the scratch directory; a case counts only when a named test fails, and a suite that fails in setup is reported as no catch), and all 29 rows, plus the review rows N1 to N7 below, were run again. Every row failed on the test its rule names (**36 of 36**). The table names those suites.

Two rows needed a second run in the first pass. The first run of row 27 replaced the coverage row with a bare string instead of `{ role: 'no-tables' }`, which is a script defect and not a test gap; corrected, the row was caught. The first run of row 28 passed because the domain's `retention.test.ts` imports `@fixora/platform-retention` from its built `dist`; with the package rebuilt after the mutation, the row was caught (CI builds dependencies before tests). The package was rebuilt from the restored source afterwards.

| # | Rule broken | File | Suite that failed |
| ---: | --- | --- | --- |
| 1 | OD-W9-07 gate: `EQUIPMENT_TYPE` admitted | migration | `audience-repository.integration` |
| 2 | OD-W9-04: a second campaign type admitted | migration | `schema.integration` (vocabulary equals CHECK) |
| 3 | Invariant 2 in storage: `campaign_recipients_consent_check` emptied | migration | `run-and-recipient.integration` |
| 4 | D-11: `FAILED` no longer needs a reason | migration | `schema.integration` |
| 5 | Invariant 4: the children guard skips the run check | migration | `campaign-repository.integration` |
| 6 | Invariant 4: a version UPDATE after a run allowed | migration | `campaign-repository.integration` |
| 7 | D-26: a segment insert no longer checks for a naming version | migration | `audience-repository.integration` |
| 8 | D-26: a run start no longer locks its version FOR UPDATE | migration | `campaign-repository.integration` (the two-transaction race) |
| 9 | D-10: a run start rewritable (progress guard weakened) | migration | `run-and-recipient.integration` |
| 10 | FD-14 statement 1 (live): a `contact_email` column on recipients | migration | `schema.integration` |
| 11 | FD-14 statement 1 (static): the same column | migration | `forbidden-columns` |
| 12 | D-17: recipients deletable (no-delete trigger moved off DELETE) | migration | `run-and-recipient.integration` |
| 13 | Classification: `lifecycle_states` downgraded to INTERNAL | migration | `schema.integration` |
| 14 | OD-W9-26 A: a `CHURN_RISK` lifecycle state admitted | migration | `attribution-and-lifecycle.integration` |
| 15 | Recipient compare-and-set no longer compares the state | `recipient-repository.ts` | `run-and-recipient.integration` (two tests, the race included) |
| 16 | The consent-read instant cleared on a later move | `recipient-repository.ts` | `run-and-recipient.integration` |
| 17 | Recipient create not idempotent (ON CONFLICT removed) | `recipient-repository.ts` | `run-and-recipient.integration` |
| 18 | Attribution not idempotent (ON CONFLICT removed) | `attribution-repository.ts` | `attribution-and-lifecycle.integration` |
| 19 | Lifecycle compare-and-set no longer compares the state | `lifecycle-repository.ts` | `attribution-and-lifecycle.integration` |
| 20 | D-26 layer 1: a run create does not bump the campaign | `campaign-run-repository.ts` | `run-and-recipient.integration` |
| 21 | `campaign_versions_run_started` no longer translated to `GROWTH_CAMPAIGN_VERSION_IMMUTABLE` | `sql.ts` | `campaign-repository.integration` |
| 22 | A repository statement reads `identity.lifecycle_states` | `lifecycle-repository.ts` | `boundary` |
| 23 | `WINBACK` added to `CAMPAIGN_TYPES` | `vocabulary.ts` | `vocabulary` |
| 24 | `PAST_SERVICE` dropped from `GATED_SEGMENT_ATTRIBUTES` | `vocabulary.ts` | `vocabulary` |
| 25 | An export removed from `public.ts` | `public.ts` | `public.contract` |
| 26 | The `growth-campaign-recipient` class removed | `registry.ts` | `platform/retention` `registry.contract` |
| 27 | Growth row of erasure coverage set to `no-tables` | `erasure-coverage.contract.test.ts` | `erasure-coverage.contract` |
| 28 | `growth-attribution` downgraded to INTERNAL | `registry.ts` | `retention` (domain; after rebuilding the package) |
| 29 | `growth.lifecycle_states` missing from the drop list | `platform/database/src/testing.ts` | `migrations-gate.integration` |

Not broken by hand: the log-needle test (it passes only while no log line carries a person reference or segment value, which it asserts); the D-25 upgrade case (an end-to-end proof, not a single rule).

## 8. Validation (real numbers)

Run on the branch with local PostgreSQL 16 (`fixora_test_grow`, and its per-package databases) and Redis database 11 (worker bootstrap only). `0105` is the next number on `main`, so no stand-in migration was needed.

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | lockfile up to date (the domain importer edited by hand, as for Ecosystem; an online install could not fetch the Node checksums) |
| `domains/growth` lint, typecheck, build | clean. The first lint and typecheck found one template-literal number and two `string \| undefined` query parameters in a test; all were fixed |
| `domains/growth` `pnpm test` (unit and contract) | 9 files, 64 tests passed |
| `domains/growth` `pnpm test:contract` | 1 file, 4 tests passed |
| `domains/growth` `pnpm test:integration` (real PostgreSQL) | 5 files, 37 tests passed |
| `platform/retention` unit / contract / lint / typecheck | 9 files, 81 tests / 3 files, 24 tests / clean / clean |
| `platform/database` `migrations-gate.integration.test.ts` | 12 tests passed, the D-25 case included (`--testTimeout=90000 --hookTimeout=180000`) |
| `apps/worker` `bootstrap.integration.test.ts` | 7 tests passed (the twelve growth classes pinned in `deferred_classes`) |
| `pnpm format:check` | all files pass (five new files formatted with Prettier first) |
| `pnpm run db:validate` | OK, 105 migrations (0001..0105) |
| `pnpm test:architecture` | 42 of 42 tasks; architecture suite 36 tests passed |
| `pnpm run workspace:validate` | OK, 34 rules, 60 workspace packages |
| `check-planning-docs.mjs` | OK (233 files) |
| `pnpm contracts:validate` | OK, 306 operations, unchanged |
| `pnpm events:validate` | OK, 184 catalogued event types, 135 registered contracts, unchanged |
| `node --test scripts/*.test.mjs` | 303 tests. Before the commit: 301 passed, 2 failed, both expected. (1) The secret scanner read the deleted `.gitkeep` files that were still in the index; the commit removes them. (2) `progress-metrics`: the committed progress report does not list FIX-GROW-001 as in progress. This branch may not edit `docs/progress/**`, so the lead runs `node scripts/reconcile.mjs --sync` at merge. After the commit: see the report |
| Not run | the other `platform/database` integration files; the repository-wide `pnpm test`, `pnpm test:integration` and e2e suites (not run locally by rule; CI is the full gate); PostgreSQL 18 (CI) |

## 9. Completion

DONE only by the pull request that completes the requirement, merged to `main`. At merge the lead renumbers `0105` if needed; after merge the migration applies on Development and Staging before the workers start, and the worker logs twelve more deferred classes at start-up. No route, no event, no job, no permission, no campaign.

## 10. Review record

Independent review, 2026-12-01: no blockers. M-1 (DONE and the progress reconciliation) is the lead's at pull-request time. The six minor findings were fixed in one commit.

| Finding | Fix | Test | Broken by hand |
| --- | --- | --- | --- |
| m-1 The invariant-4 guards hold only under READ COMMITTED: a REPEATABLE READ snapshot taken before a run committed would not see it | **Assumption stated** (plan D-26, the migration header and the domain specification note): the guards assume READ COMMITTED, the platform's level. New function `growth.require_read_committed(text)` (added to the `testing.ts` drop list) is called first by every invariant-4 guard: the run insert, every version insert and update, the trigger and rule inserts, and the segment insert. It refuses any other level by name (`<table>_read_committed`; through a repository this is `GROWTH_WRITE_REJECTED`). The reviewer's alternative, writing the version row on a run insert, was not taken: the version guard refuses any UPDATE once a run exists, so it would block a second run of the same version | `campaign-repository.integration` "review m-1": seven raw writes refused under REPEATABLE READ and under SERIALIZABLE; a run create through the repository refused, with nothing written and the campaign version unchanged | N1: the guard admits REPEATABLE READ |
| m-2 `consent_checked_at` was not write-once | Schema: `campaign_recipients_guard` refuses changing or clearing the instant once it is set (`campaign_recipients_consent_fixed`). Repository: that constraint is a conflict (`GROWTH_WRITE_CONFLICT`); a move passes null or the same instant | `run-and-recipient.integration`: a different instant through the repository, and a raw `now()` or `NULL`, refused; the same instant accepted | N2 (guard removed); N3 (not translated) |
| m-3 A no-op move (`expectedState === state`) passed the compare-and-set | Both `saveRecipientState` and `saveLifecycleState` refuse it before any statement; `state_changed_at` is now always `now()` | `run-and-recipient.integration`, `attribution-and-lifecycle.integration` | N4, N5 |
| m-4 `segments.attribute_value` accepted any text up to 256 characters | `segments_attribute_value_check` and `isSegmentValue` (replacing `isToken`) admit only an upper-case code or a lowercase uuid, so no email address, name or street can be stored as a criterion (D-7, D-21 updated). Test fixtures use a region uuid | `audience-repository.integration` (four free-text values refused raw and through the repository); `checks.test` | N6 (schema), N7 (code) |
| m-5 The `G-SUP-DEL-1` trailing comment sat on the growth row of `registry.contract.test.ts` | Moved back to the operations row it annotates | `platform/retention` contract suite passes | n/a |
| m-6 The specification note said it records columns only | Its opening now says it records columns and the plan's engineering decisions (D-n), which the lead may overturn, and it is not a founder decision. The m-1, m-2 and m-4 bullets cite their decisions | `check-planning-docs.mjs` | n/a |

Review-round break-by-hand rows (same driver, same database):

| # | Rule broken | File | Suite that failed |
| ---: | --- | --- | --- |
| N1 | m-1: the isolation guard admits REPEATABLE READ | migration | `campaign-repository.integration` |
| N2 | m-2: the consent-read instant rewritable | migration | `run-and-recipient.integration` |
| N3 | m-2: `campaign_recipients_consent_fixed` not translated to a conflict | `sql.ts` | `run-and-recipient.integration` |
| N4 | m-3: recipient no-op move accepted | `recipient-repository.ts` | `run-and-recipient.integration` |
| N5 | m-3: lifecycle no-op move accepted | `lifecycle-repository.ts` | `attribution-and-lifecycle.integration` |
| N6 | m-4: free text admitted by the CHECK | migration | `audience-repository.integration` |
| N7 | m-4: free text admitted by `isSegmentValue` | `checks.ts` | `checks` |

Gates after the fixes are in the table below.

| Check | Result |
| --- | --- |
| `domains/growth` lint, typecheck, build | clean |
| `domains/growth` `pnpm test` / `pnpm test:contract` | 9 files, 64 tests / 4 tests passed |
| `domains/growth` `pnpm test:integration` | 5 files, 38 tests passed (one new test: review m-1) |
| `platform/retention` unit / contract / lint | 81 / 24 tests passed / clean |
| `platform/database` lint, typecheck; `migrations-gate.integration.test.ts` | clean; 12 tests passed |
| `apps/worker` `bootstrap.integration.test.ts` | 7 tests passed |
| `pnpm format:check` | all files pass |
| `pnpm run db:validate` | OK, 105 migrations (0001..0105) |
| `pnpm test:architecture` | 42 of 42 tasks; 36 tests passed |
| `pnpm run workspace:validate` | OK |
| `check-planning-docs.mjs` | OK (233 files) |
| `node --test scripts/*.test.mjs` | 302 of 303 passed; the one failure is `progress-metrics`, as before (the lead's reconcile at merge, M-1) |

**At merge (lead, 2026-12-01).** Migration `0105` was taken on `main` by `0105_identity-operations-manual-action-permissions.sql` (Operations lane), so this requirement's migration merged as `0108_growth-foundation.sql` (renumbered twice: `0105` was taken by Operations, then `0106` and `0107` by Commerce's FIX-RISK-011): the file, its first header line, the README and the Initial Deployment Specification note changed with it. Lines above that say `0105` describe the branch before the rename; code and tests name the migration by its slug only.
