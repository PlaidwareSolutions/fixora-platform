# FIXORA
# Requirement + Claude Prompt Templates

# 1. Requirement File Template

Use one file per implementation requirement:

```text
docs/requirements/<wave>/<REQUIREMENT-ID>.md
```

Template:

```markdown
# <REQUIREMENT-ID> - <Title>

Status: DRAFT | READY | IN_PROGRESS | BLOCKED | DONE
Wave:
Priority:
Owner domain:
Participating domains:
Client applications:
Dependencies:
Required reading:

## Business Objective

## User / Actor

## Preconditions

## Trigger

## Primary Flow

1.
2.
3.

## Alternative Flows

## Failure Flows

## Owned / Referenced Entities

## State Transitions

## Business Rules / Invariants

## Policy Decisions

Identify policy name/versioning requirements.
Do not hardcode unresolved thresholds.

## Authorization

Actor:
Permission:
Resource relationship:
Negative cases:

## API Contracts

Method/path:
Request:
Response:
Errors:
Idempotency:
Expected version/concurrency:

## Events Published

Event:
Version:
Payload:
Outbox required:

## Events Consumed

Event:
Consumer behavior:
Dedupe:

## Background Jobs

Job:
Queue:
Retry:
Timeout:
Dead-letter/Ops:

## Data Changes

Owner schema:
Tables:
Migration:
Indexes:
Backfill:
Retention/classification:

## R2 Objects

Prefix:
Classification:
Upload/read authorization:
Retention:

## Redis Usage

Queue/cache/lock only:
TTL:
Authoritative? MUST be no.

## Idempotency

## Concurrency

## Audit Requirements

## Observability

Logs:
Metrics:
Trace/correlation:
Business health:

## Security / Privacy

## Offline Behavior

## Realtime Behavior

## Ops Fallback

## Feature Flags

## Acceptance Criteria

- [ ] AC-01
- [ ] AC-02

## Unit Tests

## Integration Tests

## Contract Tests

## E2E Tests

## Failure Tests

## Out of Scope

## Open Decisions

## Definition of Done

- [ ] Architecture rules satisfied
- [ ] Migrations tested
- [ ] Contracts updated
- [ ] Tests pass
- [ ] Observability added
- [ ] Failure/Ops behavior implemented
- [ ] Docs updated
```

# 2. Claude Implementation Prompt Template

```text
IMPLEMENT <REQUIREMENT-ID> - <TITLE>

You are working in the Fixora monorepo.

REQUIRED READING
1. /CLAUDE.md
2. Architecture Constitution
3. <requirement required_reading>
4. relevant approved ADRs
5. docs/requirements/<wave>/<REQUIREMENT-ID>.md

RULES
- The requirement and architecture are authoritative.
- Do not create a new service/database/queue/domain dependency/vendor coupling unless explicitly required.
- Do not write another domain's tables or import its repositories.
- Do not invent founder/legal/commercial thresholds.
- If a material architecture change is needed, create an ADR proposal and stop only the affected portion.

PHASE 1 - PLAN
Before changing code, report:
- owning domain/aggregate
- state transitions
- data/migrations
- API contract
- events/jobs
- auth/policy
- idempotency/concurrency
- audit/observability
- failure/Ops fallback
- client impact
- tests
- files/packages expected to change

Validate the plan against the Architecture Constitution.

PHASE 2 - IMPLEMENT
Implement the approved requirement with the smallest coherent change set.
Update migrations, OpenAPI, event registry/schemas, domain manifests and docs when affected.

PHASE 3 - VERIFY
Run all applicable:
- lint
- format check
- typecheck
- architecture tests
- unit tests
- integration tests
- contract validation
- migration validation
- build
- E2E/failure tests

PHASE 4 - REPORT
Return:
Requirement:
Implemented:
Files changed:
Migrations:
Contracts/events:
Tests/results:
Deployment/config:
Security/observability:
Open decisions:
ADR required:
Follow-ups:
Progress report: updated | not affected (reason) - see Operating Manual section 24
```

# 3. Claude Planning-Only Prompt

Use when you want review before code:

```text
PLAN <REQUIREMENT-ID>. Do not edit code.

Read the required sources and produce:
1. architecture mapping
2. proposed files
3. data migration
4. command/query design
5. API/event changes
6. auth/policy/idempotency/concurrency
7. failure/Ops behavior
8. test matrix
9. risks/open decisions
10. ADR needs

Explicitly identify any conflict with existing architecture.
```

# 4. Architecture Review Prompt

```text
REVIEW IMPLEMENTATION OF <REQUIREMENT-ID> AGAINST FIXORA ARCHITECTURE.

Do not redesign the feature.

Check:
- ownership
- domain boundaries
- state transitions
- policy
- authorization
- data
- outbox/events
- idempotency/concurrency
- provider abstraction
- audit
- observability
- PWA/offline rules
- failure/Ops fallback
- tests
- documentation

Return findings by severity:
BLOCKING
IMPORTANT
NON-BLOCKING

For each finding cite the violated Fixora rule/document and propose the smallest correction.
```

# 5. Bug-Fix Prompt

```text
FIX BUG <BUG-ID> RELATED TO <REQUIREMENT-ID>.

First reproduce or establish a failing test.
Do not bypass domain invariants or architecture to make the symptom disappear.
Identify root cause, owner domain and regression surface.
Implement the smallest safe fix.
Add regression test.
Run affected contract/integration/E2E checks.
Report whether the original requirement or documentation needs correction.
```

# 6. Migration Prompt

```text
IMPLEMENT DATA MIGRATION FOR <REQUIREMENT-ID>.

Identify:
- owner schema
- expand/migrate/contract phases
- compatibility window
- backfill strategy
- indexes/locking risk
- rollback behavior
- observability
- production safety checks

Do not perform destructive same-deploy migration.
```

# 7. Event Prompt

```text
ADD/CHANGE CANONICAL EVENT FOR <REQUIREMENT-ID>.

Define owner, event type, version, payload schema, classification, outbox behavior, consumers, idempotency, correlation/causation and evolution compatibility.

Update registry/schema and producer/consumer contract tests.
```

# 8. Client/PWA Prompt

```text
IMPLEMENT CLIENT REQUIREMENT <REQUIREMENT-ID>.

Use the Client & Experience Architecture Standard and relevant app spec.

Keep business authority server-side.
Define loading/empty/error/retry/conflict/offline/update/accessibility states.
For Technician offline mutations, preserve operation ID/idempotency and expected version.
Never cache sensitive data/media longer than required.
Add analytics/observability without leaking sensitive content.
```

# 9. Definition-of-Done Review Prompt

```text
VERIFY DEFINITION OF DONE FOR <REQUIREMENT-ID>. Do not add unrelated features.

Map every acceptance criterion to evidence/test.
List required checks and results.
Identify missing migration/contract/event/audit/observability/failure documentation.
Return READY TO MERGE only if no blocking item remains.
```
