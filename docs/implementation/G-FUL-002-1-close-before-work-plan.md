# G-FUL-002-1, Q7a - staff close a job before its work starts

Status: built, waiting for review. Review tier: HIGH.
Source: question Q7a of the proposal (`docs/implementation/G-FUL-002-1-staff-cancellation-proposal.md`). Answered yes: recommended option taken under the part-owner's standing instruction, 2026-12-28, following statements 2 ("allow staff-assisted cancellation") and 4 ("never leave a customer or work order stranded") of the founder direction of that day.

**In plain words.** A homeowner asked for help and then does not answer any more. Today staff can take the technician off the job, but only the homeowner can close it, so it stays open for ever. After this step staff write down each try to reach the homeowner. When they tried often enough and waited long enough, they may close the job. They may also close it when the homeowner says so on the phone. The homeowner is told, and nothing is charged.

**Example.** Maria books a plumber and does not open the door. Staff end the visit. They call on Monday, call again on Tuesday and write both down. On Wednesday they close the job with the reason "homeowner not reached". Maria finds a notice in the app.

## Choices

| # | Topic | Taken | Not taken |
| --- | --- | --- | --- |
| D-1 | When | Only while the request waits for a person (`MANUAL_DISPATCH`). A job with a technician comes there first, by the takeover or by the ending of the visit | Closing from every state: a second way to end a visit, with its own races |
| D-2 | The two commands | `RecordHomeownerContact` writes one try. `CloseServiceRequestBeforeWork` closes | One command that says "I tried": nobody could check it |
| D-3 | What a try says | The channel (`PHONE`, `TEXT_MESSAGE`, `EMAIL`) and what came of it (`NOT_REACHED`, `ASKED_TO_CLOSE`, `WANTS_TO_GO_ON`). The time is the server's. Never a number, an address or free text | A note field |
| D-4 | Where it is kept | The append-only attempts of the request, which staff already read. **No migration** | A new table |
| D-5 | The reasons | `HOMEOWNER_NOT_REACHED` and `HOMEOWNER_ASKED`, a fixed list | The list of the takeover: none of its reasons says this |
| D-6 | How many tries, how long | The policy `fulfillment.unreached-homeowner`: `minimumAttempts`, `minimumMinutesBetween`, `minimumHoursSinceFirst`, `placeholder`. **No number is decided.** A try counts only when it is that many minutes after the last one that counted, so two calls in one minute are one try; every try is still written down. Without an active version nobody can close for this reason (`CONTACT_RULE_NOT_SET`). A version marked `placeholder` works outside Production only | A number in the code |
| D-7 | Which tries count | Those without an answer since the request last came to a person, and since the last talk with the homeowner. A talk starts the count again | All tries ever: old ones would close a new job at once |
| D-8 | "The homeowner asked" | Possible only when the last recorded talk was `ASKED_TO_CLOSE`. A later "I want to go on" takes it back | Taking the word of the person who closes |
| D-9 | Who | The permission of the takeover, two factors, no tie to the job (the same rule as for ending a visit). The close also needs a sign-in within 15 minutes. One person may record and close, as Q7a says "one independent person" | Two people |
| D-10 | Work that has started | Refused, for every assignment the request ever had. Service Execution is asked; when it cannot answer, nothing closes. A work order that staff closed already, or that a second round replaced, still says whether its work had started (the stored `work_start`), so it does not keep the job open for ever. The state is read a second time as the last step | Trusting the state of the request |
| D-11 | A request whose area is not known | Meets only a version that holds for every area. Such a request waits for a person for that very reason, so it must stay closable | Refusing it for ever |
| D-12 | Telling the homeowner | A new event, `REQUEST_CLOSED_BEFORE_WORK`, and one in-app notice from it. The staff timeline of the request shows it too; its name is short because the timeline's consumer name may have 64 characters. The page of the request says that Fixora closed it and why (`closed_by_staff` of `getServiceRequest`); for a visit that staff ended with `CLOSE` it says only that Fixora closed it | A state of its own: older clients do not know it |
| D-13 | Two people at once | A recorded try moves the version of the request, so a close that did not see it is refused (`VERSION_CONFLICT`) | |

No fee, amount, refund, hold, migration or permission.

## Before it helps anybody

1. **A rule.** An owner decides the three numbers; staff enter them and a second person approves them (the Policies screen). Until then only "the homeowner asked" works.
2. **The wording of the notice.** Like every notice it is a template that staff write: key `REQUEST_CLOSED_BEFORE_WORK`, in-app. No text is in the code. Without an active template no notice is made, a person who switched these notices off gets none, and the event is kept for a person like every other one without a template.
3. **The order of the release: `fixora-worker` before `fixora-api`,** in each environment. An older worker does not know the event, and it is not sent to it later.

## Limits

- The buttons are on the dispatch page of Operations (`docs/implementation/FIX-OPSW-006-plan.md`, section 15): recording a try, and closing because the homeowner asked. For "not reached" there is none until the rule of point 1 is approved; the script refuses it too (`CONTACT_RULE_NOT_SET`). **When a version of that rule is activated**, the fixed text on that page, "The owner has not approved how many tries that needs, or how long to wait", is no longer true and must go in the same step (`CloseAskedDecision` in `apps/operations/src/components/dispatch/dispatch-forms.tsx`). A working support contact (RG-20) stays open before the beta.
- A request whose work has started cannot be closed this way, also after its visit was ended. Staff end such a visit with `CLOSE`.
- The hold on the card is not touched. The rule that frees a hold when no work had started and the job that runs it are on `main` (#910, #912). It reads the ended assignment and the start of the work, both of which a job closed here has; `payment-after-completion.integration.test.ts` in the API proves that it frees the hold then, and keeps it when the work had started.
- Its old work order, if there is one, is closed as today (`closeWorkOrderAfterAssignmentEnded`).
- New times inside the same request (step 6 of the proposal) stay later work.

## Tests

- Fulfillment (PostgreSQL, the real outbox): each reason, each refusal with nothing written, the count and its restart, a missing rule, a placeholder, each state of the work, a source that cannot answer, a tie, two people at once, a repeated call.
- API as Production composes it, with real work orders and the real Trust & Risk: no rule, a placeholder, too few, too early, then closed; the event; the work order closes too; started work; every role; a sign-in that is too old; a body that is not the contract.
- Engagement: the event becomes one notice for the person who asked, once.
