# FIX-PLAT-008 — Phase 1 Plan: Provider adapter conventions

**Status:** Proposed for independent Phase 1 and human review; not Phase 2 authorization.
**Requirement:** `docs/requirements/wave-0/FIX-PLAT-008.md` (READY, P0, Wave 0 item 18 of 41).
**Owner:** `platform/adapters`; no business-domain ownership transfer.
**Branch:** `req/FIX-PLAT-008-phase1-current-main`, forked from `main` at `4af752ad943a4278d50d1cf0589e34399a53a475`.
**Scope of this commit:** this plan alone. Do not mark the requirement DONE, change progress data, activate a worker, or implement code.

## 1. Authority, rollback and plan evidence

This plan is based on the repository *after* the intentional PR #59 rollback and PR #60's tooling-only merge. The prior plan on `req/FIX-PLAT-008`, PR #45, PR #46 and their reviews are **historical research only**. A prior ADR's GitHub merge history is not evidence that its contents are part of current `main`, nor does the rollback authorize selectively restoring them. At the pinned main commit, `docs/adr/README.md` is the only file under the ADR directory.

Authoritative inputs, inspected on the pinned main:
- `CLAUDE.md`, Architecture Constitution sections 3, 14, 20, 30 and 31.
- Day-4 Target Architecture, especially its provider-independent business-logic rule.
- `docs/06-build/repository-workspace-specification.md` sections 2, 6, 11, 12 and 14.
- `docs/00-governance/claude-engineering-operating-manual.md` sections 2–5, 17–23.
- `docs/00-governance/claude-build-system-reference.md`.
- `docs/04-domains/13-ecosystem.md` and `domains/ecosystem/README.md`.
- `docs/requirements/wave-0/FIX-PLAT-008.md`, `docs/prompts/wave-0/FIX-PLAT-008_CLAUDE_PROMPT.md`, and `docs/execution/wave-0/execution-sequence.md`.
- Actual `platform/README.md`, `platform/database/package.json`, `platform/database/src/index.ts`, `platform/database/src/pg-driver.ts`, `tests/architecture/README.md`, and the architecture scanner in `tests/architecture/src/lib/`.


### Source evidence inspected at trusted main `4af752ad943a4278d50d1cf0589e34399a53a475`

This subsection is **source inspection evidence**, not a claim that the OpenAI review workflow automatically verifies those files. The Git tree at this pinned SHA contains 999 entries and has `truncated: false`. A fresh **source-path census**, limited to `apps/*/src`, `domains/*/src` and `platform/*/src` and `.ts/.tsx/.js/.jsx/.mts/.cts/.mjs/.cjs` files, counted **200 source files**: 13 app files, 26 domain files and 161 platform files. The platform count is 82 runtime and 79 test/test-support files based on filename/directory markers; the total does not imply all import specifiers have been exhaustively inspected. This census covers paths, **not a complete AST-based import classification**.

Verified source/blob examples at that SHA:

| Source file | Pinned blob SHA | Observed fact |
| --- | --- | --- |
| `tests/architecture/src/lib/imports.ts` | `6e57f28185fc6f264dcfd513b5ec804549aef239` | TypeScript AST import extractor covers imports, exports, type imports, dynamic imports and require |
| `tests/architecture/src/lib/resolve.ts` | `527c29b7550d8ef318a446633d19599cbdab2895` | Distinguishes workspace, unknown workspace, Node built-ins, external dependency and relative paths |
| `tests/architecture/src/lib/server-only.ts` | `f9b0369ce0ed63630a04c3459fa06d860d30d044` | Server-only recognition checks config server entry, database, Node preset and Node built-ins |
| `tests/architecture/src/lib/rules/index.ts` | `69bcadcb594fca197f78ea8d54d62292b7c2f268` | Lists existing architecture rules; no provider SDK rule currently registered |
| `platform/auth/package.json` | `39ab829e45344fc0d0b10de0b3bc5030ae4a6f50` | Existing real `"."` and `"./testing"` exports |
| `platform/observability/src/index.ts` | `ba0c9b7f81ca442b2bd853b41aca11e2612470ec` | Exposes `Logger`, `describeError` and correlation context |
| `platform/database/package.json` | `aa581ff8bce7d91813ea666e0686867178631de8` | Existing database root export; no existing `./server` export |
| `platform/database/src/index.ts` | `da5b29d3bfef40bd6dcb6f908c04aace687acc0e` | Root exposes `createDatabase`, existing error/transaction types |

Fresh **verified provider import sightings**, each against the pinned `main` tree: `platform/database/src/pg-driver.ts` imports `pg` in runtime; `platform/database/src/pg-driver.test.ts` imports `pg` for tests; `platform/database/src/test-support/pg-test-admin.ts` imports `pg` for test setup. These three paths are **not** a claim that every third-party module, test import, dynamic import or SDK location has been enumerated.

**Outstanding reviewer evidence gate:** before the architecture enforcement decision becomes executable, run the existing workspace AST scanner on a checkout pinned to the then-current approved base, record *every* third-party specifier with file/line and runtime-versus-test context, and compare the manifest dependency sets. Publish that evidence separately or in the Phase 2 implementation review. A review model must not infer complete SDK coverage from the census or the three `pg` examples.


Review provenance must come from the read-only Git evidence artifact for this exact plan commit: full reviewed SHA, parent SHA, trusted main SHA, merge base, plan blob SHA-256, and changed-path list. The prose SHA above is not substitute evidence. **A review of the old branch, old SHA or smoke-test commit must never be treated as a review of this plan.**

## 2. Requirement, dependency and acceptance criteria

The business objective is *provider adapter conventions and test fakes*, enabling provider replacement without domain/controller SDK coupling. The requirement lists only FIX-REPO-003 as a formal dependency. At the pinned main, `docs/requirements/wave-0/FIX-REPO-003.md` says DONE, and the Wave 0 sequence's item 18 lists the same dependency. Implementation must not silently assume unmerged ADRs or optional downstream packages are prerequisites.

| Acceptance criterion | Evidence required in Phase 2/3; **none claimed passed by this plan** |
| --- | --- |
| AC-01 substitution without SDK coupling | Two fake/fixture implementations of one typed provider port can be swapped in a consumer test without changing the consumer; no SDK import in that consumer |
| AC-02 Constitution | Dependency scan confirms no domain imports/secret flow or other forbidden edges; reconcile proposed import policy with approved ADR first |
| AC-03 deliberate failure | Negative unit tests and scanner fixtures intentionally violate exact SDK boundaries; must fail with stable rule codes |
| AC-04 green root checks | Fresh local run plus CI evidence from exact implementation SHA, not earlier baseline |
| AC-05 config/contracts/docs | Workspace manifests, package exports, README and relevant policy docs accurately describe the resulting seam; no credential or vendor selection |
| AC-06 completion report | Inventory of files, commands/results, security/failure behavior, ADR disposition, deployment impact, unresolved decisions |

No test is run or claimed green by this documentation-only branch. The successful PR #60 CI validates tooling, not the future FIX-PLAT-008 implementation.

## 3. Proposed boundary and package contract

**Proposal to review, not current authorized architecture:** Introduce `platform/adapters/` as the single *shared mechanism* package, `@fixora/platform-adapters`, under the existing `platform/*` workspace. It owns reusable vendor-neutral port types, a narrow provider-failure classification contract, test-fake creation utilities and documentation. It does **not** own business integration records or become a registry of live providers.

- The owning domain controls business decisions and normalized facts. The Ecosystem domain owns `Integration`, `IntegrationCredentialReference`, external identifiers, endpoint/delivery history, entitlements and normalized catalogs; the adapter mechanism stores none of these.
- A domain/application operation depends on a capability-specific TypeScript interface expressed in Fixora terms. A backend bootstrap supplies a concrete implementation. No vendor SDK object, provider error class, raw credentials or provider payload escapes into the domain API.
- `platform/adapters` exposes a browser-safe root entry for port/fake contracts (if actually browser-safe); it reads no `process.env`, opens no socket, and imports no vendor runtime. Concrete provider-specific code belongs with its **owning platform capability** (future `platform/ai`, `platform/payments`, `platform/notifications`, etc.), not inside `domains/*` or `apps/*` controllers.
- The proposed convention for **new** concrete adapter capabilities is an explicitly server-only `./server` export. Its shared root must contain **production contract primitives only**; fake implementations and test state belong exclusively to a separate `./testing` export (following the existing `@fixora/platform-auth/testing` pattern). Production/browser imports of the test subpath are forbidden and tested. This is a *new forward-looking convention* requiring the separate ADR decision described in section 12. It does not require migrating old packages.
- Existing `@fixora/platform-database` is server-only with a current root export; `pg` already lives in `platform/database/src/pg-driver.ts` (test-only use also exists). Treat this as a specifically enumerated legacy boundary, **not** a precedent for broader SDK exceptions. Do not force `./server` migration or break its current API.
- Versioned `workspace:*` dependencies, package exports, TypeScript presets, linting, and Vitest conventions follow FIX-REPO-003. No extra deployable, database, queue or new runtime vendor selected here.

## 4. Proposed TypeScript API — one explicit failure transport

**Review response:** All *expected provider outcomes*, including abort, are values returned by the adapter; provider SDK errors are caught and sanitized at the concrete boundary. The adapter's port does **not** sometimes throw `AppError` and sometimes return `ProviderFailure`. An owning application operation may translate a returned failure to its registered capability-specific `AppError`, preserving the code and original classification; it must not leak an SDK exception. Unexpected code defects also fail closed and must not be confused with a confirmed provider rejection.

```ts
// Proposed production entry at @fixora/platform-adapters (NOT an approved API).
export interface ProviderCallContext {
  readonly correlationId: string;
  readonly signal: AbortSignal;
}

export type ProviderFailure =
  | { readonly kind: 'unavailable'; readonly retryable: true; readonly ambiguous: false }
  | { readonly kind: 'rate_limited'; readonly retryable: true; readonly ambiguous: false }
  | { readonly kind: 'rejected'; readonly retryable: false; readonly ambiguous: false }
  | { readonly kind: 'cancelled'; readonly retryable: false; readonly ambiguous: false }
  | { readonly kind: 'timeout'; readonly retryable: false; readonly ambiguous: true }
  | { readonly kind: 'invalid_response'; readonly retryable: false; readonly ambiguous: true }
  | { readonly kind: 'unknown_outcome'; readonly retryable: false; readonly ambiguous: true };

export type ProviderCallResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: ProviderFailure };

// Proposed convention for capability-owned, explicitly named port methods.
// No mandatory generic execute() is exported from the shared root.
export interface ExampleCapabilityPort<Input, Output> {
  performCapabilityOperation(
    input: Input,
    context: ProviderCallContext,
  ): Promise<ProviderCallResult<Output>>;
}
```

This is **illustrative**, not a vendor SDK selection or approved TypeScript contract. A capability defines the real operation name, input, output and `AppError` codes, retaining meaningful semantics. Shared `ProviderCallResult` and `ProviderFailure` provide the one transport shape; the shared package provides no global mutable registry and no provider-specific exception types.

### Classification and invariants — normative proposal

- `unavailable` only when it is *known* no request reached a provider; retryable is a technical eligibility hint, not automatic permission to retry.
- `rate_limited` only with an explicit provider rejection proving no operation was accepted; if uncertain, use `unknown_outcome`.
- `rejected` is an explicit terminal provider rejection with known non-application.
- `cancelled` means cancellation was observed **before dispatch**. Cancellation after an outbound operation could have reached the provider is reported as `unknown_outcome`, never harmless cancellation or success.
- `timeout` means deadline exceeded and remote completion **cannot be proven absent**. It remains ambiguous and not automatically retryable. A proven pre-dispatch timeout can be `unavailable`.
- `invalid_response` means a response cannot be safely interpreted; the remote side effect remains ambiguous and no success is inferred.
- `unknown_outcome` covers connectivity loss after dispatch, ambiguous SDK errors, cancellation in flight and any other unproven outcome. It is not a confirmed failure or success.
- The tagged union makes `rejected + retryable` and `unknown_outcome + nonambiguous` impossible under TypeScript. Runtime normalization/validation rejects invalid objects, including SDK error text/payload attached as extra properties.
- A retryable hint never overrides owning-operation idempotency, business policy, security rules, caller authorization, or reconciliation. For a mutation, replay requires the owner's explicit safe-retry contract.

### Test-only fakes and data minimization

```ts
// Proposed SEPARATE @fixora/platform-adapters/testing export.
// This type and implementation are NOT re-exported from package ".".
export interface FakeCallMetadata {
  readonly ordinal: number;
  readonly outcome: 'success' | 'failure';
}

export interface TestProviderMetadata {
  readonly invocationCount: number;
  readonly calls: readonly FakeCallMetadata[];
}
```

Fake implementations accept injected deterministic outcomes and return `ProviderCallResult`. By default they record **only** ordinal and fixed safe outcome category; never a generic `Request`, request projection, arbitrary headers, correlation IDs, URL, credentials, payload, provider error object or raw failure text. Tests needing input assertions supply a separate test-local assertion callback without retaining it in fake state. Callback content is fixture-owned and must not appear in serialized results or diagnostics. No caller-supplied projection is stored by the shared fake.

At the package boundary, `"."` exports production-safe port/result primitives, while `"./testing"` exports fake implementations and metadata for test-only import. Production/browser entrypoints must not import `/testing`; add architecture-rule and bundler/build fixture checks to prove absence of test-only code and Node-only transitives. The existing `@fixora/platform-auth` package already exposes `"./testing"` in its actual exports map at pinned main; this is an established pattern, not a guessed contract.

The selected library TS preset must be checked for `AbortSignal`/DOM types before any implementation; no Node dependency may be added solely to satisfy the signature.
## 5. Caller/adapter responsibilities and failure behavior

1. The owning caller validates and authorizes input, chooses a correlation context, and supplies a cancellation signal. The adapter never decides business outcomes, ownership, policy thresholds, commercial state or retry budgets.
2. A concrete adapter maps a Fixora capability operation to the provider SDK and normalizes returned data and errors. SDK exceptions must be caught at that boundary and classified through the **single returned `ProviderCallResult` union**. No raw provider exception, message, headers, payload, secret or vendor object crosses a port.
3. Only explicit `ok: true` with validated normalized output represents success. An ambiguity (`timeout`, `invalid_response`, `unknown_outcome`) cannot be silently converted to success, confirmed failure, automatic retry or a completed domain transition.
4. In the owning application boundary, a returned failure may be mapped to registered capability-specific `AppError` definitions using `defineError` and `toAppError` semantics from `@fixora/platform-errors`; that does not change the port's return-type convention. Unexpected internal programmer defects must fail closed with sanitized diagnostics, not be passed through raw or misclassified as explicit provider rejection.
5. `unavailable` and `rate_limited` are labelled retry-eligible only after provable non-dispatch/non-acceptance; any provider-specific uncertainty upgrades to `unknown_outcome`. The caller still verifies idempotency and approved retry policy.
6. The adapter must explicitly distinguish abort before and after dispatch. Abort before dispatch returns nonambiguous `cancelled`; abort in flight returns ambiguous `unknown_outcome` unless a provider proves non-application. No cancellation path synthesizes success.
7. Use correlation-aware `@fixora/platform-observability` through injected logger interfaces. Log only fixed categories, a safe call ordinal where needed, capability and owner identifiers; exclude identifiers/headers whose value could be sensitive. No raw `Error` serialization or unrestricted response body logging.
8. Ownership of timeout amounts, backoff, circuit breakers, reconciliation, Ops escalation and idempotency keys remains with future concrete provider requirements; FIX-PLAT-008 defines **no numeric values**.

No background job, migration, event or live provider is created by this conventions-only plan.
## 6. Source scanner and enforcement proposal

The repository currently has a TypeScript AST import scanner at `tests/architecture/src/lib/scan.ts`, `imports.ts` and `resolve.ts`. It parses static/re-export/type/dynamic literal/require forms, maps workspace packages and third-party imports, and already fails closed on unresolvable cases. `tests/architecture/src/lib/rules/index.ts` registers architecture rules, `violation.ts` registers stable codes, and `src/suite/architecture.test.ts` reports them.

**Candidate scanner rule** `ARCH_PROVIDER_SDK_BOUNDARY` (final name and policy require ADR approval): new provider SDK imports are allowed only at registered, file-specific concrete adapter implementation boundaries, with no exceptions for controllers, domains, browser clients or shared contract roots. Prefer the existing AST/graph walker over regex, and emit a stable code with offending path, line, and specifier.

Proposed initial scope for static enforcement, subject to human adoption of separate ADR:
- All 13 `domains/*/src` and the five web clients are denied direct provider SDK imports.
- Inspect the three backend entrypoints (`apps/api`, `apps/worker`, `apps/ai-worker`) and the eight current platform workspaces (`config`, `errors`, `observability`, `database`, `auth`, `audit`, `policy`, `feature-flags`) plus the new `adapters` package. Other future platform capability sources must be covered as they are introduced; no blanket unchecked platform directory.
- No vendor SDK allowlist entry without exact package/specifier, owner, allowed file and reason, reviewed as a code change. Unknown third-party runtime imports within the designated runtime scope require explicit classification instead of being silently called safe or unsafe.
- Node.js built-ins are **not** third-party provider SDKs. Workspace-package imports and dependencies are classified separately. Test-only tools such as Vitest must remain restricted to test contexts.
- The legacy `pg` adapter and existing tests/test-support are enumerated as narrowly grandfathered where already present in `platform/database`; no generic `pg` exemption, no new SDK exception, and no forced modification of its root exports.
- Browser/server transitive graph enforcement must reuse `ARCH_BROWSER_SERVER_IMPORT`; new server-only exports must not leak via `.` or browser import paths. The existing deep-import ESLint rule stays intact.

**Unverified prerequisite:** Previous 164-file inventory and three `pg` occurrences were historical at the older `de82920` baseline. Before implementation, regenerate a file-level runtime/test import inventory at the **current approved main**, explicitly include tests and newly created sources, and record the resulting allowed/denied matrix. Do not present the older counts as current evidence.

## 7. Intended implementation file list — after approval only

| File or area | Planned change |
| --- | --- |
| `platform/adapters/package.json`, `tsconfig*.json`, `eslint.config.js` | One private workspace package with closed exports; no provider SDK dependency |
| `platform/adapters/src/index.ts`, `src/failure.ts`, `src/testing.ts` and unit tests | Production port/result/failure primitives in root; deterministic metadata-only fake in `./testing` only |
| `platform/adapters/README.md`, `platform/README.md` | Exact boundary/ownership, future concrete adapter convention |
| `pnpm-lock.yaml` and workspace validator fixtures/snapshots, *if changed by package count* | Controlled updates, not manual fabricated snapshots |
| `tests/architecture/src/lib/rules/provider-sdk-boundary.ts`, source inventory classifier, rule fixtures/tests | Narrow registered-SDK and production-to-`./testing` guards, static import inventory after ADR adoption |
| `tests/architecture/src/lib/rules/index.ts`, `violation.ts`, suite and README | Register stable rule; baseline validation |
| `docs/requirements/wave-0/FIX-PLAT-008.md` | Set IN_PROGRESS only at approved Phase 2 start, preserve AC/DoD boxes until demonstrated |
| `docs/implementation/FIX-PLAT-008-plan.md` | Maintain decisions, measured outcomes, completion record |

Do not create `platform/ai`, `platform/payments`, `platform/notifications`, real provider adapters, `apps/*` handlers, or new servers as part of this foundation. Do not alter database drivers or migrations.

## 8. Data, HTTP, events, policy and lifecycle

| Concern | Phase 2 scope decision |
| --- | --- |
| Entities/aggregates and ownership | None; Ecosystem retains partner/integration authority and other domain owners retain their state |
| State transitions and commands | None |
| Persistence/migrations | None; no schema, table, Redis key or R2 object |
| HTTP/OpenAPI and client behavior | No endpoint or public HTTP contract |
| Canonical events/webhooks/jobs | None. Event/webhook integration remains with FIX-EVT-* and FIX-API-005 |
| Auth/authz | No privileged surface; later call sites enforce existing server-side authorizer, never adapter grant logic |
| Business policy | No thresholds; no global retries or hardcoded commercial/safety rules |
| Idempotency/concurrency | No mutation performed; later adapters must respect owner operation's idempotency/transaction boundary |
| Audit | No auditable state change in this package; later owning command records audit where required |
| Observability | Injected log-safe correlation; no new sink or provider |
| Deployment/secrets | No new env variable or Railway/Cloudflare resource; later concrete adapter uses platform config and server secret injection |
| Failure/Ops fallback | Fake/contract models failures explicitly; concrete owning workflow decides reconciliation/escalation |

## 9. Test matrix and executable verification — proposed only

**A. Pure type/contract tests:** Two capability-specific stub implementations interchange under one consumer without changing its source; a `ProviderCallResult` is always returned on known provider success/failure; no SDK object/error escapes. Type-level negative tests reject contradictory `ProviderFailure` combinations, e.g. `rejected + retryable: true`, `unknown_outcome + ambiguous: false`. Runtime validation independently rejects malformed failure records.

**B. Table-driven failure paths:** Every `kind` has its unique expected `retryable`/`ambiguous` invariants (see section 4). Cover pre-dispatch unavailable, explicit 429 not accepted, terminal rejection, cancellation before dispatch, timeout after send, malformed response, connection loss after dispatch, cancellation in flight and unknown outcome. Ensure **no** ambiguous state triggers a successful mutation, or a blind retry. Use fake clocks or injected abort signals only; no real credentials.

**C. Test data minimization:** Supply a request containing recognizable fake tokens, sensitive identifiers, correlation IDs and raw payload fields. Invoke and serialize the fake and its metadata; assert **none** of those sentinel values are retained or emitted, even on exception or failure. Test metadata has only ordinal and enum outcome, no request values, no raw error object, no arbitrary callback output. Verify the production root does not export fake types or implementation, and deliberate production/browser import of `@fixora/platform-adapters/testing` is rejected by the agreed architecture enforcement.

**D. Negative architecture fixtures — only after ADR acceptance:** Domain/controller SDK imports fail with stable `ARCH_PROVIDER_SDK_BOUNDARY` and path/line/specifier; registered exact provider file passes; missing path or specifier fails; existing `pg` in `platform/database/src/pg-driver.ts` passes but expansion fails; the two known existing `pg` test/test-support files are classified as test-only; an unknown runtime dependency requires classification; Node built-ins and workspace packages are not misclassified; production imports of `./testing` are rejected; a client-to-server transitive import fails `ARCH_BROWSER_SERVER_IMPORT`. Static unanalysable imports fail closed.

**E. Existing contract regression:** Preserve `@fixora/platform-database` current root exports and transaction API, `@fixora/platform-auth/testing` behavior, `@fixora/platform-errors` integration, package exports, and existing architecture scans. No production module loads a test fake, SDK, or credentials through a browser-safe entry.

**F. Repository checks:** `pnpm install --frozen-lockfile`; `pnpm lint`; `pnpm format:check`; `pnpm typecheck`; `pnpm test:architecture`; `pnpm test`; `pnpm test:integration`; `pnpm test:contract`; `pnpm test:e2e`; `pnpm db:validate`; `pnpm build`; `pnpm secrets:scan`; `pnpm bundles:check`, plus package export smoke/bundle checks and the **fresh full static runtime/test import inventory**. Each command needs an exact SHA and outcome, not inherited green tests; missing scripts/infrastructure/test database must be recorded and never called passing.

**G. Evidence gate:** Re-run existing `scanWorkspace` AST extraction over the entire source tree **at the authorized implementation base**, enumerate third-party imports by path/line/specifier and test/runtime context, classify all scanned packages against the accepted policy and commit/attach a machine-readable inventory with source SHA. Any missing source, uncertain import or unclassified runtime library is a blocker, not an implicit exemption. The Git evidence JSON verifies provenance but is not a substitute for this content-level inventory.

No code or CI execution is claimed in this Phase 1 PR.
## 10. Phase sequencing and reversible changes

- **Phase 1 (this branch):** documentation only; independent OpenAI review using the pinned SHA and `phase1-evidence.json`, then separate human judgment on findings and the proposed ADR.
- **ADR gate:** the forward-looking `./server` package boundary, exact allowed-provider-SDK scanner scope, and narrow database grandfathering are material architectural enforcement choices. The *separate proposal* is `docs/adr/ADR-0001-provider-sdk-boundaries.md` on its own branch/PR, and remains Proposed unless explicitly approved and merged.
- **Phase 2 (not authorized):** only after reviewer findings and human decisions are resolved, implement one bounded requirement PR. Start with port/fake mechanism; enforce scanner rules only per accepted ADR; no big-bang migration.
- **Phase 3:** execute suite/tests/CI against exact implementation commit, document omissions; fix failures before completion.
- **Phase 4:** produce completion record with files, changed contracts/configs, tests and failures, security/observability/operational limitations, unresolved decisions, and progress reconciliation after merge. No unchecked AC is marked satisfied by this plan.

## 11. Risks and controls

| Risk | Control/hold point |
| --- | --- |
| Historical rolled-back ADR treated as authoritative | Use only actual accepted ADRs on trusted main; separately propose new ADR |
| New `./server` policy breaks database root | Preserve unchanged root and enumerated existing `pg` exposure |
| SDK detection misses aliases or dynamic imports | Reuse TS AST, manifest metadata and fail-closed classification, with negative fixtures |
| Provider-specific errors or secrets leak to domain | Use normalized, value-free failure types, controlled logging, unit tests |
| Undefined timeout/retry budgets cause hidden business choice | Keep budgets capability-owned; report as open and avoid defaults |
| Smoke-test green used to approve implementation | Separate plan, review SHA, tests and human authorization required |
| Bootstrap/fake package becomes broad provider framework | Start with one port, a replaceable fake, no runtime provider registry |

## 12. Human decisions required — **stop before Phase 2**

**D1 (architecture):** Should FIX-PLAT-008 use a single vendor-neutral `@fixora/platform-adapters` mechanism, with capability-owned concrete providers, instead of a shared concrete-provider registry?

**D2 (architecture):** Adopt a `./server` entry convention for *new* concrete adapter capabilities only, expressly retaining the existing `@fixora/platform-database` root export and public API?

**D3 (enforcement):** Approve the exact, source-file-scoped SDK classification policy, runtime/test separation and the enumerated, non-expanding existing `pg` exception? Require complete, source-SHA-pinned third-party import classification before approval of scanner enforcement; the current tree-path census in section 6 is not a substitute for that audit.

**D4 (contracts):** Approve the revised proposal: capability-specific named ports, single returned `ProviderCallResult`, closed `ProviderFailure` union, cancellation-before-dispatch vs. ambiguous in-flight cancellation, and metadata-only fakes under `./testing`. If not, request a further plan revision. No implementation approval is implied.

**D5 (test strategy):** Does human review require a real provider integration for this *conventions-only* requirement? Proposed answer: no vendor selection; deterministic fake/injected stub plus architecture fixtures are the relevant proof, and real integration belongs to later owning requirements.

These are decisions to evaluate, **not implied approvals**. If the ADR is not accepted, only non-conflicting port/test work may be reconsidered after a revised Phase 1 review; do not silently proceed with the blocked architecture portion.

## 13. Phase 1 exit checklist

- [x] Pinned main verified; current requirement and matching sequence identified.
- [x] Source authority and prior rollback distinguished.
- [x] Intended files, ownership, ports, failures, tests and no-change surfaces documented.
- [x] Review run #41170242101 contract/fake concerns addressed as explicit **proposals**, without declaring tests run.
- [x] Current-base source tree counted and key scanner/contract modules inspected by GitHub SHA.
- [ ] Full AST-based runtime/test third-party dependency classification and tested SDK policy (must complete before human approval of that enforcement).
- [x] ADR decision and unresolved human questions explicitly named.
- [ ] Independent OpenAI review completed against **this exact commit** with verified Git evidence.
- [ ] Separate ADR proposal resolved by explicit human decision.
- [ ] Human authorizes or rejects a concrete Phase 2 scope.

**No implementation, no approval, no production changes.**
