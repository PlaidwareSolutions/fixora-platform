# Safer external-service connections — Phase 1 plan (FIX-PLAT-008)

**Phase:** 1, planning only; revision 9, 2026-10-18 (America/Chicago).
**Status:** Consolidated candidate for human review. Phase 2 is NOT authorized.
**Branch:** `req/FIX-PLAT-008`.
**Trusted current main:** `41b27493fedb4eb18d659a824d54c86a294e9d22`.
**Requirement:** `docs/requirements/wave-0/FIX-PLAT-008.md`, READY, Wave 0 item 18/41.
**Deliverable in this PR:** this plan and its embedded evidence only. No enforcement code,
new-rule fixtures, runtime package, database migration, worker activation or requirement completion.

## 1. Authority, history and review disposition

The architecture decision in [PR #45](https://github.com/PlaidwareSolutions/fixora-platform/pull/45)
was explicitly approved for merge by the human and merged at
`41b27493fedb4eb18d659a824d54c86a294e9d22`. Its repository artifact is
`docs/adr/ADR-PROPOSED-FIX-PLAT-008-provider-boundaries.md`.
GitHub metadata independently confirms `merged: true` and that merge SHA.
The historical filename and its pre-merge “Proposed/unmerged” wording remain in the merged
snapshot; they describe the earlier review state. The human merge decision establishes acceptance
of its recorded architecture policy, not permission to implement it. This plan does not edit that
approved snapshot or reinterpret approval as Phase 2 authorization.

The selected policy is one shared `platform/adapters` mechanism, capability-owned concrete
adapters, exact file-scoped SDK permissions, narrow unknown-library classification in three
backend deployables and eight named platform packages, dedicated `./server` exports for every
new concrete-adapter capability, and preservation of the existing server-only database root.

This revision replaces all competing instructions in revisions 1–5, rather than appending another
override. Historical plans remain available in Git. Relevant records:

| Record                             | Pinned identity                                                                                                           | Meaning                                                                                    |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Initial branch baseline            | `7f1b45a9d9d51118ee16c0fcf6f1c3cc95064426`                                                                                | Original divergence from main                                                              |
| First plan                         | `dbc0581c6aec1fe7a088aa7af2047d079ce946e8`                                                                                | Initial independent review requested changes                                               |
| Previous reviewed plan             | `8fbdf5677c4f4e91edc77b0e1c4444f13f9d0e14`; parent `6d2eadb5aacda0b84f093cb23623f5f0d812652f`                             | Revision 5; plan-only changes                                                              |
| Latest previous independent review | [run 39184434579](https://github.com/PlaidwareSolutions/fixora-platform/actions/runs/39184434579), artifact `12157288425` | JSON recommendation `blocked`; trusted main was `822857e0751dff49b96f1ec2852a7fe8f3966f21` |
| Approved architecture              | PR #45 merge above                                                                                                        | Resolves the missing-authoritative-ADR blocker                                             |
| Main incorporated into plan branch | merge commit `e31378449dc6bc1658868f933881b135930c1575`                                                                   | Preserves old plan history, incorporates current main without rewriting remote history     |

The previous review's `phase1-review.json` and `phase1-evidence.json` were downloaded and read
for this revision. Its findings are addressed as follows:

| Finding                                                  | Resolution/evidence in this plan                                                                                                              |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| No approved ADR on trusted main                          | PR #45 is merged; authority and stale snapshot wording distinguished above                                                                    |
| Conflicting scope, allowlist and PostgreSQL descriptions | Sections 4–7 specify one policy; no empty unconditional runtime allowlist, whole-package permission or pending database placeholder           |
| Stale inventory and divergent branch                     | Current-main AST inventory and base comparisons in section 10; main merged into branch                                                        |
| Imprecise graph resolution                               | Section 6 specifies source identities, export conditions, cycles, type edges, unsupported forms and failures; section 8 lists future fixtures |
| Baseline checks mistaken for new-rule proof              | Sections 8 and 10 explicitly separate existing results, failures and unimplemented acceptance tests                                           |

### 1.1 Pinned architecture content and human acceptance record

The approval authority is the human, not the model or Git merge presence alone.
The referenced conversation records the human instruction **“approve merging PR #45 into
`main` now”** (conversation `6ad555f8-1ec0-83ea-98eb-d07518410bc3`).
The current human request independently calls this the **“approved architecture ADR merged via
PR #45”** and explicitly requires preserving its three-backend/eight-platform scope and database
treatment. These are existing human decisions; this plan does not ask automation to infer a new
approval or ask the human to approve the same policy again.

Pinned repository evidence:

- Artifact: `41b27493fedb4eb18d659a824d54c86a294e9d22:docs/adr/ADR-PROPOSED-FIX-PLAT-008-provider-boundaries.md`.
- Git blob: `641e9e96995898685f879f98ece6227886f7bd4b`.
- GitHub PR metadata fetched directly: `number: 45`, `merged: true`, `state: closed`,
  `merge_commit_sha: 41b27493fedb4eb18d659a824d54c86a294e9d22`,
  `merged_at: 2026-10-19T01:25:06Z` (October 18 local time),
  `head_sha: 6424ceb922d19f797e24a5bfd8c41166ca5c9269`.
- Reproduce content: `git show 41b27493fedb4eb18d659a824d54c86a294e9d22:docs/adr/ADR-PROPOSED-FIX-PLAT-008-provider-boundaries.md`.
  Reproduce metadata: `gh pr view 45 --repo PlaidwareSolutions/fixora-platform --json mergedAt,mergeCommit,state,headRefOid`.

The exact six policy paragraphs from that pinned ADR follow. Their pre-merge status wording is
retained verbatim as historical artifact text; acceptance is evidenced separately above:

> 1. The reusable provider-failure, invocation and fake-control mechanism lives in `platform/adapters` as `@fixora/platform-adapters`. Concrete ports and SDK adapters stay with their capability owners; no vendor or new deployable is selected.
> 2. A registry identifies exact provider SDK package names/subpaths, owning workspace package, approved **adapter source files** and explicitly listed test-helper roots. Permission is never granted to an entire capability package. Static, type-only, literal dynamic and CommonJS imports are checked; unsupported nonliteral cases fail closed within scanner coverage.
> 3. Each **new** capability with a concrete provider adapter publishes it via a dedicated `./server` export, regardless of its Node.js preset. Root and `./testing` exports must not import, re-export, or transitively reach concrete adapters, SDKs or secret-bearing configuration. Browser-reachable code may not reach these server exports.
> 4. Testing-only imports are denied from runtime code by resolved target identity, regardless of spelling: `./testing` package imports, same-package self-references, relative source paths or transitive re-exports.
> 5. Unknown third-party runtime dependencies in the **three backend deployables** and **specifically enumerated platform-package runtime roots** fail closed unless classified as (a) a registered adapter-file-only provider SDK or (b) a reviewed non-provider library. The text-based baseline inventory and precise candidate roots are attached in [`FIX-PLAT-008-source-import-inventory.md`](./FIX-PLAT-008-source-import-inventory.md); reproduce and validate the results using the existing AST architecture suite before approving implementation. This ADR does not impose a blanket repository-wide dependency allowlist. It does not claim to examine transitive code inside published third-party packages.
> 6. The requirement introducing each new non-provider library or SDK classification names its owner, reason, module/subpath matching and tests. Any **new** exceptions require documented ownership, justification, expiry or retirement condition, and human review. The narrowly approved pre-existing `platform/database` root remains governed by its existing server-only safeguards and must not expand without separate approval.

The approved narrow scope intentionally does not create blanket third-party classification across
all workspaces. That residual limitation is stated in section 4.3; existing domain rules remain
active. The planned algorithm/registry details operationalize these six policies without expanding
the human-approved boundary.

**Review tooling limitation:** the current trusted collector supplies ADR paths but not their blobs,
PR metadata or authenticated human approval history to the model. It also does not execute tests.
These omissions can cause an advisory “approval unverified” finding even though the human has
already supplied approval. This task does not alter trusted review tooling, falsify its evidence,
or treat that finding as a reason to seek duplicate architecture approval or widen scope.

### 1.2 Fresh revision-6 review and response

Run [39191787950](https://github.com/PlaidwareSolutions/fixora-platform/actions/runs/39191787950)
reviewed full SHA `4da856fa3b71f8f2f679419145554f9abf968458`. Both JSON files from artifact
`12160511426` were read. The advisory recommendation was `blocked`. Trusted evidence confirmed
main ancestry, merge base `41b27493fedb4eb18d659a824d54c86a294e9d22`, one changed plan path,
matching plan blob/hash, READY requirement and DONE prerequisite. It did not authenticate the
human approval record or execute tests.

| Finding                                                | Revision-7 disposition                                                                                                                                                                                                              |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ADR approval/content absent from trusted review input  | Section 1.1 supplies pinned blob, exact policy text, fetched PR metadata and the existing direct human determinations; collector limitation remains disclosed, without inventing approval                                           |
| Unknown SDK could bypass scoped detection              | Section 4.3 verifies the review's domain example is already rejected (5/5 existing fixtures); explicitly records the residual unselected-package gap accepted by the narrow architecture scope; no unauthorized universal allowlist |
| File plan not fully enumerated                         | Section 3 now enumerates all 50 expected implementation paths and lifecycle permissions; only this plan is changed now                                                                                                              |
| Local outcomes are not independently verified CI       | Section 10 preserves that distinction and baseline failures; supported-toolchain verification remains a gate before implementation completion, not a fabricated green result                                                        |
| Logging cannot guarantee emitted line if Logger throws | Section 7 now guarantees one attempt, best-effort emission, no logging retry, and preservation of the original provider failure                                                                                                     |

Revision 7 was reviewed separately below; neither earlier result validates the latest revision.

### 1.3 Revision-7 independent review and API clarification

Run [39192100290](https://github.com/PlaidwareSolutions/fixora-platform/actions/runs/39192100290)
reviewed `51b86ca9a0fe63aac56fd76c7ced22fcbe46fd4f`. Both JSON artifacts were inspected
(artifact `12160351952`). Trusted Git evidence again confirmed the exact one-file plan scope,
current-main ancestry, plan hash and prerequisite state. Recommendation remained `blocked`:
the collector still did not convey independently authenticated human ADR approval or check results.
The already-given human architecture determination is recorded in section 1.1; this revision
does not invent another approval, change the accepted scope, or alter trusted review tooling.

Revision 8 also addresses its substantive API findings in section 7 and future tests in section 8:
intentional unclassified results versus classifier faults now have an explicit deterministic
decision table; provider/operation labels must be static capability-owned constants with no
customer/tenant/payload data; contradictory kind/evidence states are rejected; reads strip
`notApplied` from resulting failures and log fields. Later reviews must pin their own fresh SHA.

### 1.4 Revision-8 independent review and call attribution

Run [39192366936](https://github.com/PlaidwareSolutions/fixora-platform/actions/runs/39192366936)
reviewed `6970b0e8c8f9294ac90fa93977baa3c3e8a4f300`; both JSON files in artifact
`12160656738` were inspected. It again confirmed plan-only scope, current-main ancestry and
prerequisites, while retaining the approval-evidence and independent-test-verification limitations.
It also identified branded-failure label misattribution. Revision 9 fixes that API ambiguity:
the current validated call labels always determine the resulting failure and log attribution;
thrown labels are discarded even when the failure is branded. Future tests explicitly cover
matching/mismatched labels, reads, mutations and logging. No runtime code is implemented.

## 2. Required sources and dependency audit

Read against current main: `CLAUDE.md`; Architecture Constitution (especially §§14, 20, 23,
29–32); `docs/04-domains/13-ecosystem.md`; the requirement and
`docs/prompts/wave-0/FIX-PLAT-008.md`; the merged ADR and its historical inventory;
Repository & Workspace Specification; Engineering Operating Manual; relevant provider-isolation,
configuration, failure and fake-provider sections of the Day-4 and Initial Deployment specifications.
Implementation details were checked against the actual package manifests and exports, database
root/driver/test helpers, observability Logger, architecture `imports.ts`, `resolve.ts`,
`browser-graph.ts`, `workspace.ts`, `source-files.ts`, `server-only.ts`, rule wiring, scanner tests,
workspace validator and review-evidence collector.

The declared prerequisite is `FIX-REPO-003`. Both its requirement record on current main and
the prior trusted evidence mark it DONE. Requirement and execution sequence agree on that dependency.
The existing architecture suite and browser/secret rules, and the observability Logger, are
existing foundations reused by the candidate. No dependency status or catalog row is changed.
Downstream HTTP, storage, identity, AI, payment, messaging and other capability requirements own
their concrete adapters, business ports, approved providers, timeouts and rollout choices.

## 3. Objective, scope and planned files

A capability's business callers use a Fixora-owned port and deterministic fake. Only its registered
adapter files depend on a vendor SDK. Provider failure is explicit; a timeout of a mutation never
becomes assumed success or an automatic retry.

After separate Phase 2 approval, the minimum implementation would add:

| Exact path                                                              | Action after explicit Phase 2 approval | Purpose                                                                                                                        |
| ----------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `platform/adapters/package.json`                                        | add                                    | Private Node-preset package; root/testing exports and observability dependency                                                 |
| `platform/adapters/tsconfig.json`                                       | add                                    | Extend existing Node preset                                                                                                    |
| `platform/adapters/tsconfig.build.json`                                 | add                                    | Build source, exclude test files                                                                                               |
| `platform/adapters/eslint.config.js`                                    | add                                    | Existing shared lint preset                                                                                                    |
| `platform/adapters/vitest.config.ts`                                    | add                                    | Deterministic test configuration                                                                                               |
| `platform/adapters/README.md`                                           | add                                    | Capability convention and exact public API                                                                                     |
| `platform/adapters/src/index.ts`                                        | add                                    | Public failure/invocation exports, no testing export                                                                           |
| `platform/adapters/src/failure.ts`                                      | add                                    | Branded sanitized failure contract                                                                                             |
| `platform/adapters/src/failure.test.ts`                                 | add                                    | Failure/privacy tests                                                                                                          |
| `platform/adapters/src/invoke.ts`                                       | add                                    | Bounded invocation and one logging attempt                                                                                     |
| `platform/adapters/src/invoke.test.ts`                                  | add                                    | Invocation/timeout/ambiguity/logging tests                                                                                     |
| `platform/adapters/src/testing.ts`                                      | add                                    | Deterministic fault-control helper                                                                                             |
| `platform/adapters/src/testing.test.ts`                                 | add                                    | Control state and cleanup tests                                                                                                |
| `tests/architecture/src/lib/provider-sdks.ts`                           | add                                    | Exact SDK and legacy-protected-identity registry                                                                               |
| `tests/architecture/src/lib/provider-sdks.test.ts`                      | add                                    | Registry validation and no broad exemption                                                                                     |
| `tests/architecture/src/lib/scoped-external-imports.ts`                 | add                                    | Literal scope roots and reviewed library records                                                                               |
| `tests/architecture/src/lib/scoped-external-imports.test.ts`            | add                                    | Scope and classification records                                                                                               |
| `tests/architecture/src/lib/provider-graph.ts`                          | add                                    | Section 6 strict source/exports/config/loader graph                                                                            |
| `tests/architecture/src/lib/provider-graph.test.ts`                     | add                                    | All selected resolver/fail-closed cases                                                                                        |
| `tests/architecture/src/lib/rules/provider-sdk-outside-adapter.ts`      | add                                    | Rule implementation                                                                                                            |
| `tests/architecture/src/lib/rules/provider-sdk-outside-adapter.test.ts` | add                                    | Positive and deliberate-negative fixtures                                                                                      |
| `tests/architecture/src/lib/rules/provider-adapter-exposed.ts`          | add                                    | Rule implementation                                                                                                            |
| `tests/architecture/src/lib/rules/provider-adapter-exposed.test.ts`     | add                                    | Positive and deliberate-negative fixtures                                                                                      |
| `tests/architecture/src/lib/rules/scoped-external-import.ts`            | add                                    | Rule implementation                                                                                                            |
| `tests/architecture/src/lib/rules/scoped-external-import.test.ts`       | add                                    | Positive and deliberate-negative fixtures                                                                                      |
| `tests/architecture/src/lib/rules/testing-entry-in-runtime.ts`          | add                                    | Rule implementation                                                                                                            |
| `tests/architecture/src/lib/rules/testing-entry-in-runtime.test.ts`     | add                                    | Positive and deliberate-negative fixtures                                                                                      |
| `tests/architecture/src/lib/source-files.test.ts`                       | add                                    | New explicit symlink/unreadable-source fixtures                                                                                |
| `tests/architecture/src/lib/source-files.ts`                            | modify                                 | Report required-path symlinks/discovery failures                                                                               |
| `tests/architecture/src/lib/workspace.ts`                               | modify                                 | Retain raw export/config metadata needed by strict graph                                                                       |
| `tests/architecture/src/lib/workspace.test.ts`                          | modify                                 | Metadata and unsupported-shape fixtures                                                                                        |
| `tests/architecture/src/lib/scan.ts`                                    | modify                                 | Carry graph inputs/discovery failures into rule evaluation                                                                     |
| `tests/architecture/src/lib/scan.test.ts`                               | modify                                 | Required-source failure propagation                                                                                            |
| `tests/architecture/src/lib/rules/index.ts`                             | modify                                 | Wire four new rules                                                                                                            |
| `tests/architecture/src/lib/violation.ts`                               | modify                                 | Register four new diagnostic codes                                                                                             |
| `tests/architecture/src/lib/violation.test.ts`                          | modify                                 | Format/count new diagnostic codes                                                                                              |
| `tests/architecture/src/lib/index.ts`                                   | modify                                 | Expose graph/registry helpers to suite as needed                                                                               |
| `tests/architecture/src/lib/server-only.ts`                             | modify                                 | Add registered server-export source identities                                                                                 |
| `tests/architecture/src/lib/server-only.test.ts`                        | modify                                 | Registered identity classification                                                                                             |
| `tests/architecture/src/lib/browser-graph.ts`                           | modify                                 | Propagate registered target identity through relative/self paths                                                               |
| `tests/architecture/src/lib/browser-graph.test.ts`                      | modify                                 | Registered server-target reachability                                                                                          |
| `tests/architecture/src/lib/rules/browser-server-import.ts`             | modify                                 | Reject reachable registered server identities                                                                                  |
| `tests/architecture/src/lib/rules/browser-server-import.test.ts`        | modify                                 | Package/self/relative server-entry negatives                                                                                   |
| `tests/architecture/src/suite/architecture.test.ts`                     | modify                                 | Invoke new rules against repository; separate counts                                                                           |
| `tests/architecture/README.md`                                          | modify                                 | Coverage, governance and limitations                                                                                           |
| `platform/README.md`                                                    | modify                                 | Shared mechanism and concrete capability convention                                                                            |
| `scripts/validate-workspace.packages.test.mjs`                          | modify                                 | Expect exactly one additional package                                                                                          |
| `pnpm-lock.yaml`                                                        | modify                                 | New workspace importer only; no new external version/library                                                                   |
| `docs/implementation/FIX-PLAT-008-plan.md`                              | modify                                 | Later implementation/verification record after explicit Phase 2 authorization                                                  |
| `docs/requirements/wave-0/FIX-PLAT-008.md`                              | modify                                 | Acceptance evidence/checklist only after verified implementation and human completion gate; no Phase 1 edits or premature DONE |

This is the complete expected implementation path set, not a wildcard permission. If implementation
needs another file, record and review the scope adjustment before editing it. Existing
`tests/architecture/src/lib/validator.ts` and its test retain the current workspace-validator bridge;
no validator rewrite is planned. Existing `imports.ts` and `resolve.ts` are reused; new strict
loader/graph behavior lives in `provider-graph.ts`. The requirement stays READY throughout this
Phase 1 task. Its later acceptance evidence needs successful verification and human completion
review; DONE remains reserved for merged completion. `docs/progress/COFOUNDER_DEVELOPMENT_PROGRESS.md`
is not an implementation-branch edit: reconcile it only after implementation merges, through a
separately authorized progress update under Operating Manual §24.

There is no selected vendor, concrete business port/adapter, deployable wiring, HTTP/OpenAPI
operation, event, job, schema, migration, storage object, queue, authorization rule or policy
threshold. No environment variable, Railway/Cloudflare resource or deployment changes.
The database API and package exports remain unchanged. Existing auth/observability fakes and
unrelated findings are not retrofitted. Progress reporting continues to mean merged completion;
this branch does not mark the requirement DONE.

## 4. Exact scanner boundaries and governed registrations (future implementation)

### 4.1 Distinct checks, without a repository-wide unknown-library allowlist

1. **Known SDK ownership:** inspect all supported source files discovered in every workspace
   package, including tests and tool configuration, for imports of a registered SDK. Generated
   output/dependency trees remain excluded as in the existing scanner. Type-only imports count.
   This detects a known SDK outside its permitted files anywhere in the scanned workspace.
2. **Unknown external classification:** inspect non-test runtime source under exactly
   `apps/api/src/**`, `apps/worker/src/**`, `apps/ai-worker/src/**` and
   `platform/{audit,auth,config,database,errors,feature-flags,observability,policy}/src/**`.
   Add `platform/adapters/src/**` when that approved package is created.
   This list is literal, not `platform/*`. No other future package silently joins.
3. **Adapter exposure:** for every registered SDK owner, inspect all its nonserver export
   entry graphs, through other workspace packages as well as local files.
4. **Testing isolation:** inspect runtime source/export/entry graphs throughout the existing
   scanned workspace for reachability of testing-only identities. Conventional test contexts
   are exempt as importers, never a way to exempt runtime reachability.
5. **Browser/server:** retain existing browser roots, type-erasure policy and server targets;
   add every new registered `./server` identity. The adapters mechanism is itself server-only
   by Node preset; it has no concrete SDK and does not need an invented `./server` entry.

Supported source extensions are `.ts .tsx .mts .cts .js .jsx .mjs .cjs`. Existing ignored
directories are `node_modules .git .turbo dist build coverage .next`.
A symlink in a covered source/export path, unreadable file or unenumerable required directory
must report `ARCH_SCAN_FAILED`, not silently disappear.

Exclude `*.test.*`, `*.spec.*`, `src/test-support/**`, and testing-only targets from the new
runtime-library classifier. Dedicated `tests/**` workspaces and test-runner configuration are
test/tool contexts. Other configurations outside `src` are outside that classifier but remain in
known-SDK scanning and existing checks. Non-`src` runtime exports or executable manifest scripts
of a selected package must be reported for owner review (`ARCH_SCAN_FAILED` until separately
approved), never silently omitted. Existing scripts resolving to `src` via `dist` are covered,
including database `src/cli.ts`. Shell/tool commands such as `tsc`, `vitest`, `eslint` are not
application entrypoints; an unrecognised executable entry is a review failure, not guessed safe.

Exclusion is based on resolved identity. A runtime import of a test/helper is always a violation,
even when its filename or `./testing` subpath is hidden by re-exports. Compute the closure of
testing export targets; only modules used exclusively by testing may inherit testing-only status.
Shared port/type/validation modules used by runtime remain runtime and retain classification checks.
The entry file behind `./testing` is always testing-only.

To make this deterministic: let C be the workspace-source closure of `./testing` targets.
Runtime seeds are non-test `src` files outside C, all non-testing public export targets,
registered runtime adapters/config files and runtime manifest/backend entries. Walk their closure R.
Testing-only identities are explicit test files/helpers, the testing entry targets, and files in
C minus R. Shared files in C intersection R are runtime. A runtime path entering an explicit
testing entry/helper/test remains an error; it is never removed from R to conceal the violation.
In cycles, compute closures to a fixed point with a visited set before applying these labels.

For source in the selected runtime roots, every bare external import (including a type-only import)
must be either a registered SDK used from its exact permitted adapter file, or a reviewed
non-provider classification. Node built-ins are identified by Node's `isBuiltin` including bare
and `node:` spellings. Workspace packages are resolved, not treated as automatically safe
external leaves. Third-party implementation internals in `node_modules` are not traversed.

### 4.2 Registrations and classification ownership

An SDK entry names its package root, exact allowed literal module specifiers, one owning workspace
package, exact repository-relative runtime adapter files, exact permitted test files/helpers,
server export identities for new concrete adapters, introducing requirement, owner and reason.
No path globs or whole-directory test permission. Package-root matching detects `pg` and
`pg/...` (or `@scope/name` and subpaths); authorization then checks the exact approved specifier
and file pair. An unlisted SDK subpath fails, even in an otherwise permitted file.

Initial SDK entry:

| Field                                    | Exact value                                                                                                                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Package root / allowed literal specifier | `pg` / `pg` only                                                                                                                                                               |
| Owner                                    | `@fixora/platform-database` at `platform/database`                                                                                                                             |
| Runtime adapter file                     | `platform/database/src/pg-driver.ts`                                                                                                                                           |
| Test file                                | `platform/database/src/pg-driver.test.ts`                                                                                                                                      |
| Test helper file                         | `platform/database/src/test-support/pg-test-admin.ts`                                                                                                                          |
| Server entry                             | No fabricated `./server`; the legacy tuple in section 5 applies                                                                                                                |
| Original integration / governance        | Database foundation (`FIX-DATA-001`); preservation per approved PR #45; changes owned by database capability and introducing requirement, subject to human architecture review |

No other file may directly import PostgreSQL. In particular, a second database runtime file,
unlisted test, helper directory sibling, controller, domain or client fails
`ARCH_PROVIDER_SDK_OUTSIDE_ADAPTER`. A test exclusion never grants SDK permission.

A non-provider entry names exact module specifiers/subpaths, permitted selected source roots,
introducing requirement, accountable capability/requirement owner and reason that it is not an
external-service SDK. No wildcard `any library` entry. New SDK/non-provider entries are reviewed
in the introducing requirement's PR; a human architecture reviewer validates the classification,
matching and positive/negative fixtures before merge. Automation cannot approve its own entry.
New exceptions also require ownership, justification and expiry or a concrete retirement condition.
A material scope expansion needs an ADR; additions outside the literal selected roots need separate
scope approval. Dependency manifests alone do not grant import permission.

### 4.3 Coverage limits and existing unknown-SDK domain enforcement

Unknown third-party modules in `domains/*/src/**` are already rejected by
`ARCH_DOMAIN_EXTERNAL_IMPORT`, independently of SDK registration. Its current allowlist is empty.
The actual rule checks every external import edge in domain source, not only recognized vendors.
Pinned rule blob: `a18bd62b02a2fd2e62f318667b34444a08e49135` at
`tests/architecture/src/lib/rules/domain-external-import.ts` on current main. Existing fixtures in
`tests/architecture/src/lib/rules/domain-external-import.test.ts` import unregistered
`some-vendor-sdk` and `@vendor/sdk/sub` and assert rejection. These **5/5 existing tests** were
run successfully for this revision with
`pnpm --filter @fixora/architecture-tests exec vitest run src/lib/rules/domain-external-import.test.ts`.
This directly checks the domain example raised by review; it is not a new-rule test or scope expansion.

The three backend controller/deployable roots are all included in the new classifier. However,
unregistered SDK imports in unselected shared/client packages, non-`src` tools, or a future
unselected runtime capability are not guaranteed to be detected by either the SDK registry or
this new classifier. Existing browser/domain/secret rules apply where relevant, but must not
be described as universal unknown-SDK detection. Direct HTTP calls and vendor behavior inside
classified libraries also require review. The accepted ADR policy §5 expressly limits unknown
classification to the selected roots; §6 governs new exceptions/classifications. The human's
current request expressly preserves that limited scope. Broadening it to all runtime workspaces
would require a separate human architecture decision, which this plan does not make.

Future regression validation must retain the existing unregistered-domain-SDK negative fixture,
add unknown-library negatives in every selected backend/platform root, and document that an
unselected-package unknown import is outside this new rule. AC-03 is demonstrated by those
enforced deliberate violations, not by claiming the residual gap is statically closed. If the
human later elects universal detection, scope and fixtures must be revised before implementation.

## 5. Exact legacy database exception

Preserve `@fixora/platform-database`'s existing server-only `.` export and public API.
Do not migrate it, retrofit `invokeProvider`, add `./server`, relocate imports or change its
failure behavior. The sole grandfathering exemption applies to the new
`ARCH_PROVIDER_ADAPTER_EXPOSED` rule for that one root identity.

Pinned baseline:

| Item                   | Baseline                                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Main                   | `41b27493fedb4eb18d659a824d54c86a294e9d22`                                                                                                  |
| Manifest blob          | `aa581ff8bce7d91813ea666e0686867178631de8`                                                                                                  |
| Root source blob       | `da5b29d3bfef40bd6dcb6f908c04aace687acc0e`                                                                                                  |
| Exports shape          | Only `.`; `types: ./dist/index.d.ts`, `default: ./dist/index.js`                                                                            |
| Mapped root            | `platform/database/src/index.ts`                                                                                                            |
| SDK-facing edges       | Both value and type `index.ts -> ./database.js` re-exports; value `database.ts -> ./pg-driver.js` import; value `pg-driver.ts -> pg` import |
| Direct SDK permissions | Exactly the three file/specifier pairs in section 4.2                                                                                       |

The existing scanner's extracted graph confirms exactly those four edges (the index has separate
value and type re-exports) on a path from the database root to PostgreSQL. `cli.ts` reaches the
driver internally but is not a package export or a new root exception.

Represent the exception as a distinct tagged legacy record with that package/root, mapped source,
baseline export signature and exact SDK-reaching edge set; not a bogus server-entry string.
Compare the current export signature (exported names, type/value status and source targets,
ignoring comments/formatting) against the pinned root source. Compare manifest export keys/targets
and the complete set of root-reachable paths/edges that can reach any registered SDK or registered
secret-bearing configuration. Only the recorded database configuration exposure and PostgreSQL
path are grandfathered. The existing `databaseSection` is already exported by `./config.js`;
the baseline source pins that existing configuration exposure, not permission for a new secret
export. Register `platform/database/src/config.ts` as the exact legacy secret-configuration
identity. Its additional baseline paths are value and type `index.ts -> ./config.js`
re-exports and type-only `database.ts -> ./config.js`. Along with the four SDK-facing edges
above, these are the complete seven-edge graph to the two protected targets. Compare that
configuration-reaching graph to the pinned baseline too.

Additional root exports, changed export targets, another SDK-reaching route or SDK,
new secret-bearing configuration exposure, a new direct SDK importer, unresolvable graph or loss of
server-only classification must fail the appropriate new rule (or `ARCH_SCAN_FAILED` if unknown).
A narrowing/removal requires review of the legacy record rather than auto-expanding it.
Ordinary body/comment changes that preserve the recorded public signature and graph are not a
migration. The exception is reviewed on every database export/graph change; retirement requires
a separately approved migration. It exempts no other package's root and no direct SDK ownership,
runtime/testing or browser rule. `ARCH_CLIENT_DATABASE_IMPORT` and
`ARCH_BROWSER_SERVER_IMPORT` continue to reject browser/client access.

For each new concrete-adapter capability, a dedicated registered `./server` export is mandatory
even with a Node preset. Its `.` and `./testing` graphs cannot reach any concrete adapter, SDK
or registered secret-bearing provider configuration. The registry identifies these configuration
source files explicitly; it cannot statically infer all secrets in arbitrary code. Existing
configuration/browser/secret enforcement remains mandatory.

## 6. Import-graph resolution contract (future implementation)

The existing `resolveSpecifier` classifies imports; it does not itself resolve files or prove the
new rules. Existing browser helpers choose a first matching source/condition and treat unknown
extensions as assets. Reuse their tested mappings where appropriate, but add the stricter behavior
below for the new graphs. Do not claim it already exists.

1. Discover packages by actual manifest name and canonical repository path. Use a complete source
   index of the existing scanner's supported workspace files. Preserve original file, line,
   import form and literal specifier in diagnostics; normalize separators to POSIX for identities.
   Reject path escape, case-only ambiguity, symlink aliases and missing source targets.
2. Parse with the existing TypeScript AST importer: static/bare imports, re-exports including
   `export *`, import-equals, import types, literal dynamic `import()` and direct `require()`.
   Mixed value/type imports conservatively count as value unless the complete declaration is
   type-only. SDK ownership, adapter exposure and testing isolation follow type-only edges too;
   the existing browser walk continues to erase type-only edges. Literal dynamic and require
   edges are followed even if conditional or in a function never called.
3. Resolve same-package self-imports by manifest name and exports exactly as cross-package imports.
   `@fixora/pkg` selects `.`; `@fixora/pkg/testing` selects `./testing`.
   Do not permit unpublished deep imports. Unknown workspace name, missing/unexported subpath
   or export without a resolvable source is `ARCH_SCAN_FAILED`. Relative paths into another
   package are resolved for reachability and still rejected by existing package-boundary rules.
4. Relative source mapping: explicit TS extensions select that exact source; emitted `.js`
   maps to `.ts/.tsx/.js/.jsx`, `.jsx` to `.tsx/.jsx`, `.mjs` to `.mts/.mjs`,
   `.cjs` to `.cts/.cjs`. Extensionless paths consider all eight supported extensions and
   then `index` variants. Require exactly one candidate, otherwise fail; do not pick the first
   in an ambiguous set. Normalize `.` and `..` before lookup.
5. Exports support exact subpath maps, a string root, or nested objects using only
   `types/import/require/default/node/browser` conditions. Conservatively union all non-null
   targets of recognized branches, preserving type/value status; never choose only `default`
   and miss an alternate target. Reject mixed condition/subpath maps, wildcard keys/targets,
   arrays, custom conditions, malformed targets or branches outside the package.
   A null branch grants no access; an imported entry with no usable target fails.
   Map repository convention `./dist/x.js` to `src/x.ts` using step 4; map paired
   `./dist/x.d.ts`, `.d.mts`, `.d.cts` type targets to `src/x.ts`, `.mts`, `.cts`.
   Direct `./src/` targets resolve as written. Other build layouts need an explicitly
   reviewed mapping; generated output existence is not a substitute for source resolution.
6. Resolve every graph edge recursively, including re-export barrels and cross-package paths.
   Maintain a visited canonical-file set per entry/root and retain predecessor edges for a
   violation witness. Cycles terminate; an edge to a visited node is not an error or a reason
   to drop its outgoing edges. A cycle containing a forbidden target still fails. Domain-cycle
   enforcement continues independently. Compute shared testing/runtime identities as in 4.1.
7. Bare third-party imports are graph leaves labeled by package root and exact specifier.
   Built-ins are separate leaves. Known SDK permission is checked at the importing source file;
   non-provider classification is checked only for the selected runtime roots. Unapproved
   `#imports`, TypeScript `paths/baseUrl`, bundler aliases, custom conditions or package
   `imports` mappings in a package/config needed for these graphs are unsupported and
   `ARCH_SCAN_FAILED`; do not misclassify them as ordinary safe external libraries.
   Read extended tsconfig files with cycle detection to detect inherited aliases; an unreadable
   required config is a failure. Existing workspace presets without aliases remain supported.
8. JSON, CSS, images, WASM, native addons, URL imports, query/hash module suffixes and other
   non-source module targets are unsupported for a required new graph: fail, do not inherit
   the browser helper's generic “asset, stop walking” behavior. This intentionally bounds the
   promise to the enumerated source system. A later supported asset mapping needs reviewed
   fixtures and a documented policy; ordinary compiler/dependency checks remain required.
9. Nonliteral `import()/require()`, syntax errors or unparsed files fail closed. The new parser
   must also reject visible unsupported loader forms: `require.resolve`, `module.require`,
   `createRequire` use/import, aliases or computed property access to these loader functions,
   and direct `eval`/`new Function` execution in covered/required graph files. It does not attempt
   whole-program JavaScript dataflow or prove detection of deliberately concealed/custom
   loaders, direct HTTP clients or SDK behavior hidden inside external libraries. Those are
   explicit code-review limitations, not passing static guarantees.
10. Validate registry and scope before rule evaluation. Duplicate/overlapping SDK and library
    classifications, missing package/file/export/owner, out-of-package file identity,
    invalid legacy tag, unauthorized wildcard, unresolvable required target or unsupported
    syntax yields `ARCH_SCAN_FAILED` with nonzero exit, not an empty/partial successful scan.

Future diagnostic codes:

| Code                                | Trigger                                                                                            |
| ----------------------------------- | -------------------------------------------------------------------------------------------------- |
| `ARCH_PROVIDER_SDK_OUTSIDE_ADAPTER` | Registered SDK imported outside an exact permitted file/specifier pair                             |
| `ARCH_SCOPED_EXTERNAL_IMPORT`       | Unclassified external import in the selected runtime source roots                                  |
| `ARCH_PROVIDER_ADAPTER_EXPOSED`     | Nonserver export reaches adapter/SDK/provider-secret configuration, except exact database baseline |
| `ARCH_TESTING_ENTRY_IN_RUNTIME`     | Runtime graph reaches a test-only identity by any supported spelling                               |
| `ARCH_SCAN_FAILED`                  | Required scope, registry, parse or resolution cannot be established                                |
| Existing browser/client codes       | Remain active; registered server exports added as targets                                          |

A failure reports root-to-target witness locations and rule code, never secret values. Run all
applicable rules after a parseable violation; any scan failure still makes the overall result fail.

## 7. Runtime mechanism and capability convention (candidate API)

This section retains the earlier plan's selected API, with the bounded timeout clarification.
It is a proposal awaiting human acceptance of the consolidated plan, not an already implemented
or separately approved public API.

Concrete ports use Fixora types in their owning capability. Concrete adapters and secret
configuration are on `./server`, fakes on `./testing`, safe contracts on `.`.
The bootstrap injects one configured adapter and Logger; no runtime service locator or default
provider. Vendor identifiers remain integration metadata. Capabilities translate failures into
their own stable error codes; this shared package adds no generic AppError code.
Provider endpoints/credentials/timeouts use the existing typed configuration mechanism,
with secret fields and no direct environment reads. Every new adapter call uses the wrapper;
this convention and evidence for mutation outcomes require human review and adapter tests,
not an overstated import-scanner proof. The grandfathered database is not retrofitted.
Retries, idempotency, webhooks, reconciliation, metrics and circuit breakers remain with their
owning future requirements. The wrapper never retries, sleeps between attempts or opens circuits.
**`ProviderFailureKind`**

| Kind              | Meaning                                                                                                                                                                | `retryable` | Source                                                                               |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------ |
| `unavailable`     | the provider could not answer now: timeout of a read, network failure, rate limit, provider-side outage; for a mutation, only with `not-applied` evidence              | true        | Initial Deployment 51 retryable examples                                             |
| `rejected`        | the provider answered and permanently refused the request; for a mutation, only with `not-applied` evidence                                                            | false       | Initial Deployment 51 "Permanent provider rejection"                                 |
| `outcome-unknown` | a mutation may or may not have taken effect; the default for every mutation failure without `not-applied` evidence                                                     | false       | Constitution 23 "Ambiguous external outcomes MUST remain ambiguous until reconciled" |
| `faulty`          | the adapter or its configuration is wrong, or a read was answered outside the provider's contract (malformed output); for a mutation, only with `not-applied` evidence | false       | Constitution 11.9; Appendix C finding A-9                                            |

`retryable` is derived from the kind and is advice to the caller; nothing in the package retries.
`outcome-unknown` is not retryable because a blind retry can duplicate an effect: the caller
reconciles or retries only with an idempotency key (Constitution 10; FIX-EVT-004, FIX-API-003).

**Mutation evidence rule** (D-3, D-5). For `effect: 'mutation'`, every failure is
`outcome-unknown` unless the adapter supplies explicit evidence that the provider did not apply the
request: `notApplied: true` on a classification or on a `ProviderFailure`. The adapter may give that
evidence only from a signal the vendor documents as meaning "not applied": the connection was
refused or failed before the request was written, or the provider answered with a documented
refusal (a rate-limit or permanent-rejection answer). Timeout and caller abort of a mutation are
always `outcome-unknown`; the classifier is not consulted. For `effect: 'read'` the wrapper
strips evidence: the resulting `ProviderFailure.notApplied` and log `not_applied` are always false.

| Mutation case                                     | What the adapter supplies                                   | Result            |
| ------------------------------------------------- | ----------------------------------------------------------- | ----------------- |
| timeout                                           | nothing (classifier not consulted)                          | `outcome-unknown` |
| caller abort                                      | nothing (classifier not consulted)                          | `outcome-unknown` |
| disconnect before send (connection refused)       | `{ kind: 'unavailable', notApplied: true }`                 | `unavailable`     |
| disconnect after send (connection reset)          | `{ kind: 'outcome-unknown' }`, or any kind without evidence | `outcome-unknown` |
| documented provider rejection                     | `{ kind: 'rejected', notApplied: true }`                    | `rejected`        |
| rejection without evidence                        | `{ kind: 'rejected' }`                                      | `outcome-unknown` |
| malformed response                                | Adapter must supply `faulty` without `notApplied` evidence  | `outcome-unknown` |
| classifier throws, returns `undefined` or invalid | -                                                           | `outcome-unknown` |
| `ProviderFailure` thrown by `fn` without evidence | -                                                           | `outcome-unknown` |

A malformed response to a mutation cannot carry `not-applied` evidence, so the wrapper treats any
`faulty` classification of a mutation without evidence as `outcome-unknown`, and the convention
tells adapters to report malformed mutation responses that way.

**`ProviderFailure extends Error`**

```ts
export type ProviderFailureKind = 'unavailable' | 'rejected' | 'outcome-unknown' | 'faulty';
export type ProviderCauseCategory =
  | 'timeout'
  | 'aborted'
  | 'thrown-error'
  | 'thrown-non-error'
  | 'classifier-failed'
  | 'invalid-response'
  | 'none';

export type ProviderFailureState =
  | { readonly kind: 'outcome-unknown'; readonly notApplied?: never }
  | {
      readonly kind: Exclude<ProviderFailureKind, 'outcome-unknown'>;
      readonly notApplied?: true;
    };

export class ProviderFailure extends Error {
  constructor(
    init: {
      readonly provider: string;
      readonly operation: string;
      readonly causeCategory?: ProviderCauseCategory;
    } & ProviderFailureState,
  );
  readonly provider: string;
  readonly operation: string;
  readonly kind: ProviderFailureKind;
  readonly retryable: boolean;
  readonly notApplied: boolean;
  readonly causeCategory: ProviderCauseCategory;
}
export function isProviderFailure(value: unknown): value is ProviderFailure;
```

- Fields are frozen. `provider` and `operation` are short labels (lower-kebab or dotted tokens, at
  most 64 characters), validated with a `TypeError` for a programming mistake.
- Labels MUST be static, low-cardinality, capability-owned code constants such as `example`
  and `quote.create`. Never derive them from a user/tenant/account identifier, request data,
  payload fragment, endpoint URL, secret or vendor response, even if it passes token validation.
  The same constraint applies to constructor, wrapper and fake-control labels. Syntax validation
  cannot establish data provenance: adapter review must inspect those constants, and privacy tests
  must vary caller/payload data while proving the labels remain fixed and contain no such data.
- `ProviderFailureState` permits `notApplied: true` only with `unavailable`, `rejected` or
  `faulty`; `outcome-unknown` always has `notApplied: false` in the constructed object.
  The constructor rejects contradictory or invalid states with a fixed `TypeError` before
  constructing/branding a failure. Omitted evidence becomes false. Fake controls validate the
  same state before queueing/changing mode, leaving their state unchanged on invalid input.
  Classification results with an invalid combination are classifier failures as specified below.
- `message` is fixed text built only from the labels and the kind, for example
  `provider "example" operation "quote.create" failed: outcome-unknown`.
- **No thrown value is retained.** The constructor accepts no `cause`; the failure records only a
  fixed `causeCategory` decided by the wrapper's own control flow (it timed out, it was aborted,
  the thrown value was an `Error` instance or not, the classifier failed). No class name,
  constructor name, message, payload, status body, credential or identifier of the thrown value
  enters the failure, because a custom constructor name is vendor- or attacker-controlled.
  `Error.cause` is left unset.
- **Brand.** Every instance built by the constructor is recorded in a module-private `WeakSet`.
  `isProviderFailure` checks the brand, never the shape, so a structurally similar object is an
  ordinary thrown value.
- **Re-creation on pass-through.** A genuine `ProviderFailure` thrown by `fn` is re-created by the
  wrapper using the current validated `ProviderCall.provider` and `ProviderCall.operation`,
  never the thrown failure's labels. Copy only its validated kind, evidence and fixed cause
  category, then apply the effect/evidence normalization. Mismatched labels are deterministically
  overwritten, not rejected. No extra own property, subclass prototype or getter survives.
  When re-creating, false evidence is omitted from constructor input rather than passed as
  `notApplied: false`; that boolean is a normalized output, not an accepted evidence assertion.

**`invokeProvider(call, fn)`** (D-5, D-6, D-16)

```ts
import type { Logger } from '@fixora/platform-observability';

export type ProviderEffect = 'read' | 'mutation';
export type ProviderClassification = ProviderFailureState | undefined;

export interface ProviderCall {
  readonly provider: string;
  readonly operation: string;
  readonly effect: ProviderEffect;
  readonly timeoutMs: number;
  readonly log: Logger;
  readonly signal?: AbortSignal;
  readonly classify?: (thrown: unknown) => ProviderClassification;
}

export function invokeProvider<T>(
  call: ProviderCall,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T>;
```

- `timeoutMs` is required and **has no default**: the adapter takes it from its configuration
  section (Day-4 37.1). It must be a positive safe integer no greater than `2_147_483_647`, the
  largest delay the platform timer honours (Node.js fires a larger delay after 1 millisecond); that
  is a runtime representability limit of `setTimeout`, not an operational ceiling, and no policy
  maximum or minimum is introduced. Any operational maximum comes from approved typed
  configuration or a separately approved decision.
- `fn` receives an `AbortSignal` that aborts on timeout or on the caller's `signal`; an
  already-aborted caller signal fails before `fn` is called. An independent one-shot timeout/caller-abort gate settles the wrapper even if `fn` ignores the signal. The child abort is best-effort, both late fulfillment and rejection are observed without leaking unhandled rejections, and cleanup/logging run once. Mutation timeout/abort remains `outcome-unknown` without retry.
- A value resolved by `fn` is returned unchanged; validating the response shape is the adapter's
  job.
- A genuine `ProviderFailure` thrown by `fn` bypasses the classifier and is re-created using
  current call labels plus its validated kind/evidence/category as described above. For a mutation,
  preserve its kind/evidence only when `notApplied` is true;
  otherwise normalize to `outcome-unknown`/false. For a read, strip evidence, and normalize a
  branded `outcome-unknown` kind to `faulty`; preserve other kinds. Preserve its validated fixed
  cause category in both cases. Malformed-response adapters use `invalid-response`; no vendor
  text is retained. Timeout/abort overrides this path when its settlement gate wins.
- For any ordinary thrown value, use the classification decision table below. A synchronous
  classifier returning `undefined` intentionally declines classification; that is valid and
  is not a classifier malfunction. Do not invoke a missing classifier or await a classifier.
- Read: timeout or caller abort is `unavailable`; an unclassified failure is `faulty`.
- Mutation: the evidence rule above.
- **Failure logging attempt**. Before rethrowing an operational failure, the wrapper makes
  exactly one logging attempt through
  `call.log`: fixed message `provider call failed`, level `warn` for `unavailable` and `rejected`
  and `error` for `outcome-unknown` and `faulty`, fields `provider`, `operation`,
  `provider_effect`, `provider_failure_kind`, `retryable`, `not_applied`, `cause_category` and
  `duration_ms`. The `Logger` adds `service_name`, `service_version`, `environment` and the
  ambient request or job context. No thrown value, vendor text or payload is passed to the logger.
  Emission is best-effort: a logger or sink failure can mean no line is emitted. A logger that
  throws is contained, never replaces or duplicates the provider failure, and is not retried.
  Success makes no logging attempt. Invalid call arguments fail before invocation and are
  programming errors, not operational provider failures.
- A `call` without a valid `log`, labels, effect or `timeoutMs` is a `TypeError` before `fn` runs.
- No retry, no backoff, no metric, no global state other than the brand; the timer and the abort
  listener are always removed.

**Deterministic classification and cause categories.** For an ordinary thrown value define C as
`thrown-error` for an Error instance, otherwise `thrown-non-error`. Never retain the actual value.
The read/mutation columns below are `(kind, notApplied, causeCategory)`. Validation of a returned
classification includes its object shape, allowed kind/evidence and safe property access.
An unrecognized kind, contradictory evidence, promise/thenable or throwing getter is invalid.

| Classifier case                                               | Read result                                              | Mutation result                                              |
| ------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------ |
| No classifier                                                 | `(faulty, false, C)`                                     | `(outcome-unknown, false, C)`                                |
| Returns `undefined`                                           | `(faulty, false, C)`                                     | `(outcome-unknown, false, C)`                                |
| Returns invalid value/state                                   | `(faulty, false, classifier-failed)`                     | `(outcome-unknown, false, classifier-failed)`                |
| Throws                                                        | `(faulty, false, classifier-failed)`                     | `(outcome-unknown, false, classifier-failed)`                |
| Valid `unavailable`, `rejected` or `faulty`, without evidence | `(returned kind, false, C)`                              | `(outcome-unknown, false, C)`                                |
| Valid `unavailable`, `rejected` or `faulty`, with evidence    | `(returned kind, false, C)`                              | `(returned kind, true, C)`                                   |
| `outcome-unknown` without evidence                            | Invalid for a read: `(faulty, false, classifier-failed)` | `(outcome-unknown, false, C)`                                |
| `outcome-unknown` with evidence                               | Invalid state: `(faulty, false, classifier-failed)`      | Invalid state: `(outcome-unknown, false, classifier-failed)` |

Both thrown-Error and thrown-non-Error variants of every row require future tests. Valid/absent/
declined classification preserves C; classifier malfunction alone uses `classifier-failed`.
Wrapper timeout is `(unavailable, false, timeout)` for reads and `(outcome-unknown, false, timeout)`
for mutations; caller abort substitutes `aborted`. Neither calls the classifier. A genuine
branded failure follows the separate pass-through rule above, not C. Every resulting failure and
its single logging attempt use the same normalized kind/evidence/category.

**`@fixora/platform-adapters/testing`: `createFakeProviderControl()`**

```ts
export type FakeFault = ProviderFailureState;
export interface FakeProviderCallRecord {
  readonly index: number; // 0-based, in call order
  readonly operation: string;
}
export interface FakeProviderControl {
  failNext(fault: FakeFault): void; // queued, consumed by exactly one call, FIFO
  hangNext(): void; // queued, consumed by exactly one call
  failAlways(fault: FakeFault): void; // persistent mode
  hangAlways(): void; // persistent mode
  succeed(): void; // persistent mode back to success; the queue is kept
  reset(): void; // empties the queue, mode success, callCount 0, calls []
  run<T>(operation: string, signal: AbortSignal, produce: () => T | Promise<T>): Promise<T>;
  readonly callCount: number;
  readonly calls: readonly FakeProviderCallRecord[]; // a new frozen array of frozen records per read
}
export function createFakeProviderControl(init: { readonly provider: string }): FakeProviderControl;
```

State transitions of `run`:

1. The call is recorded (`callCount` + 1, a frozen record appended) before anything else.
2. If `signal` is already aborted, `run` rejects with `signal.reason` and consumes no queued
   outcome.
3. Otherwise the outcome is the head of the queue if any (removed), else the persistent mode.
4. Success: `produce` is called and its result returned; `produce` is never called for a fault or a
   hang.
5. Fault: rejects with `new ProviderFailure({ provider, operation, kind, notApplied })`.
6. Hang: the promise stays pending until `signal` aborts, then rejects once with `signal.reason`
   and removes its listener; an abort after settlement has no effect, and later calls are
   unaffected.

So a fake built on the control and called through `invokeProvider` receives the wrapper's signal,
and a hung call is turned into the wrapper's timeout or abort outcome with fake timers rather than
real waits. No network, clock, randomness, environment or persistence.

## 8. Validation acceptance matrix — FUTURE tests

No new API/rule test in this table exists yet. These are acceptance criteria for Phase 2 after
separate human authorization. Section 10 reports existing checks separately.

| Area                | Required positive and deliberate negative cases                                                                                                                                                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Failure privacy     | Four kinds; derived retryability; immutability; invalid labels/kinds; no raw cause/message/constructor/payload; brand versus lookalike; sanitized branded pass-through                                                                                                   |
| Mutation ambiguity  | Timeout/abort; before-send evidence; after-send reset; rejection with/without evidence; malformed mutation response; invalid/throwing classifier; branded failure without evidence; none silently succeeds or retries                                                    |
| Invocation          | Positive/invalid/fractional/nonfinite/zero/out-of-timer-range timeout; missing Logger; already-aborted signal; synchronous throw; unchanged success; hung provider ignores abort; late resolve/reject; timer/listener cleanup; one settlement                            |
| Logging             | One sanitized Logger call per operational failure; correct level/fields; service/environment/version and ambient context using memory sink; throwing logger contained; no raw vendor text or success log                                                                 |
| Fake control        | Every kind/evidence; FIFO versus mode; succeed preserves queue; reset clears state; immutable snapshots; already-aborted call recorded without queue consumption; hang/abort; settled listeners removed; no network/real delays                                          |
| SDK ownership       | Static, bare, type-only/mixed, import-equals, export-from, import-type, literal dynamic/require; bare/scoped/subpaths; exact adapter/test/helper pass; other owning-package files, unlisted test/helper, controller/domain/client/other package fail                     |
| Classification      | Each of three backend and eight platform roots, new adapters root; approved SDK/non-provider pass; unknown external/type import fails; tests excluded only from this classifier; unrelated roots retain existing and known-SDK checks                                    |
| Testing isolation   | Package/self/relative/emitted-JS/re-export/dynamic/require/type edges; testing-exclusive closure; shared dependency retains runtime classification; runtime/testing cycles; importing a fake never grants exemption                                                      |
| New adapter entries | Library and Node-preset capability require dedicated `./server`; correct server passes; root/testing reaches adapter/SDK/registered secret-config fails; inspect all export conditions                                                                                   |
| Database exception  | Unchanged fixture passes; exact three pg pairs pass; second importer/subpath/helper sibling, changed root target, expanded export, new SDK/config path, alternate-condition bypass or lost server-only status fails; browser/client access still fails; no API migration |
| Resolver            | All section 6 mappings; self/cross-package, re-exports/cycles/witnesses; missing/ambiguous/escaping targets, aliases/inherited aliases, unknown workspace name, unsupported exports/assets/loaders/nonliteral imports fail `ARCH_SCAN_FAILED`                            |
| Regression          | Existing suite and scanner fixtures pass on supported runner; exactly one new package; applicable root build/typecheck/lint/format/secret/bundle checks                                                                                                                  |

Add isolated positive/negative fixtures per rule and suite assertions that invoke each new rule.
For the candidate API, tests must cover every classifier-table row for both thrown Error and
non-Error inputs; invalid/throwing getters; constructor/fake-control rejection of
`outcome-unknown` plus `notApplied: true`; unchanged fake state after rejection; read evidence
stripping for classifier and branded pass-through; normalized evidence in logging; fixed labels
across varying customer/payload inputs; and absence of sensitive values in failure/log outputs.
Privacy-negative tests on the test-only adapter example must demonstrate it never derives labels
from its inputs. They do not claim token syntax alone detects sensitive data in a valid token.
Pass-through attribution tests must throw genuine failures with matching and mismatched provider
and operation labels. For reads and mutations, assert the output failure message/fields and the
single logging attempt all use the current call labels, while preserving/normalizing only the
kind, evidence and fixed cause category as specified. No thrown label or extra field survives.
Report new tests separately from existing counts. A test-only port-substitution example proves
two implementations satisfy one Fixora port and callers import no SDK; no production business
port/provider selection is needed.

Before eventual implementation completion, run applicable root commands: `pnpm lint`,
`pnpm format:check`, `pnpm typecheck`, `pnpm test:architecture`, `pnpm test`,
`pnpm test:integration`, `pnpm test:contract`, `pnpm db:validate`, `pnpm build`,
`pnpm bundles:check`. Report missing integration infrastructure explicitly.
`contracts:validate` and `events:validate` do not exist in current root scripts; do not fabricate
results. Record exact SHA, command, environment, exit code and artifact/output.

## 9. Decision ledger and architecture gate

One selected candidate per item; earlier alternatives remain in Git, not in implementation instructions.

| Earlier item | Consolidated disposition                                                                                                    |
| ------------ | --------------------------------------------------------------------------------------------------------------------------- |
| D-1 / D-15   | Shared adapters package placement covered by approved PR #45; no deployable                                                 |
| D-2          | Candidate Node-preset mechanism with observability dependency                                                               |
| D-3 / D-4    | Candidate four kinds, evidence and branded/sanitized failure API                                                            |
| D-5 / D-6    | Required representable timeout; independent settlement; no retry/backoff/circuit breaker                                    |
| D-7 / D-8    | No shared AppError code; capability translation and written convention                                                      |
| D-9          | Candidate deterministic control on `./testing`                                                                              |
| D-10 / D-17  | Approved architecture: exact SDK files, three backend/eight platform roots; candidate resolution/governance in sections 4–6 |
| D-11         | Approved isolation direction; candidate identity graph and fixtures                                                         |
| D-12         | Add one package expectation only after Phase 2 approval                                                                     |
| D-13 / D-18  | Approved database preservation; exact candidate exception; dedicated `./server` for new adapters                            |
| D-14         | READY now; later completion/merge gates; no branch-only DONE claim                                                          |
| D-16         | Candidate required Logger with one sanitized failure call                                                                   |
| D-19         | Fresh evidence below; review fresh full SHA, then explicit human Phase 2 decision                                           |

Architecture policy is approved. API and detailed scanner algorithm remain selected proposals
for human acceptance of this consolidated plan. Earlier recommendations were not blanket-approved.
Plan acceptance, documentation merge, Phase 2 implementation and worker activation are separate
actions; no AI review authorizes them.

| Planning item                  | Boundary                                                                                              |
| ------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Owner                          | Shared mechanism: platform; concrete port/adapter/fake/codes: introducing capability                  |
| Aggregate/state/data/migration | None; no authoritative entity or persisted infrastructure state                                       |
| HTTP/events/jobs/auth/policy   | None introduced; business authority stays unchanged                                                   |
| Idempotency/concurrency        | No retry; preserve ambiguity; callers own dedupe/reconciliation                                       |
| Audit/observability            | No audit write; injected Logger; metrics deferred                                                     |
| Security/privacy               | Fixed metadata, no raw vendor value/cause; server/testing identities                                  |
| Ops fallback                   | Explicit failure; future owning workflow defines reconciliation/Ops escalation                        |
| Deployment/config/client       | Nothing wired/deployed; no secrets/environment examples changed                                       |
| Constitution                   | Vendor isolation §14, privacy §20, ambiguity §23, checks §§29–30; no domain/distributed-system change |

## 10. Fresh Phase 1 evidence (2026-10-18, America/Chicago)

### 10.1 Baseline and compatibility

Evidence was generated in an isolated checkout, preserving the user's existing checkout and
read-only project sources. Baseline checks ran with HEAD detached at current main
`41b27493fedb4eb18d659a824d54c86a294e9d22` before editing this plan.
The branch then returned to the merge commit incorporating that main.

Git comparisons found **no changes** in the following relevant paths between either original
`7f1b45a9d9d51118ee16c0fcf6f1c3cc95064426` or historical inventory
`de8292010eeb003f5c446c702cd220c02ba2a430` and current main:

`apps/{api,worker,ai-worker}`, `platform`, `tests/architecture`, `packages/tsconfig`,
`docs/00-governance`, `docs/02-architecture`, `docs/04-domains/13-ecosystem.md`,
`docs/05-platform`, `docs/06-build`, `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`.

Main's changes since the historical inventory are review tooling/workflows and the two merged
ADR/evidence documents. The 164-file inventory was also freshly reproduced with the current AST
importer below. The old ADR inventory stays historical; this section is current evidence.

`git merge-base origin/main HEAD` returns current main above. Against it, only this plan changes.
No source, manifest, lockfile, requirement, progress record, workflow or worker changes in the PR.
The fetched old plan head was `8fbdf5677c4f4e91edc77b0e1c4444f13f9d0e14`.
Incorporation is a normal merge, not a force push. Recheck main before publication/review;
later relevant changes require refreshed comparisons/checks.

### 10.2 Commands and observed results on current main

| Check                                                 | Observed result / limitation                                                                                                                                                                                                                                                           |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frozen dependency installation                        | Lockfile unchanged; 259 packages. Wrapper pnpm 11.25.0 differs from pinned packageManager 12.6.0. Repository-provisioned Node 24.21.0 used by `pnpm` commands; host Node is 24.19.0. Toolchain difference disclosed, not asserted equivalent                                           |
| `pnpm test:architecture`                              | PASS: existing 13/13 suite tests, 8 successful Turbo tasks, 3 cached builds. First sandbox attempt failed before tests with Windows temp-file EPERM; outside-sandbox rerun passed                                                                                                      |
| `pnpm run workspace:validate`                         | PASS, exit 0: 34 rules, 41 packages, Node 24.21.0                                                                                                                                                                                                                                      |
| `pnpm run secrets:scan`                               | PASS, exit 0: 793 indexed files, 11 patterns, 0 binary skipped, no matches                                                                                                                                                                                                             |
| `pnpm --filter @fixora/architecture-tests build`      | PASS: existing TypeScript utility build                                                                                                                                                                                                                                                |
| `pnpm --filter @fixora/architecture-tests test`       | FAIL, exit 1: 106 passed / 1 failed; 17 passing files / 1 failed. Existing `src/lib/resolve.test.ts:43` uses `join('/', 'repo')`; Windows expects drive-less path but resolver returns a drive-qualified path and null containing package. Predates this plan; no resolver/test change |
| `pnpm exec node scripts/progress-metrics.mjs --check` | FAIL, exit 1: `PROGRESS_CLAIMS_BLOCK_MISSING`, no `<!-- progress-metrics -->` claims block. Actual current result, not older “two stale findings” assumption; no report repair                                                                                                         |
| Existing AST importer, selected trees                 | PASS: 164 files, zero syntax/nonliteral parse problems; complete identities below                                                                                                                                                                                                      |
| Existing workspace scanner/browser mapping helpers    | 345 source files, zero scanner failures; no selected-tree unresolved edges; database root-to-pg edges match section 5. Inspection with existing helpers, not new graph enforcement                                                                                                     |

No global claim of passing CI, full build, all unit tests or new-rule readiness. The Windows fixture
and progress-check failures remain baseline issues. Before implementation completion, the
verification owner must obtain a supported-runner result or separately reviewed fix for applicable
baseline failures and use pinned pnpm. No test changes are included in Phase 1.

Final document checks also passed on the consolidated branch: workspace validation (34 rules,
41 packages), staged-file secret scan (794 indexed files, 11 patterns, no matches),
`git diff --check` and `git diff --cached --check`. Because the repository normally ignores
`docs/` for formatting, this plan was explicitly formatted and checked with
`node node_modules/prettier/bin/prettier.cjs --check --ignore-path NUL docs/implementation/FIX-PLAT-008-plan.md`.
The embedded reproduction snippet was executed verbatim on the current-main merge tree and
returned 164 files and the same source-manifest hash below. Only this plan is staged/changed
against current main; source compatibility comparisons return no other path differences.

The prior user-reported passes at `de82920` are historical. The fresh 13/13 result is independently
reproduced locally at current main, not GitHub CI. Neither tests proposed rules, which do not exist.

### 10.3 Source inventory method and reproduction

Enumerate Git-tracked supported source in all eleven existing selected `src` trees.
Use existing `createParseProgram/extractImports`, reject parse problems, record Git blob identities.
Counts: 82 runtime candidates, 3 dedicated testing entries, 76 tests, 3 helpers.
Only direct runtime third-party import is `pg-driver.ts:1 -> pg`. Other pg importers:
`pg-driver.test.ts:1` and `test-support/pg-test-admin.ts:1`. Remaining external modules are
`vitest` in tests. Node built-ins are separate. All three backend `main.ts` files remain
`export {}` skeletons. No unregistered runtime library found; vendor internals not inspected.

After checking out the pinned main and installing pinned tools, run this read-only snippet via
`pnpm exec node --input-type=module` from repository root. It uses the existing AST extractor
and implements no new enforcement rule:

```js
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { isBuiltin } from 'node:module';
import { createHash } from 'node:crypto';
import { createParseProgram, extractImports } from './tests/architecture/src/lib/imports.ts';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const sha = git('rev-parse', 'HEAD');
const roots = [
  'apps/api',
  'apps/worker',
  'apps/ai-worker',
  ...[
    'audit',
    'auth',
    'config',
    'database',
    'errors',
    'feature-flags',
    'observability',
    'policy',
  ].map((x) => 'platform/' + x),
];
const paths = git('ls-tree', '-r', '--name-only', sha, '--', ...roots.map((x) => x + '/src'))
  .split('\n')
  .filter((x) => /\.(?:[cm]?[jt]sx?)$/.test(x));
const program = createParseProgram(paths.map((x) => resolve(x)));
const rows = paths.map((path) => {
  const file = program.getSourceFile(resolve(path));
  if (!file) throw new Error('Missing source: ' + path);
  const parsed = extractImports(program, file);
  if (parsed.problems.length) throw new Error(JSON.stringify({ path, problems: parsed.problems }));
  return {
    path,
    blob: git('rev-parse', sha + ':' + path),
    imports: parsed.imports,
    external: parsed.imports.filter(
      (x) =>
        !x.specifier.startsWith('.') &&
        !x.specifier.startsWith('@fixora/') &&
        !isBuiltin(x.specifier),
    ),
  };
});
console.log(
  JSON.stringify(
    {
      sha,
      files: rows,
      source_manifest_sha256: createHash('sha256')
        .update(rows.map((x) => x.path + ' ' + x.blob).join('\n') + '\n')
        .digest('hex'),
    },
    null,
    2,
  ),
);
```

Verify a clean source diff first: the parser reads checkout bytes while table identities are Git
blobs. Source-manifest SHA-256 (sorted Git path, space, blob SHA, LF per record):
`98acee79cfb3b365d77f87524ae874be5dd6e3d2fb5863a3ee056df7afc9a81d`.
The plan cannot safely contain its own future commit SHA; review dispatch pins it externally.

### 10.4 Manifest inventory at current main

All eleven manifests were read. Runtime fields include dependencies, optionalDependencies and
peerDependencies. Dev/tool dependencies confer no runtime permission. Exports and imports are
separate evidence.

| Manifest                              | Git blob SHA                               | Runtime dependencies                                                                         | Exports keys     |
| ------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------- | ---------------- |
| `apps/api/package.json`               | `85a4ac3098d52bf7185a0674ad3c9f2d8464a0ad` | none                                                                                         | none             |
| `apps/worker/package.json`            | `859d78593315d233f32014a83b3bef7b80c6ea8b` | none                                                                                         | none             |
| `apps/ai-worker/package.json`         | `cc7c15bb8dcd31fc7df8cf113356aeab59f4da8c` | none                                                                                         | none             |
| `platform/audit/package.json`         | `7f6f1f6603c433f024a433412e75c3df62149a3c` | `@fixora/platform-database`, `@fixora/platform-observability`, `@fixora/shared-types`        | `.`              |
| `platform/auth/package.json`          | `39ab829e45344fc0d0b10de0b3bc5030ae4a6f50` | `@fixora/platform-errors`, `@fixora/shared-types`                                            | `.`, `./testing` |
| `platform/config/package.json`        | `8989655f13d2c3f0c6dc367c4b15f5b6754b56fb` | none                                                                                         | `.`, `./public`  |
| `platform/database/package.json`      | `aa581ff8bce7d91813ea666e0686867178631de8` | `@fixora/platform-config`, `@fixora/platform-errors`, `@fixora/platform-observability`, `pg` | `.`              |
| `platform/errors/package.json`        | `33beb1f0f5bfbb09e21e5898bc6368a6a1222fd4` | `@fixora/shared-types`                                                                       | `.`              |
| `platform/feature-flags/package.json` | `a7f323101d235b1558e5c900fb2534e66329cb08` | `@fixora/shared-types`                                                                       | `.`, `./testing` |
| `platform/observability/package.json` | `5c8c535e6dffd6cd9f6b4614d245c1c4d47d46c8` | `@fixora/platform-config`, `@fixora/platform-errors`, `@fixora/shared-types`                 | `.`              |
| `platform/policy/package.json`        | `869b43b294f65425e2b9bbdea62ac2f7aebbb21f` | `@fixora/platform-errors`, `@fixora/shared-types`                                            | `.`, `./testing` |

### 10.5 Complete per-file current-main inventory

`runtime` means a classification candidate, not proven execution. `testing` is the export target;
shared dependencies stay runtime. `helper` is excluded from classification but subject to exact
SDK permissions and runtime isolation. The table shows only direct third-party specifiers;
workspace and built-in edges were parsed but omitted. All 164 source blobs are identified.

| Source path                                             | Class   | Git blob SHA                               | Direct third-party modules |
| ------------------------------------------------------- | ------- | ------------------------------------------ | -------------------------- |
| `apps/ai-worker/src/main.ts`                            | runtime | `3460bc919435313f0c8fecdaf5d519413c95a565` | none                       |
| `apps/api/src/main.ts`                                  | runtime | `d09110f1cb3bd808d97020d6bc84161b3684d7a6` | none                       |
| `apps/worker/src/main.ts`                               | runtime | `7aa763169bd86c3492fa3f4d72c5741fd1092aab` | none                       |
| `platform/audit/src/audit.integration.test.ts`          | test    | `ca74e05d3681965f968a5e15dac45bc774e448c5` | `vitest`                   |
| `platform/audit/src/index.test.ts`                      | test    | `2f7b87d78dc7e4d110d9bbc8efc84dbc471f8402` | `vitest`                   |
| `platform/audit/src/index.ts`                           | runtime | `7b76622346e0161159226b722009544173773e26` | none                       |
| `platform/audit/src/record.test.ts`                     | test    | `ae2f1d09fbb3496c02592f8f2e5bc1f560034140` | `vitest`                   |
| `platform/audit/src/record.ts`                          | runtime | `7ec34344eac55e5f5e3959003295e1068e9e8f6c` | none                       |
| `platform/audit/src/test-support/audit-test-admin.ts`   | helper  | `d6d9d13b38262d5da410436904d342ab7e4b8756` | none                       |
| `platform/auth/src/authenticate.test.ts`                | test    | `18514d704c27c33dc7823e45e23b8b8d85a95ecc` | `vitest`                   |
| `platform/auth/src/authenticate.ts`                     | runtime | `6f1985e3e416df71a77ffc26c81e079c36d8861a` | none                       |
| `platform/auth/src/authorization-errors.test.ts`        | test    | `dde25c5394b6db387fad4d40acf7f1442f832164` | `vitest`                   |
| `platform/auth/src/authorization-errors.ts`             | runtime | `fd6a00c2baa64b2a7c7708a867b9005d377dabbb` | none                       |
| `platform/auth/src/authorize.test.ts`                   | test    | `41564ab62ac729e4d936975d34659c3f332ed0a2` | `vitest`                   |
| `platform/auth/src/authorize.ts`                        | runtime | `a76cd3786730dc0cfcd707e356966f4032e848ee` | none                       |
| `platform/auth/src/authorizer.test.ts`                  | test    | `e98fc5c6285f590c466c5536da52ea9a415dc24b` | `vitest`                   |
| `platform/auth/src/authorizer.ts`                       | runtime | `7a6814dda120b283294690b185d46c94dbcf8c2d` | none                       |
| `platform/auth/src/credential.test.ts`                  | test    | `484668ce89c3aaf6320113effc9e208998b110af` | `vitest`                   |
| `platform/auth/src/credential.ts`                       | runtime | `b2cb2ea3dffbb8d9ce784efd7e259352759193ec` | none                       |
| `platform/auth/src/errors.test.ts`                      | test    | `812a0cb6eac60d1e6bb3e2aa00873d712cebb88f` | `vitest`                   |
| `platform/auth/src/errors.ts`                           | runtime | `d94ec71b58bd13dbd1ef54e64f08412656f2b544` | none                       |
| `platform/auth/src/index.test.ts`                       | test    | `74db50265b7d93cf24cb1c84b9a6ef8c3814a7fa` | `vitest`                   |
| `platform/auth/src/index.ts`                            | runtime | `992be8cee9a90fecfe4ce7c85198224d9dd9a8b6` | none                       |
| `platform/auth/src/permission.test.ts`                  | test    | `75cd4a1ac2677e9ae2cd8725e671d67adeacb7fa` | `vitest`                   |
| `platform/auth/src/permission.ts`                       | runtime | `f007660ba1fcb72a4c0f6b6afb5befeebd25ecfe` | none                       |
| `platform/auth/src/principal.test.ts`                   | test    | `0bc6a22a6693e83da36726c5d3c208f62503152b` | `vitest`                   |
| `platform/auth/src/principal.ts`                        | runtime | `b0ff3ed5b557c662bb65649b5f5a6e7480a0bc28` | none                       |
| `platform/auth/src/provider.test.ts`                    | test    | `5bed11060c3d0daea588ef06509306debc80fa3f` | `vitest`                   |
| `platform/auth/src/provider.ts`                         | runtime | `95d19c0574d2ea94ef7a115ab012351890c5bab1` | none                       |
| `platform/auth/src/testing.test.ts`                     | test    | `267287b7e5fb210728716cbf9de235ce70c2a8b3` | `vitest`                   |
| `platform/auth/src/testing.ts`                          | testing | `06fc44bf3549228e5c35c798d46db8832a102576` | none                       |
| `platform/config/src/environments.ts`                   | runtime | `57bee2799991b8280521aa2db8f8972594a07df7` | none                       |
| `platform/config/src/error.test.ts`                     | test    | `80080d3896f7341733cfbd3d25deb55d2da0154a` | `vitest`                   |
| `platform/config/src/error.ts`                          | runtime | `ab543c27064b4553dcd461ee3c6f0a29eb08e269` | none                       |
| `platform/config/src/fields.test.ts`                    | test    | `3da180bb61ced0ab231a74d2fe4715cfd92f645e` | `vitest`                   |
| `platform/config/src/fields.ts`                         | runtime | `925a945977a7f504b66b8d750a1c1531545dea00` | none                       |
| `platform/config/src/index.ts`                          | runtime | `4fe4d9319a15564178c3fb03b15fbb962e1ae7b2` | none                       |
| `platform/config/src/load.test.ts`                      | test    | `69da8d4c908bf334581a49c0fbce5073febcfe56` | `vitest`                   |
| `platform/config/src/load.ts`                           | runtime | `9344bf9efe5c7195b465a6b323821ba4bedb191c` | none                       |
| `platform/config/src/public-loader.ts`                  | runtime | `bd75d9999721c6ebef05136a3568a2960c64808a` | none                       |
| `platform/config/src/public.test.ts`                    | test    | `4e1312f51f0e775953fc519a07b3ab649131475d` | `vitest`                   |
| `platform/config/src/public.ts`                         | runtime | `6ca90452377403a8f298688724791a01c3d61253` | none                       |
| `platform/config/src/secret.test.ts`                    | test    | `86fda6a0e2b8aecc872f3a08f92470f335150e80` | `vitest`                   |
| `platform/config/src/secret.ts`                         | runtime | `fdf957a48f2efa145ee0318458e8c120caafff65` | none                       |
| `platform/config/src/section.test.ts`                   | test    | `49be8e5c6036a285c0c02808a5bcb6acfd242d00` | `vitest`                   |
| `platform/config/src/section.ts`                        | runtime | `07ac27fd378e273954c01dcd0e2ce52991c5109f` | none                       |
| `platform/config/src/sections/public-runtime.ts`        | runtime | `35f97f02df0700bec38fb88f391b7be396a79550` | none                       |
| `platform/config/src/sections/runtime.test.ts`          | test    | `9fda3014c204efa053386f7fe4097c75b6dc5bd2` | `vitest`                   |
| `platform/config/src/sections/runtime.ts`               | runtime | `3ed5c4718dddd579641eb6856139a450874904fd` | none                       |
| `platform/config/src/server.test.ts`                    | test    | `30aabb98d17487e00956d931f517c0dc20a54bab` | `vitest`                   |
| `platform/config/src/server.ts`                         | runtime | `b30f5f1bebd5a9c72e8f23483f60c1366ad059c8` | none                       |
| `platform/config/src/summary.ts`                        | runtime | `7c3ed7efe4fc5d95f59d961bf6bca4b945fa34a4` | none                       |
| `platform/database/src/cli.test.ts`                     | test    | `f597cd441e7abdb0617db9b7f83415ea06a85cfd` | `vitest`                   |
| `platform/database/src/cli.ts`                          | runtime | `33544e6ef301814a50a746257f5cf116469e76b2` | none                       |
| `platform/database/src/config.test.ts`                  | test    | `2b231c93e7beb9531e09efdef14c0358adcaa629` | `vitest`                   |
| `platform/database/src/config.ts`                       | runtime | `d141471421ef2f1f93048ebe896faa496e91debc` | none                       |
| `platform/database/src/database.integration.test.ts`    | test    | `215aec3122c7d1a4102afd4c958e68fb2b911864` | `vitest`                   |
| `platform/database/src/database.test.ts`                | test    | `bbf9badd1bf22898dcb4131e23c0552213ed72e1` | `vitest`                   |
| `platform/database/src/database.ts`                     | runtime | `0a9900a0086376fbe4b5842ff814cb99da96a061` | none                       |
| `platform/database/src/driver.ts`                       | runtime | `46fdaa3f12ca88fe7ebdcd44f7ed3497c28cec77` | none                       |
| `platform/database/src/errors.test.ts`                  | test    | `f6b2ab838a626a839b0f2c0e54c25e22541b04ef` | `vitest`                   |
| `platform/database/src/errors.ts`                       | runtime | `29d0cc16f37385e809f59d824c5812d2f19362fa` | none                       |
| `platform/database/src/index.test.ts`                   | test    | `c2361a2884a2914b909f1f55293c47921a6149c4` | `vitest`                   |
| `platform/database/src/index.ts`                        | runtime | `da5b29d3bfef40bd6dcb6f908c04aace687acc0e` | none                       |
| `platform/database/src/migrations.integration.test.ts`  | test    | `363c21dddc6013a06f98b42e1d54b60fb2e2f34d` | `vitest`                   |
| `platform/database/src/migrations/baseline.test.ts`     | test    | `49eff6853cfffb8f304bec7ab214cc262ba54d9d` | `vitest`                   |
| `platform/database/src/migrations/errors.test.ts`       | test    | `64817aa7e13b1b1d73fcb0e6507e2f3d85cb37a9` | `vitest`                   |
| `platform/database/src/migrations/errors.ts`            | runtime | `3c092061fcca0c91b4b31d7f2c36ed29b6b8a0da` | none                       |
| `platform/database/src/migrations/files.test.ts`        | test    | `52834407f659d3ef567c48152230bb99ecb6bd6f` | `vitest`                   |
| `platform/database/src/migrations/files.ts`             | runtime | `e8c633e5c199118466cc80c7be9edfb76d69426c` | none                       |
| `platform/database/src/migrations/findings.ts`          | runtime | `a94380b8dcf25ffb604c590d2fbea6b1639cb2b6` | none                       |
| `platform/database/src/migrations/ledger.test.ts`       | test    | `53bdcaeb336c091d35f46a5987b3b935b17bed0a` | `vitest`                   |
| `platform/database/src/migrations/ledger.ts`            | runtime | `81b6d6221ddf089e9b87bee4c984c1d4611d49b1` | none                       |
| `platform/database/src/migrations/lock.test.ts`         | test    | `0f2f62e1f2ceee707248dfb901d340fb73d46457` | `vitest`                   |
| `platform/database/src/migrations/lock.ts`              | runtime | `8a0cdd75352cf675aac9eb2740b4d8b2e8114d5e` | none                       |
| `platform/database/src/migrations/runner.test.ts`       | test    | `d16bb41740f2189508a78be761baec46caa82e7a` | `vitest`                   |
| `platform/database/src/migrations/runner.ts`            | runtime | `b4c286585cd226b25b1204632db09aa2e824ec3b` | none                       |
| `platform/database/src/migrations/sql-scan.test.ts`     | test    | `3a464c2af4d8e59ef4db9047f9c2cba77b8cb981` | `vitest`                   |
| `platform/database/src/migrations/sql-scan.ts`          | runtime | `190dc1d0f7455414ef3acbefb9dfd9c6bf84d0c6` | none                       |
| `platform/database/src/migrations/validate.test.ts`     | test    | `21c97f90bddad28bd98ce5395d8ab165ff010306` | `vitest`                   |
| `platform/database/src/migrations/validate.ts`          | runtime | `3ea5b7ef64e094e9901a9add4bfc3f721c582cbf` | none                       |
| `platform/database/src/pg-driver.test.ts`               | test    | `c0220a65ff468b66bd2c82f94dd6fa17c92373e1` | `pg`, `vitest`             |
| `platform/database/src/pg-driver.ts`                    | runtime | `69b477798c67843b10ce3a059295dca50ff82291` | `pg`                       |
| `platform/database/src/provision.test.ts`               | test    | `9b86111e3a8549186b7fa62b8cffcc22fbff4829` | `vitest`                   |
| `platform/database/src/provision.ts`                    | runtime | `071c4bde60589acd1eeb9b82718dc98ad71f0af5` | none                       |
| `platform/database/src/schemas.test.ts`                 | test    | `f17b92cc4941ba2eaec5e41bade4146c12ed5183` | `vitest`                   |
| `platform/database/src/schemas.ts`                      | runtime | `2406324a75fa1cf36b7b183e0fb0f031af46114f` | none                       |
| `platform/database/src/test-support/fake-driver.ts`     | helper  | `2bda0cbe355aa7fcc2f9398f7a33d5c433d6225a` | none                       |
| `platform/database/src/test-support/pg-test-admin.ts`   | helper  | `e34125fc354501ab51016fac936dfc8248763254` | `pg`                       |
| `platform/database/src/timing.ts`                       | runtime | `fd76e13f48043774b2523cd169b92c58958a5633` | none                       |
| `platform/database/src/transaction.integration.test.ts` | test    | `0fafd94896d0099c2e0163868e3c1c5b6a5038e1` | `vitest`                   |
| `platform/database/src/transaction/errors.test.ts`      | test    | `0088813963198c3fc1b983c30baaf39d95c2731a` | `vitest`                   |
| `platform/database/src/transaction/errors.ts`           | runtime | `2646b0c19000d38e84e76c4097ecd364cedcfc26` | none                       |
| `platform/database/src/transaction/normalize.test.ts`   | test    | `b322ee386a25a418ef024dc9386a606541d05410` | `vitest`                   |
| `platform/database/src/transaction/normalize.ts`        | runtime | `007c0d0258de0364e73dfc63fb62424cb0071b4f` | none                       |
| `platform/database/src/transaction/params.test.ts`      | test    | `ae0acc9c6b2d94d86890c1cf24ac45f903726736` | `vitest`                   |
| `platform/database/src/transaction/params.ts`           | runtime | `6fa7d2f770a3292d1007631bc4dbebc6fb051e63` | none                       |
| `platform/database/src/transaction/transaction.test.ts` | test    | `c9ac473f6db2b871980e4db6792c4da5c10da3f9` | `vitest`                   |
| `platform/database/src/transaction/transaction.ts`      | runtime | `f13a0f75325cca22f51c6f8d16488f40600bfb2c` | none                       |
| `platform/database/src/verify.ts`                       | runtime | `d3133496401678cb238434d851309aa032ebfd60` | none                       |
| `platform/errors/src/app-error.test.ts`                 | test    | `524775655ef9c9e7f15bed4127f02760253126ed` | `vitest`                   |
| `platform/errors/src/app-error.ts`                      | runtime | `97d71c522f261e429754b274080b85e212672542` | none                       |
| `platform/errors/src/catalog.test.ts`                   | test    | `1b694db9d300c7dddac26938235db488cfbbdba4` | `vitest`                   |
| `platform/errors/src/catalog.ts`                        | runtime | `f7be4672d1247b88b2c2fe6a28ded9b75573cbb4` | none                       |
| `platform/errors/src/definition.test.ts`                | test    | `1607da577a837adb9d1c7710c310f4b1ad6f66c7` | `vitest`                   |
| `platform/errors/src/definition.ts`                     | runtime | `a120d7588089f61f7f93d79a0c1e5b51de91362f` | none                       |
| `platform/errors/src/http.test.ts`                      | test    | `fa55f54b061c97315492c00c6a568deb3149c549` | `vitest`                   |
| `platform/errors/src/http.ts`                           | runtime | `8ce98a78b8ec49ec2d0eb25420ace807b0b00d8a` | none                       |
| `platform/errors/src/index.test.ts`                     | test    | `d87d52f7bc3aff1ec7f8bb53eb4e82d8b76d3a8f` | `vitest`                   |
| `platform/errors/src/index.ts`                          | runtime | `cb1fb57481956b7057f2d496956ab6e39ed8d5e0` | none                       |
| `platform/errors/src/normalize.test.ts`                 | test    | `05ed7c7fa3aee0f2d3fa0c1eb1a3480436a821d2` | `vitest`                   |
| `platform/errors/src/normalize.ts`                      | runtime | `858037a17ab75da18361ba180104d1f900360c2b` | none                       |
| `platform/errors/src/taxonomy.test.ts`                  | test    | `860cb8a72c28160f80a6a8924a414278bc1efb56` | `vitest`                   |
| `platform/errors/src/taxonomy.ts`                       | runtime | `00f38e8b7c07643257be146a7a7348c775c89476` | none                       |
| `platform/feature-flags/src/definition.test.ts`         | test    | `2a03c2d803d69ea007041bf67470ab51dee404f3` | `vitest`                   |
| `platform/feature-flags/src/definition.ts`              | runtime | `983fe0afae823b5c7923bcd74e839cebbe4bbd87` | none                       |
| `platform/feature-flags/src/index.test.ts`              | test    | `198dfbb83cb3fcbcfa0ea1fd57aef2a8a976c3df` | `vitest`                   |
| `platform/feature-flags/src/index.ts`                   | runtime | `ab513a9e954218b93cc372323ac44ab170079254` | none                       |
| `platform/feature-flags/src/resolve.test.ts`            | test    | `e28f921640d5072dd8636df4e642a98b7da7b354` | `vitest`                   |
| `platform/feature-flags/src/resolve.ts`                 | runtime | `6bb1eaea67196745d5f0c98df76b1894d446cece` | none                       |
| `platform/feature-flags/src/source.ts`                  | runtime | `2cea0ce66d28a3bfc6aebd24824abb18d7ead626` | none                       |
| `platform/feature-flags/src/state.test.ts`              | test    | `8ef588a1e79f0bd153f9273b5bac2bba15b8b982` | `vitest`                   |
| `platform/feature-flags/src/state.ts`                   | runtime | `73988463da3e2cb11072f6438c5764787d981166` | none                       |
| `platform/feature-flags/src/testing.test.ts`            | test    | `5165671c6baffbc53dd3048ad4c2974bee2d6741` | `vitest`                   |
| `platform/feature-flags/src/testing.ts`                 | testing | `c389c6c2a2664db869516fd65c1b7c1cdec17f30` | none                       |
| `platform/observability/src/async-context.test.ts`      | test    | `f0bfe6785a9feb27e8d0bdda6ac664515eef5263` | `vitest`                   |
| `platform/observability/src/async-context.ts`           | runtime | `182df1191b017167c8e2e370da48596abad62f21` | none                       |
| `platform/observability/src/config-summary.test.ts`     | test    | `f139e4b1f6ff62c98dcd6bc3c5e7dc8c597c664e` | `vitest`                   |
| `platform/observability/src/config-summary.ts`          | runtime | `87cdb5799b511964756cf1a547eae993788d5ab5` | none                       |
| `platform/observability/src/context.test.ts`            | test    | `827b8bfaea839da909535f81ac321f6661708101` | `vitest`                   |
| `platform/observability/src/context.ts`                 | runtime | `e65dbeda1a10d0f1f6c1487355683154504c1104` | none                       |
| `platform/observability/src/describe-error.test.ts`     | test    | `a14270173ef3ab4a34cd22609ff4109e552f6291` | `vitest`                   |
| `platform/observability/src/describe-error.ts`          | runtime | `4ad9a766155cd15ee6d3e05ee3553ae57845666d` | none                       |
| `platform/observability/src/flow.test.ts`               | test    | `f02e796f2b9c696426c39def33e00839a0b63a5c` | `vitest`                   |
| `platform/observability/src/http.test.ts`               | test    | `76d7fae2c89bf4f030d55305053165f02dd4b076` | `vitest`                   |
| `platform/observability/src/http.ts`                    | runtime | `138f3f37f4129eab7f90b886c1c4b7161f822f1a` | none                       |
| `platform/observability/src/identity.test.ts`           | test    | `8681041df1c51e7cadd2677b6f971b03940aadb6` | `vitest`                   |
| `platform/observability/src/identity.ts`                | runtime | `479530bf74dd17e66b87f74b6f2cb8c30f841bbb` | none                       |
| `platform/observability/src/index.test.ts`              | test    | `67e89d1cddf80d7a35eb2339d591cdfb6a8a8ad3` | `vitest`                   |
| `platform/observability/src/index.ts`                   | runtime | `ba0c9b7f81ca442b2bd853b41aca11e2612470ec` | none                       |
| `platform/observability/src/levels.test.ts`             | test    | `e5aab854468c3f738cce1ab3c946c98f5bc5cccf` | `vitest`                   |
| `platform/observability/src/levels.ts`                  | runtime | `706caec5257103212a67eb3e6125f753bd64d6b6` | none                       |
| `platform/observability/src/logger.test.ts`             | test    | `af1a6704bff01b9370a0753346f33539adf6ddf9` | `vitest`                   |
| `platform/observability/src/logger.ts`                  | runtime | `158c97715e8f664485559ad9791377bb3b25833c` | none                       |
| `platform/observability/src/normalize.test.ts`          | test    | `aace8cd9efae9eca996433168af110383c44a877` | `vitest`                   |
| `platform/observability/src/normalize.ts`               | runtime | `0095d1645c12c3dcbe94ff26475f1b4b9b0fb705` | none                       |
| `platform/observability/src/record.test.ts`             | test    | `fb483d75645e01b53e5b792c5b90cb3b53860640` | `vitest`                   |
| `platform/observability/src/record.ts`                  | runtime | `e5c240c61e4a15a6f3991206de9d51be5a746e1c` | none                       |
| `platform/observability/src/sinks.test.ts`              | test    | `b1630f09f422640f2f48e3f867bc3da6dbf2e702` | `vitest`                   |
| `platform/observability/src/sinks.ts`                   | runtime | `3a4358ef0bd609cf9a9d5ab8a1ca4372d4bd3c4c` | none                       |
| `platform/policy/src/definition.test.ts`                | test    | `9089ede3414a12567d8f5dc5fb6a5c36ab63c7dc` | `vitest`                   |
| `platform/policy/src/definition.ts`                     | runtime | `62e625a06fadc348c2a8d1786b3f60dc05527455` | none                       |
| `platform/policy/src/errors.test.ts`                    | test    | `eaba3f1c5a0c0c7bd4502f544e3dd716ab777ecf` | `vitest`                   |
| `platform/policy/src/errors.ts`                         | runtime | `8fe01e18a9fab1cdca918a29b76f0796ad31a1c6` | none                       |
| `platform/policy/src/evaluate.test.ts`                  | test    | `89f2dcadf2da7db818dc9d978fcc7a3b386ca1d0` | `vitest`                   |
| `platform/policy/src/evaluate.ts`                       | runtime | `d981531cf2236acb0e7f0aae18eca96a5757883d` | none                       |
| `platform/policy/src/index.test.ts`                     | test    | `2dcc7f7c68776c52407a17f7256986943b034a4d` | `vitest`                   |
| `platform/policy/src/index.ts`                          | runtime | `abd11c7f97afdb157236d037e29c2897c90cc85f` | none                       |
| `platform/policy/src/json.ts`                           | runtime | `ea6bd57bcbfd14095ac8bbeee1aa8b21e05a37ab` | none                       |
| `platform/policy/src/source.ts`                         | runtime | `1afed9b8e86028cac70c2bb545658051adfaf85f` | none                       |
| `platform/policy/src/testing.test.ts`                   | test    | `d173b6c26bcee56fc97606ee9daa1d1aac4535e6` | `vitest`                   |
| `platform/policy/src/testing.ts`                        | testing | `1d042d36cf10781a8770d199ff1a0e23692e47bc` | none                       |
| `platform/policy/src/version.test.ts`                   | test    | `99a87d9d720edc116ead9e0589e5ecbb39015f97` | `vitest`                   |
| `platform/policy/src/version.ts`                        | runtime | `087960da8b628315a7f16fb6e3e91446422a114e` | none                       |

## 11. Publication, independent review and next human decision

Before publication: format this file, check whitespace and exact changed-path scope, run workspace
and staged-file secret validation, verify READY/prerequisite/main ancestry and record remote main.
Publish a normal fast-forward update of the requirement branch and open a plan-only PR to main.
Do not merge it.

Manually dispatch `engineering-phase1-review.yml` on `main` with `requirement_id=FIX-PLAT-008`,
`reviewed_sha=<fresh full 40-character published plan commit>` and this plan path.
Never dispatch a placeholder. Trusted-main code reviews the plan; reviewed-branch code is not
executed. Read both `phase1-evidence.json` and `phase1-review.json`. Verify SHA, trusted main,
parentage/merge base, exact plan hash, one-path diff, requirement/prerequisite state and findings.
The collector does not run tests or prove ADR acceptance merely by listing its path; GitHub merge
metadata and explicit human approval are separate evidence above. The pilot receives this plan,
but does not automatically retrieve every linked source. All recommendations remain advisory.

Next human decision: accept or amend this consolidated plan and candidate API/scanner contract,
considering fresh review findings and disclosed baseline failures. Documentation merge and
explicit Phase 2 authorization remain separate decisions. The local Claude worker stays inactive;
a blocked review never enters its automatic loop. A changed plan or relevant main change needs
fresh evidence and review at the new SHA.

## 12. Phase 2 implementation record

Phase 2 was explicitly authorized by the human in this chat on 2026-10-18: implement the approved
PR #47 plan, test everything, and merge the implementation if the results support it. The Claude
worker must remain inactive. This supersedes the historical Phase 1 "not authorized" statements
above for implementation only; it does not rewrite the original acceptance record or authorize
worker activation, deployments, new vendors or another requirement.

Implementation starts from main `590aed5960854b3aa0b35560b98c8cc12ccfc8c8` on
`req/FIX-PLAT-008-implementation`. The accepted PR #47 head remains
`0661ba72afc35beb85cef29c8352a490ccb4403e`. The architecture gate is unchanged: this is a
vendor-neutral mechanism plus the approved scanner rules, with no authoritative business state,
API, event, job, migration, policy, new service, credential or deployed resource.

Reviewed minimum supporting-file adjustments, recorded before editing those files:

- Add `tests/architecture/src/lib/test-support/provider-fixture.ts` to share deterministic
  temporary provider fixtures across the new negative-rule tests. It grants no production permission.
- Add `.github/workflows/provider-boundary-checks.yml` to run the applicable root checks under
  pinned Node/pnpm on Linux with an ephemeral PostgreSQL service. This is verification, not a
  deployment or local-worker trigger; permissions are read-only and no production secret is used.
- The existing tooling-only `packages/eslint-config` exports `./index.js` and `./next.js` map
  directly to those same scanned source files. These exact existing mappings are recorded rather
  than treating arbitrary build layouts as safe. Unimported JSON exports of `packages/tsconfig`
  are preset configuration, not runtime source entrypoints; loading JSON from a required source
  graph still fails. Extended preset files are read and checked for aliases/cycles/symlinks.

Verification and completion evidence will be recorded here after execution. No DONE claim is made
on this implementation branch. The separate post-merge progress reconciliation remains a human
decision under section 3 and Operating Manual §24; no worker or automatic next requirement starts.

The first full lint run exposed an existing `no-useless-escape` error in
`scripts/engineering-control/review-phase1.mjs` (the diagnostic-field allowlist). Minimum scope
adjustment recorded before repair: remove only the unnecessary regex escape, preserving the
allowlisted characters and all review/worker behavior. This is not a new review API or worker run.

Full Linux CI exposed three additional pre-existing formatting failures. Minimum mechanical scope
adjustment, recorded before repair: format `engineering/control/review.schema.json`,
`scripts/engineering-control/review-validation.mjs`, and its `.test.mjs`. No validation/schema
semantics or approval powers change. The verification workflow also serializes integration tasks
because the existing audit/database suites share the dedicated guarded test database; their guards
must not be disabled. A separate always-run workspace unit-test step ensures a failing repository
precheck does not prevent the remaining package tests from actually running. Failed root checks
remain failures. Progress-evidence repair is awaiting separate human direction.

The human separately approved fixing the evidence check in this chat. Before editing, the repair
scope is `scripts/progress-metrics.mjs`, `scripts/progress-metrics.test.mjs`, and Operating Manual
§24's explanation of implementation evidence. A requirement-prefixed, non-merge commit must change
something beyond documentation to count as implementation; a plan-only commit or an empty/merge
commit is not completion evidence. Actual implementation still needs reachability from main AND a
DONE requirement status. No status or count is raised to bypass the check. Regression tests cover
planning-only, branch-only, empty/forged-merge, and genuine implementation evidence. This approval
does not activate the worker or begin another requirement.

The same repair preserves legitimate merged partial work: explicit IN_PROGRESS/BLOCKED status is
not an evidence discrepancy and never contributes to DONE. A commit cannot force a completion
claim before the remaining acceptance/merge gates. This allows truthful post-merge reconciliation
without falsifying the requirement status merely to pass the evidence check.

CI resource evidence: the old TypeScript-preset compiler tests exceeded their unchanged 5-second
test budget when ten workspace tasks competed on a small hosted runner. The unit task graph now
runs with `--concurrency=2` (same root command/tests/assertions, no skips or raised timeout), and
integration tasks use `--concurrency=1` to respect their existing shared-database guards. Native
JavaScript-only tooling does not require an invented tsconfig; required TypeScript source and all
selected runtime packages still do. Unimported tooling test fixtures do not redefine runtime config.

Final local mechanism verification: 147 adapter tests pass, including every classification-table
row for Error/non-Error throws, rejected async classifiers without unhandled rejection, independent
timeouts/abort races, privacy/logging and deterministic fake substitution. The repository suite has
18 architecture assertions (the existing 13, four provider rules, and a rule-wiring assertion).
Discovery now diagnoses unenumerable package directories rather than treating inaccessible
manifests as absent; POSIX permission fixtures are explicitly Linux-only. Full Linux CI at the
published implementation SHA remains the merge gate; Windows-only baseline CRLF/drive-path and
symlink privilege failures are not represented as passing checks.

### Phase 2 verification and completion report (2026-10-19)

Implementation is in [PR #50](https://github.com/PlaidwareSolutions/fixora-platform/pull/50).
The complete Linux run for source head `ee690a288890aa753a1b626e8ec4056ef4d83189` is
[run 39198294997](https://github.com/PlaidwareSolutions/fixora-platform/actions/runs/39198294997),
with Node 24.21.0 and pinned pnpm 12.6.0. All job steps succeeded. The subsequent final-review
change makes the legacy SDK permission tuple independent of the editable registry; its focused
registry/repository assertions and lint passed, and the final published PR head must pass the
same full workflow before merge. This record does not substitute an older green SHA for head checks.

| Applicable verification | Result at the full source run |
| --- | --- |
| `pnpm lint` | PASS; workspace/security/root/package checks, 42 workspaces, 34 structural rules |
| `pnpm format:check` | PASS on Linux; no broad formatter rewrite of governed docs |
| `pnpm typecheck` | PASS across the workspace |
| `pnpm test:architecture` | PASS, 18 repository assertions; existing and new-rule tests remain distinct |
| `pnpm test --concurrency=2` | PASS; repository scripts 284 passed / 1 optional pre-build smoke skipped; workspace suites 1,116 passed, including adapters 147 and scanner 270 |
| `pnpm test:integration --concurrency=1` | PASS, database 41 and audit 7, against disposable runner-local PostgreSQL; guards unchanged |
| independent workspace test task graph, concurrency 2 | PASS; same suites, cache replay not counted as extra unique coverage |
| `pnpm test:contract` | Exit 0, but no contract test tasks currently exist; not claimed as new contract coverage |
| `pnpm db:validate` | PASS; existing migration files/ledger contract unchanged |
| `pnpm build` | PASS, all eight deployables and applicable workspace packages |
| `pnpm bundles:check` | PASS, actual built output of all five clients, 45 files; covers the earlier optional pre-build smoke skip |
| engineering-control checks | PASS; syntax/schema/deterministic review tests only, never worker activation |

Root `contracts:validate` and `events:validate` scripts do not exist. They are not fabricated as
passing checks. No HTTP/event/schema change or new UI/cross-process deployment makes additional
contract/E2E work applicable here. The new helper is proven by deterministic unit/failure tests;
the existing infrastructure suites were run as regression coverage, not misrepresented as tests
of a newly selected external provider.

Acceptance mapping: AC-01 is the capability-owned test-port substitution example; AC-02 is the
repository suite with unchanged domain/browser rules; AC-03 is the new positive/negative fixture
matrix, including exact SDK permissions, every selected classifier root, exports/aliases/loaders,
testing closures, protected legacy edges and permission/discovery failures. AC-04 is the complete
CI table plus final-head checks. AC-05 is the private package/exports, only a new lockfile importer,
README/convention updates and staged/all-tracked secret scanning. AC-06 is this report and PR diff.

Files are the planned helper/scanner/rule/test/documentation paths plus the explicitly recorded
minimum verification/evidence adjustments. No database source/public export/driver or local
Claude-worker file changed. No migration, API, event, job, runtime environment key, production
resource, vendor choice or business threshold was introduced. Logs contain only normalized fixed
fields; the existing Logger adds service/environment/version/correlation context. Timeout and
abort never convert mutation ambiguity to success, and nothing retries automatically.

No new architecture decision is hidden: the approved ADR and limited scanner coverage remain the
authority. Unknown external libraries outside the named roots, concealed loaders/HTTP behavior,
label provenance, concrete response validation and evidence for not-applied outcomes remain
documented human-review responsibilities. No independent Phase 2 review is claimed; the Phase 1
pilot is not misused to approve a multi-file implementation. The human authorized conditional merge.

Lifecycle: verified implementation awaiting final-head checks and merge; no DONE claim on this
implementation branch. Completion can be recorded from fresh main only after the implementation
merge. The separately reserved founder-progress-report reconciliation remains a next human decision;
its known historical staleness is not concealed or relabeled green. Do not start another requirement,
deploy anything, or activate the Claude worker as a consequence of this implementation.

### Post-merge formal completion (2026-10-19)

The preceding lifecycle statements describe the implementation branch before merge; they are
retained as historical evidence, not current status. The human separately authorized updating,
validating and merging the formal completion and progress records. This closure branch starts
from updated main `4d83bd1abe5e9e619a5add6728f8b8892472cec4`, the actual PR #50 squash merge.
The tested final head is `4ecb0e8bf054c0065dfc020274315c77717361ed`; its tree and that main
merge's tree are identical. The merge occurred at 2026-10-19 04:39:40 UTC (October 18 in Chicago).

The final-head [full verification run 39200091660](https://github.com/PlaidwareSolutions/fixora-platform/actions/runs/39200091660)
and [engineering-control run 39200091633](https://github.com/PlaidwareSolutions/fixora-platform/actions/runs/39200091633)
both succeeded before merge. All results and coverage limits in the table above also apply to
this final head: 147 adapter tests, 270 scanner tests, 18 architecture assertions, 1,116 workspace
tests, 284 repository tests with one optional pre-build smoke skip, 48 PostgreSQL integration
tests, builds and the actual five-client bundle inspection. No absent contract script is counted
as coverage, and the optional smoke skip is covered by the subsequent real-output bundle check.

All six acceptance criteria and the five Definition of Done items are satisfied. The requirement
file now records DONE as a post-implementation-merge closure, not as feature-branch completion.
No new contract, environment setting or migration needs an additional update. The approved ADR,
exact legacy database exception and documented static-analysis limitations remain unchanged.

Progress report: the human has authorized its reconciliation. It will be refreshed from main
after this formal DONE record merges, so its counts are based on merged status plus reachable
implementation evidence. Minimum supporting validation repair, recorded before editing:
`scripts/progress-metrics.mjs`, its tests, and Operating Manual §24 will accept a pinned full
snapshot SHA only when it is main itself or an ancestor followed exclusively by report-file
changes (or empty commits). Any other changed path, even if later reverted, invalidates freshness.
Unknown/non-ancestor SHAs and false counts remain failures. This removes the report's self-merge
SHA loop without relaxing completion evidence. The subsequent report-only PR can then pass the
default check before and after merge. No product code is changed by this closure.

The Claude worker remains inactive. The next requirement, deployment, vendor integration and
production resources are not started or authorized by this records update.
