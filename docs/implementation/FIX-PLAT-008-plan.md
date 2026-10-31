# FIX-PLAT-008 - Implementation Record

**Requirement:** `docs/requirements/wave-0/FIX-PLAT-008.md` (Provider adapter conventions; Wave 0, sequence 18 of 41, P0; owner `platform/adapters`; dependency FIX-REPO-003, DONE).
**Branch and PR:** `req/FIX-PLAT-008-phase1-current-main`, pull request #61, from `main` `4af752ad943a4278d50d1cf0589e34399a53a475`.
**This document:** Phase 1 plan **Revision 5** (section 1), superseding Revisions 1 to 4 on this branch (commits `a206b3a`, `1a1b5a3`, `f558a79`, `fa0d3da`, kept in history), followed by the Phase 2 implementation record (section 2). Revisions 1 to 4 and the three external reviews that shaped them are summarised in the handover assessment, `docs/execution/handover/2026-10-31-claude-code-handover-assessment.md`, section 7 (on pull request #63, not yet on `main` or this branch; the decisions are restated below so this record stands alone).

## 1. Phase 1 plan, Revision 5 (2026-10-31)

### 1.1 Decisions recorded

The product owner approved the following on 2026-10-31 (handover decisions 1 and 3, recorded on pull request #63). They are restated here so this record is self-contained.

| ID | Decision | Outcome |
| --- | --- | --- |
| D0 | Is a shared adapter contract (package, failure codes, result convention) a material architecture decision needing an ADR? | **No ADR.** Not among the triggers of Architecture Constitution section 31 or Operating Manual section 5; the requirement itself assigns "conventions and test fakes" to Wave 0 FIX-PLAT-008 and reserves ADRs for material deviations; five precedent platform contracts (FIX-PLAT-003 to 007) shipped without one. Condition: the scope stays within section 1.3. Selecting a vendor, adding an import-policy registry or scanner policy, altering `platform/database`, or fixing retry, timeout or reconciliation policy would be material and is out of scope |
| D1 | Runtime contract | Capability-owned named ports; a structural `ProviderCancellation` (`{ aborted: boolean }`, satisfied by a real `AbortSignal`) and a `ProviderCallContext`; failures are `AppError` occurrences of four `defineError` codes in the existing `PROVIDER` category of `@fixora/platform-errors`, not a parallel taxonomy |
| D2 | Fake contract | A queue-of-outcomes `createScriptedFake` in the style of `@fixora/platform-auth/testing`: FIFO outcomes, `callCount`, `remaining`, `reset`, `TypeError` on an invalid fixture or context, synchronous `TypeError` on exhaustion, no retention of inputs. No deep copy, reentrancy guard or JSON restriction |
| D3 | Enforcement | No new scanner. One `no-restricted-imports` pattern plus two `no-restricted-syntax` selectors in `@fixora/eslint-config` refuse `@fixora/*/testing` (static, dynamic `import()` and `require`) outside test files and test support; they cover the existing `platform-auth/testing` entry too. The repository-wide provider-SDK rule for applications and controllers stays with FIX-API-001 and a future enforcement requirement; proposed ADR PR #62 is parked |
| D4 | Acceptance approach | Two substitutable implementations of one test-owned port under an unchanged consumer prove AC-01; the four definitions, label validation, fake and lint negatives plus the unchanged architecture suite prove AC-03; a full root check run at the implementation SHA proves AC-04 |

### 1.2 Understanding

The requirement asks for the convention every later provider integration follows (payments, identity vendor, notifications, AI, maps, storage) and a deterministic test double, without selecting a vendor or building an integration. Three things already exist and are reused rather than duplicated: the error taxonomy with its `PROVIDER` category and `retryable` flag (FIX-PLAT-003); the test-only `./testing` entry convention and fail-safe fakes (FIX-PLAT-004); and the architecture suite that keeps third-party modules out of domain sources (FIX-REPO-005). What is missing is a shared place for the port conventions, the normalised provider failure codes and a reusable scripted fake.

Authority read: Architecture Constitution sections 14 (vendor isolation), 23 (failure semantics: ambiguity is never success), 30, 31 and 33; Day-4 architecture 3.9 and 18; Ecosystem domain specification sections 6, 11 and 17; Repository and Workspace Specification sections 2, 4, 6 and 11; `platform/README.md` package contract; `tests/architecture/README.md`.

### 1.3 Scope

**In:** one new browser-safe platform package, `platform/adapters` (`@fixora/platform-adapters`), with a root entry and a `./testing` entry; the ESLint test-only-entry pattern; README rows; this record; the requirement status.

**Out:** any vendor SDK or concrete adapter; configuration sections, environment variables, logging sinks, I/O; retry, timeout, backoff or reconciliation policy; migrations, events, queues, endpoints; a provider-SDK scanner or registry; a `./server` export convention; any change to `platform/database` or its `pg` usage; `tests/architecture` rules.

### 1.4 Design: files

| Path | Purpose |
| --- | --- |
| `platform/adapters/package.json`, `tsconfig.json`, `tsconfig.build.json`, `eslint.config.js`, `vitest.config.ts`, `README.md` | `@fixora/platform-adapters`; `@fixora/tsconfig/library.json` (browser-safe, `types: []`, so no DOM or Node type is assumed); entries `.` and `./testing`; runtime dependencies `@fixora/platform-errors` and `@fixora/shared-types`; tooling in `devDependencies` |
| `src/context.ts` | `ProviderCancellation`, `ProviderCallContext`, `NEVER_CANCELLED` |
| `src/failure.ts` | the four definitions, `PROVIDER_ERRORS`, `PROVIDER_FAILURE_OUTCOME`, `MAX_PROVIDER_LABEL_LENGTH`, `isProviderLabel`, `providerFailure`, `isProviderFailure`, `providerOutcome` |
| `src/testing.ts` | `createScriptedFake`, `succeed`, `fail`, `ScriptedFake`, `ScriptedOutcome` |
| `src/index.ts` | root entry |
| `src/failure.test.ts`, `src/testing.test.ts`, `src/substitution.test.ts`, `src/index.test.ts` | tests (section 1.6) |
| `packages/eslint-config/index.js` | the testing-entry pattern and its test-file exemption (D3) |
| `platform/README.md`, `README.md`, `tests/architecture/README.md`, `scripts/validate-workspace.packages.test.mjs`, `pnpm-lock.yaml` | the new package's row, layout line, coverage note, package list and importer |
| `docs/requirements/wave-0/FIX-PLAT-008.md` | status and ticks, set in the implementation commit as FIX-PLAT-007 did |

### 1.5 Design: public API

```ts
// @fixora/platform-adapters
export interface ProviderCancellation { readonly aborted: boolean }      // a real AbortSignal satisfies it
export interface ProviderCallContext { readonly correlationId: string; readonly cancellation: ProviderCancellation }
export const NEVER_CANCELLED: ProviderCancellation;

export const PROVIDER_UNAVAILABLE: ErrorDefinition;      // 503, retryable, outcome not-applied
export const PROVIDER_REJECTED: ErrorDefinition;         // 502, not retryable, outcome not-applied
export const PROVIDER_OUTCOME_UNKNOWN: ErrorDefinition;  // 502, not retryable, outcome unknown
export const PROVIDER_INVALID_RESPONSE: ErrorDefinition; // 502, not retryable, outcome unknown
export const PROVIDER_ERRORS: readonly ErrorDefinition[];
export type ProviderOutcome = 'not-applied' | 'unknown';
export const PROVIDER_FAILURE_OUTCOME: Readonly<Record<ProviderFailureCode, ProviderOutcome>>;
export function providerFailure(definition: ErrorDefinition, input: { provider: string; operation: string; cause?: unknown }): AppError;
export function isProviderFailure(value: unknown): value is AppError;
export function providerOutcome(value: unknown): ProviderOutcome | undefined; // safe on any caught value
export function isProviderLabel(value: unknown): value is string;  // ^[A-Za-z0-9][A-Za-z0-9._-]*$, at most 64: the auth provider-name grammar

// @fixora/platform-adapters/testing
export function createScriptedFake<Input, Output>(options?: { outcomes?: readonly ScriptedOutcome<Output>[] }): ScriptedFake<Input, Output>;
export function succeed<Output>(value: Output): ScriptedOutcome<Output>;
export function fail<Output = never>(error: unknown): ScriptedOutcome<Output>;
```

**Port convention (documented, not a generic interface).** The owning platform capability declares a port with capability-named methods taking Fixora-shaped inputs and the `ProviderCallContext`, and returning Fixora-shaped outputs; there is no global `execute()`. A concrete adapter implements the port, is the only module that imports the vendor SDK, translates every vendor exception and unusable response into `providerFailure(...)`, and keeps vendor identifiers as integration metadata. The deployable's bootstrap composes one implementation and injects it; there is no registry. Business logic depends on the port, never on the SDK.

**Failure convention.** The code carries the outcome: `PROVIDER_UNAVAILABLE` and `PROVIDER_REJECTED` mean the provider did not act; `PROVIDER_OUTCOME_UNKNOWN` and `PROVIDER_INVALID_RESPONSE` mean it may have acted. An adapter that cannot prove non-application uses an `unknown` code; an unknown outcome is never reported as success and is never retried blindly (Constitution section 23). `retryable` is an eligibility hint for the caller's own idempotency and policy. `details` carries only `provider`, `operation` and `outcome`; the raw vendor error may sit on `cause` for the server log and is never serialised (`AppError` design, FIX-PLAT-003). Labels are static, capability-owned tokens in the same grammar as an auth provider name, so no payload, identifier or credential can enter a log through them.

### 1.6 Test matrix

| Test | Proves |
| --- | --- |
| `substitution.test.ts`: a test-owned `AddressLookupPort` implemented twice (a scripted fake and a hand-written second stub); one consumer function used unchanged with both; the consumer sees `PROVIDER_UNAVAILABLE` as retryable and `PROVIDER_OUTCOME_UNKNOWN` as not, through `toAppError` | AC-01 |
| `failure.test.ts`: the four definitions are valid, frozen, in `PROVIDER`, owned by FIX-PLAT-008 and compose into one catalog; outcome mapping; `providerFailure` details and `cause`; serialisation never carries `cause`; label negatives (uppercase, spaces, 65 characters, an e-mail-like value, a non-string) and a non-provider definition are refused with a `TypeError` that does not echo the value; `isProviderFailure` for other `AppError`s, plain errors and a hostile proxy | AC-03, security |
| `testing.test.ts`: FIFO order; counts; success and failure delivery; synchronous exhaustion; `reset` and `script`; invalid fixtures and contexts refused; no input or correlation identifier retained or printed | D2, AC-03 |
| `index.test.ts`: the exact export surface of both entries | API discipline |
| `packages/eslint-config/test`: a production file importing `@fixora/x/testing` is reported; a test file is not | D3, AC-03 |
| existing `pnpm test:architecture` | AC-02 unchanged |

No integration, contract or E2E test applies: there is no I/O, database, HTTP or event boundary.

### 1.7 Architecture gate

One owner (`platform/adapters`); no table, schema, event, job, endpoint, Redis key or R2 object; no authorisation surface; no policy threshold; no vendor; no secret; browser-safe package with no Node.js or DOM assumption; platform package importing no domain (`ARCH_FOUNDATION_DOMAIN_IMPORT` applies); `@fixora/platform-database` untouched. Failure behaviour is explicit (section 1.5). Observability: nothing logs here; a future adapter logs through the `Logger` it is given with log-safe labels only.

### 1.8 Risks

| Risk | Handling |
| --- | --- |
| A production module imports the fake | ESLint pattern (D3); fake also has no network, environment or persistence, so misuse fails loudly rather than silently |
| A future adapter reports `not-applied` without proof | The convention and README require an `unknown` code when non-application is unproven; owning requirements test their adapters against it |
| Labels derived from payloads leak data into logs | `isProviderLabel` refuses anything but static lower-case tokens; the message never echoes the value |
| Scope creep into SDK enforcement | Out of scope by D3; PR #62 parked |

## 2. Phase 2 implementation record (2026-10-31)

Implemented on `req/FIX-PLAT-008-phase1-current-main` from `main` `4af752a` under section 1, in the same pull request (#61) as the plan, as the accepted operating model provides. Verification ran on macOS with pnpm 12.6.0 and the pinned Node v24.21.0.

### 2.1 Files created

| Path | Purpose |
| --- | --- |
| `platform/adapters/package.json`, `tsconfig.json`, `tsconfig.build.json`, `eslint.config.js`, `vitest.config.ts`, `README.md` | `@fixora/platform-adapters`: `@fixora/tsconfig/library.json` (browser-safe, `types: []`); entries `.` and `./testing`; runtime dependencies `@fixora/platform-errors` and `@fixora/shared-types`; the `base` lint preset like `platform/errors` |
| `src/context.ts` | `ProviderCancellation`, `ProviderCallContext`, `NEVER_CANCELLED` |
| `src/failure.ts` | `PROVIDER_UNAVAILABLE`, `PROVIDER_REJECTED`, `PROVIDER_OUTCOME_UNKNOWN`, `PROVIDER_INVALID_RESPONSE`, `PROVIDER_ERRORS`, `PROVIDER_FAILURE_OUTCOME`, `MAX_PROVIDER_LABEL_LENGTH`, `isProviderLabel`, `providerFailure`, `isProviderFailure`, `providerOutcome` |
| `src/testing.ts` | `createScriptedFake`, `succeed`, `fail`, `ScriptedFake`, `ScriptedOutcome`, `ScriptedFakeOptions` |
| `src/index.ts` | the root entry (12 runtime exports, 5 types) |
| `src/failure.test.ts` (12), `src/testing.test.ts` (9), `src/substitution.test.ts` (4), `src/index.test.ts` (2) | 27 tests (section 2.4) |
| `packages/eslint-config/test/fixtures/testing-entry/**` | lint fixture: a production module, a lazy (dynamic and template-literal) importer, a nested `src/tests/` route and an exempt `__tests__` module |

### 2.2 Files modified

| Path | Change |
| --- | --- |
| `packages/eslint-config/index.js` | D3: `no-restricted-imports` gains the `^@fixora/[^/]+/testing$` pattern; `no-restricted-syntax` catches the same specifier as a string or expression-free template literal in `import()` and `require()`; test files, `__tests__/`, a package's top-level `test/`, `tests/`, `test-support/` and `src/test-support/` directories and `vitest.config.*` keep only the deep-import ban; new export `testOnly` for packages that exist to support tests |
| `packages/eslint-config/test/config.test.js`, `README.md` | the fixture test (production import, lazy imports and nested `tests/` reported; `__tests__` allowed) and the documented rule |
| `packages/test-utils/eslint.config.js` | spreads `testOnly` |
| `platform/README.md` | the `adapters/` row (owner FIX-PLAT-008), the owner cell of the not-yet-created provider packages, a "Providers through `@fixora/platform-adapters`" contract bullet |
| `README.md` | the `platform/` layout row adds FIX-PLAT-008; the rest of the diff is Prettier table padding |
| `tests/architecture/README.md` | the coverage note: conventions and the testing-entry rule delivered; the application and controller SDK rule stays with FIX-API-001 and a future enforcement requirement; PR #62 parked |
| `scripts/validate-workspace.packages.test.mjs` | one line, `'platform/adapters'`, before `'platform/audit'` |
| `pnpm-lock.yaml` | the `platform/adapters` importer only (+28 lines) |
| `docs/requirements/wave-0/FIX-PLAT-008.md` | status DONE; six acceptance criteria and five Definition-of-Done boxes ticked, in this commit, as FIX-PLAT-007 did |
| this record | section 2 |

Untouched: `platform/database` and its `pg` usage; every other platform package; `domains/**`; `apps/**`; `tests/architecture` rules and suite; `turbo.json`; `pnpm-workspace.yaml` (no new external dependency); every environment template; the progress report (section 2.6).

### 2.3 Design as built

As section 1.5, with two changes made during review: the label grammar is the auth provider-name grammar (`^[A-Za-z0-9][A-Za-z0-9._-]*$`, at most 64 characters) rather than a lower-case-only one, so one vendor label serves both the authentication port and a provider failure; and `providerOutcome` accepts `unknown` and returns `undefined` for anything that is not a provider failure, so a worker's classification step never throws. `ProviderFailureDetails` was dropped as a dead export; `details` is the `JsonObject` `AppError` already types. `providerFailure` reads each label once, so the checked value is the value that reaches the client-visible details. The fake reads its script once, validates the exact shape of every outcome and of every call context, throws a synchronous `TypeError` when exhausted, and retains neither inputs nor contexts.

### 2.4 Tests

`@fixora/platform-adapters`: 4 files, 27 tests, all passing.

- `failure.test.ts` 12: the four definitions valid, frozen, `PROVIDER`, owner FIX-PLAT-008, catalog-composable; the outcome mapping with the invariant "unknown implies not retryable"; `providerFailure` details, `cause` retention and non-serialisation; `toAppError` and `retryable`; label positives and negatives including an e-mail-like value, a URL and a 65-character token, with the `TypeError` never echoing the value; a field-for-field lookalike definition refused; `isProviderFailure` and `providerOutcome` on other errors, primitives, `null` and a hostile proxy.
- `testing.test.ts` 9: FIFO delivery; synchronous exhaustion; `script` and `reset`; fixture identity; malformed fixtures and contexts refused without counting; an `AbortSignal`-shaped cancellation accepted; no retention of input or correlation identifier.
- `substitution.test.ts` 4 (AC-01): one consumer with a scripted fake and a hand-written second vendor behind one port; failures through `toAppError` with the outcome the code carries; a vendor outage identical from either implementation; the caller's cancellation object reaching both implementations by identity.
- `index.test.ts` 2: the exact export surface of both entries.

`@fixora/eslint-config`: 6 tests, all passing, including the new testing-entry case (production static import reported; two lazy imports reported by `no-restricted-syntax`; a nested `src/tests/` module reported; `__tests__` allowed).

No integration, contract or E2E test applies: there is no I/O, database, HTTP or event boundary.

### 2.5 Review

- `/code-review` (medium): nine findings, all addressed in this commit: the completion record before the ticks; dynamic-import coverage of the lint rule; the `test-utils` exemption; a cancellation test that now asserts identity; the label grammar aligned with `platform/auth`; a dead type removed and `outcomeOf` simplified; `providerOutcome` guarded; the ESLint README; the requirement header's hard line break.
- Independent fresh-context reviewer (adversarial, with evasion probes): verdict "request changes" on evidence and claims, no correctness bug in the runtime code. Addressed: this record; template-literal `import()` coverage with a fixture; package-root-anchored test exemptions with a negative fixture for a nested `src/tests/` folder and `testOnly` for `packages/test-utils`; single reads of `input.provider`, `input.operation` and `options.outcomes`; README wording ("static and literal dynamic imports", not "any import"); a `PROVIDER_REJECTED` translation note (owning capabilities map provider failures to their own domain codes before a client sees them); the owner cell; the off-branch reference in the header. Accepted as informational: identity-based recognition assumes one module instance (true under pnpm workspaces); a specifier assembled at runtime is beyond static analysis (documented).

### 2.6 Commands executed and results

| Command | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | passed; the lockfile gains the `platform/adapters` importer only |
| `pnpm --filter @fixora/platform-adapters typecheck`, `lint`, `test` | passed; 27 of 27 tests |
| `pnpm --filter @fixora/eslint-config test`; `pnpm --filter @fixora/test-utils lint` | passed; 6 of 6 tests |
| `node scripts/validate-workspace.mjs` | OK, 42 workspace packages |
| `node scripts/engineering-control/check-planning-docs.mjs` | Planning docs OK (20 files) |
| Root checks on this branch's tree (base `main` `4af752a`) | `pnpm typecheck` PASS (47 tasks); `pnpm test:architecture` PASS (13 of 13); `pnpm build` PASS (40 tasks); `pnpm bundles:check` PASS; `pnpm db:validate` PASS. `pnpm lint`, `pnpm format:check` and `pnpm test` FAIL on exactly the three failures `main` carries from PR #60 (two ESLint errors and ten unformatted files under `scripts/engineering-control`, and the `progress-metrics` test tripping on the rollback), none in a file this requirement touches; PR #64 fixes them |
| Root checks in a throwaway worktree at `242c8a9` = this commit merged with PR #64's branch | `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm test:architecture`, `pnpm test` (280 root tooling tests, none failing, plus every package suite), `pnpm build`, `pnpm bundles:check`, `pnpm db:validate`: **all passed** |
| `node scripts/progress-metrics.mjs --check` in that worktree | two expected mismatches, `awaiting_merge` (FIX-PLAT-008) and `next` (FIX-EVT-001): the requirement record on the branch is DONE while the report row is not yet updated (section 2.7); cleared by the row update after rebase and by the post-merge reconciliation |
| `pnpm test:integration` | not run: no database boundary is touched; nothing in this requirement changes the integration suites |

### 2.7 Lifecycle, open decisions and follow-ups

- Requirement record: DONE with 11 of 11 boxes ticked in this commit; founder-facing DONE arrives when the owner merges PR #61 and the reconciliation sets the report.
- Progress report: **not updated on this branch**, deliberately: PR #64 (cycle 0) rewrites the same file and is awaiting merge; editing it here would guarantee a conflict. After PR #64 merges this branch is rebased and its FIX-PLAT-008 row set to IMPLEMENTED / AWAITING MERGE before the PR leaves draft; the post-merge reconciliation (`docs/reconcile-after-FIX-PLAT-008`) sets DONE and republishes the site.
- ADR: none created or needed (D0). PR #62 stays parked.
- Open decisions: none for this requirement. Follow-ups recorded, not decided: the application and controller provider-SDK import rule (FIX-API-001 and a future enforcement requirement); real cancellation semantics belong to the first capability whose provider supports interruption; how a capability translates `PROVIDER_*` into its domain codes is decided by that capability (the README states the expectation).
