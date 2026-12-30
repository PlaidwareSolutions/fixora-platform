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
| `PROVIDER_FACT_REFUSED` | a payout | `ReconcilePayout` | **two** |
| | a refund | `ReconcilePayment` | **two**, or one after AL-6 |
| | a hold or a charge | `ReconcilePayment` | one, and never while the payment waits for it (`REQUEST_STUCK`) |
| `PROVIDER_CALL_MISMATCH` | a hold, a charge or a refund: its number had carried another one | `ReconcilePayment` | **two**: another person's card may be held or charged |
| | a payout | `StartPayoutAgain`, `ReconcilePayout` | one: the payout did not go out, and `PAYOUT_STUCK` keeps the item until a command decides |
| | the payer's customer record at the provider | `RecoverCustomerRecord` | one: Fixora sends nothing more under that number, and the item closes only once the request ended or ends with it (`INTENT_OPEN`, `ANSWER_EXPECTED`). Two people would need more than this table: today the first step would end that request before anybody confirmed it |
| `PROVIDER_OUTCOME_UNKNOWN` | a payout or a hold whose answer is unclear once more after it was settled | `ReconcilePayout`, `ReconcilePayment` | **two** |
| | the same, when it is the lost answer that came since | none is needed | one: nothing was in doubt after it |
| | a refund or a charge | `ReconcilePayment` | one: closing alone frees no amount and sends nothing |
| | a customer record or a company's account | `RecoverCustomerRecord`, `RecoverPayeeAccount` | one, only when the request ended or ends with it (`ANSWER_EXPECTED` while an answer may still come) |
| `APPLY_CONFLICT` | a payout | `ReconcilePayout` | **two** |
| | anything else | `ReconcilePayment` | one |
| `PROVIDER_DECLINED` | a payout that is recorded as paid | none | **two**: it says that the company has no money |
| | anything else: an ordinary decline | `RetryDeclinedCapture`, `RetryDeclinedRefund`, `RetryFailedPayout` | one |
| `UNMATCHED_CAPTURE`, `UNMATCHED_REFUND`, `UNMATCHED_PAYOUT` | money that moved at the provider and that no payment has | none | **two** |
| `UNMATCHED_AUTHORIZATION` | a card hold that no payment has | none | one: a hold took no money and ends by itself. As before |
| `UNMATCHED_DISPUTE`, `DISPUTE_OPENED`, `DISPUTE_CLOSED`, `DISPUTE_NOT_RECORDED` | a dispute | `CheckPaymentDisputes` | one, with the rules they had: whoever closes one does not release that payout. Not changed here |
| `HOLD_NOT_RELEASED` | the hold of a job that ended | the decision about a kept hold | one, only once it is decided (`REQUEST_STUCK`) |
| `CHARGED_JOB_ENDED` | the charge of a job that ended before its work was completed (G-COM-002-27) | `RefundPayment`, or the news of the completion | one, only once the homeowner has the whole charge back or the completion is on record (`REQUEST_STUCK`) |
| `PAYOUT_NOT_CREATED` | a payout that could not be set up | `CheckCaptureAgain` | one, never while the amounts differ (`AMOUNT_DIFFERS`) |
| `CONFIRMATION_REQUIRED` | a late answer | `ReconcilePayment`, `ReconcilePayout` | one, only when it is settled (`INTENT_OPEN`) |
| `PROVIDER_CALL_NOT_SENT`, `PROVIDER_NOT_APPLIED`, `WORK_ORDER_NOT_CHARGEABLE` | nothing was sent, or the provider did not take it | the next request | one: no money moved |
| `SWEEP_ADVANCE_FAILED`, `PAYEE_NOT_READY`, `UNREADABLE_PROVIDER_EVENT` | technical | none | one. The last one closes only on the list that the person read |

Held by `meaningOfItem` and `meaningOfUnmatched` (`alert-settlement.ts`). Which alerts need two follows from the kind and from what the item is about at that moment; nothing is marked.

**Closable "on purpose" today, looked at again.** The plan of FIX-COM-005 says about a refund that was sent more than once and refused: "closable on purpose: an open alert stops every further refund of the payment (G-COM-002-14), and the refund keeps counting, so never too much goes back". The reason still holds: such an alert must be able to end. It does not say that ONE person has to be enough. So it can still be closed, by two, and the refund keeps counting. An ordinary decline, a refund that was never sent and one that could not be reached open another kind and stay one person's.

## 3. The rules

| # | Rule | Held by | Proven in `two-end-alert.integration` unless another file is named |
| --- | --- | --- | --- |
| AL-1 | One person cannot close such an alert (`OUTSIDE_NEEDS_TWO`), on the payment and in the list of reports that match no payment | `closeItemOfPayment`, `closeUnmatchedItem` | "one person states it, another confirms ..."; "a report of a ... that no payment has"; `alert-settlement.test.ts` (the table) |
| AL-2 | Another person confirms, never the one who stated it. The database refuses it too | `confirmStep`; `item_settlements_second_person_check` | the same; "refuses one person as both ..." |
| AL-3 | **The one who confirms had no part in the money** (`OWN_ACT`): did not ask for the refund, charge, hold or payout, did not send it again, and did not confirm what became of it. For a hold or a charge this counts for the whole payment, because a report often names only the hold: everybody who asked for a hold or a charge of it, proposed or confirmed what to charge of a kept hold, or confirmed what was charged, or what the provider showed of such a request (that a hold was made, or that there is none; G-COM-005-44). For a refund it counts who confirmed what it gave back, took its record back, recorded a refund that Fixora never asked for or took that record back, or wrote down or decided money given back another way. The one who states may have had, because that person often knows best what happened. So at least one of the two is free of it. For a report that no payment has, no such person is known | `actorsOf`, `confirmStep` | "whoever asked for the money may state it, and never confirms it"; "whoever confirmed what the refund gave back ..."; "whoever confirmed what the provider showed of a hold ..."; `kept-holds.integration` "two people end an alert about a charge outside Fixora ..." |
| AL-4 | News in between voids a statement (`STATEMENT_VOID`): a newer report, another finding of a check, a new item, request or amount. So does the loss of the staff role by whoever stated it. What is compared is a digest of everything Fixora knows about the case, not a time or a number, so it does not matter in which order two transactions commit. Asking the provider again and finding the same is no news. A report is kept some minutes before it joins the open item. What was stated in between falls when it joins, because the item gets another version, and the list names how many reports came since and what the newest one says. A step taken on a version that changed while it waited is refused (`VERSION_CONFLICT`) | `evidenceOfItem`, `evidenceOfReport`, `isStanding` | "news in between voids a statement", all; "nothing happened ..."; "a report that was kept, but not on the page yet ..."; "a report that joins the item while ..."; "an item of a payment that is closed while ..."; `commerce-routes.integration` "one who is no longer staff ..." |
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
- **One more** when that third colleague set up the company's account (OD-COM-002-06).

So at least three staff members with these permissions are needed before live money, better four. With two people nothing goes wrong, but such a payout waits.

## 5. Items that are open today, and a deploy

- **Open items** need nothing. The rule looks at the kind and at what the item is about, so it applies to them at once. Items that one person closed before stay closed.
- **During a deploy** an instance of the version before still lets one person close such an alert, for the minutes in which both run. It knows nothing of a statement, and closes past it: the statement then stays `STATED` beside a closed item, and is never confirmed. Nothing is paid by this.
- **Back to the version before:** the table stays and is ignored; alerts are one person's again.

## 6. What changes

One migration (0197): the table `commerce.item_settlements`, CONFIDENTIAL, kept like every Commerce record. One staff operation, `settleReconciliationItemOutside`, with the permission `payment.reconcile` and a sign-in within 15 minutes. Two optional fields that staff read: `outside` on an item, `waits_for_second_person` in the list. No event, state or permission is new. The page has no new screen: the steps are in the item's own place, and the second step says for everybody that another person is needed.

**The rows of the audit of box 4 that this answers:** 1, 2b, 3b, 7b, 11, 15, 18 and 19. Row 17 is answered in section 8, row 4 in section 9. Not answered here: the dispute rows.

## 7. Broken by hand

Twenty-five breaks. Twenty-three make a test fail: one person closes on the payment, and in the list; one person is both; news ignored; a statement of somebody who left the staff; the confirmer's own part ignored, and each part by itself (who asked, who proposed, who confirmed a charge, a refund, a refund that Fixora never asked for, money given back another way; the last two were broken together, and each fails its own test); somebody else takes a statement back; the look at the provider without the newest report, and without the refund being paid; the first of the two not counted as having judged, in the code and in the database; the request that was another one; a statement without the checks, and without a loose report; a second statement beside one that waits; an item's version left out of what is compared; the item not read again under its lock; whoever confirmed what the provider showed of a hold not counted.

Two change nothing, because something else holds the same: whoever decided what to charge of a kept hold is also the one who asked for that charge; and a new report of the payment also opens an item, or gives the open one a new version, so the statement falls without the report itself.

## 8. A payout that the provider never reported (row 17)

"The provider makes a second payout and never tells us, or tells us only after our next one has left." Nothing in Fixora showed the first case. **This finds it afterwards. It cannot prevent it,** and that part of row 17 stays for the owner to accept or not.

| # | Rule | Held by | Proven in `payout-compare.integration` |
| --- | --- | --- | --- |
| PL-1 | Once a day the provider's whole list of payouts of each company that was asked to be paid in the last 35 days is read, from its first request in that time | `createComparePayoutsJob`, `listAccountsToCompare` | "one that names a request ..." |
| PL-2 | A payout of the list is known when an answer to a request of Fixora, a report of the provider or a payout of Fixora names it, and not only as one that failed. Every other one that did not fail is told to staff once, also when the alert was closed since | `tellIfUnknown`, `isPayoutNamed`, `found_payouts_once_key` | the same; "not told ..."; "two workers at once ..." |
| PL-3 | Its own data names a request of that company: an alert on that payout. The request of another company, or one nobody knows, is not believed: an alert with the company and without a payment | `tellIfUnknown` | "its own data names ..." |
| PL-4 | It holds back another payout as a report does that names the request only in the payout's own data, or none. The provider's own record then settles it, by two people | `payoutReportsOfCall`, `listPayoutRequestReports`, `listUnplacedPayoutReports` | "a declined payout whose list shows one paid ..."; "one that names nothing ..." |
| PL-5 | A list that was not read to its end proves nothing. It is read again after an hour, and after three days without a whole one staff see `commerce-check-payout-lists` under Job failures | `countNotCompared`, `verdictOf` | "a list that was not read ..."; "the look breaks off ..." |
| PL-6 | It sends nothing that moves money and moves no payout | the job calls `listPayouts` only | "one that names a request ..." |

**Not told on purpose.** A payout that names the request which still waits for its outcome: that request has its own alert, the list is what settles it, and the next look comes back to it. One made in the last hour: its report may still come. Money that the provider collected from the company, or that is in another currency: Fixora never asks for either.

**Limits.** A payout made more than 35 days after the last request is not seen. When a report about a found payout comes after all, it opens an alert of its own. The days and hours are engineering settings, not values of the owner.

**A deploy.** Two new tables, and one more name in the list of checks; an instance of the version before ignores them. It does not count a found payout when it judges a repeat, for the minutes in which both run. An alert that is open already holds the repeat there too, when the payout's own data names the request.

**Broken by hand.** Seventeen breaks of these rules. Fifteen make a test fail. Two do not, because each rule holds for a second reason: an answer that names a payout is also on the payout's own record, and two workers at once are also held apart by `found_payouts_once_key`.

## 9. One payout at the provider, named for two payouts of a company (row 4)

A report links a payout at the provider to payout A, and that payout's own data names the request of payout B. Both retries were refused before, but staff were told on one of them only (G-COM-002-20).

| # | Rule | Held by | Proven in `payouts.integration` |
| --- | --- | --- | --- |
| TP-1 | Each payout of Fixora that such a report speaks about gets one open alert. A later report joins it. Nothing moves | `tellOfEveryPayout`, `joinOpenConflict` | "each of the two gets one alert ..." |
| TP-2 | Every request that the payout is known for is locked before the report is saved, and before staff are told, oldest first. So a send of any of them waits, and two reports never wait for each other | `lockRequestsOfPayout` | "a send of either one waits ..."; "a send and the reports about both of its requests ..." |
| TP-3 | As before: when Fixora's own answer names the payout for A, a different request in its data is not believed. Only A gets the alert, and B may go out again (ADR-0021 SC-5) | `joinAsk`, `namedRequestToKeep` | "its own answer names the payout ..." |

The report itself keeps the alert of the payout that was asked first. The daily look at the provider's list (section 8) does not repeat this: a payout that a report names is told of by that report. No migration, permission, event or screen is new.

**Broken by hand.** Five breaks, each makes a test fail: only the first payout told; a later report opens a second alert; the request that the data names not locked; the requests that the payout is known for not locked; the newest one locked first.
