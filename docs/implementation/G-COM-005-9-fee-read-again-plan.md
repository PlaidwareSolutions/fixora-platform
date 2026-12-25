# G-COM-005-9, rule E: a payout whose card fee could not be read is set up later (plan)

**Requirement:** FIX-COM-002 (stays IN PROGRESS). **Tier:** HIGH (payments). Test money only.
**Rule:** E in the decision record of pull request #764 (`owner-decision-2026-12-24-payment-testing-rules.md`): the recommended option, taken by the lead under a part-owner's standing instruction. It is not a separate answer of a part-owner, and it is looked at again before real money.
**Nothing runs yet:** no deployed service composes a payment provider.

## 1. The gap in one example

A homeowner's $400 is charged, and Stripe's card fee cannot be read for 24 hours. A person gets a `PAYOUT_NOT_CREATED` item. From then on Fixora never reads that fee again, so the contractor's payout is never set up.

## 2. What changes

The item opens after 24 hours as before. **Fixora now keeps reading, and sets the payout up once Stripe's record shows the captured amount and a fee.** Nobody is paid by it: the payout starts as `NOT_ELIGIBLE`, and a person releases it after every check.

## 3. Decisions

| # | Question | Decision | Rejected |
| --- | --- | --- | --- |
| E-1 | **How often** | In every run of the job that already does this (`commerce.reconcile-provider-facts`, every 5 minutes): first the captures without an item, then these, at most 100 each (the existing batch) and within the run's existing time limit | A new interval: no approved value exists. A stored "next check" time: needs a migration |
| E-2 | **A fee that stays unreadable must not hold up others** | The second pass walks the captures by id from where this process stopped, as the payout evaluation does (P9-D5). The position is in memory; a restart begins again and changes nothing | Oldest first: the same 100 captures would be read for ever and no other |
| E-3 | **For how long** | Until the fee is read, or the record shows another amount. There is no end date: an end would bring the gap back | Stopping after a period nobody approved |
| E-4 | **Which items** | Only those of an unreadable fee. An item that shows a difference (another amount) stops the reading for good, as today. So does a recorded fee (as large as the share or larger: staff decide, 2026-12-02) | Reading a different amount again: the rule leaves it with a person |
| E-5 | **A later read shows another amount, or a fee as large as the share** | A new item that shows the difference, then no more reading. An item cannot be changed, so staff close both. **An item without a difference is not opened beside an open one** (review of #794): a fee exactly as large as the share is recorded, and the open item stays | Leaving only the first item, which shows no difference |
| E-6 | **It is a read** | The bound read of the recorded capture that already exists. No call record, no operation id and no money call, so nothing can happen twice at the provider. It runs outside any transaction | |
| E-7 | **Two sweeps at once** | The transaction locks the payment first (the order of G-COM-005-3), then looks again: a recorded fee or an item with a difference ends it. One fee and one payout. A read that failed cannot open an item for a payout another sweep has just set up | Relying on the version conflict: the loser counted as a failure and could open a false item |
| E-8 | **A dispute, refund or open claim in between** | The payout is still set up, as it is today when the fee is read at once. It stays `NOT_ELIGIBLE`: evaluation and release check disputes, refunds and claims themselves | Holding the set-up back: a second place for the same rules |
| E-9 | **Staff close the item while the fee is still unreadable** | The reading goes on. If the next read fails too, a new item opens, so the payout never drops out of sight. If it succeeds, the payout is set up | Refusing the close: it changes `ResolveReconciliationItem` and its published reasons, which #778 is changing |
| E-10 | **After the payout is set up** | The item stays open until a staff member closes it. The database requires a named person, and OD-W6-25 A says the same | Closing it in the name of the job |
| E-11 | **What staff see meanwhile** | One open item for the payment. Once the payout is set up, the payment has a payout and the audit has `payout.create` | |

**No migration, new permission, item kind, event version or published contract change.**

**Not here: a payout evaluation that keeps failing.** By the lead's ruling of 2026-12-24 it must open an alert. That is FIX-COM-004, box 5, and is built separately after #772. This change does not touch `EvaluatePayouts`: a failure there is still counted as `evaluation_failed`, also for a payout set up by rule E, and an open `PAYOUT_NOT_CREATED` item does not stand in for that alert.

**A read, or the set-up itself, that keeps failing** is covered here: it is handled like an unreadable fee, so an open item always shows it.

**Limits**

- Staff who close such an item too early get a new one within minutes. The runbook says to leave it open.
- **Nobody may pay the contractor outside Fixora for such an item:** Fixora can still set the payout up later. The runbook says so.
- A fee that is never readable is read every 5 minutes for good (one read for each capture and run, at most 100 a run). The contractor stays unpaid and no staff command settles it (register, G-COM-005-9, blocks live keys).
- A record in another currency also shows no difference, so the reading goes on under the one open item. No test covers it: USD is the only currency.

## 4. Acceptance mapped to tests

All in `payout-creation.integration.test.ts`, "G-COM-005-9, rule E".

| Behaviour | Test |
| --- | --- |
| Handed over, read again, set up once; nothing is sent; a staff member closes the item | "after a person got the item ..." |
| Still unreadable, or the read fails: the one open item stays | "a fee that stays unreadable ..." |
| Closed too early: opened again; closed and then readable: set up | "an item closed too early ..." |
| Another amount later: an item with the difference, then never read again | "a later read that shows another amount ..." |
| A fee as large as the share later: the fee recorded, one open item, no payout | "a later fee as large as the share ..." |
| Two sweeps at once; one of them failing; one seeing another amount | "two sweeps at once ..." and "a read that failed or differed ..." |
| More unreadable captures than one batch; new captures first; the stop signal | "captures that stay unreadable ..." |
| A dispute, refund or open claim in between: set up, not eligible | "a dispute, a refund or an open claim ..." |

## 5. Broken by hand

Fifteen rules, one at a time, each caught by `payout-creation.integration.test.ts` and restored: no lock on the payment; the difference, the recorded fee and the open item each ignored under the lock; a closed item never opened again; the walk not advanced, never starting over, and starting over after a stop; the second pass dropped, and not handing over; the list reading differing amounts, ignoring its position, and listing open items only; a fee as large as the share; an item without a difference opened beside an open one. The start after a stop was missed at first, so the test of the walk now covers it.

## 6. Changed tests

- "a fee the provider does not show yet ..." no longer expects that a payment with an item is never read again.
- `dispute-facts` and `report-races`: the captures earlier tests left behind are now settled with an item that shows a difference (`settleOpenCaptures`), because an unreadable one is read again.
- `dispute-facts`, "a dispute racing the creation of the payout": the payout is now always set up. Before, the losing side could leave a `PAYOUT_NOT_CREATED` item although nothing was wrong with the fee.
