# FIX-DEP-003 - Create Railway Production project and ten resources

**Status:** IN PROGRESS (Part 1 of 2, the configuration, on branch `claude/project-thread-ro7bgx`; plan `docs/implementation/FIX-DEP-003-plan.md`)
**Wave:** 11 - Production Hardening / Controlled Paid Pilot
**Sequence:** 01 of 9 (approved, founder round 28 (2026-11-28); see `docs/execution/wave-11/execution-sequence.md`). Two parts: Part 1 is engineering with no spend; Part 2 is the owner's creation, then `apply` and `verify` at the owner's cue.
**Priority:** P0
**Owner:** platform
**Participating domains:** none (deployment)
**Client applications:** - (all five web clients are deployed by it)
**Dependencies:** FIX-DEP-001, FIX-DEP-002, FIX-DEP-004, FIX-DEP-005, FIX-DEP-007, FIX-SEC-001, FIX-SEC-002, FIX-DATA-006, ADR-0015 (all DONE or accepted on `main`; they gate Part 1); live: OD-W11-03, OD-W11-04, OD-W11-05, OD-W11-15 (they gate Part 2 only; the `live:` convention of outline section 2)
**Required reading:** Railway + Cloudflare Deployment Manifest (`docs/06-build/railway-cloudflare-deployment-manifest.md`) sections 1 to 13 and 19; IDS sections 23 to 32, 55 and 74; `deploy/railway/README.md` (especially "Before Production" and "Deliberately not here"); `deploy/cloudflare/README.md`; `scripts/railway/rules.mjs`, `scripts/cloudflare/rules.mjs`, `scripts/cloudflare/r2-rules.mjs`; the FIX-DEP-001, 002, 004, 005 plans; ADR-0015; operating model section 6; `docs/execution/wave-11/outline.md`; `docs/execution/wave-11/founder-decisions-needed.md`

> Early draft from the Wave 11 outline (`docs/execution/wave-11/outline.md`). **READY for planning: the owner approved the Wave 11 sequence in founder round 28 (2026-11-28), for its no-cost preparation, and the catalog edit of that approval lands in the same change, as the Wave 3 to Wave 9 drafts did.** Approval creates nothing: Production, every account and every key stay the owner's decisions (OD-W11-03, OD-W11-06). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (correction W11-C1, approved in founder round 28 and applied to the catalog). This draft does not propose creating Production: whether and when it exists is the owner's decision OD-W11-03. No founder, legal or commercial value is invented here: every unknown is an `OD-W11-nn` stub in `docs/execution/wave-11/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Have a Production configuration in the repository, held to the same rules as Development and Staging, that the owner can create and engineering can apply and verify at the owner's cue, so that Production, when the owner decides it exists, shares nothing with the test environments and is described by source-controlled data.

## User / Actor

The owner (creates the Railway project or workspace, the Cloudflare zone and R2 bucket, the Stytch live environment, and seals every secret); the engineering lead (writes the configuration and runs `apply` and `verify` only at the owner's cue and with the access OD-W11-15 grants).

## Who Does What

| Engineering | Owner | Vendors |
| --- | --- | --- |
| `deploy/railway/production.json`, `deploy/cloudflare/production.json`, `deploy/cloudflare/r2/production.json` with every ID `null` and region, budget, `providerBackups` and `pitr` unset (`null`); the rules extended to accept `production` with stricter checks, refusing `apply` while any of them is unset; sealed-variable names; `apply`/`verify` runs at the owner's cue | Decides whether, when, where and the budget (OD-W11-03); the domain (OD-W11-04); backups (OD-W11-05); creates every account, project, zone and bucket; seals every key; says go for each `apply` | Railway (project, services), Cloudflare (zone, R2), Stytch (live environment) |

## Preconditions

- Part 1: every build dependency (the entries before `live:`) is DONE or accepted on `main`; Part 1 needed only question 1 of the round (OD-W11-01 with OD-W11-02), approved in founder round 28 (2026-11-28): Part 1 may start now.
- Part 2 needs OD-W11-03 (Production exists because the owner created it), OD-W11-04 (zone), OD-W11-05 (backups on), OD-W11-15 (who runs `apply`).

## Primary Flow

1. **Part 1.** Write the Production manifests with `null` IDs: the ten resources of Manifest section 2; `region`, `budget`, `providerBackups` and `pitr` left unset (`null`) until the owner's decisions (OD-W11-03 for region and budget, OD-W11-05 for backups and PITR) are recorded; no `budget.shared` with the test environments; sealed-variable names only (Manifest section 10).
2. Extend `RAILWAY_ENVIRONMENTS` (`scripts/railway/rules.mjs:83`) and the Cloudflare and R2 environment lists (`scripts/cloudflare/rules.mjs:41`, `scripts/cloudflare/r2-rules.mjs:43-44`) to accept `production`, with Production-only rules the plan sets (for example: no shared IDs with any other manifest; no Development-only acceptance such as OD-DEP-004-05's; the edge baseline of FIX-SEC-002 applied in full; staff hosts only under ADR-0015).
3. Keep `apply` refusing while any ID is `null` (already the rule, `deploy/railway/README.md` IDs row), and add the rule that `apply` on `production` refuses while `region`, `budget`, `providerBackups` or `pitr` is unset. Merge Part 1 with Production still non-existent.
4. **Part 2, at the owner's cue.** The owner creates the resources and records the IDs; engineering (or the owner, per OD-W11-15) runs `apply` then `verify`; `verify` reports every sealed name present or absent, never a value.
5. Record the provisioning evidence (versions of PostgreSQL and Redis, region, IDs) as the existing manifests do.

## Business Rules / Invariants

- "No production database, Redis, secret or provider credential is shared with lower environments" (Manifest section 1).
- No secret in the repository; sealed variables by name only (Railway README, "Sealed variables").
- PostgreSQL and Redis private; no Railway-generated domain; public hosts only through Cloudflare (Manifest section 11; Railway README D3).
- Production data is never copied into Development or Staging (IDS section 32).
- Every adapter starts `none` or refusing in Production; nothing is switched on by this requirement (outline section 5; FIX-PROD-008).

## Policy Decisions

None. Every value (budget, region, hostnames, backup retention) is the owner's; with none given, `apply` refuses.

## Authorization

Operating model section 6: Production credentials and deployments are the owner's; engineering prepares configuration for review.

## API Contracts

None changed. `API_CORS_ALLOWED_ORIGINS` for Production follows the Production hostnames (FIX-SEC-002).

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None new; the worker and AI worker deploy as on Staging.

## Data Changes

Configuration files and rules only. The Production database is created empty by Railway's template; migrations arrive through FIX-DEP-008.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the FIX-DEP-001 and FIX-DEP-002 records (`apply` is idempotent; `verify` read-only). Each live run is recorded with its commit and UTC time.

## Acceptance Criteria

- [x] The Production manifests exist with `null` IDs and pass the rules; a manifest sharing any ID, reference or secret with Development or Staging is refused (tested).
  Evidence: `deploy/railway/production.json`, `deploy/cloudflare/production.json`, `deploy/cloudflare/r2/production.json`; `scripts/railway/manifest.test.mjs` ("passes every rule with every ID, region, budget and backup decision null (AC-1)", "every adapter is off and nothing is shared with a test environment (AC-4)" and the refused changes beside them), `scripts/cloudflare/cloudflare.test.mjs`, `scripts/cloudflare/r2.test.mjs`; passed in CI run 52978685468 on `main` at `a69a60279` (job `static`).
- [x] `apply` refuses Production while any ID is `null`, and while any of `region`, `budget`, `providerBackups` and `pitr` is unset (each tested).
  Evidence: `scripts/railway/manifest.test.mjs`, "apply refuses Production (exit 2, no call) while any ID is null (AC-2)" and "... while the owner's decisions are unset (AC-2)", which unsets each of the four by itself; the same run and job.
- [ ] Part 2 only: after the owner's creation, `verify` reports no drift and every sealed name present.
- [ ] Every adapter reads `none` or refusing in Production after `apply`.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Creating any account, project, workspace, zone, bucket or key (the owner's).
- The release, promotion and rollback (FIX-DEP-008).
- Switching on any provider or release gate (FIX-PROD-008).
- Automatic matching in Production (refused, `apps/worker/src/fulfillment-config.ts:74`; the owner's yes, `deploy/railway/README.md:692-702`).

## Open Decisions

OD-W11-03, OD-W11-04, OD-W11-05, OD-W11-15; carried OD-DEP-001-06, OD-DEP-004-01, DEP2-1 (whether Production needs the Redis key convention).

Register: `docs/execution/wave-11/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 0 deployment requirement files: plan approved, independent review at the tier the plan assigns (HIGH: infrastructure and spend), CI on the exact head, manifests and docs updated, completion record. DONE only after Part 2 and by the reconciliation after merge to `main`.
