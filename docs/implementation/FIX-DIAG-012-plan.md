# FIX-DIAG-012 - Implementation Record (Diagnosis & AI: the AI provider cost record and its staff read)

**Requirement:** `docs/requirements/wave-9/FIX-DIAG-012.md` (completed by this pull request, #671). Wave 9, unnumbered row before 14, P1, owner `diagnosis-ai`. Review tier **HIGH** (a migration, the AI worker's path, a money-like figure).
**Branch:** `claude/project-thread-34vzjk`, on the pull request that adds the row (#666).
**Plan gate:** the owner removed the plan-approval gate (2026-10-31); every recommended option below is adopted and built, marked **lead-adopted**. The lead may overturn any in review.
**Binding:** OD-W2-12 ($50 monthly, monitored, never a hard stop), ADR-0016, ADR-0018 M-18 (internal vendor spend in whole micro-US-dollars), FIX-DIAG-007 D-8, P2-3 and P2-9, OD-W9-17 and OD-W9-06 A (`platform_admin` only), the decision record `docs/01-business/founder-decisions/owner-decision-2026-12-02-g-mgmt-007-1-ai-evidence-reads.md`.

## 1. Check before building (facts read on the branch)

| Source | Finding |
| --- | --- |
| The worker | `apps/ai-worker/src/analysis/orchestrator.ts` reads the usage and the cost of every provider answer before it judges the answer, and adds them to `diagnosis.ai_usage_units`, `diagnosis.ai_cost_micro_usd` and `diagnosis.ai_unpriced_calls`. A malformed cost (negative, fractional, not a number) is treated as no cost. Nothing is stored |
| The versions | The worker knows the three version ids of the active rollout it sent as (FIX-DIAG-011); a scripted provider in a test may have none |
| Staff routes | `ai-rollout.read` guards `listAiVersions` and `listAiRollouts`; `platform_admin` only |
| The ceiling | $50 a month (OD-W2-12), in no code and no policy: FIX-DIAG-007 monitored the counter by hand |
| Retention | `platform/retention` lists every Diagnosis table; the rollout table's class is deferred to G-DIAG-RET-1 |

No ADR, no event, no new permission, no new error code. One expand migration, one worker-only command, one additive staff read.

## 2. Decisions (all lead-adopted)

| # | Decision | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | What a row is | One billed provider answer: the reported input and output units, the cost in whole micro-US-dollars (null when the price list has no price), the instant, and the three version ids the send ran as (all three or none). The model version names the provider and the model, so neither is repeated as text | A provider or model name column (a second source of the same fact); a monthly total row (an update on every call, and a lost update loses money) |
| D-2 | What a row is not | No case, no person, no content, no request id. A cost is owed whatever became of the analysis, and a row that names no household needs no erasure work. Append only: the table refuses an update, a delete and a truncate | A case id (it would make an internal cost table personal data for no reader) |
| D-3 | The writer | `RecordAiProviderCall`, a Diagnosis command only the registered `diagnosis.ai-worker` actor may call. No audit row and no event: the row is the record and names no person. The command is idempotent on the id it is given (a repeated write of one id records nothing new); the worker writes each call once under a fresh id and does not retry | The worker writing the table itself (a table write outside the owning domain) |
| D-4 | When the worker writes | Once per answer that reported usage, straight after the counters and before the answer is judged, in its own transaction. A malformed answer is billed and recorded. A write that fails, or is not done within 2 seconds (`AI_COST_RECORD_TIMEOUT_MS`; the case's lease is held), is counted (`diagnosis.ai_cost_record_failures`) and logged with its id, its units, its cost and the kind of failure, and the analysis goes on: the counter still holds the spend | Writing inside the transaction that records the analysis (a refused or skipped analysis would lose the cost); retrying the write (a slow database would hold the case's lease) |
| D-5 | The read | `GetAiCost` for one calendar month in UTC (`month=YYYY-MM`; absent, the current month): calls, unpriced calls, input and output units, the summed cost, and the ceiling. Sums only. A month with no call answers zeros. No verdict: the ceiling is monitored, never enforced, and an unpriced call makes the sum a floor, so the reader sees both figures | A day or call listing (no reader yet); an "over the ceiling" flag (a judgement the unpriced count can falsify) |
| D-6 | The ceiling | `AI_MONTHLY_COST_CEILING_MICRO_USD = 50_000_000`, the decided OD-W2-12 figure, as one constant in the domain. A changed ceiling is a new owner decision and a one-line reviewed change | A policy key (governed change for a figure nothing enforces); an environment variable (a figure the owner decided, not a deployment's choice) |
| D-7 | Permission and audit | `ai-rollout.read`, held by `platform_admin` only; its description now names the cost read. A plain read: no recent sign-in, no audit row (no person, case or call is in the answer) | A key of its own (a migration and a seed for no separation of duty) |
| D-8 | Environment | The record is this environment's database, so the read is this environment's cost. One provider account billed across environments is the sum of their reads; nothing here joins them | An environment column (each database holds one) |
| D-9 | Retention | Class `diagnosis-ai-provider-call`, deferred with the other Diagnosis classes (G-DIAG-RET-1). No period is invented | A period chosen here |
| D-10 | Index | `recorded_at`, the range the monthly read sums | None (a scan of every call ever billed, monthly, for ever) |
| D-11 | The architecture guard | `ARCH_MONEY_COLUMN_TYPE` reports a column with `cost` in its name that is not `*_minor`. The stored AI cost is not minor units of a currency and keeps the `_micro_usd` name ADR-0018 M-18 fixes, so it is one entry on the governed allowlist M-15 provides (`MONEY_COLUMN_ALLOWLIST`, the exact `schema.table.column`, exempt from the name only and only as a `bigint`). No ADR change: M-15 names the AI cost of M-18 as the allowlist's first entries | Renaming the column to a word the guard does not know (it would hide a cost from the guard); calling it `*_minor` (it is not minor units, and would demand a currency column for a fixed-unit figure) |

## 3. What is built

- Migration `0140_diagnosis-ai-provider-calls.sql` (`diagnosis.ai_provider_calls`; renumbered from 0139 at merge), the table in the test database's list, the retention class.
- `aiProviderCallRepository` (`record`, `totals`), `recordAiProviderCall`, `getAiCost`, the constant; exposed as `application.commands.recordAiProviderCall` and `application.queries.getAiCost`.
- The worker's write and its failure counter (`apps/ai-worker/src/analysis/orchestrator.ts`).
- One entry on the money-column allowlist of the architecture suite (D-11), with its tests.
- The route `GET /api/v1/manage/ai-cost` (`getAiCost`), the published contract (`AiCostResponse`), the generated client and the route pins.

## 4. Acceptance criteria and their evidence

| Criterion | Evidence |
| --- | --- |
| Every billed answer, a malformed one included, leaves one record with its units and cost; no price leaves no cost and is counted unpriced | `orchestrator.part2.test.ts` (one record per answer with a fresh id; unpriced and malformed cost as null; a malformed answer recorded; nothing sent or no usage, nothing recorded); `orchestrator.integration.test.ts` (the row on a real database); `ai-cost.integration.test.ts` (priced and unpriced summed) |
| A failed write does not fail the analysis and is counted | `orchestrator.part2.test.ts`: the analysis is recorded, the failure counter is 1, the warning holds the cost and no case id |
| The read returns a month's cost, calls, unpriced count and the ceiling; an empty month returns zeros | `ai-cost.integration.test.ts` (the UTC bounds at the first and last instant, December into January, the clock's month); `diagnosis-ai-cost.integration.test.ts` over HTTP |
| No case, person or content; no update or delete | The migration's columns; `ai-cost.integration.test.ts` (update, delete and truncate refused; the versions all or none); the worker test (no case or user id in a stored call) |
| Only the permitted role | The Diagnosis matrix (31 routes by its actor kinds); the operations agent and no session refused in `diagnosis-ai-cost.integration.test.ts` |

## 5. Gaps and limits

- **G-DIAG-012-1.** A call whose record could not be written is in the counter and the log, not in the read: the read is a floor in that case, as it is for unpriced calls. The failure counter says when. A write given up on, or one whose commit is unknown, may still have been stored: the warning carries the id of the write, so look it up before adding its figures to a month by hand.
- **G-DIAG-012-2.** The record holds every answer that reported usage, not every call the provider bills. A call that is billed but never answers (a timeout after the provider did the work), and an answer the adapter cannot parse, report no usage and are in neither the counter nor the record; each such attempt may be retried and billed again. This is FIX-DIAG-007's known gap N-2, unchanged; the provider's invoice is the authority.
- **G-DIAG-012-3.** Calls made before this row are not backfilled (out of scope).
- The read is per environment (D-8).
- A month whose sums pass 2^53 is refused rather than rounded (not reachable at these prices).

## 6. Hand-offs

- **H-1, FIX-MGMT-007 Part 2:** call `getAiCost` (optionally `month=YYYY-MM`); show `cost_micro_usd` beside `monthly_ceiling_micro_usd` and say when `unpriced_calls` is above zero that the cost is a floor.

## 7. Independent review (tier HIGH, 2026-12-02)

No blocker. One major and six minors; all answered in this pull request.

| # | Finding | Answer |
| --- | --- | --- |
| M-1 | No test proved the version ids reach the stored record | A worker unit test (the versions of the send are on the record) and the real-database test now asserts the three columns |
| m-1 | The write was unbounded while the case's lease is held | Given up on after 2 seconds and counted; a test with a write that never returns |
| m-2 | The failure's kind was discarded | The warning carries the error code or class name, never its message; asserted |
| m-3 | A commit of unknown outcome was logged as not recorded | The warning says "may not be recorded" and carries the id of the write (G-DIAG-012-1) |
| m-4 | The idempotency claim had no caller that repeats an id | The id is made once outside the transaction and logged; the wording says the command is idempotent and the worker writes once (D-3) |
| m-5 | "Every billed answer" was more than the code delivers | The criterion and G-DIAG-012-2 say "every answer that reported usage"; the unparseable answer is named |
| m-6 | Fixed months with exact counts in an append-only table | Kept: each integration run builds its database anew (the suites were run repeatedly); the months are far in the future so the clock's month never collides |
| nits | Import order; a comment on the query check; the 2^53 limit; the record's header | Done |

