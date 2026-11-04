# FIX-EVT-003B - Events: redispatch of a job lost from Redis after publication

**Status:** DONE  
**Wave:** 2 - Diagnosis (delivered before the first invited users)  
**Sequence:** 17 of 20 (merges before FIX-VS-002; delivered before the first invited users)  
**Priority:** P0  
**Owner:** platform (outbox, queues, worker)  
**Participating domains:** none; the registered consumers of each event are referenced, not changed  
**Client applications:** none  
**Dependencies:** FIX-EVT-003, FIX-ID-004  
**Required reading:** FIX-EVT-003 requirement (Redis Usage: a lost job is redispatched from the outbox); `docs/implementation/FIX-ID-004-plan.md` section 1.11 (review finding N, open limitation) and section 2.5; FIX-ID-004 plan decision D13 (consumer marker window); FD-14 statement 8 (outbox and duplicate markers 30 days); Architecture Constitution (sections 11, 14, 20, 21, 31, 33); `docs/execution/wave-2/founder-decisions-needed.md` section 1 (decision of 2026-11-03, item 2); the Wave 2 execution sequence (`docs/execution/wave-2/execution-sequence.md`)

**Early start (analysis, not an approval):** CANNOT START before FIX-ID-004 is DONE on `main`: the consumer runner and the worker are the code this item changes, and Wave 1 owns them until then. The founder's decision of 2026-11-03 places the item before the first invited users, not earlier.

## Business Objective

Stop an event being lost because Redis lost its job after the dispatcher had marked the outbox row published. Open limitation N of the FIX-ID-004 plan is closed before any homeowner outside the team uses the platform.

## User / Actor

No end-user actor. The dispatcher, the scheduler and the registered consumers act as system actors.

## Preconditions

- FIX-EVT-003 and FIX-ID-004 are DONE on `main`.
- The consumer marker window of FD-14 statement 8 (30 days) is in force for `consumer-dedupe-marker`.

## Trigger

An outbox row is marked published, and its job is absent from Redis before every registered consumer of that event has applied it.

## Primary Flow

1. The platform finds published outbox rows that a registered consumer has not applied (no marker) and whose job is no longer in Redis.
2. It redispatches each such event through the normal dispatch path, using the outbox row as the source.
3. Each consumer applies the event under `consumeOnce`; a consumer that already applied it sees a duplicate and changes nothing.
4. Each redispatch is recorded with the event id, the consumer and the correlation id.

The detection rule, the sweep interval and the publication mark are design choices. They belong to the plan, which records each as a numbered decision.

## Alternative Flows

- None.

## Failure Flows

- Redis unavailable during detection: nothing is redispatched, nothing is re-marked; the next run retries.
- A row older than the consumer marker window: not redispatched automatically; it is recorded for an operator check.
- A redispatched job fails in a consumer: the existing retry and exhaustion records apply unchanged.

## Owned / Referenced Entities

Outbox rows and job failure records (platform, referenced); consumer markers (read).

## State Transitions

None in any domain.

## Business Rules / Invariants

- A lost job is redispatched from the outbox; the outbox row and the consumer markers are the record of what was sent.
- A redispatch never applies an event twice.
- No event payload, registry entry or consumer business rule changes.

## Policy Decisions

None.

## Authorization

System actors only.

## API Contracts

None.

## Events Published

None (no new event type; a redispatch re-sends an existing envelope).

## Events Consumed

None new.

## Background Jobs

One redispatch sweep on the worker's scheduler, bounded by the same window as the marker class.

## Data Changes

Any schema change the plan chooses needs its own migration and a retention class.

## R2 Objects

None.

## Redis Usage

Redispatch re-adds jobs to `core-jobs` with the event id as the job id.

## Idempotency

`consumeOnce` on every consumer; the sweep itself is idempotent.

## Concurrency

Two sweeps running at once redispatch an event at most once per consumer.

## Audit Requirements

Each redispatch is recorded (event id, consumer, correlation id, time).

## Observability

Count of redispatches and of rows past the window; both visible on the worker's dashboard.

## Security / Privacy

Event ids and consumer names only in logs and records; no payload.

## Offline Behavior

None.

## Realtime Behavior

None.

## Ops Fallback

Rows past the window and redispatch failures appear as job failure records.

## Feature Flags

None.

## Acceptance Criteria

- [x] AC-01 A job removed from Redis after its outbox row is marked published, and before any consumer applies it, is redispatched and applied once per consumer (integration, real PostgreSQL and Redis; the queue is emptied in the test).
- [x] AC-02 An event that every consumer has already applied is not redispatched, or if it is, changes nothing.
- [x] AC-03 Running the sweep twice gives one application per consumer.
- [x] AC-04 An outbox row older than the consumer marker window is not redispatched automatically; it is recorded for an operator check.
- [x] AC-05 Each redispatch records the event id, consumer and correlation id, and no payload (log-capture test).
- [x] AC-06 Redis unavailable during the sweep loses nothing and re-marks nothing; the next sweep after Redis returns completes the work (failure test).
- [x] AC-07 No event payload, registry entry or consumer contract changes (contract suite unchanged).
- [x] AC-08 The completion report cites FIX-ID-004 plan section 1.11, item N, as closed.

## Unit Tests

Detection rule and window arithmetic.

## Integration Tests

Sweep and consumers on PostgreSQL and Redis, with the queue emptied between publication and consumption.

## Contract Tests

None; AC-07 is checked by the existing suites.

## E2E Tests

None.

## Failure Tests

Redis down during the sweep; duplicate redispatch; row past the window; a redispatched job that fails in a consumer.

## Out of Scope

- Changing the dispatcher's publication mark for rows that are not lost (decided in the plan only if AC-01 needs it).
- Forged-job handling (FIX-ID-004 review finding B, already closed).
- Any Diagnosis or Home behaviour.

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| None for the founder | Detection rule, sweep interval and publication mark are engineering choices recorded in the plan (numbered, with the recommended option) | Engineering, within FD-14 and ADR-0011 | Nothing |

Register IDs and recommendations are in `docs/execution/wave-2/founder-decisions-needed.md`. No value above is invented.

## Definition of Done

- [x] Architecture rules satisfied: no cross-domain table write or repository/infrastructure import; vendor SDKs only behind adapters; authorization server-side
- [x] Migrations tested (0022, expand only; static checks and the real-database suites)
- [x] Contracts updated: OpenAPI, event schemas and registry, generated client, as applicable (none expected)
- [ ] Tests pass: unit, integration, contract, E2E and failure tests listed above
- [x] Observability added; no sensitive content in logs, events or analytics
- [x] Failure and Ops behaviour implemented as stated
- [x] Docs updated: package and app READMEs, `docs/runbooks/` where named
- [x] Independent review recorded at tier STANDARD (operating model section 3)
- [ ] Progress report updated for this requirement on the branch (Operating Manual section 24); DONE only by the reconciliation after merge
