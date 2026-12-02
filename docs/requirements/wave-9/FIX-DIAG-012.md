# FIX-DIAG-012 - Diagnosis & AI: AI provider cost record and its staff read

**Status:** DONE
**Wave:** 9 - Growth and Intelligence
**Sequence:** unnumbered row, before 14 (added on 2026-12-02 under the owner's standing rule, gap G-MGMT-007-1; see `docs/execution/wave-9/execution-sequence.md`).
**Priority:** P1
**Owner:** diagnosis-ai
**Participating domains:** Diagnosis & AI (the record and the read); the AI worker (`apps/ai-worker`) as the only writer
**Client applications:** none in this row (Management reads it in FIX-MGMT-007 Part 2)
**Dependencies:** FIX-DIAG-002, FIX-DIAG-005, FIX-DIAG-007, FIX-DIAG-011, FIX-ID-005, FIX-SEC-003
**Required reading:** Diagnosis & AI Domain Specification (`docs/04-domains/03-diagnosis-ai.md`); ADR-0016 (the provider and the $50 monthly ceiling); ADR-0018 (money representation); the FIX-DIAG-007 record (`docs/implementation/FIX-DIAG-007-plan.md`, D-8, P2-3, P2-9); the FIX-DIAG-011 record (the staff routes and permissions this read sits beside); `docs/execution/wave-9/founder-decisions-needed.md` (G-MGMT-007-1); `docs/01-business/founder-decisions/owner-decision-2026-12-02-g-mgmt-007-1-ai-evidence-reads.md`

> Added on 2026-12-02 by the decision on gap G-MGMT-007-1 (the engineering recommendation), taken under the owner's standing rule. Sections left at "Set by the plan" are decided when it is planned. No founder, legal or commercial value is invented here: the ceiling is the decided OD-W2-12 figure.

## Business Objective

Let an authorized administrator read what the AI provider has cost in a calendar month beside the $50 monthly ceiling (OD-W2-12), from a record the platform owns. Today the cost exists only as the telemetry counter `diagnosis.ai_cost_micro_usd`: no stored record, no staff route, so the figure cannot be shown or audited.

## User / Actor

Staff holding the AI rollout read permission (`platform_admin` only, OD-W9-17); the AI worker's registered system actor as the only writer.

## Preconditions

- FIX-DIAG-007 Part 2 (the price list and the cost of a call) and FIX-DIAG-011 (the AI staff routes) are DONE.

## Primary Flow

1. An expand migration adds an append-only table of billed provider calls to `diagnosis`: the instant, the model, prompt and rule versions the send ran as (the model version names the provider and the model), the input and output units and the cost in whole micro-US-dollars (ADR-0018; absent when the price list has no price for the call). It holds no case, no person and no content.
2. The AI worker records one row for every answer the provider billed, usable or not, through a Diagnosis command, beside the counter it already keeps.
3. A staff read answers, for one calendar month (UTC), the recorded cost, the number of calls, the number of unpriced calls and the monthly ceiling.

## Business Rules / Invariants

- The ceiling is monitored, never a hard stop (FIX-DIAG-007 P2-9): no call is refused or delayed for cost.
- Recording a cost never fails the analysis it belongs to, and never changes a case. It is one short write before the answer is judged, never retried and given up on after 2 seconds.
- The record is written once: no update, no delete outside a retention rule the plan sets.
- Money is whole micro-US-dollars, never a fraction (ADR-0018).

## Policy Decisions

None.

## Authorization

Server-side; the existing AI rollout read permission `ai-rollout.read` (`platform_admin` only; plan D-7). Cross-role refusals are negative-tested.

## API Contracts

One additive staff read: `GET /api/v1/manage/ai-cost` (`getAiCost`), optional `month=YYYY-MM` (UTC; absent, the current month), answering `AiCostResponse` (plan D-5). Contract and generated client updated with it.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

One expand migration (the cost record), taking the next free migration number on `main`, with its retention class.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

The command is idempotent on the id of the call; the worker writes each call once and does not retry. No audit row: the record names no person and the read is sums only. A failed write of the record is counted (`diagnosis.ai_cost_record_failures`) and logged with its figures, never silent. No ops fallback: the provider's invoice stays the authority (plan section 5).

## Acceptance Criteria

- [x] Every provider answer that reported usage, a malformed one included, leaves one record with its units and cost; an answer with no price leaves a record with no cost and is counted as unpriced.
- [x] A failed write of the record does not fail the analysis and is counted.
- [x] The staff read returns a month's cost, call count, unpriced count and the ceiling; a month with no call returns zeros.
- [x] The record holds no case, person or content, and cannot be updated or deleted by the application.
- [x] Only the permitted staff role reads it; every other role is refused.

## Tests

The worker's record on the fake provider and on a real database, the read's months and boundaries, the route over HTTP, the authorization matrix (plan section 4).

## Out of Scope

- Any hard stop, alert or budget enforcement.
- The Management screen (FIX-MGMT-007 Part 2).
- Backfilling calls made before this row.
- Production.

## Hand-offs Carried In

- G-MGMT-007-1 (`docs/execution/wave-9/founder-decisions-needed.md`).

## Open Decisions

None new. OD-W2-12 is decided ($50 monthly, monitored).

## Definition of Done

Independent review at the tier the plan assigns, CI on the exact head, completion record; the completing pull request sets DONE in its own diff.
