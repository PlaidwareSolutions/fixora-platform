# Proposed ADR — FIX-PLAT-008 provider SDK and server-entry boundaries

- **Status:** Proposed ADR — narrowly scoped scanner policy explicitly approved by the user on 2026-10-12; ADR PR unmerged; Phase 2 NOT APPROVED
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
5. Unknown third-party runtime dependencies in the **three backend deployables** and **specifically enumerated platform-package runtime roots** fail closed unless classified as (a) a registered adapter-file-only provider SDK or (b) a reviewed non-provider library. The text-based baseline inventory and precise candidate roots are attached in [`FIX-PLAT-008-source-import-inventory.md`](./FIX-PLAT-008-source-import-inventory.md); reproduce and validate the results using the existing AST architecture suite before approving implementation. This ADR does not impose a blanket repository-wide dependency allowlist. It does not claim to examine transitive code inside published third-party packages.
6. The requirement introducing each new non-provider library or SDK classification names its owner, reason, module/subpath matching and tests. Any **new** exceptions require documented ownership, justification, expiry or retirement condition, and human review. The narrowly approved pre-existing `platform/database` root remains governed by its existing server-only safeguards and must not expand without separate approval.


## Baseline inventory and scanner evidence (GitHub `main`, inspected 2026-10-12)

Full source-level evidence: [`FIX-PLAT-008-source-import-inventory.md`](./FIX-PLAT-008-source-import-inventory.md), pinned to `de8292010eeb003f5c446c702cd220c02ba2a430` (164 inspected source files; 82 runtime candidates, three test-only entrypoints, 76 tests and three test-support files).

**Manifest-level runtime dependency inventory.** The eight existing `platform/*` packages are `audit`, `auth`, `config`, `database`, `errors`, `feature-flags`, `observability` and `policy`. Their inspected `package.json` runtime `dependencies` contain Fixora workspace packages and **one named external runtime dependency: `pg` in `platform/database`**. Development-only dependencies such as TypeScript, Vitest and `@types/pg` are not runtime dependencies and must not be automatically classified as SDKs. `apps/api/src/main.ts`, `apps/worker/src/main.ts`, and `apps/ai-worker/src/main.ts` currently have no imports (`export {}` skeleton entries). This is a manifest/entry-source inventory, **not** an exhaustive proof that every file lacks undeclared dynamic imports.

**Verified legacy database boundary.** `platform/database/package.json` exports **only `.`** (to `dist/index.js`) and declares `pg`. `src/index.ts` exports `createDatabase` from `./database.js`; `src/database.ts` imports `createPgDriver` from `./pg-driver.js`; `src/pg-driver.ts` imports `Pool` and `DatabaseError` from `pg`. Independently observed `pg` imports also appear in `src/pg-driver.test.ts` (co-located test) and `src/test-support/pg-test-admin.ts` (test utility). `src/cli.ts` reaches the driver through a relative import but does not itself import `pg`. These are confirmed paths, not a claim of complete source-wide import coverage. Under the proposed entry policy, the **root-to-driver transitive reachability** conflicts with a strict root-is-safe rule. The user approved preserving this specific existing server-only root on 2026-10-12; a precise narrow representation for newly proposed rules is still pending, and no migration is authorized.

**Provisional precise roots for ADR consideration (not an approved scanner policy).** New import-classification enforcement would inspect non-test `src/**` in `apps/api`, `apps/worker`, `apps/ai-worker`, and the eight named `platform/{audit,auth,config,database,errors,feature-flags,observability,policy}` packages. New `platform/adapters/src/**` joins that list only if its package is approved. Explicitly exclude `*.test.ts`, `*.spec.ts`, `src/test-support/**`, and source files reached from `./testing` export targets from *runtime dependency classification*, while subjecting authorized test-only SDK imports to the separate file-level registry. All other `apps/**`, `domains/**`, `packages/**`, scripts, and dependency installation trees remain outside this **new** classification rule; existing domain/browser/security rules continue to apply. Scope must be approved before enforcement. Non-`src` runtime entrypoints (e.g. future scripts) require a separate owner review rather than silent omission.

**Existing scanner reuse and gaps.** The current architecture scanner's `imports.ts` recognizes static imports, exports, TypeScript import types, dynamic imports and `require`, and reports nonliteral specifiers as scan problems. `resolve.ts` recognizes workspace package names, subpaths, Node builtins, external package roots (including scoped package names) and relative paths. `workspace.ts` reads package exports and their targets; `source-files.ts` recursively scans supported source extensions. `server-only.ts` classifies Node-preset packages and `platform/database` as server-only. A new rule must resolve `.js` specifiers to `.ts` and traverse export graphs consistently with the browser graph logic; the existing simple `resolveSpecifier` output alone does **not** establish such traversal. Prove self-import, relative import, type-only, re-export and path-alias behavior with fixtures; unsupported resolution fails closed in the proposed covered scope.

**Approval evidence still missing.** The pinned text-based per-file inventory is attached; reproducible TypeScript AST architecture test output, verified handling of unsupported imports, a precise implementation representation for the approved legacy root, and broader ADR sign-off remain pending. This section supplies partial repository evidence only. No baseline passing check is claimed.

## Explicitly unresolved before approval

- Reproduce the completed pinned GitHub source inventory in a local checkout using the TypeScript AST scanner; confirm the proposed exact roots and verify no coverage gaps. The inventory found only `pg` in runtime source and `vitest` in tests, but the checks have not been executed locally.
- Verify the three observed direct `pg` imports against a local AST scan and specify how the narrow existing-database treatment is represented in any new scanner without weakening existing browser/server safeguards. The treatment itself is approved for planning (see decision record below); no placeholder exception value or automatic retrofit. A stricter database-root migration, if justified later, requires separately scoped approval.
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

**Scanner architecture policy approved by the user on 2026-10-12:** The approved scope covers all three backend deployables, the eight named existing platform packages, the proposed `platform/adapters` package when created, file-level SDK ownership and narrow reviewed non-provider dependency classification, dedicated `./server` exports for new concrete adapters, test-only import separation, and the existing `platform/database` exception that preserves its server-only public API. Approval is for the *documented architecture policy* and is not permission to build it, widen exemptions, select vendors or commence Phase 2. Exact code, new rule fixtures and any material deviation require subsequent validation and applicable approval.

**Existing main baseline checks, reported by the user on 2026-10-12:** Pinned `main` SHA `de8292010eeb003f5c446c702cd220c02ba2a430`; `pnpm test:architecture` succeeded with **13 of 13** existing suite tests and 8 successful Turbo tasks; `pnpm run workspace:validate` succeeded (34 rules, 41 workspace packages, Node 24.21.0); `pnpm run secrets:scan` succeeded (789 tracked/indexed files, 11 patterns, no matches, 0 binary skipped). `git status --short` showed **only an untracked local `scripts/review-worker/__pycache__/` directory** before these commands; it is unrelated to the tracked repository baseline but should be excluded from future commits. These are user-provided command outputs, not an independently reproduced CI run. Critically, existing tests did **not** exercise the proposed architecture rules, because those rules are not implemented.


**Legacy-database treatment approved for planning by the user on 2026-10-12:** Retain the existing `platform/database` package and its root export under the current server-only architecture safeguards for FIX-PLAT-008. Do not require a `./server` retrofit or change its existing public API as part of this requirement. Any stricter migration must be separately scoped, justified, reviewed and explicitly approved. This is a narrow decision about the existing database package only; it does not approve unknown SDK imports, weaken existing browser/server rules, or authorize implementing an unspecified registry exception.

**Remaining formalization:** The scoped scanner policy is approved as recorded above; the overall ADR is still proposed and PR #45 is not merged. New implementation details, tests and any beyond-scope architectural changes remain subject to review. The requirement's Phase 2 implementation gate has not been approved. No PR merge permission or Phase 2 authorization is asserted. This ADR draft must be reviewed and explicitly approved by the appropriate human authority before being treated as authoritative. An independent Phase 1 review remains advisory.
