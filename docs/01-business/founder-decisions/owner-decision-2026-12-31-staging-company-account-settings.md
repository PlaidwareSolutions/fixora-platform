# Owner Decision 2026-12-31: The Settings of a Company's Payment Account on Staging

| Record | |
| --- | --- |
| Date | 2026-12-31 |
| Decided by | The engineering lead, at the recommended option, under the part-owner's standing instruction of 2026-12-31 |
| How reached | **Recommended option taken under the part-owner's standing instruction of 2026-12-31** ([owner-decision-2026-12-31-standing-instruction-recommended-options.md](owner-decision-2026-12-31-standing-instruction-recommended-options.md)). The part-owner did not answer this question separately, and nothing here is their wording |
| Applies to | Staging only, with the payment provider's test mode, made-up companies and test money |
| Does not apply to | Production, real companies or real money. The question is asked again before that. Development is unchanged |
| Related | P2-O4 (the settings, for Staging only), OD-W6-05, OD-W6-07; FIX-COM-006, FIX-CON-013, FIX-HO-013; ADR-0021 (SC-10 and the amendments of 2026-12-29) |

## Engineering's reading of the instruction

The instruction excepts "founder, legal or commercial values that are not decided", and who carries an account below zero and who pays the fee are such values (P2-O4). It then says that a marked demo value on the test site is not such a value. The values below are exactly that: **test values for Staging, not an answer to P2-O4.**

The recommendation stands in ADR-0021 since 2026-12-29. The provider takes these settings once for each account. On Staging that binds nobody: a test company can be made again with other settings.

## Decision

A company's account on Staging is made with these settings:

| Setting | Value | In plain words |
| --- | --- | --- |
| The provider's page for the company | Express | The company gets Stripe's small page, not the whole dashboard |
| Who pays the provider's card fee | The company | Stripe takes it from the company's account, as in OD-W6-05 |
| Who carries an account below zero | Stripe | Stripe refused the setting in which Fixora carries it |
| Country | United States | |
| The way back | The payments page of the company app on Staging | Technical |

## Options considered

1. **Express page, Stripe carries losses and takes its fee from the company.** Taken, as recommended.
2. The same with Stripe's full dashboard. The company could do more outside Fixora.
3. Stripe carries losses and bills the card fee to Fixora. It contradicts OD-W6-05.

## What it does not do

- **It switches nothing on by itself.** While no payment provider is selected on Staging, no company can start a setup. Selecting one is a change of its own.
- **What becomes possible once a provider is selected on Staging.** A company that Stripe reports as active can then receive card entry, holds, charges and refunds, all in test money; a charge also needs an active fee version. Until now a missing company account was one of the things that stopped them. Because payouts stay withheld, the test money stays on the company's test account.
- **Payouts and raising a card hold stay withheld** on Staging as everywhere.
- **Production stays closed**: no provider may be selected there, and its own setting for company accounts stays empty.

## Known limits

- On Stripe's small page a company can give refunds and answer disputes by itself, and Stripe does not let Fixora remove that. A refund made there reaches a person at Fixora.
- **Before a provider is selected on Staging**, a person checks in the provider's settings that a company can neither change its payout schedule nor pay itself out (P2-O4). Fixora sets the schedule to "by hand only" itself and shows no setup page until the provider has confirmed it.

## Still owed before real money

- An owner's answer to this question for real companies.
- The written answers of Stripe and of counsel in P2-O4: who the merchant of record is, and who carries an account below zero.

## Counsel status

Not asked. It changes no customer wording, no price and no rule about personal data. Counsel is asked before real money.
