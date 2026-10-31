# Engineering control plane — Phase 1 pilot

The first pilot reviews a Claude-produced Phase 1 plan without giving either model repository write permissions.

## Workflow

1. A human starts the workflow manually and supplies a requirement ID, a **40-character commit SHA** of the requirement branch, and a plan path at that commit.
2. GitHub checks out trusted `main` for executable review code, then checks out the exact evidence commit in a separate directory (not a moving branch). The checkout action handles private-repository authentication without persisting credentials.
3. The runner independently verifies the pinned Git plan blob, full reviewed commit SHA, parent commit(s), merge base, changed paths, requirement dependency declarations, and prerequisite status against trusted main, then publishes `phase1-evidence.json`. This evidence is limited to facts from pinned Git; it does not certify CI, source tests, or proposed unmerged ADRs.
4. The runner submits the pinned plan, the authoritative Wave 0 requirement file from `main`, `CLAUDE.md`, and the local review policy to the OpenAI API. Other governing specifications are **not** automatically supplied; the review is therefore preliminary.
5. The runner writes `phase1-review.json`, checks its required structure and exact ID/SHA, and uploads it alongside `phase1-evidence.json` as an Actions artifact.
6. A human reads the review, checks evidence, and decides whether to authorize Phase 2 outside this pilot.

## Setup

Add an Actions repository secret named `OPENAI_API_KEY` with a restricted project key and spending limits. The key is **not** stored in the repository. GitHub Actions must be enabled. Trigger `Engineering Phase 1 Review (pilot)` with the required inputs after the workflow is merged to the default branch.

The runner uses the OpenAI Responses API with `gpt-5.6` by default (overridable via `OPENAI_REVIEW_MODEL` environment variable). Verify model availability for the configured API project before first use. No extra npm dependencies are required.

## Safety and limitations

This pilot does not execute Claude, resume sessions, evaluate every governing document automatically, certify security, approve phases, comment on GitHub, push commits, or merge PRs. The model can miss issues; human review is mandatory. The review report is advisory and may require manual evidence verification. Do not run the pilot on plans containing credentials or private personal data.

A future iteration may add complete schema validation, broader source-context retrieval, Claude orchestration, protected approvals, and automated PR evidence checks, after this pilot has been evaluated.

## Pinned evidence validation

The workflow is manually dispatched on `main` and executes only trusted `main` review code. The reviewed checkout is a separate Git tree treated as data. Full history is fetched to establish the merge base even when `main` has advanced since the plan branch diverged. The evidence collector checks the exact plan's committed bytes and SHA-256, reports out-of-plan changes, and compares prerequisite declarations to the Wave 0 sequence. An out-of-plan change or unfinished prerequisite requires human attention and must not be represented as validated. The evidence collector is read-only and does not run code from the plan checkout.

Local deterministic tests: `node --test scripts/engineering-control/review-validation.test.mjs scripts/engineering-control/review-evidence.test.mjs`.

The JSON review remains advisory. Only the existing human approval gate can authorize implementation. The local macOS Claude review worker pilot (formerly `scripts/review-worker`) was stopped and retired on 2026-10-31 under the Claude-led engineering operating model (`docs/00-governance/claude-led-engineering-operating-model.md`): plan revisions are made in the Claude Code session and reviewed on the pull request, and this review workflow is dispatched by the owner only for ADRs and material architecture changes.

## Planning document CI

The engineering control check also runs for changes to `docs/implementation/**` and `docs/adr/**`. A read-only validator scans those Markdown documents for file integrity, unresolved merge markers, safe relative links, required plan/ADR headings, and unambiguous ADR status. This validation is mechanical only; it never approves architecture or authorizes implementation. Historical rolled-back ADRs are not restored by this tooling change.
