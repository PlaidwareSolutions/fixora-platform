# Fixora engineering handover assessment: transition to Claude Code-led delivery

**Date:** 2026-10-31
**Prepared on:** branch `docs/claude-code-handover-2026-10-31`, created from `main` at `4af752ad943a4278d50d1cf0589e34399a53a475` (merge of PR #60)
**Audience:** the product owner, and any later engineering session (human or Claude) that needs the verified state of the project at the handover
**Authority:** none. This is a point-in-time engineering record. It decides no architecture, requirement, sequencing or policy. Where it disagrees with an authoritative source in the `CLAUDE.md` hierarchy, the source wins.
**Companion documents:** [`docs/execution/wave-0/backlog.md`](../wave-0/backlog.md) (dependency-aware backlog) and [`docs/00-governance/claude-led-engineering-operating-model.md`](../../00-governance/claude-led-engineering-operating-model.md) (proposed operating model)

Everything below was verified read-only against the repository, GitHub and the local machine on 2026-10-31 unless it is marked **assumption**. The commands used are listed in Appendix A.

---

## 1. What Fixora is

Fixora is a home-services platform built as one TypeScript monorepo. Five web clients serve homeowners, technicians, contractors, operations staff and management; three backend deployables (`api`, `worker`, `ai-worker`) run the business logic as a modular monolith of thirteen logical domains (customer identity, home intelligence, diagnosis AI, marketplace supply, marketplace fulfillment, service execution, commerce, trust and risk, engagement, growth, operations, intelligence, ecosystem). PostgreSQL is the system of record, Redis/BullMQ is non-authoritative coordination, Railway hosts the runtime and Cloudflare provides the edge and private R2 object storage. The governing principle is "Day-4 capable, Day-1 operable": the domain boundaries, contracts and tests of a mature system from the start, deployed as a small system today. The product vision and business model live in `docs/01-business/`; the architecture authority is `docs/00-governance/architecture-constitution.md`.

## 2. What is built and what is not

**Built and merged (Wave 0, 17 of 41 requirements DONE):**

| Area | Requirements | What exists on `main` |
| --- | --- | --- |
| Repository foundation | FIX-REPO-001, 003, 002, 004, 005 | pnpm 12 / Turborepo workspace, shared TypeScript and ESLint presets, 8 app workspaces, 13 domain skeletons with manifests, the architecture test suite (`tests/architecture`, 12 rule codes) |
| Platform packages | FIX-PLAT-001 to 007 | typed configuration, stable error taxonomy, structured logging and correlation, authentication provider port, deny-by-default authorisation, policy evaluation, feature flags |
| Data | FIX-DATA-001, 002, 003 | PostgreSQL connection, fourteen-schema baseline, source-controlled migrations, transaction foundation |
| Security and audit | FIX-SEC-001, FIX-SEC-003 | secret and browser-bundle guardrails (tooling), append-only audit events |
| Tooling outside the sequence | n/a | co-founder progress site renderer, engineering control plane (pinned evidence collector, planning-document validator, OpenAI Phase 1 review workflow) |

**Not built (24 READY):** provider adapter conventions; event registry, outbox, dispatcher and consumer idempotency; Redis foundation; the API server and everything on it (OpenAPI, idempotency, concurrency, webhooks, SSE); R2 signed access; health and metrics; WAF baseline; CI pipeline and protected main; Railway development and staging projects; Cloudflare routing; environment-isolated R2; staging promotion; backup and restore drill. **No environment has been deployed anywhere.**

Six requirements are eligible now because every dependency is DONE: FIX-PLAT-008, FIX-EVT-001, FIX-DATA-005, FIX-API-001, FIX-OBS-002 and FIX-DEP-006. The backlog document has the full dependency table.

## 3. Repository and CI health

### 3.1 Repository state
- `origin/main` = `4af752ad943a4278d50d1cf0589e34399a53a475`, identical to the handover snapshot. The local clone was one merge behind (`bbf6559`, clean tree) and was fast-forwarded.
- Open PRs: #61 (draft, head `fa0d3da`, one plan file, Revision 4, planning-document CI green, no fresh OpenAI review of this revision) and #62 (draft, head `37385a7`, one proposed ADR).
- `docs/adr/` holds only its README. **No ADR is accepted on `main`.** PR #62 is the only proposed one.
- The rolled-back implementation commits for FIX-PLAT-008 (`4d83bd1`) and FIX-EVT-001 (`de8e738`) remain reachable from `main` through the revert commit `427a869` (tree reset to `de82920`, PR #59). They are history, not current code.
- Historical branches on the remote: 20 `req/*`, `docs/*` and `tooling/*` branches from the pre-rollback workflow, plus `test/phase1-evidence-smoke-20261031`. None was changed.

### 3.2 Root checks run locally on `main` `4af752a`

| Command | Result | Cause |
| --- | --- | --- |
| `pnpm typecheck` | PASS | |
| `pnpm test:architecture` | PASS | |
| `pnpm build` | PASS, 39 tasks | |
| `pnpm lint` | **FAIL** | two ESLint errors in PR #60 files: unused import `extname` in `scripts/engineering-control/check-planning-docs.mjs` line 4; useless escape in `scripts/engineering-control/review-phase1.mjs` line 52 |
| `pnpm format:check` | **FAIL** | ten PR #60 files are not Prettier-formatted: both workflow files, `engineering/control/review.schema.json`, seven `scripts/engineering-control/*.mjs` files |
| `pnpm test` | **FAIL** | `scripts/progress-metrics.test.mjs` requires `progress-metrics --check` to be clean; it reports `MERGED_COMMIT_WITHOUT_DONE_STATUS` for FIX-EVT-001 and FIX-PLAT-008 (their rolled-back implementation commits are still reachable while the requirement status is READY) and `PROGRESS_REPORT_STALE` (report header cites `d64e9c1`, `main` is `4af752a`) |
| `pnpm test:integration`, `db:validate` | not run | need a PostgreSQL `DATABASE_URL`; none configured locally |
| `pnpm test:contract`, `test:e2e` | not run | no package defines these tasks yet |

`main` is red on three root checks. The failures are all tooling and reporting, not application code, and all stem from PR #60 plus the rollback.

### 3.3 CI, protection and permissions
- Only two GitHub workflows exist. `engineering-control-check.yml` runs on PRs that touch engineering-control files, `scripts/review-worker/`, `docs/implementation/` or `docs/adr/`. `engineering-phase1-review.yml` is manual (OpenAI review). **No lint, typecheck, test, architecture or build check runs on pull requests.** That is how PR #60 merged red. FIX-DEP-006 (CI pipeline and protected main) owns this gap and is eligible now.
- The repository is user-owned, private, and on a GitHub plan where branch protection and rulesets return HTTP 403 ("Upgrade to GitHub Pro or make this repository public"). **`main` is not protected.** Three accounts have collaborator access.
- `.claude/settings.local.json` auto-allows `Bash(gh pr merge:*)`. Merging should stay a human action; the allow rule should be removed.

## 4. The review worker is loaded, not stopped

The handover brief describes the local Claude review worker as deliberately stopped. The machine says otherwise:

- launchd agent `com.fixora.phase1-review-worker` is **loaded** with `RunAtLoad` and a 600-second `StartInterval`. `launchctl print` shows `state = not running` between runs, `runs = 1` since load, last exit code 0.
- Its log was last written on 2026-10-31 at 00:25 local time: three lines of `FIX-PLAT-008: reviewed SHA is not current requirement branch; skipping`. Its state file lists all fourteen review runs as processed and `cycles.FIX-PLAT-008 = 1` (it has revised a plan once; its limit is three).
- It is idle only because it compares each reviewed SHA to the head of the **legacy** branch `req/FIX-PLAT-008`, which no longer receives commits. A `changes_requested` review whose SHA matches the head of a branch with that exact name would make it edit `docs/implementation/FIX-PLAT-008-plan.md` with the local Claude CLI, push, and re-dispatch the OpenAI review.
- `scripts/review-worker/` is still on `main` and its syntax is checked by the engineering-control workflow.

Nothing was changed. Stopping it is `launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/com.fixora.phase1-review-worker.plist`; that needs the owner's go-ahead (decision 4 in section 9). Until then, no branch should be named exactly `req/FIX-PLAT-008`.

## 5. Progress record discrepancies

`docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` on `main` is the 2026-10-08 snapshot that the revert restored. Its substance matches the rolled-back state (17 DONE, next FIX-PLAT-008, no blockers, no founder decision required for Wave 0), so no requirement is misreported. Three things are stale:

1. The header cites `main` commit `d64e9c1` and 2026-10-08; `main` is `4af752a`.
2. The change log stops before PRs #45 to #60. It records neither the historical FIX-PLAT-008 and FIX-EVT-001 merges, nor the rollback (PR #59), nor the tooling restoration (PR #60).
3. `node scripts/progress-metrics.mjs --check` fails with the four findings in section 3.2. The two `MERGED_COMMIT_WITHOUT_DONE_STATUS` findings are a tooling gap: the metrics script treats any reachable commit whose subject starts with a requirement ID as implementation evidence, and has no notion of a rollback.

Operating Manual section 24 requires reconciliation before the next requirement begins. The proposed fix is in section 8, cycle 0.

## 6. Risks, ranked

| # | Risk | Why it matters | Mitigation proposed |
| --- | --- | --- | --- |
| 1 | No CI on pull requests and an unprotected `main` | Any collaborator or tool can merge red or unreviewed code; PR #60 already did | Cycle 0 makes `main` green; FIX-DEP-006 pulled forward; GitHub plan upgrade (decision 6) |
| 2 | Review worker loaded with an active schedule | Unattended plan edits and pushes are one branch name away | Boot out now, retire by PR (decision 4) |
| 3 | FIX-PLAT-008 planning loop | Four revisions, three external reviews, zero code; the remaining disagreement is an ownership decision (D0), not a plan defect | Decide D0 explicitly; implement a bounded Revision 5 (section 7) |
| 4 | `pnpm test` red on `main` | Hides real regressions in later work | Cycle 0 |
| 5 | Two scanners for one concern | Revision 4 section 9F would add a second import scanner beside `tests/architecture` | Reject in Revision 5; enforcement stays in the architecture suite under its owning requirement |
| 6 | Progress report drift | Founder-facing view says 2026-10-08 | Cycle 0 reconciliation |
| 7 | Historical branches and rolled-back code are easy to mistake for current | Old `req/FIX-PLAT-008` and `req/FIX-EVT-001` branches contain merged-then-reverted work | Treat as reference only; never cherry-pick without owner approval |
| 8 | `gh pr merge` auto-allowed for Claude locally | Removes the human merge gate by accident | Decision 8 |

No founder, legal or commercial decision blocks Wave 0 work. The 17 open founder-register decisions become relevant from Wave 1 (progress report section 15).

## 7. FIX-PLAT-008 resolution proposal

### 7.1 Assessment of PR #61 Revision 4
Revision 4 is precise and honest about evidence, but disproportionate to a requirement whose objective is "define provider adapter conventions and test fakes". It is 319 lines, about half of them governance disclaimers, and it carries three pieces of machinery the repository does not need:

1. **Section 9F, a whole-workspace TypeScript AST import check inside the new package's test suite.** That is a second architecture scanner beside `tests/architecture`, with its own file discovery, exclusions and failure modes. The repository's existing precedent for a test-only entry point is `@fixora/platform-auth/testing`: test-only by contract, fail-safe fakes, no scanner. Remove.
2. **Section 4, the scripted fake contract** (recursive JSON deep-copy and freeze, a `TestJson` type, a synchronous reentrancy guard, three error classes, callback-ordering semantics). The existing auth fakes are a few dozen lines each and have been sufficient for four requirements. Replace with a queue-of-outcomes fake in the same style.
3. **Section 4, a seven-kind `ProviderFailure` union and a strict three-key runtime validator.** `@fixora/platform-errors` already defines the error taxonomy (FIX-PLAT-003) with categories `PROVIDER` and `INTEGRATION`, a `retryable` flag, `defineError`, `AppError` and `toAppError(value).retryable` for worker classification. A parallel failure model would split the taxonomy. Replace with `defineError` codes.

Worth keeping from Revision 4: capability-owned named ports (no global `execute()`), the structural `ProviderCancellation` (the library preset really is `lib: ["es2024"]` with `types: []`, so DOM `AbortSignal` is not available by default), no SDK scanner, no `./server` convention, no `pg` changes, and PR #62 kept separate.

**Recommendation:** supersede Revision 4 with a Revision 5 of under about 120 lines on the same PR #61 branch, then implement on that branch so the plan and the code share one PR and one review.

### 7.2 D0: does the shared adapter contract need an ADR?
**Recommendation: no**, provided the scope stays within conventions (port shape, failure codes that reuse `platform-errors`, fake convention, package placement).

- Constitution section 31 and Operating Manual section 5 list the ADR triggers (new service, database or queue technology, domain ownership change, repository split, event-delivery model, workflow engine, search or warehouse technology, regional deployment, material security or auth change, breaking version strategy). A shared platform contract is not among them.
- The requirement text itself assigns "conventions and test fakes" to Wave 0 FIX-PLAT-008 and says only material deviations need an ADR.
- Precedent: FIX-PLAT-003 (error taxonomy), 004 (authentication provider port), 005 (authorizer port), 006 (policy source port) and 007 (flag source port) each defined a shared platform contract and none required an ADR.
- The package would become material, and would need an ADR, if it selected a vendor, added an import-policy registry or scanner policy, altered `platform/database`, or defined retry, timeout or reconciliation policy.

This is the owner's call, not the planner's. If the owner agrees, the decision (authority, date, reviewed SHA, rationale) is recorded in the Revision 5 plan and as a PR #61 comment. If the owner disagrees, a short ADR covering exactly the port and failure-code contract is written first and FIX-PLAT-008 waits for its acceptance.

### 7.3 PR #62, proposed ADR-0001 (provider SDK boundaries)
**Recommendation: park it.** Keep the PR open as a draft, add a comment that it is not a prerequisite for FIX-PLAT-008, and revisit when there is something to enforce: the first concrete adapter (FIX-DATA-004, R2 signed access, sequence 30) or the controller rule that `tests/architecture` already assigns to FIX-API-001. Today the only vendor SDK on `main` is `pg`, already server-only and already excluded from domains by `ARCH_DOMAIN_EXTERNAL_IMPORT`. A file-level SDK registry and a `./server` export convention would add maintenance with no current benefit. When the time comes, a much shorter ADR, or an extension of the architecture suite under the owning requirement, is likely to suffice.

Alternatives: close PR #62 with a pointer to this record (cleaner, loses nothing since the branch remains); or revise and accept it now (more process, no current payoff). Either way, acceptance is the owner's decision.

### 7.4 Smallest correct implementation scope (Revision 5)

| Item | Scope |
| --- | --- |
| Package | `platform/adapters`, `@fixora/platform-adapters`, extends `@fixora/tsconfig/library.json` (browser-safe, no Node.js types). Runtime dependency `@fixora/platform-errors` only (plus `@fixora/shared-types` if a type guard is needed). No vendor SDK, configuration section, logging sink, I/O, migration, event or endpoint |
| Root entry `.` | `ProviderCancellation { readonly aborted: boolean }` and `ProviderCallContext { correlationId; cancellation }` as structural types; four `defineError` codes in category `PROVIDER` (proposed `PROVIDER_UNAVAILABLE` retryable, `PROVIDER_REJECTED`, `PROVIDER_OUTCOME_UNKNOWN`, `PROVIDER_INVALID_RESPONSE` not retryable) each carrying an `outcome` detail of `not-applied` or `unknown`, so ambiguity never reads as success (Constitution section 23; Ecosystem specification); a `providerFailure(...)` helper that builds the `AppError` with log-safe fields only (provider and operation labels, code, outcome; never payloads, credentials or raw vendor errors); the written port convention (capability-named methods, Fixora-shaped inputs and outputs, implementation injected by the deployable's bootstrap, adapters translate SDK outcomes to these codes) |
| Test entry `./testing` | `createScriptedFake`: a FIFO of scripted outcomes, `callCount`, `reset()`, `TypeError` on an invalid fixture, no retention of inputs. Test-only by contract, exactly as `@fixora/platform-auth/testing` is today |
| Tests | AC-01: two implementations of one sample capability port substituted under an unchanged consumer. Taxonomy: the four definitions pass `defineError`. AC-03 negatives: invalid fixture rejected; exhausted fake throws; fake retains no input; a deliberate SDK-style import in a domain fixture is caught by the existing architecture suite. AC-04: every root check recorded at the implementation SHA |
| Optional enforcement | One `no-restricted-imports` pattern in `@fixora/eslint-config` forbidding `@fixora/*/testing` outside test files. Lint-time, deterministic, covers the existing auth entry too. Recommended (decision 3 covers it) |
| Documentation | `platform/adapters/README.md`; the `platform/README.md` row; Revision 5 plan and completion record in `docs/implementation/FIX-PLAT-008-plan.md`; requirement status set at merge |
| Explicitly out | SDK scanner or registry, `./server` convention, `pg` exception changes, retry or timeout policy, vendor selection, any change to `platform/database` |

Estimated size: under 600 lines including tests. The rolled-back implementation (`4d83bd1`) is reference material for pitfalls only; nothing is cherry-picked from it.

## 8. Sequencing and the first execution cycles

Order: cycle 0 (hygiene) first because it makes `main` green and the progress report truthful; then cycle 1 (FIX-PLAT-008); FIX-DEP-006 in parallel with cycle 1 if the owner approves pulling it forward from sequence 35 (it has no unmet dependency, the execution sequence allows controlled parallelism, and a Claude-led process without PR CI is running blind). FIX-EVT-001 follows; its historical branch is reference only.

### Cycle 0: main hygiene and reconciliation
- **Objective:** every root check green on `main`; progress report reconciled per Operating Manual section 24.
- **Dependencies:** none. **Branch:** `docs/reconcile-after-rollback` from `main`.
- **Scope:** fix the two ESLint errors; run Prettier on the ten PR #60 files; teach `scripts/progress-metrics.mjs` about governed rollbacks by adding a `rollbacks:` entry to the report's metrics block (for example `427a869=de82920`) and excluding commits in `git rev-list de82920..427a869^` from implementation evidence, with a unit test for the new behaviour; reconcile the report header (SHA, date), the change log (PRs #45 to #60, the rollback, this handover) and the next-requirement line.
- **Tests and review:** `pnpm lint`, `format:check`, `typecheck`, `test`, `test:architecture`, `build` all green locally; `node scripts/progress-metrics.mjs --check` clean; `/code-review` on the diff.
- **Human decisions:** go-ahead (decision 7). No architecture content.
- **Definition of Done:** merged to `main` by the owner with the evidence above in the PR body; `pnpm progress-site:build` passes on the reconciled report so the progress website republishes from `main`.

### Cycle 1: FIX-PLAT-008 provider adapter conventions
- **Objective:** the scope in section 7.4, delivered as working, tested code.
- **Dependencies:** FIX-REPO-003 (DONE). Decisions 1 and 3 recorded. Not dependent on PR #62.
- **Branch and PR:** the existing PR #61 branch `req/FIX-PLAT-008-phase1-current-main` (not the legacy name `req/FIX-PLAT-008`). Commit 1 replaces the plan with Revision 5; the owner records decisions as a PR comment; implementation commits follow; PR leaves draft.
- **Deliverables:** package, tests, READMEs, plan with completion record, requirement status.
- **Tests:** section 7.4 table; full root checks at the implementation SHA; `pnpm test:integration` and `db:validate` recorded as not applicable (no database change).
- **Review gates:** fresh-context Claude reviewer with the requirement, Constitution sections 14, 23, 30 and 31 and the diff; `/code-review`; `/security-review` (secret handling in failure details); owner review and merge.
- **Definition of Done:** the requirement's own Definition of Done; completion report per Operating Manual section 20; then a `docs/reconcile-after-FIX-PLAT-008` branch per section 24 that sets DONE, passes `progress-metrics --check` and `pnpm progress-site:build`, and is merged so the progress website republishes. The requirement is not reported as delivered until that reconciliation is on `main`.

**Standing rule for every requirement (owner instruction, 2026-10-31):** the Fixora Development Plan and Progress Report is updated and republished at every requirement delivery, following section 7 of the operating model. No requirement is reported as delivered without it.

### Cycle 2 (parallel, if approved): FIX-DEP-006 CI pipeline and protected main
- **Objective:** a root CI workflow on every PR running lint, format check, typecheck, architecture tests, unit tests and build; required-check configuration once branch protection is available.
- **Dependencies:** FIX-REPO-001, FIX-REPO-005 (DONE). Decision 6.
- **Scope note:** AC-01 ("a failed required gate blocks merge") can only be fully met with branch protection, which needs the GitHub plan change; without it the workflow still runs and the merge gate is process-only, and the plan must say so.

## 9. Decision register (all pending the owner)

| # | Decision | Recommended | Alternatives | What approval permits |
| --- | --- | --- | --- | --- |
| 1 | D0: FIX-PLAT-008 shared contract within the section 7.4 scope needs no ADR | Yes, no ADR, recorded in the plan and PR #61 | ADR first, then implement | Writing Revision 5 and starting implementation under decision 3 |
| 2 | PR #62 disposition | Park as draft with a comment | Close with pointer; revise and accept | Posting the comment; nothing merges |
| 3 | FIX-PLAT-008 scope and gate | Approve section 7.4; Revision 5 plan and implementation in one PR, owner reviews at the PR | Separate plan-approval round first | Implementation commits on the PR #61 branch |
| 4 | Review worker | `launchctl bootout` now; retirement PR for `scripts/review-worker` later | Leave loaded | Running the bootout command on this machine; opening the retirement PR |
| 5 | OpenAI Phase 1 review workflow | Keep as optional, owner-dispatched audit for ADRs and material architecture changes; propose retirement after two clean Claude-led cycles | Keep mandatory for every plan; retire immediately | No action now; a retirement PR later |
| 6 | Main protection and CI | Upgrade the GitHub plan so branch protection and required checks can be configured; pull FIX-DEP-006 forward to run in parallel with FIX-PLAT-008 | Process-only protection; keep FIX-DEP-006 at sequence 35 | Starting FIX-DEP-006 planning; the plan upgrade itself is the owner's action |
| 7 | Cycle 0 hygiene PR | Go ahead as routine engineering | Fold into another PR | Opening the `docs/reconcile-after-rollback` PR |
| 8 | Remove `Bash(gh pr merge:*)` from `.claude/settings.local.json` | Yes | Keep | Editing the local settings file |

Decisions 1, 3, 4 and 6 are the ones that unblock work. Decisions 2, 5, 7 and 8 are housekeeping.

## 10. Facts versus assumptions

**Verified:** everything in sections 3, 4, 5 and the first column of section 2 (commands in Appendix A). The eligibility set in section 2 was computed from the requirement files and the execution sequence.

**Assumptions, flagged:**
- That the owner still wants FIX-PLAT-008 next rather than FIX-DEP-006 first. Section 8 recommends both, in parallel.
- That the rollback in PR #59 was intended to discard the historical FIX-PLAT-008 and FIX-EVT-001 implementations as well as the ADR. The PR body and commit message state only "revert main to de82920 (state after PR #44)"; no reason is recorded in the repository.
- That the GitHub plan upgrade is acceptable spend. Branch protection is otherwise unavailable on a private repository under this account.
- That `pnpm test:integration` and `db:validate` pass; they were not run (no local database).

## Appendix A: commands run for this audit

```bash
git status --short; git remote -v; git fetch origin --prune
git rev-parse HEAD; git rev-parse origin/main; git branch -a
git merge --ff-only origin/main            # local main was behind, tree clean
gh pr list --state open --json ...; gh pr view 59 60 61 62
gh run list --limit 15; gh pr checks 61; gh pr checks 62
gh run download 41171833374 -n phase1-review  # latest OpenAI review and evidence JSON
gh api repos/PlaidwareSolutions/fixora-platform/branches/main/protection   # 403
gh api repos/PlaidwareSolutions/fixora-platform/rulesets                   # 403
pnpm install --frozen-lockfile; pnpm lint; pnpm format:check; pnpm typecheck
pnpm test:architecture; pnpm test; pnpm build
node scripts/progress-metrics.mjs --check
launchctl list | grep fixora; launchctl print gui/$(id -u)/com.fixora.phase1-review-worker
cat ~/Library/LaunchAgents/com.fixora.phase1-review-worker.plist
tail ~/Library/Logs/fixora-review-worker.log ~/Library/Logs/fixora-review-worker.err.log
cat ~/.local/state/fixora-review-worker/state.json
git show 4d83bd1 --stat; git show de8e738 --stat   # rolled-back implementations, reference only
```

Documents read: `CLAUDE.md`; Architecture Constitution sections 14, 30, 31, 33, 34; Operating Manual sections 3 to 7, 13, 20 to 24; Repository and Workspace Specification sections 6, 11 to 13; Day-4 architecture provider sections; Ecosystem domain specification; `tests/architecture/README.md` and rules; `platform/README.md`; `platform/errors`, `platform/auth`, `platform/database` manifests and entry points; FIX-PLAT-008 requirement and prompt; PR #61 plan (Revision 4, full text) and PR #62 ADR (full text); the OpenAI review JSON for run 41171833374; the progress report.
