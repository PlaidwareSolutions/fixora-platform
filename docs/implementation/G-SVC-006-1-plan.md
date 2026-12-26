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
| D-4 | A version with `placeholder: true` acts outside Production only: the composition passes `acceptPlaceholderValues` everywhere else, and the policy denies with `PLACEHOLDER_NOT_FOR_RELEASE`. Trust & Risk refuses to approve or activate one in Production (`POLICY_TEST_VALUES_NOT_PERMITTED`, the rule that already stops `TEST_` values). If one is active there all the same, it counts as no approved amount: the price passes, the audit row names the version and says `PLACEHOLDER_NOT_APPLIED`, and staff get one open record on the list of failed jobs (the G-COM-002-31 mechanism) in the same transaction. The first price judged without a placeholder closes it | The decision of 2026-12-24: without an approved amount no minimum applies. The first build refused every price here; changed in review |
| D-9 | The policy is asked with the geography stored on the service request at the booking, through the Fulfillment port. If that area is not known, "no active version" proves nothing and the price is refused; a version without an area still applies | The first build asked without an area, so an approved minimum for one country was ignored in silence. Booking needs a service region, so an unknown area is a fault in the data and not a normal case |
| D-5 | Below the minimum: `SERVICE_PRICE_BELOW_MINIMUM` with the minimum and whether it is a placeholder; nothing is written | The contractor's technician has to see why |
| D-6 | An active version with zero, a negative or fractional minimum, a bad currency code, an undecided value, or a currency other than the price's: `SERVICE_MINIMUM_PRICE_NOT_USABLE`. A policy source that fails: the retryable port error | A fault is never read as "no minimum" (`isNoActiveVersion` tells the two apart). A placeholder in Production is D-4, not this |
| D-7 | The check runs after the actor, version, repeat and scope rules and before the first write of the scope version. A repeat of an accepted request answers as before and is not judged again | An accepted price stays accepted when the minimum later rises. The homeowner's approval of a pending change is not judged again either: the price was valid when it was made |
| D-8 | "Too small to cover the card fee" is the same block. No card fee is invented or computed | Answer 4 names no rule; the minimum has to be chosen high enough |

## Files

Policy, context schema and definition snapshot; the gate in `minimum-price.ts`; two error codes; the API contract of the four scope operations; both deployables' policy lists; the technician's two scope screens; the test worlds; specification amendment, the wave 6 register and the Staging runbook. Fulfillment's `requestFacts` also answers the stored policy scope. No migration, event or permission.

## Tests

Policy values; exact amount, one cent below, one cent above, two lines that reach it only together, the largest amount; no version, placeholder in Production and outside, wrong currency, zero; port failure and an answer about another policy; a lower price on a scope change; a raised minimum with a pending change and with a repeated request; a retry with a corrected price; the technician's screens.

## Before live money (open)

The amount, and whether it differs by trade or market (owner). Until an approved version is active, no minimum applies, so a job too small to cover the card fee is not blocked in Production.

**A job approved below a minimum that is set later (owner).** Its accepted price stays. But a scope change is a new price, so it has to reach the new minimum: a job approved at 40 before a minimum of 50 cannot be changed to 40 or 45, only to 50 or more, also when the work gets smaller. Nothing decides whether such a job keeps the old rule. This change records the question and does not alter the behaviour; a test holds it as it is.
