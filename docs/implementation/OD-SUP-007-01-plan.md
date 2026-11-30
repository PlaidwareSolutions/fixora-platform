# OD-SUP-007-01 - Phase 1 Plan and Implementation Record (the typed licence or policy detail in the reviewer's evidence read)

**Work item:** the decided follow-up of **OD-SUP-007-01** (founder round 31, `docs/01-business/founder-decisions/founder-round-31.md`, option A: "The typed licence or policy detail is shown beside the document, in the reviewer's read only, audited as the read is"). Register entry: `docs/execution/wave-8/founder-decisions-needed.md` section 6. Not a catalog row: no requirement file and no `**Status:**` to set. Review tier **HIGH** (a privacy rule of RESTRICTED data and a contract change).
**Branch / worktree:** `req/OD-SUP-007-01-reviewer-typed-detail`, `/Users/nawaz/projects/fixora-wt-sup00701`, from `origin/train/2-base` at `f06b3713`. Pushed by the lead; no pull request.
**Decision rule:** the owner removed the plan-approval gate. No founder, legal or commercial value is set. No new route, permission, migration, event, table or configuration key.

## 1. Facts from the code (base `f06b3713`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | **The typed detail is stored.** `supply.licenses (credential_id, license_number, issuing_authority, jurisdiction, trade_id)` and `supply.insurance_policies (credential_id, carrier_name, policy_number, effective_at)`, one row per credential of kind `LICENSE` or `INSURANCE`; kind `OTHER` has neither | `platform/database/migrations/0029_supply-foundation.sql` lines 302-339; `domain/value-objects/vocabulary.ts` line 38 | No migration; a kind that carries no field answers `null` for it |
| F2 | **Classification.** `license_number` and `policy_number` carry the column comment `RESTRICTED: never logged.` (0029 lines 321, 339). The Supply README classifies credential state, licence and policy numbers as RESTRICTED (`domains/marketplace-supply/README.md` line 61); specification section 18: "Credential, background and insurance data are restricted". So all five fields (number, issuing authority, jurisdiction, carrier, policy number) are RESTRICTED credential data; none is CONFIDENTIAL only | migration, README, `docs/04-domains/04-marketplace-supply.md` section 18 | All five are handled as RESTRICTED: response body only, never audit, log or event |
| F3 | **The read already loads them.** `loadCredential` returns `CredentialAggregate { credential, license, insurance, evidence }` (`loadDetails`) | `infrastructure/repositories/credential-repository.ts` lines 183-230, 307; `domain/aggregates/model.ts` lines 316-327, 388-393 | No repository change: the read maps fields it already holds |
| F4 | **The read is audited per call.** `getCredentialEvidence` writes one `credential-evidence.read` row (`after: { status, evidence_count }`) in the read's transaction, before any link is signed, on every call | `application/queries/reviewer-reads.ts` lines 104-145 | "Audited as the read is" is already true; the row gains only the names of the fields shown (D-3) |
| F5 | **Every other read uses the restricted DTO.** `toCredentialDto` (kind, code, status, `expires_at`, `decision_reason_code`, version) for `getCredentialStatus`, `listTechnicianCredentials`, `listContractorCredentials`, `getMyCredentialStatus`, the submit and record answers; the review queue builds the same fields by hand | `domain/aggregates/dto.ts` lines 54-65; `application/queries/supply-queries.ts` lines 306-365; `reviewer-reads.ts` lines 175-190 | Unchanged; the new fields live only in `CredentialEvidenceResponse` |
| F6 | **Logging.** The repository logs nothing; the observability redaction list (`platform/observability/src/normalize.ts` `REDACTED_KEYS`) covers credential-like keys only and states that callers keep RESTRICTED data out of logs. The API pipeline does not log response bodies | `normalize.ts` lines 7-20, 44-64; README line 55 | The repo's rule for RESTRICTED fields is "never handed to a logger" (column comment), proved by sink assertions; no redaction key is added (a platform-wide change outside this item) |
| F7 | **Contract.** `CredentialEvidenceReadResponse` (`credential`, `evidence`; `additionalProperties: false`); the API harness checks every answer against the operation's schema | `contracts/api/openapi.yaml` line 27561; `apps/api/src/test-support/identity-api.ts` line 1267 | One new required property `typed_detail`; regenerated through `pnpm contracts:generate` |
| F8 | **Route.** `GET /api/v1/manage/credentials/{credentialId}/evidence`, permission `credential.review.read`, staff route; the handler returns the domain answer as is | `apps/api/src/routes/supply.ts` lines 1071-1090 | No route change; the mapping is the domain's DTO |
| F9 | **Existing withholding tests.** Domain: `application.integration.test.ts` (licence: audit and log lines; insurance: the answer and log lines), `reviewer-reads.integration.test.ts` (the read's text regex). HTTP: `supply-routes.integration.test.ts` ("no document detail in any answer"), `supply-reviewer-retirement.integration.test.ts` (the read, its audit row, the refused administrator) | those files | Extended, not duplicated |

The facts agree with the task: the typed fields are stored, and the read is audited on every call. No stop condition applies.

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | Shape | `CredentialEvidenceResponse` gains a required `typed_detail` object with exactly five required, nullable fields: `license_number`, `issuing_authority`, `jurisdiction` (from `supply.licenses`), `carrier_name`, `policy_number` (from `supply.insurance_policies`). A field the kind does not carry is `null` (an `OTHER` credential: all five `null`). `credential` stays the restricted DTO unchanged | Adding the fields to `SupplyCredentialResponse` (shared by every other read: would leak into them); a `oneOf` per kind (more contract surface for the same facts); including `trade_id` or `effective_at` (not named by the decision; the decision names number, issuing authority, jurisdiction, carrier and policy number only) |
| D-2 | Where | Only `getCredentialEvidence`, under its existing state gate (`SUBMITTED` or `VERIFYING`) and its existing key `credential.review.read`. The queue (`listTechnicianActivationReview`) and every contractor and technician read are unchanged. **Lead ruling of 2026-11-29 (the owner may reopen it):** the owner's words are "shown beside the document", read fail closed: while the credential has no confirmed document (evidence count 0) all five fields are `null` and the audit row's `typed_detail_fields` is `[]` | Showing it in the queue (not decided; option A says "the reviewer's read only") |
| D-3 | Audit | The read's one audit row keeps `status` and `evidence_count` and gains `typed_detail_fields`: the names of the fields shown with a value (for a licence `["issuing_authority", "jurisdiction", "license_number"]`, for insurance `["carrier_name", "policy_number"]`, for `OTHER` `[]`), sorted. Never a value. Written before any link, as today | Leaving the row unchanged (the reveal of OD-W8-06 A is then not visible in the row); writing the values (forbidden: RESTRICTED) |
| D-4 | Logs | Nothing new is logged; the values exist only in the response body (`Cache-Control: no-store`, the API default). Tests prove no log line carries a value | A redaction key per field name in the platform logger (platform-wide change outside this item; not needed while nothing logs them) |

No Constitution section 31 trigger: a read in the owning domain gains fields it already owns (no ADR).

## 3. Tests

| What it proves | Test |
| --- | --- |
| (a) The reviewer's read returns each typed field for a licence and for an insurance credential; `null` for fields the kind does not carry | domain `reviewer-reads.integration.test.ts` "OD-SUP-007-01: the reviewer's read shows the typed licence detail ..." and "... the typed policy detail ..."; HTTP `supply-reviewer-retirement.integration.test.ts` "OD-SUP-007-01: a reviewer reads the typed licence and policy detail ..." (schema-checked answer) |
| (a') An `OTHER` credential answers five `null` fields | domain `reviewer-reads.integration.test.ts` first test (extended) |
| (b) Every other Supply read still withholds each field (no value, no field name) | domain `application.integration.test.ts`: the licence journey (`getCredentialStatus`, `listTechnicianCredentials`, `listContractorCredentials`, `getMyCredentialStatus`, the submit answer) and the insurance test (`recordInsurance` answer, `getCredentialStatus`, `listContractorCredentials`); `reviewer-reads.integration.test.ts` licence test: the review queue; HTTP `supply-routes.integration.test.ts` "no document detail in any answer" (submit, `getCredential`, `listTechnicianCredentials`); HTTP `supply-reviewer-retirement.integration.test.ts` OD-SUP-007-01 test (`getCredential` for both credentials, `listTechnicianCredentials`, `listContractorCredentials`, the technician's `getMyCredentialStatus`, the review queue, the reviewer's own `credential` view, and the 409 refusal of a decided licence); no outbox payload of either credential carries a value or field name (`application.integration.test.ts`) |
| No confirmed document: nothing typed is shown (lead ruling, D-2) | domain `reviewer-reads.integration.test.ts` "OD-SUP-007-01: with no confirmed document ..." (five nulls, `typed_detail_fields: []`, no value in the answer, audit rows or log lines) |
| (c) The audit row carries no typed value, only field names | domain and HTTP reviewer tests (`after_summary` equality and a whole-row text check) |
| Logs carry no typed value | domain and HTTP reviewer tests (sink records) |
| (d) A caller without the reviewer key is still refused, and the refusal carries no typed value | HTTP reviewer test (contractor administrator 403 `AUTH_FORBIDDEN`, no audit row added); the Supply matrix row `getCredentialEvidence` (unchanged) |

No pin list or matrix count changes: no route, operation, permission, table or actor is added.

## 4. Files

- `domains/marketplace-supply/src/application/queries/dto.ts` (type), `reviewer-reads.ts` (mapping, audit field names).
- `contracts/api/openapi.yaml`; regenerated `contracts/generated/api/*`, `packages/api-client/src/generated/*`.
- Tests named in section 3.
- Docs: `docs/implementation/FIX-SUP-007-plan.md` (D-5 dated note), `docs/04-domains/04-marketplace-supply.md` (dated amendment), `domains/marketplace-supply/README.md` (the withheld-fields statement), the register entry (built-on-branch line).

## 5. Open decisions and gaps

None new. Out of scope: the staff screen that shows the fields (FIX-OPSW-007's), `trade_id` and `effective_at` in the read (not decided).

## 6. Implementation record

- **Built as planned** (D-1 to D-4). `reviewer-reads.ts` maps the aggregate's `license` and `insurance` to `typed_detail` and records `typed_detail_fields` in the audit row; `dto.ts` gains `CredentialTypedDetail`; `CredentialEvidenceReadResponse` gains `typed_detail` in `contracts/api/openapi.yaml`, regenerated with `turbo run contracts:generate`. The route is unchanged (it returns the domain answer).
- **Existing assertions changed deliberately:** the evidence read's audit `after_summary` now carries `typed_detail_fields` (`[]` for an `OTHER` credential) in the domain and HTTP reviewer tests; the domain read's text check now applies to `credential` and `evidence` (the field names are expected in `typed_detail`). Fixture values in the licence and insurance withholding tests became distinct needles so a leak of any field is caught.
- **Pins:** none changed (no route, operation, permission, table, actor or port edge).
- **Docs:** FIX-SUP-007 plan D-5 and section 4 notes; Marketplace Supply and API & Contract specification amendments of 2026-11-29; Supply README data classification; the register entry's built-on-branch line. The Supply amendment bullet is headed "Section 18" so the manifest transcription test does not read it as a new query.
- **Review fix round (2026-11-29):** the no-document gate (D-2 lead ruling); outbox, reviewer `credential` view and 409 refusal needle checks; doc corrections.
- **Break by hand:** writing the typed values into the audit row fails the three reviewer tests; adding a typed field to `getCredentialStatus` fails both extended withholding tests in `application.integration.test.ts`. Both restored.
