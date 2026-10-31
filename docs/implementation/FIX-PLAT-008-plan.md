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

## 3. Bounded mechanism package, ownership and deferred enforcement

**Proposed Phase 2 scope requiring separate human approval:** One vendor-neutral `@fixora/platform-adapters` workspace under the existing `platform/*` convention. It contains typed call outcomes, a pure failure-shape validator, documentation, and a deterministic test-only fake. It must declare **no runtime provider SDK dependency** and perform no network or environment access. Owning capability interfaces retain explicit, named operations; the platform package does not invent a universal service method or mutable provider registry.

- The Ecosystem domain retains its integration entities, credential references, external identifiers, webhooks and entitlements; no records are added or transferred here.
- Domains/controllers consume Fixora capability interfaces rather than vendor SDKs. No actual SDK, concrete provider, handler or business API is created by this requirement's narrowed slice.
- The package root `"."` provides only production-safe value types and the validator; `"./testing"` provides a fake factory and test-state inspection. Root must never re-export testing. Tests/checks validate the entrypoint split and no accidental production dependency on the test-only subpath. The existing `@fixora/platform-auth/testing` is a *candidate precedent for manual source verification*, not proof of a new architecture rule.
- The currently existing `@fixora/platform-database` root API and `pg` driver remain untouched.
- No new deployable, database, migration, queue, R2 resource, vendor dependency, event, domain state, configuration threshold or retry policy is introduced.

**Explicit exclusion:** The `ARCH_PROVIDER_SDK_BOUNDARY` scanner, its imports registry, root-to-`./server` conventions for future concrete adapter packages, and `pg` exception policy are **out of this bounded Phase 2 proposal**. They belong to a **separate follow-up architecture-enforcement change** gated by (1) explicit approval and merge of a relevant ADR, (2) a complete SHA-pinned static import inventory, and (3) independent Phase 1 review and human Phase 2 authorization for that follow-up. Keeping PR #62 proposed does not approve the scanner. FIX-PLAT-008 can offer a negative failure/validation test for AC-03 without asserting a complete repo-wide SDK guard.

## 4. Concrete proposed port and validation contracts — not yet approved

Expected provider outcomes use a *single returned result* shape. Concrete SDK boundaries catch and sanitize expected provider failures; they must not mix returned failure values with thrown `AppError` in the port. An owning operation may map a returned failure to its separately governed capability `AppError`. **Internal programmer errors, fake script errors and invalid internally constructed failure shapes throw sanitized defects** and are not interpreted as provider rejection or success.

### Production entry: `@fixora/platform-adapters`

```ts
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

// Example contract owned by a future capability; NOT a mandated global port.
export interface ExampleCapabilityPort<Input, Output> {
  performCapabilityOperation(
    input: Input,
    context: ProviderCallContext,
  ): Promise<ProviderCallResult<Output>>;
}

// Pure runtime shape validator; may be used when a concrete adapter
// has constructed a normalized ProviderFailure.
export function validateProviderFailure(value: unknown): ProviderFailure;
export class InvalidProviderFailureShape extends Error {}
```

**Exact validator contract:** `validateProviderFailure` accepts only a plain, non-null, non-array record with exactly three **own data properties** (`kind`, `retryable`, `ambiguous`): no extra keys, accessors/getters, symbol keys, inherited custom properties, or proxy-driven uninspectable values. `kind` must match one of the seven listed literals and both flags must match that kind's values exactly. On success it returns a **new, frozen, canonical three-key object**; the input reference is not retained. For non-record input, unknown kind, missing/extra keys, contradictory flags or introspection errors it throws `InvalidProviderFailureShape` with **one fixed, non-sensitive message and no raw input, `cause`, provider exception or dynamic diagnostic fields**. It does *not* validate arbitrary provider SDK payloads, actual transport semantics or business results; those belong to concrete owning capabilities. The validator is invoked **only after** provider error mapping constructs the narrow normalized data; no raw SDK object should be passed to it. Invalid internal normalization is a fail-closed programming defect, not a retryable provider rejection.

**Outcome invariants:**

| Kind | retryable | ambiguous | When allowed |
| --- | --- | --- | --- |
| `unavailable` | true | false | Verified no dispatch to provider |
| `rate_limited` | true | false | Explicit provider non-acceptance; if unclear, unknown outcome |
| `rejected` | false | false | Confirmed terminal rejection/no application |
| `cancelled` | false | false | Cancellation observed **before** dispatch |
| `timeout` | false | true | Deadline exceeded after possible dispatch; completion unproven |
| `invalid_response` | false | true | Remote result cannot be safely interpreted |
| `unknown_outcome` | false | true | Connection loss after dispatch, in-flight abort or uncertain settlement |

A `retryable` flag is informational *eligibility*, not authorization for automatic retries: the owning operation must independently prove idempotency and approved policy. Do not synthesize success for an ambiguous failure. `AbortSignal` support under the library TS preset must be checked before implementation.

### Testing entry: `@fixora/platform-adapters/testing`

```ts
export interface FakeCallMetadata {
  readonly ordinal: number;
  readonly outcome: 'success' | 'failure';
}
export interface FakeSnapshot {
  readonly invocationCount: number;
  readonly calls: readonly FakeCallMetadata[];
}
export interface FakeScriptOptions<Input, Output> {
  readonly outcomes: readonly ProviderCallResult<Output>[];
  readonly assertInput?: (input: Readonly<Input>, ordinal: number) => void;
}
export interface ScriptedFake<Input, Output> {
  invoke(input: Input, context: ProviderCallContext): Promise<ProviderCallResult<Output>>;
  snapshot(): FakeSnapshot;
  reset(): void;
}
export function createScriptedFake<Input, Output>(
  options: FakeScriptOptions<Input, Output>,
): ScriptedFake<Input, Output>;
export class FakeScriptExhausted extends Error {}
```

**Precise fake lifecycle:**

1. Construct with an **ordered, finite** array of normalized **fixture-owned outputs**, not any request values. Empty array is valid and the first invoke fails `FakeScriptExhausted`. No script entry automatically repeats or wraps.
2. `invoke` is a *synchronous reservation step returning an already-settled Promise* of the next scripted result: it performs no timer, `await`, IO, SDK call or background action. Every successful reservation increments an ordinal from 1 and appends **only** `{ordinal,outcome}` to metadata. The scripted result objects remain owned by the test fixture; the fake never stores or derives the request or context values.
3. Before reserving a step, detect exhaustion and **throw `FakeScriptExhausted` synchronously**, with a constant message and no caller data; exhaustion does not increment metadata or consume anything. If a synchronous `assertInput` callback is installed, invoke it **before** incrementing/reserving the step. If it throws, propagate that test assertion exception *unchanged* to the test harness; **no outcome is consumed, no call is counted**, and it is not normalized into a provider error. The fake itself never stores callback arguments or result.
4. Concurrent invocations consume scripts by *synchronous method entry / reservation order*, **not** eventual Promise settlement order. There is no yield between checking the step, calling a synchronous assertion and consuming it. `Promise.all([fake.invoke(a), fake.invoke(b)])` therefore maps `a` to script entry 1 and `b` to entry 2. No asynchronous callbacks accepted; no real transport or in-flight work is simulated.
5. `snapshot()` returns a defensively copied, deeply frozen metadata object and array (ordinal and enum only), with no reference to requests, correlation IDs, credentials, headers, payloads, SDK errors, or arbitrary assertion text. The internal scripted *responses* are provided by the test fixture and must themselves be synthetic and non-sensitive; they are not exported by `snapshot` or logged.
6. `reset()` synchronously sets the cursor and metadata count to zero, allowing a **deliberate replay** of the original finite script. It **does not** change or copy script inputs, mutate returned results or resume any network activity. Without explicit reset, exhaustion persists. Separate factory instances have independent cursors.
7. The factory's generic `invoke` is **only a test helper**; it is not a required production `execute` port. A capability-specific test adapter maps its named method to `invoke`:

```ts
const fake = createScriptedFake<MyInput, MyOutput>({
  outcomes: [{ ok: true, value: exampleOutput }],
  assertInput: (input, ordinal) => {
    if (ordinal !== 1 || input.kind !== 'expected') throw new Error('fixture assertion failed');
  },
});
const port: ExampleCapabilityPort<MyInput, MyOutput> = {
  performCapabilityOperation: (input, context) => fake.invoke(input, context),
};
const result = await port.performCapabilityOperation(exampleInput, exampleContext);
```

The factory will not guarantee that a *test-owned callback* avoids storing its argument: tests must verify and constrain callbacks. The fake itself retains no input reference. Its printed/serialized state must not expose sentinel values from sensitive mock input. `FakeScriptExhausted` and `InvalidProviderFailureShape` are fixed-message internal defects and never silently returned as provider failures.

**No production root re-export** of `ScriptedFake`, `FakeScriptOptions`, `createScriptedFake` or `FakeSnapshot`. Tests must show a client or production import of the testing entry is not accidentally pulled into the compiled production entry. Avoid claiming an existing provider-SDK scanner enforces that policy until the separately approved enforcement work exists.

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

## 7. Bounded Phase 2 file plan — after approval only

| File or area | Proposed action |
| --- | --- |
| `platform/adapters/package.json`, `tsconfig*.json` and ESLint config | One private workspace package, no vendor runtime packages, closed `"."` and `"./testing"` exports |
| `platform/adapters/src/index.ts`, `failure.ts`, `validate-failure.ts` | Production result/failure types and pure strict validator with fixed `InvalidProviderFailureShape` |
| `platform/adapters/src/testing.ts` and internal scripted fake implementation | Separate test-only factory; no production root re-export |
| `platform/adapters/src/*.test.ts` and package test fixtures | Failure-shape, script exhaustion, callback propagation, concurrency order, reset, data non-retention, substitution and export-boundary tests |
| `platform/adapters/README.md` and `platform/README.md` | Contract, ownership, privacy, deferred scanner reference and no live providers |
| `pnpm-lock.yaml` and workspace validation files if actually required | Machine-generated/validated changes for newly added package; do not invent lockfile diffs |
| `docs/implementation/FIX-PLAT-008-plan.md` | Implementation/test evidence after human approval; no fictitious test claims |
| `docs/requirements/wave-0/FIX-PLAT-008.md` | Status only after approved Phase 2 and proven acceptance criteria |

**Explicitly excluded:** `tests/architecture/src/lib/rules/provider-sdk-boundary.ts`, provider SDK allowlists, runtime/test import classifiers, `./server` provider entries, edits to `platform/database`, changes to existing architecture rule registries or `pg` exception lists, application handlers, domains, migrations, real vendor packages and worker automation. A separate authorized follow-up owns those files.

Do not change any file on this list as part of the **Phase 1 planning-only branch**.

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

## 9. Negative tests and verification plan — none run by this Phase 1 PR

**A. Contract substitutability (AC-01):** Define one capability-owned named operation and two implementations (scripted fake and a second test stub) satisfying the same TypeScript interface. Run an unchanged caller against both. Verify no SDK dependency, raw provider object or unauthorized shared contract escapes. Test type-level refusal of contradictory failure flags.

**B. Validation (AC-03):** Table-drive `validateProviderFailure(unknown)` for seven valid canonical records and invalid cases: non-object, `null`, array, unknown kind, missing field, conflicting booleans, string booleans, unknown/extra string key, symbol key, accessor/getter, inherited exotic prototype and uninspectable values. Valid output is frozen, has exactly three keys and is a fresh object. All invalid cases throw fixed `InvalidProviderFailureShape` without untrusted text, raw value or `cause`. This validator only checks *already-normalized failures*, never raw SDK payloads.

**C. Script determinism:** Given a two-step script, invocations 1 and 2 return the specified normalized results in method-entry order (including `Promise.all` usage). Invocation 3 fails synchronously with fixed `FakeScriptExhausted` and does not advance the count or repeat entry 2. A new instance is independent. `reset()` returns to entry 1, clears counters and never mutates original script values. Empty script fails on first use. No implicit wrapping or asynchronous assertion callback.

**D. Assertion behavior and privacy:** A synchronous `assertInput` callback can assert against a provided synthetic request, but a thrown callback exception propagates to the testing harness **without consuming any step**, changing metadata, or being mistaken for a provider failure. Use recognizable **non-secret sentinels** shaped like headers, identifiers, payloads and tokens; after invocation, `snapshot()` and serialized fake/failure state must contain no sentinel, request reference, context or provider error. Mutating a snapshot must not affect internal state; snapshots are deep-frozen and copied. Test callback itself is test-owned and not granted an automatic retention guarantee.

**E. Failure semantics:** Each kind maps to its exact boolean flags. A fake can deterministically return pre-dispatch `cancelled` and in-flight `unknown_outcome` cases; never marks either as `ok:true` without explicit scripted success. No automatic retry, cancellation simulation by network or settlement assumptions are introduced. Future real transport behavior belongs to the owning adapter.

**F. Test-only export boundary:** Verify `@fixora/platform-adapters` root exposes no `ScriptedFake`, `createScriptedFake` or `FakeSnapshot`. Verify `./testing` is importable only from test fixtures in this bounded implementation; inspect compiled root dependency graph/bundles for test-only imports. No claim that a new global AST guard automatically enforces this until the future scanner follow-up. Existing baseline architecture tests must remain green.

**G. CI/implementation evidence:** Run applicable `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm test:architecture`, `pnpm test`, `pnpm test:integration`, `pnpm test:contract`, `pnpm test:e2e`, `pnpm db:validate`, `pnpm build`, `pnpm secrets:scan` and `pnpm bundles:check` against the exact future implementation SHA; record passes, failures, missing scripts, skipped infrastructure tests and expected failure fixtures individually. CI on another SHA is **not** proof this code works.

**H. Separate enforcement follow-up only:** Full import inventory, file-scoped SDK allowlist, `pg` grandfathering, production-to-`./testing` scanner rule, `./server` conventions and new `ARCH_PROVIDER_SDK_BOUNDARY` positives/negatives belong exclusively to a future ADR-approved, separately reviewed work item. They are not listed as FIX-PLAT-008 Phase 2 completion proof.

No implementations, test executions or CI results are claimed in this document.

## 10. Phase sequencing and reversible gates

1. **Phase 1 (this PR):** independent OpenAI review of the plan's latest pinned SHA; human review of contracts, test fake and the narrowed implementation scope. The Git evidence artifact proves plan provenance, not source inventory completeness.
2. **Current human scope decision:** explicitly authorize, revise or reject the bounded vendor-neutral adapter/testing/validator mechanism. The separate PR #62 remains **Proposed**. Its SDK scanner and `./server` policies are excluded from the bounded authorization and can be decided independently.
3. **Phase 2 — NOT AUTHORIZED:** only after successful independent plan review and explicit human approval may Claude (under separate operational controls) implement the bounded code/tests listed in section 7. No automatic restart of local worker; no unapproved application or provider imports.
4. **Phase 3:** run/test and attach exact-SHA CI results; validate negative cases and acceptance criteria before any status change.
5. **Phase 4:** human-approved completion record. Separately track the future architecture-enforcement requirement/ADR and import audit; do not represent it as implemented by FIX-PLAT-008.

## 11. Risks, controls and stop conditions

| Risk | Control |
| --- | --- |
| Rolled-back ADR treated as authoritative | Active main only; PR #62 remains Proposed until separately decided |
| Scanner policy secretly enters this requirement | No scanner source/registry edits in bounded file list; separate follow-up with ADR + full inventory + new review |
| Fake retains request secrets | Metadata-only snapshots, synthetic fixtures, callback exception path, non-retention negative tests |
| Fake scheduling gives nondeterministic results | Synchronous reservation, no await/network, explicit exhaustion and reset tests |
| Invalid failure silently passes | Exact three-key validator returning frozen sanitized object; fixed-message defect on invalid shape |
| Ambiguous provider outcome becomes false success | Closed flags; no retry authority conferred by types |
| Review claims more evidence than supplied | Git provenance separately attested; manual source reading not approval evidence; future CI reports exact SHA |
| Testing helper accidentally shipped to production | Separate `./testing` export, root export checks, compiled dependency inspection |
| Phase 2 starts from green docs CI | Human approval gate and separate worker authorization; neither is implied here |

## 12. Human decisions — explicit, separate and unresolved

**D1 (this bounded Phase 2):** Approve or revise one vendor-neutral `@fixora/platform-adapters` mechanism with capability-owned named ports; no shared concrete provider registry and no vendor selection?

**D2 (this bounded Phase 2):** Approve the single `ProviderCallResult` contract, the strict three-property `validateProviderFailure` validator, fail-closed internal exceptions, and the fixed ambiguous/retryable outcomes in section 4?

**D3 (this bounded Phase 2):** Approve the exact `createScriptedFake` API and lifecycle: finite outcomes, no replay without explicit reset, method-entry reservation order under concurrency, synchronous assertion callback errors that do not consume a step, metadata-only snapshots and synthetic outputs?

**D4 (test completeness):** Are two substitutable test port implementations, contract/validator negative tests, privacy checks and the existing architecture suite sufficient for the **conventions-only** FIX-PLAT-008 acceptance criteria, without a real provider integration? Proposed answer: yes; no real vendor is selected.

**D5 (separate architecture follow-up):** Keep new concrete `./server` export conventions, exact provider-SDK scanner boundaries, import allowlists, and `pg` exceptions *out of this Phase 2*. Decide PR #62 and commission a separate source-SHA-pinned import inventory, independent Phase 1 review and human phase gate for that enforcement. The proposal is **not** an approval.

**D6 (source verification):** Human reviewers must inspect the actual pinned files cited in section 1 before relying on their content; plan provenance alone does not prove source claims or import coverage.

No approval is implied by a draft PR, a green document check, a `ready_for_human_review` recommendation, or the presence of this decision list. If a contract or ownership question is unresolved, revise the plan before authorizing its affected implementation.

## 13. Phase 1 exit checklist

- [x] Requirement and declared FIX-REPO-003 dependency recorded against the pinned baseline.
- [x] Old rollback state distinguished from current main; PR #62 remains a separate Proposed ADR.
- [x] Narrow Phase 2 scope excludes the unapproved SDK scanner and provider server-entry policy.
- [x] Test-only factory and finite script lifecycle specified; privacy, callback, concurrency, exhaustion and reset behavior defined.
- [x] Validator API, strict runtime shape, sanitized fixed-message failures and negative tests specified.
- [x] Source-content browsing demoted to unverified contextual notes, not evidence from `phase1-evidence.json`.
- [x] Review run #41171141691's four findings mapped to explicit plan revisions.
- [ ] A fresh independent OpenAI Phase 1 review verifies **this new exact SHA** with Git provenance evidence.
- [ ] Human reviews current source content, the revised bounded contracts and D1–D4.
- [ ] Human explicitly approves or rejects a *bounded* Phase 2; no worker activation implied.
- [ ] Separate SDK architecture-enforcement ADR, inventory and follow-up independently decided (not a prerequisite for the narrow port-only slice, but mandatory before any SDK scanner implementation).

**No runtime implementation, approval, worker activation or production change has occurred.**

