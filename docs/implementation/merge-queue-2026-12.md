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
lowest number), and `main`'s newest finished CI push run, then takes the first step that applies:

1. **`main` red** (newest finished, not cancelled, CI push run did not succeed): pause. The fix or
   revert is merged by hand (section 13.2: a red `main` stops merges until fixed or reverted).
2. **Eject** the head entry, removing the label and commenting why, when it is a draft, targets
   another branch, comes from a fork, conflicts with `main`, or its `checks` failed on its current
   head; then look at the next entry.
3. **Update** a head entry behind `main` (`PUT pulls/{n}/update-branch`, pinned to the head it read):
   `main` is merged into the branch, which starts CI on exactly the tree that would land.
4. **Merge** a head entry that contains `main` and whose `checks` passed on that head
   (`PUT pulls/{n}/merge`, merge commit, pinned to that head), then remove the label. A merge GitHub
   refuses for another reason (an unresolved review conversation) ejects it with GitHub's message; a
   409 (the head moved) waits for the next event.
5. Otherwise (CI running, mergeability still computing) **wait** for the next event.

Runs start on: the label being added, every CI run finishing, every push to `main`, every 15
minutes, and by hand (`workflow_dispatch`). Each run re-reads everything, so a repeated or dropped
run loses nothing.

Properties:

- `main` only receives a commit whose tree passed the required `checks` on a head already containing
  `main` (the same guarantee as "require branches to be up to date", enforced by the workflow).
- Pull request runs keep the affected scope of `scripts/ci-prepare.mjs`; the push to `main` after
  each merge still runs everything, and Railway still deploys only a green `main` commit.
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
one is ejected as `dirty`.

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
     **Issues** read and write, **Actions** read, **Checks** read (Metadata read is automatic).
2. The repository, **Settings**, **Secrets and variables**, **Actions**, **New repository secret**:
   name `MERGE_QUEUE_TOKEN`, value the token.
3. Nothing else changes: branch protection stays as it is (`checks` required, conversation
   resolution required, admins included). Merges by the queue appear as made by the token's owner.

## 6. Later

If the repository moves to an organization, GitHub's merge queue (which tests several entries
together) can replace this workflow: add a `merge_group` trigger to `ci.yml`, tick **Require merge
queue** on `main`, and delete this workflow and script.
