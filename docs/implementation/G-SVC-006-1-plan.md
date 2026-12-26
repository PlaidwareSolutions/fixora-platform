# G-SVC-006-1 - Phase 1 plan: a price below the minimum job price is refused

**Work item:** the block decided in `docs/01-business/founder-decisions/owner-decision-2026-12-24-payee-signup-minimum-price-job-results.md`, item 2 (OD-W6-05, FD-12), with the answers of 2026-12-26 (`owner-decision-2026-12-26-six-answers.md`, answers 3 and 4, on branch `req/operations-incident-cases` until it merges). Not a catalog requirement. Review tier **HIGH** (money).
**Branch:** `req/minimum-job-price-placeholder`, from `origin/main` at `75829c44e`.
**No amount is decided.** This change sets none, in code or in any environment.

## What exists

| Topic | Fact |
| --- | --- |
| The quote | The technician's price on a scope version: `ConfirmScope` and `RequestScopeChange` (`domains/service-execution/src/application/commands/technician-commands.ts`, OD-W6-04 option A). No other command writes a price, and no contractor screen makes one |
| Who may see it | Only the request's creator and the job's technician (OD-SVC-006-03 option C); no event carries the lines |
| Policies with versions | Values are parameters of a version that is entered, approved by a second person and activated per environment (ADR-0010 PE-17, PE-22). `commerce.platform-fee` answers "not configured" with no active version, and so does `service.completion-evidence` |
| Placeholders in Production | A composition passes the interim value outside Production only (`interimSignoffStatementVersion`, `interimAgreementVersion`) and the domain refuses without it |

## Decisions (recommended option taken under the part-owner's standing instruction)

| # | Decision | Why |
| --- | --- | --- |
| D-1 | Service Execution owns the rule: policy `service.minimum-job-price`, parameters `minimumAmountMinor` (integer), `currency` (string), `placeholder` (boolean) | It owns the price and the two commands. Commerce would see a price only after the homeowner approved it |
| D-2 | The policy says whether a usable minimum is in force; the domain compares the exact total with it (`compare` of `@fixora/money` on minor units, the total only). The price is **not** in the policy context | The `commerce.platform-fee` model. A recorded decision is readable by staff, who may not read the price |
| D-3 | **No active version: no minimum applies and the price is accepted**, in every environment. The audit row says that none was in force | The decision of 2026-12-24 ("with no approved amount no minimum applies"); the answers of 2026-12-26 did not change it. The first build of this branch refused instead; it was corrected on 2026-12-26 before review |
| D-4 | A version with `placeholder: true` acts outside Production only: the composition passes `acceptPlaceholderValues` everywhere else, absent means refused, and the policy denies with `PLACEHOLDER_NOT_FOR_RELEASE`. Active in Production, it refuses every price (`SERVICE_MINIMUM_PRICE_NOT_USABLE`) until a person corrects or retires it | A sample value can never act as an approved one. It needs two people to activate it, so it is a mistake to be seen, not a missing amount |
| D-5 | Below the minimum: `SERVICE_PRICE_BELOW_MINIMUM` with the minimum and whether it is a placeholder; nothing is written | The contractor's technician has to see why |
| D-6 | An active version with zero, a negative or fractional minimum, a bad currency code, an undecided value, or a currency other than the price's: `SERVICE_MINIMUM_PRICE_NOT_USABLE`. A policy source that fails: the retryable port error | A fault is never read as "no minimum" (`isNoActiveVersion` tells the two apart) |
| D-7 | The check runs after the actor, version, repeat and scope rules and before the first write of the scope version. A repeat of an accepted request answers as before and is not judged again | An accepted price stays accepted when the minimum later rises. The homeowner's approval of a pending change is not judged again either: the price was valid when it was made |
| D-8 | "Too small to cover the card fee" is the same block. No card fee is invented or computed | Answer 4 names no rule; the minimum has to be chosen high enough |

## Files

Policy, context schema and definition snapshot; the gate in `minimum-price.ts`; two error codes; the API contract of the four scope operations; both deployables' policy lists; the technician's two scope screens; the test worlds; specification amendment, the wave 6 register and the Staging runbook. No migration, event or permission.

## Tests

Policy values; exact amount, one cent below, one cent above, two lines that reach it only together, the largest amount; no version, placeholder in Production and outside, wrong currency, zero; port failure and an answer about another policy; a lower price on a scope change; a raised minimum with a pending change and with a repeated request; a retry with a corrected price; the technician's screens.

## Before live money (open)

The amount, and whether it differs by trade or market (owner). Until an approved version is active, no minimum applies, so a job too small to cover the card fee is not blocked in Production.
