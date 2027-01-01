# G-HO-009-1 - Phase 1 plan: cancelling a visit is free until the technician is on the way

**Work item:** answer 5 of the owner record of 2026-12-26 ("Is cancelling free until the technician is on the way?": yes, and the payment is on hold until then; no fee was named for later). The record is `owner-decision-2026-12-26-six-answers.md`, on branch `req/operations-incident-cases` until it merges. It answers a part of OD-W4-10 and OD-W6-06. Not a catalog requirement.
**Branch:** `req/free-cancel-until-en-route`, from `origin/main` at `4768fcf9f`.

> **Later (2026-12-28, G-FUL-002-1).** The whole request can no longer be cancelled from "on the way" on, and the page of a request offers "Cancel this request" until then, with a technician or without one. The text below describes 2026-12-26.
>
> **Later (2026-12-29).** With a visit that can be cancelled too, one "Cancel" asks which of the two (D-9 of the G-FUL-002-1 plan; recommended option taken under the part-owner's standing instruction, 2026-12-29; layout only).

## The question

Can a homeowner today cancel free until the technician is on the way, and what happens from "on the way" on?

**Yes for the visit, and the server holds the line. Not for the whole job: no screen ends it.**

## What happens today

| Moment | Cancel the visit | Cancel the whole request |
| --- | --- | --- |
| Before "on the way" | Allowed. The visit is `CANCELLED`, the reason is recorded, nothing is charged. The request and the assignment stay. An active technician can set another time; a suspended or removed one cannot (FIX-FUL-008), and then a person at Fixora takes the job over | The API allows it and ends the assignment too. No screen offers it |
| "On the way" and "arrived" | Refused by the state table (409). The app shows no button | **The API still allows it**, and the visit itself stays "on the way" or "arrived" |
| Work completed | Refused | The API still allows it. The homeowner can still pay for the completed work (`payment-after-completion.integration.test.ts`) |

Free is a fact and not only a promise: no fee exists in any policy, Commerce reads no cancellation message (`domains/commerce/manifest.yaml:117`), and cancelling a visit moves no money.

**A hold can already exist before "on the way".** The technician may confirm the scope and its price while the visit is still `SCHEDULED` or `CONFIRMED` (`ConfirmScope`), and Commerce then allows the card to be held (`approvedPriceFrom`, `domains/commerce/src/application/commands/runtime.ts`). Usually the scope is confirmed on site and the hold comes later. **Nothing releases such a hold when the visit or the job is cancelled**: that is step 3 of G-COM-004-1, pull requests #910 and #912, which are paused. A hold is not a charge, but the money stays blocked on the card until the hold is released or runs out at the provider.

## Gap list

| # | Gap | Where | This change |
| --- | --- | --- | --- |
| 1 | The cancel form does not say that cancelling is free, until when, or that it cancels the visit only | `apps/homeowner/src/components/tracking/tracking-views.tsx:302` | **Built** |
| 2 | From "on the way" on, the button disappears without a word | `tracking-views.tsx:172` and `:211` | **Built**: one sentence |
| 3 | No test proves that a cancelled visit leaves Commerce untouched and the job with its technician | `apps/api/src/fulfillment-visit-read.integration.test.ts` | **Built** |
| 4 | A homeowner cannot end the whole job in the app | `apps/homeowner/src/lib/tracking/source-scan.test.ts:96` forbids it while OD-W4-10 is open | Not built, see below |
| 5 | The API cancels the whole request after the technician set out, and after the work | `domains/marketplace-fulfillment/src/domain/state-machines/transitions.ts:82` (no visit state is read); `request-commands.ts:469` skips such a visit | Not changed here. It gets its own pull request (branch `req/request-cancel-after-setting-out`), which refuses it from "on the way" on |
| 6 | Nothing frees a card hold when a job is cancelled | the paused step 3 of G-COM-004-1, pull requests #910 and #912 | Theirs. Not built again |
| 7 | No fee, no-show rule or refund rule after that point | OD-W4-10, OD-W6-06, OD-FUL-008-01 | Open, an owner's with counsel |

## Why gap 4 waits

A button that ends the whole job must be offered only until the technician is on the way. The server does not say so today: its rule for the request reads no visit (gap 5), and the read of a request lists no allowed cancellation. So it needs an API change, a decision on gap 5, and a hold that is freed when a job ends (gap 6). That is one change of its own after #912.

## Design

- Two sentences in `lib/tracking/cancel-words.ts`. The cancel form: "You can cancel until your technician is on the way, and you are not charged for it. This cancels the visit only: your request stays open." Under way: "This visit can no longer be cancelled here."
- No amount, no fee "later" and no hint of one: none is decided.
- The rule that this screen writes no money word stays. The scan and the browser test allow this one sentence, word for word, and nothing else.
- No server rule, contract, migration or permission changes.

## Tests

The sentence stands in the form before the buttons, and in no other state; the under-way sentence stands only on "on the way" and "arrived"; the scan still fails on any other money word; through the real API a homeowner cancels a confirmed visit, no Commerce table gains a row, the request stays scheduled with its technician, and a visit under way refuses with nothing written; the browser test of the screen, with the accessibility check.

## Open (registered in the wave 4 and wave 6 registers)

What a cancellation costs from "on the way" on, who may cancel then, and whether the API should refuse the whole-request cancellation at that point (gap 5). Until an owner decides, today's behaviour stays, without a fee.
