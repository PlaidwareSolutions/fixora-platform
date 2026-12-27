# G-PROD-006-2 - Implementation Record (start a parked event again)

**Gap:** `docs/implementation/FIX-PROD-006-plan.md`, section 3 (Wave 11). **Review tier: HIGH**: a staff
command that sends an event to every consumer, payments included.
**Decided by the owner:** option A, 2026-12-25 (`owner-decision-2026-12-25-three-answers.md`, statement 2,
in pull request #915): the staff who may have an event delivered again may also start a parked event
again, with a recent sign-in, a reason and an audit record.

## 1. What existed

- `retryParked` in `@fixora/platform-outbox`: clears the parked state and resolves the failure record. No
  route, no age limit, no audit.
- The right `event.redeliver`, held by `platform_admin` only, and the route rules of
  `requestEventRedelivery` (G-PLAT-EVT-REDELIVER-1).

## 2. Decisions

| ID | Topic | Built | Why |
| --- | --- | --- | --- |
| R-1 | Command | `POST /api/v1/manage/event-restarts` (`restartParkedEvent`), body `{ event_id, reason }`, 200. Same right, power action and idempotency key as the redelivery. No new permission, no migration | The owner's answer |
| R-2 | Age limit | Refused once the event was recorded 30 days less one hour ago (`redeliveryDeadline`, the existing rule). *Recommended option taken under the part-owner's standing instruction* | A publish that timed out may have arrived; after 30 days a consumer no longer recognises it |
| R-3 | Too old after the restart | The dispatcher checks again just before it publishes and parks the event again, but only an event that was parked before. *Recommended option, as R-2* | The worker may be down for days after a restart |
| R-4 | The redispatch sweep | For an event that was parked before, counts its age from when it was recorded. Every other event still counts from its publication (independent review, M-1) | A restarted event is published late; the sweep would have sent it again after a first consumer's 30 days had ended |
| R-5 | Two at once | The row is locked, and the update applies to a parked row only; the second is told `EVENT_RESTART_NOT_PARKED` | One restart, one audit row |
| R-6 | Audit | `event.parked.restart` on the event: operator, reason, attempts and last code; in the same transaction | The restart clears the attempts and the code from the row |
| R-7 | Screen | None. The staff script calls the route | Not asked for |

## 3. Proof

- `apps/api/src/parked-event-restarts.integration.test.ts`: the restart, the event's own columns
  unchanged, the repeat, two administrators at once (ten rounds), every refusal, no right, one factor, an
  old sign-in, and a failed audit write.
- `apps/worker/src/redispatch.integration.test.ts`: a restarted event is applied; one whose timed-out
  publish had arrived is applied once.
- `platform/outbox/src/dispatch.integration.test.ts`, `apps/worker/src/bootstrap.integration.test.ts`,
  `apps/worker/src/redispatch.test.ts`: R-3 and R-4.
- **Broken by hand, each failed a test and was restored:** the age not checked; the lock and the guarded
  update both removed; the parked check and the guarded update both removed; the power action dropped;
  another right used; another audit action; the dispatcher not checking again; the dispatcher holding back
  events that were never parked; the worker not passing the window; the sweep counting a
  restarted event from its publication; the sweep counting every event from when it was recorded.
  The lock or the parked check removed alone fails no test, because the guarded update still refuses.

## 4. Left open

- A restarted event arrives late and behind newer ones, and a notice it causes has no age limit; the
  runbook says so (review M-2).
- An event past the limit has no command: a person decides, as for a redelivery (runbook, "Past the window").
- The staff script has no Production target yet (G-PROD-006-1).
