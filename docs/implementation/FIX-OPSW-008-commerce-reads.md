# FIX-OPSW-008: the Commerce reads the workbench needs

**Requirement:** `docs/requirements/wave-8/FIX-OPSW-008.md`. It stays IN PROGRESS; the screens follow in their own pull request, whose plan is `FIX-OPSW-008-plan.md`.
**Tier:** HIGH (protected payment data).
**Closes on merge:** gaps S-1, S-2 and S-3 of that plan (G-OPSW-008-1, G-OPSW-008-2 and G-OPSW-008-3).

## Decisions

| # | Decision | Reason |
| --- | --- | --- |
| R-1 | `listReconciliationItems` answers open items only, oldest first, at most 50, with `truncated`. `status` is required and any other value, a repeated value or another parameter is refused | A list that silently answers something else hides work. The index on status and time exists |
| R-2 | `payment_id` and `payout_id` may both be null, and `kind` is an open code | Agreed with the builder of G-COM-004-9, whose items name no payment |
| R-3 | `payouts` on the staff payment view, at most 50, with `payouts_truncated` | The database allows one payout per payee share, so the bound is a guard |
| R-4 | `provider_answer` is always present and has seven statuses | One "not known" value would hide the difference between a request nobody sent, one running now, one refused and one lost |
| R-5 | The answer is read from the recorded call (ADR-0019). Nothing is asked of the provider and nothing is written | A read must not move money or change a record |
| R-6 | An answer recorded for another operation or amount is shown as `UNKNOWN` | It is not the answer to this request |
| R-7 | `amount` is given only with `CONFIRMED` | A declined request moved nothing |
| R-8 | Same key, session rules and refusals as `getPaymentAsStaff` | No new authority |

## Limits

- `CONFIRMED` on a payout release means that the provider took the payout, not that it arrived. The payout's state says that.
- The view reads the recorded answer of each request one after another. The number of requests of one payment has no bound today, as before this change.
- When more than 50 items are open, the newest are not listed until older ones are closed. `truncated` says so.
