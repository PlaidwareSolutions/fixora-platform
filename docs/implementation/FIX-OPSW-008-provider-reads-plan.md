# FIX-OPSW-008: staff check a charge or a wrong hold at the provider, and confirm what it shows (plan)

**Requirement:** `docs/requirements/wave-8/FIX-OPSW-008.md`. It stays IN PROGRESS.
**Review tier:** STANDARD. **Test money only.** No contract, migration or permission change.
**Follows:** `FIX-OPSW-008-refund-buttons-plan.md` (the same two steps for a refund). **Needs first:** #858 (the server part for a hold), the charge read (G-COM-005-12) it stands on, and the refund buttons.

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

## 4. Tests

| Rule | Test |
| --- | --- |
| Which button in which case | `read-offer.test.ts` |
| The buttons per permission and per finding, and the words | `reads.test.tsx` |
| Each request, a refusal of the same person, a read replaced meanwhile, a lost answer with one key, an old sign-in, accessibility | `e2e/specs/provider-reads.spec.ts` |
| The refund buttons on the shared forms, unchanged tests | `refunds.test.tsx`, `e2e/specs/refunds.spec.ts` |

On the join with the corrected #858: 1,100 unit tests of the Operations app and 62 browser tests (`provider-reads`, `refunds`, `payments`) passed. 12 rules were broken by hand, one at a time, and a named unit test failed each time:

- in `read-offer.ts`: the finding that confirms a charge and the one that confirms a hold; the offer beside another open charge request, for a request that was never sent, for the first request instead of the last, for a hold of the asked amount, for an applied request, for a running call, for an open request that already has an answer, and in any state of the payment;
- in `payment-workbench.tsx`: the permission ignored, and the new buttons not counted among the page's actions.

After the first review (#863) and the join with `main` (#859): 1,129 unit tests of the app and 74 browser tests (the three above, `charge-again` and `charge-check`) passed. The browser stub now answers first and shows the read later, as the server does. 9 more rules were broken by hand and a named unit test failed each time: the older read stays confirmable, the waiting is not said, the page waits for ever, "charge the card again" beside a charge that was made, a missing permission ignored, and four counts of the actions an account may lack. With the note that a read was asked for taken away, 9 browser tests failed.

## 5. Not here

- A charge whose hold is gone has no ending yet (G-COM-005-14): the page says to tell the commerce lead.
- A screen against the real server. Rule R-1: stubs only.
