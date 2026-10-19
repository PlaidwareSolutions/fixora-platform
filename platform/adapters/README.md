# Provider adapter mechanism

`@fixora/platform-adapters` is a private, Node-only, vendor-neutral helper. It chooses no provider,
business port, credentials, deployment or retry policy. Existing database behavior is unchanged.

## Capability convention

The owning capability defines a Fixora-shaped port on `.`. Bootstrap injects one configured
implementation and the existing structured Logger. New concrete adapter files and their typed
secret configuration are exported only through a dedicated `./server`, even in Node-only packages.
Deterministic capability fakes live on `./testing`; neither `.` nor `./testing` may reach SDKs,
concrete adapters or registered secret configuration. Register each SDK's exact literal specifiers,
runtime files, test files/helpers and secret configuration identities in the architecture registry.
Adding a provider or library classification requires human architecture review in its introducing
requirement; adding a dependency does not grant import permission.

Every new concrete adapter call uses `invokeProvider`. Configure endpoints, secrets and the explicit
timeout through the existing typed configuration mechanism, not direct environment reads. Keep
vendor identifiers as integration metadata and normalize responses before returning through the port.
The capability owns business error mapping, response validation, idempotency, retry/reconciliation,
webhooks, operations fallback and future metrics. The wrapper does none of those automatically.

## Public API (`.`)

- `ProviderFailure`, `isProviderFailure`, `ProviderFailureKind`, `ProviderCauseCategory`,
  `ProviderFailureState`.
- `invokeProvider<T>(call: ProviderCall, fn: (signal: AbortSignal) => Promise<T>): Promise<T>`.
- `ProviderCall`: `provider`, `operation`, `effect: 'read' | 'mutation'`, required `timeoutMs`,
  required `log: Logger`, optional caller `signal`, optional synchronous `classify` callback.

`provider` and `operation` must be static low-cardinality capability-owned constants: lower-kebab
or dotted tokens, at most 64 characters. Never derive labels from a user, tenant, account, payload,
URL, credential or provider response, even when the syntax passes. Review label provenance and test
with different private payloads. The wrapper cannot infer that provenance.

The timeout is a positive safe integer no larger than 2,147,483,647 (Node timer representability,
not an operational policy ceiling). Invalid calls fail with `TypeError` before invocation/logging.
Success is returned unchanged and is silent. An independent timer/caller-abort gate settles once
even if the provider ignores its child `AbortSignal`; late fulfillment/rejection is observed.
This cannot interrupt synchronous CPU work or cancel an external effect that already happened.

Failures are immutable, privately branded Errors containing only labels, kind, derived `retryable`,
boolean `notApplied`, and fixed `causeCategory`. No raw cause, vendor error/message/body, payload,
credential or constructor name is copied. Even an existing branded failure is recreated with the
current call's labels. Do not branch on English messages.

| Kind              | Meaning                                                                        | Retryable flag |
| ----------------- | ------------------------------------------------------------------------------ | -------------- |
| `unavailable`     | Temporary failure; mutation requires affirmative not-applied evidence          | true           |
| `rejected`        | Permanent provider refusal; mutation requires not-applied evidence             | false          |
| `outcome-unknown` | A mutation might have taken effect; reconcile before acting                    | false          |
| `faulty`          | Adapter/configuration/response problem; mutation requires not-applied evidence | false          |

The flag never authorizes an automatic retry. For mutation failures, absent affirmative evidence
always means `outcome-unknown`, including timeout, caller abort, malformed response, classifier
failure and ordinary exceptions. `notApplied: true` is accepted only with the other three kinds;
false is represented by omitting the input field. Reads strip evidence and normalize an already
branded unknown outcome to `faulty`. A classifier's unknown outcome is invalid for reads. Classifier
absence/`undefined` declines classification; invalid states, thenables and throwing getters/callbacks
produce `classifier-failed`. See the accepted plan §7 for the complete deterministic table.

One best-effort logging attempt uses fixed `provider call failed`, warn for unavailable/rejected,
error otherwise; fields are provider, operation, provider_effect, provider_failure_kind, retryable,
not_applied, cause_category and duration_ms. The Logger supplies service/version/environment and
ambient request/job context. A logging failure is contained, never retried or substituted for the
provider failure. No success log, retry, backoff, circuit breaker or metric is added.

## Test API (`./testing`)

`createFakeProviderControl({ provider })` returns `FakeProviderControl`:

- `failNext(FakeFault)` / `hangNext()` enqueue FIFO outcomes overriding persistent mode.
- `failAlways(FakeFault)` / `hangAlways()` set persistent mode.
- `succeed()` restores success mode without clearing the queue.
- `reset()` clears queue, mode, history and counters.
- `run<T>(operation, signal, produce)` records a call, rejects an already-aborted call without
  consuming the queue, then consumes one queued outcome or the mode. Only success calls `produce`.
  A hang rejects on abort and removes its listener. Invalid faults leave state unchanged.
- `callCount` and `calls` expose 0-based operation-only history, with a new frozen array of frozen
  `FakeProviderCallRecord` values per read; no payloads.

`FakeFault = ProviderFailureState`. There is no network, environment, randomness, clock or
persistence. Use fake timers plus the wrapper to test hung providers. The substitution example in
`src/testing.test.ts` is a test-owned port, not a new production business contract.

Run `pnpm --filter @fixora/platform-adapters test`, `typecheck` and `lint`. Architecture enforcement
and its coverage limits are documented in `tests/architecture/README.md`.
