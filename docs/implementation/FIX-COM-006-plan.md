# FIX-COM-006 - Implementation Record (Part 1)

**Requirement:** `docs/requirements/wave-6/FIX-COM-006.md` (READY; IN PROGRESS on this branch). Part 1 only: the ports, the provider-call record, the scripted fake and the webhook ingress. Part 2 (the chosen provider's adapter) waits for OD-W6-17. Review tier HIGH (security-relevant: it decides what counts as a provider fact and how money calls are made once).
**Branch:** `req/FIX-COM-006-provider-port`, worktree `/Users/nawaz/projects/fixora-com006`, from `origin/main` at `7a9fdf89` (FIX-COM-003 and FIX-SVC-004 merged). Committed locally; not pushed.
**Decisions that bind (not reopened):** ADR-0018 (money, Accepted); ADR-0010, ADR-0011, ADR-0012 Accepted; founder round 18: OD-W6-09 (test money only), OD-W6-02 / FD-11 (the payee is the contractor company), OD-W6-17 process only (**no provider chosen**: no SDK, key, account, endpoint or network call); lead-adopted OD-W6-21 (a person starts hosted payee onboarding) and OD-W6-25 (every mismatch reaches a person). FIX-COM-003 hand-offs (plan section 8; requirement section "Hand-off from FIX-COM-003").
**ADR owed and drafted:** the requirement's precondition reads "the provider-call ADR (OD-W6-24) is Accepted before Part 1 is planned for build". It was not accepted when Part 1 was built. Part 1 cannot be built correctly without it: the claim-then-complete record, the operation id on every mutating call and the recorded ask are that ADR's content. **`docs/adr/ADR-0019-provider-call-idempotency.md` was drafted with Status: Proposed and this requirement is built to it.** The owner accepted it on 2026-11-25, with PC-5a option B (a person confirms), which is what this branch built.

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
| Migrations | Latest on `main` is `0062`; this branch adds `0067_payment-provider-calls.sql` (validated locally as `0063` at planning; numbered `0065` at merge, `0067` at the resync of 2026-11-25) |
| Claude prompt | None exists for Wave 6 |

## 2. Decisions

| # | Decision | Rejected alternatives |
| --- | --- | --- |
| D-1 | New package `platform/payments` (`@fixora/platform-payments`), Node.js preset (it holds SQL statements run in the caller's transaction, as `@fixora/platform-idempotency` does). Dependencies: `@fixora/money`, `@fixora/platform-adapters`, `@fixora/platform-database` (the `Transaction` type), `@fixora/platform-errors`, `@fixora/platform-webhooks`, `@fixora/shared-types`; no third-party module | Ports inside Commerce (the adapters README puts the port in the platform capability); a browser-safe package (it has statements) |
| D-2 | The two ports with the section 41 names, each method taking a Fixora-shaped input and a `ProviderCallContext`, plus `createPaymentEntry` for flow step 4. Every mutating input carries `operationId` (ADR-0019 PC-1); reads carry none. Amounts are `Money` (ADR-0018). Each port names its `provider` label | A generic `execute()` (refused by the adapters convention); section 41's names changed |
| D-3 | **Payment entry (flow step 4).** `createPaymentEntry` returns a provider-hosted page (`PROVIDER_HOSTED_PAGE`, an `https` address) or provider-hosted fields (`PROVIDER_HOSTED_FIELDS`, an opaque client token), each with the provider's entry reference and an expiry; the homeowner's card is entered only there, and `authorize` takes the provider's opaque payment-method reference. No port type carries a card number, security code, bank account, tax identifier or secret (a scan of the port types holds it). Which of the two kinds a provider offers is the provider ADR's (G-13) | A Fixora card form (PCI scope; Commerce section 18) |
| D-4 | **Answers.** A money call answers `SUCCEEDED`, `DECLINED` or `PENDING` with the provider's reference, amount and own time. The port package validates every answer strictly: `SUCCEEDED` without a reference or an amount, `PENDING` without a reference, an invalid time or anything else is `PROVIDER_INVALID_RESPONSE`, so **an ambiguous answer is unknown** (FIX-COM-003 hand-off). A thrown value that is not one of the four provider failures is treated as `PROVIDER_OUTCOME_UNKNOWN` (ADR-0019 PC-4) | Trusting the adapter's shape; reporting an adapter defect as not applied |
| D-5 | **The provider-call record (ADR-0019 PC-2 to PC-6, PC-8), structural since the review (C5, A5, A6).** Migration `0067_payment-provider-calls.sql`, owner `platform`: `platform.payment_provider_calls` (operation id, operation, provider, request fingerprint, state `IN_FLIGHT`/`SUCCEEDED`/`DECLINED`/`PENDING`/`NOT_APPLIED`/`UNKNOWN`, attempt, lease, failure code, provider reference, **the provider's own time of the answer** `provider_occurred_at`, Fixora's `answered_at`, `settled_by` `ANSWER`/`READ`/`EVENT` with the settling webhook's source and id) and `platform.payment_provider_call_amounts` (`ASKED` and `ANSWERED`, ADR-0018 M-4/M-5 columns); CHECKs that a settled success or a pending answer names the provider's reference and that an `EVENT` settlement names its webhook; an index on `(provider, provider_reference)` for the join. **One exported way to call the provider:** `callPaymentProvider(database, providers, call, context)` claims in a transaction of its own that commits before anything is sent, sends with no transaction open, and completes by compare-and-set in another transaction of its own; the domain applies the returned fact in its own later transaction and reads it back with `readPaymentCall` after a crash (PC-8). The step functions are not exported (a scan holds it). A repeated completion is harmless (the dispatched answer is not consumed). `resolvePaymentCall(database, providers, operationId, context)` settles an unknown money call from a read bound to that operation (the recorded reference, else the operation id) of its own subject and exactly the asked amount; a call that moves no money is `NOT_RESOLVABLE`. Lease 120 s measured with `clock_timestamp()`. A second `ANSWERED` amount that differs fails loudly. Outcomes are values, not new error codes | The record in `commerce` (a platform protocol); completing in the domain's transaction (would widen ADR-0011 T1; review A5); exported step functions a caller could misorder (review C5); new error codes for claim outcomes; an automatic retry of an unknown outcome (PC-5) |
| D-6 | **Provider facts are minted and joined (hand-off; ADR-0019 PC-7; review A1, C1, C2).** `PaymentProviderFact` is a frozen value registered in a module-private `WeakSet`; `isPaymentProviderFact` recognises it. It is created only by the record (`record.ts`), the bound reads (`reads.ts`) and the webhook reader (`webhook-facts.ts`), from: a completed or settled call record; a webhook the API pipeline's `verifyDelivery` registered as verified (`isVerifiedWebhook` of `@fixora/platform-webhooks`); a status read through **registered** ports (`registerPaymentProviders`, which only a composition root calls). A fact names `subject` (`AUTHORIZATION`, `AUTHORIZATION_ADJUSTMENT`, `CAPTURE`, `REFUND`, `DISPUTE`, `PAYOUT_RELEASE`, `PAYOUT_PAID`), `outcome`, `providerReference`, `amount`, `occurredAt` (the provider's time), `origin` and `ask`: for a subject Fixora asked for, the record joined by the operation id the webhook echoes or the provider reference the record holds gives `RECORDED` (operation id and asked amount); no unique join is `UNJOINED` (not applicable); a dispute is `NONE`. A joined verified webhook settles a record left unknown when it declines or confirms exactly the asked amount, in a transaction of the package's own. **A confirmed fact always carries the provider's amount**; from a call its absence is `PROVIDER_INVALID_RESPONSE`, from a webhook it makes the fact `UNKNOWN`. The pure `./facts` entry exports the type and the recogniser only (no SQL, no `node:crypto`) | A shape check only; a fact about an ask that is not joined to it (review A1); any object shaped like a provider minting facts (review C2) |
| D-7 | **Test-only builder.** `testPaymentFact(...)` and the scripted fake live on `@fixora/platform-payments/testing`. That entry is built (every platform `./testing` entry is, so other packages' tests resolve it) and is kept out of every deployable by the house pattern: `@fixora/eslint-config` refuses a `/testing` import outside test code, `ARCH_DEPLOYABLE_TESTING_IMPORT` refuses it under `apps/*/src`, and a new source scan (`platform/payments/src/sources.test.ts`) holds that no production source in `apps/`, `domains/` or `platform/` names `mintPaymentFact`, `testPaymentFact`, the scripted fake or the testing entry, and that only `platform/payments`' own modules mint. **Deviation, stated:** the brief asked for a builder "excluded from builds"; a `*.test-support.ts` file in this package could not be imported by Commerce's tests, so the house `./testing` pattern is used and the scan replaces the build exclusion | A `*.test-support.ts` builder (unreachable from Commerce); a runtime test-runner check (would block the E2E composition's `src/test-support/` later) |
| D-8 | **Commerce accepts only minted, joined, bound facts (review A1, A4, C3, C6).** `ProviderFact` is `{ outcome: 'UNKNOWN' }` or `{ evidence, source }`. `requireFact` (importing `@fixora/platform-payments/facts` only) refuses: anything not minted, evidence about another subject than the move (a raised hold has its own subject, so it is never a first hold), and a source not bound to the evidence (`PROVIDER_RESPONSE` names the answer's operation id, `PROVIDER_EVENT` the provider's event id beside Commerce's row id, `RECONCILIATION` a read), each `COMMERCE_PROVIDER_FACT_REQUIRED`; a Fixora-initiated fact whose ask is not `RECORDED` (`COMMERCE_PROVIDER_OUTCOME_NOT_ESTABLISHED`, `missing: RECORDED_ASK`); and, under ADR-0019 PC-5a option B, a read-resolved fact without the confirming person (`missing: PERSON_CONFIRMATION`). A decline needs no provider reference. `requireRecordedAsk` (`RECORDED_ASK_MISMATCH`) runs before any already-applied answer; `requireFactAmount` then checks the provider's amount. No error code is added | Branding Commerce's own type; a source a caller could pair with any evidence (review C6) |
| D-9 | **Webhook ingress.** `apps/api/src/routes/payments-webhook.ts`: `paymentWebhookRoutes(composition)` gives one `signature` route at `webhookPath('payments', provider)` when a composition (provider label, `WebhookVerifier`, the owning domain's recorder and the database the join uses) is given, and **none when it is not**. Its handler runs inside `receiveOnce`; it reads the event the pipeline's `verifyDelivery` registered with `readPaymentWebhook`, whose join runs in a transaction of the payments package's own, and hands the fact to the recorder in the receipt's transaction (FIX-COM-004). `bootstrap.ts` composes no payments composition in Part 1, so **every delivery under `/webhooks/payments/` is refused `404` before any statement**; `routes/payments-webhook.test.ts` asserts it on the composed routes and lexically on `bootstrap.ts` (review minor). A composition without a recorder or database is refused (`TypeError`) | A no-op handler (the receipt would swallow every event); a configuration variable with no valid value until Part 2 |
| D-10 | **Contract.** The API contract records the operations the deployable composes; Part 1 composes no payments route, so `contracts/api/openapi.yaml` is unchanged. Part 2 adds the provider's webhook operation with its path | Publishing a path whose provider segment does not exist |
| D-11 | **Architecture rule.** New `ARCH_PAYMENTS_PORT_VENDOR_NEUTRAL`: no file of `platform/payments` imports a third-party module (test files may import `vitest`). With `ARCH_DOMAIN_EXTERNAL_IMPORT` (domains) and `ARCH_APP_EXTERNAL_IMPORT` (deployables) this refuses a vendor SDK anywhere a payment flows except a future adapter package; Part 2 governs the chosen SDK by `ARCH_VENDOR_SDK_SINGLE_MODULE` | A list of payment vendor names (it would rank or name candidates before OD-W6-17) |
| D-12 | **Retention.** Two deferred classes, `payment-provider-call` and `payment-provider-call-amount`, owner `@fixora/platform-payments`, blocked by OD-W6-14 (ADR-0019 PC-10). `webhook-receipt-marker` stays deferred (Part 2) | Activating anything (no window is decided) |
| D-13 | **Configuration.** None in Part 1. `PAYMENT_PROVIDER_SECRET` and `PAYMENT_WEBHOOK_SECRET` arrive as `.secret()` fields of the Part 2 adapter's section, sealed by the owner; live-mode refusal in Development and Staging (OD-W6-09) is Part 2's | A selector with only "unselected" |
| D-14 | **Logs, errors, privacy.** The package logs nothing; failures stay the four provider codes with static labels; the record and facts hold ids, states, codes, amounts and times only. Provider references and tokens are CONFIDENTIAL in the migration comments | |
| D-15 | **Specification note.** A dated amendment in `docs/04-domains/07-commerce.md` (sections 13 and 17) records the protocol by reference to ADR-0019 (accepted by the owner on 2026-11-25) | Editing sections 13 and 17 |

## 3. Idempotency, concurrency, audit, observability, security, ops fallback

- **Idempotency:** ADR-0019 (accepted by the owner on 2026-11-25, PC-5a option B): one record per operation id; claim, send and completion in that order, each committing in a transaction of the payments package's own; replays answer from the record; an unknown outcome is settled only by a bound read or a joined verified webhook. The webhook receipt stays `receiveOnce` (once per provider event id). ADR-0011 T1 is unchanged: no domain transaction writes the record (`T1_PLATFORM_TABLES` stays at three).
- **Concurrency:** the claim inserts by the operation id (a concurrent insert waits for the first and sees the conflict), then reads with `FOR UPDATE`; two claims racing on two connections give one `DISPATCH` and one `IN_PROGRESS` (tested); a completion or settlement whose row moved updates nothing and returns the recorded outcome; the join locks the row a webhook may settle.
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
| No webhook route without a provider (fail closed) | `apps/api/src/routes/payments-webhook.test.ts` (the composed routes, a `404` before any statement, and a lexical check of `bootstrap.ts`; the first draft wrongly cited `bootstrap.test.ts`) |
| Review A1, C1: a webhook or read about an ask is joined to it, else not applicable | `calls.integration.test.ts` (join, settlement, payout paid, dispute `NONE`); Commerce `provider-path.test.ts` (`RECORDED_ASK`) |
| Review A4: a read-settled fact needs a person | Commerce `provider-path.test.ts` (`PERSON_CONFIRMATION`) |
| Review C2: only registered ports and verified webhooks produce facts | `calls.test.ts` (the reviewer's probe), `webhook-facts.test.ts`, `platform/webhooks` `webhooks.test.ts`, `sources.test.ts` |
| Review C3: bound reads; the adjustment's own subject | `calls.integration.test.ts` (bound to the operation id; amount and subject), `testing.test.ts`; Commerce `provider-path.test.ts` |
| Review C5: claim, send, complete in order, in the package's own transactions | `calls.integration.test.ts` (orchestrator, race), `sources.test.ts` (steps not exported) |
| Review C6: source bound to evidence | Commerce `provider-path.test.ts`, `invariants.test.ts` |

## 5. Open decisions

- **OD-W6-24 (ADR-0019): decided 2026-11-25 by the owner.** The record is accepted with the build order and PC-5a option B (only after a person confirms), which is what was built.
- **OD-W6-17 criteria 12 to 14 (added by the review):** webhook and answer agree; lookup by Fixora's key; key retention or recent-operations list. Each has its stated fallback.
- **OD-W6-17:** the provider, its payment-entry kind and its idempotency-key behaviour (Part 2).
- **OD-W6-14:** retention of the provider-call record (two deferred classes).
- No new founder decision is raised by Part 1.

## 6. Hand-offs

- **FIX-COM-002:** every provider call through `callPaymentProvider` (never inside its own transaction); apply the returned fact in its own later transaction and read it back with `readPaymentCall` after a crash; map `MISMATCH`, `IN_PROGRESS`, `RECONCILE`, `UNRESOLVED`, `NOT_RESOLVABLE` and any `UNJOINED` fact to its own codes and a reconciliation item; pass the fact as `{ evidence, source }` with the source bound to its origin; a read-settled fact only with the confirming person (PC-5a option B); never retry an unknown call; compose providers only through `registerPaymentProviders` in a composition root.
- **FIX-COM-004:** the Commerce recorder of `paymentWebhookRoutes` writes `provider_events` (with the fact's `occurredAt` as `occurred_at`, and the provider's event id the `PROVIDER_EVENT` source names) and applies the fact (an `UNJOINED` one becomes a reconciliation item); compose the route in `bootstrap.ts` with the provider of Part 2; the `payments` queue jobs (PC-11).
- **FIX-COM-006 Part 2:** the adapter and verifier; the section with `PAYMENT_PROVIDER_SECRET` and `PAYMENT_WEBHOOK_SECRET`; live keys refused in Development and Staging; the adapter's deadline below the 120 s lease; the webhook operation in the contract; `webhook-receipt-marker` activated with the provider's horizon; the vendor SDK governed by `ARCH_VENDOR_SDK_SINGLE_MODULE`.
- **FIX-HO-013:** the payment entry is `createPaymentEntry`'s hosted page or fields; no Fixora page reads card data.

## 7. Validation (real numbers, 2026-11-25, after the final check, on this worktree)

Base after merging `origin/main` at `d54a475a` (FIX-ENG-002 merged: migrations `0063` and `0064`, six more API operations; one conflict in `apps/api/src/routes/index.ts`, both members kept). The migration was therefore validated locally under the uncommitted name `0065_payment-provider-calls.sql` (header line with it) and restored to `00XX`; the placeholder appears only in the file name and its first header line. `pnpm lint` and `pnpm run workspace:test` ran with the `00XX` name; every database step with `0065`. Database `fixora_com006` (local PostgreSQL 16); Redis database 13 for the worker bootstrap suite only. **At merge the lead numbered the migration `0065_payment-provider-calls.sql`; the placeholder name no longer exists. Renumbered `0067_payment-provider-calls.sql` at the resync of 2026-11-25 (main took `0065`, FIX-ENG-004 `0066`; section 10).**

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | consistent ("Already up to date"; its supply-chain check read package metadata from the registry, which the coordinator permitted) |
| `pnpm build` / `pnpm lint` / `pnpm format:check` / `pnpm typecheck` | pass (lint: one warning already on main) |
| `pnpm test:architecture` | 33 tests |
| `pnpm run contracts:validate` | OK, 221 operations (none added here) |
| `pnpm run test:contract` | passes |
| `pnpm run events:validate` | OK, 180 catalogued, 103 registered |
| `pnpm run db:validate` | OK, 65 migrations (0001..0065) |
| `pnpm run workspace:test` | 1,445 pass, 0 fail |
| `node scripts/engineering-control/check-planning-docs.mjs` | OK |
| Whole unit step `pnpm exec turbo run test --concurrency=1` | 81 of 81 tasks |
| `@fixora/platform-payments` unit / integration | 65 / 28 |
| `@fixora/domain-commerce` unit / integration | 445 / 68 |
| `@fixora/platform-webhooks`, `@fixora/platform-adapters` unit | 12, 27 |
| `tests/architecture` library | 257 |
| `apps/api` `routes/payments-webhook.test.ts` + `http/webhook.test.ts` | 17 |
| `apps/api` integration: `payments-webhook` (B1 saturation and the third-review after-commit suite), `webhook`, `bootstrap` | 14 |
| `apps/worker` `bootstrap.integration.test.ts` | 7 |
| `platform/database` `migrations-gate.integration.test.ts` | 10 |

Not run: the repository-wide `test:integration` and `test:e2e` (by instruction). The earlier unexplained `500` of the payments-webhook suite: the second reviewer traced it to the suite's own probe table (a stale `dist` or a concurrent run on the same database); the suite now names its probe table per process, and it has not recurred.

## 8. Pins moved (old to new, measured on this branch against `origin/main`)

| Pin | Old | New |
| --- | --- | --- |
| Workspace packages | 56 | 57 (`platform/payments`) |
| Architecture codes / rules / suite tests | 30 / 30 / 31 | 32 / 32 / 33 |
| Retention classes | as on main | +2 (deferred, OD-W6-14); worker start-up deferred list +2 |
| `BUNDLED_MIGRATION_TABLES` | as on main | +2 |
| `T1_PLATFORM_TABLES` | 3 | 3 |
| `@fixora/platform-database` public entry | 30 names | 31 (`isInsideTransaction`) |
| `@fixora/platform-webhooks` public entry | 18 names | 20 |
| Commerce `AMOUNT_RULES` | 7 | 8 |
| `apps/api` devDependencies | as on main | +1 (`@fixora/money`, for the after-commit suite's amounts: `Money` is a branded value no dependency of `apps/api` constructs; lockfile entry confirmed by a frozen install) |
| API routes, operations, webhook routes, staff routes, permissions, policies, events, manifest ports, domain-cycle list, Railway configuration variables | unchanged | unchanged |

## 9. Break-by-hand record (each restored; the named test failed)

Earlier rounds B1 to B13, P1 to P3, R1 to R15, P4, P5, S1 to S16 (all caught). Third review round:

| # | Rule broken | Failing test |
| --- | --- | --- |
| T1 | confirmation only while the call is open (Maj1) | `calls.integration.test.ts` |
| T2 | the re-join copies the held fact's value (Maj1) | `calls.integration.test.ts` |
| T3 | the asked operation not compared (Maj2) | Commerce `provider-path.test.ts` (2 tests) |
| T4 | the capture's holds not checked (Maj2; the first test survived because a later check also throws; sharpened with a foreign hold of another amount and re-run) | Commerce `provider-path.test.ts` |
| T5 | the re-settle not idempotent (Maj3) | `calls.integration.test.ts` (3 tests) |
| T6 | hooks not run on commit (Maj3) | `payments-webhook.integration.test.ts` (3 tests) |
| T8, T8b | a duplicate, or a rollback, runs the hooks: **survived**. The route registers its hook only after the recorder has succeeded, and a duplicate runs no handler, so the pipeline's own guard is a second layer no test can isolate without forcing a commit failure; the property itself is held by the throwing-recorder and redelivery tests | (none: recorded) |
| T9 | an unknown answer reported as a conflict (minor 2) | `calls.integration.test.ts` |
| T10 | already-frozen objects not walked (minor 3) | `platform/webhooks` `webhooks.test.ts` |
| T11 | a programming error retried (minor 4) | `calls.test.ts` |
| T12 | an unresolved relative `*.test-support` import not refused by its text: **survived**, because the resolved-path check already covers a relative import whose file is missing (the scanner still gives it a relative target); the text check is a second layer | (none: recorded) |
| T13 | only `@fixora` testing entries refused (minor 6) | `domain-testing-import.test.ts` |
| T14 | a decline erases a recorded reference (minor 7) | `calls.integration.test.ts` |
| T15 | `isInsideTransaction` never true (minor 5) | `calls.integration.test.ts` (2 tests) |

Final check round:

| # | Rule broken | Failing test |
| --- | --- | --- |
| F1 | a webhook naming the operation id during the call needs a person | `calls.integration.test.ts` (3 tests) |
| F2 | an in-flight call not settled by the early event | `calls.integration.test.ts` (3 tests) |
| F3 | the answer after an early event never compared | `calls.integration.test.ts` (2 tests) |
| F4 | an already-unknown call settled without a person | `calls.integration.test.ts` (3 tests) |
| F5 | `replayed` always false after a retried completion | `calls.test.ts` |
| F6 | the shutdown does not drain the after-commit steps | `http/webhook.test.ts` |

## 10. Completion

Part 1 built to ADR-0019 (drafted as Proposed, revised twice; accepted by the owner on 2026-11-25 with PC-5a option B). DONE only after review at tier HIGH, merge and reconciliation; Part 2 waits for OD-W6-17.

### Resync with main (2026-11-25)

A stacked merge: the branch merged `req/FIX-ENG-004-engagement-events` (`origin/main` at `b8d36cdf` plus FIX-ENG-004, pull request #436), so it merges right after FIX-ENG-004. What moved:

- **Migration renumbered `0065` to `0067`** (`0067_payment-provider-calls.sql`): `main` holds `0065_service-scope-price.sql` (FIX-SVC-006) and FIX-ENG-004 takes `0066`. Changed: the file name, its first header line, the `BUNDLED_MIGRATION_TABLES` comment in `platform/database/src/testing.ts`, sections 1, 2 (D-5) and 7 of this plan, and the Data Changes note of `docs/requirements/wave-6/FIX-COM-006.md`. The section 7 validation rows stay as measured then.
- **ADR-0019 accepted** by the owner on 2026-11-25 with PC-5a option B (a person confirms), which is what this branch built; `main`'s accepted text differs from the branch's copy only in the status line, the decided note heading the question box and the PC-5a heading (PC-1 to PC-12 unchanged). The ADR file and `docs/adr/README.md` are `main`'s. This lane's documents and comments now say so ("Proposed" and "PC-5a placeholder B" replaced); OD-W6-17 criteria 12 to 14 remain proposed, as the ADR says.
- **Conflicts (three, test and harness lists):** the worker start-up deferred classes and the retention registry contract test (`engagement-aggregate-operation` is active since FIX-ENG-004 D-13 and `engagement-erasure-intent` deferred; the two provider-call classes follow it), and `BUNDLED_MIGRATION_TABLES` (the provider-call tables first, newest migration first). No other pin moved.

Re-run on the merged tree (local PostgreSQL 16 `fixora_resync_com006`, Redis database 5): build 55/55; lint, format, typecheck clean; `test:architecture` 33; `db:validate` 67 migrations (0001..0067); `contracts:validate` 223 operations; `test:contract` passes; `events:validate` 182 types, 111 contracts; planning docs 160 files; `workspace:test` 1447. Unit: `platform/payments` 65, Commerce 445, `platform/webhooks` 12, `platform/adapters` 27, architecture library 224, `apps/worker` 95, `apps/api` 1040, `platform/database` 403, `platform/retention` 61 (contract 4), Engagement 225. Integration: `platform/payments` 28, Commerce 6 files 68, `apps/api` `payments-webhook`, `webhook`, `bootstrap` 3 files 14, and every file 78 files, 746 passed, 1 todo, `apps/worker` 14 files 75, `platform/retention` 11, `platform/database` 6 files 57. Not run: repository-wide `test:integration` and `test:e2e`, PostgreSQL 18, the break-by-hand rows.

## 11. Review record (tier HIGH, one independent reviewer, 2026-11-25)

ADR edits (all made in `docs/adr/ADR-0019-provider-call-idempotency.md`):

| # | Finding | Resolution |
| --- | --- | --- |
| A1 | The recorded ask was claimed for facts it did not reach (webhooks, reads) | PC-7 (lead ruling): every fact about an object Fixora asked for is joined inside the port to its call record (operation id, else the recorded provider reference) and carries the ask; an unjoined fact is not applicable and becomes a reconciliation item; a dispute has no ask. Same wording in the Commerce amendment and D-6, D-8 |
| A2 | PC-9 asserted provider behaviour | Now a requirement on the adapter and OD-W6-17 criterion 12, with the fallback (a difference reaches a person); criterion added to the register |
| A3 | Reads were not bound to the operation | PC-5: a read settles only when bound (operation id or recorded reference); lookup by Fixora's key is criterion 13, without which every lost answer goes to a person; the raise has its own subject |
| A4 | PC-5 vs OD-W6-25 | PC-5a: an explicit owner choice (A automatic, B a person confirms), recommendation B; built: B |
| A5 | ADR-0011 T1 was widened | Withdrawn: the record commits only in the payments package's own transactions; the domain applies the fact later through PC-8; ADR-0011 unchanged; `T1_PLATFORM_TABLES` back to 3 |
| A6 | Completion must commit whatever the domain decides | PC-4 says so; the dispatched answer is no longer consumed, a repeated completion is harmless |
| A7 | PC-12 claimed every external effect | Limited to payment-provider calls; a later ADR may adopt it |
| Minors | PC-6 basis, clock and gap; the person's wait after "nothing found"; webhook settlement; strict `PROVIDER_UNAVAILABLE`; non-money operations; Consequences by part; the owner question box | All written into PC-3 to PC-6 and Consequences; the question box heads the record; OD-W6-17 criterion 14 added |

Code:

| # | Finding | Resolution |
| --- | --- | --- |
| C1 | No join | `joinAsk` in `reads.ts`; index `(provider, provider_reference)`; facts carry `ask`; Commerce requires `RECORDED` for Fixora-initiated subjects |
| C2 | Facts mintable through any provider-shaped object | `registerPaymentProviders` (composition roots only, scan); every call and read requires it; `verifyDelivery`/`isVerifiedWebhook` in `@fixora/platform-webhooks`, used by the pipeline, required by `readPaymentWebhook`; scans over every caller; the reviewer's probe is a test |
| C3 | Unbound reads; the raise shared a subject | Reads keep the bound query; a different amount is `UNRESOLVED`; `AUTHORIZATION_ADJUSTMENT` |
| C4/A6 | The answer was consumed before commit | Fixed (see A6) |
| C5 | Steps could be misordered | `callPaymentProvider` runs claim, send, complete in its own transactions; the steps are not exported (scan) |
| C6 | Source not bound to evidence | `PROVIDER_RESPONSE` names the operation id, `PROVIDER_EVENT` the provider's event id; a decline needs no reference |
| C7/A5 | T1 widened | Reverted |
| Minors | race test; `clock_timestamp()`; reference and event CHECKs and the reference index (the `ASKED` row cannot be a CHECK across tables: stated in the migration and asserted in the suite); loud `ANSWERED` conflict; ask before already-applied; `canonical()` skips undefined; any validation error is `PROVIDER_INVALID_RESPONSE`; the bootstrap assertion (the plan's earlier `bootstrap.test.ts` citation corrected); the Data Changes deviation (dated note in the requirement; D-5); the `./facts` entry | All done |

Deviation kept: `docs/requirements/wave-6/FIX-COM-006.md` "Data Changes: None in Part 1" is contradicted by the migration this record needs; recorded there as a dated note.

### Second review (tier HIGH, 2026-11-25)

ADR-0019:

| # | Finding | Resolution |
| --- | --- | --- |
| M1 | PC-5a covered reads only | PC-5a now covers every way a lost answer is settled (a bound read and a matched verified webhook); A says it amends OD-W6-25; B recommended and built for both; why the ordinary pending-then-final webhook is not a correction |
| M2 | Criteria 12 to 14 added to a founder list | Marked in the register "proposed with ADR-0019, pending the founder"; the question box lists them, PC-5a, the build order and the Data Changes deviation |
| M3 | A webhook ahead of the completion | RULING applied as "otherwise": the held state is stated in PC-7; the port builds the re-join (`rejoinPaymentFact`); the holding and its sweep go to FIX-COM-004 (dated acceptance item) with the expected noise; the held state cannot live in the port without writing in Commerce's transaction (T1) or after it with a gap Commerce's record already covers. PC-5 states that without criterion 13 no webhook can settle an unknown row |
| M4 | The PC-4 to PC-8 gap had no owner | PC-4: Commerce records its intent under the operation id before calling; `ReconcilePayments` finds an answered call with no Commerce transition; acceptance items in FIX-COM-002 and FIX-COM-004 |
| Minors | dashboard refunds; criterion 14's fallback in "starting again"; PENDING; PC-9's fallback; PC-8 replays; the glossary | All written; a "Words used" section glosses T1, invariant 6, Constitution section 10.6, fingerprint and lease before first use |

Code:

| # | Finding | Resolution |
| --- | --- | --- |
| B1 | A second pool connection inside the receipt | The join is a plain read on the receipt's transaction (`readPaymentWebhook(tx, ...)`); the settlement of a lost answer is `settleCallFromWebhook(database, delivery)`, registered as an after-commit step of the webhook route (the pipeline gained after-commit hooks for webhook routes, as idempotent routes have); the saturation test sends 8 deliveries with 2 connections |
| Maj1 | Self-asserted confirmation | `requireFact` takes the operation's `confirmer` argument and checks it with `requireOperator` (payment moves) or `requirePerson` (payout moves, which carry no payer); the source no longer carries a confirmer; the transition record carries the operator; tests for a job, the payer, an operator, and a source naming its own confirmer |
| Maj2 | The ask was not bound to Commerce's operation | Every confirmation takes `askedUnder` (the operation id Commerce recorded in `commerce.aggregate_operations`; no migration needed) and `requireRecordedAsk` compares it as well as the amount; the port refuses a reference-only join for a raise and a capture |
| Maj3 | The lint exemption let production import test support | `ARCH_DOMAIN_TESTING_IMPORT` with fixtures, README row and pins; the eslint comment corrected |
| m1 | `callPaymentProvider` inside a transaction | `isInsideTransaction()` in `@fixora/platform-database` (an `AsyncLocalStorage` mark on each `Database.transaction` scope; changes nothing else); `callPaymentProvider` refuses; FIX-COM-002 acceptance item for its own scan |
| m2 | No in-process retry | `COMPLETION_ATTEMPTS = 3` (named engineering constant) |
| m3 | A lost conflict on a missed compare-and-set | The answer is compared with a read- or event-settled row; a difference is `conflict: true`; PC-9's fallback says so |
| m4 | Context validated late | Validated before claiming |
| m5 | Stale wording | Fixed in the package entry, its description, the migration header and the old A4 comments |
| m6 | Mutable payload; repeat reads; scan limits | `verifyDelivery` deep-freezes the payload; a verified event is read once; the scan headers state their lexical limits |
| 500 | The unexplained failure | Reviewer's conclusion recorded (section 7); the suite names its probe per process |

### Third review (tier HIGH, focused, 2026-11-25)

| # | Finding | Resolution |
| --- | --- | --- |
| Maj1 | A later webhook skipped the person | `needsConfirmationFor(row)`: open, or settled by a read or a webhook; used by `readPaymentWebhook` and recomputed by `rejoinPaymentFact` from the row it joins; tests: after a read, a second webhook, a re-joined held fact |
| Maj2 | The asked-operation check was skippable | The comparison moved into `requireFact` for every confirmation and decline about an ask, before any already-applied answer; `failAuthorization` and `failPayoutRelease` take `askedUnder`; `confirmCapture` checks its holds with `assertOwnRows`; tests with `authorizations: []`, both declines and an already-failed payout |
| Maj3 | A lost after-commit settlement | `settleFromRecordedEvent(database, fact)` is idempotent and redoable by a sweep; the pipeline runs webhook hooks when the receipt commits, independent of the request deadline (contained change); FIX-COM-004 acceptance items (re-settle from recorded events; never offer a new operation while a Commerce transition exists); ADR PC-5 and PC-7 sentences |
| Maj4 | Who may confirm | Acceptance items in FIX-COM-002 and FIX-COM-005 (staff, recent step-up, not the payer, not a member of the payee organization; `confirmedByUserId` persisted); the domain cannot know payee membership without a new cross-domain read, so it stays with the hand-off; ADR PC-5a option B sentence |
| minor 1 | Tests of the settlement under load and failure | API suite: 8 lost answers settled by 8 deliveries on 2 connections; a throwing recorder runs no hook; a redelivery runs no hook; a throwing hook is logged and the delivery is accepted |
| minor 2 | Unknown answer reported as conflict | Guarded, with a test |
| minor 3 | Deep-freeze stopped at frozen objects | Visited set; a test with a frozen payload and a mutable child |
| minor 4 | Retried on any error | Only database failure codes; a test that a programming error is not retried |
| minor 5 | No positive `isInsideTransaction` test | True inside, true in a nested transaction on a second database, false after |
| minor 6 | Narrow rule matching | Re-exports, dynamic imports, any package's testing entry, an unresolved relative import; fixtures and README row |
| minor 7 | A decline could erase a reference | `COALESCE($3, provider_reference)`, with a test |
| Note | Held captures and raises without an echoed id | Recorded in FIX-COM-004 and ADR-0019 PC-7: they always become reconciliation items |
| Registry | A `pnpm exec` supply-chain check read registry metadata | Stopped and reported; the coordinator permitted that check for this lane; the `@fixora/money` devDependency kept with a lockfile entry confirmed by `pnpm install --frozen-lockfile` |

### Final check (tier HIGH, 2026-11-25)

| # | Finding | Resolution |
| --- | --- | --- |
| Major | A webhook during the call left the record to go unknown after Commerce applied it | RULING applied: a verified webhook joined by the operation id while the call is in flight (lease lapsed or not) and agreeing with the ask, or declining, needs no person and settles the record as `EARLY_EVENT` (new value of `settled_by`, in the migration's CHECKs); the call's own answer then misses the compare-and-set and is compared (`conflict` on a difference, including decline then success); an already-`UNKNOWN` call keeps the lost-answer rule (`EVENT`, a person confirms); a reference-only join to an in-flight call is as before. `needsConfirmationFor(row, joinedByOperationId)` states the rule; facts carry `ask.joinedBy`. Four tests |
| ADR | One sentence in PC-5a "Not a correction" | Added; nothing else changed |
| m2 | `askedUnder` optional in the type | Required (`askedUnder: unknown`); disputes pass it as `undefined` explicitly |
| m3 | Where a refund's `askedUnder` comes from | FIX-COM-002 dated acceptance item |
| m4 | A retried completion's answer | `replayed: true` when the update missed (a retry after a commit that landed, or a row settled meanwhile); documented on the result type; unit test |
| m5 | Lost hooks on shutdown | `RequestListener.drainAfterCommit(graceMs)`; `ApiServer.close` waits for running steps within the grace; two unit tests; the sweep as a hard dependency before Part 2 switches on the webhook address: dated items in FIX-COM-006.md and FIX-COM-004.md |
| m1 | Decline then success | Covered by the Major; FIX-COM-002 item: the refused confirmation becomes a reconciliation item |
| STATEMENT_FAILED | Deterministic, retried | Dropped from the completion's retry set |

---

# Part 2 - Phase 1 Plan: the Stripe Connect adapter (2026-12-01)

**Status of this part:** **built on a local branch, not merged** (2026-12-02; section P2-7 is the implementation record). **ADR-0021** (`docs/adr/ADR-0021-stripe-connect-payments-adapter.md`) was Accepted by the owner on 2026-12-01 (decision card, 20:36 UTC: direct charges with an application fee). Every manifest keeps `PAYMENT_PROVIDER=unselected`, so nothing is switched on; the owner steps of P2-5 and the hand-offs of P2-6 remain, so FIX-COM-006 stays IN PROGRESS. The vendor confirmations and the merchant-of-record and negative-balance questions are open before live money.
**Branch:** `local/com006-p2`, worktree `/home/claude/wt-com006`, from `origin/main` at `da6d5b44` (planned on `local/com006p2`). Committed locally; not pushed.
**Review tier:** HIGH (operating model section 13.3: money and an external provider). Full plan file, independent reviewer, fix rounds, each new rule broken by hand once.
**Decisions that bind (not reopened):**
- OD-W6-17, decided 2026-12-01 by the owner: Stripe Connect (`docs/01-business/founder-decisions/owner-decision-2026-12-01-payment-provider-and-platform-fee.md`).
- OD-W6-05: 15% of the job, deducted from the contractor's share; the contractor absorbs the card fee. It is the value of the first `commerce.platform-fee` version, and no version is activated in code.
- FD-11 / OD-W6-02 B; OD-W6-03; OD-W6-07 A; OD-W6-09; OD-W6-13 placeholder; OD-W6-18 A; OD-W6-21 A; OD-W6-25 A.
- ADR-0018; ADR-0019 with PC-4 `beforeSend` (amended 2026-12-01) and PC-7 `restoreRecordedWebhookFact` (amended 2026-12-01, founder round 34).

## P2-1. Preconditions (the requirement's, and what holds today)

| Precondition | State on 2026-12-01 |
| --- | --- |
| A provider is chosen from the evidence table (OD-W6-17) | **Met**: Stripe Connect, owner, 2026-12-01 |
| Its ADR is Accepted | **Met**: ADR-0021 Accepted by the owner on 2026-12-01 (direct charges with an application fee) |
| Test keys added as environment secrets, never in the repository | **Not met**: owner action P2-O2 |
| Vendor confirmations (US data storage, in-term deletion under the DPA, incremental authorization) | **Not met**: owner action P2-O4; before live money |
| Merchant of record and negative connected-account balance liability, with Stripe and counsel | **Not met**: owner action P2-O4; before live money |
| A test-mode account exists, at the owner's cue | **Not met**: owner action P2-O1 |
| FIX-COM-004's reconciliation sweep is DONE before the webhook address is switched on (final check m5) | FIX-COM-004 Part 3 built (`ReconcileProviderFacts`); DONE only on merge |
| G-COM-002-8 (payout facts after release) before any payout provider is composed | Open: the payout half is composed only once Commerce applies later payout facts |
| G-COM-002-5 (a lasting adapter fault looks like an unclear call) owed before a provider is connected | Open: P2-D13 |

## P2-2. Decisions

| # | Decision | Rejected alternatives |
| --- | --- | --- |
| P2-D1 | **Package.** `platform/payments-stripe` (`@fixora/platform-payments-stripe`), Node.js preset, depends on `@fixora/platform-payments`, `@fixora/platform-adapters`, `@fixora/platform-webhooks`, `@fixora/platform-config`, `@fixora/money`, and `stripe` at an exact version. It follows the house pattern of `platform/auth-stytch` (ADR-0021 SC-1) | The adapter inside `platform/payments` (breaks `ARCH_PAYMENTS_PORT_VENDOR_NEUTRAL`); a hand-written HTTP client with no SDK (more code to review, and the SDK is allowed behind an adapter) |
| P2-D2 | **Charge model: direct charges with an application fee**, ADR-0021 SC-2 option A, **accepted by the owner on 2026-12-01** | Destination charges (Stripe's fee lands on the platform, so OD-W6-05 needs an estimate); separate charges and transfers (no application fee; payouts batch transfers) |
| P2-D3 | **Port changes (ADR-0021 SC-3).** Made in `@fixora/platform-payments` with the fake and the shared port suite in the same commit: `payeeReference` on the customer reference; `platformFee` on the capture; `processingFee` in the capture's answer; `platformFeeReturned` in the refund's answer (every refund returns the platform fee in proportion, OD-W6-06 in part, decided 2026-12-01; the adapter sets `refund_application_fee`); the dispute stage and disputed charge reference in the normalised payload; the payee's account on a status read by operation id. Commerce's call sites change in the same pull request only as far as compiling needs: they pass the existing fee policy result and record the fee the provider returned on a refund. As first planned, a refund was refused until OD-W6-06 named the fee's treatment; the owner decided it on 2026-12-01 (returned in proportion), so that refusal is withdrawn. The rest of OD-W6-06 stays open | Extra methods on the adapter outside the port (business code would need the adapter); Fixora computing the returned fee itself (Stripe returns it in proportion and reports the amount) |
| P2-D4 | **Idempotency key** `fixora.v1.<operation>.<operationId>` on every mutating call, and `metadata.fixora_operation_id` on every created object (SC-4). No SDK retries (`maxNetworkRetries: 0`) | The bare operation id as key (the verifier could not tell an authorization from a raise without a database read); SDK retries (attempts invisible to ADR-0019's record) |
| P2-D5 | **The adapter's request timeout** is an engineering constant below ADR-0019's 120-second lease, with a margin for the time between the claim and the send. A unit test holds `timeout + margin < lease` against the constant exported by `@fixora/platform-payments` (PC-6) | The SDK default (80 s, too close to the lease once the claim is counted) |
| P2-D6 | **Verifier** in Fixora code with `hmacSha256` and `signaturesEqual` of `@fixora/platform-webhooks` (SC-5), not the SDK's `constructEvent`. Tolerance 300 s. Several `v1` values are accepted. Live-mode events are refused. Only the event types of SC-6 are normalised; anything else is `WEBHOOK_PAYLOAD_INVALID` | The SDK helper (the Constitution names `signaturesEqual`); accepting unmapped types as no-ops (the receipt would swallow them unseen) |
| P2-D7 | **Event mapping** exactly as ADR-0021 SC-6. The subject of `payment_intent.amount_capturable_updated` comes from the echoed key's operation. Composite references `acct_…/<object id>` in answers and webhooks alike (criterion 12, PC-9) | Mapping by event type alone (a raise would read as a first hold) |
| P2-D8 | **Failure mapping** exactly as ADR-0021 SC-8. Each row is one recorded-fixture test | Reading Stripe's message text |
| P2-D9 | **Configuration section `payments`**: `PAYMENT_PROVIDER` (`unselected` default, `stripe`), `PAYMENT_PROVIDER_SECRET` and `PAYMENT_WEBHOOK_SECRET` (`.secret()`, optional, required together when `stripe`), and the publishable key. A live prefix is refused when the environment is Development or Staging. OD-W6-09 keeps every environment test-only until Wave 11. The manifests declare the names only | A key per Stripe product; values in a manifest |
| P2-D10 | **Composition.** `apps/api` composes the verifier and the route only when `PAYMENT_PROVIDER=stripe` and the P2-1 preconditions hold. The worker composes the ports through `registerPaymentProviders`. With `unselected`, every deployable composes nothing (today's behaviour). The payout provider is composed separately and stays uncomposed until G-COM-002-8 is closed | One switch for payments and payouts (it would compose payouts before G-COM-002-8) |
| P2-D11 | **Contract.** `contracts/api/openapi.yaml` gains `POST /webhooks/payments/stripe` with `auth: signature`, as Part 1 D-10 handed off. It is generated, never edited by hand (section 13.4) | Leaving the path out (the API contract test holds every composed route to the contract) |
| P2-D12 | **Retention.** `webhook-receipt-marker` moves from deferred to active at 30 days, citing the evidence table (Stripe: three days of automatic retries; Dashboard resend 15 days), with the operating rule that the 30-day command-line resend is not used (SC-9). The change goes through the registry contract test | 30 days with no rule (the command-line horizon is not shorter, so FD-14's condition fails); a longer window with no FD-14 basis |
| P2-D13 | **G-COM-002-5.** A counter of the warning `a bound status read did not settle the call`, by error code, so a lasting `PROVIDER_REJECTED` (a revoked key) is told apart from an unclear call before any environment composes the provider | Leaving it for later (the item says it is owed before a provider is connected) |
| P2-D14 | **Disputes (OD-W6-13).** The adapter has no dispute-writing call. A source scan refuses the SDK's dispute update and close methods in the package | A port method kept unused |
| P2-D15 | **Raised, not decided here:** (a) a hold that lapses before capture (`payment_intent.canceled`, 7 days card-not-present) has no subject or rule. It is a new lead item, G-COM-006-1, for the register, with Commerce. (b) An `authorize` answered `requires_action` maps to `DECLINED` with its reason; FIX-HO-013 confirms that the payment entry runs the bank's check with the homeowner first | Inventing a hold-expiry rule here |

## P2-3. Test strategy

1. **Contract tests of the mapping, without network (unit, always in CI).**
   - The adapter takes an injected transport, the SDK's HTTP client interface.
   - Tests replay **recorded fixtures**: request expected, response given. The fixtures are JSON files of test-mode responses with every id synthetic and no personal data. They are first written from Stripe's published object shapes, then refreshed from the sandbox run (P2-O1) with a script that strips ids and checks for live prefixes.
   - Every port method is asserted for its HTTP method, path, `Stripe-Account` header, `Idempotency-Key`, metadata, and mapped answer.
   - Every row of the SC-8 failure table is a fixture.
   - Every mapped event of SC-6 is a signed fixture through the real verifier and `readPaymentWebhook`.
   - The shared port suite (Part 1's) runs over the adapter on fixtures and over the fake, so both pass one suite (acceptance).
2. **Verifier tests:** a good signature; a bad signature; a missing header; a header with no `v1`; two `v1` values with one good; a timestamp 301 s stale and 301 s ahead; a live-mode event; an unmapped type.
3. **Configuration tests:** a live key refused in Development and Staging; `unselected` composes nothing; `stripe` without both secrets refuses the start; no secret in any error text.
4. **Architecture and source scans:**
   - the SDK is imported only by `platform/payments-stripe`;
   - no dispute-writing call exists;
   - the adapter's timeout is held below the lease;
   - nothing outside the adapter names a Stripe type.
5. **Sandbox smoke run (manual, gated, never in the required gate).**
   - `pnpm --filter @fixora/platform-payments-stripe smoke` reads `STRIPE_SMOKE_SECRET_KEY` and `STRIPE_SMOKE_WEBHOOK_SECRET` from the environment. Both are **absent by default**.
   - When they are absent, it prints `SKIPPED: no Stripe test-mode credentials (set STRIPE_SMOKE_SECRET_KEY and STRIPE_SMOKE_WEBHOOK_SECRET)` and reports the run as skipped, never as passed.
   - With `--require-credentials`, the form the owner-cued run uses, absence is a failure, so a requested run cannot skip silently.
   - With credentials, it refuses any live prefix, then runs one journey end to end in test mode:
     - a test connected account;
     - an onboarding link;
     - a customer;
     - an authorization with a test card;
     - a raise, if incremental authorization is enabled (otherwise its refusal is recorded);
     - a partial capture with the application fee;
     - a refund;
     - a payout on a manual schedule;
     - a read by operation id after the search delay.
   - It writes a redacted run record (types, statuses, timings, no ids) for the completion evidence, and is the source of the "(verify)" items of ADR-0021.
6. **Break-by-hand (tier HIGH):**
   - the key prefix;
   - `signaturesEqual` replaced by `===`;
   - the tolerance check removed;
   - the subject from the key's operation;
   - the live-prefix refusal;
   - the proportional fee return (`refund_application_fee` dropped from a refund);
   - the timeout-below-lease test.

   Each is broken once, and the named test must fail.

## P2-4. CI implications

- **The required gate is unchanged.** The new package's unit and contract tests join `test` through turbo (affected runs pick them up). They need no network and no secret.
- **No integration suite needs Stripe.** The existing API webhook integration suite runs with signed fixtures through the real pipeline and database.
- **The smoke run is not a CI job.** No repository or environment secret is read by any workflow. Adding a workflow that reads Stripe secrets would be a CI-controls change (tier HIGH) and an owner decision; it is not proposed.
- **The lockfile gains `stripe`.** The supply-chain check of Part 1's registry note applies, and the coordinator permits the registry read for this lane.
- **Contract and count pins regenerate** after merging `main` (section 13.4): the OpenAPI path, the configuration manifest, the retention registry and the architecture rule list.

## P2-5. Owner actions (not engineering's; listed so nothing waits unseen)

| # | Action | Needed before |
| --- | --- | --- |
| P2-O1 | **Create a Stripe test-mode account** (or sandbox) for Fixora's platform, with Connect enabled, at engineering's cue | The sandbox smoke run; any environment composing the provider |
| P2-O2 | **Add the test keys as environment secrets, never in the repository:** `PAYMENT_PROVIDER_SECRET` (a test key: `sk_test_` or a restricted `rk_test_`; both are accepted, `*_live_` is refused everywhere), `PAYMENT_WEBHOOK_SECRET` (the endpoint's `whsec_…`) and `PAYMENT_PUBLISHABLE_KEY` (`pk_test_`, the same mode as the secret), sealed per environment. Services: **fixora-api** all three; **fixora-worker** `PAYMENT_PROVIDER_SECRET` (it reads only that; the publishable key set there is sealed too and unused). `PAYMENT_PROVIDER` is a manifest value, `unselected` until a reviewed change sets `stripe`. **State on 2026-12-02:** the owner set `PAYMENT_PROVIDER_SECRET` (`sk_test_`) and `PAYMENT_PUBLISHABLE_KEY` on both services in Development and Staging; `PAYMENT_WEBHOOK_SECRET` is not set and `PAYMENT_PROVIDER` is unset (its default, `unselected`): that state boots and composes nothing (tested). **Order of switch-on:** (1) this branch deploys with `unselected`; (2) the owner creates the Stripe endpoint for connected-account events at `https://<api host>/webhooks/payments/stripe`, API version `2026-11-18.endive` (amended 2026-12-02: Stripe's form offers the account's current version and not `2026-10-28.endive`; the verifier accepts exactly `STRIPE_WEBHOOK_API_VERSION`, the requests stay on the SDK's `2026-10-28.endive`; earlier text, superseded: "API version `2026-10-28.endive`"), the SC-6 event types, and seals its `whsec_` as `PAYMENT_WEBHOOK_SECRET` on fixora-api; (3) a reviewed manifest change sets `PAYMENT_PROVIDER=stripe` on both services. **Decided here (fail closed):** with `stripe` and no `PAYMENT_WEBHOOK_SECRET`, fixora-api refuses to start with a configuration error naming `PAYMENT_WEBHOOK_SECRET`, never a value; nothing is half-composed (no provider without its webhook route). For the local smoke run, the two `STRIPE_SMOKE_*` variables in the owner's own shell only. **Before the change that sets Staging to `stripe`** (added 2026-12-31): a person has checked in Stripe's settings that a company can neither change its payout schedule nor pay itself out (P2-O4), and that change says when it was checked | Composition in that environment; the smoke run |
| P2-O3 | ~~Accept ADR-0021~~ **Done 2026-12-01** (decision card: direct charges with an application fee) | - |
| P2-O4 | **Obtain written vendor confirmations from Stripe:** US data storage; deletion of specific records during the term under the DPA; incremental authorization on the pricing Fixora will have; and, with counsel, whether direct charges make the contractor company the merchant of record, and who carries a negative connected-account balance. **Added 2026-12-29:** choose the account settings (Stripe refuses the one where Fixora carries losses; proposal in ADR-0021, amendment of that date), and make sure on Stripe's dashboard that a company cannot change its payout schedule or pay itself out (Fixora sets the manual schedule itself). **2026-12-31:** the settings are taken for Staging and test money only (ADR-0021, amendment of that date); for real money still open. The check on Stripe's dashboard is owed before a provider is selected on Staging | Live money (not the test-mode build); the settings before onboarding is switched on |
| P2-O5 | Enter, approve and activate the `commerce.platform-fee` version (`feeRateBps: 1500`) in each environment where capture is exercised | A capture in that environment |

## P2-6. Hand-offs and new items

- **Commerce (a separate row or a FIX-COM-002 part):**
  - pass the platform fee on capture;
  - record `processingFee` and create the payout `NOT_ELIGIBLE` (G-COM-002-6);
  - record the platform fee returned on a refund (OD-W6-06 in part: returned in proportion);
  - pass the payee's account to reads;
  - consume the dispute stage (G-COM-004-7);
  - add an onboarding command and read the payee status at evaluation (G-COM-002-7).
- **FIX-HO-013:** Stripe's hosted fields (Payment Element) or a hosted page, with the publishable key. The browser SDK is governed by `ARCH_VENDOR_SDK_SINGLE_MODULE`.
- **Lead items registered 2026-12-01:** G-COM-006-1, a hold that lapses before capture (P2-D15 a), with its fail-closed placeholder; G-COM-006-2, the 30-day marker window with the command-line resend not used (P2-D12), adopted under the owner's standing rule.
- **FIX-COM-006 stays IN PROGRESS.** Part 2 completes the requirement, so its completing pull request sets DONE in its own diff.

## P2-7. Implementation record (2026-12-02, branch `local/com006-p2`, not merged)

### What was built

| Piece | Where | Decision |
| --- | --- | --- |
| The adapter package, `stripe@23.1.0` pinned in the catalog, API version `2026-10-28.endive` | `platform/payments-stripe` (`adapter.ts`, `transport.ts`, `references.ts`, `amounts.ts`, `compose.ts`) | P2-D1, P2-D2, P2-D4, P2-D5, P2-D7, P2-D8, P2-D14 |
| The one module that imports the SDK (`transport.ts`): no SDK retries, no telemetry header, 30 s request timeout (2 requests + 30 s margin held below the 120 s lease by a test), a fetch failure before any byte was written is `PROVIDER_UNAVAILABLE`, anything later `PROVIDER_OUTCOME_UNKNOWN` | `platform/payments-stripe/src/transport.ts`; `ARCH_VENDOR_SDK_SINGLE_MODULE` governs `stripe` | P2-D5, P2-D8 |
| The Stripe-Signature verifier (`hmacSha256`, `signaturesEqual`, 300 s tolerance, several `v1`, live mode and other API versions refused, SC-6 types only) | `platform/payments-stripe/src/verifier.ts` | P2-D6, P2-D7 |
| The `payments` section and the live-key refusal (no environment allows a live key, OD-W6-09; `sk_test_` and `rk_test_` both accepted; the publishable key's mode must match) | `platform/payments-stripe/src/config.ts` | P2-D9 |
| Composition behind `PAYMENT_PROVIDER=stripe`: the API registers the ports, exposes the publishable key and composes `/webhooks/payments/stripe` with Commerce's recorder; the worker registers the ports with the server key only. `unselected` composes nothing | `apps/api/src/composition/payments.ts`, `apps/worker/src/composition/payments.ts`, both bootstraps | P2-D10 |
| Railway: the section's source, the `PAYMENT_PROVIDER=stripe` sealing selector, Production's adapter-off rule; Development and Staging carry `PAYMENT_PROVIDER: unselected` and seal the key names (API: all three; worker: the secret and the publishable key); Production none | `scripts/railway/rules.mjs`, `deploy/railway/*.json` | P2-D9 |
| The sandbox smoke run, `pnpm --filter @fixora/platform-payments-stripe smoke` (SKIPPED without `STRIPE_SMOKE_SECRET_KEY` and `STRIPE_SMOKE_WEBHOOK_SECRET`; a failure with `--require-credentials`; live keys refused; a redacted record) | `platform/payments-stripe/src/smoke.ts` | P2-3 item 5 |
| G-COM-002-5: a bound status read that does not settle counts `result: unsettled` with its `error_code` | `domains/commerce/src/application/commands/advance.ts` | P2-D13 |

No migration. No change to `contracts/api/openapi.yaml` (deviation below).

### Deviations from the plan (each fails closed)

- **P2-D3, the port changes, are not made on this branch.** G-COM-002-1 (#613, not on `main`) changes the same port, so the adapter is built on `main`'s port and reads SC-3's inputs as optional extensions, refusing the call **before any send** (`PROVIDER_REJECTED`) while one is absent: `payeeReference` on `createCustomerReference`, `platformFee` on `capture`, `accountReference` on a read by operation id. Its answers already carry `accountReference` (hosted fields) and `processingFee` (capture); `main`'s validators drop them. The refund always sends `refund_application_fee: true`. Consequence: no capture can happen until Commerce passes the fee (and P2-O5 activates a fee version); unclear AUTHORIZATION and REFUND calls read by operation id stay unsettled with `PROVIDER_REJECTED` counted (G-COM-002-5), for a person.
- **P2-D11, the contract.** `contracts/api/openapi.yaml` is unchanged, following FIX-ENG-006 D-16: no deployable composes the route while every manifest holds `unselected`, and the API contract test composes the routes with no provider. The switch-on change that sets `PAYMENT_PROVIDER=stripe` adds `POST /webhooks/payments/stripe` (`receivePaymentWebhook`, `security: []`) and the route pin.
- **P2-D12, the retention class, is not activated.** `webhook-receipt-marker` covers every `webhook:*` marker (email and partner webhooks too), receipts are written with a null `expires_at`, and no Stripe receipt exists while the provider is unselected. Activation at 30 days (G-COM-006-2) is owed by the switch-on change, before any environment sets `stripe`. *Superseded 2026-12-24 by P2-8.*
- **Onboarding and payouts are withheld in code.** `DEPLOYED_PAYEE_ONBOARDING = null` (the connected-account configuration carries the negative-balance and merchant-of-record questions, P2-O4) and `DEPLOYED_PAYOUTS = 'withheld'` (G-COM-002-8): each refuses before any send. *Since 2026-12-29 these values are rows of one table for each environment, `PAYMENT_ENVIRONMENTS`, still off everywhere (ADR-0021 SC-10, amendment). Since 2026-12-31 onboarding is on in the row of Staging, for test money only.*
- **Incremental authorization** is requested `if_available` on every hold; whether Fixora's pricing has it is a vendor confirmation (P2-O4). An unsupported raise is refused by Stripe (`PROVIDER_REJECTED`), never a success. *Superseded 2026-12-29: the sandbox refused the whole hold on an account without it. It is asked for only when `DEPLOYED_HOLD_RAISES` is `enabled` (withheld today); a raise is then refused before any send (ADR-0021, amendment of 2026-12-29 on raises).*
- **G-COM-006-3** (registered; narrowed by the independent review): a refund event whose refund is still pending, and `payout.created` with no Fixora key (Stripe's own payout schedule), are **acknowledged and not applied**: the verifier answers `acknowledgedOnlyPayload(reason)` (`@fixora/platform-payments`), the ingress marks the receipt and answers 202, writes no business record and changes no state, and the API logs the event's type and id after the commit. A 400 on every redelivery would make Stripe retry for about three days and could disable the endpoint, which would also stop capture, refund and dispute events. Everything else the verifier cannot read exactly (an unknown status, a malformed id, a key of another operation, such as an `amount_capturable_updated` echoing a capture) is still `WEBHOOK_PAYLOAD_INVALID`; what stays open is a path for those to reach a person. *Built 2026-12-29: they are answered 2xx and reach a person by their id, type and account (ADR-0021, amendment "an event that cannot be read reaches a person").*
- **A raise writes its operation id on the intent** (`metadata.fixora_adjustment_operation_id`, sent with `increment_authorization`; Stripe applies it only when the raise succeeds). It is a Fixora operation id like SC-4's `fixora_operation_id`, nothing else; an ADR-0021 note records it with the switch-on change.
- **Reads by operation id of a refund or a payout** need the call's claim time (`notBefore`, a Commerce hand-off like `accountReference`): the list is `created[gte]` five minutes before it, and a refund read is also filtered by `payment_intent` or `charge` when the payment is passed. Without the claim time the read is refused before any send (no unbounded scan of the latest 100).
- **Publishable key (lead decision, 2026-12-02):** the API serves it. The owner set `PAYMENT_PUBLISHABLE_KEY` on fixora-api, and homeowner-web has no Stripe variable; the API composition exposes `publishableKey`, and the exact field on the card-entry answer lands with the switch-on change or FIX-HO-013. #613's contract is not changed here.

### Owner steps and owner-state (see P2-5)

P2-O1 (the account), P2-O2 (keys: set on 2026-12-02 except the webhook secret; with `stripe` and no webhook secret the API refuses to start, naming the variable), P2-O4 (vendor confirmations), P2-O5 (activate the fee version). FIX-COM-004 DONE (final check m5) before the webhook address is switched on.

### When G-COM-002-1 (#613) merges

Items 1 to 3 were made on the continuation branch with #613 merged in (2026-12-02); item 4 is a follow-up pull request, so the adapter can merge with every capability still switched off.

1. `createCustomerReference`: `payeeReference` is required by the port; drop `StripeCreateCustomerReferenceInput` and its cast in the tests and the smoke run (the adapter's refusal stays as a defensive check).
2. `createPaymentEntry`: the answer's `accountReference` is then read by the port's validator (no adapter change); the client gets the publishable key from the API (lead decision above), not from the homeowner app's configuration; #613's contract is not changed on this branch.
3. The tests' `as never` casts on those inputs become typed.
4. Then P2-D3's remaining port fields (`platformFee`, `processingFee`, `platformFeeReturned`, the dispute stage, `accountReference` on a status query) land in `@fixora/platform-payments` with the fake and the shared port suite, and the adapter's optional extensions become the port's types.

### P2-D3 part 1: the fee on the capture and the fees in the answers (2026-12-02)

- **Port.** `CaptureInput.platformFee` is required: `Money`, in the amount's currency, from zero to the amount. `claimPaymentCall` refuses any other value (`TypeError`, before any statement), and the fee is part of the call's fingerprint, so a repeated claim must carry the same fee (PC-3). `MoneyCallAnswer` may carry `processingFee` (a capture: the provider's card fee) and `platformFeeReturned` (a refund: the share of the fee the provider returned). The validator reads either only on a `SUCCEEDED` answer, in the amount's currency, from zero to the amount, and otherwise answers `PROVIDER_INVALID_RESPONSE`; absent is `null`.
- **Commerce.** The capture request is built with `applyRate(amount, recordedRate, 'down')`, the rate of the `commerce.platform-fee` version the capture's ask recorded. This is exactly the split recorded after the capture (Commerce section 14), so the provider's application fee and Fixora's ledger cannot disagree. A test pins this: a later version (rate 0) set between the ask and the call does not change the fee sent (1,255 of 12,550 at the recorded 10%).
- **Adapter.** `StripeCaptureInput` is gone. The capture's refusal of a missing or malformed fee stays as a defensive check before any send.
- **Still open.** No capture can happen until the owner activates a fee version (P2-O5). The refund answer carries no `platformFeeReturned` yet, because Stripe reports the returned share on the platform's application fee, not on the refund (a platform-account read, a follow-up). Commerce does not record `processingFee` or the returned fee yet (G-COM-002-6, a schema change). Part 2 covers SC-7's read inputs on a status query (`accountReference`, `notBefore`, the payment reference) and the dispute stage.

### P2-D3 part 2: the read inputs and the dispute stage (2026-12-02)

- **Reads by operation id (SC-7).** `StatusQuery` by operation id may carry `accountReference`, `paymentReference` and `notBefore`. `resolvePaymentCall` takes the caller's recorded scope and adds `notBefore` itself, from the call record's own claim time (`created_at`), so no caller can widen the window. `readBoundStatus` refuses a malformed scope (`TypeError`) before the provider is asked. A read by provider reference carries none of them.
- **Commerce.** `statusReadScopeOf` builds the scope from recorded rows only: the payee's `payee_provider_references` row for the payment's payee and provider, and, for a refund, the captured payment's provider reference. Both read paths pass it: a person's READ (`advance.ts`) and the sweep of unknown calls (`provider-sweep.ts`, read in its own transaction before the provider is read, so the guard `outsideAnyTransaction` still stands next to the call). With no payee row the scope is empty, the Stripe adapter refuses the read before any send, and the call stays with a person (PC-5), as before.
- **Dispute stage (SC-3 item 6).** The port owns `PAYMENT_DISPUTE_STAGES`. `readPaymentWebhook` reads `dispute_stage` and `disputed_reference` on a `DISPUTE` payload into `fact.dispute`; an unknown stage, a disputed reference with no stage, or either field on another subject is `WEBHOOK_PAYLOAD_INVALID`. The fact has no `dispute` property when the provider stated none. The Stripe verifier uses the port's stages.
- **Adapter.** `StripeReadExtensions`, `StripeStatusQuery`, `DISPUTE_STAGES` and `DisputeStage` are gone: the adapter has no type beyond the port's.
- **Still open.** Commerce records the provider event of a dispute as before and does not yet store the stage or the disputed charge (a schema change, with the dispute rules of OD-W6-13). The refund's `platformFeeReturned` read and the recording of both fees (G-COM-002-6) stay as in part 1. **Update 2026-12-02:** the card processing fee is recorded by FIX-COM-002 Part 4 (`docs/implementation/FIX-COM-002-plan.md` P4-D2): the by-reference capture read now carries `processingFee`, read through `readCaptureProcessingFee`.

### Review (tier HIGH, self-review for money correctness, 2026-12-02)

| Check | Finding | Result |
| --- | --- | --- |
| Amounts and fees in minor units | USD only (Stripe's and ADR-0018's minor unit agree); positive safe integers; fee `0 <= fee <= amount`, same currency; no rate in the adapter (a scan) | Holds |
| Idempotency keys (ADR-0019 PC-1, SC-4) | `fixora.v1.<operation>.<operationId>`, computed before any send; a non-uuid id sends nothing; the account link (no money) carries none | Holds |
| No provider call inside a transaction | The adapter makes no statement; Commerce calls it through `callPaymentProvider` and `resolvePaymentCall`, which refuse inside a transaction | Holds |
| Signature before any statement | Route test: an unsigned or wrongly signed delivery is 401 with zero transactions; a signed one reaches the database | Holds |
| No secret in logs or errors | Failures carry static labels only (no cause); config findings name keys; the composition and the errors are inspected for key text in tests | Holds |
| Fixed | An answered object id of the wrong kind became a `TypeError` (read as unclear): now `PROVIDER_INVALID_RESPONSE`. A new connected account carried the organization id in metadata: now the operation id only (SC-4) | Fixed, with tests |
| Independent review (HIGH), round 1 | (1) A read reported the hold's current state as the raise's: a raise read is now `found: false` with no request; an authorization read is `found: false` once a raise wrote its marker or the intent is cancelled (a lapsed hold cannot be told from a decline); only an intent that never held is a provable `DECLINED`. (2) Pending refunds and unasked payouts were 400 on every redelivery: now acknowledged (above). (3) Reads by operation id scanned the latest 100 objects: now narrowed by time and payment. (4) `stripe@23` resends once on a top-level `ECONNRESET`/`EPIPE` even with `maxNetworkRetries: 0`: the transport replaces every after-send failure by a code-less `StripeRequestMaybeSent`, and a test pins one fetch per send. (5) `400 payment_intent_unexpected_state`, `charge_already_captured` and `charge_already_refunded` are `PROVIDER_OUTCOME_UNKNOWN` (an earlier send that acted looks the same), not `PROVIDER_REJECTED` | Fixed, with tests |

Break-by-hand: Production's `PAYMENT_PROVIDER: 'unselected'` rule removed, the manifest test failed (restored).

### Validation (2026-12-02, this worktree)

| Check | Result |
| --- | --- |
| `platform/payments-stripe` unit | 91 passed (5 files; after the review round) |
| `platform/payments` unit | 73 passed |
| `apps/api` payments webhook integration (with the acknowledged-only path) | 14 passed (3 files) |
| `apps/api` unit | 1556 passed (72 files) |
| `apps/worker` unit | 123 passed |
| `domains/commerce` unit; reconcile integration | 564 passed; 12 passed |
| `test:architecture`; architecture rule unit tests | 36 passed; 253 passed |
| `node --test scripts/*.test.mjs`; `scripts/railway/manifest.test.mjs` | 382 passed; 336 passed |
| `db:validate` | OK, 128 migrations, none added |
| `secrets:scan` | OK |
| eslint in every changed package | clean |

## P2-8. The receipt marker's 30 days (2026-12-24, G-COM-006-2; tier HIGH)

**Authority.** G-COM-006-2 (adopted 2026-12-01 by the lead under the owner's standing delegation), ADR-0021 SC-9, FD-14 statement 8, and the evidence table `docs/01-business/founder-decisions/payment-provider-evidence-2026-12.md`, criterion 5: Stripe retries for up to 3 days, the Dashboard resends for 15, the command line for 30. The command-line resend is not used (`docs/runbooks/payment-webhook-resend.md`). No migration and no published contract change.

| # | Decision |
| --- | --- |
| R-1 | `webhook-receipt-marker` covers `webhook:payments.*` only and is active at 30 days, stamped when the receipt is claimed. Email and partner receipts move to the new class `other-webhook-receipt-marker`, deferred: FD-14 allows 30 days only when the sender redelivers for less, and no horizon is recorded for them |
| R-2 | A receipt written before this change has no expiry and is never deleted. None exists for Stripe: every manifest holds `PAYMENT_PROVIDER=unselected` |
| R-3 | A replay after the marker is gone meets `commerce.provider_events`, unique per provider and event id and never deleted. Commerce answers `DUPLICATE` before any other read or write |
| R-4 | **Gap found and closed.** On that `DUPLICATE` the route still ran its after-commit settlement, so a late replay could settle a provider call whose answer was lost. `PaymentWebhookRecorder.record` now answers `RECORDED` or `DUPLICATE`, and the route settles nothing on `DUPLICATE` |

**Not changed:** an event acknowledged without a record (a pending refund, a payout Fixora did not ask for) leaves nothing behind, so a late replay of it is acknowledged again and still changes nothing.

**Proof.** `apps/api/src/payments-webhook-commerce.integration.test.ts` deletes the marker with the real retention operation 31 days on, replays the event twice (once with a changed outcome), and compares the Commerce rows, the outbox and the provider call before and after; a new event then settles the same call, so the test can fail. The same event delivered again also changes nothing for a capture (`provider-webhook.integration.test.ts`), a dispute (`dispute-facts.integration.test.ts`) and a payout (`payouts.integration.test.ts`); all of them stop at the one check of R-3.

**Broken by hand (each restored; a named suite failed):** the route settling a duplicate; Commerce's own event check removed; the expiry reaching other senders' receipts; the stamp on every sender; the expiry ignoring the stamp; a one-day window.

**Addition after the independent review (2026-12-24): the second reader of the receipt.** Commerce's provider sweep applies a kept report only while its receipt exists (ADR-0019 PC-7, condition 1). R-3 covers a repeated delivery, not a report that is still waiting when its receipt expires.

| # | Case | What happens |
| --- | --- | --- |
| R-5 | A dispute names a charge that no capture holds, and still waits after 30 days | **Covered by G-COM-004-9 (row 6 of its plan), not by this change.** After one day it opens one `UNMATCHED_DISPUTE` item, 29 days before the receipt can expire, and also when the receipt is already gone. The report stays unconcluded. If the capture arrives after the expiry, the report is not applied, unless the event is resent after the expiry and before the capture (then the resend makes a new marker, and the sweep applies Commerce's first record). Otherwise the payment gets a `DISPUTE_NOT_RECORDED` item, and its payout and refunds are refused until a person closes it. **This pull request must not merge before the Commerce part of G-COM-004-9** |
| R-6 | Any other kept report | Concluded by the sweep about 10 minutes after it was recorded, so it does not wait for 30 days while the sweep runs |
| R-7 | The sweep is down for more than 30 days | A settlement still owed is then not made from the report. The sweep records it as awaiting a person (`NO_RECEIPT`) and counts it in a warning; an item opens only for a report whose payment is not known. A call whose answer was lost already has its own item, and a person's `READ` asks the provider. Accepted as a limit: 30 days without the sweep is an outage |

**Proof of R-5.** `payments-webhook-commerce.integration.test.ts`, "a dispute still waiting for its charge": a real receipt, the item after a day (since 2026-12-30 after 10 minutes), the receipt deleted by the real retention operation, a late resend, and still one open item. It fails on `main` alone and passed on 2026-12-24 on a trial merge with the G-COM-004-9 branch at `481f78c25`. Broken by hand there, both caught: a person told only after 40 days, and nobody told. The late capture is proven in `dispute-facts.integration.test.ts` ("a dispute whose receipt is gone is never applied").

## P2-9. One port suite for both providers, and the stored ask (2026-12-25; tests and documents only)

**Gap closed.** P2-3 item 1 promised one port suite that the fake and the adapter both pass. It did not exist: each had its own tests. No production code changes here.

| # | What | Where |
| --- | --- | --- |
| S-1 | The suite. For every method: each good answer the method can give, and the four failures. It checks that the port's own validators accept the answer, that a success states the amount asked for, that a failure carries the provider's and the method's name, and that a call that may change something is sent once, under Fixora's operation id. It names no vendor | `platform/payments/src/port-suite.ts` (test-only, exported from `@fixora/platform-payments/testing`) |
| S-2 | The fake passes it. Four more tests show that the suite refuses a provider with an extra method, a missing method, a wrong amount, a failure told as a success, or a call sent twice | `platform/payments/src/port-suite.test.ts` |
| S-3 | The Stripe adapter passes it over fixtures, through the real SDK client, without network | `platform/payments-stripe/src/port-suite.test.ts` |
| S-4 | The stored ask (acceptance item 10). For hold, raise, charge, refund and payout, on a real PostgreSQL: the amount asked for is recorded before anything is sent; it stays when the answer is lost; when the provider states another amount, both are kept and the fact carries the ask | `platform/payments/src/calls.integration.test.ts` |

**The check against the ask** is Commerce's and was already proven: `commands.integration.test.ts`, "the provider answering another amount than the asked one is refused and reaches a person".

**A wrong amount, and the two searches (2026-12-25, after the review of #872).**

- `OTHER_AMOUNT`, for each of the five money calls and both status reads: the provider states another amount than the one asked for, and the port must state the provider's. Before this, a provider's side that repeated the ask passed the suite, and the check against the ask could never see a wrong amount.
- `FOUND`, `SEVERAL` and `NOT_FOUND`, for `findCustomerReferences` and `findPayees` (G-COM-002-9, #827): the records that carry the operation id, all of them, and never the record of another call listed next to them. More than one page, and a list that does not end, stay in the adapter's own tests: only the adapter knows pages.

**A new port method needs its cases.** The suite's table is keyed by the port's methods, so a method without cases does not compile, and the first case also fails at run time. The table of S-4 is keyed by the operations that move money. The release of a hold (G-COM-004-1, #862) adds `releaseAuthorization` with its cases and the adapter's replies.

**Not proven by this:**

- A run against Stripe's test mode. The fixtures are written from Stripe's published object shapes (P2-3 item 1), so the suite shows that the adapter reads those shapes, not that Stripe sends them. Acceptance item 4 stays open until that run is recorded (P2-O1).
- A status read by Fixora's operation id. The suite reads by the provider's reference only; the adapter's own tests cover the other form.

## P2-10. The port suite in Stripe's test mode (2026-12-29; tier HIGH)

**For acceptance item 4:** "the adapter passes the same port suite as the fake in test mode". P2-9 runs the suite over fixtures. This part runs the same suite against Stripe itself. **The box stays open** (see the second run below). The first run found a fault in the adapter, which is corrected here (below). Every deployable still withholds payouts and raises.

| # | Decision | Rejected |
| --- | --- | --- |
| TM-1 | The suite itself runs, not a copy of it. A host may now prepare a case asynchronously, with an operation id of its own and references that are known only after the call. A list of refunds is checked by content, not by order, which the port never promised (Stripe lists the newest first) | A longer smoke run with checks of its own, which would be a second suite |
| TM-2 | Every case says who made its outcome: `STRIPE`, `LINE`, `ALTERED` or `SPOILED` (README). They are counted apart | One number, which would show our own staging as Stripe's behaviour |
| TM-3 | A case that cannot be made is `not reached`, with its reason, and the run is then `INCOMPLETE`, never `PASSED` | Leaving it out |
| TM-4 | Manual, with the smoke run's variables. No workflow reads them. A live key is refused before anything is sent | A CI job |
| TM-5 | The record holds Stripe's words for a kind, a status and an error code, nothing else | Printing answers |
| TM-6 | The fixtures are compared with Stripe's answers by field and kind. A difference is corrected in the fixture by hand, with made-up ids (P2-3 item 1) | Storing real answers, also cleaned ones, in a public repository |

**What the run can show.** The suite has 145 cases: one for its own table, and 144 for the 20 methods. Eight of them, for `replaceAuthorization` (G-HO-013-H5-1), were added after the second run recorded below; the third run has them. Seven more, for `listHolds` (G-COM-005-15), came after the third run; the fourth run has them. The last seven, for `listPayouts` (G-COM-005-19), came after the fourth run; the fifth run has them.

| Made by | Cases | Which |
| --- | ---: | --- |
| `STRIPE` | 64 | Every other case, among them: a hold, a new hold in place of an earlier one and that new hold declined; a charge and a refund; a declined hold; a pending refund; the four releases; payouts that wait, are paid, are cancelled or lack the balance; disputes won and open; a company's payouts; eight refused requests. An unclear outcome of a call that changes something is Stripe's refusal of a key that another request used |
| `SPOILED` | 12 | `PROVIDER_REJECTED` of `createCustomerReference`, `replaceAuthorization`, `getPaymentStatus`, `listDisputes`, `listRefunds`, `listHolds`, `findCustomerReferences`, `getPayeeStatus`, `createPayout`, `getPayoutStatus`, `listPayouts` and `findPayees`. Stripe refuses the adapter's request because the run added a field it does not know |
| `LINE` | 31 | `PROVIDER_UNAVAILABLE` for all 20 methods (a refused connection). `PROVIDER_OUTCOME_UNKNOWN` for the nine reads and searches, the new company and its set-up page (the request reaches Stripe, its answer is thrown away) |
| `ALTERED` | 31 | A real Stripe answer changed in one field on our side; Stripe did not send the outcome. `PROVIDER_INVALID_RESPONSE` for 19 methods (the whole answer replaced by an empty list). A hold, a new hold in its place, or a charge that waits, or states another amount; a refund that is refused at once or states another amount; a charge read while it waits; a restricted company; a payout paid at once or of another amount |
| Not reachable | 6 | See the next table |

If Stripe pays a test payout before it is read, `getPayoutStatus: PENDING` and `DECLINED` are `ALTERED` as well: then 62 and 33.

**The declined new hold.** A card that Stripe refuses can hold no money first. The earlier payment of that case names such a card and was never confirmed. The adapter only reads the card from it, and the refusal of the new hold is Stripe's own.

| Not reachable | Why |
| --- | --- |
| `adjustAuthorization: SUCCEEDED` | Stripe does not raise a hold on this account: incremental authorization is not enabled |
| `adjustAuthorization: PENDING` | The same |
| `adjustAuthorization: DECLINED` | The same |
| `adjustAuthorization: OTHER_AMOUNT` | The same: there is no real answer to change |
| `adjustAuthorization: PROVIDER_INVALID_RESPONSE` | The same: there is no real answer to change |
| `capture: DECLINED` | Stripe has no test card whose charge is refused after the hold (G-COM-005-11) |

**Two cases depend on Stripe's timing** and may be `not reached` in one run: a payout read as paid, and two refunds of which one still waits.

**Beyond the suite** the run makes five checks, listed apart: an unknown company and a wrong key are unclear; Stripe refuses to give back a fee a charge does not have; a charge without a fee is refunded; a charge taken with a fee of zero is refunded.

**Added 2026-12-30 (G-COM-005-46), run in Stripe's test mode on the same day at `46896e492`, only this check and the nine cases of `getPaymentStatus`: as expected, 9 of 9 passed, no fixture differs.** A hold looked for by the number of its request. It must stand, then be shown as gone once it is cancelled, never be charged after that, and be unclear beside a second hold under the same number.

**Proven here:** the run itself, against a stand-in written from Stripe's documentation (`src/test-support/test-mode-run.test.ts`). That is no evidence about Stripe. Broken by hand, each caught by a named test: a live key accepted; the payout schedule not put back; a gap told as a pass; an altered answer told as Stripe's; an error message printed; the values of a failed comparison printed; a changed payout told as Stripe's; a spoiled request told as Stripe's; a failed check beyond the suite ignored. In the adapter: the fee always asked back; never asked back; an unclear read before the refund told as a refund that may have happened; a missing fee field read as no fee; a fee of zero sent.

**Not covered:** the webhook (the smoke run has it), a status read by operation id (the smoke run has it for a hold), and the refund that fails minutes after it was paid.

**First run (2026-12-29, head `31ecf00fb`): failed.** 100 of 123 cases passed, 16 failed, 7 were not reached.

| Cases | What Stripe did | What was changed |
| --- | --- | --- |
| `refund`: `SUCCEEDED`, `PENDING`, `DECLINED`, `OTHER_AMOUNT`, `PROVIDER_INVALID_RESPONSE` | Refused to give back an application fee the charge did not have (400) | **A fault of the adapter**, because Fixora's fee may be zero. Corrected (ADR-0021, amendment 2026-12-29). The suite now refunds charges with a fee; the check beyond it refunds charges without one |
| `PROVIDER_REJECTED` of ten methods | Refused an unknown company (403) or a wrong key (401); the adapter kept both as unclear | The mapping is right and stays. The run provokes a refusal that is certainly Stripe's |
| `getPayoutStatus: PENDING`; `DECLINED` was not reached | Had already paid the payout, so it was not waiting and could not be cancelled | Stripe's own answer when it is still on its way, otherwise `ALTERED` |
| Fixture `payment_intent_captured` | `application_fee_amount` was null for a charge without a fee | A second fixture for that charge, and fixtures for the error shapes seen |

**Second run (2026-12-29, ended 23:35 UTC, head `f3d5a998e`; the whole suite, no filter): no case failed.** The run ends as `INCOMPLETE`, because six cases cannot be reached.

| Result | Cases | What it shows |
| --- | ---: | --- |
| Passed, `STRIPE` | 53 | Stripe's own answer |
| Passed, `SPOILED` | 9 | Stripe's own refusal of a request to which the run added a field it does not know |
| Passed, `LINE` | 26 | The connection failed on our side, on purpose |
| Passed, `ALTERED` | 28 | A real Stripe answer changed on our side. **Stripe did not send these outcomes.** Stripe had already paid the two test payouts, so `getPayoutStatus: PENDING` and `DECLINED` are here |
| Passed, the suite's own table | 1 | Nothing about Stripe |
| Failed | 0 | |
| Not reached | 6 | The six cases of the table "Not reachable" above, for the reasons given there. No other case |

- **Beyond the suite, all five as expected.** An unknown company (403 `account_invalid`) and a wrong key (401) were refused **without a request id**, and stay unclear. Stripe refused (400) to give back a fee that a charge did not have, which confirms the cause found after the first run. The refund of a charge without a fee and of a charge taken with a fee of zero both succeeded.
- **Fixtures.** Every object seen agreed with its fixture in all fields but one. In a captured payment `latest_charge.balance_transaction` was sometimes an id: the read before a refund does not ask for that object. That read now has a fixture of its own. Two error shapes seen for the first time (`parameter_unknown`, `url_invalid`) have one as well. These corrections, in fixtures and test support only, came after the run and were not run against Stripe; the adapter is the one that ran, and how a case is run did not change. Since then the record also names its commit, and the check that Stripe refuses to give back a fee accepts only Stripe's 400 without a code, which is what this run recorded.
- **Never seen from Stripe:** the fixtures `payment_intent_requires_action` and `payment_intent_incremented`.
- **What the run does not show.** That Stripe raises a hold or refuses a charge after the hold (not reached), or that Stripe itself gives any `ALTERED` outcome. **The box stays open.** The independent review approved the change and ruled that item 4 as worded is not met without the six cases. Closing it needs those cases, or a dated owner decision that amends the criterion.

**Third run (2026-12-29, head `cb6cd777f`; the whole suite with the eight cases of `replaceAuthorization`): no case failed.** It ends as `INCOMPLETE` again, for the same six cases.

| Result | Cases | What it shows |
| --- | ---: | --- |
| Passed, `STRIPE` | 56 | Stripe's own answer. New: a hold in place of an earlier one, that new hold declined (402 `card_declined`), and a key that another request used |
| Passed, `SPOILED` | 10 | As in the second run, and the refused new hold |
| Passed, `LINE` | 27 | As in the second run, and the new hold with no connection |
| Passed, `ALTERED` | 31 | A real Stripe answer changed on our side. **Stripe did not send these outcomes.** New: a new hold that waits, one of another amount, and an unreadable answer. `getPayoutStatus: PENDING` and `DECLINED` are here again |
| Passed, the suite's own table | 1 | Nothing about Stripe |
| Failed | 0 | |
| Not reached | 6 | The same six cases, for the same reasons |

- **Beyond the suite, all five as expected**, as in the second run.
- **Fixtures.** Every object seen agreed with its fixture in every field, and every error shape seen has one. The same two fixtures were never seen.
- **What it does not show.** Everything named under the second run, and a new hold on the card of a hold that the provider ended by itself after seven days. That Stripe itself makes a new hold for another amount than asked was not seen either: that case is `ALTERED`. The box stayed open with this run; it was closed later the same day by the owner's decision (last section of this plan).

**Fourth run (2026-12-30 UTC, head `5ac908e17`, Stripe API `2026-10-28.endive`; the whole suite with the seven cases of `listHolds`): no case failed.** 132 of 138 cases passed. It ends as `INCOMPLETE` again, for the same six cases. This is the run that counts. The adapter changed after a first one on `ed27e02ea` (2026-12-29: a key or an account that Stripe refuses, and an account answer that must name the account asked for), so it was repeated. Both runs agree case by case: the outcome, who made it, and Stripe's answers.

| Result | Cases | What it shows |
| --- | ---: | --- |
| Passed, `STRIPE` | 59 | Stripe's own answer. New: a homeowner's list with one cancelled hold, with a cancelled one and one that stands, and an empty list |
| Passed, `SPOILED` | 11 | As in the third run, and the refused list of holds |
| Passed, `LINE` | 29 | As in the third run, and the list of holds with no connection and with its answer lost |
| Passed, `ALTERED` | 32 | A real Stripe answer changed on our side. **Stripe did not send these outcomes.** New: an unreadable list of holds. Stripe had already paid the two test payouts again, so `getPayoutStatus: PENDING` and `DECLINED` are here and not under `STRIPE` (the table above counts them there: 61 and 30) |
| Passed, the suite's own table | 1 | Nothing about Stripe |
| Failed | 0 | |
| Not reached | 6 | The same six cases, for the same reasons |

- **Beyond the suite, all five as expected**, as in the runs before.
- **Fixtures.** Every object seen agreed with its fixture in every field. The same two fixtures were never seen.
- **What it does not show.** Everything named under the third run; a list of holds of more than one page; and a hold in it that the provider ended by itself.

**Fifth run (2026-12-30, head `d9adcfaad`, Stripe API `2026-10-28.endive`; the whole suite with the seven cases of `listPayouts`): no case failed.** 139 of 145 cases passed. It ends as `INCOMPLETE` again, for the same six cases.

| Result | Cases | What it shows |
| --- | ---: | --- |
| Passed, `STRIPE` | 62 | Stripe's own answer. New: a company's payouts with one that was paid and names the request, with that one and one that names no request, and with none that names the request |
| Passed, `SPOILED` | 12 | As in the fourth run, and the refused list of payouts |
| Passed, `LINE` | 31 | As in the fourth run, and the list of payouts with no connection and with its answer lost |
| Passed, `ALTERED` | 33 | A real Stripe answer changed on our side. **Stripe did not send these outcomes.** New: an unreadable list of payouts. `getPayoutStatus: PENDING` and `DECLINED` are here again |
| Passed, the suite's own table | 1 | Nothing about Stripe |
| Failed | 0 | |
| Not reached | 6 | The same six cases, for the same reasons |

- **Beyond the suite, all five as expected**, as in the runs before.
- **Fixtures.** Every object seen agreed with its fixture in every field, and every error shape seen has one. The same two fixtures were never seen.
- **What it does not show.** Everything named under the fourth run; a list of payouts of more than one page; a failed or cancelled payout in it; and a company with no payout at all.

**Run for Fixora's fee beside the refunds (G-COM-005-41; 2026-12-30, head `673f0abfb`, Stripe API `2026-10-28.endive`): no case failed.** 132 of 138 cases passed, as in the fourth run: `STRIPE` 59, `SPOILED` 11, `LINE` 29, `ALTERED` 32, and the suite's own table. The same six cases were not reached, for the same reasons.

- **Beyond the suite, all six as expected.** New: Fixora's fee of a charge beside its refunds. Stripe showed it for a charge made on the company's account. "Taken" was exactly the fee sent with the capture. After a refund that gave its share back, "returned" was above zero and below "taken".
- **Fixtures.** Every object seen agreed with its fixture in every field, and every error shape seen has one. The same two fixtures were never seen.
- **What it does not show: a restricted key.** The run used a full test key. Which permission a restricted key needs for the fee, and what Stripe answers without it, has not been tried. This stays on the list for before live keys (Z-104).
- **Changed after the run:** an answer about the fee that is no object leaves the fee out, and the list of refunds still counts. No request changed.

**Rollback:** revert; no data, setting or contract changes. The adapter would again fail to refund a charge without a fee.

## The unproven cases keep live payments closed (2026-12-29)

Box 4 stays open and the requirement stays IN PROGRESS. Until now, that six cases were never reached was only written down. This makes it a rule, whatever the owner decides about the box.

**Later the same day** the owner amended the wording of box 4 (`docs/01-business/founder-decisions/owner-decision-2026-12-29-port-suite-in-test-mode.md`), for test money only. The box is ticked and the requirement is DONE; the rule of this section stays as it is.

### Completion of the requirement (2026-12-29, test money only)

- **Built:** Part 1 (section 10) and Part 2 (P2-7 to P2-10, and this section).
- **Evidence:** each acceptance box of the requirement names its test or run. The third run in Stripe's test mode: 125 of 131 cases passed, 0 failed, 6 not reached.
- **Review:** tier HIGH; the lock of this section and the completing change were each checked by an independent reviewer.
- **Still open under their own numbers, before live money:** raises (G-HO-013-H5-2), a charge declined after its hold (G-COM-005-11), the owner steps of P2-5 and the vendor confirmations. Every environment keeps the provider unselected.

| Part | What it does |
| --- | --- |
| `platform/payments-stripe/src/unproven-cases.json` | The one list: six cases, each with its register entry |
| `unproven-cases.test.ts` | Fails when a listed case is not in the port suite, when the run can reach it, or when a case out of reach is not listed |
| `liveKeyRefusal` (`config.ts`) | Refuses a live key while the list is not empty, also where `LIVE_KEY_ENVIRONMENTS` names the environment |
| `productionProvider` (`environments.ts`) | Refuses a provider in Production while the list is not empty, also with an approval |
| `checkProduction` (`scripts/railway/rules.mjs`) | Refuses a provider and any payment key in the Production manifest for this reason too. A publishable key as a plain value was not refused there before |
| RG-21 (`scripts/release-gates/`) | Every listed case holds the gate open. A list that is missing or not sound stops the check (exit 2) |

**No gate is new and none is weaker.** Each rule is added to the lock that was there. With an empty list, every earlier refusal is as it was.

**Limits.**

- The list is kept by hand. The test compares it with what the run's own code calls out of reach, against a stand-in. It proves nothing about Stripe.
- To close a case, a run in test mode must reach it. Then it leaves `LASTING` in `test-support/test-mode-host.ts` and the list together. The test cannot see whether that run took place; the reviewer reads its record.
- **For later pull requests:** one that adds cases to the suite needs a new recorded run in test mode, or an entry on the list for each case no recorded run has reached. The test compares with a stand-in and cannot see a real run.
- The list names only what was not reached at all. The cases marked `ALTERED` in the second run are not on it, although Stripe did not send those outcomes.
- The release gate check is run by hand before a release, not by CI. The refusals in the adapter and in the deployment rules do not depend on it.

**Broken by hand, each caught by a named test:** the approval and the live key each ignoring the list; the key check going round the rule; a case dropped; a proven case listed; an unknown case listed; a case the run can make still listed; the release check not reading the list; its register entry no longer holding the gate; an unsound list taken as empty; the manifest rule without the provider, the plain key, the sealed key or the list.

**Rollback:** revert; no data, setting or contract changes. The earlier locks stay.
