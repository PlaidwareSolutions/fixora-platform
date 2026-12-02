# FIX-DIAG-011 - Implementation Record

**Requirement:** `docs/requirements/wave-9/FIX-DIAG-011.md` (Diagnosis & AI: version registration and the AI rollout record; Wave 9, unnumbered row before sequence 14, P1; owner `diagnosis-ai`; added by correction W9-C5, approved in founder round 27). Review tier **HIGH**: new permissions, a second-person rule, a governed value that decides what the AI analysis runs as, and a change to how the AI worker decides to send.
**Branch:** `worktree-agent-ab0642c147870a1b7`, from `main` at `c593cd67`. Migrations `0105` (Diagnosis) and `0106` (Customer & Identity); the lead renumbers both at merge if the train base moved (a file rename and the header line only).
**Decisions that bind (not reopened):** founder round 27 (2026-11-28), OD-W9-17: the owner personally approves each model version switch; a prompt or rule change needs a second staff member, different from the proposer; one version set live per environment (no market or percentage staging); evaluation evidence attached; a rollback is a new governed change. OD-W9-06 A (as corrected): only `platform_admin` holds AI permissions; the operations agent holds none. ADR-0016: a provider change is a founder decision with its own ADR, never a rollout. Constitution section 11: no rollout removes human review or the deterministic safety rules; no vendor is named outside the adapter (rule 6). Precedents mirrored: FIX-ID-009 (the staff role change proposal and approval, migration `0103`) and the policy version approval (second person, power action).

## 1. Check before building

Walked against `main` at `c593cd67`.

### 1.1 Facts verified in code

| Fact | Where | Consequence |
| --- | --- | --- |
| `model_versions`, `prompt_versions`, `rule_versions` exist with unique keys (`provider_key, model_key, version_label`; `prompt_key, version_number`; `rule_key, version_number`) and a checksum on prompt and rule | `platform/database/migrations/0021_diagnosis-foundation.sql` | Registration is idempotent on these keys (D-1); no schema change to them |
| The only writer of versions is `registerReviewedVersions` over an empty `REVIEWED_VERSIONS`, unaudited (amendment A-2 open) | `domains/diagnosis-ai/src/application/commands/versions.ts` | Staff commands are new and audited; the seed stays for tests (D-1) |
| The real adapter takes the three version ids from `DIAGNOSIS_AI_*_VERSION_ID`, required at start-up with `anthropic`, sealed at activation | `apps/ai-worker/src/analysis/real-provider/config.ts`, `.env.example`, `deploy/railway/README.md` | Authority moves to the record (D-17); an ADR-0016 note is proposed (D-16) |
| The adapter fixes one provider key, one model and one prompt in code | `apps/ai-worker/src/analysis/real-provider/{anthropic,index,prompt}.ts` | The worker accepts a rollout only when it names exactly these (D-17) |
| No vendor may be named in the Diagnosis domain or the worker outside `analysis/real-provider/` | `apps/ai-worker/src/analysis/no-vendor.test.ts` | The domain judges a provider change against the active set, not a named vendor (D-11) |
| Both Railway manifests ship `DIAGNOSIS_AI_PROVIDER=none` | `deploy/railway/{development,staging}.json`; `scripts/railway/manifest.test.mjs` | Nothing deployed sends today; the fail-closed default changes no running behaviour |
| The AI worker system actor `diagnosis.ai-worker` is registered | `@fixora/platform-events` system actor registry | `GetActiveAiRollout` asserts it; no registry version is needed |
| No owner role or owner-approval mechanism exists in Identity | `identity.roles` (homeowner, platform_admin, technician, contractor_admin, ops_agent) | A model switch cannot be approved as OD-W9-17 asks; refused (D-12, OD-DIAG-011-01) |
| No evaluation record exists (OD-W9-14; FIX-INT-004 later) | `docs/execution/wave-9/founder-decisions-needed.md` | Evidence is an opaque reference (D-9, OD-DIAG-011-02) |
| Staff power actions are pinned in `POWER_ACTIONS` | `apps/api/src/staff-routes.test.ts` | The list grows by five (D-15, OD-DIAG-011-03) |
| Every table needs a retention class | `platform/retention/src/registry.ts` and its table-coverage test | A deferred class `diagnosis-ai-rollout` (D-18) |

### 1.2 Mismatches between the requirement and the sources

| ID | Requirement | Sources | Handling |
| --- | --- | --- | --- |
| M-1 | "Every model version switch needs the owner's recorded approval" | No owner role, no owner approval record | Every model switch is refused, the first rollout of an environment included (D-12); OD-DIAG-011-01 asks the founder for the mechanism |
| M-2 | "Evaluation evidence attached" (OD-W9-17) | No evaluation record (OD-W9-14) | Required opaque reference, recorded and not resolved (D-9); OD-DIAG-011-02 |
| M-3 | "A provider change is not a rollout" | The domain may not name a vendor (Constitution section 11 rule 6) | Judged against the active set's provider; the adapter refuses a rollout naming another provider (D-11) |
| M-4 | Routes `GET`/`POST /api/v1/manage/ai-rollouts` | Registration and decisions need their own operations | Eight operations under `/manage/ai-versions` and `/manage/ai-rollouts` (D-15) |
| M-5 | Migration "0105" | Identity rows are written only by Customer & Identity migrations (R11) | `0105` for the table, `0106` for the permissions, as FIX-OPS-002 (`0100`/`0101`) did |

## 2. Decisions

Each stays inside the delegated boundary (lead-adopted, the recommended option); the lead may overturn any of them. None sets a founder, legal or commercial value.

| ID | Decision | Adopted | Alternatives rejected |
| --- | --- | --- | --- |
| D-1 | Version registration | `RegisterModelVersion`, `RegisterPromptVersion`, `RegisterRuleVersion`: `INSERT ... ON CONFLICT DO NOTHING` on the `0021` keys; an identical repeat answers the stored record (`created: false`, HTTP 200) and writes no audit row; the same prompt or rule key and number with another checksum is `DIAGNOSIS_VERSION_RECORD_CONFLICT` (409). Audit `ai-version.{model,prompt,rule}.register` with the reason. Closes A-2 | Audit every repeat (noise, no change); refuse a repeat (breaks idempotency) |
| D-2 | The rollout record | Table `diagnosis.ai_rollouts` (`0105`, `INTERNAL`): environment, kind (`ROLLOUT`/`ROLLBACK`), the three version ids (foreign keys), base row, rollback target, evidence reference, status (`PROPOSED`, `ACTIVE`, `SUPERSEDED`, `DECLINED`), proposer, decider, instants, `version`. Never deleted | Versions as columns of a settings row (no history); a generic Operations manual action (FIX-OPS-003, not this domain's data) |
| D-3 | Rollback | A new `ROLLBACK` row naming a `SUPERSEDED` row and copying its versions and evidence; governed as any change (second person, refusals re-applied). The restored row stays `SUPERSEDED` | Reactivating the old row (rewrites history; OD-W9-17 says a new governed change) |
| D-4 | Vocabularies | `AI_ROLLOUT_ENVIRONMENTS`, `AI_ROLLOUT_KINDS`, `AI_ROLLOUT_STATUSES`, each equal to a named CHECK (tested) | Free text |
| D-5 | One live set | Partial unique indexes: one `ACTIVE` and one `PROPOSED` row per environment; a second proposal is `DIAGNOSIS_AI_ROLLOUT_ALREADY_PROPOSED`. No market or percentage | Market or percentage staging (OD-W9-17 says no) |
| D-6 | Environment | The composition passes `APP_ENV` (`development`, `staging`, `production`) to `createDiagnosisApplication`; every rollout read and write uses it; absent, the rollout operations throw (a composition error), every other operation is unchanged | A body field (staff could write another environment's record) |
| D-7 | Concurrency | A proposal names `expected_active_rollout_id` (`null` when none); another is `DIAGNOSIS_AI_ROLLOUT_STALE`. An approval or decline names `expected_version` (`VERSION_CONFLICT` with `current_version`); the approval locks the active row and refuses when it is no longer the proposal's base (`STALE`), then supersedes it and activates the proposal in one transaction | Last writer wins |
| D-8 | Second person | The approver is never the proposer: command (`DIAGNOSIS_AI_ROLLOUT_SECOND_PERSON_REQUIRED`) and CHECK `ai_rollouts_second_person_check`. Anyone holding `ai-rollout.decide` may decline, the proposer included (a withdrawal) | A separate withdraw command (one more route for the same effect) |
| D-9 | Evidence | `evidence_reference` required on a rollout: an opaque token (`^[A-Za-z0-9][A-Za-z0-9._:/#-]{0,199}$`, no spaces, so no free text), stored, shown to the approver, never resolved. A rollback copies its target's | Fail closed with no evidence mechanism (no prompt or rule change could ever be recorded); a free-text field (personal data risk) |
| D-10 | Refusal order | Proposal and approval both apply, in order: provider change, no change (`DIAGNOSIS_AI_ROLLOUT_NO_CHANGE`), model switch. What passes is a prompt or rule change. Applied again at approval so a proposal never outlives a rule | Checking at proposal only |
| D-11 | Provider change | A model of another provider than the active set's is `DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT` (422) at registration and in a rollout. The domain names no vendor (the no-vendor scan); with no active set the first rollout is refused as a model switch anyway (D-12), and the adapter accepts only a rollout naming its own provider and model (D-17) | A vendor constant in the domain (breaks Constitution section 11 rule 6; first built that way, caught by `no-vendor.test.ts`) |
| D-12 | Model switch | Refused with `DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED` (409), including the first rollout of an environment (it sets a model). The trigger repeats it (`ai_rollouts_model_switch_owner_approval`). Consequence: no rollout can be activated through the API until the founder decides OD-DIAG-011-01, and the real provider sends nothing | Treating `platform_admin` as the owner (invents an approval the founder kept); letting the first rollout through (it is a switch from nothing) |
| D-13 | Permissions | `ai-version.register`, `ai-rollout.read`, `ai-rollout.propose`, `ai-rollout.decide`; no resource type; `platform_admin` only (`0106`, owner Customer & Identity, R11, R12). `ops_agent` holds none: the seeds suite's forbidden list and prefixes name them | Granting `ops_agent` read (OD-W9-06 A says no AI permission) |
| D-14 | Audit and data | One audit row per change with the reason (`ai-rollout.propose`, `.approve` with `before.active_rollout_id`, `.decline`); reads write none. Responses carry ids, keys, checksums, the evidence reference and instants: never a reason or content | Audit on reads (no personal data is read) |
| D-15 | Routes and power actions | `POST /manage/ai-versions/{models,prompts,rules}`, `GET /manage/ai-versions`, `GET`/`POST /manage/ai-rollouts`, `POST /manage/ai-rollouts/{id}/approve`, `POST .../decline`; all staff routes (two factors, staff session age); the three registrations, the proposal and the approval are power actions (a sign-in within 15 minutes), as `approvePolicyVersion` and `createMessageTemplateVersion`; the decline activates nothing and is not | Only the approval a power action (a registration and a proposal are the first half of the same governed change, OD-W8-24 A) |
| D-16 | ADR-0016 | A dated note on ADR-0016, **accepted as written in founder round 34** (2026-12-01): version authority moves from sealed worker variables to the record; provider, model and key unchanged; model switches wait for OD-DIAG-011-01. Flagged for the owner | No note (the requirement says the move is ADR-level); a new ADR (the decision is the founder's, the note is enough to put it in front of them) |
| D-17 | The AI worker | `DIAGNOSIS_AI_PROVIDER=none` stays the switch-off. With the real provider, the orchestrator reads the active rollout just before each send (never cached). It sends nothing, records `PROVIDER_ERROR` (a person reviews) and counts `ai_sends_blocked{reason="rollout"}` when no rollout is active, it cannot be read, or it names another provider or model, or a prompt whose checksum is not the SHA-256 of the prompt the adapter sends. The adapter refuses a request without versions. Held and refused cases never reach the read. The rule version is recorded, not compared (the deterministic rules run in Trust & Risk before analysis). `DIAGNOSIS_AI_*_VERSION_ID` are read only by the controlled run (FIX-VS-002) | Keep the variables as a fallback (two authorities); cache the rollout (a decline or rollback would lag) |
| D-18 | Table guard and retention | Trigger `diagnosis.ai_rollouts_guard()`: no delete or truncate (`ai_rollouts_no_delete`), born `PROPOSED` at version 1 (`ai_rollouts_born_proposed`), fixed identity columns (`ai_rollouts_identity_fixed`), only `PROPOSED` to `ACTIVE`/`DECLINED` and `ACTIVE` to `SUPERSEDED` with version + 1 (`ai_rollouts_transition`), the base still current at activation (`ai_rollouts_stale_base`), no model switch (D-12). Retention class `diagnosis-ai-rollout`, deferred behind G-DIAG-RET-1 (no period invented) | Command-only checks |
| D-19 | Tests and the first active row | No command can create the first `ACTIVE` row (D-12), so the suites seed one with the triggers off for that statement only (`session_replication_role = replica`, superuser on the dedicated test database), exactly as an owner mechanism would record it | A test-only command (a back door) |
| D-20 | The grants at approval (review M-1) | `ApproveAiRollout` re-reads, in its transaction, the approver's `ai-rollout.decide` (share-locked, `DIAGNOSIS_AI_ROLLOUT_APPROVER_INELIGIBLE`, 409) and the proposer's `ai-rollout.propose` on an ACTIVE account (`DIAGNOSIS_AI_ROLLOUT_PROPOSER_INELIGIBLE`, 409), after the second-person check; either refusal rolls back, so the proposal stays `PROPOSED` for a decline (FIX-ID-009 m-2, m-A). The check is Customer & Identity's `application.staffGrants.lockActiveStaffGrant` (FIX-PLAT-010 D-16), bound in `apps/api/src/composition/diagnosis.ts` (`composeRolloutStaffGrants`) to Diagnosis's `AiRolloutStaffGrants` port; a composition that binds none cannot approve (a composition error) | Reading identity tables from Diagnosis (ADR-0012 R11); trusting the route's authorisation alone (a revocation between the proposal and the approval goes unseen) |

## 3. Acceptance criteria to tests

| Criterion | Test |
| --- | --- |
| Register commands, audited, idempotent on the `0021` keys (flow 1, A-2) | `domains/diagnosis-ai/src/application/commands/ai-rollout.integration.test.ts` "version registration" (idempotent, audited once; checksum conflict; reason required; list); `apps/api/src/diagnosis-ai-rollouts.integration.test.ts` "a registration is idempotent: 201, then 200 ..." |
| An audited rollout record per environment; rollback as a new record (flow 2) | domain suite "the rollout record": proposal and approval with audit rows; one proposal at a time; rollback restores a superseded set as a new governed row; environments are separate; history pages; AC-1 vocabularies equal the CHECKs; `schema.integration.test.ts` (the table) |
| The worker reads the active rollout; `none` is the switch-off; unreadable fails closed (flow 3) | `apps/ai-worker/src/analysis/orchestrator.part2.test.ts` (no rollout, unreadable, held case never reads); `real-provider/rollout.test.ts` (provider, model, prompt checksum, never cached, a failed read rejects); `real-provider/anthropic.test.ts` (no versions, nothing sent); `bootstrap.test.ts` (`versions: 'active-rollout'` composed); domain "the active rollout the AI worker reads" |
| Routes and contract (flow 4) | `apps/api/src/api.contract.test.ts` (operations, codes, statuses; "the AI version and rollout operations publish their governance refusals"); `staff-routes.test.ts`; route pins; `pnpm contracts:validate` |
| No rollout removes human review or the safety rules | No field or command does (code review); held and refused cases never read a rollout (`orchestrator.part2.test.ts`); spec amendment A-53 "Unchanged" |
| A provider change is not a rollout | domain "a set whose model is of another provider is refused", "a model version of another provider than the active set is refused"; API "a provider change is not a rollout"; `ai-rollout.test.ts` (classification) |
| Model switch needs the owner (refused) | domain "the first rollout ... is refused", "a model version switch is refused"; table guard "a model switch and a stale base are refused at activation"; API "the first rollout and a model version switch ..." |
| A second staff member approves a prompt or rule change | domain "a prompt change is proposed by one administrator and activated by another"; table guard "the proposer cannot activate their own row"; API "a prompt change: one administrator proposes, the same one cannot approve, another does" |
| `platform_admin` only; the operations agent holds no AI permission | API "the operations agent holds no AI permission: every route is 403 and writes nothing"; `diagnosis-matrix.integration.test.ts` (anonymous 401; owner, member, stranger and keyless staff 403 on all eight); `seeds.integration.test.ts` (forbidden keys and prefixes); `authorization-matrix.integration.test.ts`; `runtime.test.ts` (declarations equal `0024` and `0106`) |
| Stale version, stale base | domain "a proposal against an active set that is no longer active is stale", "an approval after the active set moved is stale"; API (stale base on proposal, `VERSION_CONFLICT` on approval) |
| Power actions | API "registration, proposal and approval need a sign-in within 15 minutes; a decline does not"; `staff-routes.test.ts` (`POWER_ACTIONS`) |

## 4. Open decisions and gaps

| ID | What | Placeholder (fail closed) |
| --- | --- | --- |
| **OD-DIAG-011-01 (decided, founder round 34: A)** | How the owner's approval of a model version switch is recorded (OD-W9-17). Decided 2026-12-01 as recommended: the approver cites the owner's recorded decision on the rollout; building it is H-2. Registered in `docs/execution/wave-9/founder-decisions-needed.md` section 7 with the recommended option: a second staff member's approval that must cite an owner decision record reference (an id under `docs/01-business/founder-decisions/`); not built | Every model switch is refused, the first rollout of each environment included: **nothing can become active until this is decided**, and the real provider sends nothing |
| **OD-DIAG-011-02 (new; owner, with OD-W9-14)** | What counts as the evaluation evidence and whether the record must resolve it | A required opaque reference, recorded and shown, not resolved; it holds **document or ticket ids only** (no free text, no personal data), as the runbook and the contract say |
| **OD-DIAG-011-03 (new; owner told)** | The power-action list grows by five (`registerModelVersion`, `registerPromptVersion`, `registerRuleVersion`, `proposeAiRollout`, `approveAiRollout`) under OD-W8-24 A | As built |
| **ADR-0016 note (accepted, founder round 34: A)** | The dated note on ADR-0016 (D-16) | Accepted 2026-12-01 (#558); the code fails closed until OD-DIAG-011-01 is built (H-2) |
| OD-W9-14 | Evaluation records | Not built here (FIX-INT-004) |

Hand-offs: **H-1 FIX-MGMT-007** builds the screen over the eight operations (the `ListAiRollouts` page carries the active row and `next_after`; the approve button needs a second administrator), and must show plainly: (a) **nothing can become active until OD-DIAG-011-01 is decided** (the first rollout of an environment is a model switch, refused with `DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED`); (b) **a prompt change needs a code deploy and an approval**, and between the two every case fails closed to a person (the worker refuses a rollout whose prompt checksum is not the deployed prompt's; `docs/runbooks/diagnosis-slice.md`, "The AI rollout record"); (c) the **evidence field takes a document or ticket id only**, never free text; (d) an approval can be refused because the approver or the proposer lost the grant (`..._APPROVER_INELIGIBLE`, `..._PROPOSER_INELIGIBLE`), and the proposal is then to be declined. **H-2** OD-DIAG-011-01 is decided (founder round 34, option A): a follow-up adds the owner-decision citation to the approval, and the model-switch refusal in `refuseUngovernedChange` and the trigger's `ai_rollouts_model_switch_owner_approval` change together. **H-3** FIX-INT-004 may replace the opaque reference with an evaluation record id (same column, same pattern). **H-4** the lead renumbers `0108`/`0109` at merge if needed and runs `node scripts/reconcile.mjs --sync` (the progress report is not edited on this branch).

## 5. Out of scope

The Management screen (FIX-MGMT-007); evaluation computation (FIX-INT-004); feature flags (`platform/feature-flags`, FIX-PLAT-010); any provider or model change; an owner role.

## 6. Implementation record

### 6.1 What was added

- **Migrations**: `0131_diagnosis-ai-rollouts.sql` (the table, five CHECKs, two partial unique indexes, the history index, the guard trigger and the truncate trigger, comments); `0132_identity-ai-rollout-permissions.sql` (four permissions, `platform_admin` links).
- **Domain** (`domains/diagnosis-ai`): `domain/value-objects/ai-rollout.ts`, `domain/aggregates/ai-rollout.ts`, eleven errors (`DIAGNOSIS_AI_ROLLOUT_ERRORS`), `infrastructure/repositories/ai-rollout-repository.ts`, `version-repository.ts` (`versionRegistrations` with `created`), `application/commands/ai-rollout-commands.ts`, `application/queries/ai-rollout-{queries,dto}.ts`, four permission declarations, the `environment` option; `versions.ts` comment (A-2 closed); manifest and specification amendment A-53.
- **API**: eight routes in `apps/api/src/routes/diagnosis.ts`; `environment` composed in `composition/diagnosis.ts` and the test support; `contracts/api/openapi.yaml` (eight operations, eleven schemas) and the regenerated `contracts/generated/api/*` and `packages/api-client/src/generated/*`.
- **AI worker**: `analysis/real-provider/rollout.ts` (the version source), `index.ts` (`createRealProviderRolloutSource`), `config.ts` (version ids no longer required at start-up; `controlledRunVersionsFrom`), `anthropic.ts` (versions per request), `orchestrator.ts` (read before each send, fail closed), `media/worker.ts` and `bootstrap.ts` (`'active-rollout'`).
- **Documents**: this plan; ADR-0016 dated note (PROPOSED); `docs/04-domains/03-diagnosis-ai.md` amendment A-53; `apps/ai-worker/.env.example`; `deploy/railway/README.md`; `platform/retention/README.md`; requirement status IN PROGRESS.
- **Pinned lists updated**: routes 306 to 314, staff routes 131 to 139, `POWER_ACTIONS` + 5, identity permission keys 180 to 184 and `platform_admin` links + 4, seeds forbidden keys and prefixes, authorization matrix, Diagnosis matrix 22 to 30 operations, Diagnosis permissions 7 to 11, retention registry and the worker bootstrap pin, `BUNDLED_MIGRATION_TABLES`/`FUNCTIONS`, the diagnosis schema table list.

### 6.2 Tests

- Unit: `ai-rollout.test.ts` (6), `real-provider/rollout.test.ts` (5), new cases in `anthropic.test.ts`, `config.test.ts`, `bootstrap.test.ts`, `orchestrator.part2.test.ts`, `composition/diagnosis.test.ts`, `runtime.test.ts`, `api.contract.test.ts`.
- PostgreSQL: `ai-rollout.integration.test.ts` (24), `schema.integration.test.ts`, `seeds.integration.test.ts`.
- API: `diagnosis-ai-rollouts.integration.test.ts` (6), `diagnosis-matrix.integration.test.ts` (eight new rows, every actor).

### 6.3 Break by hand (each rule broken in the working tree, the named test run, the file restored from a copy; no break committed)

| # | Rule broken | Failing test |
| --- | --- | --- |
| 1 | The approval does not refuse the proposer | "a prompt change is proposed by one administrator and activated by another" and "a rollback is a new governed record ..." (`DIAGNOSIS_WRITE_REJECTED` from the CHECK instead of `..._SECOND_PERSON_REQUIRED`) |
| 2 | The CHECK `ai_rollouts_second_person_check` made `OR true` | "the proposer cannot activate their own row" |
| 3 | The command lets a model switch through | "the first rollout of an environment sets a model, and is refused", "a model version switch is refused" |
| 4 | The trigger's model-switch rule disabled | "a model switch and a stale base are refused at activation" |
| 5 | The approval does not check the base is still active | "an approval after the active set moved is stale, and activates nothing" |
| 6 | `classifyRolloutChange` never reports a provider change | `ai-rollout.test.ts` "a model of another provider than the active set ..." and "a set whose model is of another provider is refused" |
| 7 | The trigger accepts a row born `ACTIVE` | "a row is born a proposal, and is never deleted" |
| 8 | Registration accepts another provider than the active set's | "a model version of another provider than the active set is refused ..." |
| 9 | The orchestrator sends without a rollout | `orchestrator.part2.test.ts` "no rollout is active ..." and "the rollout cannot be read ..." |
| 10 | The adapter's source ignores the prompt checksum | `rollout.test.ts` "answers nothing (a person reviews) with no rollout, another provider, model or prompt" |
| 11 | `0106` links the four keys to `ops_agent` too | `seeds.integration.test.ts` (AC-06 and "FIX-ID-009 D-2, D-3") and API "the operations agent holds no AI permission" |
| 12 | `proposeAiRollout` not a power action | `staff-routes.test.ts` "exactly the founder power actions declare a recent sign-in" and `api.contract.test.ts` (published codes) |

### 6.4 Checks

Run in the worktree on 2026-12-01 (database `fixora_test_diag`, Redis db 14):

- `turbo lint typecheck` over `@fixora/domain-diagnosis-ai`, `api`, `ai-worker`, `domain-customer-identity`, `platform-database`, `platform-retention`, `worker`, `api-client`: 55 of 55 tasks pass. `turbo test` over the same: 47 of 47 tasks pass (diagnosis-ai 400, api 1403, ai-worker 200, customer-identity 217, platform-database 407, platform-retention 81 tests).
- Contract tests: `apps/api` 8 of 8; `platform/retention` 24 of 24.
- Integration: diagnosis-ai 19 files, 224 tests; ai-worker 8 files, 82 tests (2 skipped); api touched files (Diagnosis matrix, access, journey, held, safety, trade, the new rollout suite, authorization matrix, staff routes, identity authorization, staff grant, composition) 12 files, 121 tests; the full api integration suite 101 files, 939 tests (1 todo); customer-identity seeds 6 of 6; `platform/database` migrations gate, migrations and testing 29 of 29; retention 11 of 11; worker bootstrap pin 7 of 7.
- `pnpm run db:validate`, `pnpm test:architecture` (36 of 36), `pnpm workspace:validate`, `node --test scripts/railway/manifest.test.mjs` (288 of 288), `node scripts/engineering-control/check-planning-docs.mjs`, `pnpm format:check`: pass.
- `contracts:validate`: the document, the generated artefacts and the comparison with the base `c593cd67` pass (314 operations); against the moving `origin/main` it reports the Operations manual-action operations that reached `main` after the base as removed, which the catch-up merge resolves.
- `node --test scripts/*.test.mjs`: 302 of 303; the one failure is the progress report's `in_progress` list, which now includes FIX-DIAG-011 (the status line this branch sets); the lead runs `reconcile.mjs --sync` (H-4).

## 7. Review record (tier HIGH)

Lead review on 2026-12-01: no blockers, 2 majors, 6 minors. All are addressed on this branch.

- **M-1 (grants at approval; FIX-ID-009 m-2/m-A).** The local branch of the reviewed FIX-PLAT-010 is merged in (`worktree-agent-a5126ca0bd2e83d77`). Its migrations keep 0106/0107, and this requirement's migrations become `0108_diagnosis-ai-rollouts.sql` and `0109_identity-ai-rollout-permissions.sql`; the lead renumbers finally at merge. `approveAiRollout` now calls a Diagnosis-side port, `AiRolloutStaffGrants`, which `apps/api` binds to `customerIdentity.application.staffGrants.lockActiveStaffGrant` (`composeRolloutStaffGrants`). Inside the approval's transaction the port share-locks and re-reads the approver's `ai-rollout.decide` grant, then checks that the proposer still holds `ai-rollout.propose` on an ACTIVE account. If either check fails, the approval is refused with `DIAGNOSIS_AI_ROLLOUT_APPROVER_INELIGIBLE` or `DIAGNOSIS_AI_ROLLOUT_PROPOSER_INELIGIBLE` (409, published), and the proposal stays PROPOSED so it can be declined. A composition that binds no port cannot approve at all (D-20).
- **M-2 (needs-owner).** The ADR-0016 dated note now states plainly that this pull request already implements the move, and that it fails closed. It also states that the owner merges the PR and that rejecting the note means reverting D-17.
- **Minor 1.** OD-DIAG-011-01..03 are registered in `docs/execution/wave-9/founder-decisions-needed.md` section 7. For 01 the recommended option is: approve a model switch through a second staff member's approval that cites an owner decision record id (`docs/01-business/founder-decisions/...`). It is registered only, not built.
- **Minors 2-4.** The H-1 hand-off to FIX-MGMT-007 and `docs/runbooks/diagnosis-slice.md` now record three points:
  - Nothing can become active until OD-DIAG-011-01 is decided, because the first rollout is a model switch.
  - A prompt change needs both a code deploy and an approval. Cases fail closed to a person in between (watch `ai_sends_blocked{reason="rollout"}`).
  - The evidence field holds document or ticket ids only. The OpenAPI description and the domain specification say so too.

### 7.1 Broken by hand (M-1)

| # | Rule broken | Failing test |
| - | ----------- | ------------ |
| 1 | The proposer's grant check removed from `approveAiRollout` | `ai-rollout.integration.test.ts` "review M-1: an approver or a proposer who lost the grant is refused ..." and API "review M-1: a proposer whose platform_admin was revoked ..." |
| 2 | The approver's grant check removed | `ai-rollout.integration.test.ts` "review M-1: an approver or a proposer who lost the grant is refused ..." |
| 3 | The port binds the proposer to `ai-rollout.decide` | `composition/diagnosis.test.ts` "binds the approver to ai-rollout.decide and the proposer to ai-rollout.propose ..." |

Each file was restored afterwards.

### 7.2 Checks after the review

Run on 2026-12-01 (database `fixora_test_diag`, Redis db 14):

- Lint, typecheck and unit tests: `turbo lint typecheck test` over the eight packages of 6.4 passes 64 of 64 tasks.
- Diagnosis-ai integration: 19 files, 226 tests pass.
- Full api integration suite: 103 files, 952 tests pass and 1 is todo, with one failure that comes from the environment:
  - The failing test is `vertical-slice` AC-12. The local database password is `postgres`, and the worker's start-up line from FIX-PLAT-010 holds `"flag_source":"postgresql"`.
  - CI's `DATABASE_URL` has no password, so CI does not hit it.
  - The merge also left `home-permissions` AC-13 without FIX-PLAT-010's three `feature-flag.*` keys; they are added here.
- Other integration suites, all passing:

  | Suite | Tests |
  | ----- | ----- |
  | Customer-identity seeds | 6 of 6 |
  | `platform/database` migrations gate, migrations and testing | 29 of 29 |
  | Retention | 11 of 11 |
  | Worker bootstrap pin | 7 of 7 |
  | ai-worker | 82 (2 skipped) |

- Root gates, all passing:
  - `pnpm run db:validate` (109 migrations, 0001..0109);
  - `pnpm test:architecture` (43 of 43);
  - `pnpm workspace:validate`;
  - `events:validate`;
  - `check-planning-docs`;
  - `pnpm format:check`;
  - `contracts:validate` against the merge base `a5a81d0e` (321 operations).
- `node --test scripts/*.test.mjs scripts/railway/manifest.test.mjs`: 591 of 592 pass. The one failure is the progress report's `in_progress` list (H-4), as before.

## At merge (2026-12-01)

The lead re-applied this requirement's three commits (745a8a2b, 0d645139, 39f9b52d) onto `main` at `96b080f3`, where FIX-PLAT-010 is merged (pull request #560); the local merge of the PLAT-010 branch (76d86a04) is not carried. The migrations are renamed `0114_diagnosis-ai-rollouts.sql` and `0115_identity-ai-rollout-permissions.sql` (file name, header line and the identity seed reference in `runtime.test.ts`; no SQL changed), after FIX-INT-001's `0113`. Conflicts kept both sides: the route pins and the power-action list (the flag and the AI rollout operations), and the retention contract's deferred-class chain (the Growth, risk and event-redelivery branches of `main` with this requirement's `diagnosis-ai-rollout` branch). The contract artefacts were regenerated.

The lead then merged `main` into this branch again, after FIX-GROW-002 (pull request #597), FIX-INT-003 (pull request #601) and FIX-INT-002 (whose migration is `0128`). The migrations are renamed again, to `0129_diagnosis-ai-rollouts.sql` and `0130_identity-ai-rollout-permissions.sql` (file name, header line and the identity seed reference in `runtime.test.ts`; no SQL changed). Conflicts kept both sides: the route and staff-route pins (the AI rollout and Intelligence and Ecosystem operations), the power-action list, the error-table imports of the API contract test, the identity permission and role-link pins, the operations agent's forbidden keys in the seed test (the AI keys with the Growth campaign keys), and the retention contract's deferred-class chain. The Wave 9 register keeps FIX-INT-002 as section 6; this requirement's open decisions move to section 7. The contract artefacts were regenerated.

**Renumbered at merge (2026-12-02).** FIX-INT-002 merged (pull request #618, the queue batch) with migration `0130`, and `0129` went to the contractor payout report permission. `main` was merged in once more and the migrations are renamed to `0131_diagnosis-ai-rollouts.sql` and `0132_identity-ai-rollout-permissions.sql` (file name, header line, the identity seed reference in `runtime.test.ts` and the ledger row; no SQL changed). The progress report took `main`'s side and this row was re-inserted.
