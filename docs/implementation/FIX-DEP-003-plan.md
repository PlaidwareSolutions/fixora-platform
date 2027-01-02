# FIX-DEP-003 - Plan and Implementation Record (Railway Production project and ten resources)

**Requirement:** `docs/requirements/wave-11/FIX-DEP-003.md` (Wave 11, sequence 01 of 9, P0; owner
platform; build dependencies FIX-DEP-001, 002, 004, 005, 007, FIX-SEC-001, 002, FIX-DATA-006 and
ADR-0015, all DONE or accepted on `main`).
**Branch:** `claude/project-thread-ro7bgx` (lane 6: unowned rows).
**Review tier:** HIGH (operating model section 13.3: infrastructure configuration and the rules that
guard it). Independent reviewer, fix rounds until no blocker or major, each new rule broken by hand
once (section 4).
**Decision rule:** every decision is the recommended option (owner's standing rule of 2026-11-30 and
of 2026-12-01). No founder, legal or commercial value is set: no region, budget, domain, backup posture
or account. **Nothing is created, spent or keyed:** no Railway project, Cloudflare zone, R2 bucket,
token or secret; no `apply` is run.
**Delivery in two parts.** Part 1 (this branch): the three Production configurations with every ID and
owner value `null`, the rules extended to `production`, and the refusals. Part 2 (live, at the owner's
cue): the owner creates Production and records the IDs and decisions, then `apply` and `verify`
(OD-W11-03, OD-W11-04, OD-W11-05, OD-W11-15). **The requirement is IN PROGRESS after Part 1 merges;
DONE only with Part 2.**

## 1. Facts verified in the code

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | Each toolset admits its environments from one list: `RAILWAY_ENVIRONMENTS` (apply, smoke, spend), `ENVIRONMENTS` (Cloudflare apply), `R2_ENVIRONMENTS` (r2.mjs) | `scripts/railway/rules.mjs`, `scripts/cloudflare/rules.mjs`, `r2-rules.mjs` | Adding `production` to a list opens every tool that reads it, so each tool gets its own Production refusal (D-2, D-7, D-8, H-1) |
| F2 | `apply.mjs` already refuses, exit 2 and no call, while any of the three IDs is `null` | `requireIds` in `scripts/railway/apply.mjs` | AC-2's first half exists; the second half is new (D-2) |
| F3 | Region is per service and must equal `REGION` (`us-east4-eqdc4a`) | `checkService` | A `null` region is admitted for Production only (D-2) |
| F4 | `RAILWAY_RECOVERY` pins `{ providerBackups: "none", pitr: false }` and says the first approved posture amends the rule | `checkRecovery` | Production's posture is a separate, unset pin (D-4) |
| F5 | The edge baseline admits `development` and `staging` only, by decision D1 of FIX-SEC-002, and its own tests refuse `production` | `platform/security/src/edge-baseline.ts` `EDGE_ENVIRONMENTS`; `edge-baseline.test.ts` | This row does not widen the security baseline; Production binds nothing until FIX-SEC-002 covers it (D-7, H-2) |
| F6 | Cloudflare zone-wide writes need `dedicatedNonProduction: true` | `scripts/cloudflare/apply.mjs` (D5 of FIX-DEP-004) | A Production zone cannot take the TLS settings until that rule is amended under the owner's zone decision (H-3) |
| F7 | The web clients' template keys are all required by the rules; `PUBLIC_API_BASE_URL` and `PUBLIC_TECHNICIAN_APP_ORIGIN` name another role's host; `PUBLIC_STORAGE_ORIGIN` names the R2 account | `serviceKeys`; the apps' `.env.example` | With no Production host and no R2, those keys have no value to hold (D-6) |
| F8 | Every adapter has an off value: `AUTH_PROVIDER` `unselected` (the default), `PUBLIC_AUTH_PROVIDER` `none`, `EMAIL_PROVIDER` `none`, `DIAGNOSIS_AI_PROVIDER` `none`, `DIAGNOSIS_PROCESSING` `off`, `FULFILLMENT_MATCHING_ENABLED` `false`; storage is off while the five storage keys are absent; the rule refuses the three plain storage keys in `variables` and, after review M-1, every storage and adapter key in `sealedVariables` | `platform/auth-stytch/src/config.ts`, the apps' public configs, `platform/storage/src/optional-config.ts` | AC-4 is enforceable in the manifest (D-5) |
| F9 | `db:migrate` requires `DATABASE_MIGRATION_URL` in Production (FIX-DEP-008 D-2) | `platform/database/src/cli.ts` | The Production API seals it (D-5) |

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | The three configurations (AC-1) | `deploy/railway/production.json` (requirement FIX-DEP-003): the ten resources of Manifest section 2, workspace, project and environment IDs and the workspace name `null`, project name `Fixora Production`. `deploy/cloudflare/production.json` and `deploy/cloudflare/r2/production.json` on the tooling FIX-DEP-004 and FIX-DEP-005 own (hence their `requirement` fields, as Staging's), zone and account `null`, every host `null` | Leaving Production unwritten until the owner creates it (the requirement asks for the configuration first) |
| D-2 | Region and the refusal order (AC-2) | Each Production service's `region` is `null` until OD-W11-03; once set only `REGION` passes until a decision amends it. `productionUnset(manifest)` lists the region, the budget, `recovery.providerBackups` and `recovery.pitr` while any is `null`; `apply.mjs` refuses Production, exit 2 and no call, after the IDs and before any rule or CLI call | A top-level region field (every existing rule reads the service's); refusing inside the rules (a finding is exit 1 and reads as a broken manifest, not an undecided one) |
| D-3 | Budget | `null` until OD-W11-03, admitted by `RAILWAY_BUDGET` for Production only; once set, a monitored budget of Production alone: Production's `budget.shared` is refused, and a test environment's `shared` list may name test environments only (`NON_PRODUCTION_ENVIRONMENTS`). `spend.mjs` refuses a `null` budget | Sharing the test environments' budget (Manifest section 1: nothing shared) |
| D-4 | Backups (OD-W11-05) | `recovery` is exactly `{ providerBackups: null, pitr: null, drill }` for Production; every other value is `RAILWAY_RECOVERY` until the answer to OD-W11-05 amends the rule under that decision. So Production cannot be applied before OD-W11-05 is recorded, whatever else is set (tested) | Admitting any posture once set (the rule would accept a value nobody decided) |
| D-5 | Adapters off and the migration login (AC-4; FIX-DEP-008 D-2) | `RAILWAY_PRODUCTION`: each key of `PRODUCTION_ADAPTERS_OFF` absent or exactly its off value; no `R2_ACCOUNT_ID`, `R2_BUCKET` or `PUBLIC_STORAGE_ORIGIN`; `fixora-api` seals `DATABASE_MIGRATION_URL`. The committed manifest drops the storage keys, the Stytch and provider sealed names (nothing reads them while off) and the processing settings (ignored while off). Switching anything on is FIX-PROD-008's | Copying Staging's values and relying on the processes' own refusals (a manifest that reads as on, refused only at start) |
| D-6 | Host-derived web keys | In Production, `PUBLIC_API_BASE_URL` and `PUBLIC_TECHNICIAN_APP_ORIGIN` are absent while the role has no Production host and exactly `https://<host>` once it has one; `PUBLIC_STORAGE_ORIGIN` is absent (D-5). The web clients keep `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN` as a sealed name, as on Staging | Placeholder URLs (a value nobody decided); exempting the keys in every environment (changes FIX-DEP-004's rules for Development and Staging) |
| D-7 | Cloudflare | `production` joins `ENVIRONMENTS`. A Production configuration that binds nothing passes without the edge baseline naming Production; binding any Production host is `CLOUDFLARE_ENVIRONMENT` until FIX-SEC-002 extends the baseline (H-2). `dedicatedNonProduction` is `false` and `true` is `CLOUDFLARE_ZONE`; the existing `CLOUDFLARE_ZONE_SHARED` refuses the non-production zone; no interim acceptance (existing `CLOUDFLARE_INTERIM`); `apply.mjs` refuses a `null` zone (existing) | Adding `production` to the edge baseline here (FIX-SEC-002's decision D1, a security change outside this row) |
| D-8 | R2 | `production` joins `R2_ENVIRONMENTS`. Bucket `fixora-production-private` (the only name that may carry `prod`); `account.id` and `bucket.locationHint` `null` until OD-W11-03; `r2.mjs` refuses, exit 2 and no call, while either is; a Production account equal to a test environment's is `R2_ISOLATION` | Production in the test environments' account (Manifest section 1) |
| D-9 | Smoke and spend (hand-off H-1 of FIX-DEP-008 D-4) | `smoke.mjs --environment production` is refused, exit 2 and no call, while any ID or `productionUnset` field is unset; the full Production smoke test (a run that makes no call outside `READ_ONLY_RAILWAY` and `GET`) lands with Part 2, once a Production manifest can pass the rules. `spend.mjs` refuses a `null` budget | Admitting a Production smoke run now (nothing exists to read) |

## 3. Hand-offs and gaps

| ID | To | What |
| --- | --- | --- |
| H-1 (part) | FIX-DEP-003 Part 2 | The Production smoke's read-only test against a provisioned manifest (FIX-DEP-008 D-4). **Done 2026-12-28 on a made-up, filled manifest** (FIX-DEP-008 plan, section 6); the run against the real one stays with Part 2 |
| H-2 | FIX-SEC-002 (security owner) | The edge baseline names Production, with Production's thresholds, before any Production host is bound (`EDGE_ENVIRONMENTS`, decision D1) |
| H-3 | FIX-DEP-003 Part 2 with OD-W11-04 | Zone-wide writes on a Production zone (`dedicatedNonProduction: false`) need FIX-DEP-004 D5 amended under the owner's zone decision |
| H-4 | OD-W11-05 | The Production recovery posture amends `RAILWAY_RECOVERY`; until then Production cannot be applied |
| H-5 | FIX-DEP-003 Part 2 | `verify` reports a sealed name absent only through a `SEALED_SELECTORS` entry; `DATABASE_MIGRATION_URL` has none, so its live presence is checked at the sealing session and an always-on Production selector is added before the first `apply` (review m-3) |
| H-6 | OD-W11-03 | The Railway workspace: the rules compare project and environment, not the workspace, so Production may sit in the shared client workspace or in Fixora's own; that is OD-W11-03's question, and a spend readout block of Production's own comes with it (`spend.mjs --write` refuses Production meanwhile) (review m-2, m-4) |
| H-7 | FIX-PROD-008 | Email: `RAILWAY_EMAIL_BUDGET` (ADR-0020) sums every environment's sending limits against one provider account, Production included. Production sends nothing while `EMAIL_PROVIDER` is `none`; whether it gets its own provider account is decided when email is switched on there (review m-4) |
| H-8 | FIX-DEP-003 Part 2 | Connect each Production service to the repository without a deployment trigger, by hand (`apply` connects none). Record from `railway environment config --json`, names of keys and no values of variables, the whole block of a service connected without a trigger, of one connected with a trigger and of one not connected, and the keys at the top: the rules refuse every key they do not know inside `source`, and do not look at a trigger shown anywhere else. Then prove that `verify` finds no branch, that a new green commit on `main` starts no deployment, and that the approved commit is released by name, the first release included (G-DEP-008-3) |

## 4. Tests and break-by-hand

New tests: `scripts/railway/manifest.test.mjs` "deploy/railway/production.json (FIX-DEP-003)" (the
committed file passes with every value `null`; adapters off and nothing shared; 17 refused violations;
a test environment naming Production in its shared budget; `plan`, `apply` and `verify` refused with
no call while any ID is `null` and while each of the four owner values is `null`; a fully filled
manifest still refused by `RAILWAY_RECOVERY`; a Production manifest under another environment);
`scripts/cloudflare/cloudflare.test.mjs` "deploy/cloudflare/production.json (FIX-DEP-003)";
`scripts/cloudflare/r2.test.mjs` (the Production file, its refusals and isolation; bucket names);
`smoke.test.mjs` (Production refused before any call); `spend.test.mjs` (a `null` budget refused).

Each new rule broken by hand, the named tests then failing (2026-12-01):

| # | Rule broken | Failing tests |
| --- | --- | --- |
| B1 | `apply.mjs` Production refusal removed | 3 (manifest.test.mjs) |
| B2 | `checkProduction` returns nothing | 8 |
| B3 | a test environment's `shared` may name `production` | 2 |
| B4 | R2 Production account isolation removed | 2 (r2.test.mjs) |
| B5 | a bound Production host passes without the baseline | 2 (cloudflare.test.mjs) |
| B6 | smoke Production refusal removed | 1 (smoke.test.mjs) |
| B7 | spend `null` budget guard removed | 3 (spend.test.mjs) |
| B8 | r2.mjs location refusal removed | 1 |
| B9 | a `null` Production budget is a finding | 1 |
| B10 | `dedicatedNonProduction: true` passes for Production | 1 |
| B11 | Production sealed-name allow-list removed (review M-1) | 14 |
| B12 | `spend.mjs --write` Production refusal removed | 2 (spend.test.mjs) |
| B13 | the smoke guard's IDs half removed | 2 (smoke.test.mjs) |

## 5. Acceptance criteria

| AC | Part 1 |
| --- | --- |
| AC-1 The Production manifests exist with `null` IDs and pass the rules; one sharing any ID, reference or secret with Development or Staging is refused (tested) | Met but for the workspace ID, which is not compared (H-6, OD-W11-03): D-1, D-3, D-7, D-8; `RAILWAY_ISOLATION` (since 2027-01-01 also the staff-access audience tag), `R2_ISOLATION`, `CLOUDFLARE_ZONE_SHARED` tests |
| AC-2 `apply` refuses Production while any ID is `null`, and while each of `region`, `budget`, `providerBackups`, `pitr` is unset (each tested) | Met: D-2 |
| AC-3 Part 2 only: `verify` reports no drift and every sealed name present | Part 2 |
| AC-4 Every adapter reads `none` or refusing in Production after `apply` | Enforced in the manifest (D-5); the live read is Part 2's `verify` |

## 6. Validation

`node --test "scripts/**/*.test.mjs"` (every test passes but the known root-only
`spend.test.mjs` "a report that cannot be written", which fails only because the container runs as
root), `pnpm run format:check`, `pnpm run secrets:scan`, `pnpm run test:architecture`, and
`node scripts/progress-metrics.mjs --check`; CI on the head.

## 7. Review record

Independent HIGH review of `9cfb7ec3` (2026-12-01): no fail-open live-call path; no regression to
Development or Staging. One major and four minors, all fixed in the fix round:

| Finding | Fix |
| --- | --- |
| M-1 an adapter or storage key moved into `sealedVariables` escaped `RAILWAY_PRODUCTION` (`verify` reads sealed names by presence only) | `PRODUCTION_SEALED_ALLOWED`: only `DATABASE_MIGRATION_URL` on the API and `PUBLIC_AUTH_PROVIDER_PUBLIC_TOKEN` on the three public web clients; fourteen new violation tests; broken by hand (B11) |
| m-2 `spend.mjs --write` for Production would overwrite the test environments' block | refused for Production, tested (B12) |
| m-3 no live check of `DATABASE_MIGRATION_URL` | hand-off H-5 |
| m-4 the workspace and the email account are shared implicitly | hand-offs H-6, H-7 |
| m-5 stale environment lists in both READMEs | updated |
| nits: the smoke guard's halves; plan F8 | a test per half; F8 reworded |
