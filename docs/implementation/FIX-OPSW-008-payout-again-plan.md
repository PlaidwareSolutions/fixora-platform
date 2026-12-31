# FIX-OPSW-008: the staff buttons for a payout that got stuck (plan)

**Status:** step 1 of section 6 ("send the same again") is built; step 2 ("start a new request") was built later, in `FIX-OPSW-008-plan.md` section 4d (G-OPSW-008-7). **Review tier:** HIGH (payout screen, one published read). **Test money only.**
**Follows:** `FIX-OPSW-008-plan.md` (the screens, D-1 to D-15) and G-COM-005-9 (the two commands).
**Needs first:** #757 (the payment screens), #814 ("send again"), #824 (the dispute warning) and #811 ("start again"), in the order in which they reach `main`.

## 1. Example

Ana sends a contractor $400. Two things can go wrong, and each has its own way out.

| What happened | Way out | Who | Command |
| --- | --- | --- | --- |
| Stripe was too busy, so nobody knows whether the first request arrived | Send the **same** request again, within 23 hours. Stripe recognises it and does not pay twice | Ben, not Ana | `RepeatPayoutRelease` (#814) |
| Stripe clearly refused, and the cause is now fixed. Or Fixora stopped the request before it was sent | Start a **new** request | Ana or Ben, unless they closed a conflict of the payout or a dispute item of the payment | `StartPayoutAgain` (#811) |

Today the payout page says "nothing on this page moves this payout, tell the commerce lead" in both cases.

## 2. A gap in what the page can read

The two cases look the same in `getPayoutAsStaff`. Both are `RELEASE_PENDING` with a last request that ended as `RECONCILIATION`, and both "too busy" and "refused" are shown as `NOT_APPLIED`. The page also cannot say who released the payout, so it cannot tell Ana beforehand that it must be somebody else.

| Option | Meaning |
| --- | --- |
| **A (recommended)** | The staff read says which way out exists: `way_out` is `SEND_SAME_AGAIN`, `START_NEW` or null. Each request also carries `asked_by_user_id`, as a payment's requests already do. The server works both out from the rules its commands use |
| B | The page shows both buttons and lets the server refuse the wrong one. Staff would have to guess, on a screen that sends money |

**The lead chose A on 2026-12-25,** with these conditions:

- **One rule, not a copy.** `way_out` comes from the same function that each command asks, so the page cannot promise what the server refuses. A test compares the two over every state.
- **Only a hint.** It speaks about the payout, not about the person reading it. The command checks everything again.
- **Null also when the general retry guard would refuse** (#837, now on `main`).
- **`asked_by_user_id` only for people who may already read it,** as a payment's requests show it. Without it, the page says "somebody else must do this" and names nobody.
- The contract, the Commerce amendment and the generated client change in the same pull request.

It adds two fields to one staff answer. There is no migration, permission or new route.

## 3. Decisions

| # | Decision | Reason |
| --- | --- | --- |
| A-1 | One button at most, from `way_out`, and only with `payout.release` | Staff never choose between "same" and "new" |
| A-2 | "Send the same payout again" says it needs a second person, and shows the 23 hours in words, not as a countdown | The server decides on its own clock; a countdown here could be wrong |
| A-3 | The person who released it keeps the button. A sentence says that another person has to press it; if they press, the server's refusal is shown in plain words (corrected by the lead on 2026-12-25; the first plan hid the button) | The screen applies no second-person rule of its own (D-9, acceptance box 2) |
| A-4 | "Start a new payout request" asks what was fixed, in the reason | The contract asks for it |
| A-5 | Both confirmations state the amount and the company, that sent money cannot be taken back, and the fresh sign-in. "Same" adds that the provider recognises the request. "New" adds that this is a new request, and that the server refuses while an earlier one may have moved money | D-3 of the first plan |
| A-6 | Both confirmations begin with the unmatched-dispute warning of #824, and the page shows its notice wherever one of the buttons is offered. Since 2026-12-30 the server refuses both meanwhile (G-COM-005-7, option C) | The decision covers every way to send a payout |
| A-7 | A new request is kept in the tab like a release (D-15): same key, version and reason, removed when it is answered. The person who started it can ask again after a reload | Only a repeat of the same key moves a request that the safety checks held |
| A-8 | "Send the same again" is **not** kept across a reload. A repeated press on the open page uses the same key. After a reload a second press is a new command, which the server refuses while the first is on its way (`REPEAT_NOT_APPLICABLE`) | The payout's version does not move, so a kept entry could not tell when it is settled, and the request id is the same either way |

## 4. Refusals in plain words

The words for `REPEAT_NOT_APPLICABLE`, `REPEAT_WINDOW_OVER` and `PROVIDER_REPORTED` come with #814, and `EARLIER_ANSWER_IN_CONFLICT` and `SECOND_PERSON_NEEDED` exist. New here:

- **`EARLIER_REQUEST_UNDECIDED`:** "An earlier request may still have moved money". A person must look it up at the provider first. Nothing was sent.
- **`COMMERCE_PAYOUT_NOT_ELIGIBLE`:** as for a release, each condition in words.

`refusals.test.ts` reads Commerce's own lists, so a code without words fails there.

## 5. Tests

| Rule | Test |
| --- | --- |
| `way_out` agrees with what each command accepts, over every payout state and every end of a request; null when both refuse | Commerce integration: each case is read, then both commands are tried by a person whom no second-person rule stops |
| The buttons per state, permission and person; the texts | `payments.test.tsx`, `offer.test.ts` |
| Ana reads that it must be someone else, and is refused in words when she presses; Ben sends it; one request each time | `payments.spec.ts`, two people on the stand-in server |
| Each refusal in words, with what was typed kept | `payments.spec.ts` |
| Lost answer and double press, reload, sign-in needed, offline, version conflict, two tabs | `payments.spec.ts` |
| The dispute warning in both confirmations; keyboard, axe, 320 pixels | `payments.spec.ts`, `baseline.spec.ts` |

Hand breaks: the wrong button for each case; `way_out` worked out without one of the shared checks; the button hidden from the person who released it; the warning left out of one confirmation; a new key for a pending new request; the version sent plus one.

## 6. Order

1. With #814 on `main`: the read of section 2 for `SEND_SAME_AGAIN`, and its button.
2. With #811 on `main`: `START_NEW`, its button and its words. Built later (`FIX-OPSW-008-plan.md`, section 4d; G-OPSW-008-7) as the value `START_NEW` of a new field, `stuck_step`; `way_out` stays null for such a payout.

**As built, step 1:**

- `mayRepeat` in `payout-repeat.ts` is the one rule for the command and for `way_out`.
- `way_out` leaves out the release checks (amount, disputes, claims, risk, the rule). The page can therefore offer the button and the command still refuse, with each condition in words. The integration tests compare the two in every case, those of #811, #823 and #853 too, and allow only this difference and the second-person rule.
- The question about earlier requests is `earlierRequestsRefuse` (#811), asked in one place, inside `repeatRefusal`: for the person who released, and for the person who sends again once that person is known (#823). The command, `way_out` and the claim before the send all go through it, so the page offers exactly what the command accepts, and a repeat that could not go out is refused at once and not recorded.
- `START_NEW` is not a value of `way_out`: a published list of values must not grow.
- The payout's version does not move, so the page's key for "send the same" belongs to the time when the request last ended.

## 7. Not covered

- A payout after the 23 hours, or after a second try that was unclear, refused or declined: no command exists.
- A payout that was never set up (question E of G-COM-005-9).
- Messages to the contractor.
