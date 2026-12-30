# FIX-OPSW-008: staff check a charge or a wrong hold at the provider, and confirm what it shows (plan)

**Requirement:** `docs/requirements/wave-8/FIX-OPSW-008.md`. It stays IN PROGRESS.
**Review tier:** HIGH since the refund buttons are part of the same pull request (they refund money). **Test money only.** No contract, migration or permission change.
**Follows:** `FIX-OPSW-008-refund-buttons-plan.md` (the same two steps for a refund). **Needs first:** #858 (the server part for a hold) and the refund and charge steps it stands on (#821, #836, #888). The refund buttons have no pull request of their own: they are in this one.

## 1. Two examples

- Ana's $300 charge reads "declined", but Stripe did take the money. Until somebody records it, the company cannot be paid.
- Fixora asked to hold $300 on Ben's card and Stripe held $280. Fixora never uses that hold. Staff cancel it at Stripe; then somebody must tell Fixora, or Ben can never enter a card again.

The server can settle both. The payment's page had no button for either.

## 2. What the page offers

The server decides; the fields only say what to show. Both buttons need `payment.reconcile`, two sign-in steps, a sign-in from the last 15 minutes and a reason.

| Case | Check with the provider | Confirm |
| --- | --- | --- |
| A charge; the payment is `CAPTURE_PENDING` | The last charge request that was sent is closed without a result, and no other one is open | The latest read shows it as made (`SUCCEEDED`) |
| A hold; the payment is `AUTHORIZATION_PENDING` | The request is closed without a result, and its own answer is not a hold of exactly the amount asked | The latest read shows that the hold is gone (`DECLINED`) |

A request that is still open keeps the one question it had ("Ask the provider what happened"). The page now also shows what a read found there, and offers the same confirmation.

## 3. Decisions

| # | Decision | Reason |
| --- | --- | --- |
| P-1 | One pair of forms, `CheckAtProviderForm` and `ConfirmReadForm`, for a refund, a charge and a hold | What is sent, and what is said before the click, exists once. The refund buttons only give their words |
| P-2 | The offer is one pure function, `readOffer`, tested as a table | Easy to read against the server's `providerReadStanding` |
| P-3 | `DECLINED` has its own words for a charge ("not charged, tell the commerce lead") and for a hold ("gone") | The server uses one word for two meanings |
| P-4 | A read that settles nothing says that it is no proof | Somebody could take "not shown" for "not charged" |
| P-5 | The second-person rule is said in the statement, before the click, for all three cases | Until now it was only seen as a refusal |
| P-6 | Whether this person may confirm is the server's answer, shown in words | The page cannot know all of it (D-9) |
| P-7 | The page says that it does not cancel a hold | Staff do that at the provider first |
| P-8 | "Already settled" now reads "or it cannot be settled here", and tells who to ask | The server gives the same code (`RESOLVED`) when a request got two holds |
| P-9 | After "Check with the provider" the page says that the result is not known yet and to press Refresh. Until another read is there, the older one is named as older and cannot be confirmed. Shared, so a refund has it too | The server reads the provider after it answers (review of #863, F1). No repeated reading: OD-W8-20 A allows no polling interval on these screens |
| P-10 | "Charge the card again" is hidden while a read shows the charge as made | The server refuses it then (`CONFIRMATION_WAITING`) |
| P-11 | Every question to the provider about a payment, and every confirmation, says before the click that the payer and people of the paid company cannot do it | The server refuses them both steps since the review of #888 |
| P-12 | Before a charge is confirmed, the page says that nobody can record one that was sent with different Fixora fees; the refusal (`FEES_DIFFER`) says why and whom to tell | The page cannot see the fee of each try, so it cannot hide the button (G-COM-005-21). Changed 2026-12-29: the page says that the fee the provider shows is recorded, and that the server refuses when none fits. Changed 2026-12-30: a second staff member then confirms the charge on the panel for reported charges; the page says that no payout follows |
| P-13 | Asking about a request that is still open says what the server then does. Not taken by the provider: a raise, a charge or a refund is **sent again**, so the button is called "Send again what the provider did not take" and names the money. Lost answer: a question only. Answered or taken and not finished: nobody is asked. A first hold is never sent again (no card details are kept) | The page said "nothing is sent again. This moves no money" for all of them, also before this pull request. The server's `READ` runs the request once more (`advanceInContext`, `claimPaymentCall`) |
| P-14 | An open request that is asked about again follows P-9 too: the older read is named as older and cannot be confirmed | Until now only a closed request did |
| P-15 | A wrong hold that was reported as charged (`CHARGE_REPORTED`) is refused in words: look at the charge and tell the commerce lead. A report that disagrees (`REPORT_DISAGREES`) says to ask again first, as the server and the runbook do | Asking again helps with the second, never with the first (G-COM-005-15) |
| P-16 | "Send again what the provider did not take" says that the provider treats it as the same request for 24 hours only, that Fixora does not stop a later one, and to look at the provider first when the first try is older | The page said "it is not carried out twice". That holds inside those 24 hours only, and the server has no limit here (G-COM-005-25, before live keys). **Changed 2026-12-28:** the server stops after 23 hours, and the page says so |
| P-17 | Added 2026-12-28 (G-COM-005-14): a read that shows the hold of a charge as cancelled can be confirmed. That ends the payment; "charge the card again" is not offered beside it | "Tell the commerce lead": a person can now end it |

## 4. Tests

| Rule | Test |
| --- | --- |
| Which button in which case | `read-offer.test.ts` |
| What asking about an open request does (P-13) | `ask-words.test.ts` |
| The buttons per permission and per finding, and the words | `reads.test.tsx` |
| Each request, a refusal of the same person, a read replaced meanwhile, a lost answer with one key, an old sign-in, accessibility | `e2e/specs/provider-reads.spec.ts` |
| The refund buttons on the shared forms, unchanged tests | `refunds.test.tsx`, `e2e/specs/refunds.spec.ts` |

On the join with the corrected #858: 1,100 unit tests of the Operations app and 62 browser tests (`provider-reads`, `refunds`, `payments`) passed. 12 rules were broken by hand, one at a time, and a named unit test failed each time:

- in `read-offer.ts`: the finding that confirms a charge and the one that confirms a hold; the offer beside another open charge request, for a request that was never sent, for the first request instead of the last, for a hold of the asked amount, for an applied request, for a running call, for an open request that already has an answer, and in any state of the payment;
- in `payment-workbench.tsx`: the permission ignored, and the new buttons not counted among the page's actions.

After the first review (#863) and the join with `main` (#859): 1,129 unit tests of the app and 74 browser tests (the three above, `charge-again` and `charge-check`) passed. The browser stub now answers first and shows the read later, as the server does. 9 more rules were broken by hand and a named unit test failed each time: the older read stays confirmable, the waiting is not said, the page waits for ever, "charge the card again" beside a charge that was made, a missing permission ignored, and four counts of the actions an account may lack. With the note that a read was asked for taken away, 9 browser tests failed.

**Joined with the newer server parts (2026-12-25, later):** #858 with the corrected #888 (`c2e482e06`), #877, #883, #862 and `main`, and the last version of the refund buttons, whose own copy of P-9 is replaced by the shared forms and whose two tests of an older read are kept. One rule is new: "send again" is also offered for a refund the provider did not take (B-9 of the refund buttons' plan). Three rules broken by hand, each caught by a named unit test: that offer, its words, and an older read that stays confirmable. The words of P-11 and P-12 are held by browser tests that failed before they were written. 88 browser tests passed (the five files above).

**After the independent review (2026-12-25).** P-13 to P-15 are new, and B-10 of the refund buttons' plan. The words "the customer can enter a card again" now also name a job the company no longer has. A refund reported as paid that has no "Check with the provider" button is sent to the commerce lead. Each was first a failing test, but for the words of the hold's confirmation, whose browser test came with the change. 319 unit tests of the payment screens and 92 browser tests (the five files above) passed. Broken by hand, each caught: not taken read as a question, a first hold said to be sent again, a request on its way said to move nothing, the refund itself and one given up listed, and in the browser the list missing at "send again", the open request not marked as asked, and the statement not used.

## 5. Not here

- A screen against the real server. Rule R-1: stubs only.

**After the second review (2026-12-25).** P-16 corrects one sentence; its unit test failed first. The warning about other refunds at "Send again" of a refund that is still open was held by no test; `e2e/specs/refunds.spec.ts` now has one, and it fails when the warning is taken away.
