# FIXORA
# Claude-Led Engineering Operating Model

**Status:** Accepted 2026-10-31; amended 2026-10-31 (delegated merges, section 2 step 8 and section 6); amended 2026-10-31 (plan decisions delegated, section 2 steps 3 and 8, sections 6 and 9); amended 2026-11-01 (infrastructure inside an approved budget and setup merged under the delegated rule, section 2 step 8; owner instruction in the Claude Code session of that day, recorded on PR #118); amended 2026-11-01 (live Now status, section 2 step 2 and section 7); amended 2026-11-01 (risk-tiered review depth, sections 3 and 5; owner request in the Claude Code session of that day; takes effect when the owner approves and merges its PR); amended 2026-11-01 (batched and tool-assisted reconciliation, sections 7 and 8; takes effect when the owner approves and merges its PR); amended 2026-11-01 (a failed smoke check after a deployable merge stops new work, section 2 step 9 and section 7; owner decision OD-DEP-007-07 recorded in `docs/implementation/FIX-DEP-007-plan.md`; takes effect when the owner approves and merges its PR); amended 2026-11-29 (the completing pull request marks its own requirement DONE and no reconciliation follows, sections 2, 5, 7, 8 and 9; owner decision recorded in `docs/01-business/founder-decisions/owner-decision-2026-11-29-done-in-completing-pr.md`; takes effect when the owner merges its PR); amended 2026-12-01 (parallel threads in a Claude project, CI as the integration and browser gate, three review tiers, whole-requirement sizing and a daily narrative refresh, new section 13, which wins over sections 1 to 12 where they differ; owner decision recorded in `docs/01-business/founder-decisions/owner-decision-2026-12-01-parallel-threads-and-tiered-gates.md`); amended 2027-01-01 (an exception to the stop after a failed smoke check, section 7; owner decision in the Claude Code session of that day). The product owner approved the handover recommendations, this model included, in the Claude Code session of 2026-10-31; the approval is recorded on PR #63. Material changes go through a PR and the same approval.
**Relationship to authority:** this document **supplements** the Claude Engineering Operating Manual (`claude-engineering-operating-manual.md`) and sits below it in the `CLAUDE.md` hierarchy. It adds a delivery workflow; it never overrides the Architecture Constitution, the Operating Manual, the Repository and Workspace Specification, requirement files or the execution sequence. Where this document and the Operating Manual differ, the Operating Manual wins and this document is corrected.
**Purpose:** let Claude Code own routine engineering end to end, in VS Code, with the product owner approving only material decisions and merges.

# 1. Roles

| Role | Held by | Decides |
| --- | --- | --- |
| Product owner | the founder | strategy, business, legal, commercial, founder-register decisions, ADR acceptance, sequence changes, infrastructure and spend, anything in section 6 |
| Engineering lead | Claude Code, the primary session | requirement selection within the sequence, plans, implementation, tests, reviews, PRs, merges of routine PRs under the section 2 step 8 conditions, progress records, escalation |
| Independent reviewer | a fresh-context Claude subagent per PR, plus the repository's deterministic checks | findings only; never approves its own or the implementer's work |
| Optional external auditor | the OpenAI Phase 1 review workflow, owner-dispatched | advisory findings on ADRs and material architecture changes only |

A Claude subagent is not an external model. Deterministic tests, CI and human decisions remain separate controls.

# 2. Lifecycle of one requirement

```text
select -> dependency check -> plan (short, decisions recorded) -> implement -> tests
-> independent review -> PR ready -> CI -> merge -> reconcile and publish progress -> next
```

Since 2026-11-29 (owner decision): `... -> independent review -> DONE and report in the same PR -> CI -> merge (publishes) -> next`. No reconciliation step follows the merge (section 7).

1. **Select.** Take the lowest-sequence requirement whose dependencies are all DONE on `main` (see `docs/execution/wave-0/backlog.md`). Running a second eligible requirement in parallel is allowed when the two touch disjoint packages and no shared contract is undecided; the owner approves any deviation from sequence order.
2. **Plan.** Create `req/<ID>-<short-title>` from `main`, push it and open its **draft PR** when work on the requirement begins, before research (live Now status, section 7). Write `docs/implementation/<ID>-plan.md` using the Operating Manual section 3 checklist, kept proportional to the requirement (a foundation package plan should fit in about 100 to 150 lines). The plan ends with a numbered decision list: each item states the recommended option, the alternatives and what adopting it permits. If the draft PR is not open yet, open it immediately.
3. **Decisions.** Since 2026-10-31 the owner no longer approves each plan (owner decision in the Claude Code session of that day, recorded on PR #74; before it, the owner's `Approved D1-Dn` comment was the Phase 2 authorization). The engineering lead adopts the recommended option of every decision in the plan, records that adoption in the plan's decision table and in the PR body, and proceeds to implementation at once, provided every decision stays inside the delegated boundary of section 6: it selects no vendor, invents no founder, legal or commercial threshold, meets no ADR trigger (Constitution section 31), and changes no sequence order, domain ownership, deployable, infrastructure, spend or security control. A decision outside that boundary is recorded as an open owner decision in the plan and the PR, the part of the work that depends on it stops, and the rest proceeds. The plan PR remains the place where the owner may object or redirect at any time; an objection reopens the decision, and the affected work is revised before merge or, if already merged, by a follow-up PR.
4. **Implement** only the approved scope on the same branch, tests alongside code, commit subjects starting with the requirement ID (Workspace Specification section 13). Material surprises stop the affected part and go back to the PR as a new decision.
5. **Verify** with every applicable root command (section 4) at the final commit. Record skipped or infrastructure-dependent checks explicitly. **Commit and push at every delivery point** (plan written, implementation verified, reconciliation done): delivered work never sits only on the local machine. Pushes go to the requirement, reconciliation or tooling branch, never to `main`.
6. **Review** per section 3. Resolve findings or record why not.
7. **Ready.** Convert the PR from draft with the body template in section 5. The branch updates the progress report **only for its own requirement**, to `IN PROGRESS` or `IMPLEMENTED / AWAITING MERGE`, naming the branch (Operating Manual section 24, branch rule).
8. **Merge.** Since 2026-10-31 the engineering lead merges a routine PR itself (owner instruction), with a merge commit and branch deletion, when all of the following hold: the CI gate is green on the exact head commit; the review stack of section 3 is recorded in the PR body; the PR is within a delegated scope (a requirement whose plan decisions are recorded under step 3, a reconciliation, or routine tooling). A PR that accepts an ADR, changes a governance document beyond recording a decision, changes the execution sequence, or touches infrastructure or spend is merged only after the owner's explicit approval on that PR. Since 2026-11-01 (owner instruction) an infrastructure PR that stays inside a budget, environment and setup the owner has already approved is routine and merged under this step; a PR that adds spend, raises a budget, creates a staging or production environment, or adds a kind of infrastructure the owner has not approved still needs that approval.
9. **Reconcile and publish** per section 7, before the next requirement starts; after a merge touching a deployable's watched paths, the next requirement also waits for a passing smoke check (section 7).

# 3. Review stack per PR

The plan (section 2 step 2) classifies the requirement into a **review tier** and states the reason; the PR body repeats both under `Independent review`. A PR without a requirement plan, such as a `tooling/` or `docs/reconcile-after-<ID>` PR, classifies itself the same way and states its tier and reason in the PR body.

- **HIGH:** the requirement touches security, authentication or authorisation, personal data, payments or money, infrastructure or spend, migrations or destructive data operations, or an external provider.
- **STANDARD:** none of those traits, for example documentation, tooling, presentation, or domain code without those traits.

When in doubt the tier is HIGH. Any reviewer may raise a STANDARD requirement to HIGH, and the owner may mark any requirement HIGH; a raised tier is not lowered again. The tier sets only the depth of the plan critique and of the independent review; CI, the root checks of section 4, live evidence and the merge conditions of section 2 step 8 are the same for both tiers.

| Check | When | Who |
| --- | --- | --- |
| Full root checks, output pasted in the PR body | every PR | engineering lead |
| Fresh-context critique of the plan for feasibility and governance | every requirement plan. HIGH: two critiques, one per lens; STANDARD: one critique covering both | independent reviewer |
| Fresh-context reviewer subagent given the requirement file, the relevant Constitution sections and the diff, asked for architecture compliance, acceptance criteria, failure paths, security, data ownership, test quality, missing negatives and scope creep; each finding is checked by a separate verifier before it is applied or dismissed | every code PR. HIGH: three or more review lenses chosen for the requirement, with an adversarial verifier per finding; STANDARD: one lens covering all of these, with verification | independent reviewer |
| `/code-review` | every code PR | engineering lead |
| `/security-review` | any PR touching auth, secrets, configuration, data access, deployment or external calls | engineering lead |
| CI on the PR | every PR once FIX-DEP-006 exists; until then the local run is the evidence | repository |
| OpenAI Phase 1 review | only for ADRs and material architecture changes, when the owner dispatches it | optional auditor |

# 4. Commands that count as evidence

```text
pnpm lint            pnpm format:check      pnpm typecheck
pnpm test:architecture   pnpm test           pnpm build
pnpm test:integration (needs DATABASE_URL)   pnpm db:validate (needs DATABASE_URL)
pnpm test:contract / pnpm test:e2e (when a package defines them)
pnpm secrets:scan and pnpm bundles:check (already part of lint and the architecture suite)
node scripts/progress-metrics.mjs --check    pnpm progress-site:build
```

A result is claimed only when the command ran on the commit named in the PR. A command that does not exist yet is reported as such. `pnpm secrets:scan` (inside `pnpm lint`) reads the git index, not the working tree: stage new files before the final local run, or the scan passes on a file CI will refuse (learned on the first CI run of FIX-DEP-006).

# 5. Pull request body template

```text
Requirement: FIX-XXX-NNN <title>            Phase: plan | implementation | reconciliation
Summary:
Files changed:
Architecture impact:                        (none | describe; ADR needed yes/no and why)
Decisions recorded:                         (D1..Dn, approval comment link)
Checks run at <commit SHA>:                 (one line per command, PASS/FAIL/not applicable with reason)
Independent review:                         (review tier and reason; reviewer findings and resolution)
Security implications:
ADR status:                                 (accepted ADRs relied on; proposed ADRs, none assumed)
Unresolved decisions:
Known limitations:
Deployment / configuration considerations:
Progress report:                            updated for this requirement | not affected (reason)
```

Amended 2026-11-29 (owner decision): the PR that completes its requirement sets it to `DONE` itself and updates the report (section 7); `Progress report:` then reads `updated: DONE in this PR`. A PR that does not complete its requirement never sets it to `DONE`. Earlier text, superseded for completing PRs: "The implementation PR never sets its own requirement to `DONE`; the reconciliation PR does, after merge."

# 6. Permission boundaries

**Delegated to the engineering lead:** reading the repository and GitHub; planning; adopting the recommended option of each plan decision that stays inside this delegated boundary (section 2 step 3); creating branches; writing plans and implementation records; implementing within a requirement scope so decided; running local checks; fixing tests and CI; reviews; committing and pushing to non-`main` branches at every delivery point; opening and updating draft PRs; progress-report updates under section 24 rules; preparing deployment configuration for review.

**Reserved to the owner:** merging a PR that accepts an ADR, changes a governance document beyond recording a decision, or changes the execution sequence (routine PRs are merged by the engineering lead under section 2 step 8); accepting an ADR or materially changing architecture; adding a deployable, database, queue or major technology; changing domain ownership or sequence order; founder, legal, commercial or safety policy; production credentials, deployments and destructive data operations; deleting branches or history; disabling controls or bypassing checks; external spend; starting or stopping unattended automation (including the local review worker); anything listed in Operating Manual sections 5, 6 and 22.

The engineering lead merges only after the gate is green on the exact head commit; while branch protection is unavailable, this discipline is the merge gate.

# 7. Progress reporting and publication: mandatory at every delivery

The Fixora Development Plan and Progress Report (`docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`) is updated and republished **every time a requirement is delivered**. This is part of the requirement's Definition of Done, not an afterthought.

**Amended 2026-11-29 (owner decision; design in `docs/implementation/done-in-completing-pr-plan.md`).** Steps 1, 2 and 4 below and the batched-reconciliation paragraph are superseded for every requirement completed after that date by Operating Manual section 24, "Completing pull request": the completing PR, after merging current `main`, sets `**Status:** DONE`, runs `node scripts/reconcile.mjs --sync --pr <N>` with the number of the pull request that merges to `main` (the batch pull request when there is one; the command writes `completed by pull request #N on <today>` on its ledger rows and every computed value), then `node scripts/progress-metrics.mjs --check` and `pnpm progress-site:build` (step 3), and pastes both outputs in its body. Its merge publishes the report (step 5); no `docs/reconcile-after-<ID>` branch is created. If `main` moves and the report conflicts: `git merge origin/main`, `node scripts/reconcile.mjs --sync`. Immediately before merging, the merge tooling calls `node scripts/pre-merge-check.mjs` on the pull request merged with current `main`; exit 1 means sync, push and wait for CI on that head (Operating Manual section 24, step 5). Batch members are merged only through their batch PR, never individually. A batch assembler runs `--sync --pr <batch PR>` once after opening the batch PR. **Default until the owner answers plan question Q1, not a decision:** the narrative cells are refreshed by the engineering lead in a batched documents-only PR at least once a day while requirements complete; nothing waits on that PR. The Now block's `reconcile` step is no longer used for completed requirements. The steps as they stood before:

1. **On the requirement branch** (implementation PR): set the requirement's own row to `IN PROGRESS` when implementation starts and to `IMPLEMENTED / AWAITING MERGE` when the PR is ready, naming the branch. Nothing else in the report changes on a feature branch.
2. **Immediately after the merge**, before any other requirement's implementation begins, create `docs/reconcile-after-<ID>` from the updated `main` and follow Operating Manual section 24 step by step: update local `main`; run `node scripts/progress-metrics.mjs`; set the requirement to `DONE` in the dashboard and the current wave ledger with its dated merge evidence, refresh the recent and next requirements, and add its completed-work entry; update Last Completed, Current Requirement and Next Requirement; update counts, the claims block and the change log, moving the oldest kept entry to the archive; record the `main` commit SHA and the date in the header; confirm with `node scripts/progress-metrics.mjs --check`.
3. **Build the site locally** with `pnpm progress-site:build`. The renderer fails closed on Markdown it does not support, so a failing build means the report must be fixed before the PR is opened.
4. Commit and push the reconciliation branch, then open the reconciliation PR with the template in section 5 and the `--check` and build output in the body; merge it once the gate is green (section 2 step 8).
5. **Publication happens on merge:** Cloudflare Workers Builds rebuilds `fixora-progress-site` from `main` (`pnpm progress-site:build`, then `wrangler deploy` with `scripts/progress-site/wrangler.jsonc`). The engineering lead confirms the published page shows the new `main` SHA in its masthead and records that in the completion report line `Progress report: updated and published`. If the automatic build is not configured or fails, the engineering lead says so in the completion report and asks the owner to trigger or fix the deployment; the requirement is not reported as delivered until the report on `main` is current. The page's "Live activity" section (Operating Manual section 24, "Published view") reads "Report matches main" once the reconciliation merge is published; until then it reads "main is N commits ahead of the report", which is expected between a merge and its reconciliation and is not a defect.

Also update `docs/execution/wave-0/backlog.md` in the same reconciliation PR (status, evidence, next action).

**Batched and tool-assisted reconciliation.** Once the owner approves and merges the PR that adds this paragraph, one reconciliation PR may cover every requirement merged since the last reconciliation when several land close together; it is still opened immediately after those merges and before the next requirement's implementation begins, it never waits for a PR that has not yet merged, and its branch is named after the newest merged requirement. The mechanical parts are produced by the repository tool once it is merged (until then by hand) and the narrative parts are written and reviewed by the engineering lead, as Operating Manual section 24 ("Post-merge freshness rule") sets out; steps 2 to 5 above otherwise apply unchanged.

**Live Now status.** Since 2026-11-01 (owner decision in the Claude Code session of that day) the draft PR is open from the start of the requirement's work, and the engineering lead keeps the `fixora-now` status block in its description current at every step change (research, plan, implement, checks, review, fixes, ready, merge, reconcile, or waiting with the question the owner must answer) with `node scripts/progress-site/now.mjs`. After the merge the block continues on the reconciliation PR with step `reconcile`, because the progress site reads open PRs only. The site shows the newest block as its "Now" tile and marks it stale after four hours without an update (`scripts/progress-site/README.md`, "The Now tile"). The block is a working note, not a requirement lifecycle status; the report on `main` stays authoritative.

**Smoke check after each deployable merge.** Owner decision OD-DEP-007-07 (`docs/implementation/FIX-DEP-007-plan.md`): after every merge to `main` that touches a deployable's watched paths, whatever kind of PR it was, the engineering lead runs `node scripts/railway/smoke.mjs` for Development and for Staging (`deploy/railway/README.md`) and posts both outputs as a comment on the merged PR before the next requirement starts; a result that names a newer commit as superseding the target is rerun for that commit, and the rerun's result counts. If either result is a failure (exit 1) or ambiguous (exit 2), no new requirement starts and no other merge touching a deployable's watched paths happens, except the PR that fixes or reverts the cause, until the cause is fixed or reverted and a rerun passes (exit 0) in both environments. Meanwhile the Now status shows step `fixes`, or `waiting` with the question when the owner must answer or act, and a PR carrying such a question gets the `needs-owner` label.

**Exception to the stop (owner decision of 2027-01-01, in the Claude Code session of that day).** While the Development hosts of the two staff sites do not exist, smoke failures that are limited to those hosts do not stop merges or new requirements. Any other failure on Development, and any failure or ambiguous result on Staging, still does. Both outputs are posted as before. The exception ends when those hosts exist.

The report remains a derived management view: it never changes architecture, requirements, sequencing or policy, and it is never edited to look better.

# 8. Branches and pull requests

- `main` is the only long-lived branch. Everything else is `req/<ID>-<short-title>`, `adr/ADR-NNNN-<short-title>`, `docs/reconcile-after-<ID>` or `tooling/<short-title>`, created from current `main` and deleted after merge by the owner. Since 2026-11-29 `docs/reconcile-after-<ID>` is not created for a completed requirement (section 7); a batched narrative refresh uses `docs/progress-narrative-<date>`.
- One requirement per PR (a reconciliation PR may cover several merged requirements, section 7). Plan and implementation share one PR and one branch. Unrelated changes never share a PR.
- Historical branches from before the 2026-10-31 rollback are reference material; nothing is cherry-picked from them without the owner's approval.
- The bare branch name `req/FIX-PLAT-008` is not used while the local review worker remains loaded (it watches that name).
- Protect `main` with required checks as soon as the GitHub plan allows it (FIX-DEP-006). Until then, protection is this process.

# 9. Recovery after an interrupted session

A new session restores state from the repository in this order, in under five minutes:

1. `git fetch origin --prune`; `git log --oneline -5 origin/main`; `gh pr list --state open`.
2. The progress report header and section 2 (current and next requirement, blockers).
3. `docs/execution/wave-0/backlog.md` for eligibility, and the open PR's plan decision list for the current requirement (adopted by the engineering lead under section 2 step 3, or, for plans before 2026-10-31, the owner's approval comment).
4. `node scripts/progress-metrics.mjs --check` to confirm the report agrees with the checked tree (since 2026-11-29 a finding that `main` itself has is printed as inherited; on `main` it fails, and `node scripts/reconcile.mjs --sync` repairs it).

No state lives only in a conversation. Claude's auto-memory holds pointers and preferences, never facts the repository already records.

# 10. Subagents

Use a subagent when it buys independence or parallelism: the fresh-context reviewer, a security review, an exploration of an unfamiliar area, or a second eligible requirement in disjoint packages. Do not use subagents for routine edits. Two agents never define the same contract, schema, endpoint or event; freeze the shared contract first or give one agent ownership (Operating Manual section 21).

# 11. Transition from the previous workflow

| Component | Disposition under this model |
| --- | --- |
| OpenAI Phase 1 review workflow (`.github/workflows/engineering-phase1-review.yml`) | kept, optional, owner-dispatched for ADRs and material architecture changes; a retirement PR is proposed after two Claude-led requirement cycles have merged cleanly |
| Pinned Git evidence collector and planning-document validator (`scripts/engineering-control/`) | kept; the planning-document check keeps running on `docs/implementation/**` and `docs/adr/**` |
| Local review worker (`scripts/review-worker/`, launchd agent `com.fixora.phase1-review-worker`) | boot out with the owner's approval; remove the scripts and the CI syntax step in a controlled retirement PR; never reactivated by this model |
| Cross-model plan revision loops | replaced by the decision list in the plan PR and the section 3 review stack |

# 12. Adoption

The owner approves this model by comment on its PR. On approval the status line above changes to `Accepted <date>` in a follow-up commit, and `CLAUDE.md` gains one line pointing here under Process. Material changes to this document go through the same PR-and-approval path.

# 13. Parallel threads (amended 2026-12-01)

Owner decision: `docs/01-business/founder-decisions/owner-decision-2026-12-01-parallel-threads-and-tiered-gates.md`. Where this section and sections 1 to 12 differ, this section wins.

## 13.1 Roles

| Role | Held by | Does |
| --- | --- | --- |
| Coordinator | the project's coordinator session | keeps the lane board; starts and stops threads; reserves migration numbers and system-actor registry versions in expected merge order; merges one pull request at a time; waits for `main`'s CI and confirms the deployment before the next merge; batches owner questions once a day; the only editor of the progress report narrative |
| Lane thread | one thread per lane | plans, builds, runs the local checks of 13.2, opens a draft pull request, marks it ready, fixes CI and review findings, reports "ready to merge" to the coordinator |
| Owner | the founder | answers the daily question batch; decisions reserved by section 6 and the owner decision above |

At most five build threads run at once. One thread owns each client application (`apps/homeowner`, `apps/technician`, `apps/contractor`, `apps/operations`, `apps/management`) and each domain package at a time. `apps/api` composition is shared: a thread merges `main` in before marking its pull request ready.

## 13.2 Gates

- **Local (thread):** the affected lint, typecheck and unit checks (`pnpm turbo run lint typecheck test --affected` or an explicit `--filter`), plus `pnpm format:check`. Integration and browser suites run where the container can run them, otherwise in CI.
- **Pull request CI:** draft pull requests do not run CI. A ready pull request may run affected suites only; any doubt about scope runs everything.
- **`main` CI:** always the full run, never cancelled by a later merge. A red `main` stops merges until it is fixed or reverted (revert first).
- **Trains:** only for branches that must land together (a shared migration, a stacked dependency).

## 13.3 Review tiers (replaces the two tiers of section 3)

| Tier | Applies to | Plan | Review |
| --- | --- | --- | --- |
| HIGH | authorization, audit, money, staff reads of personal data, CI or deployment controls, migrations that change existing data, external providers | full plan file | independent reviewer, fix rounds until no blocker or major, each new rule broken by hand once |
| STANDARD | new domain commands, routes, consumers, screens | short plan file | one independent review pass; blockers and majors fixed |
| LIGHT | copy, tests only, documentation, behavior-preserving refactors | none | self-review |

When in doubt the tier is the higher one.

## 13.4 Collisions

1. Migration numbers stay gapless. A branch whose reserved number is overtaken renumbers its unmerged migration before merging; applied migrations never change.
2. Generated files (contracts, count pins) are regenerated after merging `main`, never merged by hand.
3. Registers are cited by id, never by section number.

## 13.5 Sizing and reporting

- A requirement merges whole; later work is a new row. Rows already split keep their parts.
- The completing pull request sets DONE and runs `node scripts/reconcile.mjs --sync --pr <N>` (section 7 as amended 2026-11-29). The narrative cells are refreshed by the coordinator once a day in a documentation pull request while requirements complete.

## 13.6 Merge queue (amended 2026-12-01)

Owner go-ahead and decision of 2026-12-01: a queue of our own in GitHub Actions. Design, security and setup: `docs/implementation/merge-queue-2026-12.md`. This subsection applies once the `MERGE_QUEUE_TOKEN` secret exists; until then 13.1 and 13.4 apply as written.

- **Queueing (lane thread):** when the pull request is ready (not a draft), reviewed for its tier and free of conflicts with `main`, add the `queue` label: `gh api -X POST repos/{owner}/{repo}/issues/<N>/labels -f 'labels[]=queue'`. The lane does not wait for `main` to be idle and does not merge by hand.
- **What the queue does:** one pull request at a time, oldest label first, it merges `main` into the branch, waits for that CI run and for `main`'s own run, and merges the pull request (merge commit) only when CI passed on a head that contains the current, green `main`. While `main` is red it pauses.
- **Ejected entry:** the queue removes the label and comments why. A duplicate or missing migration version (`MIGRATION_VERSION_DUPLICATE`, `MIGRATION_VERSION_GAP`) or a registry conflict means another lane merged first: merge `main`, take the next free number, regenerate generated files (13.4 item 2), push, wait for green and label again. A failure in code the lane did not touch: re-run the failed jobs (`gh api -X POST repos/{owner}/{repo}/actions/runs/<run_id>/rerun-failed-jobs`), label again (the queue waits for the re-run), and report it to the coordinator if it fails twice; the lane that owns the failing test fixes it. A draft or a conflict: fix it and label again. A conflict only in the progress report is not ejected: the queue merges `main` into the branch, resolves the report with `node scripts/reconcile.mjs --sync`, pushes and merges once CI passes (amended 2026-12-01); it ejects only when reconcile refuses the conflict, which then needs a hand resolution. Ready entries are tested two to six at a time on a combined head (a `merge-queue/batch-<numbers>` pull request opened by the queue; lanes leave it alone); a failed batch sends its members through one at a time, so an ejection still names the branch at fault. Groups of up to six since 2027-01-01 (three before), recommended option taken under the part-owner's standing instruction; the checks are unchanged.
- **Numbers:** migration numbers and registry versions are no longer reserved by the coordinator. Each branch takes the next free number on `main` and renumbers only when the queue ejects it.
- **Red `main`:** the fix or revert is merged by hand (13.2); for a flake, or a cancelled or missing `main` run, re-run `main`'s CI instead. The queue resumes on the next green `main` run.
- **Coordinator:** no longer merges one pull request at a time. It watches the queue and `main`, and confirms deployment (smoke) per day rather than per merge.
- **Reporting:** a lane reports "queued" with the pull request link, and "merged" or "ejected" when the queue finishes with it. The completing pull request still sets DONE in its own diff (13.5); its ledger row names its own number, which does not change in the queue.
