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
| C6 | Recorded default "closing an account is a deletion request" (`docs/01-business/founder-decisions/counsel-round-14.md` line 18; runbooks) | The counsel brief's "what Fixora does today" prose describes closure as erasing nothing and deletion as a separate request | **Ruled by the lead (fix round): the recorded founder and counsel decision wins over the lower-level descriptive prose (CLAUDE.md authority order). Closing an account IS a deletion request.** My first reading (closure is not a request) is reversed; see D5 and D7. |
| C7 | Retention class `identity-privacy-export`, window `{ days: 7 }` (founder round 15, OD-ID-006-02), operation `PRIVACY_EXPORT_RETENTION` marks `READY` requests 7 days past `ready_at` `EXPIRED`; a pass `runExportObjectCleanupPass` (actor `customer-identity.export-cleanup`) deletes the bundle and section objects through the store's confirmed `delete` and records `objects_deleted_at`. The class is registered **deferred** (the window recorded in its reason, the FIX-DIAG-008 precedent): nothing can exist before the owner-cued composition, and the worker's retention module may not reach a second domain's application entry (ARCH_ROUTE_SINGLE_APPLICATION), so activation is the registry change plus its binding together with the composition (runbook). The export is a derived copy, so it does not go through the ADR-0017 veto protocol | FD-14; round 15 |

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
| D5 | **Closing an account opens a deletion request** (origin `CLOSURE`, state `REQUESTED`) in the same transaction when the user has no open request, for the self-service and the privileged `CloseAccount` alike; audited (`identity.deletion_request.request`) and published (`ACCOUNT_DELETION_REQUESTED`). An explicit `RequestAccountDeletion` (origin `REQUEST`) stays, as a separate control for an account not yet closed; it does not close the account. Closure still erases nothing and opens nothing that becomes due while the delay is the placeholder | Request closes the account (terminal `CLOSED`, cancel would be moot) | The recorded default (C6); the two UI controls stay distinct |
| D6 | Permissions: **all three keys (`account.deletion.request`, `.cancel`, `.read`) are own-context** (FIX-ID-005 D3 pattern): the Authorizer allows them to the acting user on their own request in every account status, `CLOSED` and `SUSPENDED` included, because closure gives every closed holder a request they must see, cancel and, after cancelling, ask for again (**HIGH review finding 2: the cancel dead end removed**). They are linked to no role; request and cancel keep the R18 mark. `recentAuthentication` stays on `POST /me/deletion-request`; `allowUnregistered` is false on all three routes (tested, including an erased principal). Cancelling does not reopen the account (`CLOSED` stays terminal; reopening is out of scope). See section 6a | Ordinary keys (a closed holder could never act) | Minimal security change the recorded semantics require |
| D7 | The workflow selects "an open `REQUESTED` request, whose user is `CLOSED` and not erased, past the delay" and marks it `DUE` in the transaction that appends `USER_DELETION_DUE`. With closure opening a request, every closed account has one, so this implements the recorded default exactly. The delay stays `unresolved('OD-0011-2')`: with no fixture rule (production composition) nothing is selected, published or deleted. The fixture rule stays test-only and unchanged | Keep a closed-only predicate | A request is the trigger; no value invented |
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
3. **OD-ID-006-03 (narrowed by the lead's ruling).** (a) is answered by counsel round 14 and removed. Still open: (b) how long the cancellable grace period before a request is due is, and whether it is a policy value. Built meanwhile: no delay value exists, nothing is due. (c) is built (own-context cancel for a closed holder).
4. **OD-HOME-007-01.** Rule for a household that keeps other members (section 4).
5. Not questions, recorded: OD-0011-2 answered; OD-W2-07 approach approved; OD-W2-11 decided (ADR-0017); counsel's concrete value lists still outstanding and nothing here depends on one.

## 6a. Authorizer diff (fix round)

`OWN_CONTEXT_PERMISSION_KEYS` (declarations marked `ownContext`) grows from `account.register`, `account.read` to also `account.deletion.request`, `.cancel` and `.read`. Effect: those two keys are allowed to the acting user on no resource or on `user:<own id>`, in every account status; the pipeline still refuses an unregistered actor on these routes (they do not declare `allowUnregistered`; tested). **A `CLOSED` account therefore holds exactly five keys: `account.register`, `account.read`, `account.deletion.read`, `account.deletion.cancel`, `account.deletion.request` (the last added by HIGH review finding 2).** `account.deletion.read` is justified because the closed-state screen must show the request closure opened; cancel because the request must be cancellable by its holder. Every other key (consents, households, properties, close) is still denied to `CLOSED` (tested over the API). The two keys act only on the acting user's own request: the routes take no id and the repository reads by the acting user's id (AC-08).

## 6b. HIGH review notes recorded (fix round 2)

- Finding 1: `ACCOUNT_DELETION_REQUESTED` carries `origin` (`REQUEST` or `CLOSURE`) so consumers (Part B's Trust & Risk consumer included) can tell a self-request from a closure; v1 amended in place (branch-local).
- Finding 2: see D6.
- Notes 5 and 6: an explicit request on an ACTIVE account proceeds to due only after the account is closed (confirmed design, D5); the consent history is unpaginated (a future item, the ledger is small per user).
- **Privileged closure** (`closeUserAccount`, staff) opens a request too, applied per the recorded counsel default (round 14: closing an account is a deletion request). A confirmation item is queued for the next counsel round: does the default cover a closure a staff member performs for another person (origin `CLOSURE`, actor named in the audit row)?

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

**Fix round (lead ruling):** closure opens a deletion request (migration column `origin`, `account-status.ts`), cancel and read became own-context keys (homeowner links 19), closed-state screen shows the pending request with cancel, tests and census updated.

**Deviations:** (1) identity specification amended by a dated amendment (the manifest validator pins the manifest to the specification); (2) `POST /me/close` gained the recent sign-in rule (a behaviour change of an existing route); (3) staff status view and request-age observability are not in Part A (Parts B and C).

## 10. Part B plan (Identity's ADR-0017 intent protocol; AC-07)

**Branch:** `req/FIX-ID-006-part-b`, stacked on Part A (`32fcf03d`). Review tier HIGH (it erases personal data). Nothing here is live: the due delay stays `unresolved('OD-0011-2')`, the veto window is read as decided policy data (`trust-risk.deletion-veto-window`, no value in code), and no production composition wires the Trust & Risk consumer or the hard-delete pass (runbook step, as FIX-DIAG-008 and FIX-HOME-007).

### Decisions

| ID | Decision | Basis |
| --- | --- | --- |
| B1 | Identity follows the FIX-HOME-007 pattern exactly: intent (tombstone in `identity.deletion_intents`) and outbox event, veto or clearance by Trust & Risk in its own schema, hard delete by a second pass that re-reads the intent under its row lock | ADR-0017 |
| B2 | The trigger is `USER_DELETION_DUE` (Part A's workflow, `DUE` request). New Identity consumer `customer-identity.deletion-due` records one intent per user (one open per user) linked to the user's `DUE` request, and publishes the new event `ACCOUNT_ERASURE_REQUESTED` (intent id, generation, user id, reason `ACCOUNT_DELETION`, requested-at; ids only) | ADR-0017 phase 1 |
| B3 | Trust & Risk gets a third request consumer `trust-risk.identity-deletion-requested` calling the existing `recordDeletionRequest` (source domain is the event producer). **The veto window is enforced there and in the sweep, unchanged**: no ACTIVE version means a retryable `RISK_INPUT_SOURCE_UNAVAILABLE`, nothing clears. It reads no Identity table (T3) | DIAG-008, HOME-007 |
| B4 | Identity consumers `customer-identity.deletion-cleared`, `.deletion-vetoed`, `.deletion-reopened` store Trust & Risk's decisions (decisions of another `source_domain`, or of another generation, are skipped; a re-open that overtook its veto throws the retryable `IDENTITY_ERASURE_OUT_OF_ORDER`) | HOME-007 |
| B5 | Request states follow the intent in the same transaction: veto moves the request `DUE` to `HELD`, a re-open `HELD` to `DUE`, the hard delete `DUE` or `HELD` to `COMPLETED`. The person sees `HELD` as due (Part A DTO) | requirement state machine, AC-07 |
| B6 | Hard-delete pass `runErasureHardDeletePass` (system actor `customer-identity.hard-delete`): per CLEARED intent past its window on the injected clock, own transaction, lock intent `FOR UPDATE`, re-read, call the existing `EraseUserPersonalData`, mark the intent `DELETED`, the request `COMPLETED`, audit; any failure rolls back and retains. The user row and its anonymous id stay (FD-14 statement 3), so the intent keeps its user link | ADR-0017 phase 3 |
| B7 | The old hold-port consumer `customer-identity.account-deleted` (check-then-act, ADR-0017 rejected it) is retired from the worker composition and its source deleted; the registry actor entry stays (append-only). `createCustomerIdentityWorker` keeps its `retentionHolds` option as accepted-and-ignored (documented) so no caller changes | ADR-0017 context |
| B8 | New system actors (registry v18, append-only): `customer-identity.deletion-due` (consumer), `customer-identity.deletion-reopened` (consumer), `customer-identity.hard-delete` (job), `trust-risk.identity-deletion-requested` (consumer). `ERASE_USER_SYSTEM_ACTOR_KEYS` becomes `['customer-identity.hard-delete']` | ADR-0012 R4 |
| B9 | Nothing wired in production beyond the Identity consumers (inert: nothing publishes `USER_DELETION_DUE`); Trust & Risk's consumer and the pass are composed by the owner-cued deployment change in the runbook | OD-0011-2 |

### Migration `0050_identity-deletion-intents.sql` (additive)

`identity.deletion_intents` (id, user_id FK, deletion_request_id FK, generation, state `REQUESTED|CLEARED|VETOED|DELETED`, requested_at, window_ends_at, decided_at, deleted_at, version, timestamps); one open intent per user (unique index); guard trigger (identity columns fixed, state moves as `home.waitlist_deletion_intents`, window/decision instants only on clearance or re-open, final once DELETED); delete and truncate refused.

### Event flow

1. Workflow (Identity, job `customer-identity.account-deletion-workflow`) publishes `USER_DELETION_DUE` and marks the request `DUE` (Part A).
2. Identity consumer `customer-identity.deletion-due` records the intent and publishes `ACCOUNT_ERASURE_REQUESTED` (outbox, same transaction).
3. Trust & Risk consumer `trust-risk.identity-deletion-requested` reads the decided veto window and the subject's holds in its own schema: held, a veto event; not held, a pending decision. The sweep `trust-risk.deletion-sweep` re-checks at the window end and publishes `TRUST_RISK_DELETION_CLEARED` or `_VETOED`, and `_REOPENED` when a hold was released.
4. Identity consumers apply the decision to the intent and the request.
5. `runErasureHardDeletePass` erases only a CLEARED intent past its window. **The veto window is enforced in Trust & Risk (step 3); Identity never computes it.**

### Test plan

Identity integration (intent record, idempotence, one per user, request moves, decision application incl. stale and out-of-order, hard delete erases and only then, rollback on a fault, database guard); T&R unit/architecture scan for the new consumer; worker end-to-end `identity-deletion.integration.test.ts` (fail closed with no window; clear then erase after the window; veto by a hold then nothing erased and request `HELD`; release then re-open then erase; hold read failing); registry, census and manifest tests; full battery on the final head.

### Part B completion

**Status:** Part B built; the requirement stays IN PROGRESS (Part C, the export, is not built). Review tier HIGH.

**Built:** migration `0050_identity-deletion-intents.sql`; `erasure-intent-repository.ts`, `erasure-operations.ts` (intent, decisions, `runErasureHardDeletePass`), `erasure-consumers.ts`, `erasure-events.ts`; request-state moves (`hold`, `release`, `complete`) in `deletion-request-repository.ts`; event `ACCOUNT_ERASURE_REQUESTED` (payload `intent_id`, `generation`, `user_id`, `trigger`, `requested_at`; the field is `trigger`, not `reason`, because the identity events contract test forbids a `reason` field name); error `IDENTITY_ERASURE_OUT_OF_ORDER`; registry v18 with four actors (`customer-identity.deletion-due`, `.deletion-reopened`, `.hard-delete`, `trust-risk.identity-deletion-requested`); Trust & Risk consumer `createIdentityDeletionRequestedConsumer`; the old hold-port consumer deleted (B7); `docs/runbooks/account-erasure.md`; identity and Trust & Risk amendments and manifests.

**Event flow:** workflow emits `USER_DELETION_DUE` (and marks the request `DUE`); `customer-identity.deletion-due` consumes it and emits `ACCOUNT_ERASURE_REQUESTED`; `trust-risk.identity-deletion-requested` consumes that (no Identity table read) and the sweep emits `TRUST_RISK_DELETION_CLEARED` / `_VETOED` / `_REOPENED`; `customer-identity.deletion-cleared|vetoed|reopened` apply them; the pass erases. The veto window is read and enforced only in Trust & Risk.

**Tests:** identity integration `erasure.integration.test.ts` (7), worker end-to-end `identity-deletion.integration.test.ts` (6: fail closed with no window, clear then erase, hold veto then release then erase, a veto event winning before the pass, failing hold read, another domain's decision), the rewritten workflow test in `consumers.integration.test.ts`, census updates. Battery result recorded in the hand-back.

### Part B review round

Security review: clean; the hold placed between the clearance and the erase is not noticed, which is the recorded FIX-DIAG-008 Q-1 tolerance (no action). HIGH review: ACCEPT WITH MINORS, one MAJOR (runbook switch-on ordering). Fixed: the runbook now orders the Trust & Risk consumer, sweep and an ACTIVE veto-window version before the delay goes live, names the stranded-intent symptom and a recovery note, and adds the head-of-line and watching notes; `eraseOne` is exercised directly on a VETOED intent (the lock-then-re-read guard) and on a request in an impossible state; `hold`, `release` and `complete` now throw (rolling the transaction back) when the request is not in the expected state; the out-of-order CLEARED branch is commented as a Trust & Risk producer-bug case that retries to an operator failure on purpose; the bootstrap comment and the `retentionHolds` pass-through are cleaned up (the option stays accept-and-ignore); two worker tests no longer depend on each other; the database guard is tested for VETOED to CLEARED. Deferred: HIGH note 7, carrying `origin` on `ACCOUNT_ERASURE_REQUESTED` (no consumer needs it yet); deeper fault injection.

## 11. Part C plan (privacy export; AC-04 to AC-06)

**Branch:** `req/FIX-ID-006-part-c` off main (Parts A and B merged). Review tier HIGH. Values come from `docs/01-business/founder-decisions/founder-round-15.md` (PR #325): format ONE zip of per-domain JSON files plus an index file (machine-readable, lossless), generated asynchronously, 24-hour target, 30-day outer deadline (OD-W2-08); other members' data never included, only the household references the requester already sees (household ids and roles; Identity holds no display name); export file kept 7 days (OD-ID-006-02); the 14-day deletion delay (OD-ID-006-03 (b)) is recorded and **not wired**: the workflow delay stays `unresolved('OD-0011-2')`.

### Decisions

| ID | Decision | Basis |
| --- | --- | --- |
| C1 | `RequestDataExport` records `identity.export_requests` (`REQUESTED`, `PREPARING`, `READY`, `FAILED`, `EXPIRED`; one open request per user, a repeat returns it) and publishes `PRIVACY_EXPORT_REQUESTED` (ids only) | requirement; D9 |
| C2 | Fan-out: Home Intelligence (`home-intelligence.privacy-export`) and Diagnosis (`diagnosis-ai.privacy-export`) consume it, build their section from their own tables and write it as a private object `exports/privacy/<export-id>/<domain>.json` through a storage writer port the composition supplies. Identity builds its own section at assembly. The event carries no object key; the key layout is one shared function (`privacyExportKey`) | T1, T3; sensitive objects stay private |
| C3 | Completion is detected by Identity's job `PrivacyExportPreparation` (not by a section event): it `inspect`s the expected section objects; when all exist it reads them, builds the zip (stored, uncompressed, an index file listing each file and its byte size) and writes `exports/privacy/<export-id>/bundle.zip`, marks `READY` and publishes `PRIVACY_EXPORT_READY` (the hook for the notification of Wave 7; no notice is sent here) | one fewer event and table than a section event |
| C4 | **FAILED, never partial.** An export is `READY` only with every section present. A `PREPARING` request older than the job's `failAfterMs` setting with any section missing becomes `FAILED` and nothing is downloadable. The setting has no default in code (absent: nothing is failed by age); the 24-hour target and 30-day outer deadline are owner/ops data, not code literals | round 15; Constitution 33 |
| C5 | `IssueExportDownloadLink` signs a short-lived read of the bundle for the requester only, audited, recent sign-in required (plan D11). `GetPrivacyExportStatus` returns the latest request (state and times, never the key) | requirement; ADR-0014 |
| C6 | Permissions `data-export.request`, `.read`, `.download` are own-context keys like the deletion keys (a closed account holder may still ask for a copy of their data); every route is acting-user only (no id), another user sees nothing (404). `IssueExportDownloadLink` is a POST that is deliberately not idempotent (a stored response would keep the bearer link 30 days) and so runs as a query-shaped operation in a transaction of its own | HIGH review finding 2 precedent |
| C7 | Retention class `identity-privacy-export`, window `{ days: 7 }`, source round 15 OD-ID-006-02, operation `PRIVACY_EXPORT_RETENTION`: marks `READY` requests 7 days past `ready_at` `EXPIRED`; a pass `runExportObjectDeletionPass` (actor `customer-identity.export-cleanup`) deletes the bundle and the section objects through the store's confirmed `delete` and records `objects_deleted_at`. The export is a derived copy, so it does not go through the ADR-0017 veto protocol | FD-14; round 15 |
| C8 | Storage port: `ObjectBytesStore extends ObjectStore` with server-side `write` and `read` (R2 adapter through its own signed URLs, memory store in tests); additive, as `delete` was for FIX-DIAG-008. No ADR | platform |
| C9 | Fail closed when unconfigured: the Identity application accepts a `privacyExport` option (the store); absent, `RequestDataExport` answers 503 `IDENTITY_EXPORT_UNAVAILABLE` and writes nothing. Production compositions pass none until the owner-cued deployment change (runbook) | OD activation order |
| C10 | The export contains, per domain, the requester's own records only. Identity section: user id, account status and times, consents and terms history, **the requester's own profile fields, communication preferences and provider identity references (provider and subject)** (added by the HIGH review: unambiguously the subject's own data), own household references (household id and role), own deletion and export request states. Home: own waitlist entries. Diagnosis: own cases (id, property id, status, times) and their media list (asset id, type, size, state), no media bytes or links. **Reading recorded explicitly (HIGH review ruling, owner confirmation queued for the next round):** property and household records are household-shared objects, not the requester's own records, so under founder round 15's household rule they are EXCLUDED; the export carries only the household references (id, role) the requester already sees. The screen says so | round 15; requirement placeholder |
| C11 | Not built: the notification (Wave 7 Engagement consumes `PRIVACY_EXPORT_READY`); the e2e of the download (the e2e server composes no object store, so the screen shows the unavailable state there; the flow is proved at API and view level) | recorded deviation |

### Storage layout

`exports/privacy/<export-id>/identity.json`, `home-intelligence.json`, `diagnosis-ai.json`, `bundle.zip`; all private; bundle served only by a short-lived signed read after authorisation; never a public bucket.

### Test plan

Zip writer unit; storage memory and R2 write/read; identity integration (request, repeat, assembly with all sections, missing section then FAILED by age, expiry then object deletion, link issue only for READY and own, audit rows without content); worker end to end across the three domains through the consumer router; API routes (recent sign-in, own-only, unavailable when unconfigured); view tests; census (permissions 118, routes, events, registry v19 or on main's version).

### Part C completion

**Status:** Part C built; with Parts A and B all of FIX-ID-006 is implemented (status `IMPLEMENTED / AWAITING MERGE` on this branch; DONE only by the reconciliation after the merge).

**Built:** `platform/storage`: `ObjectBytesStore` (server-side `write` and `read`, R2 through its own signed links, memory in tests), `privacyExportKey`, `PrivacyExportStorage`; migration `0051_identity-export-requests.sql`; `zip-archive.ts` (stored zip, validated with `unzip -t` and Python's zipfile); `export-request-repository.ts`; `privacy-export.ts` (permissions, `RequestDataExport`, `IssueExportDownloadLink`), `privacy-export-preparation.ts` (Identity section, `PrivacyExportPreparation`, retention operation, cleanup pass); Home and Diagnosis `privacy-export-section.ts` consumers; routes `GET|POST /me/data-export` and `POST /me/data-export/download-link` with OpenAPI and client; events `PRIVACY_EXPORT_REQUESTED` and `PRIVACY_EXPORT_READY`; registry v19 (four actors); errors `IDENTITY_EXPORT_UNAVAILABLE` and `IDENTITY_EXPORT_NOT_FOUND`; the export section of `/account/privacy`; identity and worker runbook; retention class registered deferred.

**Deviations (recorded):** (1) the e2e of the download is not added: the e2e server composes no export storage, so the screen would show the unavailable state; the flow is proved at API, view and three-domain integration level; (2) the manifests of Home and Diagnosis do not list `PRIVACY_EXPORT_REQUESTED` under `consumes` because the manifest validator pins that list to specification text those domains' specifications do not carry; their amendment is queued with the lead; (3) the retention class is deferred, not active (C7); (4) the failure cutoff is a job setting without a code default (C4); (5) no notification is sent (C11).

### Part C review rounds

**Security round (two Medium findings, fixed).** (1) Erasure dominates export, in three layers each with a test that fails if its guard is deleted: `prepareOne` fails an erased user's request, deletes its objects and publishes nothing; `EraseUserPersonalData` marks every open export request FAILED in the erase transaction; the cleanup pass also selects the requests of erased users in any state (READY included), the migration guard permitting `objects_deleted_at` for them. (2) `downloadLinkSeconds` and `failAfterMs` are required fields of the `privacyExport` option (a `TypeError` at composition without them, never a store-cap fallback) and the link lifetime has a code ceiling of 600 seconds (300 recommended).

**HIGH round (one MAJOR for completeness, one for orphans, minors, notes).** Orphans: the cleanup pass re-sweeps a request for 30 days (the consumer redelivery horizon) after its objects were deleted; the R2 lifecycle rule on `exports/privacy/` is an owner/deploy backstop in the runbook; a test writes a section after the cleanup and asserts the re-sweep removes it. Completeness: C10 above. FAILED-by-age: the job's catch fails an overdue request in a transaction of its own, a section that vanishes between the check and the read falls through to the age check, both tested with a store that always throws and a store whose `read` is empty. IO under the row lock is bounded by `runBoundMs` and the statement timeout (job comment). `readyWindowMs` is a required option and download refuses a READY row past it. Migration 0051 freezes `ready_at`, `bundle_bytes`, `failed_at` and `expired_at` once set. `bundle_bytes` is the size of the stored object (`PrivacyExportStorage.size`). The download guard is written as two explicit refusals. The runbook carries the staging proof checklist. A committed known-bytes fixture pins the zip bytes (accepted by `unzip -t` and Python's zipfile). The two spec amendments carry the reviewer's pattern and the manifests list the consumed event.

## Activation on Development and Staging (2026-11-22, owner cue)

**Why now:** the FIX-VS-002 Staging journey (acceptance criterion AC-05) requests a privacy export, and no deployable composed one (`RequestDataExport` answered 503 as C9 intends). The owner gave the cue on 2026-11-22.

| ID | Decision | Source |
| --- | --- | --- |
| A-1 | One shared section `privacy_export` (`platform/storage/src/privacy-export-config.ts`, beside the export storage port): fail-after, ready window, download-link seconds, storage timeout; all four or none | C9 (fail closed when unconfigured); the runtime requires each value and has no default |
| A-2 | The worker adds `privacy_export_job` (interval and run bound, engineering values) and composes the optional storage section; the export runs only when storage, settings and cadence are all present, refused by key otherwise | Runbook "Switching it on" |
| A-3 | The cleanup pass is scheduled with the assembly job (`privacy-export-cleanup`): ONE pass per run, bounded by the run bound, because the pass counts its 30-day re-visits as deleted and a repeat-until-empty loop would not end (independent review, MAJOR 1). The domain query now lists never-cleaned requests first, so re-visits cannot starve a new request | Runbook "the cleanup pass is part of activation"; review of 2026-11-22 |
| A-4 | The worker carries its own sealed R2 pair; a Railway reference to the API's sealed pair does not resolve (tried on Development, value never read). The pair is bucket-wide, so the worker can now reach the diagnosis media of that bucket too: accepted for Development and Staging, to be narrowed before Production (runbook) | Deployment Manifest: sealed values are owner-set |
| A-5 | Values in both manifests: 30 days, 7 days (founder round 15), 300 seconds, 10 seconds, 60-second interval with a 30-second bound | Founder round 15; engineering values |
| A-6 | NOT in this change: the retention class flip (ten pinned tests and the operation's batch-limit contract need their own review) and the R2 lifecycle backstop (the bucket tooling refuses lifecycle rules today). Recorded in the runbook as still to come | Scope |

**Tests added:** the section grammar (all, none, each partial, bounds); the job cadence grammar; the cleanup job over a stand-in pass (one pass per run with the registered actor and a signal, partial on retained requests, interrupted, failed with the error code only); both bootstraps over a refusing database (the whole set creates a store and reaches the migration gate; every whole part missing is refused before anything opens, naming a key of each missing part; a half-set group is refused by its own missing keys); the worker's full start against PostgreSQL and Redis (`bootstrap.integration.test.ts`: with the whole set both section consumers and both export jobs are composed and each job runs once; with none set neither appears); and the domain pass against PostgreSQL (`privacy-export.integration.test.ts`: a batch smaller than the number of re-visited requests still cleans a new request first). The existing `privacy-export.integration.test.ts` (worker) and `identity-export.integration.test.ts` (API) prove the flow itself over the same factory options.

**Independent review (HIGH and security, 2026-11-22): FIX ROUND REQUIRED, fixed here.** MAJOR 1: the cleanup job's loop never ended while a re-visited request existed, and the oldest-first query let re-visits fill a batch ahead of new requests (one pass per run; never-cleaned first; two tests). MAJOR 2: a stalled store could hold a run past its bound (the pass now receives a signal that fires at the run bound). Minors fixed: the runbook's status lines, the plain statement of the two exposures (bucket-wide worker pair; finished exports not deleted while the class is deferred), the failure log's error code, and proof of the composition on the real start.

## Activation of the retention class (2026-11-23)

The class `identity-privacy-export` is **active** from this change: window `{ days: 7 }`, source founder round 15 (OD-ID-006-02), operation `PRIVACY_EXPORT_RETENTION`, bound in `apps/worker/src/bootstrap.ts`. This supersedes every earlier line of this plan that calls the class deferred (C7, D12, the Part C record and its deviation 3). It follows the owner-cued composition of the export storage and jobs on Development and Staging (2026-11-22), which was the stated condition.

- **Also fixed:** the operation checks the retention contract's batch size before any statement (found by the worker's binding test once the class was bound), and `oldestOverdue` returns the time the oldest row became due, not its `ready_at` (the overdue gauge read 7 days too high).
- **Review (tier HIGH, one independent reviewer):** no Blocker, no Major. Minors fixed: the overdue time, the meaning of `deleted` for this class stated in the retention README, stale documentation. Recorded and not changed here: Supply's and Fulfillment's `oldestOverdue` return the anchor in the same way (gauge only; a follow-up).
- **Not in this change:** the storage lifecycle backstop (the bucket tooling refuses any lifecycle rule, FIX-DEP-005 D7).
- **Staging proof still to come:** the export of 2026-11-22 reads `EXPIRED` and its objects are gone after 2026-11-29.

