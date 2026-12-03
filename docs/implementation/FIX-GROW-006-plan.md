# FIX-GROW-006 - Implementation Record (a failed campaign run opens an Operations case)

**Requirement:** `docs/requirements/wave-9/FIX-GROW-006.md` (READY; completed by this pull request). Wave 9, unnumbered row before 16 (FIX-VS-011 Part 2), P0, owner `growth`, participating domain Operations. Review tier **HIGH** (a new cross-domain event and a staff case path).
**Origin:** gap G-VS-011-3, option A, decided on 2026-12-02 under the owner's standing rule (`docs/01-business/founder-decisions/owner-decision-2026-12-02-g-vs-011-3-run-failure-case.md`); hand-off H-6 of the FIX-GROW-004 record.
**Plan gate:** the owner removed the plan-approval gate (2026-10-31); every recommended option below is adopted and built, marked **lead-adopted**. The lead may overturn any in review.
**Binding:** OD-W9-24 A (a failed run stops, sends nothing more, records an audit row and, once Operations is merged, reaches a person through a case), OD-W8-14 A (a failure that needs a person opens a case), OD-W8-15 A (one queue per case kind), FIX-GROW-004 D-2 (the event table) and D-10 (the terminal-failure rule), FIX-OPS-004 D-2, D-5, D-9, D-10 and D-21 to D-23 (the intake, its linking rule and its actors), ADR-0011 (no cross-domain write), ADR-0012 R4 (registered system actors).
**Coordination:** the design below was put to the Operations thread before building; it had no objection and held no migration or registry number.

## 1. Check before building (facts read on `main` at 54feb260e)

| Source | Finding |
| --- | --- |
| The pause | `pauseCampaignOnRunFailure` (`domains/growth/src/application/commands/campaign-commands.ts`) is the only writer of a `RUN_FAILED` pause. Both jobs reach it through one helper (`pauseOnFailure`, `jobs.ts`), each in a transaction of its own, under the job's registered actor. It wrote the pause and one audit row (`growth.campaign.run_failed`) and no event |
| The codes | Four closed codes: `AUDIENCE_SOURCE_UNAVAILABLE`, `AUDIENCE_UNREADABLE`, `AUDIENCE_SOURCE_REFUSED`, `STEP_CONTRACT_FAULT` |
| The event table | `EVENT_OF_RECORD` (FIX-GROW-004 D-2) decides the event of every record; `Campaign:pauseCampaign` announces nothing, and the system path shared that record |
| The intake | `CASE_SIGNALS` (`domains/operations/src/application/commands/case-signals.ts`) is the one table the intake's consumers, their actors and the worker's subscriptions are built from. A new signal is one row, one registered consumer actor, a kind in the catalogue and its queue row |
| Case kinds | Seven kinds, none about a campaign; the queue key equals the kind (OD-W8-15 A) |
| Numbers | Migrations end at 0143; the system-actor registry is at version 46 |

No ADR: the change follows ADR-0011 and the transactional outbox as they stand. No new route, permission, policy or job.

## 2. Decisions (all lead-adopted)

| # | Decision | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | The event | `fixora.growth.campaign_run_failed` (`CAMPAIGN_RUN_FAILED`), version 1, aggregate `Campaign`, producer `growth`. Payload exactly `campaign_id`, `campaign_type`, `campaign_version_id`, `campaign_run_id`, `failure_code` (the four closed codes), `failed_at`. Identifiers, closed codes and an instant: no person, recipient, audience, segment value, wording or count | A generic "campaign paused" event (a staff pause is not a failure and needs nobody); a free-text reason |
| D-2 | Where it is written | In `pauseCampaignOnRunFailure`, after the save and before the audit row, in the pause's transaction, through the event table: a record of its own, `Campaign:pauseCampaignOnRunFailure`, announces `CAMPAIGN_RUN_FAILED`; `Campaign:pauseCampaign` (staff) still announces nothing. The builder refuses a staff actor, a campaign that is not `PAUSED`, a run that is not the campaign's open run and a code outside the closed list. `occurred_at` and `failed_at` are the pause as recorded. A refused append rolls the pause and its audit row back (the job's run is `partial` and the next run pauses again); a `RUNNING` campaign with no open run is a fault that rolls back, never a silent pause | Writing it from the job after the pause commits (not atomic; a crash between the two loses the signal) |
| D-3 | Once per pause | A campaign already paused answers `unchanged` before anything is written, so a second job run, a replay or a pause that lost a race to a staff pause or a completion writes no event. The pause is final (G-GROW-003-2), so a run fails at most once | A separate idempotency key (the state already decides it) |
| D-4 | The case | A new case kind `CAMPAIGN` with its queue `CAMPAIGN` (expand migration `0145_operations-campaign-queue.sql`, one row, `ON CONFLICT DO NOTHING`) and a new subject type `CAMPAIGN_RUN`: the case is about the run, by reference. The signal `operations.campaign-run-failed` reads only `campaign_run_id`; the case, its signal record, its event and its audit rows carry no campaign id and no failure code (the signal record keeps the event's id and instant, as for every signal). The intake's rules are unchanged: one working case per kind and subject, a second signal links, a redelivered or republished event is skipped (D-5, D-9) | An existing queue (`NOTIFICATION_FAILURE` is about a notice; `SERVICE_RECOVERY` is about a service record, and Growth section 17 keeps campaign failures away from service operations); the campaign as subject (a campaign has one run today, but the failure is the run's) |
| D-5 | The timeline | A campaign run has no timeline source. Growth's other events that name a run include one per recipient; projecting them is a volume and privacy choice nobody asked for. The case shows its own history; the staff member reads the campaign in Management. `timeline-projection.test.ts` holds the exemption by name | Adding `campaign_run_id` to the subject fields (six Growth events would become timeline sources) |
| D-6 | The consumer actor | `operations.campaign-run-failed`, kind `consumer`, owner `operations`, registry version 47 (`platform/events/src/actors.ts` and `contracts/schemas/system-actors.json`). Renumbered at merge if another change takes 47 | Reusing another intake actor (ADR-0012 R4: one actor per consumer) |
| D-7 | Clients and contract | No new route or permission. `case_kind` gains `CAMPAIGN` and `subject_type` gains `CAMPAIGN_RUN` in `contracts/api/openapi.yaml` (generated client updated). The Operations app's queue filter shows `Campaigns`; the existing queue and case screens work the case. No screen is added | A campaign panel in the Operations app |
| D-8 | What resolving does | Nothing in Growth. Operations reads and writes no Growth row; the paused campaign stays paused and completing it stays a Growth staff step (G-GROW-003-2). The fallback if the intake is down is the OD-W9-24 A interim: the audit row and the paused campaign | A resume from the case |

## 3. Built

- **Growth.** `CampaignRunFailedPayloadV1` (`packages/event-types`); the identity `CAMPAIGN_RUN_FAILED` and `GROWTH_EVENTS` (seven); `campaignRunFailedEvent` and the table row (`growth-events.ts`); the publish in `pauseCampaignOnRunFailure`; the closed codes moved to `domain/state-machines/common.ts` so the builder and the command share one list. Contracts: `contracts/events/growth/campaign_run_failed.v1.schema.json` with its example, the registry entry, the canonical registry and catalog, the manifest.
- **Operations.** The signal row, the consumed event type, the catalogue kind and subject type, the queue migration, the consumer actor, the manifest, the API contract enums, the app's filter label.

## 4. Tests (acceptance criteria)

| Criterion | Evidence |
| --- | --- |
| One event per `RUN_FAILED` pause, in its transaction, by either job; a staff pause none | `domains/growth/.../jobs.integration.test.ts`: the audience job (no source; a malformed candidate) and the send job (a contract fault) each write exactly one event under their own actor with the audit row's code; a second run writes none; a refused append leaves the campaign `RUNNING` with no audit row and no event. `failures.integration.test.ts`: a staff pause racing the job's pause ends with one pause and exactly as many events as job pauses. `growth-events.integration.test.ts`: a staff pause writes nothing. `growth-events.test.ts`: the event validates in the outbox for every code; the builder's refusals |
| One case, also on redelivery | `domains/operations/.../case-intake.integration.test.ts`: the signal received twice and republished opens one case, one signal record and one `OPS_CASE_CREATED` (the row every signal runs); the FIX-OPS-005 out-of-order battery runs it as it runs every signal. `apps/worker/src/operations-intake.integration.test.ts`: the same through the real router and Redis |
| An `ops_agent` takes and resolves; nothing changes in Growth or a service record | `case-intake.integration.test.ts`: the case is assigned and resolved through the case commands; a second failure of the run links. Operations holds no Growth table or port (the boundary scan), so the resolution cannot reach Growth |
| No person, recipient or content | The payload keys are pinned exactly in the unit and integration tests; the schema is closed (`additionalProperties: false`); the case rows are searched for the campaign id and the codes |
| The batteries cover the new event and case | FIX-GROW-005's race battery and FIX-OPS-005's signal batteries above; the pinned inventories (`case-signals.test.ts`, `catalogue.test.ts`, both `public.contract.test.ts`, the schema seed test) name the new signal, kind, subject and queue |

## 5. Hand-offs

| # | Item | To |
| --- | --- | --- |
| H-1 | FIX-VS-011 Part 2 can end its forced failure with a person working a `CAMPAIGN` case in the Operations queue | Verification |
| H-2 | H-6 of the FIX-GROW-004 record is closed by this row | Growth |
| H-3 | **Gap G-GROW-006-1 (named for the lead):** the case holds only the run's reference. Its timeline is empty (D-5) and the app's record audit section asks for `campaign_run` rows while Growth writes its audit rows under `campaign`, so the agent sees a short reference and two empty sections and reads the campaign in Management. Wanted if staff ask: the app maps `CAMPAIGN_RUN` to no trail with a note, or the subject becomes the campaign. Not built: no requirement asks, and the acceptance criteria (a person takes and resolves the case) hold | Operations / the lead |
