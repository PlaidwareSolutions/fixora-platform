# FIX-PLAT-008 — Phase 1 integration smoke-test plan (non-authoritative)

**Phase:** 1, plan review only.
**Status:** INCOMPLETE TEST FIXTURE — not approved for implementation.
**Requirement:** `docs/requirements/wave-0/FIX-PLAT-008.md` (currently READY).
**Trusted main baseline:** `4af752ad943a4278d50d1cf0589e34399a53a475`.
**Branch:** `test/phase1-evidence-smoke-20261031`.
**Purpose:** Test the newly merged GitHub evidence collector and OpenAI review end-to-end, NOT seek approval of the provider-adapter implementation.

## Objective and restricted scope

This test verifies that the independently executed Phase 1 workflow (1) checks a pinned commit and Git blob, (2) reports its merge base and plan-only changed paths, (3) reads the authoritative dependency of FIX-REPO-003 from trusted main and checks it against the Wave 0 sequence, (4) records existing ADR file paths without interpreting rolled-back approvals as current policy, (5) attaches `phase1-evidence.json` and `phase1-review.json` when the OpenAI API succeeds, and (6) preserves the human Phase 2 gate.

The smoke-test branch deliberately adds only this Markdown file. It must not change application code, the requirement status, an ADR, a CI policy, the worker's state, or an existing `req/FIX-PLAT-008` branch.

## Technical direction under discussion — not approved here

The requirement calls for reusable provider adapter conventions and test fakes. A future, fully specified implementation plan may propose typed outbound ports and injected adapters, scoped vendor SDK imports at provider-specific boundaries, finite timeout/cancellation behavior, error classification, and fake adapters for deterministic tests. Client-facing code must not load server credentials or vendor SDKs.

Previous discussions considered dedicated `./server` entries for new concrete adapters and retaining the existing database package's historical server-only API. Those are **historical planning decisions**, not proof of an active accepted ADR following the intentionally merged repository rollback. A fresh implementation plan must reconcile these against the current Architecture Constitution, domain and platform specifications, and any ADRs actually present on trusted main.

## Known incompleteness and explicit human decisions

This smoke-test file does **not** define final interface signatures, file-level provider registry entries, timeout parameters, test fixtures, validation commands, migration compatibility, security controls, or a complete failure matrix. It must therefore **not** receive Phase 2 implementation authorization based on its review.

A later human decision is needed on whether to re-propose an ADR for the server-entry and SDK-boundary policy against current main. No ADR from rolled-back changes is treated as currently merged.

## Evidence expected from the reviewer

1. The trusted-main SHA, reviewed SHA, parent(s), merge base, and exact plan blob SHA-256 are correctly included.
2. `changed_paths_from_merge_base` contains exactly `docs/implementation/FIX-PLAT-008-plan.md` and `only_plan_changed` is `true`.
3. The declared prerequisite FIX-REPO-003 is `DONE` in trusted-main requirements and agrees with the Wave 0 execution sequence.
4. Missing implementation detail and unresolved current-main governance are reported rather than guessed or silently approved.
5. Neither the OpenAI workflow nor the local Claude worker is permitted to start Phase 2 based on this smoke-test review.

**Stop condition:** Human examines both attached JSON artifacts and confirms provenance, limitations, and review recommendation. After that, retire this smoke-test branch. It is not a substitute for an actual Phase 1 plan.
