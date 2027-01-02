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
| D-1 | **Route and lane** | `/service/[requestId]/payment`, keyed by the request like the other service pages; classified **critical** in `lib/pwa/critical.ts` ("payment authorization being sent"). Its own lane: `lib/payment/*`, `components/payment/*`, the page file. The request page shows one "Payment for this work" link under the work card while a work order exists and only where the payment wording is shown (`paymentWordingShown`: development and staging; production shows no link, review round MINOR-5) (`components/payment/payment-link.tsx`, so no payment word enters the tracking sources). The service-work scan skips exactly the payment page directory and pins that skip | The payment on the scope or completion page (both scanned money-free by FIX-HO-011/014); a link shown only to the payer (the request page does not know who the creator is; the payment page answers with the server's refusal) |
| D-2 | **Reads** (`loadServicePayment`) | The request (FIX-HO-009 gating), the current work order (FIX-HO-011 D-1), `getPaymentStatus`; a 403 ends the read as the shared refusal (no scope or payment read follows); then `getCurrentScope` and, when a payment exists, `getPayment`. Four calls per refresh with no payment, five with one; pinned by `load.test.ts` | Reading the scope history (not needed); reading the approval status (base, proposed and change prices belong to the scope-change page, G-HO-011-2) |
| D-3 | **Allowlists** (`lib/payment/read.ts`) | `parsePaymentStatus`, `parsePayment` and `parseAuthorizedScope` copy only ids, the state word, versions, the currency, each amount through `@fixora/money` `fromWire`, instants, the request statuses, the scope words and the price (exact, its lines summing to its total, `readPrice`). A body naming another work order or payment, an unknown state, an amount in another currency, or any part not readable whole makes the whole read unreadable | Reading `requests[].command` to tell a capture from an authorization in the copy (the state already says it) |
| D-4 | **What is shown** | The h1 "Payment"; a not-for-release note on every payment section (OD-W6-12); "What you are authorizing": the current scope words and, when the server holds a price, its lines and total formatted at the currency's exponent (ADR-0018 M-16; `lib/payment/money.ts`, the only module that formats); then the status from one copy table of the nine states (`lib/payment/status.ts`), the holds while they are holds (more than one: "the hold was raised", adjusted; once a charge exists the hold is no longer shown, review round MINOR-7), the charge and each refund with its status. **Production shows none of it** (OD-W6-12 placeholder): "Payment is not available in this app yet" and a contact | Computing an amount (a difference, a remaining hold): never (ADR-0018 M-16; FIX-SVC-006 hand-off "never computes an amount") |
| D-5 | **The offer** (server state only) | "Enter your card" when the server's newest payment is `CREATED`, or when there is no payment and the server's current scope carries a price (then `createPayment` first, OD-COM-002-01 A); "Try again with a card" when the newest payment is `AUTH_FAILED` (a new payment, F5). Nothing is offered where no card entry exists (`entryKindFor` is `unavailable`: staging and production until H-2); the page says card entry is not available in place of the offer and sends nothing (review round MINOR-4). After a sent-but-unsettled authorization whose payment the server still reads as the same `CREATED` version, the offer is "Send the authorization again", which resends the reference already entered (review round MINOR-3). Nothing else is offered; every other precondition (no live assignment, a cancelled work order, a payment created meanwhile) is the server's refusal shown as such. No adjust control (H-5; built 2026-12-25, section 11) | A client rule on the work-order state (the client holds no policy, FIX-HO-011 H-4); a new `can_authorize` statement (not needed: the payment read is served to the payer only, and `CREATED` is the one state `AuthorizePayment` moves; recorded as H-6 if the lead wants it) |
| D-6 | **The provider's card entry** (`lib/payment/entry.ts`, `components/payment/payment-entry.tsx`) | A client port with two kinds: **`fixture`** (development only, as the sign-in fixture; refused elsewhere by `entryKindFor`) shows no card field at all, only "Use the test payment method" and "Cancel", and hands back an opaque test reference `fixture-method-<uuid>`; **`unavailable`** (staging and production until H-2) offers nothing: the page says card entry is not available and names the contact, and no command is sent (review round MINOR-4). The reference lives only in the screen's memory, for its send and, after an unsettled or step-up answer, for the person's resend of that same payload. **No Fixora code reads, holds or logs a card number or security code**: no card input exists in the lane (scan), and the real entry is the provider's own page or fields (H-2) | A Fixora card form (PCI scope; Commerce section 18); a staging fixture (staging must not fake a provider) |
| D-7 | **The provider's return** (`lib/payment/provider-return.ts`) | Any query on `/service/:id/payment` is treated as a provider return: it is removed from the address on the page's first effect (`history.replaceState`), never read, and the page reads Fixora again; a notice says "This page shows only what Fixora confirms" until the read lands. The values (`redirect_status=succeeded`, a client secret) are never parsed or reported by the page, never kept for after sign-in (`keepsQuery` in `lib/routes.ts`: `Protected` remembers the payment path without its query, signed out or expired), and never sent on in a `Referer` (the proxy answers the payment path with `Referrer-Policy: no-referrer`, the reset page's treatment, so the page's own scripts and styles, which load before the address is cleaned, carry no query). Before the review round (2026-12-01, MAJOR-2) the query was remembered in `sessionStorage['fixora.destination']` when the session had ended, and the page's same-origin subresources carried it in `Referer`; the earlier wording ("never ... kept ... or sent") was not true of those two paths | Reading `redirect_status` to show an early result (the browser's word, Constitution section 15 rule 3) |
| D-8 | **Commands and double submit** (`lib/payment/commands.ts`) | One module sends `createPayment` and `authorizePayment` through the command book (one `Idempotency-Key` per step and payload, reused after a failure and for a second tap; FIX-HO-012 D-8); a ref guard and disabled controls while a send is in flight; nothing is sent while `navigator.onLine` is false (the only answer worded "nothing was sent"). The key is reused across a failed or unsettled authorization because the screen keeps the entered reference in memory and its resend is the same payload (review round MINOR-3; before it, the screen dropped the reference after a failure, so a new card entry was a new payload and a new key, and the earlier claim of one key across a failure held only for the command book, not for the screen). Settled from the server only: 202 is "sent, waiting for the card provider" and the page re-reads (never "authorized"); a sent-but-unsettled answer (a network error after the send, a timeout, or any failure this app cannot read as a decision) is "Fixora could not confirm ...; do not enter your card again until this page updates", re-reads at once and every 5 s while the read is unchanged (review round MAJOR-1); 409 re-reads; `COMMERCE_PAYMENT_METHOD_NOT_READY`, `COMMERCE_PROVIDER_NOT_CONFIGURED`, `COMMERCE_APPROVED_PRICE_UNAVAILABLE` and `COMMERCE_PARTIES_UNAVAILABLE` are their own words with a contact; 403 the shared refusal; 401 the step-up | Treating the 202 as authorized |
| D-9 | **Recent sign-in (ADR-0014)** | The FIX-HO-012 D-5 pattern: the command is sent; a stale sign-in shows "Sign in again to continue" beside the protected screen's in-place sign-in; the entered reference stays in memory and the person confirms again ("Send the authorization"), with the same key. No automatic resend | A pre-check (the route is the enforcement point) |
| D-10 | **Failure and recovery** | Each failure has words, a recovery path and the support contact, never an automatic loop: a decline (`AUTH_FAILED`): nothing charged, "Try again with a card"; an unclear answer (`AUTHORIZATION_PENDING` with no request waiting): "A person at Fixora is checking it. Do not enter your card again." and the contact; a provider not configured or an entry not ready: "Payment cannot be taken in this app now" and the contact; the entry cancelled: nothing sent. The only resends are the API client's bounded ones (three attempts with one key, `runCommand`) and the person's own tap | A retry timer on a pending authorization (a person's job, F6) |
| D-11 | **Realtime** | Polling only (no stream is mounted for this app): every 5 s while a provider request is `WAITING`, every 60 s while the payment can still move (`AUTHORIZED`, `CAPTURE_PENDING`, `CAPTURED`, `PARTIALLY_REFUNDED`, `DISPUTED`, or no payment while the work can move), none for `CREATED`, `AUTH_FAILED`, `REFUNDED` (except a `CREATED` payment, or none yet, after a sent-but-unsettled command: every 5 s until the read changes, review round MAJOR-1); visible tab only; not while a send is in flight. Refetch on reconnect and on return to the tab is the revalidating load's (`online`, `visibilitychange`) | SSE (FIX-API-006 serves no payment stream) |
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
| H-4 | **Wording (OD-W6-12):** every payment sentence is a placeholder marked not for release and production shows none; counsel's wording lifts the gate in the change that replaces it. The wording is held in the client (`STATUS_COPY`, `COMMAND_WORDS`), not served by the server as requirement invariant 5 states (section 5, C-1) | the lead, with counsel (OD-W6-12) |
| H-5 | **Adjusting the hold (OD-W6-03: the hold rises on approved extra work):** `AdjustAuthorization` is a payer command; no screen sends it. It belongs beside the priced scope-change approval (G-HO-011-2) or on this page once the server states that a newer priced version waits for a hold | the lead (G-HO-011-2 lane). **Built 2026-12-25: section 11** |
| H-6 | **A server statement of the offer** (`can_authorize`, optional): today the offer follows the server's own state (D-5); if the lead prefers the FIX-HO-012 D-2 shape, Commerce adds it to `PaymentStatusResponse` | the lead / Commerce (optional) |
| H-7 | **The FIX-SVC-006 items `base_price`, `proposed_price`, `price_change`** are the scope-change page's (G-HO-011-2): this page shows `price` only | G-HO-011-2 |
| H-8 | **A provider-hosted page (`PROVIDER_HOSTED_PAGE`)** is not opened (Part 2, P2-4): the adapter answers hosted fields only. If a provider ever answers a page, the app needs an allow-list of that provider's page origin before it navigates there; the return handling (D-7) is already in place | the lead, with the provider change that needs it |

**Status of the hand-offs on 2026-12-02 (Part 2, section 9):** H-1 is on `main` (G-COM-002-1). H-2 is built by Part 2 except its staging smoke, which waits for Commerce's switch-on change (`PAYMENT_PROVIDER=stripe`) and the owner's webhook secret. H-3 (AC-1 evidence) stays open on the same two things. H-4 to H-7 are unchanged.

**H-3, first half, built 2026-12-25 (tests only): the payment page against Fixora's real server.** `tests/e2e/src/specs/ho-013-payment-live.spec.ts` stubs no answer of Fixora's API. The page, the routes, Commerce, the provider-call record and PostgreSQL are real, and every outcome is compared with the server's own read. It shows:

- the price of the confirmed scope is the amount held; the page ends on "Your card is authorized", and the server has the hold; two taps ask the provider once;
- a declined card holds nothing, and another card can be tried on a new payment;
- when the provider's answer is lost, the page settles on waiting and not on authorized, also after a reload, and offers no second try by itself (a title shown only for a moment between two reads is not recorded here; the source scan guards that);
- **a raised hold (H-5, added after #868):** the homeowner approves $185.50 on the change page while the card holds $125.50. Approving asks the provider for nothing. A decline keeps the first hold and offers "Try again"; two taps then ask once, and the page ends on the new hold, and the server has it. When the answer is lost, the page shows the first hold only and no button, also after a reload.

**Two parts are stand-ins:** the card provider behind the server is the scripted fake (`apps/api/src/test-support/e2e-payments.ts`), and the provider's card form in the browser is a stand-in served at the provider's address. No card, no Stripe and no money are involved. **So AC-1 stays open:** it asks for the round trip in the provider's test mode, which is the Staging smoke of H-2 (G-HO-013-P2-1).

**The acceptance boxes on 2026-12-31** (first written 2026-12-25). Boxes 2, 3, 4 and 6 are ticked in the requirement. Boxes 1, 5 and 7 are open.

| Box | Where it stands | Evidence |
| --- | --- | --- |
| 1. The round trip in provider test mode | **Needs the provider's test mode** (Staging, G-HO-013-P2-1) | On the real server with the scripted provider only: `ho-013-payment-live.spec.ts` |
| 2. A double submission authorizes once | **Met** | Real server: two taps, one ask, one hold. Stub: a lost answer and a resend with the same key (`ho-013-payment-states.spec.ts`). Two requests at once with different keys, as from two windows: one asks, the other is refused, and the provider is called once (`concurrency.integration.test.ts`). The same key over HTTP: `commerce-routes.integration.test.ts` |
| 3. A decline and a timeout each show the right way on; a timeout never shows success | **Met** | Real server: a decline says that no card is authorized and another card can be tried; a lost answer settles on waiting or "a person is checking", offers no second entry and shows no hold, also after a reload. The words and the support contact: `ho-013-payment-states.spec.ts` "AC-3" |
| 4. A non-payer is refused; a stale sign-in is asked to sign in again | **Met**, since 2026-12-30 in one run | Real server and page together: `ho-013-payment-live.spec.ts` "AC-4" (two tests: another member of the household and somebody outside it; a sign-in of 20 minutes ago). The server alone: `commerce-matrix.integration.test.ts`, `commerce-routes.integration.test.ts`. The page alone: against the stub |
| 5. No card data in requests, logs or storage | Proven for Fixora's page and its traffic, with a stand-in for the provider's form | `ho-013-payment-states.spec.ts` "AC-5", `source-scan.test.ts`. With the provider's own form: part of the Staging smoke |
| 6. The amount is the approved version's `price.total`; the four prices are shown; the client computes none | **Met** | Real server: $125.50, then $185.50, each the amount asked for, and a proposed total asks for nothing before it is approved. `price` is on the payment page. `base_price`, `proposed_price` and `price_change` are on the page of the change (FIX-HO-022, DONE): real server in `ho-012-scope-change-live.spec.ts` and `vs-005-006-service-execution.spec.ts`. No amount is computed: `source-scan.test.ts` D-17 covers both pages; the client only checks that the server's numbers agree, and shows nothing when they do not |
| 7. Wording marked not for release until counsel answers | **Open.** The mark is built; the answer waits for counsel (OD-W6-12) | `payment-view.test.tsx`; C-1 below is open. Since 2026-12-26 a draft ends on the screen with a small "(Placeholder)" instead of "not for release" (`owner-decision-2026-12-26-placeholder-wording.md`); the status `not-for-release` stays in the markup, and in Production the payment page shows no payment wording and offers no card entry |

## 5. Contradictions with higher-authority sources

- **C-1 (review round 2026-12-01, MINOR-6): the wording is client-held placeholder copy, not server data.** Requirement invariant 5 says "Wording is server data marked not for release until counsel approves (OD-W6-12)". No Commerce read serves payment wording, and this branch adds no route (scope: client only), so every payment sentence is a client constant (`lib/payment/status.ts` `STATUS_COPY`, `lib/payment/commands.ts` `COMMAND_WORDS`, the view's headings), marked not for release and shown only in development and staging (D-4). This contradicts the invariant as written. It is not resolved here: handed to the lead with OD-W6-12 (H-4), to decide whether counsel's wording arrives as server data (a Commerce read, its own requirement) or the invariant is amended to "client copy, gated by environment, until counsel approves".

The requirement's precondition ("the provider's payment entry is available through FIX-COM-006, in test mode") is not true (F1 to F3); the lead's brief for this lane says to build against the fake and hand the Stripe wiring off, so the requirement stays IN PROGRESS.

## 8. Completion record (this branch)

**Not complete:** AC-1 (provider test-mode round trip) is open on F1 to F3; H-1 to H-3 close it. Every other criterion and rule is met against the stubbed contract and the client-side entry fixture.

### 8.1 Evidence per criterion and rule

| Criterion / rule | Evidence (all passing on this branch) |
| --- | --- |
| AC-1 | **Open.** Stub round trip: E "AC-1 (stub), rule 1: create, the fixture entry, the authorization: the 202 is \"asked\", and only the server read shows authorized" (with `payment_ui_opened` checked to carry the route only) |
| AC-2 | U `commands.test.ts` "steps and payloads: one key ...", "MINOR-3: a lost answer, then the screen's resend of the SAME entered reference: the same Idempotency-Key both times", "MINOR-3: a NEW card entry after a lost answer would be a new key ..."; `source-scan.test.ts` "review round 2026-12-01 MAJOR-1, MINOR-3 ..." (the screen resends `live.reference`); E "AC-2, D-8, review MAJOR-1 and MINOR-3: a double tap creates once and authorizes once; a lost answer is \"could not confirm\", re-read, and the person's resend carries the same reference and key, with no second card entry" (two taps in one tick; three lost answers: one key, at most three sends, nothing resent by itself; the page re-reads; the offer is "Send the authorization again", which opens no entry and sends the same body and key) |
| AC-3 | U `status.test.ts` "AC-3, rule 1: a pending authorization reads ...", "AC-3: a decline says nothing was charged ..."; `payment-view.test.tsx` "AC-3: an unclear answer is \"a person is checking\" ..."; E "AC-3: a decline ...", "AC-3: an unclear answer (timeout) ...", "AC-3, D-10: no provider configured ..." |
| AC-4 | U `load.test.ts` "AC-4: a 403 on the status ..."; `commands.test.ts` (401 is the step-up); `payment-view.test.tsx` "ADR-0014: the step-up ..."; E "AC-4: a non-payer is refused ...", "AC-4, D-9: a stale sign-in asks to sign in again ..." |
| AC-5 | U `source-scan.test.ts` "AC-5: no card field of any kind ...", "AC-5: stores nothing, logs nothing ..." (the payment lane's own sources; `Protected` is outside the lane, see the next clause); `entry.test.ts` "AC-5: a card-number-shaped value is never a method reference ..."; `read.test.ts` "copies nothing but the allowlist ..."; `payment-view.test.tsx` "AC-5: the fixture entry has no field at all ..."; `routes.test.ts` "FIX-HO-013 review round 2026-12-01 MAJOR-2 ..." (the payment path's query is never remembered; `Protected` remembers only through `rememberedAddress`); `proxy.test.ts` "FIX-HO-013 MAJOR-2: sends no referrer from the payment page ..."; E "AC-5: no card data in any request, header, address, console line or storage of the run" (now: no request to any origin carries the provider's return words, and no request carries the payment page as its `Referer`) and "review MAJOR-2: signed out, a provider return is remembered by its path alone ..." (the page answer is `no-referrer`; `fixora.destination` holds the path only; after sign-in the page opens with no query). Before the review round this row claimed the query never left the page; it did, through the signed-out destination and the same-origin `Referer` (MAJOR-2) |
| Never inferred from the browser; an unsettled send is never "nothing was sent" | U `commands.test.ts` "FIX-HO-013 review round 2026-12-01 MAJOR-1 ..." block (a network error after the send, a timeout and an unreadable failure are `unsettled`; the words; `stillUnsettled`); `status.test.ts` "review round 2026-12-01 MAJOR-1: after an unsettled send ... every 5 s"; `payment-view.test.tsx` "MAJOR-1: an unsettled send says it could not confirm ..."; E "review MAJOR-1: a lost answer whose send reached Fixora: the page keeps reading by itself ..."; `entry.test.ts` D-7 block, `source-scan.test.ts` "D-7, rule 1 ..." and "rule 1: the status words come only from the server state ..."; E "D-7, rule 1: a provider return saying \"succeeded\" ..." |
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
| HB-12 | (review MAJOR-1) `settleCommand` maps a network error after the send back to `{ kind: 'offline' }` ("nothing was sent") | `commands.test.ts` "a network error after the send, a timeout and an unreadable failure are each \"unsettled\", never \"offline\""; `source-scan.test.ts` "review round 2026-12-01 MAJOR-1, MINOR-3 ..." |
| HB-13 | (review MAJOR-1) `refreshDelay` ignores `unsettled` (no poll for `CREATED` after a lost answer; app rebuilt) | `status.test.ts` "review round 2026-12-01 MAJOR-1: after an unsettled send ..."; E "review MAJOR-1: a lost answer whose send reached Fixora: the page keeps reading by itself ..." (the status stays "Not authorized yet") |
| HB-14 | (review MAJOR-2) `QUERY_NOT_KEPT` emptied, so the payment path keeps its query and gets `strict-origin-when-cross-origin` (app rebuilt) | `routes.test.ts` "the payment page keeps no query ..."; `proxy.test.ts` "FIX-HO-013 MAJOR-2: sends no referrer from the payment page ..."; E "AC-5: no card data ..." (a `/_next/static` stylesheet request carried `redirect_status` in its `Referer`) and "review MAJOR-2: signed out ..." (`referrer-policy` was `strict-origin-when-cross-origin`) |
| HB-15 | (review MAJOR-2) `rememberedAddress` keeps the query on every path, headers unchanged (app rebuilt) | `routes.test.ts` "the payment page keeps no query ..."; E "review MAJOR-2: signed out ..." (`fixora.destination` held `...?redirect_status=succeeded&payment_intent_client_secret=...`) |

### 8.3 Checks run

| Check | Result |
| --- | --- |
| `apps/homeowner` lint, typecheck | 0 errors (one warning, pre-existing, `diagnose-views.tsx`); OK |
| `apps/homeowner` unit (vitest) | 145 files, 1202 tests passed |
| `tests/e2e` lint, typecheck | 0 errors; OK |
| E chromium `ho-013-payment-states` + `ho-020-a11y-baseline` | 152 passed |
| Regression, chromium: ho-009, ho-011 states, ho-021 (the reset page's `no-referrer` and the request page's link) | 33 passed |
| pwa project (the proxy's headers changed) | 21 passed |
| `@fixora/architecture-tests` `test:architecture` (run with `pnpm -r --filter`, turbo cannot spawn here: "Exec format error") | 36 passed |
| `node --test scripts/*.test.mjs` | 361 passed, 1 skipped, 0 failed |
| `prettier --check` on the touched files | clean |

The first round's checks (before the review round) are kept in git history (`57625c6a7`).

## 9. Review round (2026-12-01)

An independent review of `57625c6a7` found two major and five minor problems. Each is fixed on this branch; the decisions above are corrected in place, and the hand-breaks HB-12 to HB-15 (section 8.2) prove the two majors.

| Finding | What was wrong | Change | Tests |
| --- | --- | --- | --- |
| MAJOR-1 | A sent but unsettled authorization (a network error after the send, a timeout, an unreadable failure) said "nothing was sent", kept the stale `CREATED` read, never read again (no poll for `CREATED`, no `online` event when the device never went offline) and invited a second card entry | `settleCommand` answers `unsettled` for every failure that is not a decision (`offline` is now only the `navigator.onLine` pre-check, the one "nothing was sent"); the screen re-reads at once, polls every 5 s while the read still shows the same `CREATED` version (`refreshDelay(data, unsettled)`, `stillUnsettled`), and says "Fixora could not confirm whether your authorization arrived. Do not enter your card again until this page updates ..." with the correlation reference and the contact. The notice goes away when the read changes | U `commands.test.ts` MAJOR-1 block, `status.test.ts`, `payment-view.test.tsx`, `source-scan.test.ts`; E AC-2 (rewritten: it asserted the old "offline" notice) and "review MAJOR-1: a lost answer whose send reached Fixora ..." |
| MAJOR-2 | The provider-return query could leave the lane: `Protected` remembered `path + search` in `sessionStorage['fixora.destination']` when signed out or expired, and the page was served `strict-origin-when-cross-origin`, so its own `_next` scripts and styles carried the query in `Referer` before `replaceState` | `lib/routes.ts` `keepsQuery` / `rememberedAddress` (one pattern list, the payment path today); `Protected` remembers through `rememberedAddress`; the proxy gives every path that keeps no query the reset page's `no-referrer` (`carriesToken`). D-7 and AC-5's evidence wording corrected | U `routes.test.ts`, `proxy.test.ts`; E "AC-5 ..." (every origin, no `Referer` naming the page) and "review MAJOR-2: signed out ..." |
| MINOR-3 | The idempotency proof did not match the screen: after a failure the screen dropped the entered reference, so a resend was a new card entry, a new payload and a new key | The screen keeps the reference across an unsettled send (as across the step-up); while the read is unchanged the offer is "Send the authorization again" and resends it, no card entry; D-8 corrected | U `commands.test.ts` (same reference: one key; a new reference: a new key), `payment-view.test.tsx`; E AC-2 (one key and one body across the lost sends and the resend) |
| MINOR-4 | In staging (entry `unavailable`) "Enter your card" first sent `createPayment`, then said nothing was sent | Nothing is offered or sent where `entryKindFor` is `unavailable`; `EntryUnavailable` says so with the contact, with no button | U `payment-view.test.tsx` "MINOR-4 ...", `source-scan.test.ts` "MINOR-4 ..." |
| MINOR-5 | The request page's "Payment for this work" link showed in production | `PaymentLink` renders nothing unless `paymentWordingShown` | U `payment-view.test.tsx` "MINOR-5 ..." |
| MINOR-6 | Requirement invariant 5 ("wording is server data") contradicted by client-held copy; the plan said "None found" | Section 5 C-1 and H-4: handed to the lead with OD-W6-12; not resolved here | (record only) |
| MINOR-7 | After capture "Held on your card" showed beside "Charged" | The hold is shown only while no charge exists | U `payment-view.test.tsx` "MINOR-7 ..." |

## 9. Part 2 plan (2026-12-02): the provider's card entry (hand-off H-2)

**Tier: HIGH** (a payment surface, a contract field, a content security policy change, a vendor browser library). Independent review and security review before merge.

**What changed since Part 1:** H-1 is on `main` (`POST /api/v1/payments/{paymentId}/payment-entry`, `preparePaymentEntry`, G-COM-002-1) and so is the Stripe adapter (FIX-COM-006 Part 2, ADR-0021; `PAYMENT_PROVIDER` stays `unselected` in every manifest until Commerce's switch-on change). Lead decision 2026-12-02: the API serves the publishable key, homeowner-web holds no Stripe variable, and "the exact field on the card-entry answer lands with the switch-on change or FIX-HO-013". The Commerce lane agreed on 2026-12-02 that this change adds that field.

### 9.1 Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| P2-1 | **Where the browser key comes from** | `PaymentEntry.client_key` (string or null) on the `preparePaymentEntry` answer: the provider's public browser key for `PROVIDER_HOSTED_FIELDS`, null for a hosted page and whenever the composition gives none (the scripted provider of the test suites). It reaches Commerce only as a composition value (`entryClientKey`, from `PaymentComposition.publishableKey`); Commerce stores, logs and audits nothing of it. It is not a secret (ADR-0021 SC-10), and the secret key and the webhook secret are never answered | A homeowner-web variable (lead decision); a separate configuration route (a second request and a second place the key is served) |
| P2-2 | **Which entry a page offers** | Production: `unavailable`, as today, and no request is made (OD-W6-09: test mode only until Wave 11). Development and staging: when the person opens card entry the page asks the server (`preparePaymentEntry`); a readable hosted-fields answer with a key opens the **`provider`** kind; `COMMERCE_PROVIDER_NOT_CONFIGURED` falls back to the `fixture` in development only and says card entry is not available in staging; every other answer is shown as what it is (step-up, refused, not available, offline, try again) and opens nothing | Choosing by `PUBLIC_APP_ENV` alone (the deployed Development environment is `development` and gets a real provider at switch-on; the fixture's reference would be refused there); a new homeowner-web variable |
| P2-3 | **The `provider` kind** (`lib/payment/entry.ts`, the one web-client module `ARCH_VENDOR_SDK_SINGLE_MODULE` lets name the vendor) | Loads the provider's browser library by a script element from the provider's own origin (never bundled, no package added), opens it with `client_key` and `provider_account` (direct charges: the payee's account), mounts the provider's own fields (iframes of the provider) with `handle`, and on "Use this card" asks the library to confirm the set-up. Fixora receives back only the provider's opaque payment-method reference, which is the `payment_method_reference` of the existing `authorizePayment` send (Part 1 D-8, D-9 unchanged: one key per payment, version and reference; kept in memory only). A library error, a set-up that is not `succeeded`, or an unreadable answer sends nothing and says so; the provider's own message is not shown (it is the provider's words, and the fields show their own validation inside the provider's frame) | A Fixora card form; reading the provider's error text into the page or a report |
| P2-4 | **Hosted page (`PROVIDER_HOSTED_PAGE`)** | Not opened: the adapter answers hosted fields only (ADR-0021), so a hosted-page answer is treated as "card entry is not available" and nothing navigates. Recorded as hand-off H-8 for the day a provider answers one (the return handling of D-7 is already in place) | Navigating to an address from an answer with no allow-list (an open redirect risk for no present use) |
| P2-5 | **The entry's lifetime** | The handle lives in the mounted component's memory only; closing card entry destroys the fields; an entry past `valid_until`, or one the library refuses, is replaced by a new request when the person opens card entry again (every request is a new entry, G-COM-002-1 D-5). Nothing of the answer is stored, logged or reported (the source scan covers it) | Keeping the handle across mounts |
| P2-6 | **Recent sign-in** | `preparePaymentEntry` needs a recent sign-in as the authorization does. A stale sign-in answer shows the existing step-up section with wording for this step; after signing in the person opens card entry again (nothing was entered yet) | A silent retry |
| P2-7 | **Content security policy** | The provider's origins are added only on `/service/:id/payment`, and never in production: `script-src https://js.stripe.com https://*.js.stripe.com`, `frame-src https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com`, `connect-src https://api.stripe.com`. They are exported by `lib/payment/entry.ts` (`paymentEntryOrigins`) and merged in `proxy.ts`; `security-headers.ts` still names no vendor. The list is recorded in ADR-0021 as a dated note (requirement invariant 4: "only as the provider ADR states") | Origins on every page; the address-lookup origin (not used: the fields ask for a card only) |
| P2-8 | **Wording** | Placeholder, client-held and not for release, as Part 1 (C-1, H-4, OD-W6-12) | New server wording (no Commerce read serves any) |

### 9.2 Not decided here (fail closed)

- **AC-1 stays open.** A real test-mode round trip needs `PAYMENT_PROVIDER=stripe` in an environment (Commerce's switch-on change, after the owner's webhook endpoint and secret) and a payee with a recorded provider reference. The browser proof here is against a stand-in for the provider's library, so the requirement stays IN PROGRESS and is not marked DONE by this change.
- **The library's address** (`https://js.stripe.com/v3/`) and its set-up confirmation call are written against the provider's published interface and are unverified against the live library until the staging smoke (this build environment cannot reach the provider). Recorded as G-HO-013-P2-1.
- **A bank challenge that leaves the page** (a redirect during confirmation): the return lands on this page and is D-7's refetch; the entered method is not read from the address, so the person enters the card again. Recorded as G-HO-013-P2-2.

### 9.3 Files

| Area | Files |
| --- | --- |
| Contract | `contracts/api/openapi.yaml` (`PaymentEntry.client_key`), generated contract and client types |
| Commerce | `domains/commerce/src/application/commands/payment-entry.ts`, `contracts/application.ts` (`entryClientKey`), tests |
| API | `apps/api/src/bootstrap.ts` (passes the composition's key), route and matrix tests |
| Homeowner | `lib/payment/entry.ts`, `lib/payment/entry-request.ts` (the read of the answer and the send), `components/payment/payment-entry.tsx`, `payment-screen.tsx`, `payment-view.tsx`, `proxy.ts`, tests and the source scan |
| Browser tests | `tests/e2e/src/specs/ho-013-payment-states.spec.ts` (the provider kind against a stand-in library; the fixture fallback; the policy header on the payment page only) |
| Records | ADR-0021 note (browser origins), this plan, the requirement's notes |

### 9.4 Tests (each key rule broken once by hand)

- The key is answered only for hosted fields and only from the composition; never the secret key (Commerce unit and integration; API route test).
- The page asks the server before opening any entry; production asks nothing (unit; browser).
- Only the provider's reference leaves card entry; a failed or unfinished set-up sends nothing (unit; browser, with the traffic inspected for card data as AC-5).
- The provider's origins are on the payment page only and never in production (unit on `proxy`/headers; browser).
- The vendor is named in `entry.ts` only (`ARCH_VENDOR_SDK_SINGLE_MODULE`).

## 10. Part 2 build and review record (2026-12-02)

**Built as planned (section 9)**, with these changes made while building:

- `entryKindFor` became `entryOfferFor` (production: nothing; elsewhere: ask the server) and `fallbackKindFor` (the fixture in development only).
- The card-entry request goes through the command runner, so a `503` is tried three times (about 1.5 s) before the page falls back or says so. It carries no `Idempotency-Key` (the contract: every entry is new).
- `preparePaymentEntry` joined the operations never committed offline (`lib/offline/mutations.ts`).

**Independent and security review (tier HIGH, 2026-12-02): no blocker, one major, minors.**

| # | Finding | What was done |
| --- | --- | --- |
| MAJOR-1 | The content security policy belongs to the loaded document, so a payment page reached by a client-side route change kept the policy of the page it came from and the provider's frames would be blocked | The link into the page is a plain link (as FIX-HO-005 N-1 for the capture page), and the screen checks once on mount how the document was loaded (`lib/payment/document.ts`) and loads itself as a document when it was not the payment page. The browser stand-in now draws a real frame from the provider's origin, so a policy that does not allow it fails the test. Leaving the page by a client-side link keeps the provider's origins for that document's life (accepted: the origins are the provider's own, and no script of theirs is loaded outside the page) |
| MINOR-2 | Cancel was disabled while a confirmation was in flight; a confirmation that never answers left the section stuck | Cancel is never disabled by a confirmation; a late answer after closing is dropped and nothing is sent |
| MINOR-3 | A read failure could unmount the entry while a confirmation was in flight, and its late answer could still send | The late answer of an unmounted entry is dropped. When the read recovers the fields open again on the same entry |
| MINOR-4 | A script that loaded without the library was remembered as a load | It is treated as a failed load: forgotten and removed, so the next opening tries again |
| MINOR-5 | A device that went offline between the provider taking the card and the send lost the reference, forcing a second card entry | The reference is kept in memory and the person sends it when connected ("Connect to continue"); the kept send disappears once Fixora shows the payment changed |
| MINOR-6 | The entry's validity (server clock) was compared with the device clock and an expired answer read as "not available" | An expired answer is "try again"; the check stays (an entry is never opened past its stated validity) |
| MINOR-7 | The set-up confirmation passed the handle twice; a used-up set-up said "try again" | The handle is given once, when the fields are created; a set-up that succeeded with nothing sendable asks for a new entry |
| MINOR-8 | No behavioural unit test of the screen's flow; soft navigation not tested in a browser | Recorded. The flow is covered by the browser spec (21 payment tests) and source pins; the document-load rule by a unit test of `loadedAsPaymentPage` and a source pin |
| NIT-9, NIT-10 | Focus is not moved to the step-up; polling pauses while a step-up waits | Not changed (the Part 1 pattern, announced by `role="alert"`); recorded for the screen's next change |

**For the Staging smoke (G-HO-013-P2-1):** the library address, the set-up confirmation call and the adapter's `allowed_payment_method_types` parameter on the SetupIntent (the reviewer knows `payment_method_types`; Commerce lane told) are the three things to watch first.

**Evidence:** homeowner unit suite 146 files, 1,250 tests; Commerce `payment-entry.integration.test.ts` 11; API `commerce.test.ts` 41 and the Commerce route and matrix integration tests 29; architecture tests 289; payment page browser tests 21, all passing on this branch.

## 11. H-5: raising the hold after a new total was approved (2026-12-25)

**Example.** Dana's card holds $125.00. She approves extra work and the total becomes $185.50. The change page already links to the payment page. There she now reads that the earlier amount is still held, and one button asks the card provider to hold the new total. Test money only.

### 11.1 Decisions (the engineering lead's go of 2026-12-25, recommended options)

| # | Topic | Decision | Rejected |
| --- | --- | --- | --- |
| H5-1 | **Who says whether a raise is possible** | The server: `payment.hold_raise` on `getPaymentStatus`, one of `NEEDED`, `WAITING`, `NOT_RAISED`, `CHECKING`, or null (nothing to offer) | The page comparing the price with the hold (a client rule about money) |
| H5-2 | **One set of rules** | `prepareHoldRaise` (`commands/hold-raise.ts`) holds every rule of `AdjustAuthorization`. The command throws its refusal; the read turns the same refusal into a word. It reads the price through `approvedPriceOf`, so a rule added there (G-COM-002-22) counts in both | A second list of conditions in the read |
| H5-3 | **What is sent** | The payment version of the status read, and nothing else (since 2026-12-29 also the approved scope on the page, section 12). No amount leaves the browser | An amount to confirm |
| H5-4 | **One request** | The `Idempotency-Key` is derived from the payment's id and version (since 2026-12-29 also from the scope, section 12), so two taps, a retry and a reload are the same request. Fixora recording a request moves the version, so "Try again" is a new one. The server scopes keys to the signed-in person and the operation (`platform/idempotency`), so nothing about the person is added | A key kept in browser storage |
| H5-5 | **"Nothing was charged"** | Said in `NOT_RAISED`, where the payment is still `AUTHORIZED`. `CHECKING` says "This request never charges your card": the adapter's raise is Stripe's incremental authorization, which changes the held amount and cannot capture | The sentence without a server fact behind it |
| H5-6 | **Timed reads** | No new timer. D-11 of this plan already reads this page every 5 s while a provider request waits and every 60 s while the payment can move (Client Experience Standard section 20 names polling as the step before a stream, and no payment stream exists). OD-W8-20 A ("no polling interval") is the staff screens' decision. After a lost answer the page reads at once, then every 60 s. Corrected 2026-12-26: "a provider request waits" is also what `hold_raise` `WAITING` says. The status and the payment are two reads, and the provider may answer between them; the page then showed "no final answer yet" for up to 60 s. It now reads again after 5 s | A 5 s timer after a lost raise (not in D-11) |
| H5-7 | **Where nothing is offered** | No button where no card entry exists (production). Nothing at all for an equal or lower price (OD-COM-003-02), a price that cannot be read as approved, a cancelled job, or no provider | A button the server would refuse |

**Old and new together.** The page and the API may be deployed in any order, and a phone may keep an old page open. A new page that gets an answer without `hold_raise` offers nothing. An old page reads only the names it knows, so it ignores the field and shows what it showed before.

`CHECKING` is said only while an open item about a raise is with a person. Any other request without a final answer is `WAITING`, also when the provider's report said "declined" before the call answered. `NOT_RAISED` says that there is no confirmation, not that the provider refused: after a person's check, the outcome of an earlier attempt may never have been learned (review of #868).

### 11.2 Open

- OD-COM-003-02: an equal or lower price offers nothing and stays undecided.
- G-HO-013-H5-1: no way to another card after repeated declines. Blocks live keys. Part (i) is section 12.
- G-HO-013-H5-2: Stripe's incremental authorization is not confirmed for Fixora's pricing. Blocks live keys.
- The new sentences are drafts on the OD-W6-12 list.

### 11.3 Tests

- **Real PostgreSQL, scripted provider** (`domains/commerce/src/application/commands/hold-raise.integration.test.ts`, 15): each word is read, then the command is tried at the version read. Nothing held; an equal and a lower price; needed, waiting, held; a decline and a second try; a further change; the provider not reached, an answer lost, a request refused; a person's check; a report of a decline before the call answered; a price that is not approved, a cancelled job, a failed read; no provider; another member of the household.
- **Page, unit** (`lib/payment`, `components/payment`): the words against the contract's list, the derived key, the body, offline, an offer out of date, the notices.
- **Page, browser against the stubbed API** (`ho-013-payment-states.spec.ts`, 4 new): two taps, a lost answer and a reload are one request; a decline and an unclear answer; an offer out of date; a stale sign-in.
- **Broken by hand, each caught and restored:** an earlier request offers nothing; any earlier raise counts whatever its version; an open item still reads "waiting"; the shared function without the earlier-request rule; a failed read of the price as "nothing"; no provider check; a random key; an unknown word passed over; a refused raise not read as a change; a button while the answer is unclear.
- **Found by the browser test:** the client library sends a uuid as the key and nothing else, so the key is a uuid made from the payment's id and version.

## 12. A new hold in place of the old one (G-HO-013-H5-1, part (i), 2026-12-29)

**Sources:** ADR-0023 RH-11 to RH-15, ADR-0021 (the amendment of 2026-12-29), Commerce specification (the amendment of the same date). Accepted by the engineering lead; the recommended option under the part-owner's standing instruction; test money only.

### 12.1 Decisions

| # | Topic | Decision | Rejected |
| --- | --- | --- | --- |
| NH-1 | **Order** | The new hold first, the old one freed after it is confirmed | Freeing first: nothing held in between |
| NH-2 | **Which way** | The server chooses: a raise where the account can do it; a new hold otherwise, after a declined raise, and always with another card | The page choosing |
| NH-3 | **The card** | The same one, read by the adapter from the old hold; or another, entered as for a first hold | Storing a card reference |
| NH-4 | **Freeing the old hold** | `ReleaseReplacedHold`, internal, once for each hold, recorded with the new hold and sent by the regular check | A send inside the answer's transaction |
| NH-5 | **The page** | Says before the press that the bank may show both holds for a short time. Nothing says the extra work is covered until it is held | Saying it afterwards |
| NH-6 | **A hold that ran out** | The same path, also for an unchanged price | A dead end with support only |
| NH-7 | **No card holds it** | The old hold stays, a person has an item, a card can be entered later | Charging the old total: an owner's rule (OD-COM-001-01) |

### 12.2 Tests

- **Real PostgreSQL, scripted provider** (`replacement-hold.integration.test.ts`): the path on the same card and on another one, declines, lost and unclear answers, two sends at once, a job that ends while both stand, a release that fails, news that the old hold was charged, a hold that ran out.
- **Adapter** (`platform/payments-stripe`): the card read from the old hold, the request, the search after a lost answer.
- **Pages** (`lib/payment`, `components/payment`; Operations `lib/payments`), and in the browser `ho-013-payment-live.spec.ts` and `ho-013-payment-states.spec.ts`.

### 12.3 Open

What the register names under G-HO-013-H5-1 as still open.

## 13. The price on the page is the price that is held (G-COM-005-33, 2026-12-29)

| # | Decision | Rejected |
| --- | --- | --- |
| S-1 | The hold and the raise name the approved scope version on the page. It stands for the words and the price together | Sending the amount as a check: two scopes with the same total but other work would pass |
| S-2 | New versions of both requests need it: `authorizePaymentV2` and `adjustAuthorizationV2`. The first versions are retired in place and hold nothing (contract README; precedent G-COM-005-1) | Adding a required field to the published requests: that breaks the contract (`OAS_BREAKING`). Making it optional: a page that forgets it would be back to the old gap |
| S-3 | A refusal as out of date is said only once the page was read again. Until then the buttons are off and one line says why (the shared pattern of the homeowner's other forms) | Buttons that carry the old version: a second refusal |
| S-4 | The derived key of a raise counts the scope as well | The old key: another price would have been answered as the same request |
| S-5 | "Nothing was sent. The payment or its price changed in the meantime. Check what this page shows now, then try again." It is true also when the new read failed. Draft wording | "this page now shows what Fixora holds" |

Tests: `hold-raise.integration` (the gap itself: it failed before the change, for the hold and for the raise), `commerce-routes.integration`, `commands.test`, and in the browser `ho-013-payment-states.spec`.

## 14. The page says what comes next (2026-12-30)

Found by walking the page on a phone, against the real server with the scripted provider. Presentation only: no read, request, route or rule changes.

| What the homeowner saw | Now |
| --- | --- |
| "Nothing is confirmed until the card provider answers" stayed at the top after the answer was shown, above "Your card is authorized" as well as above "No card is authorized" | It goes once the page shows the answer to that request (`isAnswered`): the same payment, a newer version, nothing waiting |
| A held card and a charged card did not say whether something is left to do | One line below the status (`nextStep`). It is left out where another part of the page says what comes next, or nobody can tell yet |
| After a refused card: "You can try again with a card", also where the page offered none because the job had ended | Said only where the page offers another try, with what to do when a card is not accepted |
| "What you are authorizing" stood above a card that was held or charged | "The work and its price" once nothing is left to authorize |
| Times in UTC | In the reader's own time zone, named, as on the page of the work |

The new sentences are drafts on the OD-W6-12 list. Tests: `status.test.ts` ("the next step is always said ..."), `ho-013-payment-live.spec.ts`.

## 15. The pages of the work lead to the payment (2026-12-30)

Found by walking the journey on a phone: once the technician confirmed the work and its price, nothing told the homeowner that a card is asked for. The request's page showed the same quiet link "Payment for this work" before and after. After an approved change, its page had no way to the new total.

| # | Decision | Rejected |
| --- | --- | --- |
| PA-1 | The request's page and the page of a change say what the payment page waits for, with the way there: a card, another card, a new total, a hold that ran out. Only what the server's reads state; nothing is worked out from amounts (`loadPaymentAsk`) | A line in "What happens next": the work does not wait for a card, so it is no step of it |
| PA-2 | One read more for each refresh of these pages (`getPaymentStatus`), two while no card is authorized (the confirmed price must exist). ONE, of the status only, when the page of ended work opens: who may see the payment. None before the scope is confirmed (one where earlier work of the request exists), and where the payment wording is not shown | The payment page's own four or five reads |
| PA-3 | A reader whom the server refuses sees neither the card nor the link, in any state of the work and after it ended, and is not asked for again. One line says who can pay (`NOT_THE_PAYER`; the server's rule is the request's creator only). Until the scope is confirmed nobody sees a link, unless earlier work of the request exists. The payer keeps the link after the work ended: that page shows the charge | The link for everybody; the line on the payment page only |
| PA-4 | A failed or unreadable read asks for nothing and keeps the plain link; the payment page says what went wrong | An error on the page of the work |
| PA-5 | Nobody is asked again for a card that was given: not while the answer is awaited, held, charged, with a person, nor once the job ended and its hold is freed (`state` then reads `CREATED` again, so `hold_release` is read too). After a new approved price only the new total is spoken of | `state` alone |
| PA-6 | Nothing says that the work waits for a card (OD-W6-03: it does not) | A stronger sentence |

This changes D-1 ("it reads nothing") for the time from the confirmed scope on. No contract, route, permission or migration changes. The new sentences are drafts on the OD-W6-12 list. Tests: `load.test.ts`, `payment-ask.test.tsx`, `ho-013-payment-live.spec.ts`.

## 16. No card is asked for where the server takes none (2026-12-30)

Commerce refuses a card for a work order that was cancelled or closed, and while a change waits for the homeowner (`approvedPriceFrom`). The page offered one all the same in two cases that the routes of today reach, both shown on the real server:

- **The work was cancelled and its request still counts as active.** The homeowner declines a change, the technician ends the work, a person confirms it: the work order is `CANCELLED`, the request stays `SCHEDULED`.
- **A change waits for the answer and no card was given yet.**

`CLOSED` with an active request is not reached today: no route runs `closeWorkOrder`. The same rule covers it.

The page says why (`noCardWhy`, `NO_CARD_COPY`) and leads to the change; the pages of the work ask for nothing. The sentences are drafts on the OD-W6-12 list. Tests: `status.test.ts`, `load.test.ts`, `ho-013-payment-live.spec.ts`.

**A page left open follows the news, both ways.** Without a card form it reads every minute and offers the card once the change was answered elsewhere. If it learns of a waiting change, or of the end of the work, while the card form is open or an entered card waits to be sent, the form closes for good and the reason takes its place and its focus: the change may bring another price, so the card is entered anew. Tests: `ho-013-payment-states.spec.ts`, the three "a change ..." cases.

## Dated note (2027-01-01): a try without an answer stays open for its payment and version

- **What is remembered.** While a payment step (the payment itself, its authorization, a raise of the hold) has a try without an answer, the page remembers it by the payment and its version, whatever is sent after it. Another price or another card is another request with another key, and its answer says nothing of the one before. So a refusal, a version conflict or a press without a connection then says that Fixora could not confirm the earlier one, never that nothing was sent. Only an answer under the same key, or another version of the payment, ends it. It lives in the open page only, as before.
- **A new price after such a try.** The page says that the price has changed since the card was entered, and the button sends the authorization; it no longer says "again", because the new price is what is agreed to.
- **No answer, then a stale sign-in.** The page asks for the sign-in, says that it could not confirm the try, and reads on by itself once the person is signed in.
- **A raise without an answer.** "Use another card" is offered once the page was read again.
- **"Payment cannot be taken now. Nothing was charged."** It is said only while no try of this payment is open: the server can refuse this way before it compares the version, so an earlier try may have been recorded. While one is open the page says that it could not confirm, keeps the try and reads on. Otherwise the sentence is of the moment of the press: the page reads again, and the sentence goes as soon as the read shows another version of the payment, such as a hold or a charge. It also goes when the work ended meanwhile.
- **A refused raise of the hold**, also when the entry of another card for it is refused, says "This request charged nothing." instead, because an earlier payment of the same work can have been charged. Recommended option, taken under the part-owner's standing instruction.
