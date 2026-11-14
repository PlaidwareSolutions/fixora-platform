# FIX-ID-006 - Implementation Plan (Phase 1; homeowner privacy controls and data export)

**Requirement:** `docs/requirements/wave-2/FIX-ID-006.md` (Wave 2, sequence 16 of 20, P0; owner `customer-identity`). Prompt: `docs/prompts/wave-2/FIX-ID-006_CLAUDE_PROMPT.md`. Review tier **HIGH** (privacy, deletion, export).
**Branch:** `req/FIX-ID-006-privacy-controls`, worktree `/Users/nawaz/projects/fixora-id006`, from `main` `9d36fa71` (104/227 DONE). Test database `fixora_test_id6`, Redis database 11. Next migration number 0049 (renumbered at merge if another lane takes it).
**Binding:** ADR-0011 ("Account closure", "Account deletion"), ADR-0014 (recent sign-in), ADR-0017 (two-phase deletion), FD-14 statements 1 to 3, counsel round 14 (approach and defaults approved, no value lists), Constitution sections 3, 5, 6, 11, 14, 20, 21, 23, 31, 33.

## 1. Check of the requirement against what is built

| # | Requirement says | What is built | Decision |
| --- | --- | --- | --- |
| C1 | Consent overview shows "state and history from `GetEffectiveConsent`" | `GetEffectiveConsent` returns the status of the five types only; `consentLedgerRepository.listConsents` returns the records but no query exposes them | A new read `GetConsentHistory` (route `GET /api/v1/me/consents/history`, permission `consent.read`, existing). The existing response is unchanged (D3). |
| C2 | "Closure requires recent sign-in (ADR-0014)" | `POST /me/close` declares no `recentAuthentication` | Add `recentAuthentication: true` to the route (D4). Behaviour change for the existing route; tests move with it. |
| C3 | `RequestAccountDeletion` "requires recent sign-in ... feeds the `AccountDeletionWorkflow`" | The workflow publishes `USER_DELETION_DUE` for `CLOSED`, not-erased users closed longer than a fixture delay; production composes no rule (placeholder `OD-0011-2`). `EraseUserPersonalData` erases only a `CLOSED` account. The authorizer denies every permission to a `CLOSED` account except the own-context keys `account.register` and `account.read` | See D5 to D7 (the request and the closure stay separate; due needs a closed account). |
| C4 | Identity's deletion consumer "asks the hold port, then erases" | ADR-0017 supersedes the hold-port order for all three domains (intent, veto window, hard delete); Diagnosis (FIX-DIAG-008) and Home (FIX-HOME-007) are built; Identity is not | Identity's intent protocol is its own part (Part B, D1). The existing hold-port consumer is unwired and fail-closed in production and is left unchanged in Part A. |
| C5 | Export: "events ... each domain's consumer builds its section ... private object under `exports/privacy/`" | No export machinery, no request tables, no `exports/privacy/` writer, no consumer in Home or Diagnosis, no `platform-retention` class for it | Part C (D1). Designed here, built after Part B. |
| C6 | Recorded default "closing an account is a deletion request" (round 14, runbooks) | The counsel brief (question 1, "What Fixora does today") records the implemented design as closure erasing nothing and deletion needing an explicit request (option A); the round-14 note and the two runbooks say "closing an account is a deletion request" | The two statements conflict. Nothing in the code makes closure a request, and no source gives the grace period. Built as implemented (closure is not a request); the conflict is queued as OD-ID-006-03 (section 6). |
| C7 | Requirement step 7 "mark closure of the FIX-HOME-005 part B note delivered with FIX-HOME-007" | Already true (FIX-HOME-007 merged) | Doc note only. |

## 2. Part split (D1)

The honest scope is three reviewable pieces, in this order, the FUL-002 / VS-001 precedent:

- **Part A (built in this pull request):** consent overview and history screens (existing grant and withdraw routes, new history read), closure with recent sign-in, `RequestAccountDeletion` / `CancelAccountDeletion` / `GetAccountDeletionStatus` (request record, routes, events, workflow selection predicate), the Account/Privacy screens, tests, contracts, requirement status `IN PROGRESS`.
- **Part B (next requirement lane):** Identity's ADR-0017 side: `identity.deletion_intents` tombstone, intent publisher on `USER_DELETION_DUE`, the Trust & Risk intent consumer for the Identity event, the decision consumers, the hard-delete pass that calls `EraseUserPersonalData`, retirement of the hold-port consumer, request states `HELD` / `COMPLETED`. Covers AC-07.
- **Part C (after B):** export (D9 to D14).

Part A touches three of Identity's four concerns (consents, closure, request) and the client; B and C are each as large as FIX-HOME-007. One HIGH review per part.

## 3. Decisions (adopted recommendations)

| ID | Decision | Alternatives | Rationale |
| --- | --- | --- | --- |
| D1 | Split A / B / C as above; the requirement stays IN PROGRESS until C ships | One PR | Reviewability; each part is independently safe (nothing live) |
| D2 | Request states in the table: `REQUESTED`, `CANCELLED`, `DUE`, `HELD`, `COMPLETED` (the requirement's proposed machine). Part A moves `REQUESTED -> CANCELLED`, `REQUESTED -> DUE`; `HELD` and `COMPLETED` are defined now (one migration) and moved by Part B | Add states later | An expand-only CHECK that already names them avoids a contract change in B |
| D3 | `GetConsentHistory` is a new read, not an extension of `GetEffectiveConsent` | Extend the existing DTO | Existing OpenAPI response and its consumers stay unchanged; additive route |
| D4 | `POST /me/close` declares `recentAuthentication: true`; `POST /me/deletion-request` too; cancel and the status read do not | Also cancel | ADR-0014 lists closure and deletion. Cancel only reduces harm and must stay possible for a person who cannot sign in again quickly |
| D5 | A deletion request does **not** close the account; closure does not create a request | Request closes the account atomically (`CLOSED` is terminal, so cancel would leave a dead account); closure creates the request (conflict C6) | Keeps `CloseAccount` AC-07 ("deletes nothing") and the terminal-state invariant; invents no rule |
| D6 | `RequestAccountDeletion` / `CancelAccountDeletion` / `GetAccountDeletionStatus` use new ordinary permissions `account.deletion.request`, `account.deletion.cancel`, `account.deletion.read` granted to `homeowner`; request and cancel carry the R18 recovery mark (a suspended account may still ask and cancel). A `CLOSED` account is denied by the authorizer, so its holder cannot cancel in the app (support path) | Make the keys own-context (a security-control change to the authorizer: reserved to the founder) | No authorizer change; the screen warns before closure. Queued as OD-ID-006-03 |
| D7 | The workflow selection predicate becomes "an open `REQUESTED` request, whose user is `CLOSED` and not erased, past the delay" and the workflow marks the request `DUE` in the same transaction that appends `USER_DELETION_DUE`. The delay stays the governed placeholder `unresolved('OD-0011-2')`: with no fixture rule (production composition) nothing is selected, nothing is published, nothing is deleted. The fixture rule remains test-only. The pre-existing "closed users with no request" fixture predicate is removed: nothing but a request makes a user due | Keep both predicates | A request is the only trigger (D5); no new value is invented |
| D8 | Duplicate request returns the earlier open one (200, same body); cancel of a non-`REQUESTED` request is refused `IDENTITY_DELETION_REQUEST_STATE_INVALID` (409); another user's request id is never addressable (the routes act on "my request" only, so there is no id to guess: AC-08 for deletion is by construction, and a test proves a second user sees `NONE`) | Request id in the path | No cross-user surface |
| D9 | (Part C) Export request, status and download-link are Identity operations; `RequestDataExport` fans out through one event `PRIVACY_EXPORT_REQUESTED`; Home and Diagnosis consume it and each publishes `PRIVACY_EXPORT_SECTION_READY` with the section stored as a private object `exports/privacy/<export-id>/<domain>.json` written by the domain through the storage port | Identity reading other schemas (forbidden, T1/T3) | Event fan-out, A-5 |
| D10 | (Part C) Placeholder export: identifiers and a media list only, every file marked "not for release"; the format value (machine-readable JSON archive vs PDF) is gated by OD-W2-08 and the build ships the JSON placeholder only | Wait for counsel | The request/status flow is real; the content is governed |
| D11 | (Part C) Request export and issue download link require recent sign-in (the requirement's "plan decision": yes, both) | Request only | A copy of all personal data is the most sensitive read the app offers |
| D12 | (Part C) Expiry through a `platform-retention` class `identity-privacy-export` registered `deferred` (like `diagnosis-raw-media`); the value (30 days proposal) is OD-ID-006-02 and no literal is active | Activate at 30 days | Founder value not decided |
| D13 | (Part C) An export missing any domain's section by its deadline is `FAILED` and visible to staff in the job-failure list, never partial | Deliver partial | Requirement failure flow |
| D14 | (Part C) Other household members' data is excluded; the export lists the user's own memberships by household id only | Include | Counsel decides inclusion; exclusion is the safe default |
| D15 | Part A adds no new deployable, no new vendor, no Redis, no flag. Production composition adds nothing live | | Constitution |
| D16 | Registry changes are append-only with the version bump; two events (`ACCOUNT_DELETION_REQUESTED`, `ACCOUNT_DELETION_CANCELLED`, payload ids and times only) are added in Part A | No events in A | The requirement lists them; later consumers (notices) need no schema change |
| D17 | Audit: every request and cancellation writes an audit row naming the actor by internal id, no content | | AC-09 |

## 4. Relation to OD-HOME-007-01 (household reference on account deletion)

The new register row is **not built here**. Finding: the data it needs already leaves Identity. `USER_CLOSED` carries `ended_memberships` (household ids) and `promotions`, and the household facts Home wants cleared (which households the user left, and which were left with no member) are derivable from it without an Identity read. Recommendation for the register row: Home consumes `USER_CLOSED` (or Identity adds a field to `USER_DELETION_DUE` in Part B) and clears the reference for households with no remaining member only; the rule for households that keep members is the founder's. It belongs to Home (and to B only if the payload route is chosen). Part A touches neither.

## 5. Acceptance criteria mapped (Part A)

| AC | Part | Proof |
| --- | --- | --- |
| AC-01 | A | Screen test (five consents, state, history; grant and withdraw independent); API integration test of history; e2e toggles |
| AC-02 | A | API pipeline test: stale session refused `AUTH_RECENT_SIGN_IN_REQUIRED` and nothing changed, for close and request; screen step-up state |
| AC-03 | A | Integration: request, cancel before due; workflow with no rule publishes nothing; with the fixture rule publishes only for a closed requester |
| AC-04, AC-05, AC-06 | C | Not in this part |
| AC-07 | B | Not in this part (request state `HELD` defined) |
| AC-08 | A (deletion), C (export) | Another user sees `NONE` and cannot cancel |
| AC-09 | A | Audit rows asserted, no content |
| AC-10 | A | Screen state tests and the accessibility checks of the homeowner app |
| AC-11 | A | Placeholder purpose text marked "not for release" in the screen and a source scan |

## 6. Founder-round questions queued

1. **OD-W2-08 (export, OPEN, counsel's value list not returned).** Which format (machine-readable archive with a media list, a human-readable PDF, or both), what contents beyond identifiers and a media list, which deadline, and whether other household members' data is excluded or marked. Until answered Part C ships the JSON placeholder, marked "not for release", behind no live composition.
2. **OD-ID-006-02.** How long a finished export file is kept (30 days is a proposal only).
3. **OD-ID-006-03 (new).** (a) Is closing an account itself a deletion request (the round-14 note and runbooks say so; the brief's implemented design says it is not)? (b) How long is the cancellable grace period before a request is due, and is it a policy value? (c) May a closed account's holder cancel (needs an own-context key: an authorizer change)? Built meanwhile: closure is not a request, no delay value exists, a closed holder cancels through support.
4. **OD-HOME-007-01.** Rule for a household that keeps other members (section 4).
5. Not questions, recorded: OD-0011-2 answered; OD-W2-07 approach approved; OD-W2-11 decided (ADR-0017); counsel's concrete value lists still outstanding and nothing here depends on one.

## 7. Files expected to change (Part A)

- `platform/database/migrations/0049_identity-deletion-requests.sql` (table, guard trigger, three permission rows, homeowner grants).
- `domains/customer-identity`: `domain/state-machines/deletion-request.ts`, `infrastructure/repositories/deletion-request-repository.ts`, `application/commands/account-deletion-request.ts`, `application/queries/consents.ts` (history) and `account-deletion.ts`, `account-deletion-workflow.ts` (predicate), `store.ts`, `contracts/*`, `manifest.yaml`, README, error codes.
- `apps/api`: routes in `routes/identity.ts`, close route step-up, bootstrap/contract counts.
- `contracts/api/openapi.yaml` and generated, `contracts/events/customer-identity/*`, registry, event-types, catalog.
- `apps/homeowner`: `app/account/privacy/*`, components and lib, routes list; `tests/e2e/ho-privacy.spec.ts`.
- Docs: Identity domain spec amendment A-5 text recorded in this plan (specifications not edited, per the prompt), runbook note, requirement status.

## 8. Shared files and risks

Shared with concurrent lanes: `contracts/events/registry.json`, `platform/events/src/actors.ts` (not touched in A), OpenAPI, route-count tests. Migration number renumbered at merge. Risk: the `USER_DELETION_DUE` consumer path (hold-port, unwired) is untouched; no production composition changes.

## 9. Completion (Part A)

**Status:** requirement IN PROGRESS (Part A built; B and C not built). Review tier HIGH; review chain and `/security-review` are the lead's.

**Built:** migration `0049_identity-deletion-requests.sql` (table, guard, delete/truncate refusal, three permissions granted to `homeowner`); repository, commands `RequestAccountDeletion` / `CancelAccountDeletion`, queries `GetAccountDeletionStatus` / `GetConsentHistory`; workflow predicate (D7); four routes (`GET /me/consents/history`, `GET|POST /me/deletion-request`, `POST /me/deletion-request/cancel`) and the recent sign-in declaration on `POST /me/close` and `POST /me/deletion-request`; two events (`ACCOUNT_DELETION_REQUESTED`, `ACCOUNT_DELETION_CANCELLED`); OpenAPI and generated client; identity spec amendment of 2026-11-12 (needed by the manifest validator), manifest; `/account/privacy` screen, Privacy nav link; e2e `ho-privacy.spec.ts`.

**Evidence (lane battery, db `fixora_test_id6`, Redis 11):** lint, typecheck, architecture, unit (`pnpm test`), build, bundles, contracts:validate, test:contract, events:validate, db:validate, recovery, planning, PostgreSQL 18 integration and e2e (232 passed) green. The first integration pass had three census failures (route count 162 to 166, homeowner permission links, the worker workflow fixture needing a request) and a format finding on `openapi.yaml`; all fixed in the next commit and re-run individually green (api matrix and bootstrap, worker consumers, format:check, contracts:validate). New tests: identity integration 7 (deletion requests, history, guard, workflow), API integration 4, homeowner view 7, e2e 1.

**AC status:** AC-01, AC-02, AC-03, AC-08 (deletion), AC-09, AC-10, AC-11 proved for Part A; AC-04 to AC-07 are Parts B and C.

**Deviations:** (1) identity specification amended by a dated amendment (the manifest validator pins the manifest to the specification); (2) `POST /me/close` gained the recent sign-in rule (a behaviour change of an existing route); (3) staff status view and request-age observability are not in Part A (Parts B and C).
