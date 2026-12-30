# FIX-CON-013 plan: the company starts and follows its own payment setup

Requirement: `docs/requirements/wave-6/FIX-CON-013.md`. Decision: `docs/01-business/founder-decisions/owner-decision-2026-12-24-payee-signup-minimum-price-job-results.md`, statement 1 (OD-W6-21 option B). Test money only. Tier HIGH. Every choice below is the recommended option taken under the part-owner's standing instruction, not a separate answer.

## Part 1: the status only

- **D-1, a read of its own.** `GetOwnPayeeSetup`, `GET /api/v1/contractors/{contractorId}/payment-setup`. The staff read (`GetPayeeSetup`) refuses members of the company and says more than a company should read.
- **D-2, who.** `contractor.payout-report.read`: for the company in the path, held by its administrator only. No migration.
- **D-3, states.**

| State | When |
| --- | --- |
| `NOT_AVAILABLE` | No account, and none can be made in this environment |
| `NOT_STARTED` | No account and no request for one |
| `BEING_PREPARED` | A request without its final answer, a person at Fixora settles something about the account, or the account's payouts are not held for release by a person (Fixora's own setting). The company can do nothing and is not told which |
| `DETAILS_NEEDED` | The account exists, and the provider's newest answer is that details are missing or the account is restricted, or there is no answer yet |
| `READY` | The provider's newest answer is that the account is active |

- **D-4, the provider's answer.** The newest stored one, however old, with its time (`provider_answered_at`). With an account and no stored answer the state is `DETAILS_NEEDED` with no time, and the page says that nothing was heard yet. The page view asks the provider nothing. What a hold or a payout needs (an answer of the last 15 minutes) is unchanged and is not decided from this read.
- **D-5, never in the answer.** The account, an address, a staff member, an item, a reason, or whether the provider restricted the account. A restricted account reads `DETAILS_NEEDED`, because the company finds out at the provider what is missing.
- **D-6, the page.** A card at the top of `/payouts`. Part 1 has no button: until Part 2 the card says that Fixora sends the address. Its words are drafts, marked "(Placeholder)".

## Part 2: start and new address (not built)

A permission of its own (`payee.onboard-own`, one identity migration) and two commands that share the staff commands' recorded request, lock and operation id. A sign-in of the last 15 minutes. The address goes only to the administrator who pressed, once. The provider's "return" and "link expired" addresses belong to `payeeOnboarding` and should point to `/payouts` when that setting is filled; no environment value changes here.

## Part 3: a notice to every administrator (not built)

Needs an event and approved wording.

## Open before live keys

- **G-CON-013-1.** Whether a company's administrator needs a second factor to start the setup. The Contractor app has no way to set one up. Without it, a taken-over account with a recent sign-in could enter other bank details while the setup is not finished. What guards it today: the provider's identity checks, and a person who releases each payout.
- **G-CON-013-2.** The notice of Part 3.
- The wording.
