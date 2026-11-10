# FIX-DIAG-008 - Implementation Plan (Phase 1; Part D: raw-media retention and deletion)

**Requirement:** `docs/requirements/wave-2/FIX-DIAG-008.md`, cut from `docs/requirements/wave-2/FIX-DIAG-004.md` in this commit (new file, status READY; Part D text in the DIAG-004 file replaced by a pointer, AC-08 and AC-09 pointed at the new file's criteria).
**Branch:** `req/FIX-DIAG-008-retention-deletion`, worktree `/Users/nawaz/projects/fixora-diag8`, from `main` `b5a03490` (includes ADR-0017). Review tier HIGH.
**Binding:** ADR-0017 (two-phase tombstone, founder 2026-11-10); ADR-0011 (S6, P1, T3, E1, "Account deletion", "Retention expiry"); FD-14 statements 2, 5, 8 and F-6; Constitution (outbox, idempotent consumers, no cross-domain writes); FIX-DATA-007 (registry, D16 audit); FIX-DIAG-006 (row classes, lineage).
**Status of this document:** Phase 1 only. No code is written. Section 8 holds the questions the lead must rule on before Phase 2.

## 1. Understanding and scope

Facts read on `main` `b5a03490`:

- `diagnosis.media_assets` already has `retention_policy` (`DIAGNOSTIC_RAW_MEDIA` | `DIAGNOSTIC_DERIVED`) and `deletion_status` (`ACTIVE` | `DELETION_PENDING` | `DELETED`); FIX-DIAG-006 writes the classes: originals and the extracted audio are RAW, frames and processed photos are DERIVED. `source_asset_id` lineage exists. Case row has `user_id` and `status_changed_at`; there is no `closed_at` column. Highest migration on main is `0041`.
- `@fixora/platform-retention` has an active registry of technical classes only; its `RetentionOperation.expire(tx, ...)` deletes rows in one transaction and returns `{ deleted }`; the job writes the one audit record per batch (D16) and refuses a start on any registry or binding finding. `apps/worker/src/retention.ts` binds one operation per class.
- Diagnosis has a `RetentionHoldPort` (declared by FIX-DIAG-002, no caller; a static scan test `retention-hold-scan.test.ts` pins that nothing references it until this requirement). Under ADR-0017 Diagnosis does **not** ask Trust & Risk for holds at all: the hold check is Trust & Risk's own consumer. The port stays unused; the scan test is updated to say so.
- Trust & Risk holds are keyed by subject (`{ type: 'user', id }` in the adapter), with `GetRetentionHolds` as the existing read, and it has an established consumer pattern (`credential-expired-consumer`, `safety-escalated-consumer`) with architecture tests.
- `USER_DELETION_DUE` v1 (`user_id`, `effective_at`) and `CONSENT_WITHDRAWN` are registered; no Diagnosis consumer exists.
- The `ObjectStore` port of `@fixora/platform-storage` (FIX-DATA-004) offers `signUpload`, `signRead` and `inspect`. **It has no delete.**

Part D builds: the intent table and operations, the new events, the Trust & Risk veto consumer, the hard-delete pass, the retention registry class and its binding, the two Diagnosis consumers, an additive `delete` on the storage adapter, tests, docs and the requirement cut. It does **not** build property media or the account-deletion orchestration (FIX-HOME-005 B, FIX-ID-006), activate any policy version, or touch an environment.

## 2. Architecture shape (ADR-0017, exactly)

```
Diagnosis (retention op / USER_DELETION_DUE consumer)
   | one tx: intent row + asset -> DELETION_PENDING + outbox DIAGNOSIS_MEDIA_DELETION_REQUESTED
   v
Trust & Risk consumer  trust-risk.deletion-requested   (consumeOnce; own schema only)
   | reads holds (own tables) + decided window (own policy)
   | no ACTIVE window version -> records nothing, throws retryable (fail closed)
   | held -> veto row + outbox DELETION_VETOED
   | not held -> clearance row (window_ends_at) + outbox DELETION_CLEARANCE_RECORDED (cleared only after window; see 3.4)
   v
Diagnosis consumers of the two decisions  (consumeOnce) -> store decision on the intent row
   v
Diagnosis hard-delete pass (scheduled): intents with clearance, now >= window_ends_at, no veto
   -> R2 delete via adapter -> row DELETED + audit (D16) + outbox DIAGNOSIS_MEDIA_DELETED
```

Rules: no cross-domain table access (Diagnosis never reads a Trust & Risk table, T&R never reads Diagnosis tables: the intent event carries `user_id`, scope kind and counts only); all hops through the transactional outbox with idempotent consumers; ADR-0011 call depth untouched (no port added).

## 3. Design

### 3.1 Retention class and the registry

Add `diagnosis-raw-media` to `RETENTION_CLASSES`: window `{ years: 1 }`, source `FD-14 statement 5`, quoted words "deleted one year after the job closes" (checked against the decision record by the contract suite), owner `@fixora/domain-diagnosis-ai`, table `diagnosis.media_assets`, classification RESTRICTED, operation `DIAGNOSIS_RAW_MEDIA_RETENTION`. The one-year length is the registry's FD-14 data, read through `readRetentionCutoff`; no literal elsewhere. Binding line in `apps/worker/src/retention.ts`.

The operation `expire(tx, ...)` implements **phase 1 only**: for `DIAGNOSTIC_RAW_MEDIA` assets with `deletion_status = 'ACTIVE'` whose case is `CLOSED` with `status_changed_at < cutoff`, insert intents and mark `DELETION_PENDING` (skip locked, batched, idempotent), and append the intent events. It returns `{ deleted: <intents recorded> }`; the contract text and the D16 audit action wording are adjusted (see Q-2). It never touches R2 (the registry contract is a DB-transaction contract; R2 effects cannot live in it).

### 3.2 Migration `0045` (provisional; renumber at merge, 0044 is provisionally FIX-FUL-002 Part B's)

`diagnosis.deletion_intents`: `id`, `user_id`, `asset_id` (FK `media_assets`), `reason` (`RETENTION_EXPIRY` | `ACCOUNT_DELETION`), `requested_at`, `state` (`REQUESTED` | `CLEARED` | `VETOED` | `DELETED`), `window_ends_at` null, `decision_event_id` null, `decided_at` null, `deleted_at` null, `version`. Unique `(asset_id)` among non-final states (one open intent per asset; a re-opened one is a new generation, see 3.5); indexes for the pass and for the overdue gauge. A guard trigger keeps identity columns fixed and the states one-way except the documented VETOED to REQUESTED re-open. Expand-only. Trust & Risk gets its own migration file content in the same number or its own number (renumber at merge): `trust_risk.deletion_decisions` (`intent_id` unique per generation, `subject_user_id`, `decision` VETO | CLEARED, `decided_at`, `window_ends_at`, `policy_version_id`).

### 3.3 Trust & Risk consumer (additive, its own tests; FUL-002 precedent)

`trust-risk.deletion-requested` under `consumeOnce`, in one transaction in the T&R schema: (1) resolve the decided `trust-risk.deletion-veto-window` value through T&R's own policy read path (the `readDecidedPolicyValues` precedent named in ADR-0017 is not on `main`; see Q-4); no ACTIVE version, a placeholder (unresolved) value or an ambiguity throws a retryable stable code and writes nothing; (2) read the subject's active holds from its own tables; (3) write the decision row and append the decision event. The policy is declared with `definePolicy` (context schema, snapshot entry, both deployables' declared lists), structure only: the value comes from a policy version.

### 3.4 Veto window semantics (see Q-1 for the open edge)

The window is measured from the intent's `requested_at`: `window_ends_at = requested_at + window`. The consumer records a **veto** at once if held. If not held, the first answer is a *pending clearance* that is only final at `window_ends_at`: a T&R sweep (its own scheduled operation in `fixora-worker`) re-checks the hold at or after `window_ends_at` and only then publishes `CLEARED` (carrying `window_ends_at`). Diagnosis hard-deletes only on a received `CLEARED` whose `window_ends_at` has passed and with no veto recorded for the intent. A hold placed at any time before the sweep therefore wins; the pass re-reads its own recorded decision before acting.

### 3.5 Veto, release, re-open

A veto freezes the intent (`VETOED`). When the hold is released, a T&R operation that already owns release (FIX-RISK-002) is **not** modified; instead the T&R sweep periodically re-evaluates vetoed intents whose subject is no longer held and publishes `DELETION_REOPENED` (see Q-3 for whether a fresh window applies; recommended yes). Diagnosis consumes it and returns the intent to `REQUESTED` generation n+1.

### 3.6 Hard delete

`runHardDeletePass` (Diagnosis operation, system actor `diagnosis.hard-delete`, scheduled in the job host that holds R2 credentials, see Q-5): select `CLEARED` intents past `window_ends_at` with `FOR UPDATE SKIP LOCKED`, per intent: re-read state in its own transaction, call `ObjectStore.delete(key)` outside the DB transaction (idempotent: absent object = success), then in a transaction set the intent and asset `DELETED`, write one audit record per batch (FIX-DATA-007 D16 shape: action, class, count, no key or id) and append `DIAGNOSIS_MEDIA_DELETED`. A crash after the R2 delete and before the commit leaves `DELETION_PENDING`; the retry finds the object absent and completes. Never `DELETED` without confirmation (a 2xx or 404 from R2).

Also: the media row is **kept as a tombstone** (metadata only, no bytes) with `deletion_status = 'DELETED'` rather than removed, so audit lineage holds. Personal data rows on account deletion (intake answers, transcripts, human review notes, analysis outputs, free text) follow Q-6.

### 3.7 Consumers in Diagnosis

- `diagnosis.user-deletion-due` (`USER_DELETION_DUE`): in one transaction, intents for all the user's media assets (RAW and DERIVED, photos included) and a personal-data scope per Q-6; anonymised property facts (equipment, serial numbers, confirmed findings kept with the home record) are not touched. Duplicate delivery processed once (`consumeOnce` plus the unique open-intent index).
- `diagnosis.consent-withdrawn` (`CONSENT_WITHDRAWN`): per OD-DIAG-004-01's stated default, records the withdrawal effect as "block new use" only (what that means in Diagnosis: no new media processing or AI training use of that consent type); **no deletion intent**. Kept small; see Q-7.
- `diagnosis.deletion-decision` consumers (CLEARED, VETOED, REOPENED): store the decision on the intent.

### 3.8 Fail closed, explicitly (including OD-0011-2)

Every path that could delete requires a recorded `CLEARED` carrying a `window_ends_at` that exists only if T&R resolved an ACTIVE `trust-risk.deletion-veto-window` version. No version, a placeholder value, an unreadable hold, an unreadable decision or a failed R2 call all end in "retry, nothing deleted". **OD-0011-2 (erasure semantics with counsel) is still open: because no veto-window version is activated in any real environment until the owner activates one, no intent can reach hard delete in a real environment, and that is the fail-closed guarantee this plan relies on.** Phase 1 (intent recording, asset to `DELETION_PENDING`) can still occur in a real environment once the class is bound; see Q-8 for whether the registry binding itself should ship deferred.

### 3.9 Adapter

`ObjectStore.delete(key, context)` is added to `@fixora/platform-storage` (FIX-DATA-004) as an additive method with the same provider-call conventions, the same key-class checks, a fake in `testing.ts`, and a SigV4 DELETE in `r2.ts`. R2 stays private; no vendor SDK is added.

### 3.10 Events (all registered; `pii_classification`, `retention_class` set)

`DIAGNOSIS_MEDIA_DELETION_REQUESTED` (user_id, asset_id, reason, requested_at), `DIAGNOSIS_MEDIA_DELETED` (asset_id, deleted_at), `TRUST_RISK_DELETION_VETOED`, `TRUST_RISK_DELETION_CLEARED`, `TRUST_RISK_DELETION_REOPENED` (intent_id, decision, window_ends_at; no reason text). Names are provisional (Q-9) and follow the registry's naming; schemas and examples under `contracts/events/`, payload types in `@fixora/event-types`, `pnpm events:validate`.

## 4. Test plan

- **Unit:** window arithmetic through the registry (leap day, UTC); intent builders; hard-delete eligibility function (state, `window_ends_at`, veto); closed-code taxonomy.
- **Integration (real PostgreSQL, fake object store):** AC-01 class creates intents at one year and not before (test clock); AC-02 no deletion when held, when hold read fails, when no ACTIVE policy version, when the policy value is an unresolved placeholder; AC-03 hold placed mid-window gives a veto, object survives, release re-opens; AC-04 R2 failure keeps `DELETION_PENDING`, retry completes, crash between R2 and commit; AC-05 audit row has no key or id; AC-06 `USER_DELETION_DUE` duplicate delivery processed once, property facts kept; AC-07 photos, frames, transcripts survive expiry but go on account deletion; AC-08 a full run with no policy leaves every byte and row untouched; AC-09 T&R consumer idempotent, writes only its schema, decision published through the outbox (architecture test like `safety-escalated-consumer.architecture.test.ts`).
- **Contract:** event schemas and examples; retention registry validation and the quote check; `pnpm events:validate`; policy definition snapshot.
- **Failure:** hold read, veto read, R2 delete, worker crash mid-pass.
- **Architecture:** no Diagnosis import of Trust & Risk repositories; the scan test updated.

## 5. Deliverables and files

Migration(s) `0045` (renumber at merge); `domains/diagnosis-ai/src/{application,domain,infrastructure}` (intent aggregate, repository, operations, consumers, hard-delete pass); `domains/trust-risk/src/application/commands/deletion-requested-consumer.ts` and sweep with tests; `platform/retention/src/registry.ts` entry and README row; `platform/storage` delete; `apps/worker` binding and (per Q-5) job wiring; contracts and registry; system-actor registry entries (ADR-0012) with the mirror; policy definition and snapshot; spec amendment bullets and manifest entries; a runbook `docs/runbooks/diagnosis-media-deletion.md`; progress-report update on the branch.

## 6. Risks

- Hold race: mitigated by the T&R sweep re-check at window end plus the pass re-reading its recorded decision; the residual (a hold placed after the sweep, before the R2 delete) is the tolerance ADR-0017 accepts.
- R2 delete with no transaction: ordered delete-then-mark with idempotent retry.
- Registry contract is DB-only: Q-2.
- Shared-file overlap with FUL-002 (policy files, registry, migration numbering): additive changes only; renumber at merge.

## 7. Decision register

| ID | Topic | Decision | Status |
| --- | --- | --- | --- |
| D-1 | Protocol | ADR-0017 two-phase tombstone, intent table in `diagnosis`, outbox events, T&R veto consumer, Diagnosis hard-delete pass | Binding |
| D-2 | Fail closed | No ACTIVE `trust-risk.deletion-veto-window` version, unreadable hold or decision, or R2 failure means no deletion; OD-0011-2 is covered because no version is activated in any real environment until the owner does | Binding |
| D-3 | Numbers | One year = registry data (FD-14 statement 5); veto window = policy data; no literal in code or SQL | Binding |
| D-4 | Hold check ownership | Trust & Risk's consumer checks holds in its own schema; Diagnosis does not call the hold port | Adopted |
| D-5 | Tombstoned row | Media row kept with `DELETED` status, metadata only | Adopted |
| D-6 | Window origin | From the intent's `requested_at` | Adopted |
| D-7 | Storage | Additive `ObjectStore.delete` in FIX-DATA-004's package | Adopted (needs lead's ack, Q-5) |
| D-8 | Migration number | `0045` provisional, renumber at merge | Adopted |
| D-9 | Consent withdrawal | Block new use, no deletion (OD-DIAG-004-01 default) | Adopted pending Q-7 |
| D-10 | Extracted audio | Treated RAW per FIX-DIAG-006 (default reading), open with the founder | Adopted, stated |

## 8. Questions for the lead (options and a recommendation each; no founder or legal value is chosen here)

**Q-1. How does a hold placed mid-window become a veto?** (a) T&R sweep re-checks at `window_ends_at` and only then publishes CLEARED (recommended: no change to the hold commands, one extra scheduled T&R operation); (b) additionally have `PlaceRetentionHold` veto open intents in its own transaction (modifies FIX-RISK-002's command, tighter, larger blast radius); (c) clear at first check and rely on the pass's recorded-veto re-read (races the whole window; reject). Recommend (a).

**Q-2. Reuse of the retention registry for phase 1.** (a) Register the class and let `expire` record intents, returning `{ deleted }` as "intents recorded", with an `effect: 'tombstone'` note in the README and audit action naming the intent not a deletion (recommended: one scheduler, one budget, the registry stays the one list of FD-14 windows; small contract wording change in FIX-DATA-007's package); (b) leave the registry out and write a Diagnosis-only scheduled job (a second retention scheduler, which you told me not to invent); (c) add an optional `effect` field to the registry type and the audit summary (cleaner, bigger FIX-DATA-007 edit). Recommend (a), with (c) only if you prefer the type to say it.

**Q-3. After a hold is released, does the re-opened intent get a fresh veto window?** (a) Yes, new `requested_at` and window (recommended: a hold released and re-placed between passes still wins; founder said release "re-opens the intent for the next pass" and is silent on the window, so this is the conservative reading); (b) reuse the old window (already expired, so deletion at once on release, which narrows the protection). Recommend (a); if you want the founder's word, it is a one-line question.

**Q-4. Reading the veto window while `readDecidedPolicyValues` is not on `main`.** ADR-0017 names that path (FIX-FUL-002 precedent) but FUL-002 has not merged. (a) T&R reads through its own existing policy repositories inside its consumer, in the same shape, and I swap to `readDecidedPolicyValues` at merge if FUL-002 lands first (recommended; zero cross-lane dependency); (b) wait for FUL-002 (blocks); (c) branch on FUL-002's branch (stacked, fragile). Recommend (a).

**Q-5. Where do the hard-delete pass and the R2 delete run, and may I add `delete` to the storage adapter?** R2 credentials: the AI worker is slated for the `storage` variables (FIX-DIAG-006 D-14, an owner item); `fixora-worker` has no storage section. (a) Build the pass as a composable unit like FIX-DIAG-006's `media` option, not switched on, with the retention intent operation in `fixora-worker` (recommended: no environment variable or deployment change, consistent with Part B; switching on is an owner item); (b) add the storage section to `fixora-worker` (new Railway variables, an owner action); (c) run it in the AI worker. And: additive `ObjectStore.delete` in `platform/storage` is required (the port has none) and touches FIX-DATA-004's DONE package; recommend yes, additive and covered by its own contract tests.

**Q-6. What "personal data" means for Diagnosis on `USER_DELETION_DUE` (FD-14 statement 2).** Media assets are clear. The personal text rows (`intake_answers`, `transcripts`, `human_reviews.reviewer_notes`, AI hypotheses/analysis free text) and the case rows need a rule: (a) hard-delete or null the personal free-text columns and keep the case shell and confirmed findings, with the user id replaced by an anonymous marker so history stays (recommended, follows statement 2 and "kept with the home record"; the intent protocol covers rows too, as scope `PERSONAL_DATA`); (b) media only now, personal-data rows in a follow-up (shrinks scope; AC-09 of DIAG-004 asks for both); (c) delete whole cases (loses property history, contradicts statement 2). Which columns count as confirmed findings that stay is a field list I would take from the Diagnosis spec; if it is ambiguous I will list it for you. Recommend (a).

**Q-7. Consent withdrawal consumer.** OD-DIAG-004-01 is open, default "keep data, block new use". (a) Build the consumer to record the withdrawal in a small Diagnosis flag consulted by media processing and the evaluation projection, no deletion (recommended); (b) build a no-op consumer that only counts and logs; (c) defer the consumer to when counsel answers (AC-09 of DIAG-004 does not require it, but the Part D text does).

**Q-8. Should the registry binding ship active or deferred?** Phase 1 only tombstones (`DELETION_PENDING`), but that already changes asset state in a real environment before OD-0011-2 is answered. (a) Ship it active; intents are harmless because nothing reaches hard delete without a policy version (recommended in effect, but see risk: users may see no change since status is internal); (b) ship the class `deferred` with `blockedBy: OD-0011-2`, flip by a reviewed one-line registry change after counsel (strictest reading of "nothing is deleted before OD-0011-2"). I recommend (b) for real environments only if you want phase 1 dark as well; otherwise (a). My recommendation: (b), flipped together with the first policy activation, since a `DELETION_PENDING` asset that never resolves is a state nobody has asked for.

**Q-9. Event names and registry retention classes.** Provisional names in 3.10. Which `retention_class` do the five events take (the registry has `delivered-outbox-event` as the usual one)? Recommend the same, no new class.

**Q-10. Case close time.** There is no `closed_at`; I use `status_changed_at` of a `CLOSED` case. A `CANCELLED` case: does "closes" include it? Recommend yes (a cancelled case is a closed job for FD-14 purposes), counsel may confirm; or only `CLOSED`.

## 9. Contradictions found between sources and the codebase

1. ADR-0017 and the Wave 2 notes cite the `readDecidedPolicyValues` path as available (FIX-FUL-002 precedent). It is not on `main` (no definition anywhere; FUL-002 unmerged). See Q-4.
2. The requirement and FIX-DIAG-004 say the operation "deletes the R2 object ... through FIX-DATA-004's adapter". The adapter has no delete operation. See Q-5.
3. The retention registry contract (`expire` deletes rows in one DB transaction) does not fit a two-phase protocol whose first phase deletes nothing. See Q-2.
4. FIX-DIAG-004 said Diagnosis "asks the hold query first and treats a failed query as held (ADR-0011 S6)". ADR-0017 moves the hold check into a Trust & Risk consumer, so the Diagnosis `RetentionHoldPort` stays uncalled; the static scan test (`retention-hold-scan.test.ts`) will be rewritten, not satisfied, and DIAG-004's Part D text is replaced by the pointer.
5. The execution sequence says migration `0044` is provisionally claimed by FUL-002 Part B; `main` is at `0041`. `0045` is therefore provisional twice over; renumber at merge.
6. FD-14 statement 5 names raw video and audio; the extracted track is unnamed (D-10).

## 10. Lead rulings on Q-1 to Q-10 (received after Phase 1; all adopted)

| Q | Ruling | Effect on the build |
| --- | --- | --- |
| Q-1 | (a) The Trust & Risk sweep is the authoritative late check: it re-checks the hold at `window_ends_at` and only then publishes CLEARED. No FIX-RISK-002 command changes. | `runDeletionSweep`; the hold commands are untouched; the residual (a hold placed after the late check and before the delete) is the tolerance ADR-0017 accepts. |
| Q-2 | (a) Reuse the retention registry; `expire` records intents. The audit wording per class is honest ("intents recorded", not "deleted"); README updated; no second scheduler, no registry type change. | `createDiagnosisRawMediaRetention`; the registry README documents the class; the job's audit record carries the class id as resource type. |
| Q-3 | (a) A re-opened intent gets a fresh veto window (lead ruling under ADR-0017's protocol; no founder question). | `reopen` sets generation + 1 and a fresh requested-at; the decision row is per (intent, generation). |
| Q-4 | (a), permanently: Trust & Risk reads its own decided values through its own repositories; `readDecidedPolicyValues` is the facade read for foreign domains. The swap note is dropped. | `readVetoWindow` over `createTrustRiskPolicySource` and `policyVersionReadRepository`. |
| Q-5 | (a) The hard-delete pass is a composable unit, not switched on (DIAG-006 D-14 precedent); the intent operation is in `fixora-worker`'s retention job. Yes to an additive `ObjectStore.delete`. No new worker variables. | `runHardDeletePass`; `ObjectStore.delete` in `@fixora/platform-storage` (R2 adapter, memory fake, its own tests); no variable added. |
| Q-6 | (a) Null personal free text, keep the case shell and confirmed findings, anonymise the user id. | `deletePersonalData`: intake answers and transcripts deleted, reviewer notes emptied, `diagnostic_cases.user_id` replaced by `ANONYMISED_USER_ID`. |
| Q-7 | (a) The block-new-use flag, no deletion. | `diagnosis.media_use_blocks` and `diagnosis.consent-withdrawn`; nothing consults the flag yet (uploads are gated by the effective consent; there is no training pipeline). |
| Q-8 | (b) RULED EXPLICITLY: ship the class DEFERRED with `blockedBy` OD-0011-2; it flips with the first veto-window policy activation. No real environment moves an asset to `DELETION_PENDING` before counsel's OD-0011-2 answer. **Activating the policy version is an owner action.** | Registry entry `diagnosis-raw-media`, `deferred`; no binding in `apps/worker/src/retention.ts`; the flip is one reviewed registry change plus the binding (runbook "Switching it on"). Because the class has no window while deferred, the one-year window is entered in the registry at the flip (source FD-14 statement 5), not as a literal in code. |
| Q-9 | Adopted: the same `delivered-outbox-event` retention class, no new class; the five event names stand. | Registry entries as proposed. |
| Q-10 | CANCELLED counts as closed for retention purposes. | The retention statement selects `CLOSED` and `CANCELLED` cases. |
| Contradiction 4 | Rewrite `retention-hold-scan.test.ts` to pin the new truth; retire the port if cheap. | Rewritten. Retiring the port touches the API and worker compositions and six test files: not cheap, so the port stays declared, marked retired-unused. |
| Contradiction 5 | Keep the migration number provisional, renumber at merge. | See section 11. |

## 11. Build record (Phase 2)

Deviations from the Phase 1 text, each forced by the code:

- **Migrations are `0042` and `0043`, not `0045`.** `db:validate` requires contiguous versions and `main` ends at `0041`; the owner rule also forbids one file naming two schemas, so the Diagnosis tables are `0042_diagnosis-deletion-intents.sql` (owner `diagnosis-ai`) and the Trust & Risk table is `0043_risk-deletion-decisions.sql` (owner `trust-risk`). Both are provisional: FIX-FUL-002 Part B claims the next number, so renumber at merge (and the system-actor registry `version` 14 and the `since` of its six new entries move the same way if another lane lands first).
- **The veto window is policy parameter `vetoWindowHours` (integer, at least one).** ADR-0017 states the value in hours; the unit is the parameter's name, the length is the version's. The policy definition, its context schema, the snapshot entry and both deployables' declared lists are added.
- **The audit record of a hard delete names the run, not the intent.** One record per intent transaction: action `diagnosis.deletion.completed`, resource `{ diagnosis-deletion-intent, <run id> }`, after-summary `{ scope, reason, deleted: 1 }`; no object key and no user id (the Phase 1 AC-05 wording "no key or identifier" means exactly that). An account-deletion consumer run writes `diagnosis.account_deletion.intents_recorded` with counts.
- **The pass holds the intent's row lock across the storage call** (one transaction per intent, a caller-supplied storage timeout): a veto recorded before the delete is seen, and one that arrives during it waits, so a hold never interleaves with a delete.
- **Six system actors** (registry v14): `diagnosis.user-deletion-due`, `diagnosis.consent-withdrawn`, `diagnosis.deletion-reopened`, `diagnosis.hard-delete`, `trust-risk.deletion-requested`, `trust-risk.deletion-sweep`; the intent events of the retention operation use the existing `retention-expiry` actor.
- **Not composed anywhere:** the consumers, the sweep and the hard-delete pass. Composing them needs event routes and scheduled jobs (runbook "Switching it on", step 4), an owner-cued deployment change.

Decision register additions: D-11 migrations 0042/0043 (above); D-12 policy parameter in whole hours; D-13 audit by run id; D-14 lock across the storage call; D-15 six actors; D-16 the registry class ships deferred (Q-8); D-17 consumers, sweep and pass not composed (Q-5); D-18 the hold port retired-unused (contradiction 4). Decisions D-2, D-7 and D-8 of section 7 are as ruled (D-7 acknowledged by the lead; D-8 superseded by D-11).

- **Renumbered at the merge of `main` (FIX-FUL-002 Part A, #306):** the migrations are now `0044_diagnosis-deletion-intents.sql` and `0045_risk-deletion-decisions.sql`, and the six system-actor entries are registry version 15 (FIX-FUL-002 took 0042, 0043 and version 14).

## 12. Fix round after review (security CLEAN; HIGH review: 0 blocker, 2 major, 7 minor)

| Finding | Fix |
| --- | --- |
| M1 a REOPENED overtaking its VETOED strands the intent | `reopenIntent` throws the retryable `DIAGNOSIS_DELETION_OUT_OF_ORDER` when the intent is still REQUESTED or CLEARED at that generation (a replay of an applied re-open, a deleted or unknown intent is consumed). End-to-end test of exactly that interleaving. |
| M2 sweep starvation | Option taken: **the same-domain join** (`NOT EXISTS` against `risk.retention_holds` for the subject), no rotation column, no migration change. Held rows are never selected. Test: two still-held vetoes ahead of a released user, batch size 1. |
| Minor 1 bucket guard | `deleteOne` throws when the asset's bucket differs from `store.bucket`. |
| Minor 2 same-state update weakness | Guard of 0044 now fixes generation and requested-at outside a re-open, and the window and decision instant outside a clearance or re-open; a REQUESTED intent carries neither. Tests and break-by-hand. |
| Minor 3 truncate | `deletion_decisions_reject_truncate` in 0045; catalogue 31 triggers; test. |
| Minor 4 comments | The lock comment states the real tolerance; runbook paragraph "The exposure window". |
| Minor 5 | `markAssetDeleted` requires exactly one row, else throws and rolls back. |
| Minor 6 | "database clock" comments now say the injected application clock. |
| Minor 7 | Runbook "Recovering a stuck delivery": `retryParked` for a dispatch-parked row; resolve the `event-consumer:<name>` failure record so the FIX-EVT-003B redispatch sweep republishes for a consumer that exhausted its attempts. |
| Test honesty | Fail-closed tests assert `RISK_INPUT_SOURCE_UNAVAILABLE` (retryable); a stale generation is sent end to end; duplicate delivery of REQUESTED, CLEARED and VETOED; crash after the storage delete (`deletion-pass.integration.test.ts`); the AC-09 architecture test of the Trust & Risk deletion files; the Diagnosis scan rejects `risk.` table references in code; the loose `>=` counts in the worker suite are exact where the scenario owns them (the remaining `>=` are marked as lower bounds of a shared run). |
