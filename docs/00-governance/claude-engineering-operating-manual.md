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

The prefix is necessary, not sufficient: the commit must be non-merge, non-empty and change at
least one non-documentation path. Documentation under `docs/`, Markdown/reStructuredText files,
and standard README/CHANGELOG/CLAUDE/AGENTS/CONTRIBUTING/LICENSE documents are not implementation
evidence by themselves. An approved Phase 1 plan must never count as completed implementation.
The progress script reads committed paths and ancestry, not the feature branch's unmerged files
or optimistic commit wording. A documentation-only requirement needs a separately reviewed evidence
rule; do not invent a source change or DONE status to inflate the count.

An implementation commit may also be partial: its presence never forces a requirement to DONE.
An explicitly `IN_PROGRESS` or `BLOCKED` requirement may contain merged implementation while
remaining incomplete. Both DONE gates above still apply before it enters the completed count.

## Branch rule

The copy on `main` is the authoritative founder view of merged progress. A requirement branch may
update the report only for its own requirement, to `IN PROGRESS` or `IMPLEMENTED / AWAITING MERGE`,
and must state the branch it describes. **A feature branch never marks itself DONE.**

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

## Post-merge freshness rule

Immediately after a requirement PR is merged and **before implementation of the next requirement
begins**, on a branch created from the updated `main`:

1. update local `main`;
2. run `node scripts/progress-metrics.mjs` and reconcile the report against `main`;
3. set the merged requirement to `DONE` in the dashboard, Wave detail and requirement tables;
4. update Last Completed, Current Requirement and Next Requirement;
5. update counts, the claims block and the change log;
6. record the authoritative `main` commit SHA and the date in the report header;
7. confirm with `node scripts/progress-metrics.mjs --check`.

This is an explicit governance step, not automation; no CI or bot performs it. Under the founder
decision `docs/00-governance/automation-risk-policy.md`, the `fixora-automation` controller may
perform it, following these same steps and the same freshness rule, checked mechanically against
repository evidence and reviewed independently before it merges. No CI job performs it.

The header and claims block pin the full 40-character main snapshot used for reconciliation,
not the future report merge's own SHA. The checker accepts that snapshot at current main or as
an ancestor only when every intervening commit changes exclusively
`docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md` (empty commits are harmless). Any other changed
path, including a change later reverted, requires a fresh reconciliation. Unknown or non-ancestor
SHAs fail closed. Counts, lifecycle and reachable implementation evidence are still checked
against current main, and the visible header must cite the snapshot. This narrow report-only
exception avoids an endless self-merge freshness loop; it grants no implementation or worker
authority and does not treat arbitrary documentation changes as harmless.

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
