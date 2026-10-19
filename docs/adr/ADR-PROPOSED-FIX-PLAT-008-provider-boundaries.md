# Accepted ADR — safer provider SDK and server-entry boundaries (FIX-PLAT-008)

- **Status:** Accepted
- **Original policy date:** 2026-10-12
- **Acceptance/status reconciliation:** 2026-10-18 (America/Chicago)
- **Authority:** Human project owner, Architecture Constitution §§31–32
- **Architecture approval:** PR #45, merged at `41b27493fedb4eb18d659a824d54c86a294e9d22`
- **Phase 1 acceptance:** PR #47 plan at `0661ba72afc35beb85cef29c8352a490ccb4403e`
- **Implementation gate:** Phase 2 NOT AUTHORIZED; Claude worker activation NOT AUTHORIZED
- **Recorded decision:** [Phase 1 approval record](../../engineering/control/phase1-approvals/FIX-PLAT-008.json)

The filename is retained for stable links. Its former Proposed/unmerged status was stale after
the human-approved merge of PR #45. This status reconciliation does not change the six accepted
policy paragraphs below. Their original blob was `641e9e96995898685f879f98ece6227886f7bd4b`
at that merge. The project owner subsequently stated: “I accept the Phase 1 plan in PR #47.
Resolve the remaining review evidence blockers, you can also merge the PR. but dont start
Phase 2, or activate the Claude worker.” Codex records that direct instruction; this is not an
AI-generated approval or an impersonated GitHub review.

## Context

Vendor SDKs belong behind capability-owned adapters. Provider ambiguity must not become success,
and browser/runtime code must not reach server secrets or testing-only implementations.
The existing database public API is server-only and must be preserved rather than migrated.

## Accepted policy

1. The reusable provider-failure, invocation and fake-control mechanism lives in `platform/adapters` as `@fixora/platform-adapters`. Concrete ports and SDK adapters stay with their capability owners; no vendor or new deployable is selected.
2. A registry identifies exact provider SDK package names/subpaths, owning workspace package, approved **adapter source files** and explicitly listed test-helper roots. Permission is never granted to an entire capability package. Static, type-only, literal dynamic and CommonJS imports are checked; unsupported nonliteral cases fail closed within scanner coverage.
3. Each **new** capability with a concrete provider adapter publishes it via a dedicated `./server` export, regardless of its Node.js preset. Root and `./testing` exports must not import, re-export, or transitively reach concrete adapters, SDKs or secret-bearing configuration. Browser-reachable code may not reach these server exports.
4. Testing-only imports are denied from runtime code by resolved target identity, regardless of spelling: `./testing` package imports, same-package self-references, relative source paths or transitive re-exports.
5. Unknown third-party runtime dependencies in the **three backend deployables** and **specifically enumerated platform-package runtime roots** fail closed unless classified as (a) a registered adapter-file-only provider SDK or (b) a reviewed non-provider library. The text-based baseline inventory and precise candidate roots are attached in [`FIX-PLAT-008-source-import-inventory.md`](./FIX-PLAT-008-source-import-inventory.md); reproduce and validate the results using the existing AST architecture suite before approving implementation. This ADR does not impose a blanket repository-wide dependency allowlist. It does not claim to examine transitive code inside published third-party packages.
6. The requirement introducing each new non-provider library or SDK classification names its owner, reason, module/subpath matching and tests. Any **new** exceptions require documented ownership, justification, expiry or retirement condition, and human review. The narrowly approved pre-existing `platform/database` root remains governed by its existing server-only safeguards and must not expand without separate approval.

## Exact accepted Phase 1 scope and acknowledged limits

The accepted plan enumerates `apps/{api,worker,ai-worker}/src/**` and
`platform/{audit,auth,config,database,errors,feature-flags,observability,policy}/src/**`,
plus `platform/adapters/src/**` only when created after separate implementation approval.
These are three backend deployables and eight existing platform packages, not a wildcard
over every workspace. Known registered SDK file restrictions and existing domain/browser/secret
checks continue to apply beyond the unknown-library classifier.

The human's acceptance of the Phase 1 plan includes its explicit residual coverage limits:
unknown SDKs in unselected shared/client/tooling/future capability roots are not universally
detected by the new classifier; vendor internals and concealed loaders are not statically proved.
Existing domain source already rejects unknown external imports. Broader classification requires
a separate architecture decision. These limitations do not grant SDK permission outside adapters.

The database root remains the sole narrow legacy exposure. Direct `pg` permission covers only
`platform/database/src/pg-driver.ts`, `src/pg-driver.test.ts` and
`src/test-support/pg-test-admin.ts` (the latter two paths relative to that same database package).
The plan pins the exact root-to-driver and database-configuration graph, with no package-wide SDK
exception, new secret export, browser bypass, API migration or mandatory `./server` retrofit.
Every **new** concrete-adapter capability uses a dedicated `./server` export regardless of preset.

## Phase 1 acceptance and remaining implementation gates

The human accepted the runtime failure/classifier/evidence/timeout/logging/fake-control contract,
strict resolution design and enumerated implementation paths in the exact PR #47 plan above.
Acceptance permits its documentation merge and resolution of review evidence, not product code.

No new scanner rule, adapter mechanism, new-rule fixture, provider choice, migration, deployment,
or worker activation is authorized. Future implementation still requires separate explicit human
approval, applicable verification and completion gates. Existing baseline issues are retained as
pre-completion obligations; accepting Phase 1 does not waive acceptance criterion AC-04.

## Evidence and history

The [historical inventory](./FIX-PLAT-008-source-import-inventory.md) remains pinned to
`de8292010eeb003f5c446c702cd220c02ba2a430`; its historical Proposed wording is not the current
status of this ADR. The accepted plan embeds a fresh 164-file/eleven-manifest source inventory at
`41b27493fedb4eb18d659a824d54c86a294e9d22`, relevant source comparisons, local results and their
limitations. Existing 13-test architecture-suite passes do not validate unimplemented new rules.

Earlier independent reviews could see only ADR filenames, so they could not authenticate the
embedded status or human acceptance records. Review tooling must supply pinned authoritative
documents and the recorded human decision from trusted main, distinguish them from reviewed-branch
claims, and preserve the advisory nature of model output. Passing checks never authorize Phase 2.

## Alternatives and consequences

A whole-repository unknown-library allowlist and automatic database migration were rejected.
Known-SDK-only enforcement misses unregistered vendors, so narrow classification supplements it.
Explicit server entries improve separation but require reviewed registry maintenance and fixtures.
Mutation timeouts remain outcome-unknown; no implicit retry is introduced.
