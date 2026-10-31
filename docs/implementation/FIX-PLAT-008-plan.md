# FIX-PLAT-008 — Phase 1 Plan: Provider adapter conventions

**Status:** Proposed for independent Phase 1 and human review; not Phase 2 authorization.
**Requirement:** `docs/requirements/wave-0/FIX-PLAT-008.md` (READY, P0, Wave 0 item 18 of 41).
**Owner:** `platform/adapters`; no business-domain ownership transfer.
**Branch:** `req/FIX-PLAT-008-phase1-current-main`, forked from `main` at `4af752ad943a4278d50d1cf0589e34399a53a475`.
**Scope of this commit:** this plan alone. Do not mark the requirement DONE, change progress data, activate a worker, or implement code.

## 1. Authority, rollback and evidence boundaries

This document is prepared against the intentionally restored baseline at `main` commit `4af752ad943a4278d50d1cf0589e34399a53a475`, after rollback PR #59 and the narrowly scoped evidence-tooling merge PR #60. The old `req/FIX-PLAT-008` plan and historically merged but rolled-back PR #45 ADR are **historical only**, not current permissions or adopted architecture. The separate [PR #62](https://github.com/PlaidwareSolutions/fixora-platform/pull/62) ADR remains `Proposed` and must be decided independently.

Authoritative reading on current main: `CLAUDE.md`, `docs/00-governance/architecture-constitution.md` (especially vendor isolation and architecture testing), `docs/02-architecture/day4-target-architecture.md`, `docs/06-build/repository-workspace-specification.md`, `docs/00-governance/claude-engineering-operating-manual.md`, `docs/00-governance/claude-build-system-reference.md`, `docs/04-domains/13-ecosystem.md`, `docs/requirements/wave-0/FIX-PLAT-008.md`, `docs/prompts/wave-0/FIX-PLAT-008_CLAUDE_PROMPT.md` and `docs/execution/wave-0/execution-sequence.md`.

### Evidence classes, deliberately separate

**Class A — independently collected Git provenance:** The trusted `phase1-evidence.json` artifact from the *new* review run will identify reviewed SHA, trusted-main SHA, merge base, parent SHAs, exact plan Git blob and SHA-256, changed paths, Wave 0 dependency declarations, and prerequisite status. The prior review [run #41171141691](https://github.com/PlaidwareSolutions/fixora-platform/actions/runs/41171141691) verified these facts for **old plan commit** `1a1b5a3fe719660392a3a8171d2f299eac456d8b` only; it is **not** a review of this revision.

**Class B — contextual source-reading notes, NOT independent approval evidence:** Earlier manual repository browsing suggested the existing architecture AST scanner is under `tests/architecture/src/lib/`; `platform/auth/package.json` exposes `./testing`; `platform/database` has an existing server-only root export; and `pg` appears in its driver and test-support code. Previous document text also quoted a 200-file path census and individual blob hashes. **None of those content observations or file counts is attested by `phase1-evidence.json`. They are not used to authorize code, SDK allowlists or ADR acceptance.** Recheck actual content against the pinned base before acting on it.

For a source-by-source human verification, from a trusted checkout of the exact base:

```bash
git rev-parse 4af752ad943a4278d50d1cf0589e34399a53a475^{commit}
git show 4af752ad943a4278d50d1cf0589e34399a53a475:tests/architecture/src/lib/imports.ts
git show 4af752ad943a4278d50d1cf0589e34399a53a475:platform/auth/package.json
git show 4af752ad943a4278d50d1cf0589e34399a53a475:platform/database/package.json
git show 4af752ad943a4278d50d1cf0589e34399a53a475:docs/requirements/wave-0/FIX-PLAT-008.md
```

Before any *future provider-SDK scanner* work, produce a separately run, SHA-pinned, reproducible **full AST third-party import inventory** (source file, line, specifier, runtime/test context and allow/deny reason), compare manifests and review the classification. No source count, previously quoted blob SHA or three named `pg` sites replaces that missing proof.

**Class C — actual implementation tests/CI:** None have been executed for this planning-only PR. A successful planning-document CI check does not verify a future TypeScript implementation. Phase 2 has not begun.

## 2. Requirement, dependency and acceptance criteria

The business objective is *provider adapter conventions and test fakes*, enabling provider replacement without domain/controller SDK coupling. The requirement lists only FIX-REPO-003 as a formal dependency. At the pinned main, `docs/requirements/wave-0/FIX-REPO-003.md` says DONE, and the Wave 0 sequence's item 18 lists the same dependency. Implementation must not silently assume unmerged ADRs or optional downstream packages are prerequisites.

| Acceptance criterion | Evidence required in Phase 2/3; **none claimed passed by this plan** |
| --- | --- |
| AC-01 substitution without SDK coupling | A test fake and a second stub both satisfy one capability-named port; an unchanged consumer test swaps them without any SDK imports |
| AC-02 Constitution | Bounded implementation declares zero SDK dependencies and no domain/secret coupling; existing architecture suite stays green. New SDK scanner remains separate and unapproved |
| AC-03 deliberate failure | Negative failure-shape, fake exhaustion/assertion, non-retention and package export tests fail when deliberate violations occur; no new SDK scanner in this slice |
| AC-04 green root checks | Fresh local run plus CI evidence from exact implementation SHA, not earlier baseline |
| AC-05 config/contracts/docs | Workspace manifests, root/testing export maps and README document the vendor-neutral seam; no credentials or vendor selection |
| AC-06 completion report | Inventory of files, commands/results, security/failure behavior, ADR disposition, deployment impact, unresolved decisions |

No test is run or claimed green by this documentation-only branch. The successful PR #60 CI validates tooling, not the future FIX-PLAT-008 implementation.

## 3. Proposed bounded package and **explicit architecture-authority gate**

This Phase 1 document **proposes but does not approve** a shared `@fixora/platform-adapters` package under `platform/adapters`. A central, closed seven-kind failure taxonomy, common result union and shared validation behavior may materially constrain later capabilities. **Before any Phase 2 implementation, the human architecture authority must make and record one of two explicit decisions:**

- **ADR required:** the proposed shared runtime contracts are material architecture. Prepare a **separate ADR covering the actual runtime package, seven-kind failure taxonomy, retryability/ambiguity semantics and validator** (not PR #62, which only addresses SDK imports and server entrypoints); obtain explicit human acceptance and merge that ADR **before authorizing Phase 2**. If the adopted ADR changes the contract, update this plan and obtain a new independent review.
- **ADR not required:** the authority expressly decides these are conventions delegated to Wave 0 `FIX-PLAT-008` within the existing Architecture Constitution and Build System Reference, records the decision identity, rationale and reviewed SHA in PR #61, and explicitly approves the exact bounded contract before Phase 2. The planner and reviewer cannot make this decision by inference.

If neither path is completed, the **entire shared-contract implementation is blocked**. A successful OpenAI recommendation or green planning CI is **not** an architecture-authority decision.

### Narrow proposed implementation scope, only after the preceding gate

- A vendor-neutral `@fixora/platform-adapters` package, with capability-owned named port methods; no new shared concrete provider registry, business domain, provider SDK or runtime I/O. The Ecosystem domain retains all integrations, credential references, external identifiers and webhook history.
- Package `"."` exports production-safe types and a pure validator; `"./testing"` exports the deterministic fake factory. Separate exports **do not** prevent production code from importing `./testing`: the **specific bounded production-source scan and root-dependency build check in section 9F** will be mandatory for this implementation, independent of the deferred SDK scanner.
- No new deployables, schemas, migrations, events, queues, real providers, configuration/timeout thresholds or changes to the existing `@fixora/platform-database` root, `pg` driver or prior accepted architecture.
- The exact file-scoped **provider-SDK** scanner (`ARCH_PROVIDER_SDK_BOUNDARY`), concrete adapter `./server` conventions, and `pg` grandfathering policy remain **separately governed** under Proposed [PR #62](https://github.com/PlaidwareSolutions/fixora-platform/pull/62) and a future independently reviewed enforcement requirement. Do not adopt that policy in this bounded PR.

**Stop condition:** An unresolved shared-taxonomy ADR decision blocks Phase 2 even if source-interface/test details below appear complete.

## 4. Proposed typed outcomes, strict validator and fully specified fake contract

**Architecture decision pending section 3.** The types below are an *illustrative candidate*, not currently authorized platform architecture. A caller sees one `ProviderCallResult` return on expected provider outcomes; the future concrete owner catches and sanitizes provider SDK exceptions. Unexpected internal defects throw a **fixed-message internal error**, never a "confirmed provider rejection".

### Production-safe root `@fixora/platform-adapters`

```ts
// Purely structural; does not depend on DOM AbortSignal or @types/node.
export interface ProviderCancellation {
  readonly aborted: boolean;
}
export interface ProviderCallContext {
  readonly correlationId: string;
  readonly cancellation: ProviderCancellation;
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

// The owning capability names its method; there is no global execute() port.
export interface ExampleCapabilityPort<Input, Output> {
  performCapabilityOperation(
    input: Input,
    context: ProviderCallContext,
  ): Promise<ProviderCallResult<Output>>;
}
export function validateProviderFailure(value: unknown): ProviderFailure;
export class InvalidProviderFailureShape extends Error {}
```

**Verified preset compatibility:** At trusted main `4af752ad943a4278d50d1cf0589e34399a53a475`, `packages/tsconfig/base.json` has `lib: ["es2024"]`, and `packages/tsconfig/library.json` extends that base while declaring `types: []`. These presets do **not** explicitly load the DOM `AbortSignal` definition. Therefore use the structural `ProviderCancellation` above from the outset: no DOM/Node type is needed. A real `AbortSignal` with an `aborted` boolean can be passed structurally by a consumer, but this **conventions-only** contract does **not** promise listener registration or cancellation of in-flight network I/O. Real provider ports may require capability-specific cancellation extensions, which require their own approval. **Pre-implementation gate:** compile this exact structural contract with `pnpm --filter @fixora/platform-adapters typecheck` using the real library preset; if it fails, stop and revise rather than adding DOM or Node types implicitly.

**Runtime validator contract:** `validateProviderFailure` accepts only a non-null plain object, with precisely the three own *data* string keys `kind`, `retryable` and `ambiguous`, no accessors, symbol keys, extra keys or custom prototypes. The kind must be one of seven literal values; flags must match its exact combination below. Return a **fresh frozen canonical object** with only those keys, never the original. Invalid input, proxies throwing during introspection, unknown kinds, getters and contradictory flags all throw `InvalidProviderFailureShape` with one fixed non-sensitive message, no raw object, no cause and no dynamic fields. The validator accepts already-normalized adapter error records **only**, not raw provider SDK payloads.

| Kind | retryable | ambiguous | Evidence |
| --- | --- | --- | --- |
| `unavailable` | true | false | Proven provider not dispatched |
| `rate_limited` | true | false | Explicit non-acceptance; if uncertain use unknown |
| `rejected` | false | false | Confirmed terminal rejection |
| `cancelled` | false | false | Cancellation before dispatch |
| `timeout` | false | true | Provider may have acted |
| `invalid_response` | false | true | Remote outcome not safely interpretable |
| `unknown_outcome` | false | true | In-flight cancellation, connectivity loss or other unproven result |

Retryable is only an *eligibility hint*: owner idempotency, policy and reconciliation remain authoritative. Ambiguous cases **never** imply success, a confirmed failure, or automatic retry.

### Test-only entry `@fixora/platform-adapters/testing`

```ts
// Proposed test-script data contract. The factory only supports JSON-safe
// fixture results (objects, arrays, strings, finite numbers, booleans, null).
export type TestJson =
  | null | string | number | boolean
  | readonly TestJson[]
  | { readonly [key: string]: TestJson };

export interface FakeCallMetadata {
  readonly ordinal: number;
  readonly outcome: 'success' | 'failure';
}
export interface FakeSnapshot {
  readonly invocationCount: number;
  readonly calls: readonly FakeCallMetadata[];
}
export interface FakeScriptOptions<Input, Output extends TestJson> {
  readonly outcomes: readonly ProviderCallResult<Output>[];
  readonly assertInput?: (input: Readonly<Input>, ordinal: number) => void;
}
export interface ScriptedFake<Input, Output extends TestJson> {
  invoke(input: Input, context: ProviderCallContext): Promise<ProviderCallResult<Output>>;
  snapshot(): FakeSnapshot;
  reset(): void;
}
export function createScriptedFake<Input, Output extends TestJson>(
  options: FakeScriptOptions<Input, Output>,
): ScriptedFake<Input, Output>;
export class InvalidFakeScript extends Error {}
export class FakeScriptExhausted extends Error {}
export class FakeReentrancy extends Error {}
```

**Ownership and exact behavior:**

1. **Construction:** Defensively **copy the sequence and each result recursively** into a private immutable script. Accept only finite, acyclic, plain JSON-safe data with finite numbers and no getters, custom prototypes, symbols, holes, `undefined`, functions, BigInt or exotic objects; for failures, run `validateProviderFailure`. Reject an unsupported/cyclic/malformed script at factory creation with **fixed-message `InvalidFakeScript`**, without echoing values/exception text. Freeze cloned nested values. The original fixture array, success values and failure objects are never retained. Changing the caller's original array or result objects after construction cannot change the fake.
2. **Call entry and callback:** `invoke` is a **non-`async` method** that reserves a step synchronously and returns `Promise.resolve(freshResult)`; it does not perform I/O, timers or yield. If `assertInput` is present, set an internal `assertionActive` guard **before** calling it; check the requested ordinal without consuming a step. The callback must be synchronous. It can assert on the supplied input but is test-owned; it must not return a Promise. An async callback or thenable return is rejected with fixed-message `InvalidFakeScript`. During the callback, *all* reentrant `invoke`, `reset` and `snapshot` calls throw **fixed-message `FakeReentrancy` before any state change**. Guard is cleared in `finally`.
3. **Callback failures:** If a synchronous callback throws, propagate the **test-owned assertion exception** to the harness without changing cursor/metadata. If a nested call throws `FakeReentrancy` and the callback lets it escape, outer invoke likewise consumes nothing. If the callback catches it, outer invoke proceeds once as normal; the nested attempt never consumes. Callback references may themselves close over test data: the **fake does not store the input or callback arguments**, but cannot guarantee user-authored callbacks do not retain them.
4. **Step reservation and ordering:** After the callback returns normally, clone the immutable stored outcome again to a **fresh caller-owned result**, then atomically advance cursor and record only `{ordinal,outcome}`. Synchronous entry/reservation order determines the script mapping. `Promise.all([fake.invoke(a), fake.invoke(b)])` maps `a` to step 1, `b` to step 2; Promise settlement order is irrelevant. If cloning unexpectedly fails, fail closed with `InvalidFakeScript` and consume nothing.
5. **Mutation isolation:** Returned success values and failure objects are fresh deep copies, never shared with the private script or other invocations. **Returned values are mutable JSON copies owned by the caller**; mutating them cannot affect later invocations, retained metadata, or reset replay. The private script and its array are frozen. No JS object identity/equality is guaranteed across runs, only deep value equality of valid scripts.
6. **Exhaustion:** A finite script has no implicit repeat or wrapping; an empty script exhausts on its first call. When no entry remains, throw **synchronous fixed-message `FakeScriptExhausted`**, leaving metadata unchanged. Error precedence: reentrancy check first, then exhaustion, then callback. The exhaustion check has no sensitive diagnostic fields.
7. **Reset:** Outside a callback, `reset()` synchronously zeros cursor and the metadata record; subsequent calls replay deep-equal **fresh** results from the immutable original private script, even if prior caller outputs or the original fixture array were mutated. A separate instance maintains a separate cursor. `snapshot()` returns a defensive, deeply frozen object/array with only ordinal and enum outcome; no request, context, output, script, exception or sensitive value.
8. **Scope:** `createScriptedFake` is a test utility, *not* a required production provider method. A capability-specific test port delegates its named method to `fake.invoke`. Capabilities requiring binary, cyclic, Date, class or other non-JSON outputs use their own dedicated test doubles, **not** a silent unsafe clone fallback.

**Privacy tests:** use conspicuous non-secret sentinel inputs and an outcome fixture; confirm fake snapshots and error messages never include input, correlation ID, URL, header or token-like sentinel. Return values themselves naturally contain the **test-authored output**; secrecy assertions apply to what the fake **retains or logs**, not to a caller's intentionally returned test value.

**Export truth:** A separate `"./testing"` export is an **entrypoint, not access control**. The bounded repository-wide *testing-subpath import check* described in section 9F must reject production-source imports and transitive production-root references. It does not implement the deferred provider SDK import policy.

## 5. Caller responsibilities, safe failures and data handling

1. The owning caller validates and authorizes input, sets cancellation context and decides idempotency. The adapter never determines business outcome, actor permissions, settlement truth, storage ownership or retry policy.
2. A future concrete adapter would translate SDK replies and exceptions to normalized values, then invoke `validateProviderFailure` **only on the locally constructed failure record**. It must not pass raw SDK errors or logs through the port. Such real SDK adapters are **out of scope here**.
3. Only a validated `{ok:true,value}` means success. `timeout`, `invalid_response` and `unknown_outcome` are ambiguous; never reinterpret them as completed transactions or blindly replay an external mutation.
4. Confirmed pre-dispatch cancellation returns `cancelled`; in-flight cancellation that could have reached a provider remains `unknown_outcome`. The test fake may emit either scripted result but has no real transport; integration cancellation semantics will require tests owned by the future capability.
5. A returned failure may be mapped by the owning application operation to an existing authorized error taxonomy (`@fixora/platform-errors`); unexpected programmer defects and invalid failure normalization throw fixed non-sensitive error objects and must not be interpreted as provider-retryable failures.
6. Fake calls record only ordinal and fixed outcome enum. The testing script contains only synthetic preselected outputs and optional synchronous **test-owned** input assertions. Production root has no reference to the fake, its test script or `./testing` entry.
7. Correlation-aware logging in any future concrete adapter follows `@fixora/platform-observability`. Do not serialize raw `Error`, inputs, headers, credentials, payloads or unrestricted identifiers. This conventions-only mechanism does not initialize logging or a provider client.

No timeout values, backoff, reconciliation rules, request mutation policies or retry budgets are selected by FIX-PLAT-008.

## 6. SDK scanner deliberately deferred — separate architecture-enforcement follow-up

**Scope decision proposed for this review:** Do **not** add `ARCH_PROVIDER_SDK_BOUNDARY`, SDK registries, new import-allow exceptions, platform-wide runtime classifiers, new concrete `./server` adapters, or modifications to existing `pg` handling in the FIX-PLAT-008 Phase 2 PR. The separate provider-boundary [ADR PR #62](https://github.com/PlaidwareSolutions/fixora-platform/pull/62) is **Proposed**, not in current main. No existing static scanner proof authorizes implementing its policy. The full source-SHA-pinned import inventory is not available.

The future follow-up (create a separately tracked requirement/PR when authorized) must independently:
- Adopt or revise the proposed ADR through an explicit human decision and merged accepted record; preserve rollback governance.
- Reproduce an exhaustive AST import inventory against the actual approved source SHA, with paths, line numbers, resolved import kinds, runtime-versus-test classification, package manifests, and known exceptions. Unclassified source is not an allowed SDK import.
- Specify exact allowed SDK names and paths, including the existing `platform/database/src/pg-driver.ts` usage and its test-only counterparts, without broadening exceptions.
- Add negative and positive scanner fixtures, fail-closed unknown-import handling, browser-to-server graph checks and a stable diagnostic before treating `ARCH_PROVIDER_SDK_BOUNDARY` as enforced.
- Obtain a **separate independent Phase 1 review and human Phase 2 authorization** before implementation of that enforcement.

### AC-03 proof without an unapproved SDK policy

The current conventions-only requirement still supplies *relevant automated negative validation*: (a) a fabricated `ProviderFailure` object with extra keys, wrong flags, invalid kind or accessors is rejected with a fixed non-sensitive error; (b) a fake with an exhausted script or failing synchronous assertion visibly fails the test; (c) a fake is tested not to retain sentinel-bearing request data; (d) compile/build tests prove root imports cannot access test helper exports; and (e) existing `pnpm test:architecture` runs and must remain green. These are deliberate failures relevant to adapter contracts, testing reliability and secret isolation. **Do not claim these tests enforce repo-wide vendor SDK imports.** AC-02 must additionally inspect the bounded implementation to prove it adds **zero vendor SDK dependencies/imports** and preserves existing architecture rules.

The scanner follow-up has its own deliverables and acceptance criteria, and must not be silently marked DONE by this conventions-only implementation.

## 7. Proposed bounded implementation file list — after approval only

| File or area | Planned action |
| --- | --- |
| `platform/adapters/package.json`, `tsconfig*.json` and ESLint config | Private workspace package, no vendor SDK; closed production `"."` and test `"./testing"` exports; library preset |
| `platform/adapters/src/index.ts`, `failure.ts`, `validate-failure.ts` | Production-safe types, structural cancellation, pure three-key failure validator |
| `platform/adapters/src/testing.ts` and `src/scripted-fake.ts` | Test-only finite scripted fake, defensive JSON clone, reentrancy guard, copies and metadata |
| `platform/adapters/src/*.test.ts`, `src/testing-boundary.test.ts` and fixture files | Tests of copy/return-mutation/replay, reentrancy, asynchronous assertion refusal, throw/no-consumption, non-retention and focused testing-import guard |
| `platform/adapters/README.md`, `platform/README.md` | Precise scope, architecture authority decision, fake limitations, SDK enforcement deferred |
| `pnpm-lock.yaml` and workspace validator artifacts, only if necessary | Controlled workspace updates without fabricating machine-generated files |
| `docs/implementation/FIX-PLAT-008-plan.md` | Exact implementation/test evidence after human scope authorization |
| `docs/requirements/wave-0/FIX-PLAT-008.md` | Update status only when the scoped approved implementation passes ACs |

**Not in this implementation:** `ARCH_PROVIDER_SDK_BOUNDARY`, any source-classification SDK allowlist, general provider import scanner, `./server` concrete vendor entries, `pg` exception alterations, migration, domain/app code, provider selection, background worker activation or any Phase 2 work before the human/ADR decision.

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

## 9. Planned test matrix and precise bounded verification — no tests claimed run yet

**A. Substitution and types (AC-01):** A capability-owned named port is substituted with a scripted fake and a second independent stub without changing a consumer. Test the single `ProviderCallResult` transport, closed seven-kind failure union, confirmed/ambiguous outcome invariants and structural `ProviderCancellation` against the real library TypeScript preset; do not add DOM or Node types by assumption.

**B. Runtime validator (AC-03):** All seven valid failure combinations produce a fresh frozen exactly-three-key record. Reject missing/extra fields, symbols, accessors, exotic prototype, null, arrays, wrong kind/flags, values throwing on introspection, untrusted keys and raw SDK-shaped objects; all failures yield fixed-message `InvalidProviderFailureShape` without leaking input or `cause`.

**C. Ownership and mutation:** The factory snapshots both outcome sequence **and each outcome tree** at construction; mutating the caller-owned array/object afterward has no effect. Every call returns a fresh deep copy; modifying a returned object cannot modify subsequent calls or reset replay. Identical script results have deep-equal values but distinct references; no cross-call response reference sharing. Invalid JSON, cyclic/exotic fixture values and async callbacks are rejected with a fixed non-sensitive `InvalidFakeScript`. Fixture values are synthetic, not credentials.

**D. Script lifecycle and synchronous reentrancy:** Finite two-step script returns steps 1 and 2 in method-entry order, independent of Promise settlement; third call throws `FakeScriptExhausted` synchronously, no increment. Empty script immediately exhausts. `reset()` zeroes cursor/calls and replays deep-equal fresh results. Callback thrown exception consumes nothing. A callback that re-enters `invoke`/`reset`/`snapshot` receives fixed-message `FakeReentrancy`, leaves state untouched; if propagated, outer invocation consumes nothing; if caught, outer consumes its one reserved step after callback. Verify no asynchronous callback/thenable or detached callback activity is allowed. Independent instances are isolated.

**E. Privacy and error leaks:** Non-secret sentinel requests including fabricated token/header/correlation-like fields never appear in `snapshot()`, serialized state, fixed-message errors or logs; snapshots remain defensive and deeply frozen after caller mutation attempts. Only ordinal and success/failure enum are recorded. A test-owned assertion callback may itself retain its own inputs; factory promises do not extend to user code.

**F. Bounded automated testing-subpath import guard (NOT SDK scanner):**
- Implement a test-time-only **TypeScript AST check inside the new `@fixora/platform-adapters` package test suite** (e.g. `platform/adapters/src/testing-boundary.test.ts`) and ensure its `vitest run` command is invoked by root `pnpm test` and CI. Use `typescript` in dev dependencies, **not** a new production dependency. Do **not** edit `tests/architecture` global SDK rules.
- At the implementation SHA, recursively discover all `apps/*/src`, `domains/*/src`, `platform/*/src`, `packages/*/src` and `contracts/*/src` production TypeScript/JavaScript modules. Exclude only clearly marked test fixtures (`*.test.*`, `*.spec.*`, `__tests__`, `test-support`) and the new package's `src/testing.ts` and `src/scripted-fake.ts` as explicit **test-implementation** exceptions. Any unreadable file or parse error fails the check.
- Parse static imports, re-exports, `import type`, `require`, literal `import()` using the TypeScript AST. Reject any **production** source import of `@fixora/platform-adapters/testing`, deep/direct import into `platform/adapters/src/testing.ts` or `src/scripted-fake.ts`, and any relative path resolving into these targets. For unresolved computed imports or a resolver ambiguity that might access the forbidden target, fail closed rather than silently granting permission. A direct import of package `"."` that statically re-exports testing is also forbidden.
- In addition, inspect the compiled production `dist/index.js` and `dist/index.d.ts` and their resolvable local import/re-export graph: neither may import or export `testing`/`scripted-fake` or pull in a test-only transitive. The build/source graph is analyzed at the exact implementation SHA; do not claim that package `exports` alone enforces access.
- Run *negative test fixtures* that deliberately import `@fixora/platform-adapters/testing` from a production source and from a relative/deep path, and a positive case where a real `*.test.ts` imports the testing subpath. Ensure the negative cases fail and the test context is not falsely blocked.
- The check has **narrow ownership**: it protects this package's test subpath within current workspace source and compiled root. It does *not* establish repository-wide SDK isolation, full Node runtime module-resolution correctness or a persistent generalized architecture registry. Any later platform SDK rule remains separately gated under PR #62 / a new follow-up.

**G. Exact-SHA verification (AC-02, AC-04, AC-05):** Run `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm test:architecture`, `pnpm test`, `pnpm test:integration`, `pnpm test:contract`, `pnpm test:e2e`, `pnpm db:validate`, `pnpm build`, `pnpm secrets:scan` and `pnpm bundles:check` where applicable. Record actual command results, omissions and missing infrastructure explicitly; attach CI linked to exact implementation commit. Confirm no new provider SDK dependencies, credentials, migration, queue, deployable or domain ownership change.

**H. Separate follow-up only:** SDK scanner/registry, `./server` convention and legacy `pg` exceptions **must not** be counted as FIX-PLAT-008 Phase 2 implemented or tested. They need distinct ADR/human decisions, complete SHA-pinned import inventory, independent review and implementation permission.

Planning CI on this Markdown-only PR **does not** establish any test in A–G passed.

## 10. Review sequence and required authorization

1. **This Phase 1 PR:** OpenAI independently reviews the exact pinned plan commit and trusted Git evidence. Green workflow indicates a completed review, not approval.
2. **Architecture-authority decision mandatory:** Resolve section 3's **shared runtime contract ADR question**. If material, prepare, approve and merge a separate shared-runtime-contract ADR **before Phase 2**, then revise/review this plan if contract semantics change. If delegated to Wave 0, record the explicit no-ADR rationale and human approval in PR #61. Neither this assistant nor the OpenAI recommendation decides architecture acceptance.
3. **Human contract decision:** Approve or request changes to the exact types, cancellation fallback, immutable private script / cloned returns, reentrancy behavior, and the bounded test-import check. Record reviewed commit SHA and permitted files.
4. **Phase 2 — NOT AUTHORIZED:** Only after the preceding gates and explicit human permission may the bounded implementation begin. The local Claude worker remains stopped unless separately instructed; human approval of a plan does not itself start software.
5. **Independent future policy:** PR #62 is only a proposed *provider SDK boundary* ADR. Any general SDK scanner is a separate tracked work item requiring an accepted ADR, full current import inventory and its own independent review and Phase 2 approval.
6. **Post-implementation:** Execute CI and test matrix against implementation SHA, then produce a human-reviewed completion record; preserve intentionally rolled-back historical artifacts.

## 11. Risks and fail-closed controls

| Risk | Hold point or test |
| --- | --- |
| Shared runtime taxonomy silently establishes material architecture | Mandatory recorded authority determination; new separate ADR if required before Phase 2 |
| Prior rollback undone indirectly | Base only on active main; PR #62 stays Proposed; no old code/ADR restoration |
| Mutable fixture array/value changes reset replay | Deep-copy entire JSON-safe script at factory creation; freeze private copy and return fresh clones |
| Reentrant synchronous callback consumes wrong step | Guard all public fake operations while callback active; fixed-message `FakeReentrancy` |
| Callback failure unexpectedly shifts cursor | No reservation until successful synchronous assertion; test failure/no-consumption |
| `./testing` imports from production falsely assumed forbidden by exports map | Bounded AST scan and compiled-root dependency check with deliberately failing fixtures |
| Browser `AbortSignal` type unavailable under TS preset | Use structural `ProviderCancellation` and compile against pinned `es2024` / empty-types library preset |
| Secrets or raw error objects retained | Metadata-only snapshots, non-secret sentinels, fixed-message test defects, no raw provider objects |
| Vendor SDK scanner in the wrong scope | Keep generalized rule and PR #62 separate; no implementation before ADR + inventory |
| Green planning CI mistaken for Phase 2 approval | Human decision with SHA and scoped files; no local worker activation |

## 12. Human decisions — explicit and unresolved

**D0 — Architecture authority (MANDATORY before Phase 2):** Is the proposed shared `@fixora/platform-adapters` runtime package, closed seven-kind `ProviderFailure` taxonomy, `ProviderCallResult` return contract and three-key validation shape a **material architectural decision** under the Constitution? If **yes**, separately propose, accept and merge an ADR explicitly covering **these** shared runtime semantics, then reconsider this plan. PR #62 does **not** cover them. If **no**, record the authority, decision identifier, rationale for Wave 0-delegated convention, and reviewed plan SHA. A general "looks good" is insufficient.

**D1 — Runtime contract:** Approve the proposed normalized result/flags and structural `ProviderCancellation` with only `aborted` under the actual `es2024` library preset; real provider cancellation extension remains capability-owned.

**D2 — Fake contract:** Approve JSON-safe synthetic outcomes, defensive script deep-copy/freeze on construction, cloned mutable results per invoke, deep-equal replay after reset, synchronous method-entry reservation, fixed exhaustion/invalid-script/reentrancy defects, guard against reentrant public operations, and callback-failure no-consumption.

**D3 — Bounded enforcement:** Approve a **test-time-only** whole-workspace production-source AST check specifically for imports of `@fixora/platform-adapters/testing` and direct/deep relative test-helper paths, plus compiled root dependency-graph checks. Do not represent this as a full SDK scanner or a general permanent allowlist.

**D4 — Acceptance approach:** Do two substitutable test port implementations, failure-validation negatives, fake behavior/privacy checks, the bounded testing-import guard and existing architecture tests suffice for **conventions-only** FIX-PLAT-008 without selecting a real vendor? Proposed yes. Exact implementation tests and CI still required later.

**D5 — Separate future architecture:** PR #62 `Proposed` governs only SDK placement/`./server` and `pg` exception ideas, not D0. Decide its acceptance and future full import inventory separately; never treat it as implicitly accepted by PR #61.

**D6 — Source proof:** Verify pinned TypeScript config files and other source claims using trusted SHA, not just provenance JSON. Material changes to these requirements cause an additional review.

None of these decisions is made by this plan; **Phase 2 remains unauthorized**.

## 13. Phase 1 exit checklist

- [x] FIX-PLAT-008 requirement and FIX-REPO-003 dependency preserved against pinned main.
- [x] Original rollback respected; PR #62 not treated as accepted.
- [x] Shared runtime taxonomy materiality explicitly escalated as **D0**, with either a separate accepted ADR or recorded no-ADR rationale required.
- [x] Fake script array and result trees copied, private frozen, returned results fresh and reset replay deep-equal; reentrancy and assertion failures specified.
- [x] `./testing` recognized as an entrypoint, not access control; bounded AST/compiled-root import tests described, separated from full provider SDK policy.
- [x] Actual `es2024`/`types: []` library preset verified; structural cancellation chosen instead of direct DOM `AbortSignal` dependency.
- [x] Prior Revision 3 [review #41171833374](https://github.com/PlaidwareSolutions/fixora-platform/actions/runs/41171833374)'s three major and one minor findings addressed as plan revisions, **not** claimed implementation.
- [ ] Fresh independent review of **this exact Revision 4 commit** with pinned Git evidence.
- [ ] Human architecture-authority D0 determined, and an accepted runtime-contract ADR merged if required.
- [ ] Human D1–D4 decision recorded for exact reviewed SHA and bounded scope.
- [ ] Human expressly authorizes Phase 2 and worker activation separately.
- [ ] Full SDK inventory / PR #62 enforcement decisions resolved as a separate future workstream (not a prerequisite to drafting the narrowed plan).

**No code changes, tests, ADR approval or Phase 2 authorization are claimed.**

