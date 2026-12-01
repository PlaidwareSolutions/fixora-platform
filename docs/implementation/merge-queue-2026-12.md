# Merge queue, December 2026

**Status:** implemented by the pull request that adds this file. Owner go-ahead of 2026-12-01 ("go
for all four", parallel-delivery follow-up) and owner decision of the same day to build the queue
in GitHub Actions rather than move the repository to an organization. The queue starts working when
the `MERGE_QUEUE_TOKEN` secret exists (section 5).

## 1. Why

Five or more lane threads merge into `main`. Until now each lane waited for `main`'s CI to be idle,
merged by hand, and waited again; two branches taking the same migration number collided only
after the first had merged. A lane should queue a ready pull request and move on.

GitHub's own merge queue is offered only on organization-owned repositories (any public one, or a
private one on GitHub Enterprise Cloud). This repository is owned by a personal account, so the
owner chose (2026-12-01) a queue of our own in GitHub Actions over transferring the repository.

## 2. How it works

| Part | Where |
| --- | --- |
| A lane queues a pull request by adding the `queue` label | operating model section 13.6 |
| A workflow advances the queue one step per run, one run at a time | `.github/workflows/merge-queue.yml` |
| The step logic (pure `decide`, GitHub reads, actions) and its tests | `scripts/merge-queue.mjs`, `scripts/merge-queue.test.mjs` |

Each run reads the open pull requests into `main` that carry the label, oldest label first (then
lowest number). A commit's CI state is the newest run of `ci.yml` for that exact commit (a re-run
keeps its id and goes back to queued; marking a draft ready starts a newer run than the draft's
red one). The run takes the first step that applies:

1. **`main` red** (the newest CI run on `main`'s current commit did not succeed, including a
   cancelled one), or no CI run on it 30 minutes after it was committed: pause. The fix or revert
   is merged by hand (section 13.2: a red `main` stops merges until fixed or reverted); for a
   flake or a cancelled or missing run, re-run (or dispatch) `main`'s CI instead.
2. **Eject** the head entry, removing the label and commenting why, when it is a draft, targets
   another branch, comes from a fork, its CI failed on its current head, or no CI run started on its
   head within 30 minutes of its last update; then look at the next entry.
   **Resolve instead of eject** (amended 2026-12-01, after #575 was ejected twice for the progress
   report alone; `scripts/merge-queue-resolve.mjs`): when the head entry conflicts with `main` and
   the only conflicted file is `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`, the queue fetches
   the branch and `main` and checks both are the commits the run read, checks the branch out by id
   in a separate worktree, merges `main` in, runs `main`'s own `node scripts/reconcile.mjs --sync
   --root <worktree>` (which resolves only conflicts made of computed lines and ledger rows one side
   made DONE, refuses anything else, then recomputes and verifies the report, as a lane does by
   hand), checks no markers remain, commits the merge and pushes it with a plain (never forced)
   push. If the merge is clean there (GitHub's view was stale) it pushes that merge, the same update
   step 3 makes. The push starts CI on the branch, and step 4 merges only once that run passes. It
   ejects on a conflict in any other file, a report reconcile refuses, a branch holding symbolic
   links, a deleted branch or a push refused for a reason other than the branch moving; it waits
   for the next run when the branch or `main` moved, or the runner failed (fetch, worktree, commit).
   Nothing from the pull request runs: the worktree is data to `main`'s script, git runs no hook
   and ignores system config (no git-lfs filter), reconcile runs without the token, and the token
   reaches git only for the push, through the environment. The branch's `.gitattributes` still
   applies (git's built-in merge drivers included); CI checks whatever results before the merge.
   Text quoted from reconcile or git in an eject comment is set in code, without `@` or backticks.
3. **Update** a head entry behind `main` (`PUT pulls/{n}/update-branch`, pinned to the head it read):
   `main` is merged into the branch, which starts CI on exactly the tree that would land. A refusal
   waits when it is transient (5xx, rate limit) or the head moved; any other refusal (for example a
   token without the Workflows permission) ejects with GitHub's message, so the queue never stalls
   on it.
4. **Merge** a head entry that contains `main`, whose CI passed on that head, while `main`'s own CI
   passed on that same `main` commit, re-read just before the call (`PUT pulls/{n}/merge`, merge
   commit, pinned to the head), then remove the label. A refusal that means something moved (409,
   405 "base branch was modified" or "not up to date") or is transient waits; any other refusal (an
   unresolved review conversation) ejects with GitHub's message.
5. Otherwise **wait**: CI running, or mergeability still being computed (re-read three times, 15
   seconds apart, within the run).

Runs start on: the label being added, every CI run finishing, every push to `main`, every 15
minutes, and by hand (`workflow_dispatch`). Each run re-reads everything, so a repeated or dropped
run loses nothing.

Properties:

- With "Require branches to be up to date before merging" on (section 5 item 3, required), GitHub
  itself refuses a merge whose head does not contain the current `main`, so a hand merge landing
  between the queue's read and its merge cannot let an untested combination through. After any
  refused update or merge the queue re-reads the head, `main` and the distance between them, and
  retries rather than ejects when any of them changed, whatever GitHub's wording.
- The tree that lands passed the pull request's CI, which keeps the affected scope of
  `scripts/ci-prepare.mjs`; the push to `main` after each merge still runs everything, the next merge
  waits for that run, and Railway still deploys only a green `main` commit.
- Throughput is serial: about one pull request per CI run (about 9 minutes), so roughly six an hour.
  Lanes no longer spend their own time waiting; batching would need GitHub's queue (section 6).

## 3. Migration number clashes

`pnpm db:validate` (static job, every scope but documentation only) rejects a duplicate version
(`MIGRATION_VERSION_DUPLICATE`, "renumber before merging") and a gap (`MIGRATION_VERSION_GAP`).
Checked by hand on 2026-12-01: a copy of `0107_*.sql` as a second `0107` makes
`node platform/database/dist/cli.js validate` exit 1 with the duplicate finding; the clean tree exits
0. Because the queue updates each entry with the `main` that already holds the earlier merge, the
later of two clashing branches carries both files, its run fails, and it is ejected to renumber. The
system-actor registry version lives in one file, so two branches bumping it conflict and the later
one is ejected as `dirty` (that file is not the progress report, so the queue does not resolve it).

Checked by hand on 2026-12-01: the resolver run against the two open pull requests then conflicting
with `main` (#570 and #580) merged `main`, `reconcile --sync` resolved the report (`report updated
(base 3c6b3de, 44 DONE)`) and the merge committed; the push went to a local scratch repository.

## 4. Security

`pull_request_target` and `workflow_run` runs carry the repository's secrets, so the job checks out
`main` only (`ref: main`, no persisted credentials) and runs no code from a pull request; the script
only calls the GitHub REST API. Only people with write access can add a label. The workflow's own
`GITHUB_TOKEN` is read-only; writes use `MERGE_QUEUE_TOKEN`, because pushes and merges made with
the default token start no workflows, which would skip CI on the updated branch and on `main` (and
with it the deploy).

## 5. Owner setup (once)

1. github.com, **Settings** (your account), **Developer settings**, **Personal access tokens**,
   **Fine-grained tokens**, **Generate new token**:
   - Resource owner: your account. Repository access: **Only select repositories**,
     `fixora-platform`. Expiration: 90 days (or your choice; the queue stops, harmlessly, when it
     expires).
   - Repository permissions: **Contents** read and write, **Pull requests** read and write,
     **Issues** read and write, **Workflows** read and write, **Actions** read (Metadata read is
     automatic). Workflows is needed because GitHub refuses a token without it any merge that adds
     or changes a file under `.github/workflows/`, including merging `main` into a branch.
2. The repository, **Settings**, **Secrets and variables**, **Actions**, **New repository secret**:
   name `MERGE_QUEUE_TOKEN`, value the token.
3. Required: **Settings**, **Branches**, edit the `main` rule, under **Require status checks to
   pass** tick **Require branches to be up to date before merging**. The rest of branch protection
   stays as it is (`checks` required, conversation resolution required, admins included). A hand
   merge (a fix or revert) then also needs its branch up to date with `main`.
4. Merges by the queue appear as made by the token's owner.

## 6. Later

If the repository moves to an organization, GitHub's merge queue (which tests several entries
together) can replace this workflow: add a `merge_group` trigger to `ci.yml`, tick **Require merge
queue** on `main`, and delete this workflow and script.
