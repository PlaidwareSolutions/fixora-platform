# FIX-PLAT-008 - Implementation Record

**Requirement:** `docs/requirements/wave-0/FIX-PLAT-008.md` (Provider adapter conventions; Wave 0, sequence 18 of 41, P0; owner `platform/adapters`; dependency FIX-REPO-003, DONE).
**Branch and PR:** `req/FIX-PLAT-008-phase1-current-main`, pull request #61, from `main` `4af752ad943a4278d50d1cf0589e34399a53a475`.
**This document:** Phase 1 plan **Revision 5** (section 1), superseding Revisions 1 to 4 on this branch (commits `a206b3a`, `1a1b5a3`, `f558a79`, `fa0d3da`, kept in history), followed by the Phase 2 implementation record (section 2). Revisions 1 to 4 and the three external reviews that shaped them are summarised in the handover assessment, `docs/execution/handover/2026-10-31-claude-code-handover-assessment.md`, section 7.

## 1. Phase 1 plan, Revision 5 (2026-10-31)

### 1.1 Decisions recorded

The product owner approved the following on 2026-10-31 (handover decisions 1 and 3, recorded on pull request #63). They are restated here so this record is self-contained.

| ID | Decision | Outcome |
| --- | --- | --- |
| D0 | Is a shared adapter contract (package, failure codes, result convention) a material architecture decision needing an ADR? | **No ADR.** Not among the triggers of Architecture Constitution section 31 or Operating Manual section 5; the requirement itself assigns "conventions and test fakes" to Wave 0 FIX-PLAT-008 and reserves ADRs for material deviations; five precedent platform contracts (FIX-PLAT-003 to 007) shipped without one. Condition: the scope stays within section 1.3. Selecting a vendor, adding an import-policy registry or scanner policy, altering `platform/database`, or fixing retry, timeout or reconciliation policy would be material and is out of scope |
| D1 | Runtime contract | Capability-owned named ports; a structural `ProviderCancellation` (`{ aborted: boolean }`, satisfied by a real `AbortSignal`) and a `ProviderCallContext`; failures are `AppError` occurrences of four `defineError` codes in the existing `PROVIDER` category of `@fixora/platform-errors`, not a parallel taxonomy |
| D2 | Fake contract | A queue-of-outcomes `createScriptedFake` in the style of `@fixora/platform-auth/testing`: FIFO outcomes, `callCount`, `remaining`, `reset`, `TypeError` on an invalid fixture or context, synchronous `TypeError` on exhaustion, no retention of inputs. No deep copy, reentrancy guard or JSON restriction |
| D3 | Enforcement | No new scanner. One `no-restricted-imports` pattern in `@fixora/eslint-config` refuses `@fixora/*/testing` outside test files and test support; it covers the existing `platform-auth/testing` entry too. The repository-wide provider-SDK rule for applications and controllers stays with FIX-API-001 and a future enforcement requirement; proposed ADR PR #62 is parked |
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
| `src/failure.ts` | the four definitions, `PROVIDER_ERRORS`, `PROVIDER_FAILURE_OUTCOME`, `isProviderLabel`, `providerFailure`, `isProviderFailure`, `providerOutcome` |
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
export function providerOutcome(error: AppError): ProviderOutcome | undefined;
export function isProviderLabel(value: unknown): value is string;  // ^[a-z][a-z0-9]*([-.][a-z0-9]+)*$, at most 64

// @fixora/platform-adapters/testing
export function createScriptedFake<Input, Output>(options?: { outcomes?: readonly ScriptedOutcome<Output>[] }): ScriptedFake<Input, Output>;
export function succeed<Output>(value: Output): ScriptedOutcome<Output>;
export function fail<Output = never>(error: unknown): ScriptedOutcome<Output>;
```

**Port convention (documented, not a generic interface).** The owning platform capability declares a port with capability-named methods taking Fixora-shaped inputs and the `ProviderCallContext`, and returning Fixora-shaped outputs; there is no global `execute()`. A concrete adapter implements the port, is the only module that imports the vendor SDK, translates every vendor exception and unusable response into `providerFailure(...)`, and keeps vendor identifiers as integration metadata. The deployable's bootstrap composes one implementation and injects it; there is no registry. Business logic depends on the port, never on the SDK.

**Failure convention.** The code carries the outcome: `PROVIDER_UNAVAILABLE` and `PROVIDER_REJECTED` mean the provider did not act; `PROVIDER_OUTCOME_UNKNOWN` and `PROVIDER_INVALID_RESPONSE` mean it may have acted. An adapter that cannot prove non-application uses an `unknown` code; an unknown outcome is never reported as success and is never retried blindly (Constitution section 23). `retryable` is an eligibility hint for the caller's own idempotency and policy. `details` carries only `provider`, `operation` and `outcome`; the raw vendor error may sit on `cause` for the server log and is never serialised (`AppError` design, FIX-PLAT-003). Labels are static, lower-case, capability-owned tokens, so no payload, identifier or credential can enter a log through them.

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

## 2. Phase 2 implementation record

Appended after implementation and verification (files, commands, results, lifecycle).
