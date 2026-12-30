# G-ID-009-4, step 1 - staff ask the customer, in the app

Status: plan, nothing built. Review tier: HIGH (a homeowner's word changes what staff may do; two new operations).
Source: gap G-ID-009-4 (`docs/execution/wave-8/founder-decisions-needed.md`). Recommended option taken under the part-owner's standing instruction, 2026-12-29. It builds on Q7a (`docs/implementation/G-FUL-002-1-close-before-work-plan.md`), and its button for staff on the page that records tries to reach the customer.

**In plain words.** No technician was found and a person at Fixora has the request. They need to know if the customer still wants the work, but Fixora has no phone number, and no email address it could use. So staff press one button, and a question appears on the customer's own page of the request. The customer presses one of two buttons. Nobody sees or types any contact detail.

**Example.** Maria asked for a plumber. Nobody is free this week. Staff press "Ask the customer". Maria opens her request and reads "Do you still want us to keep looking?". She presses "Yes, keep looking", and staff see it. Or she presses "No, cancel my request", and the cancelling she already has today opens.

## What exists and is used again

- **The homeowner can already cancel a waiting request.** `cancelServiceRequest` accepts `MANUAL_DISPATCH`, only from the person who made the request, and the request page offers it there. So "no" is not a new answer: its button opens that same form. **There is no second way to cancel, and staff close nothing because of a press in the app.**
- **The attempts of a request** (`fulfillment.dispatch_attempts`) are append only and keep a code, a person and a time. The question and the answer are two more codes. **No table and no migration.**
- **"Since the request last came to a person"** is already how tries are counted. A question belongs to that same round.

## Choices

| # | Topic | Taken | Not taken |
| --- | --- | --- | --- |
| A-1 | The question | One fixed question, no free text: a code, never words, in the data | A message field: staff could write a price, a promise or a phone number |
| A-2 | The answers | One stored answer, `KEEP_LOOKING`. "No" is the existing cancellation | An answer "close it" that staff act on: a second cancel, and slower for the customer |
| A-3 | Who may ask | As for recording a try: `dispatch.assign`, a staff session with two factors, no tie to the job, only in `MANUAL_DISPATCH` | A permission of its own. It would guard less than the key does already (that key records tries and closes) and needs a migration. **For the reviewer to confirm** |
| A-4 | Who may answer | Only the person who made the request, checked by the server on every answer, with the permission `service-request.cancel` on that home: who may end the request may also keep it. Another member of the household does not get the question in their read at all | Everybody in the household |
| A-5 | One at a time | Asking while a question is open is refused (`QUESTION_OPEN`), under the version of the request, so two staff members at once make one question. After an answer staff may ask again later | Several questions; a limit nobody decided |
| A-6 | When a question is over | It is answered; staff record a talk (`ASKED_TO_CLOSE` or `WANTS_TO_GO_ON`); or the request leaves `MANUAL_DISPATCH`. A question of an earlier round never comes back | A time limit: no number is decided |
| A-7 | What "keep looking" does | The same as `WANTS_TO_GO_ON`: it takes back an earlier wish to close, and tries without an answer count from here again. It moves the version of the request, so a staff close that did not see it is refused (`VERSION_CONFLICT`) | A note staff may overlook |
| A-8 | A technician was found meanwhile | The question is gone from the read. A late answer writes nothing (`REQUEST_NOT_MANUAL_DISPATCH`); the page reads again and says "You do not need to answer any more", above what the request shows now | Keeping the answer for a job that has a technician |
| A-9 | Two tabs, two presses, an old page | An answer names its question by id. The same answer again changes nothing and is told as accepted. An answer to a question that is over writes nothing (`QUESTION_OVER`) and the page reads again | "The last question": an old page could answer a new one |
| A-10 | Cancelled in one tab, "keep looking" in the other | The first one stands. After the cancellation the answer is refused as in A-8, and the page shows the cancelled request | Opening it again |
| A-11 | Nobody answers | Nothing happens. Silence closes nothing and is **not** a try: an open question never counts for `fulfillment.unreached-homeowner`. Staff see "Asked on (time). No answer yet." | Counting it: staff could close for silence without trying to reach anybody |
| A-12 | Offline | An answer is not kept for later on the device. The page says that it was not sent | Sending it hours later |
| A-13 | Audit | One row for each question and each answer: who, which request, the code. A refused one writes nothing | |
| A-14 | Where staff see it | A field of its own in `getDispatchRequest`: asked when, answered when. The list of tries keeps its closed words | A new "channel" in the tries, which today's page does not know |

## The two operations

| Operation | Who | Body |
| --- | --- | --- |
| `askHomeowner`, `POST /manage/service-requests/{requestId}/homeowner-question` | Staff (A-3) | empty |
| `answerHomeownerQuestion`, `POST /service-requests/{requestId}/homeowner-question/answer` | The requester (A-4) | `question_id`, `answer: KEEP_LOOKING` |

Both take an idempotency key. `getServiceRequest` gains an optional `question` (`question_id`, `asked_at`), for the requester only and only while it is open. `listCaseServiceRequests` and the technician's, contractor's and public reads do not change.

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

- **Part 1:** both operations, the request page, the button for staff.
- **Part 2:** the event `HOMEOWNER_QUESTION_ASKED` and one in-app notice from it, under "Service updates". That topic is off until the person switches it on, and it needs a template, like every notice. The worker is released before the API. An email follows only when OD-W7-12 and OD-W7-15 are decided. Before it is used for real customers this notice joins the list of messages counsel is asked about (M-1 of the messaging annex, not sent yet).

## Keeping and erasing

- **Stored:** a code, a time and the internal id of the person who pressed. Never a name, an address or a text.
- **Kept** as the other attempts: class deferred, never purged, until OD-FUL-RET-01 is decided. This plan chooses no period.
- **Erasing the account** removes the link from the id to the person (FD-14, statement 3). The rows stay. Fulfillment's own erasure is open (G-FUL-DEL-1) and blocks real customers with or without this step.
- **The privacy export** holds no attempts today. The answer is the person's own word, so part 1 adds "asked" and "answered" with their times to their requests there. The staff member who asked is not named.
- No code or id of a person in logs or metrics beyond what every command writes.

## Tests

- **Fulfillment on PostgreSQL:** each choice above, each refusal with nothing written; two staff members at once; the answer against a close, an assignment and a cancellation at the same moment; an old question; a new round; an open question never counts as a try, also with a placeholder version of the rule.
- **API:** every role; another member of the home and another customer get neither the question nor an answer; the reads of technicians and companies hold nothing new; the logs hold no answer.
- **Browser, both apps on the real server:** ask, "yes", staff see it; ask, "no", cancelled by the existing form; a technician found meanwhile; two tabs; offline; keyboard and accessibility checks.
- Each rule broken by hand once.

## Not in this plan

Showing a contact detail (step 2 of the gap, registered only), calls or text messages, free text in either direction, a reminder, any number of tries, a fee.

## Open

| For | What |
| --- | --- |
| Reviewer | A-3 and A-4: using two existing permissions again. With keys of their own a migration is needed; no number is taken |
| Owner | The wording. The placeholder text is used on test data until then |
| Counsel | The notice of part 2, with the messaging annex |
