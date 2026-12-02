# FIX-HO-022 Implementation Plan: the price of a scope change on the homeowner's change page

**Requirement:** `docs/requirements/wave-6/FIX-HO-022.md` (row added 2026-12-02 by the owner's decision on gap G-P2a-2, `docs/01-business/founder-decisions/owner-decision-2026-12-02-g-p2a-2-change-price.md`).
**Review tier:** STANDARD. A presentation change in one client: no route, operation, permission, event, migration or server code. The values shown are already served, to the reader the server already serves them to.
**Decisions that bind (not reopened):** OD-SVC-006-03 option C (the server sends a price to the request's creator only); OD-W6-04 option A (a price is one or two lines and their exact total; no fee, tax, minimum or default); ADR-0018 (money on the wire and its formatting, M-6, M-14, M-16); FIX-HO-013 D-17 (one money module in the homeowner app; nothing computes an amount); FIX-HO-012 D-2, D-8 and review note-7 (the server states which answers it accepts; one send per intent; the confirm state); OD-W5-03 (counsel confirms the approval wording; the text is marked "not for release"); OD-W5-04 option A as amended for Wave 6 by founder round 18 (it bound the Wave 5 screens).

## 1. What exists (verified against `main`, 2026-12-02)

| # | Fact | Where |
|---|---|---|
| F1 | `CustomerApprovalStatusResponse.pending` requires `base_price`, `proposed_price` and `price_change`; each is null for a version recorded without a price and for every household reader but the request's creator; `price_change` is the proposed total minus the base total, null unless both versions are priced | `contracts/api/openapi.yaml` |
| F2 | The change page reads that body through an allowlist that copies no money field, and its lane is scanned for any money word, field or formatter | `apps/homeowner/src/lib/service-work/read.ts`, `source-scan.test.ts` |
| F3 | The payment lane owns the app's one money module: `readPrice` (lines summing exactly to the total, one currency, known kinds), `formatAmount` (from the exact decimal text) | `apps/homeowner/src/lib/payment/money.ts` |
| F4 | The page shows the answer controls only when the server states them, and an approval passes through a confirm state before one send | `components/service-work/scope-change-view.tsx`, `scope-change-screen.tsx` |
| F5 | FIX-VS-006 section 8 item 2 reads "the homeowner sees both prices and approves"; the Part 2a journey asserted the page shows no amount | `docs/implementation/FIX-VS-006-plan.md` 10.4, `tests/e2e/src/specs/vs-005-006-service-execution.spec.ts` |

## 2. Decisions

| # | Decision | Chosen | Rejected |
|---|---|---|---|
| D-1 | Where the money code lives | In the money lane (`lib/payment`, `components/payment`). The change-page lane hands the approval status body to one reader and places two elements; it still reads, formats and words no money. The hand-off is exactly three named import lines, pinned by the lane's source scan, which otherwise holds unchanged | Loosening the change-page lane's scans; a second money module |
| D-2 | What is read | `readChangePrice(body)`: the three money fields of `pending` through an allowlist, plus `scope_change_id` to tie the prices to the change the page shows (`changePricesOf`). No call is added: the page still makes three per refresh | A second request; reading the scope history's prices |
| D-3 | The change between the totals | The server's `price_change`, never computed here. It is CHECKED: its currency is the prices' currency and the base total plus the change is exactly the proposed total (`readPriceChange`, the exact `sum` of `@fixora/money`) | Computing the difference in the client; showing an unchecked change |
| D-4 | What is shown | Under each version's words, that version's lines and total. One sentence beside the versions: the change raises the total by an amount, lowers it by an amount, or leaves it as it is. A lower total is said with a positive amount ("lowers the total by"), never a minus sign | Only the difference (the homeowner could not see what it applies to); a percentage (a computed number) |
| D-5 | The confirm state | An approval's confirm state says the change sentence again, before the one send. A decline's confirm state says no amount | Saying it only once, above the fold of the confirm state |
| D-6 | A reader the server sends no price to | Told so in plain words for each version and for the change; no amount, no reason (the server gives none). The page decides nothing about who sees a price | Hiding the price area (a member would not know a price exists); guessing the reader's role |
| D-7 | Fail closed | A price that is present and cannot be read whole, two currencies, a change that does not agree with the two prices, a change beside a missing price, two prices with no change, a missing key, or prices that name another change than the page's: the whole read is unreadable. The page shows the existing "We could not show this change" state: no words, no price, no answer control | Showing the words without the price (the homeowner could approve without the price the server meant to show) |
| D-8 | Wording | Placeholder text. The answer area keeps its "Placeholder text, not for release." mark; counsel confirms the approval wording that now names an amount (OD-W5-03). No tax, fee, hold or payment is mentioned: the page states only the technician-confirmed totals | Words about what the homeowner "will pay" (the hold and the capture are FIX-HO-013's and Commerce's) |
| D-9 | Analytics, logs, storage | Unchanged: no amount is sent to analytics, logged or stored on the device (`scope_change_viewed` carries no value) | An amount on the funnel event |

## 3. Files

- `apps/homeowner/src/lib/payment/money.ts`: `readPriceChange`, `describePriceChange`.
- `apps/homeowner/src/lib/payment/change-price.ts` (new): `readChangePrice`, `changePricesOf`.
- `apps/homeowner/src/components/payment/change-price.tsx` (new): `VersionPrice`, `ChangePriceStatement`.
- `apps/homeowner/src/lib/service-work/load.ts`: the change read carries `changePrices`; unreadable when the money is.
- `apps/homeowner/src/components/service-work/scope-change-view.tsx`, `scope-change-screen.tsx`: the two elements placed; the confirm state of an approval.
- Tests: `lib/payment/change-price.test.ts` (new), `lib/service-work/load.test.ts`, `components/service-work/scope-change-view.test.tsx`, both lanes' `source-scan.test.ts`, `tests/e2e/src/specs/ho-012-scope-change-states.spec.ts`, `ho-012-scope-change-live.spec.ts`, `vs-005-006-service-execution.spec.ts`.

## 4. Known limits and hand-offs

- H-1 (counsel, with OD-W5-03): the approval wording now names an amount; it stays marked "not for release".
- H-2: the scope page, the scope history and the completion page still show no amount. Whether they should is a product question not opened here.
- H-3: the page does not say what an approval does to the payment hold. The payer raises the hold on the payment page (FIX-HO-013, `AdjustAuthorization`); joining the two pages' wording is for the owner with FIX-HO-013.
- H-4: a version recorded before every scope carried a price (OD-SVC-006-02 option B) has no price; the page then shows the other version's price and says the change is not shown.

## 5. Build record (2026-12-02)

Built as planned; no difference from section 2.

**Tests.** Homeowner unit suite 1,218 pass (146 files): the reader (both prices and the signed change, a lower and an equal total, nulls, every fail-closed case, the change tied to the page's change), the views (prices under each version, the three sentences, the confirm state, a reader with no price), the loader (no call added; unreadable money makes the read unreadable) and both lanes' source scans. Browser suite 536 pass locally, with the three new state tests, the unmocked scope-change spec (a household member sees no price; the creator sees both) and the FIX-VS-005/006 journey, which now asserts both prices and the change on the real page and again in the confirm state. Lint, typecheck and prettier clean.

**Break-by-hand.** Each rule broken once; the named test failed; restored.

| # | Break | Caught by |
|---|---|---|
| B1 | `readPriceChange` accepts any amount (the check against the proposed total removed) | `change-price.test.ts` "fails closed: a change that does not agree..."; browser "a change that does not agree with the two prices..." |
| B2 | A change beside a missing price is read as no change | `change-price.test.ts` "fails closed: a change that does not agree..." |
| B3 | The loader shows the change when the money is unreadable | `load.test.ts` "a body whose money cannot be read whole is unreadable as a whole" |
| B4 | The prices of another change are accepted | `change-price.test.ts` "gives the prices for the same change..." |
| B5 | A lower total is said with the higher sentence | `scope-change-view.test.tsx` "a lower total and an equal total are said as such" |
| B6 | The confirm state of an approval drops the sentence | `scope-change-view.test.tsx` "the confirm state of an approval says the change again"; browser D-4, D-5 |
| B7 | The change-page lane formats an amount itself | `service-work/source-scan.test.ts` "writes no price, amount, estimate or payment word and no currency sign, and formats no money" and "no file reads any price field..." |
