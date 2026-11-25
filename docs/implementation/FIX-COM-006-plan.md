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
| D-5 | **The provider-call record (ADR-0019 PC-2 to PC-6, PC-8), structural since the review (C5, A5, A6).** Migration `00XX_payment-provider-calls.sql`, owner `platform`: `platform.payment_provider_calls` (operation id, operation, provider, request fingerprint, state `IN_FLIGHT`/`SUCCEEDED`/`DECLINED`/`PENDING`/`NOT_APPLIED`/`UNKNOWN`, attempt, lease, failure code, provider reference, **the provider's own time of the answer** `provider_occurred_at`, Fixora's `answered_at`, `settled_by` `ANSWER`/`READ`/`EVENT` with the settling webhook's source and id) and `platform.payment_provider_call_amounts` (`ASKED` and `ANSWERED`, ADR-0018 M-4/M-5 columns); CHECKs that a settled success or a pending answer names the provider's reference and that an `EVENT` settlement names its webhook; an index on `(provider, provider_reference)` for the join. **One exported way to call the provider:** `callPaymentProvider(database, providers, call, context)` claims in a transaction of its own that commits before anything is sent, sends with no transaction open, and completes by compare-and-set in another transaction of its own; the domain applies the returned fact in its own later transaction and reads it back with `readPaymentCall` after a crash (PC-8). The step functions are not exported (a scan holds it). A repeated completion is harmless (the dispatched answer is not consumed). `resolvePaymentCall(database, providers, operationId, context)` settles an unknown money call from a read bound to that operation (the recorded reference, else the operation id) of its own subject and exactly the asked amount; a call that moves no money is `NOT_RESOLVABLE`. Lease 120 s measured with `clock_timestamp()`. A second `ANSWERED` amount that differs fails loudly. Outcomes are values, not new error codes | The record in `commerce` (a platform protocol); completing in the domain's transaction (would widen ADR-0011 T1; review A5); exported step functions a caller could misorder (review C5); new error codes for claim outcomes; an automatic retry of an unknown outcome (PC-5) |
| D-6 | **Provider facts are minted and joined (hand-off; ADR-0019 PC-7; review A1, C1, C2).** `PaymentProviderFact` is a frozen value registered in a module-private `WeakSet`; `isPaymentProviderFact` recognises it. It is created only by the record (`record.ts`), the bound reads (`reads.ts`) and the webhook reader (`webhook-facts.ts`), from: a completed or settled call record; a webhook the API pipeline's `verifyDelivery` registered as verified (`isVerifiedWebhook` of `@fixora/platform-webhooks`); a status read through **registered** ports (`registerPaymentProviders`, which only a composition root calls). A fact names `subject` (`AUTHORIZATION`, `AUTHORIZATION_ADJUSTMENT`, `CAPTURE`, `REFUND`, `DISPUTE`, `PAYOUT_RELEASE`, `PAYOUT_PAID`), `outcome`, `providerReference`, `amount`, `occurredAt` (the provider's time), `origin` and `ask`: for a subject Fixora asked for, the record joined by the operation id the webhook echoes or the provider reference the record holds gives `RECORDED` (operation id and asked amount); no unique join is `UNJOINED` (not applicable); a dispute is `NONE`. A joined verified webhook settles a record left unknown when it declines or confirms exactly the asked amount, in a transaction of the package's own. **A confirmed fact always carries the provider's amount**; from a call its absence is `PROVIDER_INVALID_RESPONSE`, from a webhook it makes the fact `UNKNOWN`. The pure `./facts` entry exports the type and the recogniser only (no SQL, no `node:crypto`) | A shape check only; a fact about an ask that is not joined to it (review A1); any object shaped like a provider minting facts (review C2) |
| D-7 | **Test-only builder.** `testPaymentFact(...)` and the scripted fake live on `@fixora/platform-payments/testing`. That entry is built (every platform `./testing` entry is, so other packages' tests resolve it) and is kept out of every deployable by the house pattern: `@fixora/eslint-config` refuses a `/testing` import outside test code, `ARCH_DEPLOYABLE_TESTING_IMPORT` refuses it under `apps/*/src`, and a new source scan (`platform/payments/src/sources.test.ts`) holds that no production source in `apps/`, `domains/` or `platform/` names `mintPaymentFact`, `testPaymentFact`, the scripted fake or the testing entry, and that only `platform/payments`' own modules mint. **Deviation, stated:** the brief asked for a builder "excluded from builds"; a `*.test-support.ts` file in this package could not be imported by Commerce's tests, so the house `./testing` pattern is used and the scan replaces the build exclusion | A `*.test-support.ts` builder (unreachable from Commerce); a runtime test-runner check (would block the E2E composition's `src/test-support/` later) |
| D-8 | **Commerce accepts only minted, joined, bound facts (review A1, A4, C3, C6).** `ProviderFact` is `{ outcome: 'UNKNOWN' }` or `{ evidence, source }`. `requireFact` (importing `@fixora/platform-payments/facts` only) refuses: anything not minted, evidence about another subject than the move (a raised hold has its own subject, so it is never a first hold), and a source not bound to the evidence (`PROVIDER_RESPONSE` names the answer's operation id, `PROVIDER_EVENT` the provider's event id beside Commerce's row id, `RECONCILIATION` a read), each `COMMERCE_PROVIDER_FACT_REQUIRED`; a Fixora-initiated fact whose ask is not `RECORDED` (`COMMERCE_PROVIDER_OUTCOME_NOT_ESTABLISHED`, `missing: RECORDED_ASK`); and, under ADR-0019 PC-5a placeholder B, a read-resolved fact without the confirming person (`missing: PERSON_CONFIRMATION`). A decline needs no provider reference. `requireRecordedAsk` (`RECORDED_ASK_MISMATCH`) runs before any already-applied answer; `requireFactAmount` then checks the provider's amount. No error code is added | Branding Commerce's own type; a source a caller could pair with any evidence (review C6) |
| D-9 | **Webhook ingress.** `apps/api/src/routes/payments-webhook.ts`: `paymentWebhookRoutes(composition)` gives one `signature` route at `webhookPath('payments', provider)` when a composition (provider label, `WebhookVerifier`, the owning domain's recorder and the database the join uses) is given, and **none when it is not**. Its handler runs inside `receiveOnce`; it reads the event the pipeline's `verifyDelivery` registered with `readPaymentWebhook`, whose join runs in a transaction of the payments package's own, and hands the fact to the recorder in the receipt's transaction (FIX-COM-004). `bootstrap.ts` composes no payments composition in Part 1, so **every delivery under `/webhooks/payments/` is refused `404` before any statement**; `routes/payments-webhook.test.ts` asserts it on the composed routes and lexically on `bootstrap.ts` (review minor). A composition without a recorder or database is refused (`TypeError`) | A no-op handler (the receipt would swallow every event); a configuration variable with no valid value until Part 2 |
| D-10 | **Contract.** The API contract records the operations the deployable composes; Part 1 composes no payments route, so `contracts/api/openapi.yaml` is unchanged. Part 2 adds the provider's webhook operation with its path | Publishing a path whose provider segment does not exist |
| D-11 | **Architecture rule.** New `ARCH_PAYMENTS_PORT_VENDOR_NEUTRAL`: no file of `platform/payments` imports a third-party module (test files may import `vitest`). With `ARCH_DOMAIN_EXTERNAL_IMPORT` (domains) and `ARCH_APP_EXTERNAL_IMPORT` (deployables) this refuses a vendor SDK anywhere a payment flows except a future adapter package; Part 2 governs the chosen SDK by `ARCH_VENDOR_SDK_SINGLE_MODULE` | A list of payment vendor names (it would rank or name candidates before OD-W6-17) |
| D-12 | **Retention.** Two deferred classes, `payment-provider-call` and `payment-provider-call-amount`, owner `@fixora/platform-payments`, blocked by OD-W6-14 (ADR-0019 PC-10). `webhook-receipt-marker` stays deferred (Part 2) | Activating anything (no window is decided) |
| D-13 | **Configuration.** None in Part 1. `PAYMENT_PROVIDER_SECRET` and `PAYMENT_WEBHOOK_SECRET` arrive as `.secret()` fields of the Part 2 adapter's section, sealed by the owner; live-mode refusal in Development and Staging (OD-W6-09) is Part 2's | A selector with only "unselected" |
| D-14 | **Logs, errors, privacy.** The package logs nothing; failures stay the four provider codes with static labels; the record and facts hold ids, states, codes, amounts and times only. Provider references and tokens are CONFIDENTIAL in the migration comments | |
| D-15 | **Specification note.** A dated amendment in `docs/04-domains/07-commerce.md` (sections 13 and 17) records the protocol by reference to ADR-0019 (Proposed) | Editing sections 13 and 17 |

## 3. Idempotency, concurrency, audit, observability, security, ops fallback

- **Idempotency:** ADR-0019 (Proposed): one record per operation id; claim, send and completion in that order, each committing in a transaction of the payments package's own; replays answer from the record; an unknown outcome is settled only by a bound read or a joined verified webhook. The webhook receipt stays `receiveOnce` (once per provider event id). ADR-0011 T1 is unchanged: no domain transaction writes the record (`T1_PLATFORM_TABLES` stays at three).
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

- **OD-W6-24 (ADR-0019, Proposed):** the owner accepts or rejects, accepts the build order, and chooses PC-5a (A: a bound read settles a payment by itself; B: only after a person confirms; recommended and built: B).
- **OD-W6-17 criteria 12 to 14 (added by the review):** webhook and answer agree; lookup by Fixora's key; key retention or recent-operations list. Each has its stated fallback.
- **OD-W6-17:** the provider, its payment-entry kind and its idempotency-key behaviour (Part 2).
- **OD-W6-14:** retention of the provider-call record (two deferred classes).
- No new founder decision is raised by Part 1.

## 6. Hand-offs

- **FIX-COM-002:** every provider call through `callPaymentProvider` (never inside its own transaction); apply the returned fact in its own later transaction and read it back with `readPaymentCall` after a crash; map `MISMATCH`, `IN_PROGRESS`, `RECONCILE`, `UNRESOLVED`, `NOT_RESOLVABLE` and any `UNJOINED` fact to its own codes and a reconciliation item; pass the fact as `{ evidence, source }` with the source bound to its origin; a read-settled fact only with the confirming person (PC-5a placeholder B); never retry an unknown call; compose providers only through `registerPaymentProviders` in a composition root.
- **FIX-COM-004:** the Commerce recorder of `paymentWebhookRoutes` writes `provider_events` (with the fact's `occurredAt` as `occurred_at`, and the provider's event id the `PROVIDER_EVENT` source names) and applies the fact (an `UNJOINED` one becomes a reconciliation item); compose the route in `bootstrap.ts` with the provider of Part 2; the `payments` queue jobs (PC-11).
- **FIX-COM-006 Part 2:** the adapter and verifier; the section with `PAYMENT_PROVIDER_SECRET` and `PAYMENT_WEBHOOK_SECRET`; live keys refused in Development and Staging; the adapter's deadline below the 120 s lease; the webhook operation in the contract; `webhook-receipt-marker` activated with the provider's horizon; the vendor SDK governed by `ARCH_VENDOR_SDK_SINGLE_MODULE`.
- **FIX-HO-013:** the payment entry is `createPaymentEntry`'s hosted page or fields; no Fixora page reads card data.

## 7. Validation (real numbers, 2026-11-25, after the second review round, on this worktree)

Base after merging `origin/main` at `28660159` (FIX-SVC-005 merged: one more API operation, no migration). The migration was validated locally under the uncommitted name `0063_payment-provider-calls.sql` (header line with it) and restored to `00XX`; the placeholder appears only in the file name and its first header line. `pnpm lint` and `pnpm run workspace:test` ran with the `00XX` name (their secret scanner reads every tracked file); every database step with `0063`. Database `fixora_com006` (local PostgreSQL 16); Redis database 13 for the worker bootstrap suite only.

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile --offline` | up to date |
| `pnpm build` | passes |
| `pnpm lint` | passes (one warning already on main, `apps/homeowner`) |
| `pnpm format:check` | all files formatted |
| `pnpm typecheck` | passes |
| `pnpm test:architecture` | 33 tests |
| `pnpm run contracts:validate` | OK, 215 operations (214 before the merge; the new one is FIX-SVC-005's) |
| `pnpm run test:contract` | passes |
| `pnpm run events:validate` | OK, 180 catalogued, 103 registered |
| `pnpm run db:validate` | OK, 63 migrations (0001..0063) |
| `pnpm run workspace:test` | 1,445 pass, 0 fail (Railway manifest tests included) |
| `node scripts/engineering-control/check-planning-docs.mjs` | OK (152 files) |
| Whole unit step `pnpm exec turbo run test --concurrency=1` | 80 of 80 tasks |
| `@fixora/platform-payments` unit / integration | 63 / 19 |
| `@fixora/domain-commerce` unit / integration | 444 / 68 |
| `@fixora/platform-webhooks`, `@fixora/platform-adapters` unit | 11, 27 |
| `tests/architecture` library | 256 |
| `apps/api` `routes/payments-webhook.test.ts` + `http/webhook.test.ts` | 15 |
| `apps/api` integration: `payments-webhook` (with the B1 saturation suite), `webhook`, `bootstrap` | 10 |
| `apps/worker` `bootstrap.integration.test.ts` | 7 |
| `platform/database` `migrations-gate.integration.test.ts` | 10 |

Not run: the repository-wide `test:integration` and `test:e2e` (by instruction); no browser proof applies.

**The earlier unexplained `500`** of the payments-webhook suite: the second reviewer could not reproduce it (three passes, the first on a new database) and traced it to the suite's own probe table (a stale `dist` of the webhook package or a concurrent run on the same database). Conclusion recorded; the suite now names its probe table per process and its header says to build first and to use a database of its own. Not seen again in this round.

## 8. Pins moved (old to new, measured on this branch against `origin/main`)

| Pin | Old | New |
| --- | --- | --- |
| Workspace packages | 56 | 57 (`platform/payments`) |
| Architecture codes / rules / suite tests | 30 / 30 / 31 | 32 / 32 / 33 (`ARCH_PAYMENTS_PORT_VENDOR_NEUTRAL`, `ARCH_DOMAIN_TESTING_IMPORT`) |
| Retention classes | 44 | 46 (two deferred, OD-W6-14); worker start-up deferred list +2 |
| `BUNDLED_MIGRATION_TABLES` | +0 | +2 |
| `T1_PLATFORM_TABLES` (ADR-0011 T1) | 3 | 3 |
| `@fixora/platform-database` public entry | 30 names | 31 (`isInsideTransaction`) |
| `@fixora/platform-webhooks` public entry | 18 names | 20 (`verifyDelivery`, `isVerifiedWebhook`) |
| Commerce closed amount rules (`AMOUNT_RULES`) | 7 | 8 (`RECORDED_ASK_MISMATCH`) |
| API routes, published operations (215 after the merge, none added here), webhook routes, staff routes, permissions, policies, events, manifest ports, domain-cycle list, Railway configuration variables | unchanged | unchanged |

## 9. Break-by-hand record (each restored; the named test failed)

First round B1 to B13 and P1 to P3; review round R1 to R15 and P4, P5 (all caught, recorded in the earlier version of this section; their rules are unchanged in substance). Second review round:

| # | Rule broken | Failing test |
| --- | --- | --- |
| S1 | the join takes a second connection inside the receipt (B1) | `payments-webhook.integration.test.ts` (8 deliveries on 2 connections time out) |
| S3 | the payer may confirm (Maj1) | Commerce `provider-path.test.ts` |
| S4 | a missing confirmer is not refused (Maj1) | Commerce `provider-path.test.ts` |
| S5 | the asked operation id not compared (Maj2) | Commerce `provider-path.test.ts` |
| S6 | a capture joined by a reference alone (Maj2) | `calls.integration.test.ts` |
| S7 | a production Commerce module imports test support (Maj3) | `pnpm test:architecture` (`ARCH_DOMAIN_TESTING_IMPORT`) |
| S8 | a held fact never re-joined (M3) | `calls.integration.test.ts` |
| S9 | a webhook settling a lost answer applies without a person (M1) | `calls.integration.test.ts` |
| S10 | `callPaymentProvider` inside a caller's transaction (m1) | `calls.integration.test.ts` |
| S11 | the completion tried once (m2) | `calls.test.ts` |
| S12 | no conflict reported (m3) | `calls.integration.test.ts` |
| S13 | the context checked after claiming (m4) | `calls.test.ts` (first version of that test survived the mutation: it counted completions, not transactions; sharpened before the run) |
| S14 | a verified event read twice (m6) | `webhook-facts.test.ts` |
| S15 | the verified payload left mutable (m6) | `platform/webhooks` `webhooks.test.ts` |
| S16 | an event-settled replay applies without a person (PC-8 with PC-5a) | `calls.integration.test.ts` |

## 10. Completion

Part 1 built to ADR-0019 (Proposed, revised twice). DONE only after the owner's decision on ADR-0019 and the choices in its question box, review at tier HIGH, merge and reconciliation; Part 2 waits for OD-W6-17.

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
