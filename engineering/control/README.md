# Engineering control plane — Phase 1 pilot

The first pilot reviews a Claude-produced Phase 1 plan without giving either model repository write permissions.

## Workflow

1. A human starts the workflow manually and supplies a requirement ID, a **40-character commit SHA** of the requirement branch, and a plan path at that commit.
2. GitHub checks out trusted `main` for executable review code, then checks out the exact evidence commit in a separate directory (not a moving branch). The checkout action handles private-repository authentication without persisting credentials.
3. The runner submits the pinned plan, the authoritative Wave 0 requirement file from `main`, `CLAUDE.md`, and the local review policy to the OpenAI API. Other governing specifications are **not** automatically supplied; the review is therefore preliminary.
4. The runner writes `phase1-review.json`, checks its required structure and exact ID/SHA, and uploads it as an Actions artifact.
5. A human reads the review, checks evidence, and decides whether to authorize Phase 2 outside this pilot.

## Setup

Add an Actions repository secret named `OPENAI_API_KEY` with a restricted project key and spending limits. The key is **not** stored in the repository. GitHub Actions must be enabled. Trigger `Engineering Phase 1 Review (pilot)` with the required inputs after the workflow is merged to the default branch.

The runner uses the OpenAI Responses API with `gpt-5.6` by default (overridable via `OPENAI_REVIEW_MODEL` environment variable). Verify model availability for the configured API project before first use. No extra npm dependencies are required.

## Safety and limitations

This pilot does not execute Claude, resume sessions, evaluate every governing document automatically, certify security, approve phases, comment on GitHub, push commits, or merge PRs. The model can miss issues; human review is mandatory. The review report is advisory and may require manual evidence verification. Do not run the pilot on plans containing credentials or private personal data.

A future iteration may add complete schema validation, broader source-context retrieval, Claude orchestration, protected approvals, and automated PR evidence checks, after this pilot has been evaluated.
