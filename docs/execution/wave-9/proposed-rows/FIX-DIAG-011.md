# FIX-DIAG-011 - Diagnosis & AI: version registration and AI rollout record

**Status:** PROPOSED (correction W9-C5; not in the catalog)
**Wave:** 9 - Growth + Intelligence (proposed)
**Sequence:** none until added; would start early in lane B' (depends only on merged work) and precede FIX-MGMT-007.
**Priority:** P1 (proposed)
**Owner:** diagnosis-ai
**Participating domains:** Diagnosis & AI
**Client applications:** - (used by FIX-MGMT-007)
**Dependencies:** FIX-DIAG-002, FIX-DIAG-005, FIX-DIAG-007, FIX-ID-005, FIX-SEC-003, ADR-0016; OD-W9-17
**Required reading:** `domains/diagnosis-ai/src/application/commands/versions.ts`; `apps/ai-worker/src/analysis/real-provider/config.ts`; `apps/ai-worker/.env.example`; Wave 2 amendment A-2 (`docs/execution/wave-2/execution-sequence.md`); Day-4 target architecture section 19; ADR-0016; `docs/execution/wave-9/outline.md`; `docs/execution/wave-9/founder-decisions-needed.md`

> Early draft of a **proposed** row (Wave 9 outline section 2.6 and section 8). **PROPOSED: no catalog row exists and the founder has not approved it.** It lives here, not under `docs/requirements/`, because a requirement file with no catalog row fails the progress metrics. If the founder approves its correction, the catalog row is added and this file moves to `docs/requirements/wave-9/` as a DRAFT, then READY with the sequence. No founder, legal or commercial value is invented here: every unknown is an `OD-W9-nn` stub in `docs/execution/wave-9/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Register model, prompt and rule versions through governed commands and record which versions run where, so that an AI change is audited and reversible. Today "No command of the specification creates model, prompt or rule versions" and `REVIEWED_VERSIONS` is empty (`versions.ts`); the AI worker takes the version ids from environment variables (`config.ts`).

## Primary Flow

1. Register-version commands for `ModelVersion`, `PromptVersion` and `RuleVersion` (closes A-2), audited, idempotent on the existing unique keys (`0021_diagnosis-foundation.sql`).
2. An audited rollout record: the active versions per environment (and, only if OD-W9-17 allows, per market or percentage); rollback as a new record.
3. The AI worker reads the active rollout; `DIAGNOSIS_AI_PROVIDER=none` stays the switch-off; an unreadable rollout fails closed (no analysis, a person reviews).
4. Routes `GET`/`POST /api/v1/manage/ai-rollouts` (API and Contract Specification).

## Business Rules / Invariants

- No rollout removes human review or the deterministic safety rules (Constitution section 11).
- A provider change is not a rollout: it is a founder decision with its own ADR (ADR-0016).
- Model version changes need the approval OD-W9-17 decides (question 7 of the Wave 9 round, an ask with no engineering recommendation); only `platform_admin` may register or roll out (the operations-agent role holds no AI permission).
- **ADR-0016 note: the plan decides whether one is needed.** This row moves AI version authority from the owner-sealed AI worker environment (the version ids set at activation) to a record staff can change. The plan states whether that change needs a dated note on ADR-0016 (or an ADR of its own), and records the answer before build; OD-W9-17 stays the founder's either way.

## Out of Scope

The Management screen (FIX-MGMT-007); evaluation computation (FIX-INT-004); feature flags.

## Open Decisions

OD-W9-14, OD-W9-17.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
