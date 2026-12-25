# G-COM-005-9: a stuck payout stays visible (plan)

**Status:** sections 1 to 4 built. Sections 5 and 6 were preparation. **A1 is built since 2026-12-24** (`G-COM-005-9-repeat-plan.md`); the path "Stripe confirmed" is not. **Question A was answered on 2026-12-24: A1, for test money** (record: pull request #764).
**Register:** G-COM-005-9. **Follows:** OD-W6-08 option A, OD-W6-25 option A (a person resolves every mismatch), ADR-0019.
**Review tier:** HIGH (payments). Test money only. No deployed service composes a payment provider.

## 1. The gap in one example

Staff release a $400 payout. Stripe is too busy, so Fixora gives staff one item and ends the release request. Staff close the item. The payout still says `RELEASE_PENDING`, release, retry, `READ` and `CONFIRM` are all refused, and nothing shows it to anyone again.

## 2. How a payout gets stuck

It is `RELEASE_PENDING` and its last release request ended as `RECONCILIATION`. Read on `main` at 97d36fd01:

| What happened | Item | Where |
| --- | --- | --- |
| The provider was too busy, could not be reached, or refused the request | `PROVIDER_NOT_APPLIED` | `payout-advance.ts` |
| The last check found the payout no longer eligible, so nothing was sent | `PROVIDER_CALL_NOT_SENT` | `payout-advance.ts` |
| The request's id was already used for another request | `PROVIDER_CALL_MISMATCH` | `payout-advance.ts` |
| Two answers disagree | `PROVIDER_ANSWER_CONFLICT` | `payout-advance.ts`, `payout-facts.ts` |
| The answer or report does not fit the payout, for example another amount | `PROVIDER_FACT_REFUSED` | `payout-advance.ts`, `payout-facts.ts`, `payout-reconcile.ts` |

In the last two, the contractor may already have been paid. The other endings (`PROVIDER_OUTCOME_UNKNOWN`, `CONFIRMATION_REQUIRED`, `APPLY_CONFLICT`, `SWEEP_ADVANCE_FAILED`, and `PROVIDER_CALL_NOT_SENT` when a check gave no answer) keep the request open, and `ResolveReconciliationItem` already refuses those items (`INTENT_OPEN`).

## 3. Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| D-1 | **What "stuck" is** | The payout's state and its last request's result, read under that request's lock | A list of item kinds: a new kind would be forgotten |
| D-2 | **Closing the item** | `ResolveReconciliationItem` refuses every item about that last request: `COMMERCE_RECONCILIATION_NOT_APPLICABLE`, reason `PAYOUT_STUCK`. An item about an earlier request closes as before, and the last one does too once the payout has moved | Letting staff close it and trusting them to remember |
| D-3 | **A payout whose item was already closed** | The sweep (`commerce-reconcile-payments`, every 5 minutes) opens a new item, with the kind and the difference of the first one, naming the same request. It is announced like any item. It opens none while one is open | A script run once: it misses any later case |
| D-4 | **What the sweep may do** | It asks the provider nothing and moves nothing | Sending again: that needs a person (question A, section 5) |

No migration, no new item kind, no event change and no new permission. The published API description gains the reason `PAYOUT_STUCK`; the shape does not change.

**Deployment order: none.** An old API still lets staff close the item; the new worker then shows the payout again.

## 4. Acceptance mapped to tests

`payouts.integration.test.ts`, "G-COM-005-9: a stuck payout never disappears": four ways to get stuck, each with the refusal, and each with an item closed earlier that the sweep shows again exactly once; reports that arrive later, which share the one open item whoever opened it; a retry; an item about an earlier release; a payout that has moved; a payout already shown, which is not listed; and several sweeps at once, which show it once.

`proofs.integration.test.ts`, D-11, "a failed payout release": this older proof expected staff to close the item. It now expects the refusal, with the item still open and no audit row of a closing.

**Broken by hand:** ten rules, each caught by a test and restored. Two were missed at first, because the search and the check under the lock cover for each other; the last two tests of the list (not listed, several at once) were added for them.

**Not covered here:** a payout that was never created. Its `PAYOUT_NOT_CREATED` item can still be closed. **Corrected 2026-12-24 (rule E, `G-COM-005-9-fee-read-again-plan.md`):** when only the card fee could not be read, the next read that fails opens a new item. In the other cases nothing shows it once its items are closed (register, item 2).

## 5. The way out: what every answer to question A needs

Question A of the proposed amendment to ADR-0019 (pull request #764) asked when staff may send a payout again that Stripe did not take: within 24 hours by a second person (A1), within 24 hours by the same person (A2), or only after Stripe confirms (A3).

**Answered 2026-12-24 (part-owner, test money only): A1, with a second person.** It covers only "too busy" and "could not be reached". A lost answer stays with a person, and after the window only Stripe's confirmation allows a new sending. The columns A2 and A3 stay as the record of what was compared.

**Already decided on 2026-12-24:** staff may send it again once Stripe confirms that the first one never went out. A1 and A2 add a quicker way inside 24 hours and still fall back to this one afterwards. **So the path of A3 is needed as well.**

| Part | A1 | A2 | A3 |
| --- | --- | --- | --- |
| A named person asks, with a reason, two factors and a recent sign-in; never the payer or a member of the paid company | yes | yes | yes |
| Only a payout whose last result is "not taken", with no unclear attempt and no provider report recorded | yes | yes | yes |
| Every release check runs again, and the two-person rule for disputes holds for both people | yes | yes | yes |
| A record of its own for each new sending: the person, the reason and the request it follows. The ended request stays as it is. **Needs a migration** | yes | yes | yes |
| Amount and payee account come from Fixora's record | yes | yes | yes |
| The item stays open until the payout moves, then closes under the person who acted | yes | yes | yes |
| If the process stops before the send, nothing goes out later by itself | yes | yes | yes |
| The adapter calls a failure "not sent" only when the connection was never made | yes | yes | yes |
| The same request id, and a window checked inside the claim | yes | yes | no |
| The person must not be the one who released | yes | no | not decided |
| Stripe's confirmation is written down, and a new request id is used | after the window | after the window | yes |

**What the build must take from section 3:** the item may be one that the sweep opened again, so it is found by its request, not by the link on the request.

## 6. Order of the build

1. The migration for the new record.
2. The checks and the application of the answer, shared by both paths.
3. The path "Stripe confirmed" (not built; A1 was built without it).
4. The window, the same request id and the second person (A1).

It waits for #749 (merged) and #762.
