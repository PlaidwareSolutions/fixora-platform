# ADR-0001 — Provider SDK boundaries and server-only adapter entries

**Status:** Proposed
**Date:** 2026-10-31
**Owners:** platform/adapters / Fixora architecture governance
**Decision authority:** Human founder/architecture approval required; no implicit acceptance.
**Base:** `main` at `4af752ad943a4278d50d1cf0589e34399a53a475`.
**Related requirement:** `FIX-PLAT-008`.
**Linked planning document:** `docs/implementation/FIX-PLAT-008-plan.md` on separate `req/FIX-PLAT-008-phase1-current-main` branch, not bundled with this ADR.

## Context and authority

The Architecture Constitution section 14 requires provider SDK isolation and replaceability; section 30 encourages executable architecture checks and section 31 escalates material architecture choices. The Day-4 architecture states that business logic must depend on Fixora interfaces rather than provider SDKs. Repository & Workspace Specification section 6 forbids controller-to-provider-SDK and client-to-secret imports. FIX-PLAT-008 owns conventions and test fakes, not real provider selection.

A prior proposed provider-boundary ADR (PR #45) was historically merged, but its content was removed from active `main` by the **intentional** PR #59 rollback. That decision is respected: this is a **new, independently reviewable proposal**; historical approval does not automatically accept it and it does not restore the old ADR or old implementation.

Current `@fixora/platform-database` is an existing server-only package with a root export and working `pg` adapter. Forcing it behind `./server` would break its present contract. The architecture scanner already parses import edges and distinguishes workspace, third-party and built-in imports, but provider-specific runtime import policy is not yet fully enforced.

## Proposed decision — subject to explicit human acceptance

1. **Shared mechanism only.** Create a vendor-neutral `@fixora/platform-adapters` module for port/test-fake conventions. A concrete adapter remains owned by its platform capability (AI, payment, notification, storage or another provider-owning integration), not a centralized shared registry and not a business domain. Domain operations consume normalized Fixora capability ports; adapters consume SDKs.
2. **New `./server` boundary.** All **new concrete** runtime provider adapter capabilities expose vendor bindings through an explicit `./server` entry and keep browser-safe contract exports separate. No new server runtime must be reachable from the package's browser-safe root. No `./server` migration is required for existing `platform/database`.
3. **File-level SDK registration.** Every permitted provider SDK import records (a) exact dependency package/specifier, (b) owning platform capability, (c) allowed source file paths, (d) browser/server designation, and (e) written reason/test coverage. Paths and imports are code-reviewed together. Registrations must not expand by wildcard to a whole domain, controller, backend app, or platform tree.
4. **Static scope.** Deny provider SDK imports from all 13 domain source trees, all five browser-client trees, and controller modules. Scan the three backend deployables (`apps/api`, `apps/worker`, `apps/ai-worker`), the currently populated eight platform packages (`config`, `errors`, `observability`, `database`, `auth`, `audit`, `policy`, `feature-flags`) and the new `adapters` mechanism. Any additional platform package is brought into scope when introduced. The set names scan ownership, **not** a blanket permission to import SDKs.
5. **Classification.** Runtime third-party imports in scanned non-adapter sources must be classified against an explicit reviewed dependency set. Unclassified runtime modules are a scan failure needing review, not automatically allowed; Node.js built-ins and internal workspace modules are distinguished and are not presumed SDKs. Tests and dev-only tools (for example Vitest) are classified by test context and may not create production exceptions. Type-only imports are considered for architectural coupling even if erased from JS.
6. **Legacy non-expanding database exception.** The sole grandfathered concrete runtime adapter is the existing `pg` import in `platform/database/src/pg-driver.ts`; existing database test and test-support `pg` uses are treated individually as *test-only* evidence, not runtime permission. Preserve the package's server-only root and current public API, including `createDatabase` and transaction contracts. No extra `pg` file, new SDK, root-export migration, or broader database permission is inferred.
7. **Fail closed.** Implement as an extension of the existing TypeScript AST/graph scanner; classify import forms including static, re-export, type-only, require and string-literal dynamic imports. Unanalysable dynamic imports, missing exports and unknown workspace targets remain `ARCH_SCAN_FAILED` or a distinct registered diagnostic; never silently pass. Browser transitive checks continue to enforce `ARCH_BROWSER_SERVER_IMPORT`. Use a dedicated stable code for provider-boundary violations.
8. **Scope discipline.** This ADR establishes package/import enforcement policy only. It does not select any vendor, make commercial/AI/safety decisions, choose retry/timeout parameters, add a deployable, store or queue, add a business integration, activate Claude, or authorize Phase 2.

## Explicitly evaluated alternatives

| Alternative | Outcome |
| --- | --- |
| One central package containing every concrete vendor adapter | Rejected in the proposal: obscures capability ownership and encourages unrelated SDK dependencies |
| Only document adapter conventions; do not enforce import boundaries | Rejected in the proposal: fails to give reliable negative evidence for forbidden imports |
| Require existing `platform/database` to move its root export to `./server` | Rejected in the proposal: disruptive API change unrelated to this requirement |
| Ban every third-party module across all packages | Rejected: confuses ordinary runtime libraries and test tools with vendor SDKs |
| Automatically restore historical PR #45 ADR | Rejected: contradicts intentional rollback governance |
| Allow every backend platform package to import any SDK | Rejected: would create an unbounded exception undermining isolation |

## Consequences and migration boundary

**Benefits:** explicit capability ownership; runtime-vs-browser separation for new adapters; deterministic detection of forbidden SDK imports; documented exceptions and traceability; replaceability test proofs.

**Costs:** a curated package/file classification registry; new scanner fixtures; source inventory refresh when adding a package; maintenance of explicit exports maps and fake interfaces.

**Compatibility:** Existing `platform/database` contract is preserved. The proposal introduces no runtime implementation and no migration. Future concrete provider packages must implement and test their own adapters and use `./server` after this ADR is accepted.

## Pre-acceptance proof obligations

Before claiming this policy is enforced, independently regenerate the import inventory from the then-current `main`; map runtime and test-only third-party imports; record the exact `pg` files actually present. Old inventory counts from `de82920` are historical, **not current scan evidence**.

Unit/fixture tests must prove:
- a domain or controller SDK import fails with file and specifier;
- a file-scoped authorized concrete adapter import passes;
- an unregistered file or unknown third-party runtime import fails;
- existing `pg` runtime and its test-only imports remain valid while any expanded `pg` import fails;
- test-only dependencies do not create production permissions;
- browser-to-server transitive imports fail; and
- ambiguous imports or scan failures cannot silently pass.

The exact implementation file set and tests belong to the separately reviewed FIX-PLAT-008 plan and will be measured against its eventual approved implementation SHA. Nothing in this ADR proves existing CI implements these tests.

## Governance and adoption

This document remains **Proposed** unless an explicit human decision accepts it and a separately authorized merge places it on `main`. Independently reviewing or merging the Phase 1 plan does not accept this ADR. Human acceptance of this ADR does **not** authorize Phase 2 work: a separate FIX-PLAT-008 phase gate still applies.

If rejected, replace it with a narrower proposal or revise the Phase 1 plan to avoid its disputed enforcement choices. If accepted, convert the status to `Accepted` only as part of the separately authorized adoption process, preserving an auditable decision and approval identity.

**No application code, runtime provider, root export migration, deployable, database schema, CI rule or approval is implemented by this proposal.**
