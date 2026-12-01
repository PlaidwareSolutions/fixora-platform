# G-ENG-005-3: Engagement's failed-notification gauges (plan)

**Status:** IN PROGRESS. Branch `gap/G-ENG-005-3-failed-notification-gauge`, cut on `origin/main` at `1146bcdf`.
**Tier:** STANDARD (operating model section 13.3): new worker telemetry over Engagement's own tables; no route, no command, no authorization, audit or migration change.
**Authority:** the gap register entry G-ENG-005-3 (`docs/execution/wave-7/founder-decisions-needed.md`), a lead item; option B, the engineering recommendation, adopted under the owner's standing instruction of 2026-12-01 to proceed on recommended options. OD-W7-19 option A (its second leg: "the existing workflow health metrics (FIX-OBS-003) for a growing failed-notification count"); the FIX-OBS-003 D6 convention (`platform/observability/README.md`, "Workflow health"). Carried to FIX-VS-010's forced-failure run (`docs/implementation/FIX-ENG-005-plan.md`).

## 1. Vehicle

No requirement row carries this gap. Earlier gaps with no row were built on their own branch under a short plan in `docs/implementation/` and merged as their own pull request (G-CMD-RETRY-PERSON-1, G-TECH-009-1, G-FUL-DEL-1, G-SVC-DEL-1), with the register entry updated in the same diff and no requirement set DONE. This gap follows them. Folding it into FIX-VS-010 Part 1 was the fallback; it is not needed, and it would tie new worker telemetry to a proving requirement whose own acceptance criteria read the gauge.

## 2. Decisions

| # | Decision | Detail |
| --- | --- | --- |
| D-1 | Four gauges, by the D6 convention | `engagement.notification.failed_final` (`1`) and `engagement.notification.failed_final.oldest_age` (`ms`): notices in the terminal `FAILED_FINAL` state, and the age of the oldest since its state change. `engagement.notification.needs_person` (`1`) and `engagement.notification.needs_person.oldest_age` (`ms`): `SENT` notices whose latest attempt holds a terminal answer that can never be mapped (`deliveryOutcomeStep` answers `NEEDS_PERSON`: `UNKNOWN` or a code outside the outcome vocabulary), and the age of the oldest since that answer was recorded. Both are states in which a notice waits for a person (OD-W7-19, OD-ENG-003-01). |
| D-1a | Cumulative today; the rise is the signal (review MAJOR 1) | Neither backlog can clear: `FAILED_FINAL` is terminal, an unmapped answer is a dead end, no command records a resolution (G-ENG-005-1) and Engagement's notification retention is deferred. So both counts only grow and `.oldest_age` is in effect the age of the first such notice ever. The signal for OD-W7-19 option A and FIX-VS-010's forced-failure run is the count rising (rate or delta between samples), never the level or the age. Follow-up recorded under G-ENG-005-1: exclude resolved notices from the read once a resolution record exists. |
| D-2 | One label, `channel` | The closed `DELIVERY_CHANNELS` set (`IN_APP`, `EMAIL`). Every channel is set at every sample, zero included (the FIX-RISK-006 D-11 pattern), so a backlog that can clear later reads zero. No identifier, type, recipient, reason or provider value is a label or a log field. |
| D-3 | Engagement reads its own tables | `notificationRepository.readNotificationHealth(tx)`: one statement over `engagement.notifications` and `engagement.delivery_attempts` (state index `notifications_state_changed_idx`). The resolved outcomes are derived from the domain's `classifyOutcome` over `DELIVERY_OUTCOMES`, never restated in SQL. No other schema is read. |
| D-4 | Sampled by `fixora-worker` | `createEngagementWorkflowHealthSampler({ logger, telemetry })` on `@fixora/domain-engagement/application` (the composition-root entry), built once with its gauge handles (the FIX-RISK-002 D19 pattern; `sampleEngagementWorkflowHealth` is the one-shot form): one read transaction per sample; the clock checked as a valid instant first; a failed read, a bad clock or a fault while setting the gauges logged at `error` under a fixed message with `domain` and `error_code` only, never thrown. The worker runs it through `singleFlightSampler` on the FIX-OBS-003 sampling timer (the dispatch poll interval), beside the Trust & Risk sample, and drains it before closing. |
| D-5 | No threshold | How many final failures, or how old, call for action is an operational decision (FIX-OBS-003 D6; Initial Deployment Specification section 48); none is set or invented. The gauge only makes the count readable from metrics; the runbook queries stay valid. |
| D-6 | Not counted here | A stale `SENT` notice whose attempt never answered (FIX-ENG-004 D-9, flagged by the job's log), a withheld first send, and a consumer's `needs-person` row (an open `platform.job_failures` row, already in `jobs.failures.open`). `FAILED` and `RETRYING` are not waiting for a person. Recorded, not built. |

## 3. Tests

- Engagement unit: the sampler sets every gauge for both channels with zero fill and ages from its clock; a failed read is logged once by code with no message, nothing set, nothing thrown; an absent channel reads zero; the instruments' names, units and labels.
- Engagement integration (PostgreSQL): `readNotificationHealth` over seeded notices driven by the FIX-ENG-003 operations: `FAILED_FINAL` on each channel counted; a `SENT` notice with `UNKNOWN` counted as needs-person; a `SENT` notice with an open attempt, a `DELIVERED` notice and a `FAILED`/`RETRYING` notice not counted; the oldest instants.
- Worker: the smoke test's gauge list gains the four names (the real bootstrap over the real schema).
- Rule broken by hand once: recorded in section 5.

## 4. Files

`domains/engagement/src/domain/aggregates/model.ts`, `infrastructure/repositories/notification-repository.ts` (D-3); `application/queries/workflow-health.ts` and its tests (D-1, D-2, D-4); `contracts/application.ts`; `apps/worker/src/bootstrap.ts` and its smoke test; `platform/observability/README.md` (metric table); the register entry G-ENG-005-3 and the FIX-ENG-005 plan pointer.

## 5. Evidence

- `@fixora/domain-engagement` unit: 24 files, 237 tests (6 new in `workflow-health.test.ts`; the transaction walk 46 -> 47 methods). Integration against PostgreSQL 16: 15 files, 215 tests (3 new in `notification-health.integration.test.ts`; the audit inventory scan now skips the four metric names, which share the dotted shape of an action).
- `@fixora/worker`: lint, typecheck and unit green; the smoke test (`bootstrap.integration.test.ts`, 7 tests) asserts the four gauges among the worker's gauges, `IN_APP=0` and `EMAIL=0` on the empty schema, and no failed sample.
- Rules broken by hand once, each failing the integration suite (two tests each), then restored: the final-failure filter widened to `state IN ('FAILED', 'FAILED_FINAL')` (`expected 2 to be 1`); the unmapped-answer filter inverted to count the resolved outcomes (`count 2` expected, 1 read).
- An `EMAIL` notice is moved to `SENT` by hand in the integration test only: the rules refuse an email send while no quiet-hours configuration exists (OD-W7-10), so today only the FIX-ENG-006 channel under a switch-on record can put one there.
- The FIX-ENG-003 source guard (no state literal outside the state machines) holds: the read binds its states as parameters.

## 6. Review fix round (independent review, 2026-12-01)

- **MAJOR 1 (cumulative counts):** D-1a added; the sampler's documentation, the observability README, the Engagement README, the worker comment and the register entry say the counts only grow today and the rise is the signal; a follow-up line under G-ENG-005-1 excludes resolved notices once a resolution record exists.
- **Minor 1:** a new integration case seeds by SQL a `SENT` notice whose attempt 1 holds `UNKNOWN` and whose attempt 2 is open: not counted. Broken by hand once (the latest-attempt subquery's `max` changed to `min`): it failed with `expected 1 to be +0`, then restored.
- **Minor 2:** the worker-sample integration test seeds its own notices and asserts the rise between two samples, not absolute counts left by the test before it.
- **Minor 4:** a fault while setting the gauges is logged under the same fixed message by its code; the clock is checked as a valid instant before the read (a bad one reads nothing and is logged).
- **Minor 5:** `createEngagementWorkflowHealthSampler` takes the gauge handles once; the worker builds it once.
- After the round: Engagement unit 24 files, 240 tests (9 in `workflow-health.test.ts`); integration 15 files, 216 tests (4 in `notification-health.integration.test.ts`); the worker smoke test 7 of 7; lint and typecheck green in both packages.
