# G-COM-005-9, way 2: Stripe confirms in writing that a payout never went out

**Requirement:** FIX-COM-005 (Wave 6), box 4; register G-COM-005-9. **Tier:** HIGH (payments). **Test money only.**
**Status:** Part 1, the lookup that reads every page, is built with this document. Part 2, the command, is planned and **not built**. It waits until pull requests #811, #823 and #869 are on `main`, because it changes the same payout files.

## 1. In plain words

Ana releases $400 to a contractor. The connection drops, and nobody knows whether Stripe got the request. The payout then stays "being sent" for good. Way 1 (`G-COM-005-9-read-stuck-plan.md`, pull request #823) helps only when Stripe named a payout. Here it named none.

With way 2, a day later, Fixora looks once more at Stripe. If nothing is there, a person asks Stripe support. Stripe answers in writing that this request did nothing and can no longer act. Ben records Stripe's case number. Then **another** person, Cem, starts the payout again.

## 2. What decides it

The owner's rule is the record of 2026-12-24 (`docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`) and ADR-0019 PC-5, "Starting again". Its open points were answered as follows. **Each is a recommended option taken under the part-owner's standing instruction of 2026-12-24, not a separate answer from them.** Test money only, looked at again before live keys.

1. **"Never went out"**, as the record says. A payout that was made and then failed is the ordinary retry.
2. **A lost answer** is not sent again without Stripe's confirmation. With it, after 24 hours, it may be. This is the lead's reading of the record, not the owner's words.
3. **A confirmation** is Stripe's written reply for that exact request: the case number, the date, and that the request can no longer act. Two different people: one records it, the other starts the payout again. Neither is the payer or a member of the company being paid. A lookup that fails means "not shown", never "nothing there".

## 3. Which payouts

The payout is `RELEASE_PENDING`, there is no report about it, Stripe named no payout number for **any** of its requests, and its last request

- lost its answer; or
- was not taken (too busy, or not reached), and the time to send it again under its own id is over; or
- was sent more than once, and the last answer was "refused", or "declined" without a payout.

A request that Stripe refused at its only attempt, or that Fixora never sent, does not need this: `StartPayoutAgain` takes it already (rules C and D).

## 4. The steps

| Step | Who | What happens |
| --- | --- | --- |
| **1. Look** (`ReconcilePayout`, `READ`) | A staff person | From 24 hours after the request was first sent. After the commit, Fixora asks Stripe for every payout of that company's account since the request, and looks for the request's id. The result is kept: **none there**, **found**, or **not known** |
| **2. Record** (new command `ConfirmPayoutNotSent`) | A staff person | Names the kept look, Stripe's case number and the date and time of its reply, and states that the request can no longer act. It ends the old request under its lock. The payout stays `RELEASE_PENDING`, and its open item stays, so it stays in sight |
| **3. Start again** (`StartPayoutAgain`, exists) | **Another** staff person | A new request under a new id, with every release check run again. The old item closes under this person |
| **4. The last look** | Fixora | Just before the new request is sent, Fixora looks at Stripe once more for the old one. Found or not known: nothing is sent, and a person gets the item |

All three commands ask for a reason, two steps and a sign-in within 15 minutes, as every payout command does. The person who released may do step 2 or step 3, but not both. **This is the lead's choice, not the owner's answer.** For the repeat within 24 hours the owner's card says that somebody other than the person who released must press. Here somebody else holds Stripe's written reply, so two people are involved either way.

### How a person names the request to Stripe

After a lost answer Fixora has no request number of Stripe's. A person needs three things to ask about the right request:

- the company's Stripe account number;
- the key that Fixora sent with the request (`idempotencyKey('createPayout', <request id>)`);
- the time of **each** attempt.

**No screen or answer shows these together today, and the time of a lost attempt is not kept as such.** Part 2 stores the time of each send and shows all three beside step 1, for staff who may release payouts. Without them step 2 cannot be done properly, so they come first in part 2.

### Lifetimes

| What | How long | Why |
| --- | --- | --- |
| Before the first look counts | 24 hours after the request was first sent, by the database's clock | Stripe's stated memory of a request id, and the record's own number. A look that started earlier does not count |
| The look that step 2 names | It must be the latest one of that request | A later look that found something, or could not read everything, replaces it. No age limit is chosen here: step 4 looks again |
| The confirmation | No end | Stripe says that the request can no longer act. A report or a found payout ends its effect for good |

### What the record holds

Request id, payout id, the look it names, Stripe's case number, the date and time of the reply, who recorded it and when. **The case number is a reference only.** No text of the letter and no names. The person's reason goes to the audit as for every payout command, and passes the existing refusal of card numbers; the case number passes it as well. One record for a request; it is never changed or deleted. No command withdraws a wrong one: the second person must compare the case number before starting again, and if it is wrong the payout stays stuck (ending 4 in section 6).

**Retention.** One new table, `commerce.payout_not_sent_confirmations`, in a class of its own that is deferred like every Commerce record. How long it is kept is **an open question, OD-W6-14** (counsel with a CPA); nothing is chosen here. To make that question short:

- **What it holds about a person:** only the staff member's id. The request, payout and look ids are internal and lead to a contractor's company, not to a homeowner. Stripe's case number is Stripe's own reference: it says nothing about a person here, but Stripe can open its letters with it. No name, contact detail, bank detail or text of the letter.
- **The closest existing class:** `payment-payout-read` (`platform.payment_payout_reads`, what Stripe showed when a person asked about a payout). It is deferred too, so **no approved period fits yet**. Recommendation: the same period as that class and the payout itself, because the record shows why a payout was sent a second time. The only approved Commerce period, 30 days for `commerce-aggregate-operation`, does not fit: that class holds saved request codes, not evidence.

## 5. Every refusal

Asked at the press of step 2 and step 3, and for step 3 again before the send and inside its claim.

| Why | Answer |
| --- | --- |
| The payout is not `RELEASE_PENDING`, or this is not its last request | `EARLIER_REQUEST_UNDECIDED` or the state refusal, as today |
| The request is of another kind than section 3 (accepted, still on its way, or a repeat that waits) | `NOT_SENT_NOT_APPLICABLE` (new) |
| Less than 24 hours since it was first sent | `NOT_SENT_TOO_EARLY` (new) |
| No look, an older look, or a look that found something or could not read everything | `LOOK_AGAIN` (new) |
| Any report about the payout, or any payout number that Stripe named for **any** request of the payout | `PROVIDER_REPORTED` |
| Two answers about it disagree and a person has not dealt with it | `EARLIER_ANSWER_IN_CONFLICT` |
| Stripe's reply is not later than the **last** time the request was sent, or lies in the future. Example: Stripe writes at 14:00, the request is repeated at 18:00 and that answer is lost. The 14:00 reply says nothing about 18:00 | `NOT_SENT_TOO_EARLY`; a time in the future makes the request invalid |
| Not stated that the request can no longer act | The request is invalid |
| Step 3 by the person who did step 2 | `SECOND_PERSON_NEEDED`, refused by the database too |
| Whoever closed a dispute of the payment, or a conflict about this payout | `SECOND_PERSON_NEEDED`, as today |
| The payer, or a member of the company being paid | As today |
| Any release check fails: amount, dispute, claim, risk, the rule | As today |

**"Send again" (`RepeatPayoutRelease`)** is refused once a confirmation exists, although its 23 hours are over by then.

**One question for every new request.** A confirmed request counts as settled in the shared check (`earlierPayoutInTheWay`) and in the stricter one (`earlierRequestsRefuse`), the same way as a confirmed failure of way 1. The difference: here every report refuses, also one that says "failed", because it means that a payout existed.

**A later report about the old request** opens an item. If the new request was not sent yet, it is stopped. If it was, both payouts may exist, and a person must act: ending 2 below.

## 6. Four endings that stay open

They keep box 4 open and **block live keys**. The first three were registered before; the fourth comes with way 2, which closes none of them:

1. Stripe paid another amount than Fixora asked for.
2. Two payouts of one payment are both paid. Way 2 could cause this if Stripe's written reply is wrong. Fixora would see it only through a later report.
3. A payout that a report names cannot be found at Stripe.
4. A wrong confirmation. If the second person sees that the case number is wrong, they do not start again, and no command corrects or withdraws the record. The payout stays "being sent" with its open item. No money moves, but the contractor is not paid through Fixora until this ending gets a rule.

## 7. Two gaps in the code that way 2 needs closed

1. **The look is not kept, and does not exist for every request (part 2).** `resolvePaymentCall` asks Stripe only for a lost answer; for a request that was not taken it answers without asking. When nothing is found, no record is written, so "nothing there" and "could not read" cannot be told apart later.
2. **The look read one page (part 1, built here).** Fixora read the first 100 payouts of the account since the request. With more than that, it said "not found" although it had not looked at everything. Now it reads every page, up to 50 pages of 100. If the list goes on, the answer is a failure ("not known"). Until now nothing depended on it: "not found" changed nothing.

A refund looked up by its request id had the same gap and is closed the same way.

The limit of 50 is an engineering number, and the code is the same as for the lost customer and account records of G-COM-002-9 (pull request #827). Nothing limits the lookup as a whole: each page may take 30 seconds, so the worst case is about 25 minutes inside one staff request. That is unlikely at our size and safe (it settles nothing), but part 2 gives it a total time limit that also ends as "not known".

## 8. Tests

**Part 1** (`platform/payments-stripe/src/adapter.test.ts`): found on the second page; "not found" only after the last page; the limit reached, with and without a match; a later page that fails; a page that does not say whether there is more, or that has no id to go on from; the same payout on two pages; two different payouts; and, for a refund, the second page, the last page, the limit and a page that fails. Seven rules were broken by hand; a test failed each time.

**Part 2, planned:** every line of section 5 at the press, before the send and in the claim; two people at once; a report between each two steps; Stripe's reply older than a repeat of the request, on the same day too; the last look that finds, fails and finds nothing; a crash between the steps; the schema, the retention class, the privacy drill and the start-up list for the new table; the access table for the new route.

**What tests cannot show:** nothing is run against Stripe. That Stripe forgets a request id after 24 hours, and that its list is complete, is its documentation and not our proof.
