# Payment provider outage

**Owner:** commerce with platform (FIX-PROD-006). **Record:** `docs/implementation/FIX-PROD-006-plan.md`,
section 7. **Applies to:** an environment with `PAYMENT_PROVIDER=stripe`. **There is none today:** every
environment is set to `unselected`, no live provider is connected, live keys are refused in every
environment, and setting up companies, paying them and raising a hold are withheld by code
(`PAYMENT_ENVIRONMENTS`): such a request is refused before anything is sent, also when the provider works. So a
refused **higher hold** is no sign of an outage today: approved extra work is held with a new hold instead
(G-HO-013-H5-2). Production refuses to
start with a provider at all. This guide says what the merged code would do. **Last drilled:** never (FIX-PROD-004).
**Rehearsed:** locally and in CI with a stand-in for the provider (drills 12 to 16 of
`docs/implementation/FIX-PROD-004-plan.md`). **Escalation:** the commerce on-call role;
person not named (FD-15, OD-W11-09).

Steps marked **[owner]** need the owner's approval before they are run (operating model section 6).

## Symptom

A homeowner cannot enter a card, or a hold, a higher hold, a charge, a refund or a payout does not finish.
Everything that needs no payment call keeps working.

`COMMERCE_PROVIDER_NOT_CONFIGURED` is **not** an outage: no provider is selected in that environment.

## The one rule

**Never do the same thing a second time by another way:** no second charge, refund or payout at the
provider's own site, and no payment to a contractor outside Fixora. A request without an answer may still
have moved the money.

Fixora keeps to the same rule. It writes each request down before it sends it, and nothing sends a money
request again on its own.

## Detection

| Signal | Meaning |
| --- | --- |
| 503 `COMMERCE_PAYMENT_ENTRY_UNAVAILABLE`; log `commerce: a payment entry was not made` | the card form could not be opened; no money moved |
| Open item `PROVIDER_NOT_APPLIED` | the provider did not take the request: it was too busy (429), it could not be reached, or it refused |
| Open item `PROVIDER_OUTCOME_UNKNOWN` | **nobody knows** whether the money moved: a timeout, a connection lost after sending, an answer Fixora cannot read, or a wrong or withdrawn key ("First five minutes", step 1) |
| Open item `PROVIDER_CALL_NOT_SENT` | the request was held back or never went out |
| Open items `PAYEE_NOT_READY`, one for each company, of many companies within minutes | a wrong or withdrawn key, or an outage longer than the 15 minutes an answer about a company's account counts: no new card hold is made and no payout is sent. **Do not chase each company:** settle the key or the outage first ("First five minutes"), then close the items. An item of one company alone is about that company's account |
| Log `commerce: a bound status read did not settle the call` (or `the payout call`) with `error_code` | the provider could not be asked either. A wrong or withdrawn key shows here as `PROVIDER_OUTCOME_UNKNOWN`, as an outage does: a `commerce-staff-provider-reads` record with `PROVIDER_REJECTED` points at the key. No record: press **Check with the provider** once; an older record: check its time |
| Log `commerce reconcile-payments: intents were not advanced`, `commerce reconcile-provider-facts: facts or calls await a person` | the jobs that look after unfinished requests found some they could not finish |
| Operations app, Job failures: `commerce-check-report-arrival`, code `PAYMENT_REPORTS_MISSING` | the check works, and an expected report did not come: the provider accepted a hold, a charge, a refund or a payout, and no report at all was accepted since. It appears 60 minutes after the provider's answer (`PAYMENT_REPORT_WAIT_MINUTES`). "The reports are refused or stay away" below |
| Operations app, Job failures: `commerce-refused-reports`, code `PAYMENT_REPORTS_REFUSED` | Fixora refused a report that was correctly signed, because of its content. It appears at the first one. The same section below |
| Operations app, Job failures: any other `commerce-check-...` record | a check of the worker failed for two hours or more. See "A check that keeps failing" below |
| The HTTP log of `fixora-api`, at `/webhooks/payments/stripe`: 401 `WEBHOOK_SIGNATURE_INVALID` or 400 `WEBHOOK_PAYLOAD_INVALID`; at the provider, failed deliveries to that address | Fixora refuses the provider's reports. 401: the webhook secret is wrong; a single one can also be a stranger who tries the address. 400: the signature was right and the content was not, for example another API version ("The reports are refused or stay away" below) |
| `commerce.commands{operation,result,error_code}` | the command counter (`debug` log only until a vendor is chosen) |
| The provider's public status page | provider |
| Alert | **none yet**: the Job failures record is on a screen and sends no message (PAY-OUT-3 below) |

Staff see the open items on the payment pages of the Operations app (`listReconciliationItems`).

## First five minutes

1. Is it the provider (its status page says so, every request fails), one payment, or the key? **A wrong
   or withdrawn key also makes every request fail as unclear**, exactly as an outage does. If the status
   page is fine, press **Check with the provider** on a payment. Then look in the Operations app, Job
   failures, for `commerce-staff-provider-reads` with `PROVIDER_REJECTED`: it points at the key (step 2 of
   "Steps"). The worker's own checks do not open this record, so without that press its absence
   proves nothing. An older record: check its time.
2. Check that `/health/ready` is 200 and that `fixora-worker` runs: its jobs find the unfinished requests.
3. Note the UTC start time.
4. Tell the staff who handle payments the one rule above. Close no item yet: closing one can let staff
   send money again.

## What Fixora does by itself

- **A request that never finished** (for example the API stopped in between): after 10 minutes a job that
  runs every 5 minutes applies the recorded answer, or opens an item for a person. It sends nothing.
- **An unclear hold, higher hold, charge or refund:** the worker asks the provider what happened, at most 3
  times, an hour apart. It never sends the request again. What it finds still needs a person to confirm.
  It does not ask about payouts.
- **The provider's own reports** (webhooks) that arrive late are recorded once each. Stripe repeats them
  for up to 3 days. For older ones see `payment-webhook-resend.md`.

## Steps

1. **Provider down or busy:** wait. Then work through the open items, oldest first, with the table below.
2. **A key was withdrawn or is wrong:** **[owner]** sets the right value in the service's variables
   (`deploy/railway/README.md`); never in the repository.
3. **Do not set `PAYMENT_PROVIDER` back to `unselected` to stop the errors.** The address for the
   provider's reports then disappears, and a report is lost for Fixora once the provider stops repeating it.
4. **Provider back:** for each item, look at the payment at the provider first, then act in Fixora.

| What was asked | The provider did not take it | Nobody knows |
| --- | --- | --- |
| Card form | The homeowner tries again | The homeowner tries again. If their customer record at the provider is unclear, the answer is `COMMERCE_PAYMENT_ENTRY_HELD`: tell the commerce lead |
| Hold | The payment ends and the homeowner may enter a card again. After two such holds on one booking, staff look first and close the items | Ask the provider for the answer (`reconcilePayment`, `READ`), then confirm it (`CONFIRM`). It shows nothing: step 6 |
| Higher hold, charge, refund | `SEND_AGAIN` sends it again under the same number, within 23 hours of the first try. A refund not by whoever closed an item about a dispute of the payment. `READ` only asks. If the provider refused it for good, nothing is sent: a charge can be tried again (`retryDeclinedCapture`), a higher hold asked for again, and a refund too once it was checked (below). A higher hold or charge is not sent once the job is cancelled or closed | `READ`, then `CONFIRM`. An unclear request is never sent again. It shows nothing: step 6 |
| Payout | A second staff member may send the same payout again within 23 hours of the first request (`repeatPayoutRelease`). See `payment-dispute-item.md` | `reconcilePayout`, `READ`, then `CONFIRM`. Never pay the contractor another way |

5. **A further refund** (`refundPayment`, `retryDeclinedRefund`) waits until every earlier one that was sent and is not recorded as paid was
   checked (`EARLIER_REFUND_NOT_CHECKED`): press "Check with the provider" at that refund. It goes through when the
   provider shows that nothing was paid. If the outcome was ever unclear, another person than the one who checked
   asks for it (`SECOND_PERSON_NEEDED`). If the provider's list of refunds does not match Fixora's, an item
   opens: do not refund, and tell the commerce lead. Once it is cleared up, press "Check with the provider"
   again, or "Check all refunds of this payment with the provider" at a refund that is recorded as paid. When
   the list matches, another person asks for the refund. A refund that waits because of this has an item
   (`PROVIDER_CALL_NOT_SENT`): after the check, press "Send the refund that was not sent yet". It is sent only if another person than the one who asked for
   it saw the list match. The look at the list is offered until two different people have seen it match.
6. **`READ` finds nothing:** the item stays open. "Not found" does not prove that nothing happened. Look at
   the provider and tell the commerce lead. Two cases to know:
   - **A payout that was sent and has not arrived yet** counts as "nothing found". Read again once the
     provider shows it as paid.
   - **The provider never got the request** (for example an error page answered in its place). Two people end
     it. 23 hours after the first try, one person presses "Check with the provider". If the page then says that
     the request never arrived, **another** person confirms it with a reason (`CONFIRM_NOT_TAKEN`). No money
     moves. After a card hold the homeowner can enter a card again; a higher hold, a charge or a refund can be
     asked for again. If the page says that the hold of a higher hold is gone, the payment ends and the homeowner
     enters a card again. A charge or refund that was ended is still owed: an item says so until it is asked for again. A refund is asked for again by another person than the one who confirmed it; the one who pressed the check may. Close the item of such a refund only if the customer is not owed the money any more. `TOO_EARLY`: wait until the time shown on the page and check again.
     `REPORT_DISAGREES`: something said that the money moved. Do not go on; tell the commerce lead.
   - **A refund that the provider paid with another amount, or about which two answers disagree.** One person
     presses "Check with the provider". The page then shows the amount the provider gave back, and **another**
     person confirms it. That amount counts from then on. If the customer should get more, ask for a further
     refund afterwards. Nobody types the amount. Never confirm it only because it is close to what was asked:
     look at the payment at the provider first.
     If the page shows no amount to confirm although the provider gave back the whole charge, Fixora cannot
     record that yet: leave the item open and tell the commerce lead.
   - **"Another refund gave this money back"** beside a refund that did not go through: nothing is owed for it.
     Close its item. It cannot be sent again (`REFUND_COVERED`).
   - **"A refund that was recorded as paid may have failed".** The homeowner reads that Fixora is checking it. One
     person presses "Check with the provider" at that refund. If the page then says that it failed, **another**
     person confirms that. No money moves: the refund counts as not paid, it is owed again, and it can be asked for
     again. If the provider shows it as paid, close the item. If the provider shows it as still on its way, wait and
     check again. Before that the item cannot be closed (`CONFIRMATION_WAITING`), and no other refund of the payment
     is sent.
   - **A refund that Fixora never asked for**, for example one that somebody made by hand at the provider. One
     person presses "Check with the provider" at a refund that did not go through, or "Check all refunds of this
     payment with the provider". The page then shows the refund, and **another** person records it. No money moves.
     Look at the payment at the provider first. Fixora cannot know who made the refund: whoever did leaves the
     confirmation to a colleague. Afterwards check the list again before a further refund. If the server refuses it
     because it is more than was charged, or the whole charge at once, leave the item open and tell the commerce
     lead. If the provider reports later that such a refund failed, the payment gets an item again and no further
     refund goes out. Check the list again. When it shows the refund as paid, close the item. When it shows it as
     failed, the page offers "Take back the record of a refund that failed": **another** person than the one who
     checked and the one who recorded it confirms that. No money moves. What the refund stood in for is owed again and
     has an item. Close the alert and check the list once more. **The provider can refuse every later refund of that
     charge** (seen in the test account on 2026-12-30, live not proven). Then do not ask again and again: give the
     money back another way that the commerce lead approved, and write it down at the refund that is owed ("Write
     down that Fixora gave the money back another way"); **another** person confirms it (G-COM-005-40). Until the
     record is taken back, do neither: the failed one goes on counting, and the payment stays held all the same. If
     the refund is only missing from the list, that proves nothing: tell the commerce lead. The same if the provider
     shows it as paid once more after its record was taken back: nothing in the app ends that.
     Do not make refunds by hand at the provider: they skip the checks of Fixora.
   - **The customer got both**, a refund made by hand that is recorded, and money another way (G-COM-005-47): check
     the list again first. Then a person other than the one who checked writes the payment down at the refund that
     did not go through, and another one confirms it. Do this only if you are sure that these are two payments. The
     refund made by hand then counts for other money that is owed on this payment, if there is any.
   - **"A refund did not go through, and a newer refund counts in its place"**: the newer one is on its way, or owed itself. If somebody
     closes the newer one as not owed, the earlier one is owed again and gets an item. Close that one as well only
     if the customer is owed nothing at all.
   - **"Another refund gave back a part"**: ask for a new refund of the amount that the page names. All of it is
     not sent again (`REFUND_PARTLY_COVERED`).
7. **A long outage and card holds:** a hold ends after a few days (often 7), and raising it does not
   make it last longer. After that the job can no longer be charged on it. Look at the oldest holds first.

**An item `PROVIDER_ANSWER_CONFLICT` about a customer record or a company's account** means that the
provider named two different ones for one request, or one that another request already holds. No money moved. It can appear up to about fifteen
minutes after a restart: the job finds what a stopped server did not report.

1. Look at the provider for the records that carry the request's id. **Delete neither**, and create no third.
2. Close the item only when Fixora accepts it (`ResolveReconciliationItem`, or
   `ResolveUnmatchedReconciliationItem` for a company). Fixora then goes on with the one it had stored.
3. If the answer is `INTENT_OPEN`, neither is stored, and the homeowner or the company stays on hold. No
   command says which one is right yet: tell the commerce lead (G-COM-002-9).

## The reports are refused or stay away

Card holds and charges can still finish, because their answer comes back at once. Missing are the things only a
report tells: a dispute, a late change of a refund. A payout that arrived is known late, from the daily comparison of
the payout lists.

**Which record is open?**

| Record under Job failures | What it means | When it closes |
| --- | --- | --- |
| `commerce-refused-reports` | the signature was right and the content was not, for example another API version or a report from live mode. A stranger cannot open it | nothing was refused for 3 days, and a report was accepted in that time. So it stays open for 3 days after the last refusal, also when the repair worked. "Last failed" shows whether refusals go on |
| `commerce-check-report-arrival` alone | most likely the secret is wrong, or the address at the provider is missing or switched off, or `fixora-api` fails while it takes them | at the next check after a report was accepted (about 5 minutes) |
| None | no proof that all is well: a quiet time without payments opens nothing, and one kind of report can be missing while others arrive | |

A report with a wrong signature opens no record by itself, because anybody can send one. The records name no payment, and
nobody is sent a message about them.

1. Look at the deliveries at the provider. Is every one refused, or one? One alone can be a stranger. Every one: the
   secret, or the API version. No delivery at all: the address. An error 5xx:
   `fixora-api` itself, tell the engineering lead.
2. **[owner]** sets the right `PAYMENT_WEBHOOK_SECRET` in the variables of `fixora-api` (not
   `PAYMENT_PROVIDER_SECRET`, which is the key). The API version of the address must be the one in
   `payment-webhook-resend.md`. If it is not, a new address is made at the provider. **A new address has a webhook
   secret of its own:** set that one too, or every report is still refused. Remove the old address only after a report
   to the new one was accepted.
3. The provider sends a refused report again for up to 3 days by itself. For older ones, up to 15 days, use its
   Dashboard (`payment-webhook-resend.md`). Reports refused at an old address: resend them to the new one, or look
   them up at the provider.
4. Before any payout is released, look at the provider for disputes of that time.

## A check that keeps failing

Not for `commerce-check-report-arrival` and `commerce-refused-reports`: see "The reports are refused or stay away" above.

The worker looks after unfinished payments and payouts every 5 minutes. When a check fails five counted
times in a row, at least 30 minutes apart, one record appears under **Job failures** in the Operations app.
"Attempts" is that count. **"First failed" is when the record opened; the check began failing at least two
hours earlier.** The record closes by itself as soon as the check works. **It is about
the check, not about one payment (only `PROVIDER_REFUSED` can come from one), and no money moved because of it.**

| Job type | What it means | What to do |
| --- | --- | --- |
| `commerce-check-provider-answers` | the provider answered no question (`PROVIDER_NOT_ANSWERING`), or refused every one (`PROVIDER_REFUSED`) | Not answering: the provider is down, or the key is wrong or withdrawn (this check cannot tell them apart; a `commerce-staff-provider-reads` record with `PROVIDER_REJECTED` points at the key), steps 1 and 2 above. Refused: a key that may not do this, or one payment it refuses. When it is one payment, that payment gets its own open item after a day, and the record stays until the provider next answers a question. An answer without the fee, for a charge older than a day, does not close it: if the provider works again and the record stays, tell the engineering lead |
| `commerce-check-provider-reports` | the provider's reports are not worked through, or the queue does not take the job | Check Redis (`redis-unavailable.md`) and the worker, then tell the engineering lead |
| `commerce-check-payout-lists` | no whole list of the payouts of one company was read for three days (`PAYOUTS_NOT_COMPARED`; each such company has a record of its own, up to 20; a further one with `MORE_PAYOUTS_NOT_COMPARED` says that there are more), so a payout the provider never reported would go unnoticed | Is the provider down? Steps 1 and 2 above. If the other checks work and this record stays, tell the engineering lead: that company's account may be refused, or have more than 1,000 payouts in the time looked at. **Another record of this type is another company: tell the lead again.** A record stays until a whole list of its company was read. It also closes when `fixora-worker` runs without a payment provider, because then nothing is compared: **that is no proof that a list was read.** Any other code: the comparison itself broke off, tell the engineering lead; what it says about the companies is then from before. Many at once: the provider, not the companies. Which companies, and what to do when it was open for long: "Payouts that were not compared" below |
| `commerce-check-card-holds` | at least one card hold was not shown by the provider for two days (`CARD_HOLDS_NOT_SHOWN`), so nobody would be told when it ends | Is the provider down? Steps 1 and 2 above. If the other checks work and this record stays, tell the engineering lead: one company's account may be refused. Until it closes, look at the oldest payments with a card hold by hand. The record closes once every hold was shown again |
| `commerce-check-payment-requests` | unfinished requests, or payouts that wait for their check, are not worked through | Check the database (`postgresql-unavailable.md`), then tell the engineering lead |
| `commerce-staff-provider-reads` | the provider refused a question that somebody's request made Fixora ask (`PROVIDER_REJECTED`; a wrong key or account too, although the page then says that the answer is not known), or a step that is switched off here, such as company sign-up or payouts: nothing was asked; or it answered something Fixora cannot read (`PROVIDER_INVALID_RESPONSE`). It opens at the first one, not after five, and "Attempts" always shows 1 | Refused: ask for the same thing about another payment of another company. If that is refused too, the key is wrong or withdrawn: tell the engineering lead. If it works, only the first payment, or that company's account, is refused: look at it at the provider. Unreadable: the provider, or something between Fixora and the provider, answered in a form Fixora cannot read; tell the engineering lead. The record closes at the next question the provider answers, also one about another payment |

**Payouts that were not compared.** Each company has a `commerce-check-payout-lists` record of its own, which does
not name it. With more than 20 such companies, the 20 that were not read for the longest time have one (a company never
read counts from its first request), and one more record says that there are more. The
engineering lead finds out with this query which company a record is about. It only reads; `record_id` is the id
of the record on the page, and it names companies by Fixora's own id:

```sql
SELECT md5('payouts-not-compared:' || p.id)::uuid AS record_id, p.payee_organization_id, max(r.asked_at) AS last_request,
       max(l.last_whole) AS last_whole_list, max(l.last_try) AS last_try
  FROM commerce.payee_provider_references p
 CROSS JOIN LATERAL (
       SELECT max(c.started_at) FILTER (WHERE c.whole) AS last_whole, max(c.started_at) AS last_try
         FROM commerce.payout_list_checks c WHERE c.payee_provider_reference_id = p.id) l
  JOIN commerce.payout_release_intents r ON r.payee_provider_reference_id = p.id
   AND r.asked_at > coalesce(l.last_whole, '-infinity') - interval '35 days 1 hour'
   AND r.asked_at < now() - interval '3 days'
 WHERE coalesce(l.last_whole, '-infinity') < now() - interval '3 days'
 GROUP BY p.id, p.payee_organization_id
 ORDER BY coalesce(max(l.last_whole), min(r.asked_at)), p.id;
```

**Was a company not read for almost 90 days or more** (no `last_whole_list`, or one that old)? Then somebody checks
that company's older payouts by hand at the provider, against what Fixora shows as paid to it. The list goes back
90 days at most, and the record closes as soon as it is read again, also when something older was never looked at.
Do not wait for the record to close: the query no longer shows that company afterwards.

The code `CHECK_OUT_OF_TIME` means that the check ran, but its time was over before it was done, every time.

Until it closes, **pay nobody outside Fixora and send nothing again:** the check may still find that the
money has moved. The fault is in Fixora or at the provider. No record appears when the
worker is stopped, the database is away or the payment check hangs, so also check that `fixora-worker` runs
and that its log still shows new runs.

**Example.** Ali waits for $87 and the payment check has failed since 9:00. At about 11:00 the record appears,
and shows 11:00 as "First failed". The lead mends the fault at 12:00, the record closes at the next good run
(about 5 minutes; longer when more than 100 payouts wait, or when the worker restarts often), and Ali's payout is checked again.

## Verification

New card forms open and new requests finish; no new `PROVIDER_NOT_APPLIED` or `PROVIDER_OUTCOME_UNKNOWN`
item appears; a person has looked at every item from the outage; for each payment touched, the amounts at
the provider and in Fixora are the same.

## Customers

A homeowner who cannot enter a card is asked to try again. Fixora sends no message about an outage.
**[owner]** decides whether and how homeowners and contractors are told; a legal
statement is worded with counsel (OD-W11-14).

## Open for the owner

| Name | What is open |
| --- | --- |
| PAY-OUT-1 | Who is called (FD-15, OD-W11-09) |
| PAY-OUT-2 | Whether new bookings or jobs go on while no card can be held. Nothing stops them today |
| PAY-OUT-3 | From when an alert is raised. OD-W11-22 sets no threshold. The 60 minutes before a missing report is shown are a demo value |
| PAY-OUT-4 | What homeowners and contractors are told, and after how long (with OD-W11-14) |
