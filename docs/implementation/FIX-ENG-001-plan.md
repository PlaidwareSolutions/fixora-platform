# FIX-ENG-001 - Implementation Record

**Requirement:** `docs/requirements/wave-7/FIX-ENG-001.md` (READY; IN PROGRESS on this branch). Review tier HIGH: a migration, CONFIDENTIAL recipient and preference records, a founder-decided rule held by the schema (OD-W7-06) and a retention registry change.
**Branch:** `req/FIX-ENG-001-engagement-foundation`, worktree `/Users/nawaz/projects/fixora-eng001`, from `main` at `04f36b36`. Not pushed; no pull request yet.
**Early start:** the founder approved on 2026-11-23 (round 19, OD-W7-02) that the messaging foundation (FIX-ENG-001, FIX-ENG-003, FIX-ENG-002) may start beside Wave 5, Wave 5 having priority when both are ready. OD-W7-01 (the sequence) is decided.
**Decisions that bind (not reopened):** ADR-0011 and ADR-0012 Accepted; FD-14 statement 8 (idempotency keys 30 days); founder round 19: OD-W7-03 option B (in-app plus email, email switched off until counsel answers OD-W7-12 and the owner picks a provider, OD-W7-15; no text message and no phone push in Wave 7), OD-W7-06 option A (private feedback only to Fixora after a job: no star score, nothing published, nothing shown to the contractor as a rating; referrals move to Wave 9; the founder names the feedback questions before the form is used); lead-adopted OD-W7-14 (deferred retention class; counsel's answer open), OD-W7-18 option A (topic keys are proposals for FIX-ENG-002's plan). Open with fail-closed placeholders: OD-W7-10 (no time-based send), OD-W7-11 (no conversation table, command or route), OD-W7-12 and 13 (counsel), OD-W7-14 (nothing deleted by a job).
**Edits:** `domains/engagement/**`, one migration (`0057`; numbers `0055` and `0056` are reserved by the lead for two parallel lanes), the bundled-migration lists (`platform/database/src/testing.ts`), one upgrade case in `platform/database/src/migrations-gate.integration.test.ts`, the retention registry (`platform/retention`: registry, contract test, README), the worker start-up pin that lists deferred classes (`apps/worker/src/bootstrap.integration.test.ts`), `turbo.json` (one task entry), `pnpm-lock.yaml` (the domain importer, edited by hand: the offline install cannot resolve), the requirement status line and one new entry in the Wave 7 founder register. The specification, the manifest's declared boundary, `contracts/**`, `apps/api/**`, the permission seed and `docs/progress/**` are not touched.

## 1. Check before building (facts read on `main` at `04f36b36`)

| Step | Finding |
| --- | --- |
| Dependencies | FIX-DATA-002, 003, 007, FIX-SEC-003, FIX-ID-001 DONE; ADR-0011 and ADR-0012 Accepted. Wave 5's FIX-SVC-001 is DONE (the `service.work_orders` a review references exists); FIX-SVC-003 has merged (migration `0054`) |
| The schema | `engagement` is created empty by migration `0001` and is an approved schema owned by `engagement` (`platform/database/src/schemas.ts`, Data Architecture section 3). Every pinned schema list (`schemas.ts`, `schemas.test.ts`, `scripts/validate-workspace.mjs` and its tests, `scripts/recovery/restore-drill-rules.mjs`) already names it; none changes |
| The stub | `domains/engagement` holds `manifest.yaml` (the boundary transcribed from the specification), the README, `package.json` with lint, typecheck and build only, the `library.json` preset and base lint, `src/contracts/public.ts` and `events.ts` (both `export {}`), `.gitkeep` in `application/`, `domain/`, `infrastructure/`. No migration, code or test |
| Precedent | FIX-SVC-001 (`docs/implementation/FIX-SVC-001-plan.md`, migration `0053`, with its review record) and FIX-FUL-001 (`0041`): versioned roots saved by compare-and-set, every child written under the root's expected version, domain-private repositories taking the caller's `Transaction`, a type-only public contract with no DTO, guard triggers, an idempotency-key table, `~ '\S'` on free text, named constraints each with a named test, a deferred retention class per table with an honest reason, `platform-observability` as a dev dependency only, a boundary scan of the SQL text and a break-by-hand record |
| Specification section 3 | Ten entities. None has columns in any source: the Data Architecture Specification defines columns only through its general rules (sections 5 to 10, 13, 15, 25). Every column below is an engineering choice the lead can overturn; a column no source needs is omitted (D-14) |
| Specification section 5 | `Notification`: seven states. `Review`: `REQUESTED -> SUBMITTED -> MODERATED/PUBLISHED where applicable`. `Referral`: five states. Moves are FIX-ENG-003's |
| Founder round 19 and the register | OD-W7-03 B, OD-W7-06 A decided; OD-W7-11 open (placeholder: no conversation table); OD-W7-14 open with counsel (placeholder: deferred class, nothing deleted by a job); OD-W7-10 open (placeholder: no time-based send). The register says "OD-W7-06 (reviews and referrals), OD-W7-11 (conversations) and OD-W7-14 (retention) shape which tables it creates" and recommends "the `Review` table is created, `Referral` is not" |
| Customer & Identity | `identity.communication_preferences (user_id, channel, topic, enabled)`: channel and topic are free snake_case keys of at most 64 characters (`0006`); the topic vocabulary is IDN2-F2, now OD-W7-18. Identity holds no email address or phone number (outline G-5; FIX-ID-008) |
| Claude prompt | None exists for Wave 7 (`docs/prompts/` holds waves 0 to 2). The requirement, the specification, the register and the precedents are the inputs |
| Migration numbering | `db:validate` requires contiguous versions (`MIGRATION_VERSION_GAP`). On this branch `0055` and `0056` do not exist yet, so the branch validates only beside them; local validation used two empty, uncommitted stand-ins (section 9). The branch merges after the two reserved lanes, or is renumbered with the lead |

Nothing stops the work. No ADR is needed: the schema is approved, no technology or vendor is added, and the layout follows ADR-0011 (no cross-domain table reference) and ADR-0012 R8 (no role, permission or membership stored in a domain).

## 2. Specification section 24 decision list

| Item | For FIX-ENG-001 |
| --- | --- |
| aggregate | Four roots: `MessageTemplate` (with its `TemplateVersion` children), `Notification` (with its `DeliveryAttempt` children), `Review`; plus the `Suppression` record (immutable, no version) and the `PreferenceProjection` (consumer-maintained, ordered by source time) (D-1) |
| command/query | None. Repositories only; commands and queries are FIX-ENG-002 |
| state transition | None. The seven notification states and the two review states are named CHECKs (D-4); the repository writes the state it is given |
| invariants | Shaped, not enforced as state logic: 1 by D-8 (projection only, never newer data overwritten), 4 by D-5 (template versions append only; a notification names the version of its own channel), 5 by D-7 (provider reference is metadata, never a key). 2, 3 and 6 are FIX-ENG-002, 003, 005 |
| authorization | None: no route |
| policy | None evaluated; no policy value stored (D-14) |
| persistence owner | `engagement`, schema `engagement`, migration `0057` |
| sync dependencies | None called. Users, work orders and other domains' records are bare references (D-3) |
| published events | None (FIX-ENG-004). `events.ts` stays empty |
| consumed events | None (FIX-ENG-004). The partial unique key on `(source_event_id, recipient_user_id, notification_type, channel)` makes a later consumer idempotent by constraint (D-6) |
| idempotency | `engagement.aggregate_operations` (D-15) |
| audit | None written by a repository; commands audit (FIX-ENG-002) |
| failure behavior | Stable errors (D-18); every write the database refuses is a named conflict or a rejected write; nothing is deleted (D-12) |
| tests | Section 5 |

## 3. Primary flow mapped to work

| Flow step | Work |
| --- | --- |
| 1 plan | This record |
| 2 migration | `platform/database/migrations/0057_engagement-foundation.sql`, owner `engagement`: seven entity tables plus `aggregate_operations` |
| 3 repositories | `domains/engagement/src/infrastructure/repositories/`: six repository objects (D-1), each method taking the caller's `Transaction` |
| 4 retention | Eight deferred classes in `platform/retention/src/registry.ts`, one per table (D-13) |
| contract, manifest, README | `contracts/public.ts` exports the closed vocabularies only (no DTO: FIX-ENG-002 publishes what its queries return); `events.ts` stays empty; `manifest.yaml` keeps the specification's boundary and gains one comment naming what is not built; README rewritten for the foundation |

## 4. Decision list

Each decision stays inside the delegated boundary. The lead may overturn any of them.

| ID | Decision | Adopted | Rejected alternative | Permits |
| --- | --- | --- | --- | --- |
| D-1 | Aggregates and repositories | Three roots carry `version` and are saved by compare-and-set. **MessageTemplate** (root `message_templates`; child `template_versions`): appending a version races with other appends and must number linearly. **Notification** (root `notifications`; child `delivery_attempts`): an attempt and its result race with the state moves of the notification. **Review** (`reviews`): request and submission race. **Suppression** (`suppressions`) is immutable once written, so it has no version. **PreferenceProjection** (`preference_projections`) is written by a consumer of Customer & Identity's changes, ordered by the source time, not by a command version (D-8). Six repository objects: `templateRepository`, `notificationRepository`, `reviewRepository`, `suppressionRepository`, `preferenceProjectionRepository`, `operationRepository` | One repository per table (specification section 4 says organise around aggregates); delivery attempts as their own root (a result could land after a concurrent final failure) | FIX-ENG-002 loads one root per command; FIX-ENG-003 saves a state under a version |
| D-2 | Which entities, and which not (OD-W7-06, OD-W7-11, Wave 9) | Built: `Notification`, `MessageTemplate`, `TemplateVersion`, `DeliveryAttempt`, `PreferenceProjection`, `Suppression` (the requirement's list) and `Review` (OD-W7-06 option A decided: private feedback, the register's recommendation "the `Review` table is created, `Referral` is not"). **Not built:** `Conversation` and `Message` (OD-W7-11 open, placeholder "no conversation table, command or route"); `Referral` (OD-W7-06: "Referrals move to Wave 9 with Growth"). The manifest keeps all ten entities, because it transcribes the specification, which still owns them; a manifest comment and the README name the three as not built and why | Creating every table of section 3 "for later" (contradicts the placeholders); removing the three from the manifest (the specification is the higher authority; the decision defers them, it does not remove them) | Each arrives as an expand migration when its decision brings it in |
| D-3 | Cross-schema ids | `recipient_user_id`, `user_id`, `requested_of_user_id` (Customer & Identity users), `work_order_id` (Service Execution), `related_record_id` and `source_event_id` (any domain's record or event) are bare uuids; the migration names no other schema; a test reads `pg_constraint` | Foreign keys into `identity` or `service` | Service extraction (Data Architecture section 10) |
| D-4 | State vocabularies | `notifications.state` holds the seven values of specification section 5 (`CREATED`, `QUEUED`, `SENT`, `DELIVERED`, `FAILED`, `RETRYING`, `FAILED_FINAL`); a unit test parses the section and holds the list equal to it. `reviews.state` holds `REQUESTED` and `SUBMITTED` only: the specification gives `MODERATED/PUBLISHED where applicable`, and OD-W7-06 option A (nothing published; no moderation because nothing is shown to anyone but Fixora staff) makes them not applicable in Wave 7. The unit test parses the Review line and holds the vocabulary equal to it minus exactly those two, named. No transition and no trigger on moves (FIX-ENG-003) | All four review states with a CHECK forbidding two of them; a legal-edge trigger now | FIX-ENG-003 builds the machines |
| D-5 | Templates (invariant 4; Data Architecture section 7) | `message_templates`: `template_key` (an opaque code; no catalogue seeded, OD-W7-18 is FIX-ENG-002's), `channel`, unique `(template_key, channel)`; identity fixed after insert. `template_versions` are **append only** (UPDATE, DELETE, TRUNCATE refused): `version_number` from 1, unique per template, taken in the insert as the next number under the template's compare-and-set; `channel` copied from the template and held equal by the composite foreign key `(message_template_id, channel)`; optional `subject_text` (one line) and `body_text`. Fixora-authored wording, INTERNAL. A version can never change, so "immutable once used" holds from the first insert. Which wording may reach real people is counsel's (OD-W7-13); no interim or approved marker is added (no source defines one; FIX-ENG-002's hand-off) | Editable drafts made immutable on first use (a state no source defines); one template for all channels | FIX-ENG-002 renders from a named version; historical sends reproducible |
| D-6 | `Notification` | Root with `version`: `recipient_user_id` (a user reference, never an address: outline G-5), `notification_type` (opaque code, no list seeded: OD-W7-18 is FIX-ENG-002's), `channel`, `template_version_id` NOT NULL with the composite foreign key `(template_version_id, channel)` to `template_versions (id, channel)`, so a notification names a template version of its own channel (invariant 4), optional `related_record_type` and `related_record_id` (both or neither: the record the notice is about, by reference), optional `source_event_id` with the partial unique index `notifications_source_event_key` on `(source_event_id, recipient_user_id, notification_type, channel)`: one event yields one notice per recipient, type and channel, so a duplicate delivery conflicts instead of sending twice (FIX-VS-010). Identity columns fixed after insert. **No rendered body, no variables, no scheduled time, no read marker, no essential flag**: content is OD-W7-13's (content-free notices meanwhile) and personal content waits for OD-W7-14; time-based sends are OD-W7-10 (no time-based send); the inbox read state is the in-app channel behaviour (FIX-ENG-002); "essential" is OD-W7-12 and 18 | Template optional (invariant 4 unenforced); storing rendered content now | FIX-ENG-002 creates and lists; FIX-ENG-004 consumers |
| D-7 | `DeliveryAttempt` (invariant 5) | Child of the notification: `attempt_number` (from 1, unique per notification, taken in the insert), `attempted_at`, and three result columns each **written once**: `provider_reference` (opaque adapter metadata, 1 to 256 characters; indexed for the later webhook lookup but never a key: no unique, no foreign key, no primary key holds it, a test proves it), `outcome_code` (opaque code, no list seeded: the outcome vocabulary is FIX-ENG-003 and FIX-ENG-006's, as Fulfillment's dispatch `outcome_code`) and `outcome_recorded_at` (present exactly with the code, not before the attempt). **Every attempt write (append and result) takes `(notificationId, expectedVersion, input)`, compares and bumps the notification version in the same transaction** and returns the new version (the FIX-SVC-001 review M2 lesson). No provider name, channel or address column: the channel is the notification's, the provider is FIX-ENG-006's (OD-W7-15), the address FIX-ID-008's | Attempts as their own root; a provider id as a key | FIX-ENG-006 records provider results; FIX-ENG-003 decides retry |
| D-8 | `PreferenceProjection` (invariant 1) | Keyed `(user_id, channel, topic)`, `enabled`, `source_occurred_at` (the time of the Customer & Identity change it reflects). `topic` uses Customer & Identity's key format exactly (`^[a-z][a-z0-9]*(_[a-z0-9]+)*$`, at most 64, as `0006`), no list: the vocabulary is Identity's (IDN2-F2, OD-W7-18). `channel` is Engagement's vocabulary (D-9): a preference for a channel Engagement does not deliver on is not projected. The repository upserts only a strictly newer change and says whether it applied; a guard trigger refuses any update that does not move `source_occurred_at` forward (`preference_projections_source_order`), so a late or replayed event never overwrites a newer one. **No default:** a missing row is "unknown", and FIX-ENG-002 reads current consent and preference through the Customer & Identity port at decision time (invariants 1 and 2; OD-W7-12 placeholder: "every preference defaults to off where it is not essential"). **No consent column:** consent is read live through the port, not projected | Projecting consent too (a second copy of the most sensitive record, which invariant 2 must read current anyway); a version column | FIX-ENG-004's `COMMUNICATION_PREFERENCE_CHANGED` consumer |
| D-9 | Channel vocabulary (OD-W7-03) | `IN_APP` and `EMAIL`, a named CHECK on every channel column, and nothing else: no `SMS`, `PUSH` or phone value, table or column. `EMAIL` exists because the founder decided it; that email stays switched off is runtime composition (no provider adapter is composed, FIX-ENG-006, OD-W7-15), not a schema state. A unit test holds the list to the round-19 record and the schema suite scans every column name | Free keys like Identity's (would admit `sms`); no `EMAIL` until the provider (the founder decided the channel; only the switch is pending) | FIX-ENG-006 adds the email adapter |
| D-10 | `Suppression` (OD-W7-14) | Append only: `user_id`, `channel`, `reason_code` (opaque, no list), `effective_at`. A suppression identifies its subject **by user reference and channel**, never by an address or a hash of one: Engagement holds no contact address (G-5), and OD-W7-14 option A's "suppression kept as a one-way hash where counsel allows" waits for counsel and FIX-ID-008. No lift: the specification names only `CreateSuppression`, and "never broaden contact eligibility" (section 17) makes a permanent record the fail-closed reading; a lift is an expand migration with its source | An address hash now (counsel open); a lift column (no source) | FIX-ENG-002 `CreateSuppression`; FIX-ENG-006 bounces |
| D-11 | `Review` (OD-W7-06 option A) | Root with `version`: `work_order_id` (the job, by reference), `requested_of_user_id`, `requested_at`, `state`, `submitted_at` present exactly when `SUBMITTED` and not before the request, written once (`reviews_submitted_fixed`). **One request per job** ("one request after sign-off") is `reviews_work_order_key UNIQUE (work_order_id)`, the typed `ENGAGEMENT_REVIEW_ALREADY_REQUESTED` (409). **No answer column:** the founder names the feedback questions before the form is used (round 19), so the answers' shape is not known; registered as OD-ENG-001-01, fail closed: nothing can record feedback content until an expand migration adds the answers. **No score, rating, star, publication, moderation or technician column** (no star scores; nothing published; nothing shown to the contractor as a rating) | A free-text answer column now (invents the form); a technician id (would make the record a rating source, FD-09) | FIX-ENG-002 `RequestReview`; FIX-HO-014 |
| D-12 | No deletion of engagement records (OD-W7-14) | Every one of the seven entity tables refuses DELETE and TRUNCATE (`engagement.reject_delete()` on the roots and the projection, the append-only guard on the rest). `engagement.aggregate_operations` is the one exception, by design: it has no delete guard because the expiry operation FIX-ENG-004 exports removes keys 30 days old (FD-14 statement 8), as `service.aggregate_operations` (FIX-SVC-001 D-12). The specification decides no deletion of any engagement record, so nothing else is deletable. The integration harness drops the schema and never deletes rows | Relying on the repository; a deletable projection (OD-W7-14 covers every engagement record; an erasure path is ADR-0017's with counsel's answer) | Nothing is deleted until a period and an ADR-0017 path exist |
| D-13 | Retention (OD-W7-14, FD-14 statement 8) | Eight **deferred** classes in `platform/retention`, one per `engagement` table, owner `@fixora/domain-engagement`, with each table's classification and its own reason: the notification, delivery-attempt, preference, suppression and review classes are blocked by OD-W7-14 (founder with counsel; FD-14 F-4); the two template classes hold no personal data but are kept as long as a notification names them (invariant 4), so their period follows OD-W7-14's notification period; the idempotency-key class has FD-14 statement 8's 30 days decided but stays dark until FIX-ENG-004 exports its expiry operation and the worker binds it. A domain test holds every `engagement` table to exactly one registered class | No registration; an active key class now (needs an operation and a worker binding) | A reviewed registry change activates each class |
| D-14 | Columns deliberately absent | No email address, phone number, contact, device or push token (G-5, FIX-ID-008, OD-W7-03); no SMS or push anything (OD-W7-03); no conversation or message (OD-W7-11); no referral (Wave 9); no rating, score, star, publication or moderation (OD-W7-06); no rendered body, variables or preview content (OD-W7-13, OD-W7-14); no scheduled time, quiet hours, frequency or reminder (OD-W7-10); no retention duration or expiry (OD-W7-14); no price or payment (Commerce, W7-C10); no role, permission or membership (ADR-0012 R8); no provider name (OD-W7-15). The schema suite scans every column name against these words | Columns "for later" | Each arrives as an expand migration with its decision |
| D-15 | Idempotency key | `engagement.aggregate_operations (aggregate_type, aggregate_id, operation_id)` primary key with `command`, `recorded_at`; `aggregate_type` in `MessageTemplate`, `Notification`, `Review`, `Suppression`. `recordOperation` inserts `ON CONFLICT DO NOTHING` and says whether it recorded; `commandOf` reads the earlier command. The projection is not listed: its consumer's duplicate check is the platform dedupe marker | One table per aggregate | FIX-ENG-002 replays safely |
| D-16 | Version columns | `version` on `message_templates`, `notifications`, `reviews` only (a test holds the list). A stale save is `VERSION_CONFLICT` (409) from `versionedUpdate`; `state_changed_at` moves only when the state does | Version on every table | The expected-version step of the command shape (section 7) |
| D-17 | Classification | Table comments (Data Architecture section 9): `message_templates`, `template_versions`, `aggregate_operations` INTERNAL (Fixora-authored keys and wording; ids and instants); `notifications`, `delivery_attempts`, `preference_projections`, `suppressions`, `reviews` CONFIDENTIAL (who is told what, a customer's preferences, a homeowner's feedback relationship; specification section 18). Column comments mark each user reference, the provider reference and the template wording; a test requires both | | Review by query; logging and export rules |
| D-18 | Errors | `ENGAGEMENT_MESSAGE_TEMPLATE_NOT_FOUND`, `ENGAGEMENT_NOTIFICATION_NOT_FOUND`, `ENGAGEMENT_DELIVERY_ATTEMPT_NOT_FOUND`, `ENGAGEMENT_REVIEW_NOT_FOUND` (404), `ENGAGEMENT_REVIEW_ALREADY_REQUESTED` (409, OD-W7-06), `ENGAGEMENT_WRITE_CONFLICT` (409: a named unique key or a once-only guard), `ENGAGEMENT_WRITE_REJECTED` (500). Version conflicts use `VERSION_CONFLICT`. Owner `FIX-ENG-001`; no error carries `details` | | FIX-ENG-002 lists them in the API contract |
| D-19 | Observability | Repositories take no logger. `engagementLogContext(aggregateType, id)` for the commands (domain `engagement`, aggregate type, aggregate id; never a user id, a provider reference or template wording). A test proves that neither a successful statement nor a refused one (PostgreSQL quotes the failing row in its detail) puts a provider reference or template text into a log record | A logger in repositories | |
| D-20 | Boundary guard and dependencies | A unit test reads every non-test source under `src/`: no SQL names another schema, every `FROM/INTO/UPDATE/JOIN` table is `engagement.*`, no `search_path` change, and the only imports are own modules, `node:crypto`, `platform-database`, `platform-errors` and `shared-types` (the runtime dependencies; `platform-observability`, `platform-config`, `platform-retention` and `test-utils` are dev dependencies, used by tests only). Probe tests show the scanner reports each violation | Convention | A new cross-schema statement fails a test |
| D-21 | Free text, codes and the engineering literals | Template `body_text` is 1 to 4000 code points, `subject_text` 1 to 200 on one line (no control character at all), each with at least one non-whitespace character (`~ '\S'`) and, for the body, no control character other than tab, line feed and carriage return; enforced by named CHECKs and the same checks in the repository. **4000** is the largest free-text bound already in the repository (Diagnosis human-review `notes`, `maxLength: 4000`, and FIX-SVC-001 D-22); **200** is the short-identifier bound of FIX-SVC-001 D-22; **256** for `provider_reference` is the bound of the opaque external token `service.completion_evidence.checksum` (`0053`); **64** for codes and topics is the bound of every opaque code in `0041` and `0053` and of Identity's keys in `0006`. These are storage bounds, not product rules. Codes match `^[A-Z][A-Z0-9_]{0,63}$`; no list is seeded | Unbounded text | FIX-ENG-002 validates the same bounds at the edge |
| D-22 | Package preset | Moves from `library.json` and base lint to `node` (FIX-SVC-001 D-23); test scripts and three vitest configs copied from Service Execution; one `turbo.json` test entry so the vocabulary test reruns when the specification or the round-19 record changes | | |
| D-23 | Migration number | `0057`, assigned by the lead (`0055` and `0056` reserved for two parallel lanes). Local validation runs with two empty stand-ins that are never committed (section 9). If the numbering changes, rename the file, its first header line, the bundled-list comments in `platform/database/src/testing.ts`, the README and this record | Taking `0055` | |
| D-24 | Permissions | No permission, role or grant is added, so the identity seed census is unchanged | | Authorization is FIX-ENG-002 |
| D-25 | Wave 5 data upgrade (AC-1) | Wave 6 has not merged, so `migrations-gate.integration.test.ts` gains one case with Wave 5 data: on empty schemas, every bundled file below `_engagement-foundation.sql` is applied, a Wave 5 Service Execution aggregate (work order, scope version, finding) and a Customer & Identity preference are written by raw SQL, the rest is applied, the plan finds nothing pending and no drift, those rows read back unchanged and the `engagement` tables exist and are empty (nothing is backfilled from Identity) | Proving only the clean case | |

## 5. Acceptance criteria mapped to tests

All domain tests are under `domains/engagement/src`.

| Criterion | Test |
| --- | --- |
| AC-1 The migration applies and rolls forward on a clean database and on one with Wave 5 data (Wave 6 has not merged) | `pnpm run db:validate`; every integration suite applies the bundled set to a clean database; `platform/database` `migrations-gate.integration.test.ts` (bundled lists equal the catalogue; the D-25 upgrade case). Expand only: no drop, no rewrite |
| AC-2 Repositories exist for each aggregate and are tested against real PostgreSQL | `infrastructure/repositories/template-repository.integration.test.ts`, `notification-repository.integration.test.ts`, `review-repository.integration.test.ts`, `suppression-and-preference.integration.test.ts` (each child under its root's version, every guard, compare-and-set, races), `schema.integration.test.ts` (eight tables, exact columns, vocabularies equal their CHECKs, no cross-schema key, comments, no key on the provider reference), `transaction-required.test.ts` (every method of every repository refuses a call outside a transaction) |
| AC-3 Manifest and architecture dependency tests pass; no cross-domain repository import | `pnpm test:architecture`; `boundary.test.ts` (imports and SQL text); `public.contract.test.ts` (no repository or persistence type exported); `scripts/validate-workspace.*` through `pnpm lint` and `workspace:test` |
| AC-4 No client, route, event or job exists | `public.contract.test.ts` (the events entry exports nothing; the runtime exports are the vocabularies only; no DTO); `contracts:validate` and `events:validate` unchanged; no file under `apps/**` (other than the worker pin) or `contracts/**` changes |
| Invariant 1 shape (projection, never newer overwritten) | `suppression-and-preference.integration` (an older or equal change is not applied; a raw update moving the source time back is refused) |
| Invariant 4 shape (reproducible sends) | `template-repository.integration` (versions append only; numbered linearly under the template version); `notification-repository.integration` (a notification naming a version of another channel is refused) |
| Invariant 5 shape (provider id is metadata) | `schema.integration` (no unique index, primary key or foreign key holds `provider_reference`); `notification-repository.integration` (written once) |
| OD-W7-03 channels | `vocabulary.test` (exactly `IN_APP`, `EMAIL`); `schema.integration` (every channel CHECK equals it; no column names sms, phone, push, email, address) |
| OD-W7-06 one private request per job, no score | `review-repository.integration` (a second request for one work order is `ENGAGEMENT_REVIEW_ALREADY_REQUESTED`); `schema.integration` (no score, rating, star, publication or moderation column; review states exclude `MODERATED`, `PUBLISHED`) |
| OD-W7-11 and Wave 9 (no conversation, message or referral) | `schema.integration` (the table list is exact) |
| Every child under its root version | `template-repository.integration` and `notification-repository.integration` (each child write bumps the root and at a stale version is `VERSION_CONFLICT`, writing nothing; a child racing a root save, exactly one wins) |
| Retention class per table (OD-W7-14) | `retention.test.ts`; `platform/retention` `registry.contract.test.ts` |

Break-by-hand: each rule in section 8 is broken once by a one-edit mutation, the named suite is run and must fail, and the file is restored.

## 6. Open decisions

| Id | Decision | Fails closed meanwhile |
| --- | --- | --- |
| OD-W7-03 (decided, option B) | In-app plus email; email off until counsel and a provider | Applied: D-9. No adapter or address exists; no SMS or push anywhere |
| OD-W7-06 (decided, option A) | Private feedback; no score; nothing published; referrals Wave 9 | Applied: D-2, D-4, D-11 (`reviews_work_order_key`, no score column, no `Referral`) |
| OD-W7-11 (open) | Conversations | Placeholder applied: no `Conversation` or `Message` table (D-2) |
| OD-W7-10 (open) | Reminders, quiet hours, frequency | Placeholder applied: no scheduled-time or quiet-hours column (D-6, D-14) |
| OD-W7-12, 13 (counsel, open) | Consent law; wording | No content column; no default preference (D-6, D-8) |
| OD-W7-14 (counsel, open) | Retention of engagement records; suppression of an address | Placeholder applied: eight deferred classes, DELETE refused (D-12, D-13); suppression by user reference only (D-10) |
| OD-W7-18 (lead-adopted A; keys proposed for FIX-ENG-002) | Notification catalogue and topics | No catalogue or topic list seeded: codes and topics are opaque (D-5, D-6, D-8) |
| **OD-ENG-001-01 (new)** | The private feedback questions and their answer types (round 19: "The founder names the feedback questions before the form is used") | `engagement.reviews` has no answer column; no feedback content can be recorded until an expand migration adds the founder's questions. FIX-ENG-002's `SubmitReview` refuses with a stable code until then. Registered in `docs/execution/wave-7/founder-decisions-needed.md` |

Nothing is invented.

## 7. Plan critique and hand-offs

1. D-6's source-event key makes a duplicate event conflict; the consumer that meets the conflict (FIX-ENG-004) treats it as already done. The repository has no lookup by source event yet: FIX-ENG-004 adds it with the consumer.
2. D-7 writes each result column once. A provider that reports "sent" and later "delivered" needs a second fact: FIX-ENG-006 adds a provider-status child (an expand migration) or a new attempt, as its plan decides; nothing here assumes which.
3. D-8's projection orders by the source time of the Customer & Identity change. Two changes with the same instant: the first applied wins and the second is reported as not applied; FIX-ENG-004 decides whether the event envelope's sequence is needed.
4. A notification naming a template version of another channel (or an unknown one) surfaces as `ENGAGEMENT_WRITE_REJECTED` (500) by design of the composite key; FIX-ENG-002 loads the template version and validates first so a client never sees a 500. A delivery result for an attempt of another notification is `ENGAGEMENT_DELIVERY_ATTEMPT_NOT_FOUND` and rolls the version bump back.
5. Hand-offs, not built here:
   - **FIX-ENG-003:** the `Notification` and `Review` machines; whether a submitted review may move (no state beyond `SUBMITTED` exists); the delivery outcome vocabulary and when a failure is final; the retry rule.
   - **FIX-ENG-002:** commands and queries over these repositories, each passing the expected root version to every child write; the in-app channel (inbox, read state: an expand migration if it needs a column); the catalogue mapping of OD-W7-18 (notification type to template key and topic); whether template wording needs an interim or approved marker for the release composition (OD-W7-13); consent and preference read through the Customer & Identity port at decision time, a missing projection row read as off; `SubmitReview` refused until OD-ENG-001-01; publishing the DTOs.
   - **FIX-ENG-004 (must acknowledge in its plan):** the consumers (idempotent by the D-6 key and the platform marker) and the projection consumer of `COMMUNICATION_PREFERENCE_CHANGED`; and **activating `engagement-aggregate-operation`**: export the expiry operation, bind it in `apps/worker`, turn the deferred class active with FD-14 statement 8's 30 days. The domain's `retention.test.ts` pins the class as deferred today; it cannot detect FIX-ENG-004 never activating it, so the obligation lives here.
   - **FIX-ENG-006:** provider adapters behind the `provider_reference` column; any provider name column; bounce and complaint suppressions; the email switch.
   - **FIX-ID-008:** contact addresses, in Customer & Identity; Engagement keeps user references only. An address-hash suppression, if counsel allows (OD-W7-14), is decided there and here together.
   - **The requirement that records OD-W7-14's period:** activates the seven entity classes with an ADR-0017 deletion path.

## 8. Break-by-hand record

Each rule was broken once by hand (a scripted one-edit mutation of the named file), the named suite was run on local PostgreSQL 16 against `fixora_test_eng001`, it failed, and the file was restored (the tree matched the committed content afterwards). **49 of 49 caught.** The first full round caught 48: row 15 (the result guard no longer covering `outcome_code`) was missed because the only test rewrote the code and the instant together, and the instant's clause still fired; the suite now rewrites each result column on its own, and row 15 was rerun and caught. A first attempt at the round was discarded: two copies of the script ran at once and edited the same files, so its results were not counted. Row 33 is refused one gate earlier, by `db:validate` (the owner rule), as FIX-SVC-001 row 31 was.

| # | Rule broken | Suite that failed |
| ---: | --- | --- |
| 1 | Template key-and-channel unique key removed | `template-repository.integration` |
| 2 | SMS allowed on message_templates.channel | `template-repository.integration` |
| 3 | Template key no longer fixed by the template guard | `template-repository.integration` |
| 4 | Template_versions UPDATE allowed (append-only guard on DELETE only) | `template-repository.integration` |
| 5 | Version channel no longer held to its template channel | `template-repository.integration` |
| 6 | Body bound widened to 5000 | `template-repository.integration` |
| 7 | Whitespace-only body allowed (no ~ \S) | `template-repository.integration` |
| 8 | Multi-line subject allowed | `template-repository.integration` |
| 9 | Notification may name a version of another channel | `notification-repository.integration` |
| 10 | Source-event key made non-unique | `notification-repository.integration` |
| 11 | Recipient no longer fixed by the notification guard | `notification-repository.integration` |
| 12 | READ added to the notification states | `notification-repository.integration` |
| 13 | Related record both-or-neither CHECK removed | `notification-repository.integration` |
| 14 | Attempt number key removed | `notification-repository.integration` |
| 15 | Attempt outcome rewritable (result guard misses outcome_code) | `notification-repository.integration` |
| 16 | Outcome before the attempt allowed | `notification-repository.integration` |
| 17 | Provider reference made a unique key (invariant 5) | `notification-repository.integration` |
| 18 | Projection update at the same source time allowed | `suppression-and-preference.integration` |
| 19 | Projection topic no longer fixed | `suppression-and-preference.integration` |
| 20 | Topic length bound removed | `suppression-and-preference.integration` |
| 21 | Suppression UPDATE allowed (a lift) | `suppression-and-preference.integration` |
| 22 | One review per work order key removed (OD-W7-06) | `review-repository.integration` |
| 23 | Submission before the request allowed | `review-repository.integration` |
| 24 | Submission rewritable (guard removed) | `review-repository.integration` |
| 25 | PUBLISHED added to the review states (OD-W7-06) | `review-repository.integration` |
| 26 | Review DELETE guard removed | `review-repository.integration` |
| 27 | Notification DELETE guard removed | `notification-repository.integration` |
| 28 | An email_address column on notifications (G-5) | `schema.integration` |
| 29 | A rating column on reviews (OD-W7-06) | `schema.integration` |
| 30 | Provider reference classification comment removed | `schema.integration` |
| 31 | A version column on suppressions | `schema.integration` |
| 32 | Conversation added to the operation aggregates (OD-W7-11) | `suppression-and-preference.integration` |
| 33 | A foreign key into service.work_orders | `db:validate` (the owner rule: 1 finding) |
| 34 | Template version appended without the template compare-and-set | `template-repository.integration` |
| 35 | Delivery attempt appended without the notification compare-and-set | `notification-repository.integration` |
| 36 | Notification save ignores the version | `notification-repository.integration` |
| 37 | Projection upsert applies an equal or older change | `suppression-and-preference.integration` |
| 38 | Typed review conflict mapping removed | `sql` |
| 39 | READ added to NOTIFICATION_STATES | `vocabulary` |
| 40 | SMS added to DELIVERY_CHANNELS (OD-W7-03) | `vocabulary` |
| 41 | PUBLISHED added to REVIEW_STATES (OD-W7-06) | `vocabulary` |
| 42 | A repository exported from public.ts | `public.contract` |
| 43 | Transaction check dropped from listSuppressions | `transaction-required` |
| 44 | A repository statement reads another schema | `boundary` |
| 45 | Retention class of engagement.reviews pointed elsewhere | `retention` |
| 46 | Notification retention class lowered to INTERNAL | `retention` |
| 47 | Whitespace-only text allowed by isText | `checks` |
| 48 | Review TRUNCATE guard removed | `schema.integration` |
| 49 | Delivery result recorded without the notification compare-and-set | `notification-repository.integration` |

Not broken by hand: the log-needle test (it passes only while no repository logs row content, which it asserts); the D-25 upgrade case (an end-to-end proof, not a single rule).

## 9. Validation (real numbers)

On the branch head, local PostgreSQL 16 (`fixora_test_eng001`) and Redis database 15. **Numbering stand-ins:** `0055` and `0056` are reserved for two parallel lanes and do not exist on this branch, and `db:validate` refuses a gap (`MIGRATION_VERSION_GAP`), so every check that reads the migration set ran with two local, uncommitted stand-ins (`0055_local-stand-in.sql`, `0056_local-stand-in.sql`, owner `service-execution`, each re-stating an existing table comment word for word: a no-op). They were deleted afterwards. On the branch alone `db:validate` fails until the two reserved migrations merge first.

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile --offline` | lockfile up to date (the domain importer edited by hand, mirroring Service Execution's) |
| `pnpm build` | 53 of 53 tasks successful |
| `pnpm lint` (workspace validator, secrets scan, root lint, every package) | 86 of 86 tasks successful |
| `pnpm format:check` | all files pass |
| `pnpm typecheck` | 84 of 84 tasks successful |
| `pnpm test:architecture` | 27 tests passed |
| `pnpm run db:validate` | OK, 57 migrations (0001..0057), with the stand-ins |
| `pnpm run contracts:validate` | OK, 171 operations, unchanged |
| `pnpm run events:validate` | OK, 180 catalogued event types, 88 registered contracts, unchanged |
| `check-planning-docs.mjs` | OK (135 files) |
| `pnpm run workspace:test` | 1396 passed, 0 failed |
| Domain unit / contract | 9 files, 53 tests / 1 file, 5 tests passed |
| Domain integration (real PostgreSQL) | 5 files, 50 tests passed |
| `platform/retention` unit / contract | 7 files, 61 tests / 1 file, 4 tests passed |
| `platform/database` unit | 24 files, 402 tests passed |
| `platform/database` integration | First run (the whole suite): 53 of 56 passed; the D-25 case failed on its own fixture (an Identity user inserted `ACTIVE`, which `users_status_guard` refuses at insert) and two later cases of the same file failed only because it left the gate's database half set up. After the fix, `migrations-gate.integration.test.ts` alone: D-25 passed, with 6 of 9 passing; the three failures (FIX-HOME-001 D12 and FIX-HOME-003 D12 timing out at 5 s, FIX-SVC-001 D-26 a serialization failure) are cases this branch does not touch, run under a load average near 20 from the other lanes; they passed in the first run. Not rerun again, as instructed |
| `apps/worker` unit / `bootstrap.integration` | 12 files, 86 tests / 1 file, 4 tests passed (the eight deferred engagement classes listed at start-up) |
| Not run | the repository-wide `pnpm test:integration` and `pnpm test:e2e` (CI runs them); the rest of `apps/worker` integration; PostgreSQL 18 (CI runs it) |

## 10. Completion

Built under the founder's early start of the messaging foundation (round 19, OD-W7-02). Review tier HIGH and a security review are next; the reviewer reads section 4 (D-2, D-4, D-8, D-10, D-11 and D-13 are the judgment calls) and section 7. DONE only by the reconciliation after merge to `main`, which must follow the two lanes holding `0055` and `0056`. After merge: migration `0057` applies on Development and Staging before the workers start, so the smoke ledger moves to 0057; the worker logs eight more deferred classes at start-up. No route, no Railway variable, no permission, no event, no provider.
