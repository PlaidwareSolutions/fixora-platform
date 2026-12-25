# FIX-OPSW-008 - Phase 1 Plan (Payment/payout exception workbench)

**Requirement:** `docs/requirements/wave-8/FIX-OPSW-008.md` (Wave 8, sequence 26 of 30, P1; owner platform; client Operations). Review tier **HIGH** (staff money actions). Independent review and `/security-review` before ready.
**Branch:** `req/FIX-OPSW-008-payment-workbench`, from `main` at `9a2eb7aad`.
**Dependencies:** FIX-OPS-004 (Part B included) and FIX-OPSW-011 are DONE. FIX-COM-002, 004 and 005 are IN PROGRESS: the row stays IN PROGRESS until all three are DONE, and only the completing pull request waits for them.
**Binding:** rule R-1 (`apps/operations/README.md`: built and proven on stubs, no real data); OD-W6-08 (test money, a sign-in within 15 minutes, a reason, an audit record); OD-W8-04 B (no amount is named, and the screen assumes no second-person rule); OD-W8-24 A; OD-W8-26 A; amendment A-43 (online-required, drafts in memory); Constitution section 15.
**Values:** none is set. No fee, refund, payout or approval amount is named here.

## 1. Facts verified in the code (base `9a2eb7aad`)

| # | Fact | Consequence |
| --- | --- | --- |
| F1 | `getPaymentAsStaff` answers holds, the capture, refunds, fee splits, provider calls (`intents`), reconciliation items and disputes. `getPayoutAsStaff` answers the amounts, state, `payment_id` and release requests. Both need `payment.staff-read` | Two workbenches, one per record |
| F2 | Nine staff commands: `capturePaymentV2`, `refundPayment`, `reconcilePayment`, `resolveReconciliationItem`; `evaluatePayoutEligibility`, `releasePayout`, `retryFailedPayout`, `reconcilePayout`; and `startPayeeOnboarding` (not an exception; out of scope). `capturePayment` is retired and always refuses | Eight commands are forwarded; the retired one is not |
| F3 | Every staff POST is a power action: two factors and a sign-in within 15 minutes. All carry a reason except `evaluatePayoutEligibility`, which moves no money and whose contract has none. All write an audit row | The step-up of FIX-OPSW-007 D-10. The evaluation's form says that no reason is taken |
| F4 | `PAYMENT_CAPTURE_FAILED` opens a `PAYMENT` case about the payment, `PAYOUT_FAILED` one about the **payout** (`case-signals.ts`). `listOpsQueues` names the `PAYMENT` queue; `listOpsQueueCases` lists it with the subject | The exception cases can be listed today |
| F5 | `RECONCILIATION_EXCEPTION_CREATED` is consumed only by the case timeline. It opens **no case**, and no route lists open items | An unknown outcome, a dispute or a refused fact is on no list: **S-1** |
| F6 | No route answers a payment's payouts. Search looks up a payment, never a payout | A payout is reached only from a failed payout's case or by its identifier: **S-2** |
| F7 | A `READ` that settles an unclear call holds the provider's answer for a person (`CONFIRMATION_REQUIRED`). When the call already has an item, that item keeps its first kind (G-COM-004-5), and no route answers what was found. Only a payout the provider never reported on shows it (`provider_read`) | A person would confirm an answer they cannot see: **S-3** |
| F8 | No manual-action kind is a Commerce command. `OWNING_DOMAINS` has no Commerce; a kind's recorded input is uuids and versions only (no amount), and its reason is a code from a closed list | Primary Flow step 3 cannot be met literally: **D-3** |
| F9 | The API client keeps the server's `details` (`precondition`, `rule`, `reason`, `reasons`, `policy`, `problem`), all closed codes | One plain text per code; an unknown code falls back to a general refusal |
| F10 | #744 (queued) refuses a release or retry by whoever closed an item about a dispute: `COMMERCE_PRECONDITION_NOT_MET`, `SECOND_PERSON_NEEDED` | Mapped by its literal code, so the screen works before and after that merge |

## 2. Server gaps

Reported to the lead before the screens are designed around them. Each is a staff read on the existing key `payment.staff-read`; none needs a new permission or sets a value.

| Id | Missing | Exact shape proposed | Owner | Without it |
| --- | --- | --- | --- | --- |
| **S-1** (G-OPSW-008-1) | A list of open reconciliation items | `GET /api/v1/manage/reconciliation-items` (`listReconciliationItems`), `status=OPEN`, oldest first, at most 50 and `truncated`; each: `id`, `kind`, `status`, `difference`, `detected_at`, `version`, `payment_id`, `payout_id` (or null). The index `(status, detected_at)` exists, so no migration | Commerce | **Primary Flow step 1 is not met.** Blocks DONE |
| **S-2** (G-OPSW-008-2) | A payment's payouts | `payouts` on `StaffPaymentResponse`; each: `id`, `state`, `version`, `amount`, `state_changed_at` | Commerce | A payout waiting to be evaluated or released is reached only by typing its identifier. Blocks a usable release |
| **S-3** (G-OPSW-008-3) | What the provider's recorded answer is, before a person confirms it | `provider_answer` on each of the payment's `intents` and the payout's `release_requests`: null, or `status` (`UNKNOWN`, `CONFIRMED`, `DECLINED`), `amount` (or null), `needs_confirmation` | Commerce | The effect cannot be stated before `CONFIRM`. The screen would not offer it (D-6), so unclear calls could not be settled here. Blocks DONE |
| **S-4** (existing G-COM-004-9) | Provider reports tied to no payment (`listFactsAwaitingPerson`) | Sized in the Wave 6 register: version 2 of the event, a list and a close | Commerce | Those reports stay off the screen. Does not block this row; blocks a live provider |
| (existing G-OPSW-006-4) | An Operations case by its subject | As registered | Operations | The workbench cannot link back to its case. Does not block this row |

S-1 to S-3 can be one small Commerce change: three reads, no migration, event, command or authority.

## 3. Decisions

| ID | Topic | Recommended | Rejected |
| --- | --- | --- | --- |
| D-1 | Routes | `/ops/payments` (the exception cases, the open items after S-1, "Open by identifier"), `/ops/payments/{paymentId}`, `/ops/payments/payouts/{payoutId}`. Navigation entry "Payments" and a home link, on `payment.staff-read`; the case list also needs `ops-queue.read` and says so without it. A `PAYMENT` or `PAYOUT` case and a payment search result link here | One page for both (two records, two versions) |
| D-2 | Calls | `src/lib/payments/payment-api.ts` over the shared `readCall` and `submitCommand`: one `Idempotency-Key` per submission, a correlation id per action, the person-bound retry | A second runner |
| D-3 | **Manual actions (for the lead)** | The workbench calls Commerce's own staff commands. The server already enforces what step 3 asks for: the sign-in within 15 minutes, the reason and the audit record. Recorded as G-OPSW-008-4 | Commerce manual-action kinds first: they need an amount in the recorded input, a closed list of money reasons (the owner's) and a case for every item, and items have none (F5) |
| D-4 | What is offered | By state and the person's keys, tied by a contract test to Commerce's transition tables. `AUTHORIZED`: capture. `CAPTURED`, `PARTIALLY_REFUNDED`: refund. An open call: ask the provider. An open item whose call is not open: close it. Payout `NOT_ELIGIBLE`: evaluate; `HOLD`: release; `FAILED`: retry; a release still open, or `RELEASED` and not reported: ask the provider. Nothing else. The server decides every command | Offering everything always |
| D-5 | Amount and effect first | The shared `ActionPanel`. Capture names the latest hold and says the server charges exactly that or refuses. Refund names the typed amount. Release and retry name the payout's amount and company reference. Ask, close and evaluate say that no money moves. The reason is free text of 1 to 500 characters with the warning never to write card, bank or identity numbers, passwords or keys. Closing a dispute item repeats the runbook's check first | |
| D-6 | Unknown is never success | A 202 is shown as "asked; the outcome is not known yet", never as charged, refunded or paid. `RELEASED` reads "sent, not yet reported paid"; only `PAID` reads "paid". Confirm is offered only when the server says what was found (S-3, or `provider_read` with its id), and the statement names it. `RECONCILIATION` as a result is shown as "not applied: a person must look" | Confirming an answer nobody can see |
| D-7 | Money | One module, `src/lib/payments/money.ts`, on `@fixora/money`: reads the wire amount, formats it from its exact decimal text, and reads a typed refund amount without a binary number. An amount that cannot be read shows as unreadable and its action is off. No total or remaining balance is computed | Client arithmetic |
| D-8 | Refusals | `refusals.ts`: a closed id, an effect and a plain text for each Commerce code and each closed detail, `SECOND_PERSON_NEEDED` and `REASON_LOOKS_LIKE_CARD_NUMBER` included. No server prose. A changed record is read again, and what was typed is kept | |
| D-9 | Second person | No rule is computed and no button is hidden for it. The item shows who closed it, the server refuses, and the refusal says that another staff member must send the payout | Predicting the refusal |
| D-10 | Data | Shared `useRead`: on open, Refresh, tab visible and back online, no timer. Offline, a failed re-read or a read in flight switch every action off. The payout page also reads its payment, whose items it needs | Polling |
| D-11 | Timeline | Built from the times in the record itself: holds, asks and their resolution, capture, refunds, disputes, items. The case keeps its own event timeline (FIX-OPSW-004) | |
| D-12 | What is shown | Identifiers shortened, states, amounts and times; no provider reference, card field, name or address (none is in the contract) | |
| D-13 | Analytics | `queue_opened`, `case_opened`, `payment_load_failed`, `payment_action_submitted` and `payment_action`. The section 15 name `payment_exception_resolved` is sent only when an item is closed or a confirmed answer is applied. Closed names only: no id, amount or reason | |
| D-14 | FIX-OPSW-015 | That branch (#754) fails for a page with no row in `e2e/screens.ts`, a report name missing from the README catalogue, or an invalid field with no text. This screen meets the same rules with its own checks. Whichever merges second adds the three rows and the catalogue lines; nothing here imports that branch | Depending on it |

## 4. Order of work

1. **Now, on what exists:** both workbenches, the cases on `/ops/payments`, links, refusals and tests. Six commands in full; `reconcilePayment` to ask the provider only; `reconcilePayout` to ask, and to confirm a `provider_read`.
2. **After S-1 to S-3 are on `main`:** the open-items list, the payout link and confirm for the remaining calls.
3. **Completing pull request:** after FIX-COM-002, 004 and 005 are DONE.

Step 1 does not wait for the server gaps. It does wait for D-3, which decides how every money action is sent.

## 4a. Update 2026-12-24

- **D-3 is decided: straight from the payment.** Record: `docs/01-business/founder-decisions/owner-decision-2026-12-24-staff-money-actions.md`. The action controls may be built.
- **S-1 to S-3 are in pull request #761,** in review. `provider_answer` is never null there: it has seven statuses (`NOT_ASKED`, `IN_PROGRESS`, `PENDING`, `NOT_APPLIED`, `UNKNOWN`, `CONFIRMED`, `DECLINED`), and the screen words each one. An open item may name no payment and no payout (G-COM-004-9): it is listed without a link.

| ID | Topic | Decision | Rejected |
| --- | --- | --- | --- |
| D-15 | **A release that is still pending** | A payout can stay `RELEASE_PENDING` when the safety reads gave no answer (review of #749). The server lets only the same person ask again, with the same request key. The screen keeps that key across a reload, in the tab's session storage, tied to the person and the payout, and offers "Ask again" with it. The key is never in a URL, a log or a report. It is removed when the payout leaves `RELEASE_PENDING` and at sign-out. **A new key is never made for a release that is still pending.** Without the key, the payout reads as waiting for a person and has no button that pretends to fix it | A new key, or a button that the server will refuse |

To settle when it is built: a repeated request must equal the first one, reason included. What must be kept beside the key follows from the server's comparison, and the privacy test of section 5 names exactly that one stored entry. What becomes of a stranded payout is an open owner question (G-COM-005-9).

Two more hand breaks: a new key made for a pending release; "Ask again" offered without the kept key.

## 4b. As built, 2026-12-24

Steps 1 and 2 of section 4 are built together, on top of #761. Step 3, the completing pull request, still waits for FIX-COM-002, 004 and 005.

- **What is kept beside the key (D-15).** One `sessionStorage` entry, `fixora.ops.pending-releases`: the person, and per payout the kind (release or retry), key, version and reason. The server compares the whole request, so all of these are needed to repeat it.
- **When it is written and removed.** Written before the request is sent, so an answer lost on the way can still be asked for. Removed when the server refuses for good, when a read shows the payout has moved on, at sign-out, on a person change, and when a reload finds nobody signed in. A refusal about the sign-in, a timeout or an unknown outcome keeps it.
- **While it may be unanswered, only "Ask again" is offered.** No new release form is shown, also when the payout still reads `HOLD` or `FAILED` at the version the person asked at.
- **Items are closed on the payment's page.** The payout's page lists them read-only.
- **A settled request never shows an old answer.** `provider_answer` is the answer to the call itself, so "not finished" and "not known" are left out once the request was settled (#761, L-1).
- **An item kind this screen does not know** is treated as a possible dispute: the stricter text is shown before it is closed.
- **Not here yet:** the shared field and the focus movement into and out of the confirmation, which come with FIX-OPSW-015 (#754, D-14), and its rows for the three pages.

## 5. Acceptance criteria to tests

| Criterion | Tests |
| --- | --- |
| No control sets a financial state; every action is a server command | `offer.test.ts` (tied to Commerce's tables and each route's key); `source-scan.test.ts` (the forwarded list equals the calls); `payments.spec.ts` (each request's path, closed body, version and key; no other request) |
| Money actions follow OD-W6-08; refusals shown; no second-person rule assumed | `payments.spec.ts` (nothing sent before Confirm; the stale sign-in asked for once and the same key resent; a reason required; `SECOND_PERSON_NEEDED` shown with the button still offered); `refusals.test.ts` (every code and detail Commerce declares has its own text) |
| Unknown is never success | component and browser tests: 202, `RECONCILIATION`, `RELEASED`, a timeout; no success word is on the page |
| Offline, conflicts | off while offline, read again on return, typed text kept; a version conflict reads again and sends nothing |
| Accessibility, keyboard, focus, console, privacy | axe WCAG 2.2 AA on each screen state; every control reached by Tab with a visible focus; focus into and out of the confirmation (with #754, section 4b); no console error; no amount, identifier or reason in a report or a URL beyond the record's own path, and nothing in storage but the entry of D-15 |

Hand breaks, each to be caught by a named test: an offer added to a wrong state; the version sent plus one; a 202 worded as success; Confirm offered with no known answer; a refusal code unmapped; actions left on while offline; the reason not required; a forwarded operation dropped; an amount formatted through a binary number.

## 6. Out of scope

Fee, refund and payout values; payee onboarding; pricing administration; messages to the homeowner or contractor; the two payouts no command moves (G-COM-005-9); any server change (section 2 is another change, by its owner).
