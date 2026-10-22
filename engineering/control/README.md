# Engineering control plane — Phase 1 pilot

The first pilot reviews a Claude-produced Phase 1 plan without giving either model repository write permissions.

## Workflow

1. A human starts the workflow manually and supplies a requirement ID, a **40-character commit SHA** of the requirement branch, and a plan path at that commit.
2. GitHub checks out trusted `main` for executable review code, then checks out the exact evidence commit in a separate directory (not a moving branch). The checkout action handles private-repository authentication without persisting credentials.
3. The workflow runs existing baseline checks on pinned trusted `main` with Node 24.21.0 and pnpm 12.6.0, retaining per-command logs and `phase1-baseline.json`. Reviewed-branch code is never executed. Failing checks remain failures in the report; proposed Phase 2 tests are not run or claimed.
4. The runner verifies the pinned plan blob, SHA, parentage, merge base, changed paths, dependencies and prerequisite status. It also supplies bounded ADR content and the human-decision record committed on trusted main, verifies their exact blobs and accepted status, and compares the accepted plan SHA/blob/hash to the reviewed plan. A filename alone is never approval. It publishes `phase1-evidence.json`, including any trusted-workflow baseline observations.
5. The runner submits the plan, authoritative requirement, `CLAUDE.md`, local policy and Git evidence to the OpenAI API. Other governing specifications are not automatically supplied; review remains preliminary.
6. The runner writes `phase1-review.json` and uploads it with both evidence reports and baseline logs in the existing `phase1-review` artifact.
7. A human reads the reports and decides any later Phase 2 authorization outside this pilot. Phase 1 acceptance and permission to merge documentation do not authorize implementation or worker activation.

## Setup

Add an Actions repository secret named `OPENAI_API_KEY` with a restricted project key and spending limits. The key is **not** stored in the repository. GitHub Actions must be enabled. Trigger `Engineering Phase 1 Review (pilot)` with the required inputs after the workflow is merged to the default branch.

The runner uses the OpenAI Responses API with `gpt-5.6` by default (overridable via `OPENAI_REVIEW_MODEL` environment variable). Verify model availability for the configured API project before first use. No extra npm dependencies are required.

## Safety and limitations

This pilot does not execute Claude, resume sessions, evaluate every governing document automatically, certify security, approve phases, comment on GitHub, push commits, or merge PRs. The model can miss issues; human review is mandatory. The review report is advisory and may require manual evidence verification. Do not run the pilot on plans containing credentials or private personal data.

A future iteration may add complete schema validation, broader source-context retrieval, Claude orchestration, protected approvals, and automated PR evidence checks, after this pilot has been evaluated.

## Pinned evidence validation

The workflow is manually dispatched on `main` and executes only trusted `main` review code. The reviewed checkout is a separate Git tree treated as data. Full history is fetched to establish the merge base even when `main` has advanced since the plan branch diverged. The evidence collector checks the exact plan's committed bytes and SHA-256, reports out-of-plan changes, and compares prerequisite declarations to the Wave 0 sequence. An out-of-plan change or unfinished prerequisite requires human attention and must not be represented as validated. The evidence collector is read-only and does not run code from the plan checkout.

Local deterministic tests: `node --test scripts/engineering-control/review-validation.test.mjs scripts/engineering-control/review-evidence.test.mjs scripts/engineering-control/phase1-baseline.test.mjs`.

## Human acceptance records

`engineering/control/phase1-approvals/<requirement-id>.json` records an explicit human instruction,
not a decision invented by an agent. It identifies the accepted plan commit/blob/SHA-256, the
authoritative ADR blob/status and original approved merge, the accepted scope and residual limits,
and separate false flags for Phase 2 and worker activation. The collector accepts records only
from pinned trusted main, rejects unsafe/missing/mismatched ADR references and forbidden phase
authorizations, and reports a nonmatching plan as unaccepted. It never uses a reviewed-branch
approval record. It proves committed record contents, not cryptographic authentication of the
external human conversation. Normal human governance and code review remain necessary.

The baseline runner uses only its fixed existing-check command list and fails on the wrong
checkout or toolchain. Its report preserves failures and never certifies the proposed new rules.
Baseline checks run before the reviewed checkout is created; the runner refuses a nested
`plan-source` directory rather than weakening the workspace validator to ignore it. The later
review evidence includes intervening trusted-main paths and an explicit runtime/architecture
source-change subset, plus comparison of the original and current six-paragraph provider policy.
Known progress-report or platform-specific failures are not silently repaired or waived by the
review pipeline; applicable completion gates still require resolution or authorized disposition.

The JSON review remains advisory. Only the existing human approval gate can authorize implementation. The macOS Claude worker stays disabled for blocked reviews.

Amended by founder decision `docs/00-governance/automation-risk-policy.md`: the pilot's review still authorizes nothing, and its human acceptance records stay human-only (the controller never writes them). For work engineered through `fixora-automation`, implementation of LOW RISK work is authorized by that standing founder decision after independent Codex review; HIGH RISK work still requires explicit founder approval.
