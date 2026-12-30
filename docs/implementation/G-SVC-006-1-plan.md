# G-SVC-006-1 - Phase 1 plan: a price below the minimum job price is refused

**Work item:** the block decided in `docs/01-business/founder-decisions/owner-decision-2026-12-24-payee-signup-minimum-price-job-results.md`, item 2 (OD-W6-05, FD-12), with the answers of 2026-12-26 (`docs/01-business/founder-decisions/owner-decision-2026-12-26-six-answers.md`, answers 3 and 4). Not a catalog requirement. Review tier **HIGH** (money).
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
| D-4 | A version with `placeholder: true` acts outside Production only: the composition passes `acceptPlaceholderValues` everywhere else, and the policy denies with `PLACEHOLDER_NOT_FOR_RELEASE`. A value that waits for a decision (`unresolved`) sets no minimum anywhere. Trust & Risk refuses to approve or activate either in Production (`POLICY_TEST_VALUES_NOT_PERMITTED`, the rule that already stops `TEST_` values). If one is active all the same, it counts as no approved amount: D-10 and D-11 | The decision of 2026-12-24: without an approved amount no minimum applies. The first build refused every price here; changed in review |
| D-9 | The policy is asked with the geography stored on the service request at the booking, through the Fulfillment port. If that area is not known, a version without an area still applies. Without one the price is refused only while a minimum is in force somewhere, because nobody can say whether it is the one of this job; with none anywhere no minimum applies | The first build asked without an area, so an approved minimum for one country was ignored in silence. The second refused an unknown area even when nothing was approved anywhere |
| D-10 | A placeholder hides no approved minimum: the version of the next wider area is asked, level by level, up to the version for everywhere. Without one the price passes, and the audit row names the version of the job's own area and says `PLACEHOLDER_NOT_APPLIED` | The policy engine answers one version per area (ADR-0010 PE-5) and is not changed. Every question is a recorded decision, so such a price records up to five |
| D-11 | Staff get one open record per placeholder version on the list of failed jobs (the G-COM-002-31 mechanism), in the transaction of the price. An accepted price closes the records of versions that are no longer in force, and no other price closes one | One record for all versions was closed by a price of another country. The versions in force come from `listActivePolicyValues`, a new read of the Trust & Risk facade for allowlisted policies, which D-9 needs too |
| D-12 | The refusal of a value that waits for a decision holds only for a policy with the `placeholder` parameter, so today only for this one | Other policies rely on such a version being in force: incident reasons, complaint categories, claim outcomes, technician compliance, the deletion veto window, matching and the safety check document that the command then fails closed, ADR-0010 describes it, and a gauge counts the active ones |
| D-5 | Below the minimum: `SERVICE_PRICE_BELOW_MINIMUM` with the minimum and whether it is a placeholder; nothing is written | The contractor's technician has to see why |
| D-6 | An active version with zero, a negative or fractional minimum, a bad currency code, or a currency other than the price's: `SERVICE_MINIMUM_PRICE_NOT_USABLE`. A policy source that fails: the retryable port error | A fault is never read as "no minimum" (`isNoActiveVersion` tells the two apart). A placeholder is D-4, not this |
| D-7 | The check runs after the actor, version, repeat and scope rules and before the first write of the scope version. A repeat of an accepted request answers as before and is not judged again | An accepted price stays accepted when the minimum later rises. The homeowner's approval of a pending change is not judged again either: the price was valid when it was made |
| D-8 | "Too small to cover the card fee" is the same block. No card fee is invented or computed | Answer 4 names no rule; the minimum has to be chosen high enough |

## Files

Policy, context schema and definition snapshot; the gate in `minimum-price.ts`; two error codes; the API contract of the four scope operations; both deployables' policy lists; the technician's two scope screens; the test worlds; specification amendment, the wave 6 register and the Staging runbook. Fulfillment's `requestFacts` also answers the stored policy scope. One additive facade read in Trust & Risk and a server-side reading of the cause of `POLICY_UNRESOLVED` in the policy package. No migration, event or permission.

## Tests

Policy values; exact amount, one cent below, one cent above, two lines that reach it only together, the largest amount; no version, placeholder in Production and outside, wrong currency, zero; port failure and an answer about another policy; a lower price on a scope change; a raised minimum with a pending change and with a repeated request; a retry with a corrected price; the technician's screens; an amount that waits for a decision; a placeholder under a wider minimum; an unknown area with and without a minimum somewhere; the record per version. With the real Trust & Risk as Production composes it: `apps/api/src/service-minimum-price.integration.test.ts`.

## Before live money (open)

The amount (owner). It can differ by market, and by trade since C-10 (`docs/implementation/C-10-minimum-price-by-trade-plan.md`). Until an approved version is active, no minimum applies, so a job too small to cover the card fee is not blocked in Production.

**A partly known area (gap).** A request that stores a country and a state but no market is not matched with a minimum of a market, so none applies to it. Booking needs a service region, so this needs older or damaged data.

**A job approved below a minimum that is set later (owner).** Its accepted price stays. But a scope change is a new price, so it has to reach the new minimum: a job approved at 40 before a minimum of 50 cannot be changed to 40 or 45, only to 50 or more, also when the work gets smaller. Nothing decides whether such a job keeps the old rule. This change records the question and does not alter the behaviour; a test holds it as it is.
