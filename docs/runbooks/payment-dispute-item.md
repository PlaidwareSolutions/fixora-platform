# A dispute item on a payment

**Owner:** commerce (FIX-COM-005, G-COM-005-2, G-COM-005-5, G-COM-005-8; OD-W6-07 option A, OD-W6-13). **Implementation record:** `docs/implementation/FIX-COM-005-plan.md`, section G-COM-005-2. **State:** test money only; no deployable composes a live payment provider.

A homeowner's bank can take a charge back. The provider reports it, and Fixora opens an item on the payment for a staff member. Fixora never answers a dispute at the provider: a person does that there.

| Item kind | What it means | Close it when |
| --- | --- | --- |
| `DISPUTE_OPENED` | A dispute is open and recorded on the payment | You have handled it at the provider |
| `DISPUTE_CLOSED` | The provider closed it; the outcome is on the payment | You have checked that the provider shows the same outcome. **If the homeowner lost, closing the last item can free the payout** (see below) |
| `DISPUTE_NOT_RECORDED` | The provider reported a dispute, and **Fixora could not record it**. The payment looks normal, but the dispute may be real | **Only** when you have seen at the provider that no dispute of this charge is open |
| `PROVIDER_FACT_REFUSED` | A report did not fit the payment, for example more money than was charged, another outcome for a closed dispute, or one that shows the dispute open after the homeowner lost | You have found out at the provider what it was, and no dispute of this charge is open |

## Before you close `DISPUTE_NOT_RECORDED`

1. Open the payment at the provider and look at its disputes.
2. **A dispute is open:** leave the item open. It is what stops the payout and any refund. Handle the dispute at the provider.
3. **A dispute has ended:** leave the item open and ask the commerce lead (for a charge that two people recorded, see below). The rule for ended disputes covers only a dispute that Fixora recorded.
4. **There is no dispute of this charge:** close the item (`ResolveReconciliationItem`) and write in the reason what you looked at and when.

**Closing the item lets the payout be released, even when the dispute is real,** unless somebody asked for the check of the disputes: then only a check that shows that the bank gave nothing back lets it go (G-COM-005-34). So ask for the check first. Nothing else checks your answer, but you cannot release that payout yourself: another person must (see "Two people"). The same is true of a `PROVIDER_FACT_REFUSED` item about a dispute: it can be a real one, for example when the report states no amount or one cent too much. If you are not sure, leave it open: a payout that waits can be sent later, and one that was sent cannot be taken back.

## A refund that waits for the dispute

While one of these items about a dispute is open, no refund of the payment is taken (`DISPUTE_REPORTED`), also for a payment that was partly refunded. A refund that staff had already asked for is not sent. It is not sent either when the person who asked for it then closes the item or asks for the check: another person asks for the refund, or sends it again. Look at the provider first. **When Fixora could not record the dispute, closing its item is not enough** (G-COM-005-34): the check below must show how it ended.

**If the dispute is real, do not refund while it is open:** the bank may give the same money back. Once it has ended, the check of the disputes says what the bank gave back, and Fixora lets only the rest be refunded. Until then it refuses "Send again what the provider did not take" (`SEND_AGAIN`) too (`DISPUTE_REPORTED`), and afterwards to whoever closed an item of the dispute or asked for the check (`SECOND_PERSON_NEEDED`). `READ` only asks the provider and never sends a refund. **To end a refund that was tried and must not go out:** a day after Fixora first tried it, one staff member checks it with the provider on the payment's page, and another one confirms there that it took nothing. Nothing is sent, and the refund no longer counts. If the page does not offer it, tell the commerce lead.

**What to do about a dispute that Fixora could not record,** on a payment that does not read `DISPUTED`, for example because a part was already refunded:

1. One person uses "Check the disputes at the provider". It settles the matter when every dispute has ended, or when the provider shows no dispute of this charge at all. An empty list settles nothing once a report or an earlier check said that the bank took the money: tell the commerce lead.
2. That person, or a colleague, closes the items about the dispute.
3. The page shows "Given back by the bank". **Another person,** who did neither, asks for the refund of what is left. If a new report comes in after the check, check again.

A payment that reads `DISPUTED` has no refund, as before, unless two people recorded its charge (see below).

**A refund that was paid just while the dispute was being reported** (G-COM-002-26) is the exception. The money went out, so Fixora must say so. On the payment, press "Check with the provider" at that refund. When the provider shows it as paid, **another person** confirms it. The payment stays disputed, no new refund becomes possible, and the payout stays refused. Tell the commerce lead: the bank may give the same money back a second time.

What comes next for a refund that was already asked for depends on its own open item:

| The refund's item | What it means | What you do |
| --- | --- | --- |
| It can be closed (`PROVIDER_CALL_NOT_SENT`) | The refund was never sent, and never will be | Close it and ask for the refund again |
| It cannot be closed: `INTENT_OPEN` (mostly `PROVIDER_NOT_APPLIED`) | The refund was tried before the dispute was reported, and the provider did not take it. It still waits | First look at the provider that the refund was not paid. Then a staff member who neither closed the dispute's item nor asked for the check sends the same refund again (`SEND_AGAIN`). Do not ask for a new one. It is sent only within 23 hours of the first try; later the request is closed instead, and its item can be closed after you have looked at the provider. If a dispute came in while it was being sent and the refund was paid, a second item says so (`PROVIDER_FACT_REFUSED`) |

Example: Maria's refund of $120 could not reach the provider, and then a dispute was reported by mistake. You check the disputes at the provider, which shows none, and close the dispute's item. A colleague sends the refund again. Maria gets her $120 once.

## A dispute of a charge that two people recorded (G-COM-005-16)

Such a payment shows what the customer authorized and what is still to be given back. It has no payout, so the dispute stops none. While the outcome is not clear, no refund is taken.

1. Handle the dispute at the provider, and wait until it has ended.
2. Check that the provider shows the same outcome as Fixora, and close the items about the dispute.
3. Read "Still to be given back" on the payment. **`LOST`:** the bank gave the disputed amount back, so it no longer counts; refund only the rest, if there is any. **`WON`, or an inquiry that ended:** nothing was given back, so refund the whole amount shown.

Example: a card was charged $185.50 beside another payment. The customer disputes $100 and wins. The page then shows $85.50, and that is the refund to make. A refund tried before the dispute is sent again only as far as it still fits.

**Fixora could not record the dispute** (`DISPUTE_NOT_RECORDED`, or `PROVIDER_FACT_REFUSED` about a dispute), or its reports contradict each other: closing the item does not let a refund go. The page keeps saying that the outcome is not known.

1. One person uses "Check the disputes at the provider". On such a charge it works also when the payment does not read `DISPUTED`.
2. When it shows that every dispute ended, that person closes the items about it.
3. The page now shows "Given back by the bank". **Another person,** who asked for no check and closed no item about the dispute, refunds what is left. Everybody else gets `SECOND_PERSON_NEEDED`.

If a new report comes in after the check, check again. If the check keeps saying `OPEN`, `UNKNOWN_DISPUTE` or `MISSING_DISPUTE`, tell the commerce lead.

## A dispute that waits more than 30 days

A dispute can name a charge that Fixora has not recorded. After 10 to 15 minutes a person gets an `UNMATCHED_DISPUTE` item. **From the moment of the report until that item is closed, or a payment gets the dispute, Fixora sends no payout to anybody,** and the page of every payout says so at once. **Treat that dispute as real: the provider reported it, and Fixora has not applied it to any payment.** Handle it at the provider.

If the charge is recorded within 30 days of the report, Fixora applies the dispute by itself. After that it cannot, because the proof of the report's delivery is deleted. The one exception: Stripe sends the same event again after those 30 days and before the charge is recorded. Fixora then applies the dispute it recorded the first time. Otherwise the payment gets a `DISPUTE_NOT_RECORDED` item instead, and the steps above apply.

## Two people

Whoever closes an item about a dispute, `UNMATCHED_DISPUTE` included, can neither release that payment's payout nor retry it. The answer is `SECOND_PERSON_NEEDED`. Whoever asked for a check of the disputes (below) is refused in the same way. If several people each did one of these, each of them is refused. **So let one person ask for the check and close all the items of a payment, and another release the payout.** The second person looks at the dispute at the provider too.

**If you already released this payout, do not close a new dispute item on the payment, and do not ask for a check.** When the payout has not gone out yet, either one stops it, and you cannot send it any more. Another person can often start it again (`StartPayoutAgain`), but not always. If the provider was too busy or could not be reached, a third person can send the same payout again within 23 hours of the first request: somebody who did not release it, closed no item about it and asked for no check. They press after you have finished; if you close an item or ask for a check after that, nothing goes out and they press again. "Start again" is refused while that request is unclear (`EARLIER_REQUEST_UNDECIDED`). It is still better to let someone else close the item or ask for the check.

## The payout after a recorded dispute has ended

This is the rule while we use test money (Commerce specification, amendment of 2026-12-24). The provider's words are from our side: `WON` means the homeowner lost, `LOST` means the homeowner won.

| What happened | The contractor's payout |
| --- | --- |
| The dispute is open | Refused |
| `WON`, and every item is closed | A staff member who closed none of the items can release it, if every other check passes |
| `WON`, and an item is still open | Refused until it is closed |
| `LOST` | Refused. The owner has not decided who bears the loss (G-COM-005-6) |
| `OTHER` | Refused. Ask the commerce lead |
| Two or more disputes | Refused until every one of them ended `WON` and every item is closed |
| A different outcome later, an update in the same second as the win or after it, or a report Fixora could not record | Refused, **also after you close the item**. Ask for a check (next section) |

**The provider was too busy or could not be reached** (`PROVIDER_NOT_APPLIED`). For 23 hours after the first request, a second staff member may send the same payout again: on the payout's page, **Send the same (amount) again**. Whoever released it is refused, and the page says so beforehand. Look at the provider first: if the payout is there, do not repeat it. If the answer is `REPEAT_WINDOW_OVER`, `PROVIDER_REPORTED`, `JUDGED_AT_UNKNOWN_TIME` or `REPEAT_NOT_APPLICABLE`, it cannot be repeated: tell the commerce lead. Never pay the contractor in another way while the item is open, because the first request may still pay.

## When the reports disagree: check the disputes at the provider

You get a `PROVIDER_FACT_REFUSED` item, and the payout stays refused. Closing the item alone does not change that.

1. Ask for the check with a reason: `CheckPaymentDisputes`, `POST /api/v1/manage/payments/{paymentId}/disputes/check`. The payment must read `DISPUTED`, or a dispute of its charge was reported that Fixora could not record. On the staff payment page it is the button "Check the disputes at the provider".
2. Read the answer on the payment (`dispute_check`). It appears shortly after you ask.
3. Do what the table says.

| `dispute_check` | What it means | What to do |
| --- | --- | --- |
| `ALL_WON` | The provider shows every dispute of this charge as won: the homeowner lost | Close the items. **Another person** releases the payout, unless a refund that was paid, or may have been, is recorded on the payment: then the release is refused (`REFUND_RECORDED`). Tell the engineering lead |
| `OPEN` | A dispute is still open | Handle it at the provider. Check again when it has ended |
| `LOST` | The homeowner won one | Leave the payout. The owner has not decided who bears the loss (G-COM-005-6) |
| `OTHER` | One was closed without a winner | Ask the commerce lead |
| `UNKNOWN_DISPUTE` | The provider shows a dispute that Fixora was never told about | Look at it at the provider. Wait for its report, then check again. If no report comes, tell the commerce lead |
| `MISSING_DISPUTE` | A dispute Fixora knows is not on the provider's list | Check again later. If it stays, tell the commerce lead. When the provider shows no dispute at all and the payment does not read `DISPUTED`, and no report or earlier check said that the bank took the money, this counts as "the bank gave nothing back" for a refund, but not when two people recorded the charge. Otherwise the page may say how much stays aside for the reported dispute: **another person** can then refund the rest of the charge, not more. An earlier refund that is larger than that rest is not sent: withdraw it, or, when it was tried, let a second person confirm after 23 hours that it never arrived. The payout waits |
| `NOT_READ` | The provider did not answer, or its list changed while it was read | Check again |

**No answer appears?** The read was interrupted. Ask again. Use a new `Idempotency-Key` every time: a repeated key reads nothing.

**The latest check decides.** If a later report takes the check away, `allows_payout` on `dispute_check` turns `false`, the payout is refused again and you get an item. Check again.

**A dispute ended normally after a check that said `OPEN`?** Check once more: until then the old answer still refuses the payout.

**The answer stays `OPEN` although the provider shows the dispute as over?** Do not wait. Tell the commerce lead: Fixora does not know that status.

**A payout withheld at the last check** (`PROVIDER_CALL_NOT_SENT`) stays `RELEASE_PENDING`. Nothing was sent. Release, retry and asking the provider are all refused. **Once the reason is settled, staff may start it again** (`StartPayoutAgain`, G-COM-005-9): somebody who closed no item about the dispute and no contradiction about the payout, and asked for no check of the disputes. That closes the payout's item; by hand it cannot be closed (`PAYOUT_STUCK`). If the answer is `EARLIER_REQUEST_UNDECIDED`, an earlier request is still unclear. One reason: the provider never answered an earlier request, even if it reported that payout as failed. Then no button moves the payout, and pressing again does not help (G-COM-005-26). Do not pay the contractor another way: tell the commerce lead.

**Since 2026-12-29: the reports about a payout contradict each other,** or an earlier request was never answered. The payout's page then says so and offers "Ask the provider what happened to this payout". One person asks. **Another person** confirms what the provider shows, on the same page. The payout then reads paid or failed, as the provider shows it, and its item is closed. If it failed, another person than the one who confirmed can ask to send it again. If the page offers no question to the provider, nothing can be read: tell the commerce lead. **If the page says that nobody can say what became of the request,** the same two steps apply. Fixora then asks for all payouts of the company since that request. Asked within five minutes of the last try, it settles nothing: ask again later. If the page says that the company also has payouts that name no request, look at them in the provider's dashboard before you confirm. When the provider shows none for it, nothing can be confirmed and the payout stays blocked: tell the commerce lead, and do not pay the contractor another way.

**A hold or charge that got an answer while its payment still did not move** keeps its last item the same way (`REQUEST_STUCK`):

| What happened | What you can do |
| --- | --- |
| The provider rejected the charge (`PROVIDER_NOT_APPLIED`) | The charge can be tried again (`retryDeclinedCapture`), and that closes the item. If the payment's page shows no button for it, tell the commerce lead |
| The hold or charge was made for another amount than asked (`PROVIDER_FACT_REFUSED`) | A hold: see "The card was held for another amount than asked" below. A charge: look at it at the provider and tell the commerce lead |
| The charge was sent more than once and then declined | 23 hours after the first try, one person presses **Check with the provider**. If the page says that the card was not charged, **another** person confirms it with a reason. A third person, or the one who asked, can then charge the card again. If the hold shows as cancelled, press **Confirm that the hold is gone**. In every other case tell the commerce lead (G-COM-005-12) |
| Nothing proves that the charge took no money: its answer was lost, only a report or the provider's record said declined, or its request number was already used for another request (`PROVIDER_CALL_MISMATCH`) | Open the payment and press **Check with the provider**. If the hold shows as cancelled, press **Confirm that the hold is gone**. The payment ends without a charge, and the homeowner can enter a card again When the number of the charge had already carried another request, the item about that can stay open after the charge is settled: look at the other request at the provider, tell the commerce lead if it charged somebody, then close the item |
| The provider declined the charge once (`PROVIDER_DECLINED`) | Charge the card again while the hold stands: about seven days, or until the time that Stripe names. Later, press **Check with the provider** and confirm that the hold is gone |
| The provider answered "pending" about a hold, a charge or a release, and no report followed | Open the payment and ask the provider about that request. Nothing is sent again. When the page shows what became of it, confirm it there. If it shows nothing clear, ask again later; if it stays so for days, tell the commerce lead. If another hold was named for the same request, the page either looks at every hold of the homeowner at once (from 23 hours after the request) or asks about one hold at a time. A colleague confirms each time. If one of them still stands at the provider, cancel it there first, then ask again |
| The provider reports a hold as made after a person had confirmed that there is none (`PROVIDER_ANSWER_CONFLICT`) | Fixora did not record this hold and cannot free it. Look at it at the provider. If it is the hold of this homeowner for this job, cancel it at the provider, then close the item: until then no new card is taken for a first hold. **If it belongs to another homeowner, do not cancel it: tell the commerce lead** |
| The charge was never sent (`PROVIDER_CALL_NOT_SENT`, `WORK_ORDER_NOT_CHARGEABLE`) | Wait until the hold is seven days old, and longer when Stripe keeps it longer. Then close the item: that ends the payment, and the homeowner can enter a card again |
| The provider's own answer and a report about a hold disagree (`PROVIDER_ANSWER_CONFLICT`), or its request number was already used for another request (`PROVIDER_CALL_MISMATCH`) | Look at the hold at the provider. If it is still there and it is the hold of this homeowner for this job, cancel it at the provider. **If it belongs to another homeowner, do not cancel it: tell the commerce lead.** Then press **Check with the provider**. If the page shows that the hold is gone, or that nothing was made, **another** person confirms it with a reason. The payment ends, and the homeowner can enter a card again. If the page offers no check, or nothing can be confirmed, tell the commerce lead (G-COM-005-29) |
| The provider reported that an earlier try did charge the card (`PROVIDER_ANSWER_CONFLICT`) | It cannot be tried again. If the provider shows the card as charged, open the payment, press **Check with the provider**, then **Confirm that the card was charged**. That records the charge |
| The card was charged, and no completed work is on record (`CHARGED_JOB_ENDED`) | See `docs/runbooks/card-hold-release.md`. Refund the homeowner on the payment page when the money should go back, never when the work was completed. The item can be closed once the whole charge is back, or once the completion of the work is on record |
| The job ended and the card hold is not freed (`HOLD_NOT_RELEASED`) | Look at why: work was started or completed, a charge may have been made, or Fixora could not tell. If the finished work can still be charged, charge it, then close the item. Otherwise tell the commerce lead. The item can be closed once the payment moved or the hold is seven days old |
| The card hold ends soon, or has ended (`HOLD_ENDS_SOON`, `HOLD_LAPSED`) | See "A card hold that ends" below |
| The provider refused to free the hold of an ended job (`PROVIDER_NOT_APPLIED` on a payment that is being freed) | Cancel the hold at the provider, or wait until it lapses. Then press **Check with the provider** and **Confirm that the hold is gone**. Never when the provider says that the hold was charged: tell the commerce lead |

**A refund made for another amount than asked** can be closed. While its item is open, nothing more of the payment can be refunded. Look at the provider first, tell the commerce lead what you saw, and close it. Fixora counts the amount that was asked, not the one that was paid.

**Refused with `DISPUTE_RECORDED`, and every item of the payment is closed?** Look in the general list of open items for an `UNMATCHED_DISPUTE` item from before the charge was recorded. The list does not say which payment it belongs to, and the refusal does not name it. Compare its time with the dispute at the provider. While it is open, it holds the payout. If there is none, ask the commerce lead.

The payment still shows `DISPUTED` after a win. That is expected, and it cannot be refunded.

## A payout that was never set up (`PAYOUT_NOT_CREATED`)

Disputed or not, this item says that Fixora charged the homeowner but could not set up the contractor's payout. Look at the difference it shows.

| Difference | What happened | What to do |
| --- | --- | --- |
| Zero | Usually Fixora could not read Stripe's card fee. **It keeps trying by itself, every 5 minutes** | Leave the item open until the payment shows a payout, then close it. If you close it earlier, Fixora opens a new one |
| Not zero | Stripe showed another amount. Fixora does not try again by itself | Look at the charge at Stripe. Once it shows the right amount, ask Fixora to read it again (`CheckCaptureAgain`, the button "Read the charge again at the provider" on the payment's page): the payout is then set up and the item closes. While the amounts differ, the item cannot be closed (`AMOUNT_DIFFERS`). If Stripe's amount stays wrong, tell the commerce lead |
| Not zero, and `CheckCaptureAgain` answers `NOTHING_TO_CHECK` | The fee is larger than the contractor's share | Tell the commerce lead. Staff decide case by case, then close the item |
| Zero, and no payout after days | The fee may be exactly as large as the share (then Fixora has stopped trying), or Stripe never shows it | Look at the fee at Stripe and tell the commerce lead |

- **Setting the payout up pays nobody.** A person still releases it, after every check. A dispute, a refund or an open claim still blocks it. A refund that gave no money back blocks it until every item about that refund is closed. **So close such an item only after you looked at the provider and saw that no money went back,** and only when nobody is going to send the refund again (G-COM-005-28).
- **A staff member must close the item,** except after `CheckCaptureAgain` found equal amounts: that closes it in the name of the person who asked.
- **A payment can have several such items:** the first shows zero, and later ones show a difference. Close what is still open once the case is decided.
- **Never pay the contractor outside Fixora because of an item that shows zero.** Fixora can still set the payout up, and it could then be paid a second time.

## Fixora does not know how much the company gets (`PAY_WAITS_...`)

The owners have not decided a rule, so no button can pay the company. Nothing went wrong technically, except perhaps with `PAY_WAITS_DISPUTE_UNSETTLED`: there, first find out why the dispute is not settled.

| The item | The missing rule |
| --- | --- |
| `PAY_WAITS_CHARGE_DIFFERS` | What the company gets of a charge that two people recorded from the provider |
| `PAY_WAITS_UNFINISHED_JOB` | How the company is paid for the work that was done before a job ended, after two people charged the customer for it |
| `PAY_WAITS_DISPUTE_LOST` | Who bears it when the bank decided for the customer |
| `PAY_WAITS_DISPUTE_UNSETTLED` | Whether the company is paid when the bank's inquiry ended without a decision. It does **not** say that the customer won. Check the disputes at the provider first: the reports may not agree, or the dispute may still be open |
| `PAY_WAITS_REFUND_PAID` | How much of a refund comes out of the company's pay |

**`PAY_WAITS_REFUND_UNCLEAR` is different: no rule is missing.** A refund may have been paid, and its own items are closed. Press "Check with the provider" at that refund and settle what it shows. If the item still cannot be closed, tell the commerce lead.

Tell the commerce lead that the payment waits for that rule. **Never pay the company outside Fixora:** it could be paid twice. The item cannot be closed (`PAY_UNDECIDED`) while its reason holds, and Fixora does not close it by itself: once the reason is gone, a person closes it. If the reason is gone, for example because a check shows that the dispute was won after all, close it. A charge recorded for a job that ended can be closed once the customer has all of it back. If another reason holds as well, a new item follows by itself.

## Fixora could not finish something by itself (`SWEEP_ADVANCE_FAILED`)

This kind of item (`SWEEP_ADVANCE_FAILED`) has four causes. Find out which one it is first:

| What you see | What happened | What to do |
| --- | --- | --- |
| It names **no payout** | Fixora could not finish a request about the payment | Look at that request at the provider |
| It names a payout, and **one of the payout's release requests lists this item** | Fixora could not finish **sending** the payout. **The money may already have left** | "The payout may have been sent", below |
| It names a payout, no release request lists this item, and **the payment's page shows a check of the disputes that does not say that nothing was given back** | The payout waits for that check. Nothing was sent | Check the disputes again at the provider. If it stays so, tell the commerce lead: who bears a lost dispute is not decided. The item cannot be closed (`PAYOUT_STUCK`) until a check lets the payout go |
| It names a payout, **no release request lists this item**, and no such check is shown | Fixora could not **check** whether the payout may wait for release. Nothing was sent because of it | "The check keeps failing", below |

Open the payout to see its release requests; each shows the item that belongs to it, if there is one. **Do not go by the payout's state alone:** an item about the check stays open after a good check, so the payout can already be on its way while that item is still open.

### The payout may have been sent

Ask the provider for the answer: read the payout first, and confirm what it shows if a person has to (`ReconcilePayout`, `READ` and then `CONFIRM`). The item cannot be closed while the request is open (`INTENT_OPEN`). **Never pay the contractor outside Fixora:** the first payout may have arrived, and he would be paid twice.

### The check keeps failing

Fixora checks by itself whether a contractor's payout may wait for release. This item says that the check kept failing for two hours or more, or that Trust & Risk gave no answer about a claim or a risk hold in that time. Example: Ali's job is finished and he is owed $87, but the check breaks each time, so nobody can release his payout.

1. Open the payment and look at the payout.
2. **It waits for release (`HOLD`):** a later check worked. Close the item and write that in the reason.
3. **It is not ready (`NOT_ELIGIBLE`):** ask for the check yourself (`EvaluatePayoutEligibility`).
   - The answer names an ordinary reason, such as an open claim: the check works again. Close the item; the payout waits for that reason.
   - The check fails, or the answer names `CLAIM_STATUS_UNKNOWN` or `RISK_HOLD_UNKNOWN`: tell the engineering lead. The fault is in Fixora, not in the payout. Leave the item open until it is mended.

Closing the item mends nothing and pays nobody. If the check still fails, Fixora opens a new item. **Never pay the contractor outside Fixora because of it:** once the check works, the payout can be released, and it could then be paid a second time.

## What never to write in a reason

Never write a card number, bank account number, social security number, security code (the three or four digits on a card), password or key. **Fixora only detects card numbers.** It refuses a reason that holds one and answers `REASON_LOOKS_LIKE_CARD_NUMBER`. It cannot see any of the others, so they would stay in the audit record.

A long reference number is sometimes refused by chance. Write only its last four digits.

## Before this version reaches Staging

1. **Look for open `PROVIDER_FACT_REFUSED` items about a dispute.** The version before this one (pull request #734) used that kind also for a dispute Fixora could not record. Their kind does not change. Treat each as `DISPUTE_NOT_RECORDED` above.
2. **Replace all `fixora-worker` instances together.** An old worker does not know the new kind and refuses `RECONCILIATION_EXCEPTION_CREATED` events that carry it. Afterwards, look for failed deliveries of that event and send them again, as [Redelivering one event to one consumer](event-redelivery.md) describes.

## The card was held for another amount than asked

The payment waits for its hold (`AUTHORIZATION_PENDING`), and the provider shows a hold of another amount than the request. Fixora never uses that hold. Closing the item does not help.

1. Open the hold at the provider. Cancel it there, or wait until it lapses. Fixora's page does not cancel it.
2. On the payment's page, press **Check with the provider whether the hold is gone**. If the first answer about the hold was lost, the request is still open and that button is not there: press **Ask the provider what happened** instead. Then press **Refresh**. The page shows what the provider said, and when.
3. When it says that the hold is gone, press **Confirm that the hold is gone**, with a reason. The payment ends, its items are closed, and the homeowner can enter a card again.

If the page says no, it says why in words. The codes below are the server's:

- **`NOTHING_TO_CONFIRM`:** the hold is still there, or Fixora could not see it. Go back to step 1.
- **`CHARGE_REPORTED`:** the provider reported that this hold was charged, or that the customer's bank disputes it, so the customer may have paid. The payment cannot end, no new card is accepted for the job, and the last open item cannot be closed. Look at the charge at the provider and tell the commerce lead (G-COM-005-15).
- **`REPORT_DISAGREES`:** the provider reported the hold after you asked. Ask again and confirm the new read.
- **`SECOND_PERSON_NEEDED`:** you closed an alert about conflicting answers on this request. Somebody else confirms.
- **`RESOLVED`:** this way does not cover the payment. Tell the commerce lead.

**More than one hold, or a hold told of without its name.** One hold that is gone says nothing about another, so the page asks about every hold of the request, and two people decide:

1. Look at the homeowner's holds at the provider. Cancel those of this job there, or wait until they lapse. Do not cancel a hold of another job.
2. 23 hours after the request, press **Check with the provider** (while the request is still open the button is called **Ask the provider what happened**). It sends nothing to the homeowner's card.
3. When the page shows that every hold of the request is gone, **another** person confirms it with a reason. The payment ends, and the homeowner can enter a card again.

The page offers no confirmation while a hold still stands, was charged or is disputed, or while the homeowner's list holds one that names no request of Fixora. For that last one there is no way out yet: tell the commerce lead (G-COM-005-15).

**Why does one person no longer suffice?** The provider reported a hold since the request that names nothing that Fixora knows. It can be any homeowner's. Until somebody has seen this homeowner's whole list, nobody knows, so two people and 23 hours after the request are needed.

**The payment has ended, and an item "conflicting answers" is open?** The provider told of another hold for the same request, or of a charge. The homeowner cannot enter a card meanwhile. Look at the hold at the provider. If it is still there, cancel it. When it is gone and was never charged, close the item, and a new card works. If it was charged or disputed, closing the item does not help: tell the commerce lead.

**The payment has ended, and an item "outcome not known" is open?** A colleague had asked the provider at about the same time, and that later answer did not show the hold gone. Until the item is closed, the homeowner cannot enter a card. Look at the hold at the provider. If it is gone, close the item. If it is still there, cancel it there first.

## An item that names no payment (`UNMATCHED_...`)

The provider reported something that Fixora cannot match to a payment (G-COM-004-9). No payment at Fixora has changed because of it. An open `UNMATCHED_REFUND` item does hold payouts: those of every payment with a refund that took nothing, because the report may be about one of them.

The item shows what to look up at the provider: the record's identifier, the company's account it is in, the reported amount and its time. Never send these to a homeowner or a company, and never copy them into a public place.

| Item kind | What it usually means |
| --- | --- |
| `UNMATCHED_REFUND` | Somebody refunded a customer on the provider's own dashboard. **It can be one of our own payments:** find the charge first |
| `UNMATCHED_DISPUTE` | A bank dispute that names no charge, or a charge Fixora has not recorded |
| `UNMATCHED_CAPTURE`, `UNMATCHED_AUTHORIZATION` | A charge or a card hold that Fixora did not ask for, or one reported without Fixora's own id |
| `UNMATCHED_PAYOUT` | A payout to a contractor that matches none of ours, reported by the provider or found in its list by the daily comparison, or money that went back from a contractor's bank (below) |

1. Look at the provider's dashboard around the time of the item. The item does not say which record it is about. If you cannot find it, ask the commerce lead.
2. **For a dispute, find out which job it belongs to before anybody releases that contractor's payout.** It can be about any payout, so Fixora sends none until this item is closed or a payment gets the dispute (`UNMATCHED_DISPUTE_OPEN`, test money). Every contractor waits, so look at it the same day. **Is it about one of our jobs?** Tell the commerce lead before you close it: closing lets that job's payout go too, if Fixora does not know the charge. **Closed it, and payouts still wait?** The provider reported something more about that dispute while the item was open. A new item comes within 15 minutes; look at it and close it too. **Afterwards:** a payout that was ready is released as usual. One that somebody had already released, and that was stopped before it was sent, is started again on its page ("Start again"); one that was being sent again is sent again once more.
3. **Money that moved needs two people since 2026-12-30** (`UNMATCHED_CAPTURE`, `UNMATCHED_REFUND`, `UNMATCHED_PAYOUT`). One person chooses what was found and writes the reason; another person looks at the provider and confirms. Until then the item stays open. When none of the offered findings is true, leave it open and tell the commerce lead.
4. Close the item on the page **Payments** in Operations (`/ops/payments`), under "Reports that match no payment", and write in the reason what you found (with a second person where step 3 says so). Only a person with the permission `payment.reconcile` sees the button. There is no page of a payment to go to (the command is `ResolveUnmatchedReconciliationItem`). Closing it changes no payment and sends no payout. **But closing an `UNMATCHED_REFUND` item can free a payout it held.** So never close it as harmless when the refund is about one of our own payments: leave it open and tell the commerce lead. Closing also counts for the two-person rule: whoever closed the item about a refund, and whoever stated how it ended, cannot release, retry, repeat or start again a payout it held, and whoever closed one about a dispute that turns out to belong to a payment cannot do so for that payment (`SECOND_PERSON_NEEDED`).

If the provider reports something new about the same record later, you get a new item.

## Something done outside Fixora, on Stripe's dashboard or by Stripe

**The item does not say "taken back", "collected by Stripe" or "cancelled".** You see that only at Stripe. Fixora changes nothing by itself.

| Item | Look at Stripe | What it means | What to do |
| --- | --- | --- | --- |
| `UNMATCHED_PAYOUT`, no payment | The contractor's connected account, its payouts, around the time of the item. One is **below zero and names an earlier payout** | Somebody took that payout back from the contractor's bank. Fixora still shows the first payout as it was | Find out who did it and why. Do not send the payout again by yourself. Tell the commerce lead, then close the item with what you found |
| `UNMATCHED_PAYOUT`, no payment | The same place. One is **below zero and names no earlier payout** | **Nobody took a payout back.** The company's balance at Stripe was below zero, and Stripe collected the difference from their bank | Do not search for who did it. Look for a refund or a dispute of that company just before it, and write it in the reason when you close the item. If you find none, tell the commerce lead |
| `PROVIDER_OUTCOME_UNKNOWN` on a payment that reads `AUTHORIZED` | The payment. If it reads **canceled**, somebody cancelled the card hold | The card can no longer be charged with this hold. Fixora still shows `AUTHORIZED` | Do not press charge: Stripe refuses it. Tell the commerce lead (G-COM-006-1), then close the item with what you found |

**What an `UNMATCHED_PAYOUT` item holds back.** Example: a $400 payout to Ali's company failed, and then Stripe reports that $400 was paid to that company in a payout Fixora does not know. While this item is open, a payout to that company that was sent before cannot be sent again (`PAYOUT_REPORT_UNMATCHED`), because the company may already have the money. That includes a payout Stripe was too busy to take the first time. A payout that was never sent is not held. The list of open items names the company; a member of that company cannot close the item. Look the reported payout up in the company's account at Stripe:

- **It was for something else** (somebody made it in the Dashboard, or Stripe collected a balance below zero): one person states that and another confirms it, which closes the item. A third staff member then sends the payout again: the server refuses both who ended the item.
- **It was the money of the failed payout:** do not send it again, and do not close the item. Tell the commerce lead.
- **Not clear:** leave the item open and tell the commerce lead.

**It is not clear whose a payout is (`PROVIDER_ANSWER_CONFLICT` on more than one payout).** Nothing is sent for any of them until it is settled.

1. Open the payout named in the item at Stripe. Read which request its data names (`fixora_operation_id`), and find the Fixora payout that has this request.
2. On that Fixora payout press "Ask the provider". A second colleague confirms what it shows. Do this one first.
3. Then look at the other payouts that have such an item. If one still offers "Ask the provider", do the same there. If not, two colleagues close its item with what they found.
4. Confirm a payout at Stripe for one Fixora payout only. If a confirmation is refused because the provider's report says something else, ask the provider again. If it is refused again, another Fixora payout has this payout already: leave the item open and tell the commerce lead.
5. If Stripe shows nothing useful, or names a request that Fixora does not have, leave the items open and tell the commerce lead. Do not press "close" to get rid of them: the regular check opens them again.

A hold that Stripe ended by itself gets its own item: see "A card hold that ends".

## A card hold that ends (`HOLD_ENDS_SOON`, `HOLD_LAPSED`)

Stripe keeps a card hold for a few days only, often seven. The worker looks at every hold once a day and tells staff twice. No money moved. **The item stops nothing:** the card can still be charged while the hold stands.

| Item | What it means | What to do | Close it when |
| --- | --- | --- | --- |
| `HOLD_ENDS_SOON` | The hold was not charged yet and ends in about a day, or sooner. When Stripe names no time, Fixora tells you early, and the hold may stand longer. When Stripe did not answer lately, it may have ended already | A charge was already asked for: do not ask for another one, follow the item about that charge. Otherwise find out how the job stands. If the work is completed and the payment page offers the charge, charge it now. If the job takes longer, tell the homeowner that their payment page will ask for a new hold | You know how the job stands |
| `HOLD_LAPSED` | Stripe keeps nothing on the card any more, and nothing was charged. A person may also have cancelled the hold at Stripe | A charge was already asked for: follow the item about that charge first; until it is settled, the homeowner's page asks for no new hold. Otherwise, the job goes on: ask the homeowner to open their payment page, which asks for a new hold if one is needed. The work is done already: tell the commerce lead. What happens then is not decided (G-COM-006-1) | The homeowner knows, or the commerce lead has it |

**Stripe shows the hold as charged, and Fixora never asked for that charge:** you get `PROVIDER_ANSWER_CONFLICT` instead, once. Ask the provider on that payment's page, and a second colleague confirms what it shows. Until then Fixora charges nothing and offers no new hold.

Fixora holds and charges nothing again by itself. **Never ask for a card number,** and never take the money another way: the homeowner could then pay twice.
