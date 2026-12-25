# G-COM-002-9: a customer record or a company account whose answer was lost

Rule: ADR-0019, amendment 2026-12-24, part B; ADR-0021, amendment 2026-12-24. Decided for test money only: `docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`. Tier HIGH (payments).

**The problem.** Fixora asks Stripe to create a homeowner's customer record or a contractor company's account, and the answer is lost. Nobody can go on until someone starts again by script.

**The rule.** A named staff member looks for the record and confirms it, or sends the same request again within 24 hours.

## 1. Three pull requests

| # | What | State |
| --- | --- | --- |
| 1 | **This one.** The payments package and the Stripe adapter can look, confirm and repeat | Built |
| 2 | Staff command for a homeowner's customer record | Not built |
| 3 | Staff command for a contractor company's account, with the staff list that names the company | Not built; the adapter still withholds this call |

Until 2 and 3 exist, nobody can use this. Who may ask, the reason, two-step sign-in and the check on an open conflict item belong to them.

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

**No migration, no published contract change.** The two ports get one read each.

## 3. Limits

- Finding none is never proof. Stripe may create the record later.
- After the window, and with nothing found, the call stays blocked until Stripe confirms in writing.
- A contractor can edit records on their own account. A false match needs a person's confirmation and stays on that same account.
- More than 5,000 customers or accounts since the claim cannot be searched.
- Nothing was run against Stripe. **Before this is switched on anywhere,** the sandbox list in ADR-0019 must be run.

## 4. Tests

`created-records.integration.test.ts` (payments), each for both calls: the repeat and its answer; a stopped caller; the window; each way a repeat can fail; two people at once; another request; the late first answer; looking and confirming; every list a confirmation refuses; an answer landing during the search. `adapter.test.ts` (Stripe): the request shape, several pages, two matches, every unreadable list.
