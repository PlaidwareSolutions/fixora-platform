# DONE in the completing pull request: plan and implementation record

| Record | |
| --- | --- |
| Kind | Governance and tooling change (not a catalog requirement) |
| Branch | `governance/done-in-completing-pr`, from `origin/main` at `1a67c14a` |
| Decision | The owner, 2026-11-29: "yes to all three, go ahead"; the first of the three: "Let a pull request mark its own requirement DONE, instead of a separate reconciliation after merge. Removes the 'everything fails until reconciled' window and one CI cycle per requirement. Changes your governance rule that DONE is only set after merge". Recorded in `docs/01-business/founder-decisions/owner-decision-2026-11-29-done-in-completing-pr.md` |
| Merge | Governance change: `needs-owner` label, merged by the owner |

## 1. The problem, as the tooling stands at `1a67c14a`

- `scripts/progress-metrics.mjs` reads the plan (catalog, requirement files, sequences) from the working tree and the evidence (each requirement's status, commit reachability, accepted ADRs, the main SHA) from `origin/main`. DONE needs `**Status:** DONE` on main and an implementation commit reachable from main, so a branch can never be DONE; a tree DONE is only "awaiting merge".
- The claims block cites `main_sha`, and `--check` fails `PROGRESS_REPORT_STALE` the moment any pull request merges, because the report can never cite the commit that contains it.
- `MERGED_COMMIT_WITHOUT_DONE_STATUS` and `DONE_WITHOUT_REACHABLE_COMMIT` are evaluated against main. The real-repository test (`scripts/progress-metrics.test.mjs`, run by `pnpm test` in CI on every pull request, documentation-only ones included) asserts that the discrepancy list is empty, so a merged state that main's statuses deny fails every later pull request until a reconciliation repairs it (the FIX-HO-017 merge of #468, status `P...`, on 2026-11-28).
- The reconciliation is a separate pull request with its own one-hour CI run after every completing merge, and lanes must not push meanwhile.
- `--check` itself is not run by CI; the lead runs it by hand. Counts in sections 3 and 5 are hand-written; the site (`scripts/progress-site/derive.mjs`) cross-checks the roadmap against the claims block and requires every DONE ledger row to carry exactly one `merged via pull request #N on YYYY-MM-DD`.

## 2. Design

### D1. Evidence of completion before the merge exists

A completing pull request cannot know its merge commit or merge date. The rule:

- The requirement file says `**Status:** DONE` (bare, nothing after it, see D3).
- The requirement's existing ledger row says `DONE` with the evidence `completed by pull request #N on YYYY-MM-DD`, where N is the pull request's own number and the date is the UTC date the pull request sets DONE. It never names a merge commit and never says "merged via". Facts about the work (migrations, reviews) may follow, as today.
- The merge commit and the date DONE reached `main` are **derived, never hand-written**: `node scripts/progress-metrics.mjs --json` lists for every DONE requirement the commit on `main`'s first-parent history that set its status to DONE (`completions`: commit, date, pull request number when the commit is a `Merge pull request #N` merge), and the summary prints the newest. On the branch the completion is reported as `pending` (it exists only in this tree), so nothing writes a placeholder SHA.
- After the merge, `--check` cross-checks the ledger: if the merge that set DONE on the first-parent history names pull request #M and the ledger row says #N with M not N, `PROGRESS_COMPLETION_PR_MISMATCH`. The merge-commit subject is used only as this cross-check, never as evidence of DONE (DONE stays status plus implementation commit, section 24).
- The site accepts `completed by pull request #N on YYYY-MM-DD` as a dated evidence entry beside the historic `merged via pull request #N on YYYY-MM-DD`; exactly one dated entry per DONE row, as before. Historic rows are not rewritten.

Rejected: writing the expected merge date (a guess that is false whenever the merge slips a day); an automated follow-up commit on `main` (needs a bot with write access, which is unattended automation reserved to the owner, and it would bring back one extra CI cycle).

### D2. Computed claims on a branch and on main

The block becomes a pure function of the commit being checked (its tree and its history), so what CI validates on the pull request is exactly what lands on `main`:

- **Evidence ref = the commit being checked (`HEAD`)**, not `origin/main`. DONE means: the requirement file in the tree is DONE and an implementation commit for it is reachable from `HEAD` (rollbacks and `not_implementation` declarations still excluded). On `main` this is the old rule word for word (tree, `HEAD` and main are one commit). On a pull request it is what the merge will make true; in CI the checked commit is GitHub's merge of the pull request into current `main`. Accepted ADRs for `next` are read from `HEAD` too.
- **Fully computed fields**, written only by `node scripts/reconcile.mjs --sync` and compared with a fresh computation by `--check` and by a new CI test (D2 test below): `catalog_total`, `wave_totals`, `wave_0_done`, `total_done`, `done`, `in_progress`, `awaiting_merge`, `blocked`, `next`, `last_completed`, and the "N / M" counts of every wave row in section 3 (dashboard) and section 5 (roadmap). Previously `catalog_total`, `wave_totals` and `wave_0_done` and all visible counts but Wave 0 were hand-edited.
- **`last_completed`** is the DONE requirement whose status most recently became DONE on the first-parent history (ties within one commit: the newest implementation commit), computed as if the branch were merged: the branch's own completions first, then `main`'s first-parent history from the merge base. The old definition (newest implementation commit) changed whenever any later commit carried a DONE requirement's ID.
- **`main_sha` changes meaning:** the `main` commit the block was last synchronised from (the merge base of the branch and `main` when `--sync` ran). It is no longer compared with the tip of `main`. `--check` requires it to be a real commit that is an ancestor of both `HEAD` and `main` (`PROGRESS_BASE_INVALID`), and the "As of `main` commit" identity row to cite the same SHA (`PROGRESS_AS_OF_MISMATCH`). `--sync` changes it only when it changes some computed value, so a pull request that changes no status does not touch the line.
- **Two completing pull requests in a row.** A and B both start from `main` M0; both change `done:` and `total_done:`. When A merges, B conflicts on those lines (git refuses), so B cannot merge with a stale block; `node scripts/reconcile.mjs --sync` after `git merge origin/main` resolves conflicts that lie only in computed lines and recomputes (D4). **Corrected in the review of #520:** a textually clean merge whose combination is wrong (B changed a sequence that moves `next` only together with A's completion) is caught by B's CI only if that CI ran on a merge with the current `main`; GitHub does not re-run a green pull request when `main` moves. The remedy is the pre-merge step of section 3: `node scripts/pre-merge-check.mjs` on the pull request merged with current `main` (exit 1 when the report would change). It is enforced when the lead's merge tooling calls it (the coordinator wires it into the local merge watcher); the repository provides and tests the script, and cannot itself stop a merge done another way. One completing merge at a time; if that step is skipped and the combination is wrong, `main`'s push run fails and the next `--sync` repairs it.
- **Main drift never fails other pull requests.** (Also: a finding the merge base's own state has is inherited, and a merge in progress is checked with `MERGE_HEAD`; see section 6.) If `main` itself ever carries a block that disagrees with its own tree (a clean but wrong merge, a hand edit), the push run on `main` fails, and on every pull request a finding that `main`'s own state also produces, with the same code and message, is reported as `inherited from main` and does not fail the run. A pull request that changes any computed value has fresh findings and fails until it syncs. This replaces the old protection (every pull request failed) with: `main` fails, the next `--sync` repairs it, nobody else is blocked. It is not a weakening: the same findings are enforced on `main`, where they belong.

**Finding codes.**

| Code | Before | After |
| --- | --- | --- |
| `PROGRESS_REPORT_STALE` | `main_sha` differs from the tip of main; header lacks the SHA | **Removed.** Replaced by `PROGRESS_BASE_INVALID` and `PROGRESS_AS_OF_MISMATCH`; the counts themselves are checked against the tree at every commit, so a stale SHA no longer means stale counts |
| `PROGRESS_BASE_INVALID` | - | **New.** `main_sha` is not a commit reachable from both `HEAD` and `main` (a fabricated, placeholder or branch-only SHA), or (review round) it moves back past the `main_sha` cited at the comparison point |
| `PROGRESS_AS_OF_MISMATCH` | - | **New.** The "As of `main` commit" row is missing or cites another SHA than `main_sha` |
| `PROGRESS_COUNT_MISMATCH` | totals vs main evidence; Wave 0 visible count | **Meaning changed** (vs the checked tree) and **extended** to every section 3 and section 5 wave row |
| `PROGRESS_DONE_MISMATCH`, `PROGRESS_STATUS_MISMATCH`, `PROGRESS_NEXT_MISMATCH` | vs main | **Meaning changed:** vs the checked tree and `HEAD` |
| `PROGRESS_FALSE_DONE` | claimed DONE, not merged DONE on main | **Meaning changed:** claimed DONE, not DONE with a reachable implementation commit in the checked commit |
| `PROGRESS_COMPLETION_PR_MISMATCH` | - | **New.** D1 ledger cross-check after the merge |
| `PROGRESS_LEDGER_EVIDENCE_MISSING` | - | **New (review round).** A requirement this change makes DONE has no DONE ledger row with `completed by pull request #N on YYYY-MM-DD`; the message names `--sync --pr <N>` |
| `PROGRESS_LEDGER_DATE_INVALID` | - | **New (review round; bound corrected in the re-review).** That date (the day `--sync --pr` wrote the row) is not a calendar date, is after today (UTC), or is after the merge that set DONE on `main` |
| `PROGRESS_CLAIMS_BLOCK_MISSING` | | unchanged |
| `DONE_WITHOUT_REACHABLE_COMMIT` | DONE on main, no implementation commit reachable from main | **Strengthened:** DONE in the tree, none reachable from `HEAD`; fires on the pull request instead of passing silently as "awaiting merge"; on `main` unchanged |
| `MERGED_COMMIT_WITHOUT_DONE_STATUS` | commit reachable from main, main status READY (with the closure-in-flight exception) | **Meaning changed:** an implementation commit reachable from `HEAD` while the tree says READY (or anything but DONE, IN_PROGRESS, BLOCKED). It now fails the pull request that adds the commit, before the merge, so it can no longer appear on `main` afterwards; the closure-in-flight exception is no longer needed and is removed |
| `DONE_WITHOUT_PLAN_RECORD` | - | **New.** A DONE requirement has no `docs/implementation/<ID>-plan.md` in the tree (all 160 DONE today have one) |
| `DONE_WITHOUT_CODE_COMMIT` | - | **New.** A requirement this change makes DONE has no implementation commit that changes anything outside `docs/` |
| `DONE_STATUS_QUALIFIED` | - | **New.** A requirement this change makes DONE has text after `**Status:** DONE` |
| `NOT_IN_CATALOG`, `DUPLICATE_REQUIREMENT_FILE`, `DONE_REQUIREMENT_FILE_MISSING`, `REQUIREMENT_FILE_MISSING` | | unchanged (deletions still checked against main) |
| `ROLLBACK_INVALID`, `NOT_IMPLEMENTATION_INVALID` | reachable from main | reachable from `HEAD` (identical on main) |

"This change" (`DONE_WITHOUT_CODE_COMMIT`, `DONE_STATUS_QUALIFIED`) means DONE in the tree and not DONE at the comparison point: the merge base with `main` on a branch, the first parent on `main`. Historic DONE rows (FIX-SUP-006's only ID-prefixed commit is documents only; FIX-SEC-004 says `DONE (Parts 1 and 3 ...)`) are not re-judged.

### D1 amendment (review of #520, MAJOR): the number of the pull request that merges

The project merges batches: several requirement branches merged into one batch branch and one batch pull request #B merged to `main`. The requirement's own pull request is then marked merged by GitHub, but its merge commit is not on `main`'s first-parent history. Lead ruling, applied: the ledger row carries the number of the pull request that **merges to `main`** (the batch pull request when there is one); the requirement's own pull request may be named in the evidence text. `node scripts/reconcile.mjs --sync --pr <N>` writes `completed by pull request #N on <today>` on every ledger row of every requirement the branch makes DONE, so a batch assembler runs it once after opening the batch pull request; without `--pr` the number is left alone and the check names the command. `--sync` is never blocked by an inherited finding: they are left out of its verification and printed. The cross-check is not done for squash merges (the repository uses merge commits; a squash merge's single-parent commit is never compared). A push run on `main` that has fetched a newer `origin/main` than the commit it checks treats itself as a branch (inherited findings apply), as does a run with uncommitted edits on top of `main`.

### D3. What still guards against a false DONE

- **A DONE whose diff does not contain the implementation:** DONE needs an implementation commit reachable from the checked commit (`DONE_WITHOUT_REACHABLE_COMMIT`), and a requirement made DONE by this change needs one **among this change's own commits** (reachable from the checked commit, not from the comparison point) that touches something outside `docs/` (`DONE_WITHOUT_CODE_COMMIT`; review of #520 minor 1), so neither a documents-only status flip nor a later flip relying on Part 1's merged code passes. The remaining limit, stated honestly: a one-line change outside `docs/` in a commit with the requirement's ID still satisfies the rule; whether the scope is complete is the reviewer's judgement. A documents-only commit can still be declared `not_implementation` and then does not count.
- **A DONE for a requirement only partly built (Parts):** the new DONE must be bare (`DONE_STATUS_QUALIFIED` refuses `DONE (Part 1 ...)`); a Part pull request keeps `IN PROGRESS`. Whether the scope is complete is the reviewer's judgement against the acceptance criteria, as before; the tooling cannot read scope.
- **A pull request closed unmerged:** its DONE lives only in its own tree, which never reaches `main`; nothing survives on `main`. On `main`, `DONE_WITHOUT_REACHABLE_COMMIT` stays fully enforced: a DONE there without an implementation commit in `main`'s history fails the push run.
- **DONE without a plan record:** `DONE_WITHOUT_PLAN_RECORD`.
- **Deleting evidence:** unchanged; a requirement file deleted in the tree is still checked against main.
- **Review:** the completing pull request is reviewed and CI-gated as today; DONE is now part of what the reviewer reads.

### D4. Who edits `docs/progress`, and conflicts

Each completing pull request edits the report; no separate reconciliation follows.

| Edit | Per completing pull request |
| --- | --- |
| Requirement file `**Status:** DONE` | required |
| Its ledger row: `DONE`, `completed by pull request #N on YYYY-MM-DD`, N the pull request that merges to `main` | required, written by `node scripts/reconcile.mjs --sync --pr <N>` |
| Claims block, "As of", "Last updated", section 3 and 5 counts | required, by `node scripts/reconcile.mjs --sync` only, never by hand |
| "Prepared on", "Last completed requirement", "Current requirement", "Next requirement", "Current wave", the dashboard's focus and milestone cells, section 4, section 9 prose, the change log, Appendix E, `next_step`, the lanes table | optional (see the question below) |

- `--sync` writes "Last updated" to the UTC date of the run, never earlier than the value present, and only when another computed value changes; two pull requests synced the same day write the same line.
- Concurrent completing pull requests still conflict on the computed lines (every one changes `done:`). The one-command repair: `git merge origin/main`, then `node scripts/reconcile.mjs --sync`, which resolves a conflict whose two sides consist only of computed lines (claims keys other than `rollbacks`, `not_implementation` and `next_step`; the "As of" and "Last updated" rows; section 3 and 5 wave rows that differ only in their counts) and recomputes. Any other conflict (two ledger rows side by side, narrative cells) is refused with its line number, for a person to resolve.
- **Narrative cells (conservative default, owner question Q1).** The narrative stays in the report and is still maintained, but is not required in each completing pull request (requiring it makes every pair of completing pull requests conflict on the same prose lines). The lead refreshes the narrative in a batched documents-only pull request at least once a day while requirements are completing (the manifest form of `scripts/reconcile.mjs`, unchanged). Nothing in CI depends on it, so a pending refresh blocks nobody. Until the owner answers Q1 nothing is dropped.

### D5. Rule text

Dated amendments citing the owner's decision of 2026-11-29: `CLAUDE.md` (Process, "DONE there means ..."), Operating Manual section 24 (lifecycle, Branch rule, Post-merge freshness rule, Published view), the operating model (section 5 last line, section 7 steps 1 to 5, section 9 step 4), Appendix G of the report. The earlier text is kept and marked superseded where the precedent requires a dated amendment rather than a rewrite.

### D6. The progress site

`derive.mjs` accepts `completed by pull request #N on YYYY-MM-DD` as the one dated evidence entry; nothing else in the site changes, and its tests pass. Changed in the review round (Q2, minimal): the Live activity no longer says "Reconciliation pending" when `main` is past the sync point; it says `main` is N commits past the report's last synchronisation and that this is not a pending reconciliation. Still not changed: the masthead's "describes `main` at <sha>", which now names the last synchronisation point.

## 3. The procedure a completing pull request follows

(i) A single completing pull request #N:

```text
git fetch origin && git merge origin/main
# requirement file: **Status:** DONE (nothing after it)
node scripts/reconcile.mjs --sync --pr <N>       # ledger rows, claims block, As of, Last updated, wave counts
node scripts/progress-metrics.mjs --check        # 0 = the report agrees with this tree
pnpm progress-site:build && pnpm format:check
git commit -am "FIX-XXX-NNN: DONE in the completing pull request" && git push
# immediately before merging, one completing merge at a time:
git fetch origin && git merge origin/main && node scripts/pre-merge-check.mjs   # called by the merge tooling
#   exit 1: run --sync, push, merge only after CI passes on that head; exit 2: a conflict remains
```

(ii) A batch pull request #B of requirement branches R1..Rk:

```text
# on each Ri: as (i) up to the push, with Ri's own number
git checkout -b batch/<name> origin/main
git merge Ri ...                                  # for each Ri; on a report conflict: node scripts/reconcile.mjs --sync
# open the batch pull request #B, then once:
node scripts/reconcile.mjs --sync --pr <B>        # every row the batch makes DONE: completed by pull request #B on <today>
node scripts/progress-metrics.mjs --check && git commit -am "Batch #B: ledger rows name the batch" && git push
# before merging #B: the same pre-merge-check as in (i); batch members are merged only through #B
```

After the merge nothing follows for the report; `node scripts/progress-metrics.mjs` shows the merge as the completion commit. If `main`'s push run is red on the report: computed drift is repaired by the next `--sync`; any other finding is repaired by session A (the lead) in a direct fix pull request the same day, and every lead checks `main`'s last push run before starting a completing merge.

## 4. Files

Changed: `scripts/progress-metrics.mjs`, `scripts/progress-metrics.test.mjs`, `scripts/reconcile.mjs`, `scripts/reconcile.test.mjs`, `scripts/progress-site/derive.mjs` and one site test, `scripts/README.md`, `CLAUDE.md`, `docs/00-governance/claude-engineering-operating-manual.md`, `docs/00-governance/claude-led-engineering-operating-model.md`, `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` (Appendix G only), the decision record, this plan. Not changed: any requirement's status, the totals, the claims block values, the CI workflow (the new test runs inside `pnpm test`, which already runs on every pull request and on `main`).

## 5. Questions for the owner

- **Q1.** Narrative cells per pull request: may "Last completed requirement", "Prepared on", the section 4 list and the change-log entry be refreshed once a day (batched) instead of in every completing pull request? Default until answered: refreshed at least daily, none dropped.
- **Q2.** (Live activity wording changed minimally in the review round.) The site's masthead and Live activity wording ("describes main at", "Reconciliation pending") describe the old two-step process; change them in a follow-up site pull request?
- **Q3.** A requirement that is genuinely documents only cannot become DONE under `DONE_WITHOUT_CODE_COMMIT`; none is known. Allow a declared exception key if one appears?

## 6. Implementation record

Built on `governance/done-in-completing-pr` (2026-11-29), with `origin/main` merged in at `144e5f17` (the FIX-ECO-006 reconciliation, #514) so the branch checks against current `main`.

**Additions found while building.**

- A merge in progress (`git merge origin/main` with the report in conflict) is checked as the merge it will commit: reachability and the merge base include `MERGE_HEAD`. Without it, `--sync` during a conflicted merge saw the other side's DONE without its implementation commit.
- `--sync` also resolves a conflict between wave-ledger rows when exactly one side made each row DONE (the common case of two completing pull requests on adjacent sequence rows); two different edits of one row are refused.
- Inherited findings: a finding also produced by the merge base's own state is inherited too (a branch based on a drifted `main` that has since been repaired passes locally as it does on its CI merge ref).
- Performance: one `git log` for implementation commits and one `git cat-file --batch` per tree instead of one process per requirement; `node scripts/progress-metrics.mjs` went from 26 s to under 1 s, `--check` (two computations) about 2 s.
- The real report needs no change of values: at `144e5f17` it already agrees with the new check (161 DONE of 255). Appendix G gained the dated amendment only.

**Break by hand.** Each rule broken in the code (or, for the last row, in the data), the named test run, the file restored with `git checkout`, the test run again.

| Break | File | Test | Broken | Restored |
| --- | --- | --- | --- | --- |
| B1 evidence read from main instead of the checked commit | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| B2 MERGED_COMMIT_WITHOUT_DONE_STATUS dropped on the branch | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| B3 DONE_WITHOUT_REACHABLE_COMMIT judged on main status only | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| B4 DONE_WITHOUT_CODE_COMMIT accepts a documents-only commit | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| B5 DONE_STATUS_QUALIFIED off | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| B6 DONE_WITHOUT_PLAN_RECORD off | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| B7 PROGRESS_BASE_INVALID off | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| B8 PROGRESS_AS_OF_MISMATCH off | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| B9 section 3/5 wave counts unchecked | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| B10 PROGRESS_COMPLETION_PR_MISMATCH off | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| B11 inherited findings fail the branch | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| B12 completion order ignores the branch (as-if-merged dropped) | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| B13 merge in progress ignores MERGE_HEAD | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| B14 sync moves main_sha on every run | `scripts/reconcile.mjs` | `scripts/reconcile.test.mjs` "leaves main_sha" | FAIL (rerun with the corrected break: the sync-point condition and its choice together) | pass |
| B15 conflict resolution ignores wave-row narrative | `scripts/reconcile.mjs` | `scripts/reconcile.test.mjs` "computed-only conflict" | FAIL | pass |
| B16 ledger conflict keeps this side blindly | `scripts/reconcile.mjs` | `scripts/reconcile.test.mjs` "DONE side of each ledger row" | FAIL | pass |
| B17 site refuses completed-by evidence | `scripts/progress-site/derive.mjs` | `scripts/progress-site/report-model.test.mjs` "completed by pull request" | FAIL | pass |
| B18 committed report drifts (data, not code) | `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` | `scripts/progress-metrics.test.mjs` "committed report agrees" | FAIL | pass |

**Checks at the final commit.** `node --test scripts/*.test.mjs scripts/progress-site/*.test.mjs` (620 tests: 619 pass, 1 skipped, 0 fail); `node scripts/progress-metrics.mjs --check` (OK, 161 DONE of 255); `node scripts/progress-site/build.mjs` (OK); `prettier --check .` (the `pnpm format:check` command; pnpm itself refuses this machine's Node 26 under the repository's `devEngines`, so the binaries were run directly); `node scripts/engineering-control/check-planning-docs.mjs` (OK); `eslint scripts` (clean); `node scripts/validate-workspace.mjs`, `node scripts/scan-secrets.mjs` (with the new files staged), `node scripts/check-ci-workflow.mjs` (OK). Not run: the whole-repository build, test and integration suites (no package code changed).

## 7. Review round of #520 (2026-11-29)

MAJOR (batch merges) and minors 1 to 7 of the independent review, applied as section 2 (D1 amendment, D2, D3), section 3 and the rule text now say. In code: `--sync --pr <N>` (`applyPullRequest`), `--sync --dry-run` (exit 1 when the report would change; the pre-merge step chosen for minor 3, later wrapped as `scripts/pre-merge-check.mjs`, see section 8), inherited findings left out of `--sync`'s verification (`splitInherited`), `DONE_WITHOUT_CODE_COMMIT` on this change's own commits, `PROGRESS_LEDGER_EVIDENCE_MISSING` and `PROGRESS_LEDGER_DATE_INVALID`, the sync point never moving back (`PROGRESS_BASE_INVALID`), ledger conflicts resolved only against the merge-base row (from a diff3 hunk or the index stage `:1:`), uncommitted edits on top of `main` checked as a branch, and the Live activity wording (`scripts/progress-site/live-render.mjs`). New tests: a batch of two requirements merged as one pull request; `--sync` succeeding while `main` carries an inherited ledger finding; a later flip on Part 1's code refused; the ledger form and dates; the monotonic sync point; `applyPullRequest`; merge-base ledger resolution.

| Break | File | Test | Broken | Restored |
| --- | --- | --- | --- | --- |
| N1 DONE_WITHOUT_CODE_COMMIT accepts any commit in history (Part 1 code) | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| N2 PROGRESS_LEDGER_EVIDENCE_MISSING off | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| N3 a future ledger date accepted | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| N4 a merged row's date not compared with the merge date | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| N5 main_sha may move back past the sync point | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| N6 --sync blocked by inherited findings | `scripts/reconcile.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| N7 --pr ignored | `scripts/reconcile.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| N8 ledger conflict: DONE side wins whatever main did | `scripts/reconcile.mjs` | `scripts/reconcile.test.mjs` "DONE side of each ledger row" | FAIL | pass |
| N9 uncommitted edits on main treated as main | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| N10 site says "past the last synchronisation" no more | `scripts/progress-site/live-render.mjs` | `scripts/progress-site/live-render.test.mjs` | FAIL | pass |

Checks at the round's commit: `node --test scripts/*.test.mjs scripts/progress-site/*.test.mjs` (626 tests, 625 pass, 1 skipped, 0 fail); `node scripts/progress-metrics.mjs --check` OK (161 of 255); `node scripts/reconcile.mjs --sync --dry-run` "already current"; eslint, prettier, check-planning-docs clean.

## 8. Re-review of #520 (2026-11-29)

- **Ledger date (major).** The row's date is the day `node scripts/reconcile.mjs --sync --pr <N>` wrote it, the pull request's own date. The checks are only: a real calendar date, not in the future (UTC), and not after the merge that set DONE on `main`. The "within one day of the merge" bound is dropped, so a row written on day 1 and merged on day 3 is green on `main` (tested). The merge commit and merge date stay derived from git and shown by `node scripts/progress-metrics.mjs` and the site.
- **Pre-merge check.** `scripts/pre-merge-check.mjs` (with `scripts/pre-merge-check.test.mjs`), run in a checkout of the pull request with current `main` merged in. It exits 0 when the report is current and the merge has no findings of its own, 1 with a message when `--sync` would change the report or the merge has its own findings, and 2 when conflict markers remain. It never writes. The Operating Manual requires the lead's merge tooling to call it, and requires batch members to be merged only through the batch pull request. The coordinator wires the call into the local merge watcher; the repository cannot by itself stop a merge done another way, and the plan no longer claims more than that.
- **Which run is main.** In GitHub Actions, for the checked-out repository (`GITHUB_WORKSPACE`), the event decides: a push to `refs/heads/main` is main, anything else is a change. Locally the fallback holds: HEAD is main, no merge in progress, no tracked file changed. Untracked files are now ignored, so files a test run writes cannot turn a run on main into a branch run. Both paths are tested (`isMainRun`).
- **`--pr` keeps the row.** Only the Status and Evidence cells change; every other cell, backticks included, is kept byte for byte.
- **A cited sync point that is not a commit.** A comparison point whose report cites a non-commit `main_sha` no longer leaves `main_sha` unbounded. The comparison point itself becomes the lower bound: an older SHA is `PROGRESS_BASE_INVALID`, and the repairing sync (which writes the merge base) passes.

| Break | File | Test | Broken | Restored |
| --- | --- | --- | --- | --- |
| R1 a row dated after the merge accepted | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| R2 the row date bound to the merge date again (a merge 3 days later fails) | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| R3 pre-merge-check always passes | `scripts/pre-merge-check.mjs` | `scripts/pre-merge-check.test.mjs` | FAIL | pass |
| R4 the CI event ignored (push to main judged by the tree) | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| R5 untracked files make main a branch again | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |
| R6 --pr rewrites the whole row (backticks dropped) | `scripts/reconcile.mjs` | `scripts/reconcile.test.mjs` "applyPullRequest" | FAIL | pass |
| R7 an invalid cited sync point gives no lower bound | `scripts/progress-metrics.mjs` | `scripts/progress-metrics.test.mjs` "completes its own" | FAIL | pass |

Checks: `node --test scripts/*.test.mjs scripts/progress-site/*.test.mjs` (629 tests, 628 pass, 1 skipped, 0 fail); `node scripts/progress-metrics.mjs --check` OK; `node scripts/pre-merge-check.mjs` OK on this branch; eslint, prettier and check-planning-docs clean. Main is not merged into this branch, as the coordinator instructed.
