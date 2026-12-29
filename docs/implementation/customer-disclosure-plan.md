# Plan: the assigned technician sees the address of the job (OD-W4-09, option A)

**Tier:** HIGH (operating model section 13: privacy). An independent reviewer reads it before it merges. It completes no requirement; it closes hand-off H2 of FIX-TECH-004 on test data.
**Basis:** OD-W4-09, recommendation A: the area only at the offer; the full address, name and contact after acceptance and until completion. The founder sent the rule to counsel (round 20, D-11). Built under the part-owner's standing instruction: the recommended option, with the legal switch closed. **OD-W4-09 stays open.** Only made-up data may pass until counsel has answered.

## Facts

- The technician's visit page already reads `customer_disclosure` with `address`, `contact_name` and `contact_phone`, and shows nothing when it is absent. No screen changes.
- Fixora holds no name and no phone number of a person. Customer & Identity keeps an email address for notices, which is neither. So a contact is absent for everybody today.
- `getTechnicianAppointment` already proves the live assignment and the company's permission. A suspended technician may still read the visit, without actions.

## Choices

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| CD-1 | Where | `getTechnicianAppointment` only, the one read whose page shows it | Lists, offers, the assignment read and the answers of commands |
| CD-2 | Who | The technician of the live assignment, whose Supply status is exactly `ACTIVE`, proved at read time | The company, a colleague, a suspended technician |
| CD-3 | When it ends | With the assignment (completion, cancellation, takeover, reassignment), when the visit is over (cancelled, replaced, no-show), and as soon as the work is completed or its work order is cancelled, before the assignment is ended. The rule lists what is allowed (work not started, or started, and not cancelled); every other word is refused | Waiting for the event |
| CD-4 | What | The address as one line, from a new Home Intelligence query that answers nothing else. Never the property id | The property read, which holds more |
| CD-5 | Contact | The contract names both fields as optional and nothing fills them. The email address is not given instead | Collecting a name or phone, which is a privacy decision of its own |
| CD-6 | Audit | One row for each answer that carries the section: who, which visit, which fields; never a value. Every proof is repeated after the address was read: the other domains first, without holding a connection, then the live assignment in the transaction that writes the row, which is committed before the answer is given. No row, no address. A suspension, a stop or a completion in the last moment may still be followed by one audited answer; waiting for a connection widens that moment, up to the deadline of the request | A log line |
| CD-7 | Not a party any more, suspended, work completed, archived home | The section is absent; the visit reads as before | An error, which would say why |
| CD-8 | The address, the state of the work or the audit row fails | The visit is answered whole, without the address, with `customer_disclosure_status: UNAVAILABLE`; the page says that the address cannot be shown now. It is said only after the live assignment and the `ACTIVE` status are proved, and only with the switch on. A work state that was read and says nothing about the work tells nothing, because asking again would not help | Failing the visit, which took away its time and its actions; an answer that looks like "not given" |
| CD-9 | The switch | `TECHNICIAN_CUSTOMER_DISCLOSURE`, `off` unless a deployment says `test-data`. The API starts with it in Development and Staging only; the manifest check refuses it in Production. No manifest sets it here. Release gate RG-37 stays open until counsel's answer is recorded | A switch that Production could turn |

## Where a value may be

In the answer, and nowhere else. Answers are `no-store`; the service worker keeps static files only; no log, audit row, event, metric or error holds a value. No period is chosen: nothing new is stored.

## Known limits, before the switch goes on anywhere

- Nothing checks that the homes on Staging are made up. Testers are told not to enter a real address before the switch goes on.
- An open page is not told that the assignment ended; it is right again at its next read.
- The maps link hands the address to the maps provider when the technician opens it. Part of the question for counsel.
- A visit that was never started and never ended has no end date for the address. No period is chosen here. Part of the question for counsel.
- The visit page reads once: "Try again" means opening the page again. A button waits for the change of the technician app that is under way.
- If the commit of the row fails after the database kept it, a row can say "told" although the address was not.

## Tests

- Over HTTP on a real database: every actor, each way it ends, offer time, the switch off, each source failing, the audit row, and a search of the logs, the audit, the outbox and the other technician reads for the values.
- The switch in each environment, and the manifest rule.
- Each rule broken by hand.

**Not in this change:** counsel's answer, any setting on Staging or Production, a name or phone, the technician's own screens, what a homeowner sees of the technician.

**Rollback:** leave the switch off, or revert. Nothing is stored but audit rows.
