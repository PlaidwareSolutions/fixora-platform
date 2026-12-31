# FIX-COM-005 box 4: how every alert about money ends, and which ones need two people (2026-12-30)

Tier HIGH, test money only, looked at again before live keys. Recommended option taken under the part-owner's standing instruction. It moves no money and switches nothing on. The rules that settle a payment by command are in [the plan of FIX-COM-005](FIX-COM-005-plan.md).

## 1. The defect, and the rule now

An alert that says that money may be in the wrong place could be closed by ONE person with a reason. After that nothing showed it any more. **Now** such an alert ends in one of these ways:

1. by the command that settles it, as before;
2. **outside Fixora, by two people:** one states what was found and done at the provider, in one of six fixed findings with a reason; ANOTHER person confirms it (`SettleReconciliationItemOutside`: `STATE`, `CONFIRM`, `WITHDRAW`). Both are named by id in the audit record;
3. for a refund only: by one person, once a newer look at the provider shows that everything agrees (AL-6).

It changes no amount and no state of a payment or a payout, and it lifts nothing that a rule holds back.

## 2. Every kind of alert: its command and its end

"One" and "two" are the people who end it when no command settled it. An alert keeps its other refusals in every case (`INTENT_OPEN`, `CONFIRMATION_WAITING`, `REQUEST_STUCK`, `PAYOUT_STUCK`, `AMOUNT_DIFFERS`); they come first, also for two people.

| Kind | About | Command that settles it | Otherwise |
| --- | --- | --- | --- |
| `PROVIDER_ANSWER_CONFLICT` | a payout | `ReconcilePayout` | **two** |
| | a refund | `ReconcilePayment` (two people, or its record is taken back) | **two**, or one after AL-6 |
| | a refund that Fixora never asked for, or the provider's list as a whole | `ReconcilePayment` (`RECORD_FOUND_REFUND`, `TAKE_BACK_FOUND_REFUND`, and a newer look at the list) | **two**; as a refund's alert one after AL-6 |
| | a hold: a first one, one in place of an earlier one, or freeing one | `ReconcilePayment`, the decision about a kept hold | **two** |
| | a charge, once the payment does not wait for it any more | `ReconcilePayment` | **two** |
| | a charge that is still owed (`CAPTURE_PENDING`) | `ReconcilePayment`, `RetryDeclinedCapture` | one. "Closing the doubt leaves an item that says the charge is still owed, and whoever closed it does not charge again": two people already |
| | a raise of a hold | the raise is asked for again | one: it is the same hold for another amount |
| | the setup of a company's account, whoever asked for it (staff, or the company itself, FIX-CON-013) | `RecoverPayeeAccount` | one: a setup request moves no money. No part in a setup counts as a part in money (`OWN_ACT`); whoever set a company up never releases its payouts, which is a rule of its own |
| `PROVIDER_FACT_REFUSED` | a payout | `ReconcilePayout` | **two** |
| | a refund | `ReconcilePayment` | **two**, or one after AL-6 |
| | a hold or a charge | `ReconcilePayment` | one, and never while the payment waits for it (`REQUEST_STUCK`) |
| `PROVIDER_CALL_MISMATCH` | a hold, a charge or a refund: its number had carried another request | `ReconcilePayment` | **two**: another person's card may be held or charged |
| | a payout | `StartPayoutAgain`, `ReconcilePayout` | one: the payout did not go out, and `PAYOUT_STUCK` keeps the item until a command decides |
| | the payer's customer record at the provider | `RecoverCustomerRecord` | **two**: the other request under that number may have been about money. The request for the record ends with the item, so only when the second person confirms, never with the first step |
| | a company's account at the provider | `RecoverPayeeAccount` | one, not changed here; two people are the better rule, as for the customer record (G-COM-005-52, before live keys). It closes only once this request ended, or ends with it because the company has its account under another one (`INTENT_OPEN`, `ANSWER_EXPECTED`) |
| `PROVIDER_OUTCOME_UNKNOWN` | a payout or a hold whose answer is unclear once more after it was settled | `ReconcilePayout`, `ReconcilePayment` | **two** |
| | the same, when it is the lost answer that came since | none is needed | one: nothing was in doubt after it. **Two** when it is not clear whose a payout is (G-COM-005-56) |
| | a refund or a charge | `ReconcilePayment` | one: closing alone frees no amount and sends nothing |
| | a customer record or a company's account | `RecoverCustomerRecord`, `RecoverPayeeAccount` | one, only when the request ended or ends with it (`ANSWER_EXPECTED` while an answer may still come) |
| `APPLY_CONFLICT` | a payout | `ReconcilePayout` | **two** |
| | anything else | `ReconcilePayment` | one |
| `PROVIDER_DECLINED` | a payout that is recorded as paid | none | **two**: it says that the company has no money |
| | anything else: an ordinary decline, also one that says that a refund is owed again. It closes by itself once money given back another way, or a refund made by hand, covers that refund | `RetryDeclinedCapture`, `RetryDeclinedRefund`, `RetryFailedPayout` | one |
| `UNMATCHED_CAPTURE`, `UNMATCHED_REFUND`, `UNMATCHED_PAYOUT` | money that moved at the provider and that no payment has | none | **two** |
| `UNMATCHED_AUTHORIZATION` | a card hold that no payment has | none | one: a hold took no money and ends by itself. As before |
| `HOLD_ENDS_SOON`, `HOLD_LAPSED` | a card hold that was not charged and ends soon, or ended (G-COM-006-1) | none | one: no money moved, and an open one stops nothing |
| `UNMATCHED_DISPUTE`, `DISPUTE_OPENED`, `DISPUTE_CLOSED`, `DISPUTE_NOT_RECORDED` | a dispute | `CheckPaymentDisputes` | one, with the rules they had: whoever closes one does not release that payout. Not changed here |
| `HOLD_NOT_RELEASED` | the hold of a job that ended | the decision about a kept hold | one, only once it is decided (`REQUEST_STUCK`) |
| `CHARGED_JOB_ENDED` | the charge of a job that ended before its work was completed (G-COM-002-27) | `RefundPayment`, or the news of the completion | one, only once the homeowner has the whole charge back or the completion is on record (`REQUEST_STUCK`) |
| `PAY_WAITS_CHARGE_DIFFERS`, `PAY_WAITS_UNFINISHED_JOB`, `PAY_WAITS_DISPUTE_LOST`, `PAY_WAITS_DISPUTE_UNSETTLED`, `PAY_WAITS_REFUND_PAID` | the company's pay waits for a rule of the owners. No money is said to be in the wrong place | none yet: the rule comes first. For a dispute that is not settled, `CheckPaymentDisputes` | one, only once its reason is gone (`PAY_UNDECIDED`), so nobody can click it away. It does not close by itself |
| `PAY_WAITS_REFUND_UNCLEAR` | the pay waits for a refund that may have been paid, and the refund's own alerts are closed | `ReconcilePayment` (`READ`) on that refund | one, only once that refund is certain (`PAY_UNDECIDED`). When two people ended the refund's alert outside Fixora and the refund still counts as unclear, this item follows and keeps the case in sight |
| `PAYOUT_NOT_CREATED` | a payout that could not be set up | `CheckCaptureAgain` | one, never while the amounts differ (`AMOUNT_DIFFERS`) |
| `CONFIRMATION_REQUIRED` | a late answer | `ReconcilePayment`, `ReconcilePayout` | one, only when it is settled (`INTENT_OPEN`) |
| `PROVIDER_CALL_NOT_SENT`, `PROVIDER_NOT_APPLIED`, `WORK_ORDER_NOT_CHARGEABLE` | nothing was sent, or the provider did not take it | the next request | one: no money moved |
| `SWEEP_ADVANCE_FAILED`, `PAYEE_NOT_READY`, `UNREADABLE_PROVIDER_EVENT` | technical | none | one. The last one closes only on the list that the person read |

Held by `meaningOfItem` and `meaningOfUnmatched` (`alert-settlement.ts`). Which alerts need two follows from the kind and from what the item is about at that moment; nothing is marked. A kind that is always one person's is named in `ONE_PERSON_KINDS`, and a test fails for a new kind that nobody decided on.

**Closable "on purpose" today, looked at again.** The plan of FIX-COM-005 says about a refund that was sent more than once and refused: "closable on purpose: an open alert stops every further refund of the payment (G-COM-002-14), and the refund keeps counting, so never too much goes back". The reason still holds: such an alert must be able to end. It does not say that ONE person has to be enough. So it can still be closed, by two, and the refund keeps counting. An ordinary decline, a refund that was never sent and one that could not be reached open another kind and stay one person's.

## 3. The rules

| # | Rule | Held by | Proven in `two-end-alert.integration` unless another file is named |
| --- | --- | --- | --- |
| AL-1 | One person cannot close such an alert (`OUTSIDE_NEEDS_TWO`), on the payment and in the list of reports that match no payment | `closeItemOfPayment`, `closeUnmatchedItem` | "one person states it, another confirms ..."; "a report of a ... that no payment has"; `alert-settlement.test.ts` (the table) |
| AL-2 | Another person confirms, never the one who stated it. The database refuses it too | `confirmStep`; `item_settlements_second_person_check` | the same; "refuses one person as both ..." |
| AL-3 | **The one who confirms had no part in the money** (`OWN_ACT`): did not ask for the refund, charge, hold or payout, did not send it again, and did not confirm what became of it. **The act of confirming, or of sending once more, is kept as a fact of its own** (`commerce.request_confirmers`, written in the transaction of `ReconcilePayment` or `ReconcilePayout`), for everything but a question to the provider, whatever kind of item was open and whatever was confirmed: that the money moved, that it did not, or for which amount. For a hold or a charge this counts for the whole payment, because a report often names only the hold: everybody who asked for a hold or a charge of it, or for freeing one, proposed or confirmed what to charge of a kept hold, or confirmed what became of one of these. For a refund it counts for every refund of the payment too: who asked for one, tried a declined one again, confirmed what one gave back, took a record back, recorded a refund that Fixora never asked for or took that record back, or wrote down or decided money given back another way. A refund that was not paid is asked for once more, and then both may be paid; and money written down for one refund changes which others a refund made by hand covers (G-COM-005-47). The one who states may have had, because that person often knows best what happened. So at least one of the two is free of it. For a report that no payment has, no such person is known | `keepConfirmer`, `actorsOf`, `confirmStep` | "whoever asked for the money may state it, and never confirms it"; "whoever confirmed what the refund gave back ..."; `refund-outside.integration` "whoever confirmed money given back another way for one refund ..."; "the answer to a ... was lost ..."; "the provider did not take a ...: whoever sent it once more ..."; "a declined refund was ... by a colleague ..."; `pending-hold.integration` "whoever confirmed that the hold is gone ..." (a first hold, one in place of another, freeing one); `payouts.integration` "released and never reported again ..."; `kept-holds.integration` "two people end an alert about a charge outside Fixora ..." |
| AL-4 | News in between voids a statement (`STATEMENT_VOID`): a newer report, another finding of a check, a new item, request or amount. So does the loss of the staff role by whoever stated it. What is compared is a digest of everything Fixora knows about the case, not a time or a number, so it does not matter in which order two transactions commit. Asking the provider again and finding the same is no news. A report is kept some minutes before it joins the open item. What was stated in between falls when it joins, because the item gets another version, and the list names how many reports came since and what the newest one says. A step taken on a version that changed while it waited is refused (`VERSION_CONFLICT`) | `evidenceOfItem`, `evidenceOfReport`, `isStanding` | "news in between voids a statement", all; "nothing happened ..."; "a report that was kept, but not on the page yet ..."; "a report that joined the item, also when nothing else tells of it"; "closed by two before a later report joined ..."; "a report that joins the item while ..."; "an item of a payment that is closed while ..."; `commerce-routes.integration` "one who is no longer staff ..." |
| AL-5 | Only the one who stated it takes a statement back (`NOT_YOUR_STATEMENT`). A void one is replaced by the next, so nobody has to take it back | `withdraw`, `stateStep` | "whoever asked for the money ..."; "a newer report" |
| AL-6 | One person closes a refund's alert only when a newer look shows FACTS that agree: the refund is recorded as paid and not said to have failed, and the provider's list, read to its end, holds exactly the refunds that Fixora recorded with the same amounts. The look must have begun after the alert, after the newest report, answer and unplaced refund, and after the last look that did not agree. Everything else is refused: no look, the refund not in the list, a list not read to its end, another amount, a second refund, a look that was too early | `isRefundSeenAsRecorded`, `isRefundListAgreedSince` | "one person closes it only once a newer look ...", seven refusals and the one that is allowed |
| AL-7 | Nothing gets easier: every refusal of the ordinary close comes first, and the two steps are refused for an alert that one person closes (`ONE_PERSON_CLOSES`) | the steps run inside the same two functions | "what the ordinary close refuses is refused here too ..."; "an ordinary alert ..." |
| AL-8 | Both count as having judged the doubt, wherever another person must act next | `hasJudged`, `JUDGED_BY_USER` | `payouts.integration` "whoever closed an alert about a refund ..." |
| AL-9 | One statement waits at a time; what was stated is never rewritten or deleted | `item_settlements_open_key`, `item_settlements_guard` | "two people state it at once ..."; "the database" |

For payouts and holds this close has no third way (AL-6). Their own commands do end such an alert, and not always by two people: a look at a payout with an unclear outcome is confirmed by a second person, but a look that settles a payout which stayed silent or got stuck needs one, and it closes every open alert about that request (`payout-reconcile.ts`).

**The findings, in the words that staff read.** The extra money came back to Fixora. The report was wrong: the provider's own record agrees with Fixora. It belongs to another job or payment, and it is recorded there. The card hold ended at the provider, and nothing was charged. It was settled with the customer or company it concerns. It was made for something else, and nobody's money is missing. **"We accept the loss" is not among them:** who bears a loss is an owner's question. Then the alert stays open.

## 4. An operating need for the owner: how many people the money work needs

- **Ordinary work: two.** Where nothing was ever in doubt no case needs a third (`alert-settlement.test.ts`, "stays one person's"). A lost answer that came later is ordinary.
- **After a doubt: three.** The two who ended the alert have both judged it. When a payout, a refund or a charge has to be sent after that, a third colleague does it. The refusal says so and names the commerce lead when there is no third.
- **To end an alert outside Fixora: two, and one of them had no part in that money.** When one colleague asked for the money and another confirmed what became of it, neither of them can confirm the alert. One of the two may state it, and a third confirms. Where a hold was kept, those who decided about it count too, so a fourth may be needed. The same for refunds, because everybody counts who had a part in any refund of the payment: when one asked, a second one tried again and a third one sent it once more, nobody of the three can confirm.
- **If nobody is left** who had no part in it, the alert stays open, and the commerce lead is told. That is right: it is the only sign of that money. Nobody closes it another way.
- **One more** when that third colleague set up the company's account (OD-COM-002-06).

So at least three staff members with these permissions are needed before live money, better four. With two people nothing goes wrong, but such a payout, and such an alert, waits.

## 5. Items that are open today, and a deploy

- **Open items** need nothing. The rule looks at the kind and at what the item is about, so it applies to them at once. Items that one person closed before stay closed.
- **Confirmations from before the deploy are not counted** where only the audit record names the person: the new table starts empty, and nothing is filled in afterwards. Nor is who sent a request once more. That is acceptable for test money only: this version has to run everywhere before the first live key (G-COM-005-53). What other tables already say about who confirmed still counts.
- **During a deploy** an instance of the version before still lets one person close such an alert, for the minutes in which both run. It knows nothing of a statement, and closes past it: the statement then stays `STATED` beside a closed item, and is never confirmed. It keeps no confirmer either. Nothing is paid by this.
- **Back to the version before:** the tables stay and are ignored; alerts are one person's again.

## 6. What changes

One migration (0198): the tables `commerce.item_settlements` (what was stated, and who confirmed it) and `commerce.request_confirmers` (who confirmed what became of a request; rows are only added). Both are CONFIDENTIAL and kept like every Commerce record. One staff operation, `settleReconciliationItemOutside`, with the permission `payment.reconcile` and a sign-in within 15 minutes. Two optional fields that staff read: `outside` on an item, `waits_for_second_person` in the list. No event, state or permission is new. The page has no new screen: the steps are in the item's own place, and the second step says for everybody that another person is needed.

**The rows of the audit of box 4 that this answers:** 1, 2b, 3b, 7b, 11, 15, 18 and 19. Row 17 is answered in section 8, row 4 in section 9. Not answered here: the dispute rows.

## 7. Broken by hand

Thirty-one breaks. Twenty-nine make a test fail: one person closes on the payment, and in the list; one person is both; news ignored; a statement of somebody who left the staff; the confirmer's own part ignored, and each part by itself (who asked, who proposed, who confirmed a charge, a refund, a refund that Fixora never asked for, money given back another way; the last two were broken together, and each fails its own test); somebody else takes a statement back; the look at the provider without the newest report, and without the refund being paid; the first of the two not counted as having judged, in the code and in the database; the request that was another one; a statement without the checks, and without a loose report; a second statement beside one that waits; an item's version left out of what is compared, for an item of a payment and for a report that no payment has (each fails its own test); the item not read again under its lock; the act of confirming not kept (a lost answer of a charge and of a refund, a first hold, one in place of another, freeing one, a silent payout: each fails its own test); a kind of pay that waits taken out of the ones that one person closes; the cancelled hold that a look at a lost request showed (G-COM-005-46) left out of what is compared; money given back another way for another refund of the payment not counted as a part in the money; whoever sent a request once more not counted (a charge and a refund, each fails its own test); the other refunds of a payment not counted (both directions, each fails its own test).

Two change nothing, because something else holds the same: whoever decided what to charge of a kept hold is also the one who asked for that charge; and a new report of the payment also opens an item, or gives the open one a new version, so the statement falls without the report itself.

## 8. A payout that the provider never reported (row 17)

"The provider makes a second payout and never tells us, or tells us only after our next one has left." Nothing in Fixora showed the first case. **This finds it afterwards. It cannot prevent it,** and that part of row 17 stays for the owner to accept or not.

| # | Rule | Held by | Proven in `payout-compare.integration` |
| --- | --- | --- | --- |
| PL-1 | Once a day the provider's whole list of payouts of a company is read, until a whole look **began** 35 days and one hour after its last request. A look sees nothing of its last hour, so only then are the 35 days covered | `createComparePayoutsJob`, `listAccountsToCompare` | "one that names a request ..."; "a second payout two hours after a whole look ..." |
| PL-1a | The list begins at the first request that no such look covers, or one hour before the last whole look when that is earlier, and five minutes before either for the provider's clock. Never more than 90 days back | `listAccountsToCompare` | "a later request does not hide ..."; "a request after a pause ..."; "a list that is never read ..." |
| PL-2 | A payout of the list is known when an answer to a request of Fixora, a report of the provider or a payout of Fixora names it, and not only as one that failed. Every other one that did not fail is told to staff once, also when the alert was closed since | `tellIfUnknown`, `isPayoutNamed`, `found_payouts_once_key` | the same; "not told ..."; "two workers at once ..." |
| PL-3 | Its own data names a request of that company: an alert on that payout. The request of another company, or one nobody knows, is not believed: an alert with the company and without a payment | `tellIfUnknown` | "its own data names ..." |
| PL-4 | It holds back another payout as a report does that names the request only in the payout's own data, or none. The provider's own record then settles it, by two people | `payoutReportsOfCall`, `listPayoutRequestReports`, `listUnplacedPayoutReports` | "a declined payout whose list shows one paid ..."; "one that names nothing ..." |
| PL-5 | A list that was not read to its end proves nothing. It is read again after an hour, and the company stays due, however long that takes. The try is kept before the provider is asked, so a slow list does not hold up the other companies. After three days without a whole one, and until there is one, staff see `commerce-check-payout-lists` under Job failures | `countNotCompared`, `verdictOf` | "a list that was not read ..."; "a list that is never read ..."; "the worker ends before a look does ..."; "the look breaks off ..." |
| PL-6 | It sends nothing that moves money and moves no payout | the job calls `listPayouts` only | "one that names a request ..." |

**Not told on purpose.** A payout that names the request which still waits for its outcome: that request has its own alert, the list is what settles it, and the next look comes back to it. One made in the last hour: its report may still come. Money that the provider collected from the company, or that is in another currency: Fixora never asks for either.

**Limits.** A payout made more than 35 days after the last request need not be seen. When no list of a company was read for more than 90 days, what is older than that is not looked at any more; staff were told since the third day, and the runbook has somebody check the older ones by hand. One record stands for all companies, so a second one that fails does not show by itself (G-COM-005-55, before live keys). The adapter reads at most 1,000 payouts of one list (ten pages). A company with more than that in the time looked at is never compared whole: staff are told after three days, and the engineering lead has to change the reading. A payout that names a request which waits longer than the time looked at is left to that request's own alert. When a report about a found payout comes after all, it opens an alert of its own. The days and hours are engineering settings, not values of the owner.

**Not seen at the provider.** The list itself was read in test mode on 2026-12-30: the seven cases of the port suite passed (three with the provider's own answers, the others with a failure or a changed answer made on our side). That a payout which was cancelled is in the list as one that did not pay was **not** shown: in the run on `22a582957` the provider had paid every test payout before it could be cancelled, seen after each refusal. Only the adapter's test with prepared answers holds it, as for a payout that failed and for a list of two pages. It must be seen once before live keys (G-COM-005-54).

**A deploy.** Two new tables, an index on the requests, and one more name in the list of checks; an instance of the version before ignores them. It does not count a found payout when it judges a repeat, for the minutes in which both run. An alert that is open already holds the repeat there too, when the payout's own data names the request.

**Broken by hand.** Twenty-four breaks of these rules (seven of them for PL-1, PL-1a, the try kept first, the worker's notes before the comparison and how a found payout is read as a report). Twenty-two make a test fail. Two do not, because each rule holds for a second reason: an answer that names a payout is also on the payout's own record, and two workers at once are also held apart by `found_payouts_once_key`.

## 9. One payout at the provider, named for two payouts of a company (row 4)

A report links a payout at the provider to payout A, and that payout's own data names the request of payout B. Both retries were refused before, but staff were told on one of them only (G-COM-002-20).

| # | Rule | Held by | Proven in `payouts.integration` |
| --- | --- | --- | --- |
| TP-1 | Each payout of Fixora that such a report speaks about has one open alert, whichever of its requests is named. A later report joins it, also one that names another request of the same payout. Nothing moves | `tellOfEveryPayout`, `joinOpenConflict` | "each of the two gets one alert ..."; "two payouts at the provider name different requests of one payout ..." |
| TP-2 | Every request of the payouts that are named is locked before the report is saved, and before staff are told, oldest first. So a send of any of them waits, and two reports never wait for each other | `lockRequestsOfPayout` | "a send of either one waits ..."; "a send and the reports about both of its requests ..." |
| TP-3 | Whether Fixora's own answer or the report comes first makes no difference: when the two name different payouts, neither is believed, both have an alert and neither may go out again. The way out is PN-5 of `docs/implementation/FIX-COM-005-plan.md`: two people confirm the payout for the one it belongs to, for that one only. A second confirmation, for another payout, is refused with `REPORT_DISAGREES`, also when both are made at the same moment | `payoutClaims`, `isRecordedElsewhere` | "its own answer names the payout too ..."; "another payout has it already ..."; "nobody's data says whose it is ..." |
| TP-4 | A provider payout that one payout of Fixora has on record is never recorded for another one. A report on an open call, the call's own answer, or a lost answer that a person confirms, that names it for another payout moves nothing: it is kept, and a person looks. An applied release has its own provider payout, and the rules refuse any other (`PROVIDER_REFERENCE_MISMATCH`). Two at the same moment are held by the unique key: the later one fails and finds the first when it comes again | `isRecordedElsewhere`, `payouts_provider_reference_key` | "a report (made, paid, failed) joins an open call and names a payout that another one has on record ..."; "the call's own answer ..."; "a report settled a lost answer ..."; "the release was applied, and a report names ..." |

The report itself keeps the alert of the payout that was asked first. The daily look at the provider's list (section 8) does not repeat this: a payout that a report names is told of by that report. No migration, permission, event or screen is new.

**Broken by hand.** Five breaks, each makes a test fail: only the first payout told; a later report opens a second alert; the request that the data names not locked; the requests that the payout is known for not locked; the newest one locked first. Five more, for a payout confirmed for one of two (row 4 review), each makes a test fail too: its lock left out; what two people found in the list not counted; the look for another payout that has it already left out; an open alert looked for under the named request only; the other requests of a payout not locked. And three for TP-4: the look for another payout left out for a report, for the call's own answer, and for a lost answer that a person confirms.
