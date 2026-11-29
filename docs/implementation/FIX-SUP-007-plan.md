# FIX-SUP-007 - Phase 1 Plan and Implementation Record (Marketplace Supply: reviewer reads and trade and skill retirement)

**Requirement:** `docs/requirements/wave-8/FIX-SUP-007.md` (Wave 8, unnumbered row before sequence 07, P0; owner marketplace-supply; no client). Review tier: **HIGH** (staff authority, private credential evidence, a migration, a new permission key and its seed, three new staff routes and one new staff power action).
**Branch / worktree:** `req/FIX-SUP-007-reviewer-reads`, `/Users/nawaz/projects/fixora-wt-sup007`, from `origin/main` at `597191de`.
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option. No founder, legal or commercial value is set: no credential, licence, trade or skill code, no reason list, no threshold, no retention period.
**Server, contract, migration, permission, event:** four staff routes in Marketplace Supply (`getCredentialEvidence`, `listTechnicianActivationReview`, `retireTrade`, `retireSkill`); one new staff permission key `credential.review.read` (platform_admin only until FIX-ID-009 seeds `ops_agent`); migrations `0104` (Supply: the retire flag) and `0105` (Customer & Identity: the key and its grant), the two numbers reserved for this lane; two new stable error codes; no event, no table, no job, no configuration key.

## 1. Understanding

Three server pieces the Wave 8 screens need and no merged row carries (outline H-2, H-9, W8-C6):

1. **The reviewer's evidence read** (FIX-SUP-002 plan line 54, H-1: "A reviewer reading the document is the review path of OD-W3-11 (Wave 8 tool); no read link is issued here"). A staff reviewer must see the document a contractor uploaded for a credential before verifying or rejecting it. Today no route issues a read link for `supply.evidence_objects`.
2. **`TechnicianActivationReviewProjection`** (FIX-SUP-004 D-10, H-5: "not built (no reader)"). The reader is now FIX-OPSW-007's credential and technician review queue.
3. **A retire flag for trades and skills** (G-SUP-006-1, FIX-DIAG-010 H-3, OD-W8-23 A): a mistyped or obsolete code is hidden from new choices and refused for new results, kept on every existing record; no rename, no delete; retiring is a power action with a reason (OD-W8-24 A).

### 1.1 Facts from the code (base `597191de`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | Evidence rows hold metadata of a private object (`bucket`, `object_key`, `content_type`, `size_bytes`, `checksum`, `classification` RESTRICTED, `deletion_status`, `processing_status`, `uploaded_at`, `verified_at`, `uploaded_by`). A row is evidence once `processing_status = 'UPLOADED'` and `verified_at` is set (`confirmCredentialEvidenceUpload` after `verifyUpload`) | migration `0029` (`supply.evidence_objects`), `infrastructure/repositories/credential-repository.ts`, `domain/aggregates/model.ts` `EvidenceObject` | The read returns those rows only, never the key or bucket |
| F2 | The store port has `signRead({ key, expiresInSeconds?, disposition? })` returning a `SecretValue` URL; a link is a bearer credential, revealed only into the response that hands it out | `platform/storage/src/store.ts` | The link is revealed once into the response body, never logged |
| F3 | **Precedent:** Diagnosis `getDiagnosticEvidence` (FIX-DIAG-002 D-21): permission `diagnostic.evidence.read`, refused unless the case is under review (`DIAGNOSIS_CASE_NOT_UNDER_REVIEW`), only verified, accepted, active objects, a 300-second link (M3, shortened by the store's own lifetime through `withLifetime`), and the audit row `diagnostic-evidence.read` (case id and asset count, no key) in the read's own transaction before the links are returned | `domains/diagnosis-ai/src/application/queries/diagnosis-queries.ts`, `.../commands/runtime.ts`, `apps/api/src/routes/diagnosis.ts` | D-2 follows it exactly |
| F4 | Supply already signs upload links with an explicit lifetime (`EVIDENCE_UPLOAD_LINK_SECONDS = 900`) through a local `withLifetime` | `application/commands/credential-commands.ts` | The read link uses the same helper |
| F5 | **Credential DTO rule** (FIX-SUP-002, FIX-CON-005, FIX-TECH-014): kind, opaque code, status, `expires_at`, `decision_reason_code`, version; **never** a licence or policy number, decider or document key | `domain/aggregates/dto.ts` `toCredentialDto` | The evidence read carries the same DTO, no more |
| F6 | Credential states: `SUBMITTED -> VERIFYING` (start), `VERIFYING -> VERIFIED / REJECTED` | `domain/state-machines/transitions.ts` | "Under review" = `SUBMITTED` or `VERIFYING` (D-3) |
| F7 | Supply's staff keys are platform-typed (`resourceType: null`), mounted under `/manage` with `staffAccess` (two factors, 8-hour session), `powerAction` adds the 15-minute recent sign-in | `application/commands/runtime.ts`, `apps/api/src/routes/supply.ts` | New keys and routes follow it |
| F8 | `ops_agent` is **not seeded** on `main` (FIX-ID-009 is not merged): the only staff role is `platform_admin`; OD-W8-03 note: "Until FIX-ID-009 seeds `ops_agent` ... every new Operations permission is held by `platform_admin` only" | `platform/database/migrations/` (no `ops_agent`), `docs/execution/wave-8/founder-decisions-needed.md` OD-W8-03 | The new key is granted to `platform_admin` only; hand-off H-1 to FIX-ID-009 |
| F9 | `supply.trades (id, trade_code, created_at)`, `supply.skills (id, trade_id, skill_code, created_at)`: no status, no trigger, no update path; codes are opaque and entered by staff as data (no seed) | migration `0029`; `reference-repository.ts`; `reference-commands.ts` | The retire flag is new columns plus a guard trigger (D-6) |
| F10 | Where codes are chosen: `listTrades` (contractor `service-zone-options`), `listTradeCodes` (Supply facade, Diagnosis `TradeCatalog` port: unknown code is `DIAGNOSIS_TRADE_UNKNOWN`), `listTradesWithSkills` (staff), `existingSkillIds` (`assignTechnicianSkills`, `reviseTechnicianSkills`), `existingTradeIds` (`setServiceZones`, licence `trade_id` on `submitCredential`), `createSkill` under a trade. `techniciansForTrade` (facade, Fulfillment matching) reads a trade's skills | `application/queries/supply-queries.ts`, `queries/facade.ts`, `infrastructure/repositories/application-repository.ts`, commands | D-7 decides each |
| F11 | `assignTechnicianSkills`, `reviseTechnicianSkills` and `setServiceZones` **replace the set**: a technician or company already holding a code sends it again with every change | the three commands | A retired code already on the record must stay accepted on a replace, or the record could not be changed without losing history (D-7) |
| F12 | Specification section 9 names **no event for reference data**; `CreateTrade` and `CreateSkill` publish none | `docs/04-domains/04-marketplace-supply.md` FIX-SUP-006 amendment | Retirement publishes none (D-9); no event is invented |
| F13 | Staff power actions are pinned by name in `apps/api/src/staff-routes.test.ts` (`POWER_ACTIONS`); OD-W8-24 A adds every new command that changes a governed value | that file; register OD-W8-24 | `retireTrade` and `retireSkill` join it |
| F14 | The supply matrix pins every Supply route with allow and deny cases and the executed counts; `bootstrap.integration.test.ts`, `staff-routes.test.ts`, the identity seed suite and the authorization matrix pin route, key and link counts | `apps/api/src/supply-matrix.integration.test.ts` etc. | Each pin moves additively |
| F15 | No staff read lists technicians or credentials across companies: `getTechnician`, `listTechnicians`, `getCredential` are organization-typed (platform_admin reaches them by platform scope, one record or one company at a time) | `apps/api/src/routes/supply.ts` | The review queue is a new staff read (D-4) |

### 1.2 Decisions this requirement depends on

- **OD-W8-23 A** (adopted): retire flag; retired codes hidden from new choices and refused for new results, kept for history; no rename, no delete; a power action with a reason.
- **OD-W8-24 A** (adopted): retiring is a staff power action (15-minute recent sign-in), the founder told.
- **OD-W8-03 B** (decided): `ops_agent` holds credential reviews; until FIX-ID-009 seeds it, only `platform_admin` holds a new key (F8).
- **OD-W8-06 A** (decided): identifiers, status and case facts by default; sensitive detail only on an explicit, logged reveal. The evidence read is such a reveal: every read is audited (D-2).
- **OD-W8-05 B** (decided): age only. The queue shows the server's timestamps; it computes no "at risk".
- **OD-W3-02 / OD-W3-11** (open, counsel): no credential-code vocabulary, no per-trade licensing; nothing here reads or adds one (out of scope).
- **OD-SUP-002-01** (evidence types and size): unchanged; the read signs whatever was accepted.

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | Permission | One new staff key **`credential.review.read`** (platform-typed, `/manage`): "Read the technician activation review queue and a credential's evidence through short-lived links, audited." Held by `platform_admin` only (migration `0105`); FIX-ID-009 grants it to `ops_agent` (H-1). The requirement names one "credential-review permission" for both reads | Reusing `credential.verify` (a write key would authorise a read of private documents to anyone who may decide, and the read could not be granted alone); two keys (the requirement names one) |
| D-2 | **Evidence read (HIGH)** | `GetCredentialEvidence`, `GET /api/v1/manage/credentials/{credentialId}/evidence`, operation `getCredentialEvidence`. Order: load the credential (`SUPPLY_CREDENTIAL_NOT_FOUND` 404, malformed id 400); no store composed is `SUPPLY_STORAGE_UNAVAILABLE` (503); a credential not under review is `SUPPLY_CREDENTIAL_NOT_UNDER_REVIEW` (409, D-3); then the evidence rows that are `UPLOADED`, verified and `ACTIVE`; **one audit row** `credential-evidence.read` (actor, resource `credential`, `after: { evidence_count, status }` + `typed_detail_fields` (OD-SUP-007-01); no key, no link, no bucket) **in the read's own transaction, before** any link is signed; then one signed read link per row, **300 seconds**, shortened by the store's own lifetime (`withLifetime`). Response: the restricted credential DTO (F5) and per evidence row `evidence_id`, `content_type`, `size_bytes`, `uploaded_at`, `read_url`, `expires_at`. The URL is revealed only into the response body (`Cache-Control: no-store` is the API default); it is never logged, audited or put in an error | No audit (the requirement and OD-W8-06 forbid); signing before the audit (a link could leave without its audit row if the audit insert failed); returning the object key and letting the client sign (the store is server-side; the key is RESTRICTED) |
| D-3 | When the read is allowed | Only while the credential is **under review** (`SUBMITTED` or `VERIFYING`): the states from which a staff decision is open (F6), as Diagnosis allows its read only while a case is under review (F3). A decided, expired or rejected credential's document is not read through this route | Any status (a reviewer could browse every company's documents at will); `VERIFYING` only (a reviewer looks before starting verification) |
| D-4 | **The review projection** | `TechnicianActivationReviewProjection` is a **read model computed on each request**, not a table: query `ListTechnicianActivationReview`, `GET /api/v1/manage/technician-activation-reviews`, operation `listTechnicianActivationReview`, the same key. One page (limit 1 to 50, default 50, keyset `after` = a technician id) of the technicians a staff step is open for (`IDENTITY_PENDING`, `DOCUMENTS_PENDING`, `PAYMENT_PENDING`, `TRAINING_PENDING`, `SANDBOX_TEST`, `REVIEW`, `APPROVED`), optionally filtered by one of those `status` values, oldest record first (`created_at`, `id`: a stable cursor). Each item: `technician_id`, `contractor_id`, `status`, `status_changed_at`, `version`, `service_profile_approved` (boolean), `background_check_recorded` (boolean, never an outcome code), the technician's own credentials (the restricted DTO plus `evidence_count`: confirmed active evidence rows), and `contractor_credentials_under_review` (a count of the company's own credentials in `SUBMITTED` or `VERIFYING`). It **decides nothing**: no eligibility answer, no "ready", no priority, no age band (OD-W8-05 B). Three statements on one READ COMMITTED transaction. The manifest's job entry stays (the specification lists it), satisfied by the read model; a specification amendment says so | A table built by an event consumer (the Supply events carry neither the steps nor the evidence, so the table would be rebuilt from Supply's own rows anyway, stale between events, a second copy of RESTRICTED facts, and a job to run: FIX-DIAG-004 D-3 and FIX-SUP-004 D-10 refused a speculative table); including names or the company's legal name (OD-W8-06 A: identifiers and status by default); including the eligibility answer (the queue is not authority, Constitution section 25; the existing `getTechnicianEligibility` is the authority) |
| D-5 | What a credential row in the queue or the read shows | The restricted DTO only (F5). **Not** the licence number, issuing authority, jurisdiction, carrier or policy number. The reviewer reads the number in the document itself. Registered as **OD-SUP-007-01** (whether the reviewer's read shows the typed licence or policy detail beside the document) with the placeholder "not shown" | Showing the typed number now (a privacy decision for the owner; F5 forbids it in every current read). **2026-11-29 note:** OD-SUP-007-01 decided option A (founder round 31): `GetCredentialEvidence` now also answers `typed_detail` (licence number, issuing authority, jurisdiction, carrier, policy number), in the reviewer's read only; the queue and every other read are unchanged (`docs/implementation/OD-SUP-007-01-plan.md`) |
| D-6 | **The retire flag (migration `0104`)** | `supply.trades.retired_at` and `supply.skills.retired_at` (`timestamptz NULL`): `NULL` is active. A guard trigger per table: the code and (for a skill) its trade never change, and `retired_at` once set never changes or clears (no un-retire: OD-W8-23 names none). No `DELETE` path exists and none is added. The reason is the caller's `reason_code` (the opaque pattern of every Supply reason, `readReasonCode`; no list is invented), kept in the audit row as Supply keeps every decision reason it does not store | A status column (two values; a timestamp also says when); storing the reason and actor on the row (the audit row holds both; one source); an un-retire command (not asked; a mistaken retire is remedied by a new code, as a mistyped one is) |
| D-7 | **What retired means** | (a) **Hidden from new choices:** `listTrades` (contractor zone options) and the facade's `listTradeCodes` answer **active trades only**; a skill is active when it and its trade are active. (b) **Staff see everything:** `listTradesWithSkills` lists every trade and skill with `retired_at` (null when active), so FIX-MGMT-003 can show history. (c) **Refused for new results:** a write that **adds** a retired trade or skill to a record is `SUPPLY_REFERENCE_RETIRED` (422, `details.fields`): `assignTechnicianSkills`, `reviseTechnicianSkills` (skills), `setServiceZones` (zone trades), `submitCredential` (licence `trade_id`), `createSkill` under a retired trade. Diagnosis refuses a new result naming a retired trade through its existing port (`DIAGNOSIS_TRADE_UNKNOWN`), because the facade no longer lists it. (d) **Kept on every existing record:** nothing is deleted or rewritten; a replace-the-set write may **keep** a retired code the record already holds (F11); a published Diagnosis result keeps its trade (immutable); `techniciansForTrade` (Fulfillment's matching of an already published result's trade) is unchanged, so a homeowner holding a result that names a since-retired trade can still be matched | Refusing every write that still names a retired code (a company could not change its zones without dropping history; the record would be stuck); hiding retired codes from staff (no history); refusing matching for a retired trade (strands published results whose trade was valid when the reviewer named it; whether that should change is the owner's, see OD-SUP-007-02) |
| D-8 | **Retire commands** | `RetireTrade` `POST /api/v1/manage/trades/{tradeId}/retire` (`retireTrade`) and `RetireSkill` `POST /api/v1/manage/skills/{skillId}/retire` (`retireSkill`), permission `trade.manage`, staff **power actions** (15-minute sign-in, OD-W8-24 A), idempotent per HTTP key (FIX-API-003). Body `{ reason_code }` (closed body; a missing or malformed reason is `SUPPLY_REQUEST_INVALID` 400 before anything is read). Order: id check, body, load (an unknown id is `SUPPLY_REFERENCE_UNKNOWN` 422, the code `createSkill` uses for an unknown trade), already retired: `200` with the current view, **no write, no audit** (idempotent); otherwise set `retired_at` (`UPDATE ... WHERE retired_at IS NULL`, so a concurrent retire writes once), one audit row (`trade.retire` / `skill.retire`, the code, the reason) and `200` with the view. Retiring a trade does not stamp its skills: a skill of a retired trade is retired by derivation (D-7 a), so the history says what staff did | A `DELETE` (OD-W8-23 rejects B); stamping every skill (writes rows no one retired); `404` for an unknown id (the reference-data commands use `SUPPLY_REFERENCE_UNKNOWN`) |
| D-9 | Events | **None.** Section 9 names no event for reference data (F12) and none is invented; eligibility and matching read Supply's rows on every read | `TRADE_RETIRED` (not in the catalog: would need a catalog change) |
| D-10 | Error codes | Two new stable codes in `SUPPLY_APPLICATION_ERRORS`: `SUPPLY_CREDENTIAL_NOT_UNDER_REVIEW` (409, CONFLICT) and `SUPPLY_REFERENCE_RETIRED` (422, VALIDATION, `details.fields`) | Reusing `SUPPLY_REFERENCE_UNKNOWN` for retired (the client could not tell "mistyped" from "retired") |
| D-11 | Shared files | Additive, localized edits only: `contracts/api/openapi.yaml` (four operations, new schemas, two optional fields), regenerated `contracts/generated/api/*` and `packages/api-client/src/generated/*`, `apps/api/src/routes/supply.ts`, the count pins, the supply matrix rows, the authorization role matrix, the identity seed suite | |

None of D-1 to D-11 is a Constitution section 31 trigger: reads and commands in the owning domain, a key landed by a Customer & Identity seed migration (the FIX-SUP-006 and FIX-TECH-014 precedent), no new deployable, vendor, event or cross-domain write (no ADR).

## 3. Acceptance criteria to tests

| Criterion | Test |
| --- | --- |
| AC-1 A reviewer reads a credential's evidence through a short-lived link; the read is audited; a non-reviewer is refused | `apps/api/src/supply-reviewer-reads.integration.test.ts` "a reviewer reads evidence ..." (link, lifetime at most 300 s, metadata only, no key in body, audit row with count and no key, not in a log line); the supply matrix rows `getCredentialEvidence` and `listTechnicianActivationReview` (staff allow; anonymous, no role, contractor administrator and technician of the company, another company, one factor, old session denied, nothing written); domain `application/queries/reviewer-reads.integration.test.ts` (state gate, store absent, audit before sign, rejected and deleted evidence excluded, audit failure returns no link) |
| AC-2 A retired trade or skill disappears from new choices and `listTradeCodes`, stays on existing records, and a new result naming it is refused | domain `application/commands/retirement.integration.test.ts` (lists, facade, every write path, keep-on-replace, history rows untouched, guard trigger); `apps/api/src/supply-retirement.integration.test.ts` (over HTTP: zone options, staff list with `retired_at`, skills and zones refused with `SUPPLY_REFERENCE_RETIRED`, Diagnosis refuses a new result naming a retired trade, an earlier result keeps it) |
| AC-3 Retiring without a recent sign-in or a reason is refused | the supply matrix rows `retireTrade`, `retireSkill` (`powerDeny`: `AUTH_RECENT_SIGN_IN_REQUIRED` plus the staff denials); `supply-retirement.integration.test.ts` "no reason" (400, nothing written, no audit); `staff-routes.test.ts` `POWER_ACTIONS` |
| Idempotency | retiring twice: one `retired_at`, one audit row (domain and HTTP) |
| Projection decides nothing | `reviewer-reads.integration.test.ts` queue cases (statuses, filter, paging, counts, no eligibility, no names) |

## 4. Open decisions and gaps (registered in `docs/execution/wave-8/founder-decisions-needed.md`)

- **OD-SUP-007-01** (owner; privacy): does the reviewer's evidence read also show the typed licence or policy detail (number, issuing authority, jurisdiction, carrier) beside the document? Placeholder (fail closed): not shown; the reviewer reads it in the document. **Decided 2026-11-29, option A** (founder round 31); built by `docs/implementation/OD-SUP-007-01-plan.md`.
- **OD-SUP-007-02** (product mechanics, lead may adopt): may a homeowner's already published result whose trade was later retired still be booked and matched? Placeholder: yes (D-7 d), because retirement is "kept for history" and the result is immutable.

## 5. Hand-offs

- **H-1 (FIX-ID-009):** grant `credential.review.read` to `ops_agent` when it is seeded (OD-W8-03 B: "credential reviews"). `trade.manage` stays `platform_admin` (configuration, not a credential review).
- **H-2 (FIX-OPSW-007):** the workbench reads `listTechnicianActivationReview` and `getCredentialEvidence`; opens a link only on an explicit reviewer action, never prefetches, and never stores the URL.
- **H-3 (FIX-MGMT-003):** the retire control calls `retireTrade` / `retireSkill` with a `reason_code` and shows `retired_at` from `listTradesWithSkills`; the server states every refusal.

## 6. Out of scope

The screens (FIX-OPSW-007, FIX-MGMT-003); the credential-code vocabulary and per-trade licensing (OD-W3-02, counsel); evidence types and size (OD-SUP-002-01); retention of evidence (OD-W3-09); any un-retire.

## 7. Implementation record

Built in one pull request (no split). All three pieces of section 1 are built as section 2 decides.

### 7.1 What was added

- **Migration `0104_supply-reference-retirement.sql`** (marketplace-supply): `retired_at` on `supply.trades` and `supply.skills`; guard triggers `trades_reference_guard_update` and `skills_reference_guard_update` (functions `supply.trades_reference_guard()`, `supply.skills_reference_guard()`; one function per table, because PL/pgSQL resolves every `NEW` field an expression names, so one shared function failed on the other table's columns: found by the first run, fixed before review). Listed in `BUNDLED_MIGRATION_FUNCTIONS`.
- **Migration `0105_identity-credential-review-permission.sql`** (customer-identity): `credential.review.read`, platform-typed, granted to `platform_admin` only.
- **Domain** (`domains/marketplace-supply`): `RetireTrade` / `RetireSkill` (`application/commands/reference-commands.ts`); `refuseNewlyChosenRetired` (`application/commands/runtime.ts`) applied in `AssignSkill`, `ReviseTechnicianSkills`, `SetServiceZone`, `SubmitCredential` (licence trade) and `CreateSkill`; `GetCredentialEvidence` and `ListTechnicianActivationReview` (`application/queries/reviewer-reads.ts`) over `infrastructure/repositories/review-repository.ts`; `listTrades` and the facade's `listTradeCodes` answer active trades only; `TradeView` / `SkillView` carry `retired_at`; errors `SUPPLY_REFERENCE_RETIRED`, `SUPPLY_CREDENTIAL_NOT_UNDER_REVIEW`; key `CREDENTIAL_REVIEW_READ`; manifest commands and queries.
- **API** (`apps/api/src/routes/supply.ts`): four staff routes; `SUPPLY_REFERENCE_RETIRED` declared on the seven routes that can answer it. `contracts/api/openapi.yaml` (four operations; `RetireReferenceRequest`, `CredentialEvidenceReadResponse`, `TechnicianActivationReviewResponse`; `retired_at` on `TradeResponse`, `SkillResponse`), regenerated `contracts/generated/api/*` and `packages/api-client/src/generated/*`.
- **Docs:** specification amendments (Marketplace Supply, API & Contract, 2026-11-28); register entries OD-SUP-007-01 and OD-SUP-007-02 (`docs/execution/wave-8/founder-decisions-needed.md` section 6).

### 7.2 Tests

- `domains/marketplace-supply/src/application/commands/retirement.integration.test.ts` (7), `.../queries/reviewer-reads.integration.test.ts` (6).
- `apps/api/src/supply-reviewer-retirement.integration.test.ts` (4: the evidence read over HTTP with `no-store`, audit row and no link in any log line; the queue's 400s; retirement over HTTP; Diagnosis refuses a new result naming a retired trade and an earlier result keeps it).
- Supply matrix: four rows (`retireTrade`, `retireSkill` with `powerDeny`; the two reads with `staffDeny`), pins 53 routes, 20 staff rows, `{ allow: 69, deny: 410 }`; the zone-options test reads active trades only. Pins moved: `staff-routes.test.ts` (100 staff routes, `retireSkill` and `retireTrade` in `POWER_ACTIONS`), `api.contract.test.ts` (267 operations), `bootstrap.integration.test.ts` (270 routes), the authorization role matrix, the identity seed suite (161 keys, `platform_admin` 98 links), the Supply application contract (34 keys), the FIX-SUP-006 reference suite (`retired_at: null`).

### 7.3 Break-by-hand (each committed state broken once, the named test failed, restored)

| # | Break | Failed |
| --- | --- | --- |
| B1 | Evidence read ignores the review state (D-3) | `reviewer-reads` "the read is refused ... once the credential is decided" |
| B2 | Links signed before the audit row (D-2) | three `reviewer-reads` tests, including "when the audit row cannot be written, no link is issued" |
| B3 | `listTradeCodes` lists retired trades (D-7 a) | `retirement` "a retired trade leaves the choices and the cross-domain list" |
| B4 | No retired check on new choices (D-7 c) | `retirement` skills, zones and licence tests |
| B5 | Held codes not kept on a replace (D-7 d) | `retirement` skills and zones tests |
| B6 | Trigger lets `retired_at` change once set (D-6) | `retirement` "the guard" |
| B7 | `retireTrade` not a power action (OD-W8-24 A) | `staff-routes.test.ts` "exactly the founder power actions declare a recent sign-in" |

### 7.4 Owner and lead items

- The founder is told that `retireTrade` and `retireSkill` joined the 15-minute power-action list (OD-W8-24 A).
- OD-SUP-007-01 (owner, privacy) and OD-SUP-007-02 (lead may adopt) are open with their placeholders in force.
- H-1: FIX-ID-009 grants `credential.review.read` to `ops_agent`.

### 7.5 Checks run on this branch

Filtered runs only (lead instruction: no whole-repository heavy steps); integration runs through `with-int-slot.sh` on `fixora_test_sup007`, with `0104` and `0105` renamed to `0082` and `0083` for the run only (never committed), because `main` ends at `0081`.

- `pnpm format:check`: pass. `node scripts/engineering-control/check-planning-docs.mjs`: pass (181 files). `node scripts/validate-workspace.mjs`: pass.
- `turbo run test:architecture` (api, Supply, database): 35 of 35 tasks. `turbo run test test:contract` (api, Supply, Customer & Identity): api 1229 and 7, Supply 165 and 19, Customer & Identity 215 and 9, all pass. Typecheck and lint of api and Supply: pass.
- `pnpm contracts:validate`, `pnpm contracts:generate` (no diff), `pnpm events:validate`: pass.
- `db:validate` and the database unit suite (403): pass with the local renumbering; with the reserved numbers both report only `MIGRATION_VERSION_GAP` (0081 to 0104), which closes when the lead renumbers at merge.
- Integration: Supply package (20 files, 154 tests) pass; the two new Supply suites pass; api `supply-matrix` (63), `supply-reviewer-retirement` (4), `staff-routes`, `authorization-matrix`, `bootstrap`, `supply-reference-availability`, `diagnosis-trade`, `supply-routes`, `supply-audit`, `technician-onboarding`, `supply-credential-status` (69): pass; Customer & Identity seeds (5): pass; database integration: pass (the migration-gate suite timed out at its 5-second default under the shared machine's load and passed alone with a 60-second timeout).
- Not run: the whole-repository `pnpm build`, `pnpm test`, `pnpm test:integration` and PostgreSQL 18; CI on the exact head is the full gate.

## 8. Review fix round (draft PR #508, 2026-11-28; no BLOCKER or MAJOR)

Lead answers: the required nullable `retired_at` on the two staff-only responses is accepted; OD-SUP-007-02 is adopted as built (A).

| Item | Change | Test |
| --- | --- | --- |
| 1 (MINOR) a retire and an assignment at the same moment could newly assign a retired code | `retiredSkillIds` and `retiredTradeIds` read the asked rows `FOR SHARE` (a skill and its trade; every asked row is locked, the filter applied after the lock), and `CreateSkill` checks its trade through the same locked read. A retire in flight makes the assignment wait and the row is re-read as committed; a retire that starts after the check waits for the assignment's transaction | `retirement.integration.test.ts`: "race: a retire in flight makes the assignment wait ... refused", "race: an assignment in flight makes the retire wait ... committed before the retirement", "race: a trade retire in flight makes a zone write wait ... refused" |
| 2 (MINOR) a contractor's existing zone on a retired trade showed "unknown trade" | `getServiceZoneOptions` gains `held_retired_trades` (the retired trades this company's zones still name, ids and codes, from `ListHeldRetiredTrades`); the zone list shows the code with "no longer offered"; the picker still offers `trades` (active only). Placed on the options answer, not the zones answer, because the client sends the zones answer back as the write body, whose shape is closed | `service-zones.test.tsx` (named, not "unknown", never offered); `con-007-service-zones.spec.ts` mocked state (shown, not offered, kept on save, axe); `supply-reviewer-retirement.integration.test.ts` "a zone the company held before the retirement stays ..." |
| 3 evidence links rendered from the storage origin | every reviewer link is signed with `disposition: 'attachment'` (the store port already carries it; R2 signs `response-content-disposition`) | `reviewer-reads.integration.test.ts` "every link is signed as a download (attachment)" |
| 4 "never undone" without a delete guard | 0104 adds `trades_no_delete`, `skills_no_delete` (row) and `trades_no_truncate`, `skills_no_truncate` (statement) over `supply.reference_reject_delete()` | `retirement.integration.test.ts` "the guard" (DELETE and TRUNCATE of retired and active rows refused, the row still there) |

Notes (accepted by the lead, no change):

- The gap between the status check of `GetCredentialEvidence` and the signing is accepted: the rule is "under review at read time"; a decision committed a moment later does not recall a link already issued (it lives at most 300 seconds).
- The queue's sort (`created_at`, `id` over a status filter) has no index; adequate at pilot volume.

### 8.1 Break-by-hand of the review round (each from the committed state, restored after)

| # | Break | Failed |
| --- | --- | --- |
| N1 | `retiredSkillIds` without `FOR SHARE` | both skill race tests |
| N2 | `retiredTradeIds` without `FOR SHARE` | the zone race test |
| N3 | evidence link signed without `attachment` | "every link is signed as a download (attachment)" |
| N4 | `skills_no_delete` trigger removed | "the guard" |
| N5 | the zone list ignores `held_retired_trades` | `service-zones.test.tsx` "names a retired trade the zone still holds" |
| N6 | the options route answers no held retired trade | `supply-reviewer-retirement` "a zone the company held before the retirement stays" |

### 8.2 Checks of the review round

Scoped runs at `--concurrency=2`; integration through `with-int-slot.sh` with 0104 and 0105 renamed to 0083 and 0084 for the run only (`main` now ends at 0082).

- Integration: the two Supply suites (17), the whole Supply package (158), api `supply-reviewer-retirement`, `supply-matrix`, `supply-reference-availability` (75): pass.
- `test`, `test:contract`, `test:architecture` for api (1236, 7), Supply (165, 19) and contractor-web (246): pass. Typecheck and lint of api, Supply, contractor-web and the e2e package: pass. `format:check`, `check-planning-docs` (184 files): pass. Database unit (403) and `db:validate` (84 migrations) with the local renumbering: pass.
- `contracts:validate` against the merge base `312e3bbe^2`: pass (270 operations, generated artefacts current). Against the local `origin/main` ref (`ddcca4ee`, which moved after the merge) it reports `OAS_BREAKING` for a 422 on `approvePolicyVersion` that `main` added and this branch does not yet have: not this change; it clears on the next merge of `main`.
- Not run: the browser project (`con-007-service-zones.spec.ts` gained a mocked state; the harness builds and serves every web app, a heavy step outside this round's limits); CI on the exact head runs it.

### 8.3 Batch fix (PR #518, `ARCH_DOMAIN_FOREIGN_SCHEMA_REFERENCE`)

The two Supply suites read audit rows through `readAuditEvents` of `@fixora/platform-audit/testing`; the queue's "writes nothing" check uses an application whose audit writer counts its calls. Break-by-hand N7: the queue read made to call the audit writer (errors swallowed, so only the counting writer sees it): the queue test failed at the zero-calls assertion (`expected 2 to be +0`); restored. No manifest port edge is added by FIX-SUP-007 or FIX-COM-004 Part 2, so the pinned edge list of `domain-cycle.test.ts` needs nothing from them.
