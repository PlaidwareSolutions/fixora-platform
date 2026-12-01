# FIXORA
# Claude Engineering Operating Manual

**Audience:** Claude Code / AI coding agents and human reviewers  
**Goal:** Make Claude productive without allowing local implementation convenience to erode Fixora architecture.

# 1. Prime Directive

Claude implements approved requirements inside approved architecture.

Claude does not silently create new architecture.

# 2. Required Reading Algorithm

For each requirement, read:

1. `/CLAUDE.md`.
2. Architecture Constitution.
3. Requirement's `required_reading`.
4. Relevant ADRs.
5. The requirement.
6. Its implementation prompt.

Do not load unrelated documents merely because they exist.

# 3. Pre-Code Planning

Before editing code, create a short implementation plan that identifies:

```text
requirement
owner domain
aggregate/entity
state transition
API operation
database migration
events
jobs
authorization
policy
idempotency
concurrency
audit
observability
failure/Ops fallback
client changes
tests
```

If any item is unknown and material, flag it.

# 4. Architecture Gate

Claude must verify:

- One owner per authoritative entity.
- No cross-domain table write.
- No cross-domain repository import.
- State changes use commands.
- Critical event uses outbox.
- Consumer is idempotent.
- Policy is versioned/centralized.
- Vendor SDK is behind adapter.
- Sensitive media stays private.
- Human fallback exists where specified.
- Client does not become business authority.

# 5. ADR Escalation

Create an ADR proposal instead of deciding locally when a requirement appears to require:

- New deployable service.
- New database.
- New queue technology.
- New search technology.
- New workflow engine.
- New cross-domain dependency.
- Domain ownership change.
- Repository split.
- New regional deployment pattern.
- Material AI strategy change.
- Material security/auth pattern change.
- Breaking public contract strategy.
- Deviation from Railway + Cloudflare baseline.

Do not block unrelated portions of the requirement; isolate the unresolved part.

# 6. Founder/Legal/Commercial Decision Escalation

Do not invent:

- Merchant of record.
- Take rate.
- Refund/cancellation amounts.
- Payout timing.
- Insurance minimums.
- Background-check thresholds.
- Credential requirements.
- DIY safety thresholds.
- AI auto-approval threshold.
- Retention duration.
- Launch markets/trades.
- Membership pricing/benefits.
- Claims/remediation policy.

Represent unresolved values as governed configuration/policy placeholders with explicit decision references.

# 7. Implementation Sequence

Within a requirement:

```text
contracts/types
-> migration/data model
-> domain logic
-> application command/query
-> adapter/infrastructure
-> API
-> async jobs/events
-> client
-> tests
-> docs
```

Sequence may vary when no layer is affected, but contract-first thinking remains.

# 8. Database Changes

- Migration source-controlled.
- Backward compatible where deployment overlap exists.
- No destructive same-release migration.
- Large backfill async/observable.
- Domain owner identified.
- Cross-domain foreign key assumptions avoided.
- Historical/versioned data not overwritten.

# 9. Event Changes

For every new canonical event:

- Owner identified.
- Registry updated.
- JSON Schema added.
- Version set.
- Producer validation test.
- Consumer duplicate test.
- Correlation/causation preserved.
- Sensitive data reviewed.

# 10. API Changes

For every API operation:

- Owner domain.
- Authn/authz.
- Request schema.
- Response schema.
- Stable errors.
- Idempotency if retryable.
- Expected version if concurrency-sensitive.
- OpenAPI updated.
- Contract test.
- Client behavior for errors.

# 11. PWA Rules

Homeowner and Technician:

- Service worker cannot own business truth.
- Offline cache is classified/minimized.
- Mutations that can replay use operation ID/idempotency.
- Reconnect refetches authoritative state.
- Conflict is explicit; never last-write-wins for scope/payment/assignment.
- Sensitive media is not indefinitely cached.
- Installability cannot be required to use core homeowner acquisition flows.

# 12. Testing

Required test classes are selected by impact:

- Unit.
- State-machine/invariant.
- Authorization negative.
- Policy.
- Repository integration.
- Idempotency.
- Concurrency.
- Event/outbox.
- Consumer duplicate.
- API contract.
- Client component/workflow.
- E2E.
- Failure/retry.

A requirement's acceptance criteria must map to tests.

# 13. CI Before Completion

Run applicable root checks:

```text
lint
format check
typecheck
architecture tests
unit tests
integration tests
contract validation
migration validation
build
E2E/failure tests where required
```

Do not report "done" while required checks are knowingly failing.

# 14. Documentation Updates

Update the minimum authoritative artifacts affected:

- Requirement status.
- OpenAPI.
- Event registry/schema.
- Domain manifest.
- ADR.
- Runbook.
- Environment template.
- Architecture docs only if approved change actually alters them.
- Co-founder progress report when a trigger in section 24 applies.

# 15. Commit Discipline

For every numbered requirement implementation commit, the commit subject MUST begin with the
requirement ID, followed by a short description:

```text
FIX-REPO-002 create eight deployable application workspaces
```

This is a repository contract, not a style preference: `scripts/progress-metrics.mjs` recognises a
requirement's implementation commit only when a commit reachable from `main` has a subject that
begins with that requirement ID (section 24). A subject that merely mentions the ID elsewhere does
not count. The convention is specified in the Repository & Workspace Specification, section 13.

Do not mix unrelated cleanup into a requirement unless necessary and documented.

# 16. Security Review

Before completion check:

- Secret exposure.
- Browser bundle environment.
- Authorization.
- Object access.
- Input validation.
- Webhook signature.
- Rate limiting where relevant.
- PII/logging.
- Audit.
- Privileged action confirmation.
- Dependency/security scan.

# 17. Observability Review

Add enough telemetry to answer:

```text
Did the operation happen?
How long did it take?
What failed?
Can we correlate client -> API -> event -> worker?
Is there business backlog?
Does Ops know when automation cannot recover?
```

# 18. Failure Semantics

Never convert ambiguity into success.

Examples:

- Payment timeout != captured.
- AI provider timeout != diagnosis.
- Job-offer race != assignment.
- Upload URL issued != upload verified.
- Notification queued != delivered.

# 19. Human Fallback

Where architecture specifies human fallback:

```text
automation failure
-> durable failure state
-> OpsCase
-> queue
-> authorized manual action
-> owning-domain command
-> audit
```

No arbitrary database editing.

# 20. Completion Report

Claude's completion response should include:

```text
Requirement:
Implemented:
Files changed:
Migrations:
Contracts/events:
Tests run/results:
Deployment/config changes:
Security/observability:
Open decisions:
ADRs created/needed:
Known follow-ups:
Progress report: updated | not affected (reason)
```

# 21. Parallel-Agent Coordination

Before parallel work, freeze shared contracts or assign one agent as contract owner.

Agents do not independently define competing schemas/endpoints/events.

# 22. Stop Conditions

Stop the affected portion and request/record a decision when:

- Architecture sources conflict materially.
- Requirement violates Constitution.
- Required legal/commercial decision is absent.
- Security implication is unresolved.
- Migration could destroy production data.
- API/event breaking change lacks migration/version strategy.

# 23. Definition of Done

A requirement is complete only when acceptance criteria pass, architecture checks pass, relevant contracts/docs are updated, failure behavior is implemented, observability exists and no unresolved blocking decision is hidden.

# 24. Co-Founder Progress Report

`docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` is the founder-facing development plan and
progress report. It is a **derived management view**: it never decides or overrides architecture,
requirements, sequencing, domain ownership, founder decisions, legal/commercial policy or security
policy, and it is never edited to make a dashboard look better. When it disagrees with an
authoritative source, the source wins, the report is corrected, and the discrepancy is recorded in
the report.

## Status vocabulary

Executive dashboard statuses are exactly `DONE`, `IN PROGRESS`, `NOT STARTED`, `BLOCKED`.
Lifecycle in the detailed view:

```text
NOT STARTED -> IN PROGRESS -> IMPLEMENTED / AWAITING MERGE -> DONE (after merge to main)
```

`DONE` requires both: the requirement file on `main` has `**Status:** DONE`, and an implementation
commit for that requirement (its subject begins with the requirement ID, section 15) is reachable
from `main`. Merge-commit messages are not evidence. No subjective percentages; progress is merged
requirements over total requirements.

Amended 2026-11-29 (owner decision,
`docs/01-business/founder-decisions/owner-decision-2026-11-29-done-in-completing-pr.md`; design in
`docs/implementation/done-in-completing-pr-plan.md`). The pull request that completes a requirement
sets its status to `DONE` in its own diff, so the requirement is DONE on `main` exactly when that
pull request merges. `scripts/progress-metrics.mjs` evaluates the commit it checks: the requirement
file in that tree reads `**Status:** DONE` and an implementation commit is reachable from that
commit. On `main` this is the rule above word for word; on a pull request it is what the merge will
make true. A requirement the change makes DONE must also read exactly `**Status:** DONE` (a Part
stays `IN PROGRESS`) and have an implementation commit that changes something outside `docs/`, and
every DONE requirement has its plan record `docs/implementation/<ID>-plan.md`. The lifecycle becomes
`NOT STARTED -> IN PROGRESS -> DONE (in the completing pull request, true on main at its merge)`;
`IMPLEMENTED / AWAITING MERGE` now only names a DONE status without a reachable implementation
commit, which fails the check.

## Branch rule

The copy on `main` is the authoritative founder view of merged progress. A requirement branch may
update the report only for its own requirement, to `IN PROGRESS` or `IMPLEMENTED / AWAITING MERGE`,
and must state the branch it describes. **A feature branch never marks itself DONE.**

Amended 2026-11-29 (owner decision of that day): the branch that **completes** its requirement
marks it DONE, in the same pull request, and edits the report as "Completing pull request" below
sets out. A branch that does not complete its requirement (a Part, a fix, a plan) still never marks
it DONE. Earlier text, superseded for completing pull requests: "A feature branch never marks itself
DONE."

## Triggers

Consider and, where affected, update the report when:

- a requirement begins implementation;
- a requirement is implemented and verified but awaiting merge;
- a requirement is merged to `main`;
- a blocker is introduced or removed;
- a founder decision becomes required or is resolved;
- roadmap sequencing materially changes;
- a material architecture decision changes (ADR).

Record the outcome in the completion report line `Progress report:`.

## Completing pull request (since 2026-11-29)

Owner decision of 2026-11-29: a pull request may mark its own requirement DONE, instead of a
separate reconciliation after merge. The requirement is DONE on `main` exactly when the pull
request that carries its DONE status merges to `main`.

**The pull request number.** The ledger row names the pull request that **merges to `main`**: the
requirement's own pull request when it merges directly, the batch pull request when several
requirement branches are merged into one batch branch and that batch merges. The requirement's own
pull request may also be named in the evidence text. After the merge the check compares the number
with the merge that set DONE on `main`'s first-parent history (`PROGRESS_COMPLETION_PR_MISMATCH`).
Squash merges are not cross-checked: the repository merges with merge commits.

**A single completing pull request**, after implementation, review fixes and the plan's completion
record:

1. `git fetch origin && git merge origin/main`;
2. set the requirement file to exactly `**Status:** DONE`;
3. `node scripts/reconcile.mjs --sync --pr <N>` with the pull request's own number: it sets the
   requirement's ledger rows to `DONE` with `completed by pull request #N on <today, UTC>` (other
   evidence text is kept) and writes every computed part of the report (the claims block, the
   "As of `main` commit" and "Last updated" rows, the counts of the wave rows of sections 3 and 5);
4. `node scripts/progress-metrics.mjs --check` and `pnpm progress-site:build`, commit, push;
5. immediately before merging, the lead's merge tooling checks out the pull request with current
   `main` merged in and calls `node scripts/pre-merge-check.mjs`. Exit 0: the report is current for
   that merge. Exit 1: `main` moved since CI ran in a way that changes the report (or the merge has
   findings of its own); run `node scripts/reconcile.mjs --sync`, push, and merge only after CI
   passes on that head. Exit 2: a conflict is still in the report. The merge tooling must call it;
   one completing merge at a time.

**A batch**: each requirement branch follows steps 1 to 4 on its own branch (with its own number);
the batch assembler merges the branches into the batch branch, opens the batch pull request #B, then
runs `node scripts/reconcile.mjs --sync --pr <B>` once, which rewrites the rows of every requirement
the batch makes DONE to `completed by pull request #B on <today>`, commits, pushes, and follows
step 5 before merging #B. A lead merges batch members only through the batch pull request, never
individually: a member merged directly would conflict with the batch.

**What is checked.** CI runs the check in `pnpm test` on every pull request and on `main`. A
requirement the change makes DONE needs the bare status, a plan record, an implementation commit
among the change's own commits that touches something outside `docs/`, and a ledger row in the new
form. Its date is the day `--sync --pr` wrote the row (the pull request's own date): it must be a
real calendar date, not in the future, and not after the merge that set DONE on `main`; a merge
days later is fine. The merge commit and date are derived from git history
(`node scripts/progress-metrics.mjs`, `completions` in `--json`), never written by hand.
`main_sha` is the `main` commit the computed values were last synchronised from; it must be on both
the checked history and `main` and may never move back past the sync point of the comparison
point. When the report conflicts after `git merge origin/main`, `--sync` resolves a conflict that
lies only in computed lines, or in ledger rows where one side made the row DONE and the other left
it as it was at the merge base, and refuses any other with its line number.

**When `main` is red on the report.** A finding that `main`'s own state also has is reported on a
pull request as inherited: it fails only the push run on `main`, and `--sync` prints it and is
never blocked by it. Drift in the computed lines is repaired by the next `--sync`. Findings that
`--sync` cannot repair (`PROGRESS_COMPLETION_PR_MISMATCH`, `PROGRESS_LEDGER_DATE_INVALID`,
`DONE_WITHOUT_PLAN_RECORD`, `MERGED_COMMIT_WITHOUT_DONE_STATUS` and the other evidence
discrepancies) are repaired by session A (the lead) in a direct fix pull request the same day.
Every lead checks `main`'s last push run before starting a completing merge.

**Narrative cells.** The section 1 snapshot prose, "Prepared on", "Last completed requirement",
section 4, section 9 prose, the change-log entry and Appendix E are not required in each completing
pull request. **Default until the owner answers plan question Q1, not a decision:** the engineering
lead refreshes them in a batched documents-only pull request at least once a day while requirements
are completing (the manifest form of `scripts/reconcile.mjs`); nothing in CI depends on them and
none is dropped.

## Post-merge freshness rule

Superseded on 2026-11-29 by "Completing pull request" above for every requirement completed after
that date; kept as the record of the earlier process.

Immediately after a requirement PR is merged and **before implementation of the next requirement
begins**, on a branch created from the updated `main`:

1. update local `main`;
2. run `node scripts/progress-metrics.mjs` and reconcile the report against `main`;
3. set the merged requirement to `DONE` in the dashboard (section 3) and in the current wave
   ledger (section 6) with its `merged via pull request #N on YYYY-MM-DD` evidence, move it into
   the recent merges of section 4 (keeping the five newest) and refresh the next three there, and
   add its entry to Appendix E;
4. update Last Completed, Current Requirement and Next Requirement in the snapshot (section 1);
5. update counts and metrics (section 9), the claims block and the change log (section 10: add
   the entry and move the oldest of the ten kept there to
   `docs/progress/PROGRESS_CHANGE_LOG_ARCHIVE.md`);
6. record the authoritative `main` commit SHA and the date in the report header;
7. confirm with `node scripts/progress-metrics.mjs --check`.

Amended 2026-11-01 (batched and tool-assisted reconciliation; takes effect when the owner approves
and merges the pull request that adds this paragraph). When several requirements merge close
together, one reconciliation may cover every requirement merged to `main` since the last
reconciliation. It is still opened immediately after those merges and before implementation of
the next requirement begins, and it never waits for a pull request that has not yet merged. Step 3
applies to each requirement it covers, each with its own dated merge evidence and Appendix E entry;
steps 4 to 7 are done once, with Last Completed set to the newest merged requirement, and step 5
adds one change-log entry naming every requirement covered and moves the oldest kept entry once.
The mechanical parts (the claims block, the report identity rows, counts
and metrics, the ledger rows with their dated merge evidence, the backlog rows, the change-log
rotation and the hosting-spend figures) are produced by a repository tool that the engineering
lead runs and checks with `node scripts/progress-metrics.mjs --check` and
`pnpm progress-site:build`; until that tool is merged through a tooling PR, they are produced by
hand. The narrative parts (the section 1 snapshot prose, the Appendix E entries and the change-log prose)
are written and reviewed as before.

This is an explicit governance step, not automation; no CI or bot performs it. The engineering lead
runs the reconciliation and any tool it uses.

## Layout

Since 2026-11-01 (owner decision) the report has three parts. Sections 1 to 4 are the current
picture: snapshot, founder decisions required, the dashboard by wave, and the recent and next
requirements. Sections 5 to 10 are the plan: roadmap, current wave detail (the complete ledger
with merge evidence and the exit-gate mapping), key decisions, risks, metrics and the ten most
recent change-log entries. The appendices are reference material that rarely changes: product
vision, development strategy, product surfaces, platform architecture, completed work in detail,
glossary, status rules and known documentation gaps. A fact is recorded in one place; other
sections point to it rather than repeat it.

## Change log discipline

The change log records meaningful milestones (merges, roadmap changes, blockers, founder decisions,
material architecture decisions) only. It is not a copy of git history.

## Published view

`scripts/progress-site` renders this report into a private, read-only website (Cloudflare Workers
Static Assets behind Cloudflare Access; see `scripts/progress-site/README.md`). The website is
derived presentation only: the Markdown report on `main` remains the single source of truth, the
generated output is never committed or maintained by hand, and publishing changes no requirement
lifecycle state or count. Authentication and authorisation belong to the deployment and access
layer, never to the report or its renderer.

Since 2026-10-31 (owner decision) the published page also carries a "Live activity" section: open
pull requests, CI results, recent commits, and whether `main` has moved past the report's evidence
commit, read from GitHub at request time by the site's Worker with a read-only token held by the
deployment. That section is derived and non-authoritative: it shows GitHub facts only, never a
requirement lifecycle status, and it does not alter the rule that DONE means merged to `main` and
recorded in this report. Between a merge and its reconciliation it is expected to read "main is N
commits ahead of the report"; after the reconciliation merge is published it reads "Report matches
main". Since 2026-11-29 the report on `main` is current at every merge, and the
SHA the section compares is the last synchronisation point, so the section now reads "main is N commits past the report's last synchronisation", which is
not a pending reconciliation. The website may also derive visual summaries (a sequence board, a delivery timeline) only
from this report's own tables and claims block; every plotted value traces to a report row and the
build fails rather than approximates. The current wave ledger (section 6) therefore keeps the
complete sequence table with a `merged via pull request #N on YYYY-MM-DD` evidence entry for every
DONE requirement. Since 2026-11-29 a requirement completed in its own pull request carries
`completed by pull request #N on YYYY-MM-DD` instead; exactly one of the two per DONE row.
