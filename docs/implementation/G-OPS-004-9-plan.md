# G-OPS-004-9: a recorded incident opens an Operations case (plan and record)

**Status:** built on branch `req/operations-incident-cases`; independent review at tier HIGH pending.
**Decided by:** a part-owner, 2026-12-26: an injury or safety incident should alert staff right away and open an urgent case (`docs/01-business/founder-decisions/owner-decision-2026-12-26-six-answers.md`, answer 2). That a case opens for **every** recorded incident, also property damage, theft or loss, is engineering's reading; the question covered only "an injury or safety incident".
**Register:** G-OPS-004-9 (built here) and G-OPS-004-10 (open), `docs/execution/wave-8/founder-decisions-needed.md` section 30.
**Extends:** `docs/implementation/G-OPS-004-8-plan.md` (complaints), whose D-2 this plan replaces.

## 1. The gap

Staff record an incident. `INCIDENT_OPENED` goes out through the outbox, and only the case timeline reads it. No queue shows it and nobody is told.

## 2. What "alert" and "urgent" mean today

**Nobody is paged.** Fixora has no approved or built email, text message or on-call page for staff. An incident recorded at night waits until somebody opens the staff screens.

**No case is marked urgent.** A case has no priority field, and no approved document defines an order. Staff see an incident in two places:

- the Safety queue, where the oldest case comes first, so a new one lands at the end of the list;
- the staff home, which counts the waiting cases of each queue.

This change therefore delivers the case and the count, not the whole answer. The rest is G-OPS-004-10. The order, the mark and the home notice followed the same day (`docs/implementation/G-OPS-004-10-plan.md`).

## 3. Decisions

- **D-1. The queue is `SAFETY`.** No approved queue names incidents. `SAFETY` is the closest: it already takes safety escalations, it exists in every database, and it is option A of G-OPS-004-9. A queue of its own needs a migration and a name nobody chose.
- **D-2. The case is about the incident** (new subject type `INCIDENT`), not its job. `SAFETY` already allows a job as the subject, but there may be only one working case for each subject. A second incident on the same job would then disappear into the first one's case.
- **D-3. The case holds the incident's id and nothing else about it.** Not the job, the request, the reason code, the time it happened or who recorded it. The logs and the audit rows do not name the incident either. The reason code could hint at an injury, so it stays in Trust & Risk.
- **D-4. No severity and no priority is invented.** An automatic escalation was considered as a stand-in for "urgent" and left out: escalating is a staff action with a reason, and no document lets the system do it.
- **D-5. One system actor,** `operations.incident-opened`, registry version 50. The number is provisional until merge.
- **D-6. The timeline follows the subject.** Every case subject has a timeline, so the incident's own event, and a claim that names the incident, now also appear under the incident.
- **D-7. The API accepts `INCIDENT` as a subject** when staff open a case by hand. This only adds a value. No migration, route, permission, event or job is added.
- **D-8. A failure is not silent.** A refused write leaves nothing behind and is tried again. When the tries run out, staff get a failure record with the consumer's name and no detail of the incident.

D-1 to D-7 are the recommended option taken under the part-owner's standing instruction.

## 4. Incidents recorded before this change

There is **no backfill**. They get no case by themselves, for the reason given in section 4 of the complaint plan. Staff open one by hand (`createOpsCase`, kind `SAFETY`, subject `INCIDENT`). The timeline of such a case is empty: the incident's own event was received before the timeline followed incidents, and it is not read again. The rollout warning there applies too: check the incidents recorded while old and new workers run side by side.

## 5. Not decided here

Severity, who closes an incident and why, the link to a claim (OD-RISK-007-02); who owns an incident, response times and paging (FD-15, OD-W11-09, G-OPS-004-10); customer wording. An incident has no closing step, so closing its case changes nothing in Trust & Risk.

## 6. The screens

The sentences that are now wrong exist only in the redesigned Operations screens (#955), not on `main`. They change in a separate small pull request on top of that branch.

## 7. Tests

| Rule | Test |
| --- | --- |
| The incident is the subject, never its job; an event without its id is refused; the actor is registered | `case-signals.test.ts` |
| Received twice or republished: one case, one signal record, one `OPS_CASE_CREATED` | `case-intake.integration.test.ts` (every signal) |
| The same event many times at once: one case. Two incidents on one job at once: two cases | `case-intake.integration.test.ts`, "G-OPS-004-9" |
| Nothing of the incident but its id in the case, signal, audit, event or logs | `case-intake.integration.test.ts`, "G-OPS-004-9" |
| The database refuses the case: nothing is written, and a later delivery opens it | `case-intake.integration.test.ts`, "G-OPS-004-9" |
| The case row is not written although no statement fails: the delivery fails, and the next one opens exactly one case | `case-intake.integration.test.ts`, "G-OPS-004-9" |
| From the staff route to a resolved case, with duplicates and a refused action | `vs-009-other-sources.integration.test.ts` |
| Through the real outbox, Redis and worker, twice: one case; a refusal that lasts: one failure record | `operations-intake.integration.test.ts` |
| Staff open an incident case by hand; another case kind refuses that subject (D-7) | `operations-routes.integration.test.ts` |
