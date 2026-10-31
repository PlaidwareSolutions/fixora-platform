# @fixora/platform-adapters

The provider adapter conventions of the Fixora platform. Created by **FIX-PLAT-008**; the ninth
package under `platform/`. Browser-safe, vendor-neutral and framework-neutral: it declares the call
context every provider port receives, the four normalised provider failure codes, the helpers that
build and recognise them, and a deterministic scripted fake on a separate test-only entry. It
selects no provider, imports no SDK, performs no I/O, reads no configuration, logs nothing and
wires nothing.

| Item         | Value                                                                                                                                                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Directory    | `platform/adapters` (Repository & Workspace Specification section 2)                                                                                                                                                                  |
| Entry points | `@fixora/platform-adapters` (the conventions) and `@fixora/platform-adapters/testing` (the scripted fake, test-only)                                                                                                                  |
| Preset       | `@fixora/tsconfig/library.json`: browser-safe, no DOM or Node.js type assumed, so cancellation is structural (`{ aborted }`) rather than `AbortSignal`                                                                                |
| Dependencies | `@fixora/platform-errors` (`defineError`, `AppError`) and `@fixora/shared-types` (`isRecord`) at runtime; no external dependency and no vendor SDK; tooling in `devDependencies` only                                                 |
| Authority    | Architecture Constitution sections 14, 23, 30, 31 and 33; Day-4 architecture 3.9 and 18; Ecosystem Domain Specification sections 6, 11 and 17; Repository & Workspace Specification section 6; the FIX-PLAT-008 implementation record |

## The convention

1. **The owning capability declares a port.** A port is a TypeScript interface with
   capability-named methods (`locate`, `charge`, `deliver`, `transcribe`), Fixora-shaped inputs and
   outputs, and a `ProviderCallContext` parameter. There is no generic `execute()` and no shared
   registry; the port lives in the platform capability that owns the integration (payments,
   notifications, storage, AI, maps), never in a business domain.
2. **A concrete adapter implements the port.** It is the only module that imports the vendor SDK
   (Constitution section 14; Workspace Specification section 6, `platform adapter -> vendor SDK`).
   It translates every vendor exception and every unusable response into `providerFailure(...)`,
   keeps vendor identifiers as integration metadata, and reads its configuration through
   `@fixora/platform-config` and logs through the `Logger` it is given.
3. **The bootstrap composes one implementation and injects it.** Business logic and request
   handlers depend on the port, never on the adapter or the SDK, so a provider is replaced by
   composing a different adapter.
4. **Tests use the scripted fake or a hand-written stub behind the same port.** The substitution
   test in `src/substitution.test.ts` shows one consumer working with both.

## The call context

```ts
import { NEVER_CANCELLED, type ProviderCallContext } from '@fixora/platform-adapters';

const context: ProviderCallContext = { correlationId, cancellation: signal }; // or NEVER_CANCELLED
```

`correlationId` is the identifier of the current unit of work (`@fixora/platform-observability`),
so an adapter's log lines join the caller's journey; it is never sent to the provider as business
data. `cancellation` is anything with a boolean `aborted`: a real `AbortSignal` satisfies it by
shape. The contract promises only that the adapter may read the flag; a capability whose provider
supports real interruption extends the context in its own port. What an adapter does when
`aborted` is already true before dispatch is the caller's own cancellation, not a provider failure;
cancellation after dispatch is `PROVIDER_OUTCOME_UNKNOWN`.

## Failures

The four definitions are ordinary members of the error taxonomy (FIX-PLAT-003), category
`PROVIDER`, owner FIX-PLAT-008. The code carries the outcome:

| Code                        | Status | Retryable | Outcome       | Meaning                                                                               |
| --------------------------- | ------ | --------- | ------------- | ------------------------------------------------------------------------------------- |
| `PROVIDER_UNAVAILABLE`      | 503    | yes       | `not-applied` | Not reached, or refused before acting (connection refused, rate limited, maintenance) |
| `PROVIDER_REJECTED`         | 502    | no        | `not-applied` | A definite, terminal refusal; repeating the same call will not help                   |
| `PROVIDER_OUTCOME_UNKNOWN`  | 502    | no        | `unknown`     | Timeout, connection loss or cancellation after dispatch: the provider may have acted  |
| `PROVIDER_INVALID_RESPONSE` | 502    | no        | `unknown`     | The provider answered but the response could not be normalised; it may have acted     |

An adapter that cannot prove the provider did not act uses an `unknown` code. An unknown outcome is
never reported as success and is never retried blindly (Constitution section 23; Ecosystem
specification section 17): the owning operation reconciles first. `retryable` is an eligibility
hint for the caller's own idempotency and policy, not an instruction.

```ts
import { PROVIDER_UNAVAILABLE, providerFailure } from '@fixora/platform-adapters';

throw providerFailure(PROVIDER_UNAVAILABLE, {
  provider: 'maps', // static, capability-owned labels; never derived from data
  operation: 'geocode.forward',
  cause: vendorError, // server log only; never serialised
});
```

These codes describe the provider boundary, not the business outcome: an owning capability translates them into its own domain codes (a declined card is a `PAYMENT` error, not a `PROVIDER_REJECTED` 502 shown to a homeowner) before they reach a client; they reach the API envelope unchanged only where no domain meaning exists.

`details` carries exactly `provider`, `operation` and `outcome`. The raw vendor error may sit on
`cause` for the server log through `describeError`; `AppError` never serialises it. Labels are
static tokens of letters, digits, `.`, `_` and `-`, at most 64 characters (`isProviderLabel`, the same grammar as an auth provider name), so
no payload, identifier, URL or credential can enter a log through them; a definition that is not one
of the four by identity, or an invalid label, is a programming error and throws a `TypeError` that
never repeats the value. `isProviderFailure(value)` recognises the four; `providerOutcome(error)`
reads the outcome. Workers classify with `toAppError(value).retryable` and handlers render the
standard envelope without knowing this package.

## The scripted fake (`@fixora/platform-adapters/testing`)

```ts
import { createScriptedFake, fail, succeed } from '@fixora/platform-adapters/testing';

const fake = createScriptedFake<LocateInput, Coordinates>({
  outcomes: [
    succeed({ latitude: 1, longitude: 2 }),
    fail(providerFailure(PROVIDER_UNAVAILABLE, labels)),
  ],
});
const port: AddressLookupPort = { locate: (input, context) => fake.invoke(input, context) };
```

Outcomes are consumed first to last; `invoke` resolves with a scripted value or rejects with a
scripted error; `callCount` and `remaining` are observable; `script(...)` appends; `reset()` empties
the queue and zeroes the count. An exhausted script throws a `TypeError` synchronously, so an
under-scripted test fails loudly even when it never awaits. A malformed fixture or call context is a
`TypeError` before any call. Values are handed back as given (the test owns its fixtures), and the
fake retains neither inputs nor contexts: a test that wants to assert what was sent wraps the fake in
its own capturing port.

The entry is test-only by contract, like `@fixora/platform-auth/testing`: a deployable's bootstrap
never composes it, and `@fixora/eslint-config` refuses every static import, re-export and literal dynamic `import()` or `require()` of a `@fixora/*/testing` entry outside test files, a package's top-level test directories and `src/test-support/`, test configuration and `packages/test-utils` (a specifier assembled at runtime is beyond static analysis). The fake has no network, environment, clock, randomness or
persistence.

## Bounds

No vendor, adapter, SDK, configuration section, environment variable, logger, metric, retry,
timeout, backoff, circuit breaker, reconciliation rule, migration, event, queue, endpoint or
registry is introduced. The repository-wide import rule for provider SDKs in applications and
controllers remains with FIX-API-001 and a future enforcement requirement (see
`tests/architecture/README.md`); the proposed provider-boundary ADR (pull request #62) is parked.
Capabilities that need binary, streaming or non-JSON outputs script those values like any other.

## Commands

```text
pnpm --filter @fixora/platform-adapters test
pnpm --filter @fixora/platform-adapters typecheck
pnpm --filter @fixora/platform-adapters lint
```
