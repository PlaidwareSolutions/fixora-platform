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
- The proposed convention for **new** concrete adapter capabilities is an explicitly server-only `./server` export. This is a *new forward-looking convention* requiring the separate ADR decision described in section 12. It does not require migrating old packages.
- Existing `@fixora/platform-database` is server-only with a current root export; `pg` already lives in `platform/database/src/pg-driver.ts` (test-only use also exists). Treat this as a specifically enumerated legacy boundary, **not** a precedent for broader SDK exceptions. Do not force `./server` migration or break its current API.
- Versioned `workspace:*` dependencies, package exports, TypeScript presets, linting, and Vitest conventions follow FIX-REPO-003. No extra deployable, database, queue or new runtime vendor selected here.

## 4. Candidate TypeScript API for human review

Provide the *smallest useful* port/fake foundation, avoiding a framework that invents operation semantics:

```ts
export interface ProviderPort<Request, Result> {
  execute(input: Request, context: ProviderCallContext): Promise<Result>;
}

export interface ProviderCallContext {
  readonly correlationId: string;
  readonly signal: AbortSignal;
}

export type ProviderFailureKind =
  | 'unavailable'
  | 'timeout'
  | 'rate_limited'
  | 'invalid_response'
  | 'rejected'
  | 'unknown_outcome';

export interface ProviderFailure {
  readonly kind: ProviderFailureKind;
  readonly retryable: boolean;
  readonly ambiguous: boolean;
  // Deliberately no raw provider exception/message/payload or credentials.
}

export interface TestProvider<Request, Result> extends ProviderPort<Request, Result> {
  readonly calls: readonly Request[];
}
```

These are **illustrative proposed signatures**, not settled contracts. During Phase 1 review decide if `execute` is too generic for capability-specific ports; prefer capability-specific interfaces supplied by the owning capability if a universal method would obscure explicit semantics. Also verify that the selected TS preset supplies `AbortSignal` types without adding an unintended Node dependency. Fake providers should allow injected determinate success/failure/abort responses; they must not call network or read environment. Avoid publishing a mutable provider registry or generic framework with undocumented concurrency/retry rules.

Contract constraints: consumers must distinguish `unknown_outcome` from a confirmed failure; `timeout` never means success, payment timeout never means settled, and malformed AI results never become valid diagnoses. Retry eligibility is an explicit classification, **not** permission to blindly retry an unsafe mutation.

## 5. Caller/adapter responsibilities and failure behavior

1. Caller supplies a validated operation input, a correlation identifier, a cancellation signal, and only its required data. Caller remains responsible for authorization, policies, idempotency, and domain state changes.
2. Adapter translates a Fixora operation into a provider request and back, normalizing outputs and external identifiers at the boundary. Never propagate raw provider objects or error messages.
3. The concrete adapter may classify provider failure into stable failure kinds. It does **not** decide business state, payout, retry schedule, backoff, circuit-breaker threshold, or persistence. Those remain with owning requirements and approved policies.
4. Provider failure, cancellation, malformed output, and ambiguous completion remain explicit; return a typed result or raise the owning capability's `AppError` with registered `defineError` codes (per `@fixora/platform-errors`), not a generic uncaught SDK exception. Exact codes/owners must be assigned when a real capability is implemented; FIX-PLAT-008 need not invent payment or AI error codes.
5. Use `@fixora/platform-observability` injection for correlation-aware, secret-free logs. Do not log tokens, headers, raw provider payloads, sensitive identifiers, or unrestricted errors. Fake tests must verify safe error shapes and absence of leaks.
6. Timeout budgets, cancellation guarantees and retry limits are **not selected** by this conventions requirement. Tests must prove cancellation is observable and no success is synthesized; actual budgets and safe retry paths are delegated to concrete integrations and their approved policies.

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
| `platform/adapters/src/index.ts`, dedicated types/fake modules | Port/call context, failure model, deterministic fake, tests |
| `platform/adapters/README.md`, `platform/README.md` | Exact boundary/ownership, future concrete adapter convention |
| `pnpm-lock.yaml` and workspace validator fixtures/snapshots, *if changed by package count* | Controlled updates, not manual fabricated snapshots |
| `tests/architecture/src/lib/rules/provider-sdk-boundary.ts`, rule tests/fixtures | Narrow static architecture guard after ADR adoption |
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

## 9. Minimum test matrix and executable verification

A. **Unit and package contract**: typed adapter stubs compile; substitute two implementations without editing caller; fake records call identity but not secrets; fake returns deterministic success, transient failure, permanent rejection, cancellation, timeout classification, unknown outcome; malformed output cannot become successful result.

B. **Negative architecture fixture** (requires adopted scanner policy): a forbidden SDK import from `domains/*` or an application controller fails with `ARCH_PROVIDER_SDK_BOUNDARY`; a provider import in a registered concrete adapter file passes; a mismatch in specifier/path fails; new `pg` in an arbitrary file fails while exactly existing database entry remains allowed; test-only imports do not create production exemptions; an unknown runtime third-party import is classified explicitly/fails closed; a browser-to-server transitive import fails.

C. **Regression**: existing `@fixora/platform-database` root exports and API remain compatible; existing architecture tests still pass; existing `pg` driver remains unchanged. Verify new package has no export-map deep imports, vendor dependencies or leaked configuration.

D. **Repository checks**: `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm test:architecture`, `pnpm test`, `pnpm test:integration`, `pnpm test:contract`, `pnpm test:e2e`, `pnpm db:validate`, `pnpm build`, `pnpm secrets:scan`, `pnpm bundles:check`. Run only applicable commands; report explicitly any commands absent, infrastructure-skipped, or deferred. CI on exact implementation SHA required. Existing tooling/test pass at another SHA is not evidence these new rules work.

Acceptance gates: at least one deliberate failure detected; zero new legacy exceptions; two provider stubs swapped in test; no forbidden import; no secret exposure; no unapproved infrastructure; no unreviewed architectural breaking change.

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

**D3 (enforcement):** Approve the exact, source-file-scoped SDK classification policy, runtime/test separation and the enumerated, non-expanding existing `pg` exception? Require fresh inventory and tests before enforcement.

**D4 (contracts):** Accept the illustrative `ProviderPort` / context / failure model, or prefer capability-specific ports with no generic `execute` root contract? Preserve ambiguous outcomes regardless.

**D5 (test strategy):** Does human review require a real provider integration for this *conventions-only* requirement? Proposed answer: no vendor selection; deterministic fake/injected stub plus architecture fixtures are the relevant proof, and real integration belongs to later owning requirements.

These are decisions to evaluate, **not implied approvals**. If the ADR is not accepted, only non-conflicting port/test work may be reconsidered after a revised Phase 1 review; do not silently proceed with the blocked architecture portion.

## 13. Phase 1 exit checklist

- [x] Pinned main verified; current requirement and matching sequence identified.
- [x] Source authority and prior rollback distinguished.
- [x] Intended files, ownership, ports, failures, tests and no-change surfaces documented.
- [x] ADR decision and unresolved human questions explicitly named.
- [ ] Independent OpenAI review completed against **this exact commit** with verified Git evidence.
- [ ] Separate ADR proposal resolved by explicit human decision.
- [ ] Human authorizes or rejects a concrete Phase 2 scope.

**No implementation, no approval, no production changes.**
