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
| `BEING_PREPARED` | A request without its final answer, a person at Fixora settles something about the account, or the account's payouts are not held for release by a person (Fixora's own setting). The company is not told which, and can do nothing, except send an open request again that nobody has to settle first (`next_step` is then `START`) |
| `DETAILS_NEEDED` | The account exists, and the provider's newest answer is that details are missing or the account is restricted, or there is no answer yet |
| `READY` | The provider's newest answer is that the account is active |

- **D-4, the provider's answer.** The newest stored one, however old, with its time (`provider_answered_at`). With an account and no stored answer the state is `DETAILS_NEEDED` with no time, and the page says that nothing was heard yet. The page view asks the provider nothing. What a hold or a payout needs (an answer of the last 15 minutes) is unchanged and is not decided from this read.
- **D-5, never in the answer.** The account, an address, a staff member, an item, a reason, or whether the provider restricted the account. A restricted account reads `DETAILS_NEEDED`, because the company finds out at the provider what is missing.
- **D-6, the page.** A card at the top of `/payouts`. Part 1 has no button: until Part 2 the card says that Fixora sends the address. Its words are drafts, marked "(Placeholder)".

## Part 2: start and new address

- **D-7, two commands.** `StartOwnPayeeSetup` (`POST .../payment-setup`) and `RenewOwnPayeeSetupAddress` (`POST .../payment-setup/address`). They share the recorded request, the company lock and the account of the staff commands, so a company has one account whoever asks first. Empty body; no idempotency record, because that record would keep the address.
- **D-8, who.** A permission of its own, `payee.onboard-own` (one identity migration), held by the company's administrator only, with a sign-in of the last 15 minutes. It is checked at every request: from the next request on, a removed administrator gets no new address, and a new one goes on with the same account. Accepted for test money.
- **D-9, `next_step`.** The status read also answers what the administrator can do now: `START`, `ADDRESS` or nothing. A request that the provider did not take can be repeated by the company; one that a person has to settle cannot. The server decides it, and each command checks everything again.
- **D-10, what the company is told.** An open item about the account and a setting of the account both read `COMMERCE_PAYEE_SETUP_BEING_PREPARED`. The staff routes keep their own codes.
- **D-11, where setup is withheld.** The company's request is refused before anything is recorded or sent. The staff commands are unchanged.
- **D-12, the page.** One button, one request per press, never repeated by itself. The window moves to the address at once; only `https` is accepted, and the address is not shown, kept or reported. After any other end the page says what came of it and reads the state again.
- **D-13, the way back.** The provider sends the person to `/payouts?setup=back` or `/payouts?setup=expired`. Neither proves anything: the page shows the last stored answer. These addresses belong to `payeeOnboarding`; no environment value changes here.

## Part 3: a notice to every administrator (not built)

Needs an event and approved wording.

## Open before live keys

- **G-CON-013-1.** Sign-in strength for a company's own payment setup; to be decided before live keys.
- **G-CON-013-2.** The notice of Part 3.
- **G-CON-013-3.** Limits for the company's own payment setup.
- The wording.
