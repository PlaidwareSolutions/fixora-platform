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
3. **A dispute has ended:** leave the item open and ask the commerce lead. The rule for ended disputes covers only a dispute that Fixora recorded.
4. **There is no dispute of this charge:** close the item (`ResolveReconciliationItem`) and write in the reason what you looked at and when.

**Closing the item lets the payout be released, even when the dispute is real.** Nothing checks your answer, but you cannot release that payout yourself: another person must (see "Two people"). The same is true of a `PROVIDER_FACT_REFUSED` item about a dispute: it can be a real one, for example when the report states no amount or one cent too much. If you are not sure, leave it open: a payout that waits can be sent later, and one that was sent cannot be taken back.

## A dispute that waits more than 30 days

A dispute can name a charge that Fixora has not recorded. After one day a person gets an `UNMATCHED_DISPUTE` item. **Treat that dispute as real: the provider reported it, and Fixora has not applied it to any payment.** Handle it at the provider.

If the charge is recorded within 30 days of the report, Fixora applies the dispute by itself. After that it cannot, because the proof of the report's delivery is deleted. The one exception: Stripe sends the same event again after those 30 days and before the charge is recorded. Fixora then applies the dispute it recorded the first time. Otherwise the payment gets a `DISPUTE_NOT_RECORDED` item instead, and the steps above apply.

## Two people

Whoever closes an item about a dispute, `UNMATCHED_DISPUTE` included, can neither release that payment's payout nor retry it. The answer is `SECOND_PERSON_NEEDED`. Whoever asked for a check of the disputes (below) is refused in the same way. If several people each did one of these, each of them is refused. **So let one person ask for the check and close all the items of a payment, and another release the payout.** The second person looks at the dispute at the provider too.

**If you already released this payout, do not close a new dispute item on the payment, and do not ask for a check.** When the payout has not gone out yet, either one stops it for good, and no command sends it later (G-COM-005-9). Let someone else do it.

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

## When the reports disagree: check the disputes at the provider

You get a `PROVIDER_FACT_REFUSED` item, and the payout stays refused. Closing the item alone does not change that.

1. Ask for the check with a reason: `CheckPaymentDisputes`, `POST /api/v1/manage/payments/{paymentId}/disputes/check`. The payment must read `DISPUTED`. On the staff payment page it is the button "Check the disputes at the provider".
2. Read the answer on the payment (`dispute_check`). It appears shortly after you ask.
3. Do what the table says.

| `dispute_check` | What it means | What to do |
| --- | --- | --- |
| `ALL_WON` | The provider shows every dispute of this charge as won: the homeowner lost | Close the items. **Another person** releases the payout |
| `OPEN` | A dispute is still open | Handle it at the provider. Check again when it has ended |
| `LOST` | The homeowner won one | Leave the payout. The owner has not decided who bears the loss (G-COM-005-6) |
| `OTHER` | One was closed without a winner | Ask the commerce lead |
| `UNKNOWN_DISPUTE` | The provider shows a dispute that Fixora was never told about | Look at it at the provider. Wait for its report, then check again. If no report comes, tell the commerce lead |
| `MISSING_DISPUTE` | A dispute Fixora knows is not on the provider's list | Check again later. If it stays, tell the commerce lead |
| `NOT_READ` | The provider did not answer, or its list changed while it was read | Check again |

**No answer appears?** The read was interrupted. Ask again. Use a new `Idempotency-Key` every time: a repeated key reads nothing.

**The latest check decides.** If a later report takes the check away, `allows_payout` on `dispute_check` turns `false`, the payout is refused again and you get an item. Check again.

**A dispute ended normally after a check that said `OPEN`?** Check once more: until then the old answer still refuses the payout.

**The answer stays `OPEN` although the provider shows the dispute as over?** Do not wait. Tell the commerce lead: Fixora does not know that status.

**A payout withheld at the last check** (`PROVIDER_CALL_NOT_SENT`) stays `RELEASE_PENDING`. Nothing was sent. Release, retry and asking the provider are all refused: tell the commerce lead (G-COM-005-9). Its item cannot be closed while the payout is stuck (`PAYOUT_STUCK`).

**Refused with `DISPUTE_RECORDED`, and every item of the payment is closed?** Look in the general list of open items for an `UNMATCHED_DISPUTE` item from before the charge was recorded. The list does not say which payment it belongs to, and the refusal does not name it. Compare its time with the dispute at the provider. While it is open, it holds the payout. If there is none, ask the commerce lead.

The payment still shows `DISPUTED` after a win. That is expected, and it cannot be refunded.

## A payout that was never set up (`PAYOUT_NOT_CREATED`)

Disputed or not, this item says that Fixora charged the homeowner but could not set up the contractor's payout. Look at the difference it shows.

| Difference | What happened | What to do |
| --- | --- | --- |
| Zero | Usually Fixora could not read Stripe's card fee. **It keeps trying by itself, every 5 minutes** | Leave the item open until the payment shows a payout, then close it. If you close it earlier, Fixora opens a new one |
| Not zero | Stripe shows another amount, or the fee is larger than the contractor's share. Fixora does not try again | Tell the commerce lead. Staff decide case by case |
| Zero, and no payout after days | The fee may be exactly as large as the share (then Fixora has stopped trying), or Stripe never shows it | Look at the fee at Stripe and tell the commerce lead |

- **Setting the payout up pays nobody.** A person still releases it, after every check. A dispute, a refund or an open claim still blocks it.
- **A staff member must close the item.** Fixora never does.
- **A payment can have two such items:** the first shows zero, and a later one shows the difference. Close both once the case is decided.
- **Never pay the contractor outside Fixora because of an item that shows zero.** Fixora can still set the payout up, and it could then be paid a second time.

## What never to write in a reason

Never write a card number, bank account number, social security number, security code (the three or four digits on a card), password or key. **Fixora only detects card numbers.** It refuses a reason that holds one and answers `REASON_LOOKS_LIKE_CARD_NUMBER`. It cannot see any of the others, so they would stay in the audit record.

A long reference number is sometimes refused by chance. Write only its last four digits.

## Before this version reaches Staging

1. **Look for open `PROVIDER_FACT_REFUSED` items about a dispute.** The version before this one (pull request #734) used that kind also for a dispute Fixora could not record. Their kind does not change. Treat each as `DISPUTE_NOT_RECORDED` above.
2. **Replace all `fixora-worker` instances together.** An old worker does not know the new kind and refuses `RECONCILIATION_EXCEPTION_CREATED` events that carry it. Afterwards, look for failed deliveries of that event and send them again, as [Redelivering one event to one consumer](event-redelivery.md) describes.

## An item that names no payment (`UNMATCHED_...`)

The provider reported something that Fixora cannot match to a payment (G-COM-004-9). Nothing at Fixora has changed because of it.

| Item kind | What it usually means |
| --- | --- |
| `UNMATCHED_REFUND` | Somebody refunded a customer on the provider's own dashboard |
| `UNMATCHED_DISPUTE` | A bank dispute that names no charge, or a charge Fixora has not recorded |
| `UNMATCHED_CAPTURE`, `UNMATCHED_AUTHORIZATION` | A charge or a card hold that Fixora did not ask for, or one reported without Fixora's own id |
| `UNMATCHED_PAYOUT` | A payout to a contractor that matches none of ours |

1. Look at the provider's dashboard around the time of the item. The item does not say which record it is about. If you cannot find it, ask the commerce lead.
2. **For a dispute, find out which job it belongs to before anybody releases that contractor's payout.** Fixora does not stop a payout for a dispute it cannot match, and it does not warn you yet (a warning is decided for test money, not built).
3. Close the item (`ResolveUnmatchedReconciliationItem`) and write in the reason what you found. Closing it changes no payment and releases no payout. It does count for the two-person rule: if the dispute turns out to belong to a payment, you can neither release nor retry that payout.

If the provider reports something new about the same record later, you get a new item.
