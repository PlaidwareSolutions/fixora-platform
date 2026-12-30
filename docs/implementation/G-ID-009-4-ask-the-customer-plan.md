# G-ID-009-4, step 1 - staff ask the customer, in the app

Status: plan, nothing built. Review tier: HIGH (a homeowner's word changes what staff may do; two new operations).
Source: gap G-ID-009-4 (`docs/execution/wave-8/founder-decisions-needed.md`). Recommended option taken under the part-owner's standing instruction, 2026-12-29. It builds on Q7a (`docs/implementation/G-FUL-002-1-close-before-work-plan.md`), and its button for staff on the page that records tries to reach the customer.

**In plain words.** No technician was found and a person at Fixora has the request. They need to know if the customer still wants the work, but Fixora has no phone number, and no email address it could use. So staff press one button, and a question appears on the customer's own page of the request. The customer presses one of two buttons. Nobody sees or types any contact detail.

**Example.** Maria asked for a plumber. Nobody is free this week. Staff press "Ask the customer". Maria opens her request and reads "Do you still want us to keep looking?". She presses "Yes, keep looking", and staff see it. Or she presses "No, cancel my request", and the cancelling she already has today opens.

## What exists and is used again

- **The homeowner can already cancel a waiting request.** `cancelServiceRequest` accepts `MANUAL_DISPATCH`, only from the person who made the request, and the request page offers it there. So "no" is not a new answer: its button opens that same form. **There is no second way to cancel, and staff close nothing because of a press in the app.**
- **The attempts of a request** (`fulfillment.dispatch_attempts`) are append only and keep a code, a person and a time. The question (`APP_QUESTION_ASKED`) and the answer (`APP_QUESTION_KEEP_LOOKING`) are two more codes. Neither starts with `ESCALATED_`, which would start a new round, and neither is the code of a try (`HOMEOWNER_...`). **No table and no migration.**
- **"Since the request last came to a person"** is already how tries are counted. A question belongs to that same round.

## Choices

| # | Topic | Taken | Not taken |
| --- | --- | --- | --- |
| A-1 | The question | One fixed question, no free text: a code, never words, in the data | A message field: staff could write a price, a promise or a phone number |
| A-2 | The answers | One stored answer, `KEEP_LOOKING`. "No" is the existing cancellation | An answer "close it" that staff act on: a second cancel, and slower for the customer |
| A-3 | Who may ask | As for recording a try: `dispatch.assign`, a staff session with two factors, no tie to the job (the same check as today's, `requireIndependent`), only in `MANUAL_DISPATCH` | A permission of its own. It would guard less than the key does already (that key records tries and closes) and needs a migration. Confirmed in review |
| A-4 | Who may answer | Only the person who made the request, checked by the command itself before anything else, **and** with the permission `service-request.cancel` on that home: who may end the request may also keep it. The read uses the same two conditions (`mayCancel` is already in it): whoever could not answer does not get the question, a second owner of the home included | Everybody in the household |
| A-5 | One at a time | Asking while a question is open is refused (`QUESTION_OPEN`), under the version of the request, so two staff members at once make one question. After an answer staff may ask again later. While one is open, staff cannot close because the homeowner asked (`QUESTION_OPEN`): the homeowner reads that the request stays open. Their wish recorded again ends the question, and then the close works | Several questions; a limit nobody decided |
| A-6 | When a question is over | It is answered; staff record a talk (`ASKED_TO_CLOSE` or `WANTS_TO_GO_ON`); or the request leaves `MANUAL_DISPATCH`. A question of an earlier round never comes back | A time limit: no number is decided |
| A-7 | What "keep looking" does | The same as `WANTS_TO_GO_ON`: it takes back an earlier wish to close, and tries without an answer count from here again. `contactStanding` reads both, in the order of the attempts, and `getDispatchRequest` sends its result as `homeowner_wish`. Today's staff page works the wish out from the tries alone and would miss the answer, so it reads that field instead, and closing stays off when it is missing. The answer moves the version of the request, so a staff close that did not see it is refused (`VERSION_CONFLICT`) | A note staff may overlook; the rule a second time on the page |
| A-8 | A technician was found meanwhile | The question is gone from the read. A late answer writes nothing (`REQUEST_NOT_MANUAL_DISPATCH`); the page reads again and says "You do not need to answer any more", above what the request shows now | Keeping the answer for a job that has a technician |
| A-9 | Two tabs, two presses, an old page | An answer names its question by id. No row links the two: the answer of a question is the first answer after it in the same round, before any later question. The same answer again changes nothing and is told as accepted, also after a technician was assigned. An answer to a question that is over writes nothing (`QUESTION_OVER`) and the page reads again | "The last question": an old page could answer a new one |
| A-10 | Cancelled in one tab, "keep looking" in the other | The first one stands. After the cancellation the answer is refused as in A-8, and the page shows the cancelled request | Opening it again |
| A-11 | Nobody answers | Nothing happens. Silence closes nothing and is **not** a try: an open question never counts for `fulfillment.unreached-homeowner`. Staff see "Asked on (time). No answer yet." | Counting it: staff could close for silence without trying to reach anybody |
| A-12 | Offline | An answer is not kept for later on the device. The page says that it was not sent | Sending it hours later |
| A-13 | Audit | One row for each question and each answer: who, which request, the code. A refused one writes nothing | |
| A-14 | Where staff see it | A field of its own in `getDispatchRequest`: asked when, answered when. The list of tries keeps its closed words | A new "channel" in the tries, which today's page does not know |

## Not in Production before the owner approved the words

`askHomeowner` is refused there (`QUESTION_WORDING_NOT_SET`), by the same condition that refuses placeholder values in Production today (`acceptPlaceholderValues`). No question can exist there, so nobody can be shown the placeholder text. The change that brings the approved words removes the refusal.

## The two operations

| Operation | Who | Body |
| --- | --- | --- |
| `askHomeowner`, `POST /manage/service-requests/{requestId}/homeowner-question` | Staff (A-3) | empty |
| `answerHomeownerQuestion`, `POST /service-requests/{requestId}/homeowner-question/answer` | The requester (A-4) | `question_id`, `answer: KEEP_LOOKING` |

Both take an idempotency key. `getServiceRequest` gains an optional `question` (`question_id`, `asked_at`), for the requester only and only while it is open. `getDispatchRequest` gains `homeowner_question` (A-14) and `homeowner_wish` (A-7). `listCaseServiceRequests` and the technician's, contractor's and public reads do not change.

**The order of the checks of an answer.** The first that applies decides, and each refusal writes nothing:

1. The person made this request. If not: refused, and nothing is said about the question.
2. The question belongs to this request. If not: `QUESTION_NOT_FOUND`.
3. It already has this answer: accepted, nothing written.
4. The request waits for a person. If not: `REQUEST_NOT_MANUAL_DISPATCH`.
5. The question is over (a talk was recorded, or it is of an earlier round): `QUESTION_OVER`.

## What the customer sees (wording is the owner's; each text ends with "(Placeholder)" until then)

> **Do you still want us to keep looking?**
> No technician is booked for your request right now. You do not have to answer now. Your request stays open.
> [ Yes, keep looking ]  [ No, cancel my request ]

- **After "yes":** "Thank you. We keep your request open and go on looking." No time is promised.
- **"No"** opens the existing form, "Keep the request" included, in its one place on the page. The question stays until the cancellation is confirmed.
- **Nothing is said about money**, neither that something is free nor what happens to a hold. The cancel form of a waiting request says nothing about it today, and that stays so.
- **Accessible:** a heading, two buttons that make sense when heard alone, nothing chosen beforehand, usable by keyboard and with large text. A question that arrives while the page is open is announced and does not take the focus; after "yes" the focus goes to the thank-you.
- "Your request stays open" is true while silence closes nothing. **When the owner approves the number of tries,** staff could close a request for a customer they cannot reach. That sentence must be read again in the same step.

## Telling the customer that there is a question

The question stands on the request page, so it does not depend on any setting. That helps only when the person opens the app. Two pull requests:

- **Part 1:** both operations, the request page, the button for staff. It starts after #1188 is merged: its button and the wish belong on the page that pull request adds.
- **Part 2:** the event `HOMEOWNER_QUESTION_ASKED` and one in-app notice from it, under "Service updates". That topic is off until the person switches it on, and it needs a template, like every notice. The worker is released before the API. An email follows only when OD-W7-12 and OD-W7-15 are decided. Before it is used for real customers this notice joins the list of messages counsel is asked about (M-1 of the messaging annex, not sent yet).

## Keeping and erasing

- **Stored:** a code, a time and the internal id of the person who pressed. Never a name, an address or a text.
- **New in this table: a customer's own id.** Until now only staff had an id in `dispatch_attempts.actor_user_id`, and three places say so. The answer keeps the mode `MANUAL`, which must name a person, with the requester's id. Part 1 therefore changes, in the same pull request:
  1. the privacy drill (`apps/worker/src/test-support/privacy-drill-register.ts`): the column goes from "a staff member" to an account id that is open under Fulfillment, and the drill plants one;
  2. section 11 of `docs/implementation/FIX-PROD-005-plan.md`: the column leaves the list of staff columns, with the reason;
  3. the description of the table in the retention registry (`platform/retention/src/registry.ts`).
- **Kept** as the other attempts: class deferred, never purged, until OD-FUL-RET-01 is decided. This plan chooses no period.
- **Erasing the account** removes the link from the id to the person (FD-14, statement 3). The rows stay, as the request itself with the same id does. Fulfillment's own erasure is open (G-FUL-DEL-1) and blocks real customers with or without this step.
- **The privacy export** holds no attempts today. The answer is the person's own word, so part 1 adds "asked" and "answered" with their times to their requests there. The staff member who asked is not named.
- No code or id of a person in logs or metrics beyond what every command writes.

## Tests

- **Fulfillment on PostgreSQL:** each choice above, each refusal with nothing written; two staff members at once; the answer against a close, an assignment and a cancellation at the same moment; an old question; a new round; an open question never counts as a try, also with a placeholder version of the rule. By name:
  - "yes" after a recorded wish to close: a close with `HOMEOWNER_ASKED` is refused;
  - "yes" starts the count of the tries again;
  - the same "yes" again after a technician was assigned is accepted, and writes nothing;
  - each step of the order of checks, with the earlier one winning;
  - the ask is refused as Production composes it.
- **API:** every role; a second owner of the same home, another member and another customer get neither the question nor an answer; the reads of technicians and companies hold nothing new; the logs hold no answer.
- **Privacy drill:** it finds the planted id of a customer in the attempts, and lists it as open.
- **Browser, both apps on the real server:** ask, "yes", staff see it; ask, "no", cancelled by the existing form; a technician found meanwhile; two tabs; offline; keyboard and accessibility checks.
- Each rule broken by hand once.

## Not in this plan

Showing a contact detail (step 2 of the gap, registered only), calls or text messages, free text in either direction, a reminder, any number of tries, a fee.

## Open

| For | What |
| --- | --- |
| Owner | The wording. The placeholder text is used on test data until then |
| Counsel | The notice of part 2, with the messaging annex |

## Part 2, as built (2026-12-30)

It follows "Telling the customer that there is a question" above. No migration, permission key, route, channel or number is added.

| # | Topic | Taken |
| --- | --- | --- |
| P-1 | The event | `HOMEOWNER_QUESTION_ASKED` version 1 holds the request and the instant. The question, the staff member's name and the customer are not in it. As every event it names the acting account by id |
| P-2 | When | In the transaction of `AskHomeowner`, once for each question. A refused or repeated press publishes nothing. In Production nothing can be asked, so nothing is announced |
| P-3 | Who is told | The person who made the request, and nobody else of the home: only that person can answer |
| P-4 | The words | A template that staff write, key `HOMEOWNER_QUESTION_ASKED`, in-app. No text is in the code. It keeps the neutral text of OD-W7-13 until the founder decides G-HO-NOTICE-1, so the notice does not repeat the question |
| P-5 | "Open" | Leads to the page of the request, where the question stands |
| P-6 | Nobody can answer any more when the worker handles the event | No notice is made. The worker asks Fulfillment if the question is still open, and Customer & Identity if the person who made the request still has the home. A "no" is a quiet skip: no notice, and no work for a person. A read that fails is tried again. When access to the home is given back later, the question shows on the page again if it is still open, but the notice is not made afterwards. Between making the notice and sending it (up to about a minute) nothing is asked again: the neutral text stays true, and the page then shows no question |
| P-7 | Asked again after an answer | A new question gives a new notice |
| P-8 | Switched off | "Service updates" is off until the person switches it on. The question stands on the page either way |
| P-9 | Staff timeline | Shows that the question was asked, as it shows every event of a request. It opens no case. The answer stays on the page of the request |

**Release order: the worker before the API.** An older worker does not know the event. If the API goes first, the question still stands on the page and can be answered, but no notice and no timeline entry are made, and normally nothing repairs that by itself. How to see and repair it: `docs/runbooks/staff-script.md`, under "Closing a job before its work starts".

**Gap G-ID-009-4-P2-1, staff are not told when nobody can answer (open, engineering).** When the person who made the request no longer has the home, nobody can answer the question: another owner of the home may not (A-4). Staff read "No answer yet" and are not told why. The staff read of the request does not know who still has the home, so it needs a new read, and a decision on what staff may see about a customer's homes. Until then the sentence on the staff form stays the only hint ("If they no longer manage this home, they do not see it"), and silence still closes nothing (A-11).

Still open: counsel's list (M-1 of the messaging annex) gains this notice before real customers get it.
