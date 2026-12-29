# FIX-MGMT-008 - Plan, Part 1: the demo price list

**Requirement:** `docs/requirements/wave-9/FIX-MGMT-008.md`. **Review tier:** HIGH (money configuration). **Part 1 of 2:** pricing, for the demo price list; no real price is approved. The requirement is DONE only with Part 2, general business configuration (G-MGMT-008-1).

## In plain words

Staff set the lowest price a technician may give for a job, one for each trade. **Example:** plumbing $95 (Placeholder). A technician who gives $94.99 is refused and sees $95.00. One person enters a price, a second person approves it.

## What was already there

The policy `service.minimum-job-price` holds a lowest price for a place (G-SVC-006-1) and a trade (C-10), with draft, validation, approval by a second person, activation and history on `/manage/policies`. Missing: a page a manager can read, dollars instead of cents, the demo amounts, and a server that refuses zero.

## Decisions (recommended option taken under the standing instruction)

| # | Decision | Why |
| --- | --- | --- |
| D-1 | A price stays a version of that policy. No new table, migration, route, permission or event | It already has approval, history and the Production lock |
| D-2 | A page of its own, `/manage/pricing`, with one table: trade, where, lowest price now, new price, next step | A manager reads dollars and one step, not versions |
| D-3 | Every price entered there is marked `placeholder: true`; there is no switch | The owner approved no amount. Production refuses a marked one |
| D-4 | The page needs `trade.manage` beside the entry permission | It has a row for each trade |
| D-5 | "Use an earlier price" fills in the form; it is a new version with a new approval | ADR-0010 PE-13 |
| D-6 | The server refuses zero, less than zero and a currency Fixora has no prices in when a version is validated, approved and activated, by a check in the declaration (`wrongValues`); stopping one always works | Such a version would refuse every price. The policy file itself is pinned and unchanged |
| D-7 | Before a price starts, the page says that a later change of a running job must meet it too | That is how the check works today; whether it should is open (OD-W6-05) |
| D-8 | Staff enter the demo amounts; nothing seeds them | ADR-0010 PE-21 |
| D-9 | A row without a price of its own shows the wider price that counts and the row it comes from; each active trade keeps its row for everywhere | "No lowest price" beside a price that counts is wrong |
| D-10 | One form open at a time; refusals in the words of this page, each with the next step | A manager sees prices, not versions |

## Demo amounts, by hand

On `/manage/pricing`, staff login A enters each amount and presses "Make ready for approval". Staff login B approves and starts it.

| Trade | Amount | Stored |
| --- | --- | --- |
| Plumbing | 95 | 9500 |
| Electrical | 110 | 11000 |
| Heating and cooling | 120 | 12000 |

A price for one trade everywhere cannot be active beside one for every trade in a single place: Fixora has no rule between them and refuses the second (PE-7).

## Proof

| Box | Test |
| --- | --- |
| 1, 2, 4, 8 | `apps/management/e2e/specs/pricing.spec.ts`, `src/lib/pricing/price-list.test.ts`, `src/lib/pricing/price-refusals.test.ts` |
| 2 (server), 3, 4, 5, 6, 7 | `apps/api/src/price-list.integration.test.ts` |
| 7 (active all the same) | `apps/api/src/service-minimum-price.integration.test.ts` |

## Release and going back

The API and the worker first, then Management. No data changes. An earlier release accepts a zero amount again; the versions stay readable.

## Not delivered

Part 2, general business configuration (G-MGMT-008-1). Any real price; the card fee check; what the page needs before live money (G-MGMT-008-2); fees and memberships; a Staging run.
