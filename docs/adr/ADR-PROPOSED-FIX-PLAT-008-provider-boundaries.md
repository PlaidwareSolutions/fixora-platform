# Proposed ADR — FIX-PLAT-008 provider SDK and server-entry boundaries

- **Status:** Proposed — NOT APPROVED
- **Date:** 2026-10-12
- **Related requirement:** FIX-PLAT-008
- **Decision authority:** Human architecture/founder approval, per Architecture Constitution §31
- **Implementation gate:** No Phase 2 work, package migration, or governance enforcement is authorized by this draft

## Context

Fixora's Architecture Constitution §14 isolates vendor SDKs behind adapters, §30 requires executable architecture tests, and §31 requires an ADR for material architectural changes. The Phase 1 review found that package-level SDK permissions, root-as-server exceptions, and an overly broad or under-specified third-party dependency allowlist could permit vendor coupling. Existing `platform/database` consumes `pg` and must not be silently changed as part of the new convention.

The founder has approved the **direction for Phase 1 planning only**: keep a shared `@fixora/platform-adapters` mechanism, narrow enforcement to relevant backend/platform boundaries rather than the whole repository, require dedicated server entries for new adapters, and defer existing database-package changes until separately justified and approved.

## Proposed decision (subject to human approval)

1. The reusable provider-failure, invocation and fake-control mechanism lives in `platform/adapters` as `@fixora/platform-adapters`. Concrete ports and SDK adapters stay with their capability owners; no vendor or new deployable is selected.
2. A registry identifies exact provider SDK package names/subpaths, owning workspace package, approved **adapter source files** and explicitly listed test-helper roots. Permission is never granted to an entire capability package. Static, type-only, literal dynamic and CommonJS imports are checked; unsupported nonliteral cases fail closed within scanner coverage.
3. Each **new** capability with a concrete provider adapter publishes it via a dedicated `./server` export, regardless of its Node.js preset. Root and `./testing` exports must not import, re-export, or transitively reach concrete adapters, SDKs or secret-bearing configuration. Browser-reachable code may not reach these server exports.
4. Testing-only imports are denied from runtime code by resolved target identity, regardless of spelling: `./testing` package imports, same-package self-references, relative source paths or transitive re-exports.
5. Unknown third-party runtime dependencies in the **three backend deployables** and **specifically enumerated platform-package runtime roots** fail closed unless classified as (a) a registered adapter-file-only provider SDK or (b) a reviewed non-provider library. The baseline inventory and exact file/root list must be attached to this ADR **before approval**. This ADR does not impose a blanket repository-wide dependency allowlist. It does not claim to examine transitive code inside published third-party packages.
6. The requirement introducing each new non-provider library or SDK classification names its owner, reason, module/subpath matching and tests. Any exceptions require documented ownership, justification, expiry or retirement condition, and human review.

## Explicitly unresolved before approval

- Inventory current platform runtime third-party imports; enumerate precise scanned workspace roots and existing non-provider dependencies.
- Inspect `platform/database` exports and every `pg` import. Decide separately between a time-bound narrow legacy exception and a migration owned by its own requirement/ADR. **No placeholder exception value or automatic retrofit.**
- Confirm the scanner's resolver behavior for workspace aliases, TypeScript `.js` path mapping, package exports and unsupported import expressions.
- Assign final classification/exception approval ownership and update procedure.
- Confirm that `platform/adapters` and the dependency governance extension are material changes requiring this ADR; explicitly approve or reject it rather than treating this proposal as policy.

## Alternatives

- **Whole-repository third-party allowlist:** rejected as overbroad and expensive to govern for this requirement.
- **Only a registry of known SDKs:** insufficient for detecting an unregistered SDK introduced into a controller or selected platform runtime package.
- **Backend-only allowlist:** narrower, but leaves unknown SDK imports in relevant platform runtime source unclassified.
- **Root-as-server convention for new Node.js capability packages:** rejected; it weakens the explicit root/adapter separation.
- **Immediate retrofit of `platform/database`:** not authorized; requires evidence of impact and separate human decision.

## Consequences and safeguards

The design improves mechanical detection of controller/SDK and browser/server coupling, but adds a reviewed dependency classification process and scanner maintenance. Verify false positives on existing packages and do not switch on enforcement without a passing baseline inventory and fixtures. Provider mutation timeouts remain `outcome-unknown`, with the wrapper settling independently of provider cancellation; no implicit retry is introduced.

## Approval record

**Pending.** No approver, approval date, exception authorization, merge permission or Phase 2 authorization is asserted. This ADR draft must be reviewed and explicitly approved by the appropriate human authority before being treated as authoritative. An independent Phase 1 review remains advisory.
