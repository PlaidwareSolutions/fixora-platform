# FIX-RISK-006 - Trust & Risk: risk findings

**Status:** DONE  
**Wave:** 2 - Diagnosis  
**Sequence:** 06 of 20  
**Priority:** P1  
**Owner:** trust-risk  
**Participating domains:** Trust & Risk; Diagnosis & AI (publishes `SAFETY_ESCALATED`)  
**Client applications:** none  
**Dependencies:** FIX-RISK-002, FIX-RISK-004, FIX-DIAG-004, ADR-0010, ADR-0011  
**Required reading:** Trust & Risk Domain Specification sections 3, 5, 6, 9, 10 and 17; ADR-0010; ADR-0011 (T3, E1, S4); business plan sections 4.2 and 4.5; FIX-RISK-001 to 004 records; Architecture Constitution (sections 3, 5, 6, 11, 14, 20, 21, 23, 31, 33); the Wave 2 execution sequence (`docs/execution/wave-2/execution-sequence.md`); `docs/execution/wave-2/founder-decisions-needed.md`

**Early start (analysis, not an approval):** CAN START before the Wave 1 exit gate after FIX-DIAG-004 Part A has registered `SAFETY_ESCALATED`; FIX-RISK-002 and FIX-RISK-004 are DONE. It touches only `domains/trust-risk`. FIX-RISK-005 (authoring routes) is still open in Wave 1 and is not an input. The owner has not approved any early start.

## Business Objective

Give Trust & Risk its `RiskFinding` entity, the `RecordRiskFinding` command and the `RISK_FINDING_CREATED` event, and a consumer of Diagnosis's `SAFETY_ESCALATED`, so that a safety escalation becomes a durable, reviewable risk record owned by the risk domain (Wave 1 sequence, founder decisions of 2026-11-02).

## User / Actor

The Diagnosis safety escalation (system consumer); a platform reviewer reading the risk queue.

## Preconditions

- FIX-RISK-002 and FIX-RISK-004 are DONE.
- `SAFETY_ESCALATED` has a registered contract (FIX-DIAG-004 Part A).

## Trigger

FIX-RISK-006 reaches sequence position 6 and FIX-DIAG-004 Part A is merged.

## Primary Flow

1. Write the plan and migration for `risk.risk_findings`: subject reference (case id), kind, severity set from governed data, source event, status, created time, with the policy version that classified it when one did.
2. Implement `RecordRiskFinding` in the existing command pattern (route-less: called by the consumer and by an authorised reviewer route).
3. Register `RISK_FINDING_CREATED` and append it in the same transaction.
4. Implement the consumer `trust-risk.safety-escalated` under `consumeOnce`: it reads the event through the registered schema (E1), records one finding per escalation, writes an audit row, and never calls Diagnosis (S4: Trust & Risk declares no port).
5. Add `ListRiskQueue` filtered to findings, with authorization (platform reviewer only).

## Alternative Flows

- An escalation for an already-recorded case and cause is idempotent.

## Failure Flows

- An unregistered or malformed event is rejected by the runner, not applied.

## Owned / Referenced Entities

`RiskFinding` (owned); the case id as a reference.

## State Transitions

Finding status `OPEN -> ACKNOWLEDGED -> CLOSED` is a plan proposal; the specification defines no finding state machine (proposed amendment A-4). Nothing escalates a finding automatically to adverse action (invariant 6).

## Business Rules / Invariants

- Safety-critical uncertainty fails closed (invariant 3).
- Fraud signals and findings do not trigger adverse action by themselves (invariant 6).
- Findings reference, never copy, media or transcript.

## Policy Decisions

The finding's severity is data in the safety policy version when one is active; with none, severity is `unclassified` and the finding is queued for review.

## Authorization

Permission `risk.finding.read` and `risk.finding.record` held by `platform_admin` by default (ADR-0012 R12); no customer access.

## API Contracts

Read route for the risk queue; no create route for customers.

## Events Published

`RISK_FINDING_CREATED`.

## Events Consumed

`SAFETY_ESCALATED`.

## Background Jobs

None.

## Data Changes

New table and indexes in `risk`; contract files; registry change.

## R2 Objects

None.

## Redis Usage

None.

## Idempotency

One finding per (event id) via `consumeOnce`; `RecordRiskFinding` takes an operation id.

## Concurrency

Version column on the finding.

## Audit Requirements

Finding creation by consumer and by reviewer.

## Observability

Findings by severity; consumer lag.

## Security / Privacy

RESTRICTED-class handling of reasons; no media content.

## Offline Behavior

None.

## Realtime Behavior

None.

## Ops Fallback

Unprocessed events appear in the consumer's job failures.

## Feature Flags

None.

## Acceptance Criteria

- [x] AC-01 A `SAFETY_ESCALATED` event creates exactly one finding and one `RISK_FINDING_CREATED` row (integration).
- [x] AC-02 A duplicate delivery creates nothing new.
- [x] AC-03 The consumer imports no Diagnosis package (architecture test).
- [x] AC-04 Anonymous 401, no permission 403 with nothing written.
- [x] AC-05 Event contract and registry validate (`pnpm events:validate`).
- [x] AC-06 A finding survives deletion of the case's media (retention left to OD-W2-04 and counsel; nothing is deleted).

**Recorded note (2026-11-05):** AC-06 is proved structurally, because no media deletion exists yet: no foreign key leaves `risk`, no column holds case content and deletion is refused. FIX-DIAG-008 owns the live check.

## Unit Tests

Finding construction and validation.

## Integration Tests

Consumer end to end on PostgreSQL; outbox atomicity.

## Contract Tests

Event schema.

## E2E Tests

None.

## Failure Tests

Malformed event; duplicate; permission denial.

## Out of Scope

- Incidents, complaints, claims, fraud signals (Waves 5, 6).
- Eligibility blocks (Wave 3).
- Operations case creation (Wave 8).
- Severity values and thresholds (OD-W2-04).

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-W2-04 | Hazard categories and severity scale | Founder (FD-03) | Real severity classification; the placeholder is `unclassified` |
| OD-RISK-006-01 | Retention of risk findings | Founder with counsel (brief question 5) | Any expiry; none is built |

Register IDs and recommendations are in `docs/execution/wave-2/founder-decisions-needed.md`. No value above is invented: where one is missing, a governed placeholder keeps the build going and stops only the part that depends on it.

## Definition of Done

- [ ] Architecture rules satisfied: no cross-domain table write or repository/infrastructure import; vendor SDKs only behind adapters; authorization server-side
- [ ] Migrations tested (or none, stated)
- [ ] Contracts updated: OpenAPI, event schemas and registry, generated client, as applicable
- [ ] Tests pass: unit, integration, contract, E2E and failure tests listed above
- [ ] Observability added; no sensitive content in logs, events or analytics
- [ ] Failure and Ops behaviour implemented as stated
- [ ] Docs updated: package and app READMEs, `docs/runbooks/` where named
- [ ] Independent review recorded at tier STANDARD (operating model section 3)
- [ ] Progress report updated for this requirement on the branch (Operating Manual section 24); DONE only by the reconciliation after merge
