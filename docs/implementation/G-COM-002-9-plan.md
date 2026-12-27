# G-COM-002-9: a customer record or a company account whose answer was lost

Rule: ADR-0019, amendment 2026-12-24, part B; ADR-0021, amendment 2026-12-24. Decided for test money only: `docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`. Tier HIGH (payments).

**The problem.** Fixora asks Stripe to create a homeowner's customer record or a contractor company's account, and the answer is lost. Nobody can go on until someone starts again by script.

**The rule.** A named staff member looks for the record and confirms it, or sends the same request again within 24 hours.

## 1. Three pull requests

| # | What | State |
| --- | --- | --- |
| 1 | The payments package and the Stripe adapter can look, confirm and repeat | Built |
| 2 | Staff command for a homeowner's customer record (`RecoverCustomerRecord`; section 5) | Built |
| 3 | Staff command for a contractor company's account, with the staff list that names the company | Built (section 6); the Stripe adapter still withholds this call |

## 2. Decisions of this part

| # | Decision | Why |
| --- | --- | --- |
| B-1 | The repeat is an option of the one way to call the provider (`repeatUnclear`), limited in code and in the SQL to the two calls | A second way to send would need its own proof of the claim, the lease and the completion |
| B-2 | The window is checked in the statement that claims the call again, on the database clock, from the first claim: 23 hours | The last moment before the send. The hour is engineering's choice |
| B-3 | **A repeat that is not taken or refused leaves the call unknown** | It says nothing about the first request. Recorded as "not taken", PC-3 could send it again after the window, when Stripe has forgotten the id |
| B-4 | Looking and confirming name the whole request, compared with the recorded fingerprint | A search on another company's account is refused |
| B-5 | Confirming looks again. It records the reference only if there is still exactly one record, created at the time the person was shown | Nobody types or sees a reference, and the answer is not older than the confirmation |
| B-6 | A confirmed reference is recorded as settled by a read | The record shows that it did not come from the call's own answer |
| B-7 | The search reads every page. A page that fails, or a list longer than 50 pages, is unclear, never "none" | "None" lets a person repeat |
| B-8a | A record whose reference another call already holds is never confirmed (`TAKEN`). Whoever records a customer's or a payee's reference takes one lock on it first; if the call's own answer names a reference that was confirmed elsewhere, it is a conflict | The match rests on a mark that the holder of the Stripe account can edit. No unique index: it would need a migration, and the lock closes the same moment |
| B-8 | The first attempt's late answer that names another record is a conflict | Then Stripe made two. The caller gets `conflict: true`, as for other calls |

**Pull request 1 has no migration and no published contract change.** The two ports get one read each.

## 3. Limits

- Finding none is never proof. Stripe may create the record later.
- After the window, and with nothing found, the call stays blocked until Stripe confirms in writing.
- A contractor can edit records on their own account. A false match needs a person's confirmation and stays on that same account.
- More than 5,000 customers or accounts since the claim cannot be searched.
- Nothing was run against Stripe. **Before this is switched on anywhere,** the sandbox list in ADR-0019 must be run.

## 4. Tests

`created-records.integration.test.ts` (payments), each for both calls: the repeat and its answer; a stopped caller; the window; each way a repeat can fail; two people at once; another request; the late first answer; looking and confirming; every list a confirmation refuses; an answer landing during the search. `adapter.test.ts` (Stripe): the request shape, several pages, two matches, every unreadable list.

## 5. The staff command for a homeowner's customer record (pull request 2)

One new published operation, `POST /api/v1/manage/payments/{paymentId}/reconciliation-items/{reconciliationItemId}/customer-record`. No migration.

| # | Decision | Why |
| --- | --- | --- |
| B-9 | One command with three actions (`LOOK`, `CONFIRM`, `REPEAT`) on the reconciliation item | The same person, checks and item each time |
| B-10 | Permission `payment.reconcile`, two factors, a sign-in within 15 minutes, a reason; never the payer or a member of the company being paid | As the other commands on an item. No money moves, so no second person: the owner asked for one only for a payout |
| B-11 | The request is rebuilt from the recorded ask, and the person never sees or sends a reference | Nothing typed can reach the provider |
| B-12 | The reason is audited and committed before the provider is called; the command has no request transaction and no idempotency key | ADR-0019 PC-4, as `PreparePaymentEntry`. A second request answers from the record |
| B-13 | Checked again inside the claim of a repeat: the item is open, the ask has no result, the window | The last moment before the send |
| B-14 | A stored record closes the item under the person who acted | The homeowner can go on, and nothing is left to settle |
| B-15 | Two different answers close the item and open a `PROVIDER_ANSWER_CONFLICT` item, also when one of them is already stored | The provider made two records. The stored one is never replaced |
| B-16 | It does not apply to a conflict or to an id used for another request (`NOT_RECOVERABLE`) | Looking again does not settle which is right |
| B-17 | The answer keeps apart: a lost repeat (`STILL_UNCLEAR`), one that was not taken (`REPEAT_NOT_TAKEN`), one that was refused (`REPEAT_REFUSED`), and a record another request holds (`TAKEN`) | Staff do something else after each. None changes anything |
| B-18 | An answered call whose reference another call holds is a conflict every time it is read, not only at its first answer | The process may stop before anyone was told; the next person must not get an error instead |
| B-19 | Two different answers get their own `PROVIDER_ANSWER_CONFLICT` item also while the item about the lost answer is still open. A confirmation or a repeat that finds that item stores nothing and closes its own | The lost answer can arrive between the moment the call record holds the confirmed reference and the moment Commerce stores it. Before this, the second record was forgotten |
| B-20 | A confirmation whose search lists one record while the call's own answer names another is a conflict | The same: the provider made two records |
| B-28 | `TAKEN` also covers what Commerce holds without a provider call: the found record for someone else, or another record for this homeowner. Asked again just before the call record is settled, which stays unsettled. The very same record for the same homeowner is no obstacle: confirming ends the request. A `REPEAT` checks the same just before it is sent: with a record stored for this homeowner it answers `TAKEN` and sends nothing | Before this, the call record was settled and storing failed, every time; a repeat could make a second record |
| B-29 | Closing the item ends the request when the call record says that the provider took none of its attempts, and only once it can no longer be repeated: after 23 hours, or at once when the provider refused it. Until then the close is refused (`INTENT_OPEN`) and `REPEAT` is the way on. The homeowner's request checks once more, just before it is sent, that it was not ended | The first request can turn out "not taken" after the item was opened. After 23 hours nothing could end it: no repeat, no close. By then a new request loses nothing: the provider has forgotten the id. Before that, the same id is the better protection (ADR-0019, note of 2026-12-25) |
| B-30 | A conflict has its own audit row (`payment.customer-reference.conflict`), once, by whoever closed the item | As the other endings |
| B-31 | `CONFIRM` needs no time once the request has its answer; without one it is refused while the request is unclear, before anything is audited | `ANSWERED` shows no time, and after 23 hours a repeat is refused, so that answer could not be stored any more. Found while building the staff screen (G-OPSW-008-9) |

**Limits.** No staff screen uses the operation yet, and the staff script (`scripts/staff/staff-call.mjs`) refuses it, as it refuses every change without an idempotency key. So staff have no ready tool for it until a screen is built. After 23 hours, when nothing is found, the homeowner stays held until Stripe confirms in writing, and no command records that confirmation. **Two gaps stay, and block live keys:**

- **A different late answer can be lost (G-COM-002-28).** If the process stops after that answer was compared and before its item was opened, nobody is told, because only the answers of money calls are kept (G-COM-002-13). *Built since, on its branch: `G-COM-002-28-plan.md`.*
- **A conflict has no way out.** While the request has no result, its `PROVIDER_ANSWER_CONFLICT` item can be neither recovered (`NOT_RECOVERABLE`) nor closed (`INTENT_OPEN`), and the homeowner stays held. Nothing wrong is stored, but only an engineer can end it.

**Tests.** `customer-record.integration.test.ts`: each action to its end; each way it changes nothing; the window; two people at once; two people at the same moment on real connections; two different answers, also while a confirmation is being stored; an answer that arrived meanwhile; a record stored without a provider call; a request that was not taken, and closing its item; every refusal. The API's route test and role matrix cover the route.

## 6. The staff command for a company's account (pull request 3; G-COM-002-11 b)

One new published operation, `POST /api/v1/manage/reconciliation-items/{reconciliationItemId}/payee-account`, and one new field in the staff list, `payee_organization_id`. No migration.

| # | Decision | Why |
| --- | --- | --- |
| B-21 | One shared flow (`record-recovery.ts`) for both commands; each owns who may ask and what is stored | The order of the steps is the safety rule, so it exists once |
| B-22 | Permission `payee.onboard`, not `payment.reconcile` | A repeat may create the account, which is what that permission allows |
| B-23 | The item is the way in: the route names no company | An onboarding item has no payment. The list and the answer name the company |
| B-24 | The hosted address is answered once, with a stored repeat, and kept nowhere | ADR-0019 PC-8, as the onboarding start |
| B-25 | An onboarding item is announced from now on | Version 2 of the event carries an item without a payment (G-COM-004-9) |
| B-26 | `ResolveUnmatchedReconciliationItem` closes the item of a request that has ended | After a late refusal the company stayed refused, with nothing to end it |
| B-27 | A conflict on a request that already has its result still opens an item | The provider made two accounts; one of them is unknown to Fixora |
| B-32 | B-28 to B-31 hold here too: an account that Commerce holds without a provider call is `TAKEN`; a repeat sends nothing when the company already has one; `ResolveUnmatchedReconciliationItem` ends a request that was never taken, on the same terms; a conflict has its audit row (`payee.onboarding.conflict`); an answer that arrived meanwhile is confirmed without a time | The same dead ends, reproduced for a company |

**Limits.** The Stripe adapter still withholds the onboarding call, so this works with the scripted provider only. After `CONFIRM` there is no address, and the company needs one to finish (section 7). As in section 5, no staff screen or script uses the operation yet, a different late answer can be lost (G-COM-002-28; built since, on its branch), and a conflict has no way out: neither command applies to it, so the company stays refused until an engineer acts. **Order at deployment:** the worker that reads version 2 first, then the API (`G-COM-004-9-plan.md`, section 6).

**Tests.** `payee-account.integration.test.ts`: the announcement and the list; each action; the address; the window; two people at the same moment; two different answers, also while a confirmation is being stored; an account stored without a provider call; a request that was not taken; every refusal; closing by hand before and after the request ended. `payee-onboarding.integration.test.ts`: the company is asked for again after a late refusal and a close.

## 7. A new setup address for a company that has its account (G-COM-002-11 a)

**Built 2026-12-25 for test money, as planned below.** Tier HIGH. Merges after #891 and #895. No migration.

**Example.** Stripe has an account for Ali's Plumbing, but its setup address was lost or ran out before Ali finished. Ana presses "Make a new setup address", gives a reason, and hands the new address to Ali.

**What exists.** `StartPayeeOnboarding` answers an address only with the account it creates, and refuses a company that has one (`COMMERCE_PAYEE_ALREADY_ONBOARDED`). `RecoverPayeeAccount` answers one only with a stored repeat. The port has no method for another address. The adapter already asks Stripe for one (an Account Link), inside `onboardPayee`.

| # | Rule | Why |
| --- | --- | --- |
| B-33 | A new port method, `createOnboardingAddress`: in, the recorded payee reference; out, the address and the time it ends. An answer without a usable address is an error | The remedy of the register entry |
| B-34 | It is not one of the recorded calls: no operation id, no idempotency key, no row in `provider_payment_calls`, so no migration. ADR-0019 PC-1 gets a dated note | It makes no account, moves no money and stores nothing in Fixora. A recorded call could never answer its address again (PC-8) |
| B-35 | One press is one request to the provider for an address, and nothing is sent again by itself. After a lost answer staff press again and get another address. Fixora does not claim that the earlier one stopped working | A lost address does no lasting harm. Whether Stripe ends the earlier one is to be checked in the sandbox |
| B-36 | A new command, `RenewPayeeOnboardingAddress`, and route, `POST /api/v1/manage/payees/{organizationId}/onboarding-address`, body `reason`. No replay is stored | As `StartPayeeOnboarding` (P11-D5) |
| B-37 | Permission `payee.onboard`, two factors, a sign-in within 15 minutes, a reason. Members of the company are refused. There is no payer to refuse: the request names no payment | As `RecoverPayeeAccount` |
| B-38 | Refused before the provider is asked for an address: no recorded account (a new refusal code); an open item about the company's account (`COMMERCE_PAYEE_ONBOARDING_HELD`); an account whose setup is finished (`ACTIVE`, from the existing read `getPayeeStatus`); a status that could not be read | Two accounts may exist; a finished company needs no setup address, and an address lets its holder enter bank details |
| B-39 | The audit row (`payee.onboarding.address`: who, the company, the reason) is committed before the request goes out. A second row says whether an address was answered. Neither holds the address or the reference | PC-8, and a request that was sent is never unrecorded |
| B-40 | The page: a panel on the company's page in Operations, for holders of the permission. After "confirm" the payments page links to it in place of "tell the commerce lead". The address is shown by the existing `setup-address.tsx`, unchanged in its rules | One place that also serves a company without an open item. It keeps clear of the payout pages |
| B-41 | A refusal for good (`PROVIDER_REJECTED`, also a withheld call) is answered `COMMERCE_PAYEE_SETUP_ADDRESS_REFUSED`, not retryable; every other failure stays retryable | From the review of #909: "try again" could never succeed while Stripe setup is withheld |

**Limits.** The Stripe adapter withholds setup until the account configuration is decided (P2-O4). The new method is withheld with it, so it works with the scripted provider only.

**Tests.** `port-suite.ts` and `onboarding-address.test.ts` for the new method, with the Stripe adapter against recorded answers; `payee-setup-address.integration.test.ts` on PostgreSQL (each refusal before any request, two presses, a lost answer, the audit rows, no address in a row or a log); the API's route and role tests; in Operations `setup-address.spec.ts` and `lost-records.spec.ts` in the browser.

**Answered by the lead, 2026-12-25.** B-34: yes, with a dated note under PC-1. B-38: yes, a finished company is refused, in true words. `StartPayeeOnboarding` let members of the company through: corrected in the same pull request, as its own commit.

**Not decided here.** OD-COM-002-06 stays open and unchanged. This command gives the same person more occasions to receive an address, which the owner should know when answering.
