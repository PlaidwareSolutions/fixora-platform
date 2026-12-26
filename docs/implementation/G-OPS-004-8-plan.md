# G-OPS-004-8: a complaint opens an Operations case (plan and record)

**Status:** built on branch `req/operations-incident-complaint-cases`; independent review at tier HIGH pending.
**Register:** G-OPS-004-8 (complaints, built here) and G-OPS-004-9 (incidents, not built: the founder decides), `docs/execution/wave-8/founder-decisions-needed.md` section 30.
**Extends:** FIX-OPS-004 Part B (`docs/implementation/FIX-OPS-004-plan.md`, D-5, D-9, D-10, D-14, D-21).

**Later the same day** a part-owner decided that an incident opens a case too. `docs/implementation/G-OPS-004-9-plan.md` replaces what this plan says about incidents (section 2, D-2, sections 5 and 6).

## 1. The gap

Staff record a complaint or an incident. Each writes its event through the outbox (`COMPLAINT_OPENED`, `INCIDENT_OPENED`). Only the case timeline reads them, and it opens no case. So no queue shows that somebody must act. A claim (`CLAIM_OPENED`) does open a case.

## 2. What the documents say

| | Complaint | Incident |
| --- | --- | --- |
| Was the case left out on purpose? | No decision found. FIX-OPS-004 lists the events it consumes and does not name `COMPLAINT_OPENED`; its plan does not discuss it. FIX-RISK-008 D-9 built no consumer in its own row | FIX-RISK-007 D-6 built no consumer, citing OD-W5-14 |
| Queue | `COMPLAINT_CLAIM`. OD-W8-15 A (adopted by the lead, reported in founder round 23) names a complaint/claim queue; the case catalogue names `COMPLAINT_OPENED` for it and allows the subject `COMPLAINT` | None. No approved queue list names incidents, and no case kind allows one as its subject |
| Who decides what follows | OD-W6-15 is open. Its placeholder: "no consequence, eligibility effect or notification" | The founder. OD-RISK-007-02, open, "What follows an open incident", **blocks** "an incident queue or workbench (Wave 8)". Its recommendation is that incidents stay records and "claims and complaints carry the follow-up" |
| Other documents | G-OPSW-009-3 already says that staff find a complaint "through its Operations case" | The owner decision of 2026-12-02 (working risk lists) repeats that no consequence or notification is decided. Who owns an incident is FD-15, open (OD-W8-05) |
| Result | Built | **Not built** |

**Why incidents are left out.** OD-RISK-007-02 blocks an incident queue, and no approved queue or case kind takes an incident. The words "no consequence, eligibility effect or notification" do not decide it: OD-W5-14 (incidents) and OD-W6-15 (complaints) both use them.

**How the complaint placeholder is read.** A case is staff's own work item. It changes nothing for the complaint, the technician, the contractor or a payout, and it sends no message. The in-app queue is the only staff signal, which OD-W8-25 A allows. This reading is the recommended option taken under the part-owner's standing instruction; the owner may reopen it.

## 3. Decisions

Each is the recommended option taken under the part-owner's standing instruction.

- **D-1. The signal.** `COMPLAINT_OPENED` v1 opens a `COMPLAINT_CLAIM` case about the `COMPLAINT`, through the existing intake. Not about its work order: a second complaint on one job would then join the first one's case.
- **D-2. Incidents open no case.** A test holds this, so a later change is a deliberate one.
- **D-3. What the case holds.** The complaint's id, as a claim's case holds the claim's id. Not the job, the request, the category, whom it is about or who recorded it.
- **D-4. One system actor,** `operations.complaint-opened`, registry version 49. The number is provisional: another open branch also takes 49, and whichever merges second renumbers.
- **D-5. Nothing else is added.** No migration (the queue and the subject type exist), route, permission, event, job or screen.
- **D-6. How often an event arrives does not matter.** The intake's existing rules apply: one marker for each consumer and event, the signal record, the lock on the subject, and the unique key on a working case. A complaint case that staff already opened by hand receives the signal instead of a second case.

## 4. Complaints recorded before this change

They get no case by themselves. The redispatch sweep looks again only at an event it has not yet settled. An older complaint's event was settled within about a minute, once the timeline had read it. The claim consumer had no catch-up either.

- **The way to catch up, at any age:** staff open the case by hand (`createOpsCase`), and only for a complaint that is not closed.
- **Redelivery is for whoever already has the event id** (`docs/runbooks/event-redelivery.md`, up to 30 days, to `operations.complaint-opened`). No failure record names the event here. The only staff read that shows its id is the timeline of a case about the complaint or its job.
- **Check the complaint's state before a redelivery.** The event always says `OPEN`, and the intake reads no other schema. So a redelivery also opens a case for a complaint that is already resolved or closed. If staff opened a case by hand and finished it, a second case opens.
- **During the rollout,** old and new workers run side by side. If the old worker settles a complaint's event, the new one never gets it. After the rollout, check the complaints recorded during it.

The repository records no active category list in any environment, and without one the server refuses every complaint. The environments themselves were not checked.

## 5. Not decided here

Response times, severities, alerts by email or SMS, customer wording, who owns a complaint or an incident (FD-15), and everything about incidents (G-OPS-004-9). Closing a complaint does not close its case, and closing the case does not touch the complaint: a person does each, as for claims.

## 6. The screens (not changed here)

`apps/operations/src` is being redesigned in #952 to #955. After this change merges:

- **`complaint-list.tsx` must change:** "Recording one here does not alert anyone or open a case." Recording a complaint now opens a case in the Complaints and claims queue. It still sends no message.
- **`waiting-in-queue.tsx` on the Complaints page:** "A record with no case is not counted." stays true only for complaints recorded before this change or during its rollout (section 4).
- **`incident-list.tsx` must stay as it is.** The same sentence there is still true.
- `e2e/specs/complaints.spec.ts` checks the first two sentences.

## 7. Tests

| Rule | Test |
| --- | --- |
| The complaint is the subject, never its job; incidents open no case; the actor is registered | `case-signals.test.ts` |
| Received twice, republished or out of order: one case, one signal record, one `OPS_CASE_CREATED` | `case-intake.integration.test.ts` (every signal) |
| Two complaints on one job open two cases; the case holds nothing but the id | `case-intake.integration.test.ts`, "G-OPS-004-8" |
| Through the real outbox, Redis and worker, twice: one case | `operations-intake.integration.test.ts` |
| The event is written with the complaint, or neither is | `complaint-commands.integration.test.ts` (exists since FIX-RISK-008) |
