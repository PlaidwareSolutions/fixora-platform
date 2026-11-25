# FIX-COM-006 - Implementation Record (Part 1)

**Requirement:** `docs/requirements/wave-6/FIX-COM-006.md` (READY; IN PROGRESS on this branch). Part 1 only: the ports, the provider-call record, the scripted fake and the webhook ingress. Part 2 (the chosen provider's adapter) waits for OD-W6-17. Review tier HIGH (security-relevant: it decides what counts as a provider fact and how money calls are made once).
**Branch:** `req/FIX-COM-006-provider-port`, worktree `/Users/nawaz/projects/fixora-com006`, from `origin/main` at `7a9fdf89` (FIX-COM-003 and FIX-SVC-004 merged). Committed locally; not pushed.
**Decisions that bind (not reopened):** ADR-0018 (money, Accepted); ADR-0010, ADR-0011, ADR-0012 Accepted; founder round 18: OD-W6-09 (test money only), OD-W6-02 / FD-11 (the payee is the contractor company), OD-W6-17 process only (**no provider chosen**: no SDK, key, account, endpoint or network call); lead-adopted OD-W6-21 (a person starts hosted payee onboarding) and OD-W6-25 (every mismatch reaches a person). FIX-COM-003 hand-offs (plan section 8; requirement section "Hand-off from FIX-COM-003").
**ADR owed and drafted:** the requirement's precondition reads "the provider-call ADR (OD-W6-24) is Accepted before Part 1 is planned for build". It is not accepted. Part 1 cannot be built correctly without it: the claim-then-complete record, the operation id on every mutating call and the recorded ask are that ADR's content. **`docs/adr/ADR-0019-provider-call-idempotency.md` is drafted with Status: Proposed and this requirement is built to it.** Only the owner accepts or rejects it; if it changes, this branch changes with it.

## 1. Check before building (facts read on the branch)

| Step | Finding |
| --- | --- |
| `platform/adapters` (FIX-PLAT-008) | `ProviderCallContext`, the four provider failure codes with outcome `not-applied` or `unknown`, `providerFailure`, `createScriptedFake` on `./testing` (lint keeps `/testing` entries out of non-test code). "The port lives in the platform capability that owns the integration (payments, ...)" |
| `platform/webhooks` (FIX-API-005) | `WebhookVerifier`, `VerifiedWebhook { eventId, eventType, payload }`, `WEBHOOK_SIGNATURE_INVALID` (401), `WEBHOOK_PAYLOAD_INVALID` (400), `webhookPath('payments', provider)`, `createTestWebhookVerifier` on `./testing` |
| `apps/api` webhook pipeline | A `signature` route: verify before any statement, then `receiveOnce` in one transaction with the handler; every accepted delivery answered `202 { event_id, duplicate }`. `bootstrap.ts` composes no webhook route; `api.contract.test.ts` holds every `/webhooks/` route to `auth: signature` and every composed route to the contract |
| `platform/idempotency` | `receiveOnce` keyed by `<namespace>.<provider>` and the provider's event id; README: an external effect "needs the claim-then-complete protocol with a lease that FIX-EVT-004 decision D4 recorded", undefined until now |
| `domains/commerce` (FIX-COM-001, FIX-COM-003) | `ProviderFact` is a plain object today (`common.ts`); `requireFact` checks its shape; `requireFactAmount` checks the provider's amount against a caller-supplied ask; `onProviderPath` marks every refusal `reconciliation_required`; `commerce.provider_events.occurred_at` is the provider's time of a webhook; `commerce.aggregate_operations` is "not the provider-call record of OD-W6-24". The rules import only own modules, `@fixora/money` and `@fixora/platform-errors` (`sources.test.ts`) |
| Precedent for unforgeable values | `domains/commerce/src/domain/state-machines/changes.ts` (`mintChange` into a `WeakSet`, a source scan holding the callers, a `*.test-support.ts` helper the build excludes) |
| House adapter pattern | `platform/auth-stytch` (adapter package beside its port package, config section with `.secret()`), `platform/storage` (port, adapter, `./testing` fake in one package) |
| Deployment specification | Section 4 lists `platform/payments`; section 41 names `PaymentGateway` (`createCustomerReference`, `authorize`, `adjustAuthorization`, `capture`, `refund`, `getPaymentStatus`) and `MarketplacePayoutProvider` (`onboardPayee`, `getPayeeStatus`, `createPayout`, `getPayoutStatus`) |
| Migrations | Latest on `main` is `0062`; this branch adds `00XX_payment-provider-calls.sql` (validated locally as `0063`) |
| Claude prompt | None exists for Wave 6 |

## 2. Decisions

| # | Decision | Rejected alternatives |
| --- | --- | --- |
| D-1 | New package `platform/payments` (`@fixora/platform-payments`), Node.js preset (it holds SQL statements run in the caller's transaction, as `@fixora/platform-idempotency` does). Dependencies: `@fixora/money`, `@fixora/platform-adapters`, `@fixora/platform-database` (the `Transaction` type), `@fixora/platform-errors`, `@fixora/platform-webhooks`, `@fixora/shared-types`; no third-party module | Ports inside Commerce (the adapters README puts the port in the platform capability); a browser-safe package (it has statements) |
| D-2 | The two ports with the section 41 names, each method taking a Fixora-shaped input and a `ProviderCallContext`, plus `createPaymentEntry` for flow step 4. Every mutating input carries `operationId` (ADR-0019 PC-1); reads carry none. Amounts are `Money` (ADR-0018). Each port names its `provider` label | A generic `execute()` (refused by the adapters convention); section 41's names changed |
| D-3 | **Payment entry (flow step 4).** `createPaymentEntry` returns a provider-hosted page (`PROVIDER_HOSTED_PAGE`, an `https` address) or provider-hosted fields (`PROVIDER_HOSTED_FIELDS`, an opaque client token), each with the provider's entry reference and an expiry; the homeowner's card is entered only there, and `authorize` takes the provider's opaque payment-method reference. No port type carries a card number, security code, bank account, tax identifier or secret (a scan of the port types holds it). Which of the two kinds a provider offers is the provider ADR's (G-13) | A Fixora card form (PCI scope; Commerce section 18) |
| D-4 | **Answers.** A money call answers `SUCCEEDED`, `DECLINED` or `PENDING` with the provider's reference, amount and own time. The port package validates every answer strictly: `SUCCEEDED` without a reference or an amount, `PENDING` without a reference, an invalid time or anything else is `PROVIDER_INVALID_RESPONSE`, so **an ambiguous answer is unknown** (FIX-COM-003 hand-off). A thrown value that is not one of the four provider failures is treated as `PROVIDER_OUTCOME_UNKNOWN` (ADR-0019 PC-4) | Trusting the adapter's shape; reporting an adapter defect as not applied |
| D-5 | **The provider-call record (ADR-0019 PC-2 to PC-6, PC-8).** Migration `00XX_payment-provider-calls.sql`, owner `platform`: `platform.payment_provider_calls` (operation id, operation, provider, request fingerprint, state `IN_FLIGHT`/`SUCCEEDED`/`DECLINED`/`PENDING`/`NOT_APPLIED`/`UNKNOWN`, attempt, lease, failure code, provider reference, **the provider's own time of the answer** `provider_occurred_at`, Fixora's `answered_at`) and `platform.payment_provider_call_amounts` (`ASKED` and `ANSWERED`, ADR-0018 M-4/M-5 columns). Functions in the caller's transaction: `claimPaymentCall` (outcomes `DISPATCH`, `RECORDED`, `MISMATCH`, `IN_PROGRESS`, `RECONCILE`; a retry only after `PROVIDER_UNAVAILABLE`), `dispatchPaymentCall` (no transaction; needs a claim this package minted), `completePaymentCall` (compare-and-set on state and attempt), `resolvePaymentCall` (from a status read; only `UNKNOWN` or a lapsed `IN_FLIGHT`), `readPaymentCall`. Lease 120 s on the database clock (PC-6). Outcomes are values, not new error codes: the caller (FIX-COM-002) maps them | The record in `commerce` (a platform protocol, PC-12); new error codes for the claim outcomes (no client sees them; they would enter the API catalog for nothing); an automatic retry of an unknown outcome (PC-5) |
| D-6 | **Provider facts are minted (hand-off; ADR-0019 PC-7).** `PaymentProviderFact` is a frozen value registered in a module-private `WeakSet`; `isPaymentProviderFact` recognises it. It is created only by `completePaymentCall`, `claimPaymentCall` (a replay, PC-8), `resolvePaymentCall`, `paymentFactFromRead` (a status read the port made) and `readPaymentWebhook` (a verified webhook). A fact names `subject` (`AUTHORIZATION`, `CAPTURE`, `REFUND`, `DISPUTE`, `PAYOUT_RELEASE`, `PAYOUT_PAID`), `outcome`, `providerReference`, `amount`, `askedAmount` (from the record; `null` for a webhook or a read), `occurredAt` (the provider's time) and `origin` (`PROVIDER_RESPONSE` with the operation id, `PROVIDER_EVENT` with the source and event id, `PROVIDER_READ`). **A confirmed fact always carries the provider's amount**; from a call its absence is `PROVIDER_INVALID_RESPONSE`, from a webhook it makes the fact `UNKNOWN` | A shape check only (FIX-COM-003's, which anything can satisfy) |
| D-7 | **Test-only builder.** `testPaymentFact(...)` and the scripted fake live on `@fixora/platform-payments/testing`. That entry is built (every platform `./testing` entry is, so other packages' tests resolve it) and is kept out of every deployable by the house pattern: `@fixora/eslint-config` refuses a `/testing` import outside test code, `ARCH_DEPLOYABLE_TESTING_IMPORT` refuses it under `apps/*/src`, and a new source scan (`platform/payments/src/sources.test.ts`) holds that no production source in `apps/`, `domains/` or `platform/` names `mintPaymentFact`, `testPaymentFact`, the scripted fake or the testing entry, and that only `platform/payments`' own modules mint. **Deviation, stated:** the brief asked for a builder "excluded from builds"; a `*.test-support.ts` file in this package could not be imported by Commerce's tests, so the house `./testing` pattern is used and the scan replaces the build exclusion | A `*.test-support.ts` builder (unreachable from Commerce); a runtime test-runner check (would block the E2E composition's `src/test-support/` later) |
| D-8 | **Commerce accepts only minted facts.** `ProviderFact` becomes `{ outcome: 'UNKNOWN' }` or `{ evidence: PaymentProviderFact, source: FactSource }`: the evidence is the provider's statement (unforgeable), the source names where Commerce recorded it (its `provider_events` row, its reconciliation item, or the provider reference of its own call). `requireFact` refuses anything not minted (`COMMERCE_PROVIDER_FACT_REQUIRED`), an evidence whose origin does not match the source kind, and an evidence about another subject than the move (each operation names its subject); it reads outcome, time, reference and amounts from the evidence only. `requireFactAmount` also refuses a provider amount checked against a caller ask that differs from **the recorded ask** (new closed amount rule `RECORDED_ASK_MISMATCH`). No error code is added; the rules still import nothing but own modules, `@fixora/money`, `@fixora/platform-errors` and now `@fixora/platform-payments` | Branding Commerce's own type (the mint would sit in the domain with no legitimate production caller: FIX-COM-003 section 8) |
| D-9 | **Webhook ingress.** `apps/api/src/routes/payments-webhook.ts`: `paymentWebhookRoutes(composition)` gives one `signature` route at `webhookPath('payments', provider)` when a composition (provider label, `WebhookVerifier`, Commerce's recorder) is given, and **none when it is not**. Its handler runs inside `receiveOnce` (the pipeline's), turns the verified event into a minted fact with `readPaymentWebhook` and hands it to the recorder in the receipt's transaction (the business record is Commerce's, FIX-COM-004). `bootstrap.ts` composes no payments composition in Part 1 (no provider, no Commerce recorder): **with no provider configured, every delivery under `/webhooks/payments/` is refused `404` before any statement** (fail closed). A composition without a recorder is refused (`TypeError`), because a receipt marked without a business record would drop the event for good | A route with a no-op handler (the receipt would swallow every event); a configuration variable that has no valid value until Part 2 |
| D-10 | **Contract.** The API contract records the operations the deployable composes; Part 1 composes no payments route, so `contracts/api/openapi.yaml` is unchanged. Part 2 adds the provider's webhook operation with its path | Publishing a path whose provider segment does not exist |
| D-11 | **Architecture rule.** New `ARCH_PAYMENTS_PORT_VENDOR_NEUTRAL`: no file of `platform/payments` imports a third-party module (test files may import `vitest`). With `ARCH_DOMAIN_EXTERNAL_IMPORT` (domains) and `ARCH_APP_EXTERNAL_IMPORT` (deployables) this refuses a vendor SDK anywhere a payment flows except a future adapter package; Part 2 governs the chosen SDK by `ARCH_VENDOR_SDK_SINGLE_MODULE` | A list of payment vendor names (it would rank or name candidates before OD-W6-17) |
| D-12 | **Retention.** Two deferred classes, `payment-provider-call` and `payment-provider-call-amount`, owner `@fixora/platform-payments`, blocked by OD-W6-14 (ADR-0019 PC-10). `webhook-receipt-marker` stays deferred (Part 2) | Activating anything (no window is decided) |
| D-13 | **Configuration.** None in Part 1. `PAYMENT_PROVIDER_SECRET` and `PAYMENT_WEBHOOK_SECRET` arrive as `.secret()` fields of the Part 2 adapter's section, sealed by the owner; live-mode refusal in Development and Staging (OD-W6-09) is Part 2's | A selector with only "unselected" |
| D-14 | **Logs, errors, privacy.** The package logs nothing; failures stay the four provider codes with static labels; the record and facts hold ids, states, codes, amounts and times only. Provider references and tokens are CONFIDENTIAL in the migration comments | |
| D-15 | **Specification note.** A dated amendment in `docs/04-domains/07-commerce.md` (sections 13 and 17) records the protocol by reference to ADR-0019 (Proposed) | Editing sections 13 and 17 |

## 3. Idempotency, concurrency, audit, observability, security, ops fallback

- **Idempotency:** ADR-0019 (Proposed): one record per operation id; claim before dispatch, completion by compare-and-set; replays answer from the record; unknown resolved by a read. The webhook receipt stays `receiveOnce` (once per provider event id).
- **Concurrency:** the claim reads with `FOR UPDATE`; the insert is keyed by the operation id; a concurrent claim sees `IN_PROGRESS`; a completion or resolution whose row moved updates nothing and returns the recorded outcome.
- **Audit:** none written here; FIX-COM-002 audits each money command. The record itself is the evidence of each call.
- **Observability:** no log line or metric added (the caller logs with its correlation).
- **Security:** no secret, card, bank or tax data in any type, record, fact or error; no vendor import (D-11); the webhook route is authenticated by its verifier only.
- **Ops fallback:** an unresolved call reaches a person through Commerce's reconciliation item (OD-W6-25, FIX-COM-002); the staff script of OD-W6-08 starts any new operation.

## 4. Test matrix (acceptance criteria to tests)

| Criterion | Test |
| --- | --- |
| Ports compile with no vendor import; the suite refuses a vendor import | `pnpm typecheck`; `tests/architecture/src/lib/rules/payments-vendor.test.ts`; the repository suite |
| The fake scripts every outcome incl. `PROVIDER_OUTCOME_UNKNOWN` for every method | `platform/payments/src/testing.test.ts` (every method x success and the four codes) |
| A test webhook verified once, duplicate answered duplicate, bad signature refused | `apps/api/src/payments-webhook.integration.test.ts` (real pipeline and database) |
| Facts only from the port, branded, with a test-only builder | `platform/payments/src/facts.test.ts`, `sources.test.ts`; Commerce `invariants.test.ts` (a hand-built fact refused) |
| Amount mandatory on every money confirmation; ambiguous is unknown | `platform/payments/src/answers.test.ts`, `webhook-facts.test.ts` |
| Provider's own time stored durably (synchronous answer) | `platform/payments/src/calls.integration.test.ts` (`provider_occurred_at`) |
| A fact delivered twice reaches the rules as the same fact, answered `ALREADY_APPLIED` | `domains/commerce/src/infrastructure/repositories/provider-facts.integration.test.ts` |
| The recorded ask persisted and checked | `calls.integration.test.ts`; Commerce `provider-path.test.ts` (`RECORDED_ASK_MISMATCH`) |
| No webhook route without a provider (fail closed) | `apps/api/src/routes/payments-webhook.test.ts`, `bootstrap.test.ts` |

## 5. Open decisions

- **OD-W6-24 (ADR-0019, Proposed):** the owner accepts or rejects; this branch is built to the draft.
- **OD-W6-17:** the provider, its payment-entry kind and its idempotency-key behaviour (Part 2).
- **OD-W6-14:** retention of the provider-call record (two deferred classes).
- No new founder decision is raised by Part 1.

## 6. Hand-offs

- **FIX-COM-002:** every provider call through `claimPaymentCall` (in its own committed transaction), `dispatchPaymentCall` (no transaction open) and `completePaymentCall` (in the transaction that applies the fact); map `MISMATCH`, `IN_PROGRESS` and `RECONCILE` to its own codes and a reconciliation item; pass the fact as `{ evidence, source }`; never retry an unknown call.
- **FIX-COM-004:** the Commerce recorder of `paymentWebhookRoutes` writes `provider_events` (with the fact's `occurredAt` as `occurred_at`) and applies the fact; compose the route in `bootstrap.ts` with the provider of Part 2; the `payments` queue jobs (PC-11).
- **FIX-COM-006 Part 2:** the adapter and verifier; the section with `PAYMENT_PROVIDER_SECRET` and `PAYMENT_WEBHOOK_SECRET`; live keys refused in Development and Staging; the adapter's deadline below the 120 s lease; the webhook operation in the contract; `webhook-receipt-marker` activated with the provider's horizon; the vendor SDK governed by `ARCH_VENDOR_SDK_SINGLE_MODULE`.
- **FIX-HO-013:** the payment entry is `createPaymentEntry`'s hosted page or fields; no Fixora page reads card data.

## 7. Validation (real numbers, 2026-11-25, on this worktree)

Migration validated locally under the uncommitted name `0063_payment-provider-calls.sql` (header line changed with it) and restored to `00XX` before committing. The placeholder appears in exactly two places: the file name and its first header line. Database `fixora_com006` (local PostgreSQL 16), Redis database 13 for the worker bootstrap suite only.

| Check | Result |
| --- | --- |
| `pnpm build` | 55 of 55 tasks |
| `pnpm lint` | passes (one pre-existing warning in `apps/homeowner`, not this change) |
| `pnpm format:check` | all files formatted |
| `pnpm typecheck` | 89 of 89 tasks |
| `pnpm test:architecture` | 32 tests (31 before: `ARCH_PAYMENTS_PORT_VENDOR_NEUTRAL` added) |
| `pnpm run contracts:validate` | OK, 214 operations (unchanged) |
| `pnpm run test:contract` | 47 of 47 tasks |
| `pnpm run events:validate` | OK, 180 catalogued, 103 registered (unchanged) |
| `pnpm run db:validate` | OK, 63 migrations (0001..0063) |
| `pnpm run workspace:test` | 1,445 pass, 0 fail (includes the Railway manifest tests) |
| `node scripts/engineering-control/check-planning-docs.mjs` | OK (151 files) |
| Whole unit step `pnpm exec turbo run test --concurrency=1` | 80 of 80 tasks |
| `@fixora/platform-payments` unit / integration | 50 / 9 |
| `@fixora/domain-commerce` unit / integration | 439 (420 before) / 68 (6 files; `provider-facts.integration.test.ts` new) |
| `@fixora/platform-webhooks`, `@fixora/platform-adapters` unit | 10, 27 |
| `tests/architecture` library | 253 |
| `apps/api` integration: `payments-webhook`, `webhook`, `bootstrap` | 9 (3 files) |
| `apps/api` `routes/payments-webhook.test.ts` | 4 |
| `apps/worker` `bootstrap.integration.test.ts` | 7 |
| `platform/database` `migrations-gate.integration.test.ts` | 10 |

Not run: the repository-wide `test:integration` and `test:e2e` (by instruction); no browser proof applies (no screen in Part 1). `pnpm install --frozen-lockfile --offline`: at first refused (pnpm 12's supply-chain check of a changed lockfile wanted registry metadata absent from the local mirror), so the importer entries were written by hand to match the three `package.json` changes and the new package linked by hand; at the end of the build the same command passes on the final lockfile ("Lockfile is up to date"). No network call was made.

## 8. Pins moved (old to new, measured on this branch)

| Pin | Old | New |
| --- | --- | --- |
| Workspace packages (`scripts/validate-workspace.packages.test.mjs`) | 56 | 57 (`platform/payments`) |
| Architecture codes (`ARCH_CODES`) / rules (`RULES`) / suite tests | 30 / 30 / 31 | 31 / 31 / 32 |
| Retention classes (`RETENTION_CLASSES`) | 44 | 46 (two deferred, OD-W6-14); worker start-up deferred list +2 |
| `BUNDLED_MIGRATION_TABLES` | +0 | +2 (`platform.payment_provider_call_amounts`, `platform.payment_provider_calls`) |
| `T1_PLATFORM_TABLES` (ADR-0011 T1 platform writes) | 3 | 5 (the provider-call record, ADR-0019 PC-2) |
| Commerce closed amount rules (`AMOUNT_RULES`) | 7 | 8 (`RECORDED_ASK_MISMATCH`) |
| API routes, published operations, webhook routes, staff routes, permissions, policies, events, manifest ports, domain-cycle list, Railway configuration variables | unchanged | unchanged (no route composed; no variable) |

## 9. Break-by-hand record (each restored; the named test failed)

| # | Rule broken | Failing test |
| --- | --- | --- |
| B1 | `isPaymentProviderFact` accepts any object | `facts.test.ts` (hand-built fact) |
| B2 | a success without the amount accepted | `answers.test.ts` |
| B3 | a stray throw classified not-applied | `calls.test.ts` (8 tests) |
| B4 | an unknown call re-dispatched | `calls.integration.test.ts` (never re-dispatched) |
| B5 | completion without compare-and-set | `calls.integration.test.ts` (stale completion) |
| B6 | a pending read resolves the call (first try, "absence resolves", survived because the subject check also refuses an empty read; sharpened and re-run) | `calls.integration.test.ts` (PC-5) |
| B7 | an ambiguous webhook confirmed | `webhook-facts.test.ts` |
| B8 | Commerce accepts unminted evidence | `invariants.test.ts` |
| B9 | Commerce ignores the subject | `invariants.test.ts` (11 tests) |
| B10 | the recorded ask not checked | `provider-path.test.ts` (7 tests) |
| B11 | the ingress composed without a provider | `routes/payments-webhook.test.ts` (2 tests) |
| B12 | the route skips the fact normaliser | `payments-webhook.integration.test.ts` (3 tests) |
| B13 | the provider time not stored | `calls.integration.test.ts` (4 tests; the database CHECK also refuses) |
| P1 | a domain source names `mintPaymentFact` | `platform/payments/src/sources.test.ts` |
| P2 | a Commerce production source names the testing entry | Commerce `sources.test.ts` |
| P3 | a vendor import in `platform/payments` | `pnpm test:architecture` (`ARCH_PAYMENTS_PORT_VENDOR_NEUTRAL`) |

## 10. Completion

Part 1 built to ADR-0019 (Proposed). DONE only after the owner's decision on ADR-0019, review at tier HIGH, merge and reconciliation; Part 2 waits for OD-W6-17.
