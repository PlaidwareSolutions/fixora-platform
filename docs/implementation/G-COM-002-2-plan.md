# G-COM-002-2: entering a card again when the provider did not take the hold (plan)

**Status:** built. **Register:** G-COM-002-2. **Decision:** question I, 2026-12-24 (`docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`).
**Review tier:** HIGH (payments). Test money only. No deployed service composes a payment provider.

## 1. The gap in one example

A homeowner enters a card for a $300 repair and Stripe is down for a minute. The payment stays `AUTHORIZATION_PENDING`. Fixora does not keep the card, so it cannot send the request again, and a waiting payment blocks a new one. That homeowner can never pay for the job.

## 2. Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| D-1 | **What happens** | The payment ends (`AUTH_FAILED`) and the homeowner starts a new one. The arrow exists; the operation `endUntakenAuthorization` is new | Sending again under the same id: it allows only the identical request, card included, and the card is gone |
| D-2 | **When** | Only on Fixora's own call record, read under the request's lock: not taken, or never claimed | Reading the provider: finding nothing there is not proof (ADR-0019 PC-5) |
| D-3 | **Never sent** | Only the sweep decides it, ten minutes after the request. The sweep closes the request in the same transaction, and a claim checks that the request is open. Whichever takes the lock first wins | Deciding it at once: the first attempt could still be on its way |
| D-4 | **When not** | A call record in any other state, a provider report about the request, or an item of another kind. A person looks first | Weighing the reports by rule |
| D-5 | **What a person sees** | One item, as before. The payment ends without waiting for it | No item: Fixora could be wrong, and a hold could sit on the card |
| D-6 | **A late report of the first hold** | One `PROVIDER_ANSWER_CONFLICT` item. Later reports are kept with it. No hold is recorded, so nothing can be charged | Adding the hold to the ended payment |
| D-7 | **Trust & Risk** | No event: `PAYMENT_AUTHORIZATION_FAILED` counts against the homeowner | Publishing it with a reason |
| D-9 | **How many tries** | After two holds of one booking that Stripe did not take (`PROVIDER_UNAVAILABLE`), a new card entry and a new hold wait until staff closed the items of all of them. A refusal, a declined card and a request never sent do not count. The homeowner sees the existing text: "Payment cannot be taken in this app now. Nothing was charged. Fixora support can help." | No limit: each wrong "not taken" could add a hold |
| D-8 | **What counts as Stripe's answer** | Only one with Stripe's request id and error type, or a `429` `lock_timeout`, which Stripe sends without a request id; "no route" only when the connect failed (ADR-0021, amendment 2026-12-24) | The status alone: a proxy can answer `403` or `429` too. Every other answer without a request id stays unclear, also another `429` |

No migration, no published contract change, no new item kind, no new homeowner wording. The payment page already says that the card was not authorized, that nothing was charged and that they can try again.

**D-8 changes every Stripe call,** also charges, refunds and payouts: a few answers become unclear and go to a person. None becomes less strict.

## 3. Acceptance mapped to tests

| Rule | Test |
| --- | --- |
| Ends the payment, one item, one audit row, no fraud event | `untaken-hold.integration.test.ts`, "the provider %s: the payment ends..." |
| Card again; a late report gives one item; only the second hold is charged | "the homeowner enters a card again right away..." |
| A late report after the item was closed | "a report after a person closed the item still reaches a person" |
| Two holds, then staff look | "at most two holds that may sit on the card, then staff look" (five tests) |
| Unclear answer, earlier report, item of another kind | "an unclear answer stays with a person...", "a report that came before the answer...", "a request that already has an item about something unclear..." |
| Never sent, both orders of the race | "never sent, the race: a send that starts at the same moment...", "a request that was never sent: the sweep ends the payment..." |
| A second attempt already on its way | "an overlapping attempt that claimed the request again..." |
| Stripe's own answer, and both network errors | `platform/payments-stripe/src/adapter.test.ts`, "only an answer from Stripe itself counts..." and the failure table |

The two network errors are tested with the errors Node reports, not with a real broken connection.

## 4. Why this need not wait for the block of G-COM-002-14

G-COM-002-14 is a second hold sent while the first request has not answered for itself, for example after an early "declined" report. That path is on `main` with or without this change, and its block is a pull request of its own. **This change adds no such path:** it ends a payment only when Stripe's own answer to the latest attempt says "not taken" or "refused", or when no call was ever claimed and the closed request stops any later one. A call in flight, an unclear answer or any report leaves the payment waiting. What remains is Fixora being wrong about "not taken", which the part-owner accepted, and D-9 limits it to two holds. It uses the count of attempts that #785 adds.

The block must let a new hold through while the first one's `PROVIDER_NOT_APPLIED` or `PROVIDER_CALL_NOT_SENT` item is open, or it would undo question I. `untaken-hold.integration.test.ts` shows it if it does not.

## 5. Limits

- **Two holds are possible** if Fixora is wrong. The first one ends when the bank drops it, about 7 days. Fixora does not release it.
- **More than two are possible, but only after staff looked (D-9).** Without this limit it was one more hold for each further try. Closing the items says "I looked at the provider"; nothing checks it. The part-owner accepted two holds; the limit is the recommended option, taken under their standing instruction of 2026-12-24, not a separate answer. Test money only.
- **The page of the ended payment still says "You can try again with a card".** The refusal comes only when the homeowner tries.
- **OD-RISK-011-01 stays open:** how many failed tries count as a fraud signal is a different question.
- **A hold that two overlapping steps sent twice, both "not taken",** ends its payment here. The block of G-COM-002-14 is stricter: there the next card entry waits until staff close the item, because the second answer says nothing about the first attempt. Its rule holds once both are on `main`. Rare.
- **A report that came before the answer** leaves the payment stuck with a person, as today.
- **A never-sent request that a staff member looks at in its first ten minutes** gets an item then, and the sweep no longer reaches it. It stays with a person.
- **Payments already stuck** before this change are not repaired.
- **Each new try during an outage** opens an item of its own.
- **Nothing was run against Stripe.** Someone with access to Stripe's own dashboard could still charge the first hold there.
