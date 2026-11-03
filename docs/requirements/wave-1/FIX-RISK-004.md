# FIX-RISK-004 - Trust & Risk: canonical events and consumers

**Status:** DONE (implemented on pull request #174; DONE on `main` is set by the reconciliation after merge)  
**Wave:** 1 - Identity + Property + Policy  
**Sequence:** 14 of 21  
**Priority:** P0  
**Owner:** trust-risk  
**Participating domains:** none in Wave 1. Every domain that declares a policy may later consume `POLICY_VERSION_ACTIVATED` and `POLICY_VERSION_RETIRED`; the five events Trust & Risk consumes are published by later waves.  
**Client applications:** none  
**Dependencies:** FIX-RISK-002, FIX-DATA-007, FIX-EVT-001, FIX-EVT-002, ADR-0012 Role vocabulary  
**Required reading:** Trust & Risk Domain Specification sections 9, 10 and 16; Canonical Event Catalog (`docs/05-platform/canonical-event-catalog.md`) sections 3, 7, 10, 19 and 24; `contracts/events/README.md` and `contracts/events/registry.json`; `platform/outbox/README.md`; ADR-0010 Policy engine semantics (PE-4, PE-16, PE-20); ADR-0011 Cross-domain call pattern (rules T3 and E1); ADR-0012 Role vocabulary (system-actor registry); the FIX-DATA-007 implementation record (scheduler and retention registry); the FIX-RISK-002 implementation record; founder decision FD-14, statement 8

## Business Objective

Publish the two Trust & Risk events Wave 1 produces, `POLICY_VERSION_ACTIVATED` and `POLICY_VERSION_RETIRED`, as registered canonical events written through the transactional outbox in the same transaction as the change.

Add the housekeeping job that retires versions whose effective window has closed and publishes their retirement. Record that Trust & Risk consumes no event in Wave 1.

## User / Actor

- The administrator whose `ActivatePolicyVersion` or `RetirePolicyVersion` command (FIX-RISK-002) causes the event: actor type `user`.
- The housekeeping job, which writes as a registered `system` actor (ADR-0012 system-actor registry).
- Future consumers: domains that react to a policy change. None exists in Wave 1.

## Preconditions

- FIX-RISK-002, FIX-EVT-001 and FIX-EVT-002 are DONE. The Wave 1 entry gates hold, so ADR-0010, ADR-0011 and ADR-0012 are Accepted.
- FIX-DATA-007 is DONE: it owns the worker's minimal scheduler that the housekeeping job uses.
- FIX-HOME-004 (sequence 12) has added the event-registry fields `pii_classification` and `retention_class` (a shared contract it owns). This requirement fills them for its events and does not redefine them.

## Trigger

Begin when this requirement reaches its sequence position and its dependencies and the entry gates are green.

## Primary Flow

1. Read the required sources; produce the plan with its decision list.
2. Write the payload schemas and examples for `POLICY_VERSION_ACTIVATED` v1 and `POLICY_VERSION_RETIRED` v1 under `contracts/events/trust-risk/`. Move both registry entries from `pending` to `registered`. `pnpm events:validate` passes.
3. Export the event constants and payload types from `src/contracts/events.ts`.
4. In `ActivatePolicyVersion` and `RetirePolicyVersion`, append the event with `outbox.append` in the same transaction as the state change and the audit record (PE-20).
5. Implement `PolicyEffectiveDateActivation` as housekeeping (PE-16). It finds `ACTIVE` versions whose `effective_to` has passed and retires each through `RetirePolicyVersion` with the fixed reason code `EFFECTIVE_WINDOW_CLOSED`, which appends `POLICY_VERSION_RETIRED` with an audit record, one version per transaction. It is registered with the FIX-DATA-007 scheduler and writes as the system actor `trust-risk.policy-effective-date-activation` (kind `job`), appended to the system-actor registry of FIX-ID-001 (ADR-0012). `RetirePolicyVersion` accepts no other system actor.
6. Record in the manifest and domain README that Trust & Risk consumes no event in Wave 1, and why.
7. Amend Trust & Risk specification section 16 ("PolicyEffectiveDateActivation is housekeeping; correctness never depends on it", ADR-0010 PE-16).
8. Run the checks and report.

## Alternative Flows

- **The job does not run.** Resolution already uses only the window (ADR-0010 PE-4), so an expired version stops applying on time. Only its state change and event are delayed.
- **A version expires and is retired by an administrator at once.** The first to commit retires it; the other sees a refusal or nothing to do, and exactly one `POLICY_VERSION_RETIRED` is written.

## Failure Flows

- The outbox append fails: the whole transaction rolls back. No state change, audit row or event is left.
- A payload does not validate against its registered schema: `outbox.append` refuses it, and the command or job fails with nothing written.
- The job fails on one version: that version's transaction rolls back and the job continues with the next. The failure is logged with the version identifier and counted. A crash leaves committed versions committed and the rest for the next run.
- Dispatch failures after commit follow the FIX-EVT-003 dispatcher: retry, back-off, parking and a failure record.

## Owned / Referenced Entities

Owned: `PolicyVersion` (state and window, read and transitioned); the two event contracts.

Referenced: `platform.outbox_events` through `@fixora/platform-outbox`; the system-actor registry entry; the FIX-DATA-007 scheduler.

## State Transitions

`ACTIVE -> RETIRED`, by the command (FIX-RISK-002) or by the job when `effective_to` has passed. Both use the FIX-RISK-003 transition; no new transition is added.

## Business Rules / Invariants

1. A material state change and its event commit together or not at all (Constitution section 6).
2. The event payload carries the policy name, version, scope nodes and effective window. A consumer reads the window from the payload, never from the event's arrival time (PE-16).
3. Payloads carry identifiers, states, reason categories and policy references only (Canonical Event Catalog sections 10 and 19): no parameter values beyond what the plan shows to be needed, no context, no personal data.
4. The envelope's `actor_type` is `user` or `system`, and `actor_id` is an internal identifier (ADR-0012; FD-14 statement 3).
5. Correlation and causation identifiers come from the current unit of work.
6. One version is retired once and produces one `POLICY_VERSION_RETIRED`, whichever path retires it.
7. No other Trust & Risk event is registered. Their entities are out of Wave 1 scope, and no event exists for holds: deletion workflows ask the hold query at deletion time (FIX-RISK-002).

## Policy Decisions

None declared. The job applies the ADR-0010 window rule only; it introduces no business threshold.

## Authorization

- **Actor:** an administrator through the FIX-RISK-002 commands (reached by the FIX-RISK-005 routes); the job as its registered system actor.
- **Permission:** unchanged for the commands. The job is not a principal and does not call `authorize`. The retire operation it calls names the system actors allowed to invoke it, and refuses any other (ADR-0012).
- **Resource relationship:** not applicable.
- **Negative cases:** an unregistered or unlisted system actor invoking the job's retire operation is refused.

## API Contracts

- **Method/path:** no new route.
- **Errors:** unchanged.
- **Idempotency:** a repeated activate or retire writes no second event: the state machine or the expected version refuses it. HTTP replay with the same `Idempotency-Key` is tested on the FIX-RISK-005 routes.

## Events Published

- **Event:** `POLICY_VERSION_ACTIVATED` (`fixora.trust_risk.policy_version_activated`) and `POLICY_VERSION_RETIRED` (`fixora.trust_risk.policy_version_retired`).
- **Version:** 1.
- **Payload:** policy name, version identifier, scope nodes, `effective_from` and `effective_to`, and, for retirement, whether it was by command or by window close. The final fields are fixed in the plan and the JSON schema.
- **Outbox required:** yes, in the same transaction as the state change and the audit record.

## Events Consumed

- **Event:** none in Wave 1. `SAFETY_ESCALATED`, `WORK_COMPLETED`, `PAYMENT_CAPTURED`, `CREDENTIAL_EXPIRED` and `REVIEW_SUBMITTED` (specification section 10) are published by later waves; their consumers arrive then. `USER_REGISTERED` is not consumed: the founder decided on 2026-11-02 that registration is not risk-screened in Wave 1 (ADR-0011 OD-0011-1).
- **Consumer behavior:** not applicable.
- **Dedupe:** not applicable. No consumer runner is needed by this requirement.

## Background Jobs

- **Job:** `PolicyEffectiveDateActivation` (housekeeping).
- **Queue:** none. The job runs on the in-process FIX-DATA-007 scheduler in `fixora-worker`, with no queue.
- **Retry:** the next scheduled run picks up anything left. A run is idempotent: a retired version is not touched again.
- **Timeout:** bounded per run; the value is fixed in the plan from the FIX-DATA-007 scheduler's conventions. It is not a business threshold.
- **Dead-letter/Ops:** a version that fails repeatedly is logged and counted at error level. An `OpsCase` arrives with Operations (Wave 8).

## Data Changes

- **Owner schema:** `risk` (no new table expected); `platform.outbox_events` rows through the outbox API.
- **Migration:** none expected; if the job needs an index on `effective_to` for `ACTIVE` rows, it is an expand-only migration.
- **Retention/classification:**
  - Delivered outbox rows are kept 30 days (FD-14 statement 8), expired by the FIX-DATA-007 registry, not by Trust & Risk.
  - The durable record of a change is the version row and its audit row, which are not purged (OD-0010-2).
  - The registry fields `pii_classification` and `retention_class` of FIX-HOME-004 are filled for both events.

## R2 Objects

None.

## Redis Usage

- **Queue/cache/lock only:** none. No Redis unless the FIX-DATA-007 scheduler chose a Redis lease lock, which the job then shares. Trust & Risk adds no Redis key.
- **Authoritative?** No.

## Idempotency

- Activate and retire: a repeated transition is refused, so it produces no second outbox row. The `Idempotency-Key` is on the FIX-RISK-005 routes.
- Job: retiring an already `RETIRED` version is a no-op that writes nothing.

## Concurrency

The job and a retire command racing on one version: the expected-version update lets exactly one commit, so exactly one event is written.

## Audit Requirements

Each job retirement records an audit event with the system actor, action, version, before and after state, and the reason "effective window closed", in the same transaction as the change and the event. Command audit is unchanged from FIX-RISK-002.

## Observability

- **Logs:** each job run logs counts of retired, skipped and failed versions with correlation identifiers; each failure logs the version identifier.
- **Metrics:** versions retired by path (command or window); job run duration and failures. Dispatch lag comes from the FIX-EVT-003 dispatcher metrics.
- **Trace/correlation:** the job run starts a unit of work; each outbox row carries its correlation identifier.
- **Business health:** number of `ACTIVE` versions past `effective_to` (should be zero after a run).

## Security / Privacy

Payloads are references only, so events carry no personal data. The system actor is registered and least-privilege: it may only retire versions whose window has closed.

## Offline Behavior

None.

## Realtime Behavior

None. A future client view of policy state refetches authoritative data.

## Ops Fallback

If the job stops, resolution stays correct (PE-4); an administrator can retire versions through the FIX-RISK-005 authoring route. No direct table edit.

## Feature Flags

None.

## Acceptance Criteria

- [x] AC-01: Both events are `registered` in `contracts/events/registry.json` with v1 schemas and examples; `pnpm events:validate` and the contract tests pass; an example missing a required field fails validation.
- [x] AC-02: `ActivatePolicyVersion` writes the state change, the audit row and one `POLICY_VERSION_ACTIVATED` outbox row in one transaction; a forced failure after the state change leaves none of them.
- [x] AC-03: `RetirePolicyVersion` does the same with `POLICY_VERSION_RETIRED`.
- [x] AC-04: Repeating a committed activation or retirement at the same expected version is refused and leaves exactly one outbox row.
- [x] AC-05: The outbox row's envelope carries the unit of work's correlation identifier, `actor_type: user` and the internal actor identifier; the payload carries the effective window.
- [x] AC-06: The job retires an `ACTIVE` version whose `effective_to` has passed, with its audit row and one `POLICY_VERSION_RETIRED` as `system`; a second run writes nothing.
- [x] AC-07: The job and a retire command racing on one version produce exactly one retirement and one event (integration test).
- [x] AC-08: The job's retire operation refuses a system actor that is not listed for it.
- [x] AC-09: Resolution ignores an expired version whether or not the job has run.
- [x] AC-10: An outbox row written by this requirement is dispatched to its queue by the existing dispatcher (integration test with the in-memory or CI Redis publisher).
- [x] AC-11: The manifest and README state that no event is consumed in Wave 1; specification section 16 is amended; the system-actor registry has the job's entry. (Manifest comment, README and registry entry on #174; the section 16 amendment merged with founder approval on pull request #178, OD-RISK-004-01.)
- [x] AC-12: Checks green; completion report written.

## Unit Tests

Payload builders against the schemas; the job's selection and skip logic; the system-actor allow list.

## Integration Tests

Atomicity of state, audit and outbox (AC-02, AC-03); idempotent retry (AC-04); job runs and races (AC-06, AC-07); dispatch (AC-10).

## Contract Tests

Registry and schema validation of both events and their examples; a producer contract test that builds each payload from a real aggregate and validates it.

## E2E Tests

None in CI. After merge, the smoke check confirms the worker starts with the new scheduled job on Development and Staging.

## Failure Tests

Outbox append failure, invalid payload, job failure on one version, unlisted system actor.

## Out of Scope

- Consumers of any event, and the worker's consumer runner (FIX-ID-004 or the readiness proof).
- Events for complaints, claims, findings, eligibility blocks, overrides, suspensions and holds.
- Risk screening of new accounts: none in Wave 1 (ADR-0011 OD-0011-1, decided by the founder on 2026-11-02; revisited before beta).
- The scheduler itself (FIX-DATA-007).
- Outbox row expiry (FIX-DATA-007).

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| ADR-0011 OD-0011-1 | Whether registration is risk-screened, and so whether Trust & Risk consumes `USER_REGISTERED`. Decided: no screening in Wave 1, revisited before beta | Founder | Nothing; nothing is consumed |
| FD-14 F-3 | Retention of audit records | Founder with counsel and a CPA | Nothing; nothing is purged |
| OD-0010-2 | Retention of policy decisions and versions | Founder with counsel | Nothing; nothing is purged |
| Plan decision | Payload fields beyond policy, version, scope and window | Engineering lead | Nothing |

## Definition of Done

- [x] Architecture rules satisfied
- [x] Migrations tested (if any)
- [x] Contracts updated (event registry, schemas, examples)
- [x] Tests pass
- [x] Observability added
- [x] Failure/Ops behavior implemented
- [x] Docs updated
- [ ] Progress report updated per Operating Manual section 24 (DONE only after merge, by the reconciliation)
