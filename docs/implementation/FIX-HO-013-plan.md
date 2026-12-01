# FIX-HO-013 - Phase 1 Plan and Implementation Record (homeowner: payment authorization and status)

**Requirement:** `docs/requirements/wave-6/FIX-HO-013.md` (Wave 6, sequence 11 of 15, P1; owner platform; app `apps/homeowner`), including its FIX-SVC-006 hand-off of 2026-11-25 and the FIX-TECH-021 hand-off (OD-SVC-006-03, 2026-11-27).
**Review tier:** **STANDARD** (presentation) as the requirement proposes, with one HIGH look asked for: the payment entry and the provider return (D-6, D-7), which carry the "no card data" and "never inferred from the browser" rules.
**Branch:** `req/FIX-HO-013`, local, from `origin/main` at `b30923d5` (FIX-COM-005 Part 1, #590). Not pushed; no pull request.
**Decision rule:** the owner removed the plan-approval gate (2026-10-31); every decision below is the recommended option, **lead-adopted**, implemented at once. No founder, legal or commercial value is set here. Owner decisions of 2026-12-01 relayed by the lead: OD-W6-17 Stripe Connect is the provider; OD-W6-05 a 15% platform fee. Neither changes this client (the fee is never shown to the homeowner, OD-W6-05's shape deducts it from the contractor's share; the provider's own entry is a hand-off, D-6). Neither is recorded in the register by this branch: that is the decision round's record, not this lane's.
**Scope:** client only (`apps/homeowner`, `tests/e2e`, docs). No route, operation, permission, policy, event, job, migration or domain code. One workspace dependency is added to the homeowner app: `@fixora/money` (ADR-0018 M-14 names the five clients as its consumers; the lockfile gains the importer link only).
**Status:** **IN PROGRESS** after this branch (requirement file set to IN PROGRESS, `node scripts/reconcile.mjs --sync` run): acceptance criterion 1 (a round trip in provider test mode) cannot be met in any environment today (section 1.2, F1 to F3); every other criterion is met against the provider fake and the stubbed contract (section 3).

## 1. Understanding

The homeowner who made the request (OD-W6-18 A) opens `/service/:id/payment` from the request page, reads what is being authorized (the technician-confirmed scope words and its price, OD-W6-04 A, OD-SVC-006-03 C), enters the card on the provider's own page or fields, and sees only what Fixora's server confirms: the hold, a raised hold (adjusted), the charge (captured) and refunds. The browser never decides a payment state: a provider's answer to the browser (a redirect back, a "success" in its address) only makes the page read Fixora again.

### 1.1 Facts read on the branch (`b30923d5`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | **No payment provider is composed in any deployable** (OD-W6-17, OD-W6-09): every command that would call one refuses with `COMMERCE_PROVIDER_NOT_CONFIGURED` (503, not retryable) before any write, `createPayment` included (`requireProviders`) | `apps/api/src/bootstrap.ts`, `domains/commerce/src/application/commands/payment-commands.ts` | No environment can authorize today; the screen shows the server's refusal with a contact (D-10) |
| F2 | **No route returns the provider's payment entry and no command creates the payer's customer reference** (G-COM-002-1, open, Commerce's). `AuthorizePayment` refuses `COMMERCE_PAYMENT_METHOD_NOT_READY` (409) with no recorded `customer_payment_profile_references` row; the port's `createPaymentEntry` (hosted page `url` or hosted fields `clientToken`) is reachable from no route | `docs/execution/wave-6/founder-decisions-needed.md` G-COM-002-1; `platform/payments/src/ports.ts` | **The missing server piece is a Commerce command and route, not a read this screen can do without.** Not built here (Commerce lane). The screen is built against a client-side entry port (D-6) whose only implementation is a development fixture; the real Stripe wiring needs G-COM-002-1 first (H-1, H-2) |
| F3 | **The E2E composition composes no Commerce** (`apps/api/src/test-support/e2e-server.ts` has no `commerce` option), so every payment route is absent from the browser suites' real API | `e2e-server.ts` | No unmocked browser journey is possible; the browser proof is a stubbed, contract-guarded spec (D-16). AC-1 stays open (H-3) |
| F4 | **The payer routes** (FIX-COM-005 Part 1 proves them, 14 routes x 16 actor kinds): `GET /work-orders/{id}/payment-status` (newest payment as id, state, version, or null), `GET /payments/{id}` (`PaymentResponse`: state, version, currency, `authorizations[]` with `sequence_number`, `scope_version_id`, `amount`; `capture`; `refunds[]`; `requests[]` WAITING or RESOLVED; never a provider reference, token or card field), `POST /work-orders/{id}/payments` (empty body, 201), `POST /payments/{id}/authorize` (`expected_version`, `payment_method_reference`; recent sign-in; 202 with the payment `AUTHORIZATION_PENDING`). Anyone but the request's creator: 403 `AUTH_FORBIDDEN`; a stale sign-in: 401 `AUTH_RECENT_SIGN_IN_REQUIRED` before authorization | `apps/api/src/routes/commerce.ts`, `contracts/api/openapi.yaml`, `docs/implementation/FIX-COM-005-plan.md` section 3 | Everything the screen needs to read and send exists; nothing is added |
| F5 | **A failed authorization allows a new payment** (`COMMERCE_LIVE_PAYMENT_EXISTS` only while a payment has not failed authorization, Commerce D-13); `getPaymentStatus` answers the newest | `payment-operations.ts` | The decline's recovery path is "try again with a card", a new payment (D-10) |
| F6 | **An unclear provider answer** (timeout, unavailable, rejected, invalid) leaves the payment `AUTHORIZATION_PENDING`, opens one reconciliation item and marks its request `RESOLVED` (handed to a person); it is never asked again by itself (G-COM-002-2) | FIX-COM-005 D-8; register G-COM-002-2 | `AUTHORIZATION_PENDING` with no request `WAITING` is "a person at Fixora is checking it", never success and never a resend (D-10) |
| F7 | **The price** is served by `getCurrentScope` (`current.price` `{ total, lines }`) to the request's creator only since FIX-TECH-021 (OD-SVC-006-03 C applied); OD-W6-04 A (decided) lets a technician-confirmed price be shown; OD-W6-19 A (lead-adopted) shows amounts once OD-W6-04 shows prices | register OD-SVC-006-03, OD-W6-04, OD-W6-19 | The amount authorized is the current version's `price.total`, read, never computed (D-4) |
| F8 | **The service worker** stores no navigation and never intercepts an API request; it keeps only `/property` and `/history` reads written by those pages | `lib/pwa/sw-script.ts` | Nothing to change; a test pins the payment page (D-12) |
| F9 | **Offline classification**: every non-GET operation the app calls must be classified critical or other (`mutations.test.ts` T-MU-1) | `lib/offline/mutations.ts` | `createPayment` and `authorizePayment` are CRITICAL (D-12) |
| F10 | **Telemetry**: `payment_ui_opened` is not catalogued and a test asserts it is dropped (T-TS-3, `reporting.test.ts` D-3) | `lib/telemetry/events.ts`, FIX-HO-020 plan | Catalogued here, no field (D-13) |
| F11 | **The other homeowner lanes ban every money and payment word** in their sources (`lib/service-work`, `components/service-work`, `app/service`, tracking, booking) | the lanes' `source-scan.test.ts` | The payment screen is its own lane (`lib/payment`, `components/payment`); the service-work scan skips exactly `app/service/[requestId]/payment` (D-1) |

### 1.2 Decisions the requirement depends on

- **OD-W6-03 (decided):** the hold at on-site scope confirmation, raised on approved extra work; capture by a person (option D). The page states no capture time.
- **OD-W6-04 (decided A) and OD-SVC-006-03 (decided C, applied):** the price is the technician-confirmed price, shown to the request's creator only.
- **OD-W6-12 (counsel, open):** placeholder: wording shown only in Development and Staging, marked not for release. Built as such: production shows no payment wording and no control (D-4).
- **OD-W6-18 A (lead-adopted):** only the request's creator pays, with a recent sign-in; no method is kept. The server refuses everyone else (F4); the screen shows the shared refusal.
- **OD-W6-19 A (lead-adopted):** server-confirmed status in plain words, amounts once OD-W6-04 shows prices, in-app only, a person as backstop; no receipt.
- **OD-COM-002-01 A (placeholder):** the request's creator creates the payment from the app (D-5).
- **OD-W6-17 (owner, 2026-12-01: Stripe Connect):** no provider ADR is in the repository yet and no adapter exists (FIX-COM-006 Part 2); the content security policy is not changed (requirement invariant 4, D-14).
- **OD-W6-05 (owner, 2026-12-01: 15%):** not shown to the homeowner; nothing here.

## 2. Decisions

| ID | Topic | Adopted option (**lead-adopted**) | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | **Route and lane** | `/service/[requestId]/payment`, keyed by the request like the other service pages; classified **critical** in `lib/pwa/critical.ts` ("payment authorization being sent"). Its own lane: `lib/payment/*`, `components/payment/*`, the page file. The request page shows one "Payment for this work" link under the work card while a work order exists (`components/payment/payment-link.tsx`, so no payment word enters the tracking sources). The service-work scan skips exactly the payment page directory and pins that skip | The payment on the scope or completion page (both scanned money-free by FIX-HO-011/014); a link shown only to the payer (the request page does not know who the creator is; the payment page answers with the server's refusal) |
| D-2 | **Reads** (`loadServicePayment`) | The request (FIX-HO-009 gating), the current work order (FIX-HO-011 D-1), `getPaymentStatus`; a 403 ends the read as the shared refusal (no scope or payment read follows); then `getCurrentScope` and, when a payment exists, `getPayment`. Four calls per refresh with no payment, five with one; pinned by `load.test.ts` | Reading the scope history (not needed); reading the approval status (base, proposed and change prices belong to the scope-change page, G-HO-011-2) |
| D-3 | **Allowlists** (`lib/payment/read.ts`) | `parsePaymentStatus`, `parsePayment` and `parseAuthorizedScope` copy only ids, the state word, versions, the currency, each amount through `@fixora/money` `fromWire`, instants, the request statuses, the scope words and the price (exact, its lines summing to its total, `readPrice`). A body naming another work order or payment, an unknown state, an amount in another currency, or any part not readable whole makes the whole read unreadable | Reading `requests[].command` to tell a capture from an authorization in the copy (the state already says it) |
| D-4 | **What is shown** | The h1 "Payment"; a not-for-release note on every payment section (OD-W6-12); "What you are authorizing": the current scope words and, when the server holds a price, its lines and total formatted at the currency's exponent (ADR-0018 M-16; `lib/payment/money.ts`, the only module that formats); then the status from one copy table of the nine states (`lib/payment/status.ts`), the holds (more than one: "the hold was raised", adjusted), the charge and each refund with its status. **Production shows none of it** (OD-W6-12 placeholder): "Payment is not available in this app yet" and a contact | Computing an amount (a difference, a remaining hold): never (ADR-0018 M-16; FIX-SVC-006 hand-off "never computes an amount") |
| D-5 | **The offer** (server state only) | "Enter your card" when the server's newest payment is `CREATED`, or when there is no payment and the server's current scope carries a price (then `createPayment` first, OD-COM-002-01 A); "Try again with a card" when the newest payment is `AUTH_FAILED` (a new payment, F5). Nothing else is offered; every other precondition (no live assignment, a cancelled work order, a payment created meanwhile) is the server's refusal shown as such. No adjust control (H-5) | A client rule on the work-order state (the client holds no policy, FIX-HO-011 H-4); a new `can_authorize` statement (not needed: the payment read is served to the payer only, and `CREATED` is the one state `AuthorizePayment` moves; recorded as H-6 if the lead wants it) |
| D-6 | **The provider's card entry** (`lib/payment/entry.ts`, `components/payment/payment-entry.tsx`) | A client port with two kinds: **`fixture`** (development only, as the sign-in fixture; refused elsewhere by `entryKindFor`) shows no card field at all, only "Use the test payment method" and "Cancel", and hands back an opaque test reference `fixture-method-<uuid>`; **`unavailable`** (staging and production until H-2) says card entry is not available and names the contact. The reference lives only in the screen's memory for its one send. **No Fixora code reads, holds or logs a card number or security code**: no card input exists in the lane (scan), and the real entry is the provider's own page or fields (H-2) | A Fixora card form (PCI scope; Commerce section 18); a staging fixture (staging must not fake a provider) |
| D-7 | **The provider's return** (`lib/payment/provider-return.ts`) | Any query on `/service/:id/payment` is treated as a provider return: it is removed from the address at once (`history.replaceState`), never read, and the page reads Fixora again; a notice says "This page shows only what Fixora confirms" until the read lands. The values (`redirect_status=succeeded`, a client secret) are never parsed, kept, reported or sent | Reading `redirect_status` to show an early result (the browser's word, Constitution section 15 rule 3) |
| D-8 | **Commands and double submit** (`lib/payment/commands.ts`) | One module sends `createPayment` and `authorizePayment` through the command book (one `Idempotency-Key` per step and payload, reused after a failure and for a second tap; FIX-HO-012 D-8); a ref guard and disabled controls while a send is in flight; nothing is sent while `navigator.onLine` is false. Settled from the server only: 202 is "sent, waiting for the card provider" and the page re-reads (never "authorized"); 409 re-reads; `COMMERCE_PAYMENT_METHOD_NOT_READY`, `COMMERCE_PROVIDER_NOT_CONFIGURED`, `COMMERCE_APPROVED_PRICE_UNAVAILABLE` and `COMMERCE_PARTIES_UNAVAILABLE` are their own words with a contact; 403 the shared refusal; 401 the step-up | Treating the 202 as authorized |
| D-9 | **Recent sign-in (ADR-0014)** | The FIX-HO-012 D-5 pattern: the command is sent; a stale sign-in shows "Sign in again to continue" beside the protected screen's in-place sign-in; the entered reference stays in memory and the person confirms again ("Send the authorization"), with the same key. No automatic resend | A pre-check (the route is the enforcement point) |
| D-10 | **Failure and recovery** | Each failure has words, a recovery path and the support contact, never an automatic loop: a decline (`AUTH_FAILED`): nothing charged, "Try again with a card"; an unclear answer (`AUTHORIZATION_PENDING` with no request waiting): "A person at Fixora is checking it. Do not enter your card again." and the contact; a provider not configured or an entry not ready: "Payment cannot be taken in this app now" and the contact; the entry cancelled: nothing sent. The only resends are the API client's bounded ones (three attempts with one key, `runCommand`) and the person's own tap | A retry timer on a pending authorization (a person's job, F6) |
| D-11 | **Realtime** | Polling only (no stream is mounted for this app): every 5 s while a provider request is `WAITING`, every 60 s while the payment can still move (`AUTHORIZED`, `CAPTURE_PENDING`, `CAPTURED`, `PARTIALLY_REFUNDED`, `DISPUTED`, or no payment while the work can move), none for `CREATED`, `AUTH_FAILED`, `REFUNDED`; visible tab only; not while a send is in flight. Refetch on reconnect and on return to the tab is the revalidating load's (`online`, `visibilitychange`) | SSE (FIX-API-006 serves no payment stream) |
| D-12 | **Offline and the service worker** | `createPayment` and `authorizePayment` are CRITICAL (`mutations.ts`, T-MU-4 runs each); the send refuses while offline and says the payment was not sent; the worker stores no navigation (a test pins `/service/<id>/payment` and the payment API reads as never stored); the page writes no kept read (scan) | A queued authorization (section 11: never committed offline) |
| D-13 | **Telemetry** | `payment_ui_opened` (funnel, no optional field): once per mount when the page shows the payment section; through `usePaymentFunnel`, whose type admits that name only. No amount, state, id or outcome; payment truth is the server's canonical events | Reporting the state or an outcome (the requirement: "never a payment outcome") |
| D-14 | **Content security policy** | Unchanged: the provider's origin is added only as the provider ADR states (FIX-SEC-002), and no ADR is in the repository | Adding Stripe's origins now (no ADR) |
| D-15 | **Accessibility** | One h1; a heading per region; the status in its own polite region; the step-up `role="alert"`; focus moves to the entry heading when it opens and back to the button when it closes; the FIX-HO-020 baseline: a row for the refused state on the real composition (`ho-020-a11y-baseline.spec.ts`) and A1 to A6 on the main stubbed states at 320 and 1280 (`ho-013-payment-states.spec.ts`) | |
| D-16 | **Browser proof** | `tests/e2e/src/specs/ho-013-payment-states.spec.ts` in `chromium`, every 2xx held to the contract, covering the round trip against the stub, a double tap, a decline, an unclear answer, the refusal, the step-up, the provider return, offline, a reconnect refetch and a traffic and storage inspection for card data | An unmocked spec (F3) |
| D-17 | **Money in the client** | `@fixora/money` (`fromWire`, `toDecimalString`) read and format; `lib/payment/money.ts` is the lane's one formatter (the technician app's `formatAmount` pattern) | `Intl` over `amount_minor / 100` (ADR-0018 M-15 forbids) |

None of D-1 to D-17 is a Constitution section 31 trigger: no route, operation, permission, policy, state, event or boundary changes.

## 3. Test matrix (acceptance criteria and rules)

Filled in section 8 with the evidence. Key: **U** unit/component (`apps/homeowner`, vitest), **E** `ho-013-payment-states.spec.ts` (stubbed, contract-guarded), **A** `ho-020-a11y-baseline.spec.ts`.

| Criterion / rule | Tests |
| --- | --- |
| AC-1 an authorization round-trips in provider test mode and shows the server-confirmed state | **Not met** (F1 to F3; H-1 to H-3). Against the stub: E "AC-1 (stub): ..." and U `commands.test.ts`, `status.test.ts` |
| AC-2 a double submission authorizes once | U `commands.test.ts` (one key per step and payload, reused); E "AC-2: a double tap ..." |
| AC-3 decline and timeout each show the right recovery path; a timeout never shows success | U `status.test.ts`; E "AC-3: a decline ..." and "AC-3: an unclear answer ..." |
| AC-4 a non-payer is refused with the non-participant answer; a stale sign-in re-authenticates | U `load.test.ts` (403 ends the read); E "AC-4: a non-payer ..." and "AC-4: a stale sign-in ..." |
| AC-5 no card data in Fixora requests, logs or storage | U `source-scan.test.ts` (no card field, no storage, no console); E "AC-5: ..." (every request of the run, the page's storage and the console) |
| FIX-SVC-006 hand-off: the amount is `price.total` of the current approved version, formatted by the client, never computed | U `read.test.ts` (D-17 block: `readPrice`, `readAmount`, `formatAmount`), scan (no arithmetic on an amount); E |
| Wording not for release (OD-W6-12) | U view tests; E |
| Rule: payment state never inferred from the browser | U `entry.test.ts` (D-7 block), `source-scan.test.ts`; E "D-7: a provider return ..." |
| Rule: never committed offline; never cached by the worker | U `mutations.test.ts` T-MU-4 (the two commands), `sw-script.test.ts`; E "D-12: offline ..." |
| Rule: status changes from the server, refetch on reconnect | U `status.test.ts` (polling), E "D-12: offline ..." (reconnect re-read) and "step 4: later changes come from the server ..." |
| Telemetry: `payment_ui_opened` only, no field | U `telemetry-scan.test.ts` T-TS-3, `reporting.test.ts`, payment scan; E |
| Accessibility | A (refused row); E (A1 to A6 on the main states) |

## 4. Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | **G-COM-002-1:** a Commerce command and route that create the payer's customer reference once and return a fresh payment entry (`createPaymentEntry`: hosted page `url` or hosted fields `clientToken`, with its expiry), so a real entry can be shown and `AuthorizePayment` stops answering `COMMERCE_PAYMENT_METHOD_NOT_READY` | Commerce lane (FIX-COM-002 Part 3 or an amendment), before H-2 |
| H-2 | **The Stripe wiring of the entry port** (OD-W6-17, owner 2026-12-01): a third `PaymentEntryKind` (`provider`) in `lib/payment/entry.ts` that loads the provider's script from the provider ADR's origin, mounts its fields with the H-1 token (or sends the person to its hosted page), and hands back only the provider's opaque payment-method reference; the return lands on `/service/:id/payment` and is D-7's refetch. With it: the CSP entries the ADR names (FIX-SEC-002, D-14), a staging smoke in provider test mode | FIX-COM-006 Part 2 (adapter) with this app; after the provider ADR |
| H-3 | **AC-1 evidence:** the E2E composition composes Commerce with the scripted provider (`e2e-server.ts` `commerce` option, a recorded customer reference) or the staging smoke of H-2, then an unmocked spec: authorize, the provider answers, the page shows `AUTHORIZED` | the lead (E2E harness) |
| H-4 | **Wording (OD-W6-12):** every payment sentence is a placeholder marked not for release and production shows none; counsel's wording lifts the gate in the change that replaces it | the lead, with counsel |
| H-5 | **Adjusting the hold (OD-W6-03: the hold rises on approved extra work):** `AdjustAuthorization` is a payer command; no screen sends it. It belongs beside the priced scope-change approval (G-HO-011-2) or on this page once the server states that a newer priced version waits for a hold | the lead (G-HO-011-2 lane) |
| H-6 | **A server statement of the offer** (`can_authorize`, optional): today the offer follows the server's own state (D-5); if the lead prefers the FIX-HO-012 D-2 shape, Commerce adds it to `PaymentStatusResponse` | the lead / Commerce (optional) |
| H-7 | **The FIX-SVC-006 items `base_price`, `proposed_price`, `price_change`** are the scope-change page's (G-HO-011-2): this page shows `price` only | G-HO-011-2 |

## 5. Contradictions with higher-authority sources

None found. The requirement's precondition ("the provider's payment entry is available through FIX-COM-006, in test mode") is not true (F1 to F3); the lead's brief for this lane says to build against the fake and hand the Stripe wiring off, so the requirement stays IN PROGRESS.

## 8. Completion record (this branch)

**Not complete:** AC-1 (provider test-mode round trip) is open on F1 to F3; H-1 to H-3 close it. Every other criterion and rule is met against the stubbed contract and the client-side entry fixture.

### 8.1 Evidence per criterion and rule

| Criterion / rule | Evidence (all passing on this branch) |
| --- | --- |
| AC-1 | **Open.** Stub round trip: E "AC-1 (stub), rule 1: create, the fixture entry, the authorization: the 202 is \"asked\", and only the server read shows authorized" (with `payment_ui_opened` checked to carry the route only) |
| AC-2 | U `commands.test.ts` "steps and payloads: one key ...", "a lost answer, then the person sending again: the same Idempotency-Key both times"; E "AC-2, D-8: a double tap creates once and authorizes once; a lost answer is sent again with the same key" (two taps in one tick, then three lost answers: one key, at most three sends, nothing resent by itself) |
| AC-3 | U `status.test.ts` "AC-3, rule 1: a pending authorization reads ...", "AC-3: a decline says nothing was charged ..."; `payment-view.test.tsx` "AC-3: an unclear answer is \"a person is checking\" ..."; E "AC-3: a decline ...", "AC-3: an unclear answer (timeout) ...", "AC-3, D-10: no provider configured ..." |
| AC-4 | U `load.test.ts` "AC-4: a 403 on the status ..."; `commands.test.ts` (401 is the step-up); `payment-view.test.tsx` "ADR-0014: the step-up ..."; E "AC-4: a non-payer is refused ...", "AC-4, D-9: a stale sign-in asks to sign in again ..." |
| AC-5 | U `source-scan.test.ts` "AC-5: no card field of any kind ...", "AC-5: stores nothing, logs nothing ..."; `entry.test.ts` "AC-5: a card-number-shaped value is never a method reference ..."; `read.test.ts` "copies nothing but the allowlist ..."; `payment-view.test.tsx` "AC-5: the fixture entry has no field at all ..."; E "AC-5: no card data in any request, header, address, console line or storage of the run" |
| Never inferred from the browser | U `entry.test.ts` D-7 block, `source-scan.test.ts` "D-7, rule 1 ..." and "rule 1: the status words come only from the server state ..."; E "D-7, rule 1: a provider return saying \"succeeded\" ..." |
| Never committed offline, never cached | U `mutations.test.ts` T-MU-1, T-MU-3, T-MU-4 (both commands); `commands.test.ts` "offline: nothing is sent ..."; `sw-script.test.ts` "FIX-HO-013 D-12: the payment page is never stored ..."; `source-scan.test.ts` "D-12: the page writes no kept read"; E "D-12: offline nothing is sent ...", pwa project (21 passing, unchanged) |
| Status from the server, refetch on reconnect | U `status.test.ts` D-11 block; `payment-view.test.tsx` D-4/D-10 block; E "D-12: ... on reconnect the page re-reads", "step 4: later changes come from the server (adjusted, captured, refunded) ..." |
| Telemetry | U `telemetry-scan.test.ts` T-TS-3, `reporting.test.ts` D-3 (57 funnel events), `source-scan.test.ts` "D-13 ..."; catalogue row in `docs/implementation/FIX-HO-020-event-catalogue.md`; E AC-1 (the report carries the route only) |
| Accessibility | A row "/service/[requestId]/payment (refused: no such request)" at 320 and 1280, and the page-coverage test; E "D-15: the FIX-HO-020 baseline (A1 to A6) on the payment states, at 320 and 1280" |

### 8.2 Hand-break (each key rule broken once by hand, then restored)

| # | Break | Failing test(s) |
| --- | --- | --- |
| HB-1 | The "checking" copy says "Your card is authorized" | `status.test.ts` "AC-3, rule 1 ..."; `payment-view.test.tsx` "AC-3: an unclear answer ..." |
| HB-2 | `copyKey` maps an unclear pending authorization to `AUTHORIZED` | `status.test.ts` "AC-3, rule 1 ..." |
| HB-3 | `isProviderReturn` reads `redirect_status=succeeded` | `source-scan.test.ts` "D-7, rule 1 ..."; `entry.test.ts` (2 tests of the D-7 block) |
| HB-4 | The offline gate removed from `attemptAuthorize` | `commands.test.ts` "offline: nothing is sent ..." |
| HB-5 | `authorizePayment` removed from `CRITICAL_MUTATIONS` | `mutations.test.ts` T-MU-1 |
| HB-6 | `payment_ui_opened` reported with an amount | `source-scan.test.ts` "D-13 ..." |
| HB-7 | A `card_number` input added to the fixture entry | `source-scan.test.ts` "AC-5: no card field ..."; `payment-view.test.tsx` "AC-5: the fixture entry ..." |
| HB-8 | The method reference written to `sessionStorage` | `source-scan.test.ts` "AC-5: stores nothing ..." |
| HB-9 | The worker stores each navigation answer | `sw-script.test.ts` T-SW-6 and "FIX-HO-013 D-12 ..." |
| HB-10 | `isMethodReference` accepts a 16-digit value | `entry.test.ts` "AC-5: a card-number-shaped value ..." |
| HB-11 | The in-flight ref guard removed from `start` and `send` (app rebuilt) | E "AC-2, D-8: a double tap ..." (two creates). The first version of this test used `dblclick`, which the disabled button already stops, and passed with the guard removed; the test now taps twice in one tick, before the page re-renders |

### 8.3 Checks run

| Check | Result |
| --- | --- |
| `apps/homeowner` lint, typecheck | 0 errors; OK |
| `apps/homeowner` unit (vitest) | 145 files, 1188 tests passed |
| `tests/e2e` lint, typecheck | 0 errors; OK |
| E chromium `ho-013-payment-states` + `ho-020-a11y-baseline` | 150 passed |
| Regression, chromium (request page now links the payment page): ho-008, ho-009, ho-010, ho-011 states, ho-012 states, ho-014 states and feedback, ho-017, vs-004 | 106 passed (ho-009 and ho-010 at the default ports: their stubs pin the `3101` origin) |
| Regression, technician project (`--no-deps`): ho-011, ho-012, ho-014 live, ho-020 service live | 13 passed |
| pwa project | 21 passed |
| `pnpm test:architecture` | 43 of 43 tasks passed |
| `node --test scripts/*.test.mjs` | 361 passed, 1 skipped, 0 failed |
| `node scripts/progress-metrics.mjs --check` | OK |
| `prettier --check` on the touched files | clean |
