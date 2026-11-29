# FIX-ENG-006 - Implementation Record (Engagement: delivery channels, provider adapters and delivery webhooks)

**Requirement:** `docs/requirements/wave-7/FIX-ENG-006.md` (READY; IN PROGRESS on this branch). Wave 7, sequence 07 of 19, P1, owner `engagement`. Review tier **HIGH** (proposed): server, webhooks, privacy (a contact address crosses a port), spend and the provider boundary.
**Branch / worktree:** `req/FIX-ENG-006-delivery-channels`, `/Users/nawaz/projects/fixora-wt-eng006`, from `origin/main` at `597191de`. Not pushed; no pull request.
**Plan gate:** the owner removed the plan-approval gate (2026-10-31); every recommended option below is adopted and built at once, marked **lead-adopted**. The lead may overturn any decision in review.
**Binding:** ADR-0020 (Resend, $20 a month ceiling, a separate Fixora sending domain; email OFF until counsel answers OD-W7-12; on `main` as "Proposed", accepted by the owner by merging, so this plan follows its text), the email provider evidence table (`docs/01-business/founder-decisions/email-provider-evidence-2026-11.md`), founder round 29, OD-W7-03 option B, OD-W7-10, 12, 13, 14 (open, placeholders), OD-W7-15 (decided), OD-W7-19 option A, G-ENG-005-1 to 3, G-HO-017-2, OD-ID-008-01 (decided, not built: no address is verified anywhere), the FIX-ID-008 hand-off H-1 and H-3, FIX-ENG-002 to 005 (the Engagement code extended here), FIX-API-005 (the webhook pipeline), FIX-PLAT-008 (adapter conventions), the FIX-DIAG-007 and FIX-COM-006 precedents (an adapter merged switched off; a webhook route composed only when a provider is configured), ADR-0016 (vendor code confined to one adapter module, plain `fetch`), Constitution sections 14, 23, 33.

## 1. Check before building (facts read on the branch at `597191de`)

| Source | Finding |
| --- | --- |
| Email in the domain | `DELIVERY_CHANNELS` is `IN_APP`, `EMAIL` (`vocabulary.ts`). The catalogue (`catalogue.ts`) lists `IN_APP` only for every notice, so `CreateNotification` and `CreateTemplateVersion` refuse `EMAIL` for every catalogue type: **no EMAIL notice or template can exist through a command** |
| The recheck | `deliveryEligibility` (`delivery-rules.ts`) refuses every `EMAIL` move into `SENT` with `QUIET_HOURS_UNCONFIGURED`, because `QuietHoursConfiguration` admits no value while OD-W7-10 is open. Suppression, consent and preference are checked first |
| Attempts | `engagement.delivery_attempts` (migration `0059`) already holds `provider_reference` (opaque, 1 to 256 characters, written once) and `outcome_code` (written once), with an index on `provider_reference` "for the later provider webhook". No address column exists anywhere in `engagement` |
| Send path | `deliverInApp` = `SendMessage` (transaction 1) then, for `IN_APP` only, `RecordDeliveryStatus DELIVERED` (transaction 2). The jobs call `deliverInApp` for every `QUEUED` notice whatever the channel; `resendInApp` likewise |
| Retry settings | `ENGAGEMENT_DELIVERY_SETTINGS` (`apps/worker/src/engagement-composition.ts`) are the in-app engineering settings; the acceptance note of 2026-11-25 forbids inheriting them for `EMAIL` |
| Address | `createCustomerIdentityFacade({ database }).getDeliveryAddress(actor, userId, { channel: 'email' })` answers `{ userId, channel, address }`, `address` a string only for a `VERIFIED` address of an `ACTIVE`, not erased account; actor `engagement.send-notification` or `engagement.retry-delivery` only. No verifier exists (OD-ID-008-01 not built), so every answer is `null` today |
| Webhooks | `apps/api` pipeline: a `signature` route verifies through `verifyDelivery` before any statement and deduplicates on the verifier's event id by `receiveOnce` (`platform.webhook_receipts`), in one transaction with the handler. `paymentWebhookRoutes(undefined)` composes no route (FIX-COM-006 D-10); the API contract test holds every composed route to `contracts/api/openapi.yaml` and every `/webhooks/` route to `auth: signature` |
| Adapter precedents | ADR-0016's adapter lives in `apps/ai-worker/src/analysis/real-provider/` (plain `fetch`, config section with `none` default, a code constant refusing production until terms are signed); `platform/auth-stytch` is a plain-`fetch` adapter package with its section in `scripts/railway/rules.mjs` `SECTION_SOURCES` and its selector in `SEALED_SELECTORS` |
| Ports convention | `platform/adapters/README.md`: "the port lives in the platform capability that owns the integration (payments, notifications, ...), never in a business domain"; Initial Deployment Specification section 43 names `EmailProvider` a platform interface; section 4 lists `platform/notifications/` |
| Dependencies | No email SDK in the repository; offline install only. Resend is reached by plain `fetch` |
| System actors | Registry version 23 on this base (re-derived at merge) |
| Migrations | `0001` to `0081` on this base; this lane may use the provisional `0110` |

## 2. Decisions

| ID | Topic | Adopted option (**lead-adopted**) | Rejected alternative |
| --- | --- | --- | --- |
| D-1 | Split | **Not split.** One reviewable change: the platform port package, the Resend adapter, the Engagement email channel and webhook processing, the two compositions, configuration and manifests. Each layer is small because the domain already holds the attempt, outcome, suppression and retry machinery | Two parts (adapter, then channel): the adapter alone could not be proved through a route or a job |
| D-2 | Where the port lives | New workspace package `platform/notifications` (`@fixora/platform-notifications`, Initial Deployment Specification sections 4 and 43): the vendor-neutral `EmailProvider` port and the normalised delivery fact (entry `.`), the test double (entry `./testing`, test-only by the lint rule) and the Resend adapter (entry `./resend`, `src/resend/` only). A source scan holds that no file outside `src/resend/` names the vendor and that the package imports no third-party module | The port in Engagement (the adapters README forbids it); a second package `platform/notifications-resend` (the auth-stytch shape): two new workspace packages for one adapter, with no SDK to isolate |
| D-3 | Wire format | Plain `fetch` to `POST https://api.resend.com/emails` with a bearer key, JSON `{ from, to: [address], subject, text }`, the `Idempotency-Key` header, `redirect: 'error'`, an `AbortController` deadline (engineering constant 10 s). Text only, no HTML, no tracking options | A vendor SDK (none installed; not needed) |
| D-4 | Default composition: nothing | `EMAIL_PROVIDER` defaults to `none` in every environment; with `none` no email channel and no webhook route are composed (an `EMAIL` hand-off then records the channel as off, D-6). The test double is never composed by a deployable (OD-W7-15 placeholder). `resend` is accepted only together with Engagement's switch-on record `EMAIL_SWITCH_ON` (D-12), which is `null` on `main` (OD-W7-12 and OD-W7-13 unanswered): with `resend` and no record the deployable refuses to start (`CONFIG_INVALID`), naming the key and never a value | Composing the test double by default (the placeholder says never composed); a configuration-only switch (the brief requires counsel's flag as well) |
| D-5 | The send path (`deliverEmail`) | Transaction 1 is the unchanged `SendMessage` (state, suppression, consent, preference, quiet hours: while OD-W7-10 is open every `EMAIL` send is withheld here and nothing below runs). After it commits, and only if it handed an attempt to the channel, the **hand-off**: (1) the channel is composed, else no call; (2) the address is read through the `DeliveryAddress` port at that moment (VERIFIED only, D-10), else no call; (3) the spend claim (D-9), else no call; (4) the provider call with `Idempotency-Key: fixora-attempt-<attempt id>`; (5) transaction 2 records the answer (table below). The address lives in memory for the one call and is never stored, logged, audited, evented or measured | Gates inside transaction 1 (cannot be reached while OD-W7-10 refuses every `EMAIL` send, so they could not be tested; and they would need new withheld reasons and a CHECK change) |
| D-6 | What the hand-off records | Accepted with a message id: the id is written once on the attempt as its provider reference (opaque, invariant 5), **no outcome** (the attempt stays open until the webhook). Not handed off (channel off, no address, no claim) and `PROVIDER_REJECTED` (a definite refusal, or the non-production recipient rule, D-13): outcome `FAILED_PERMANENT`, so the retry rule ends the notice `FAILED_FINAL` (`FAILURE_PERMANENT`), escalated (OD-W7-19 option A). `PROVIDER_UNAVAILABLE` (429 only): `FAILED_TRANSIENT`. Any transport error, a refused connection included, is unknown (the adapter cannot tell whether the request left). `PROVIDER_OUTCOME_UNKNOWN` and `PROVIDER_INVALID_RESPONSE` (timeout, lost answer, 5xx, a 409, an unreadable 200): **no outcome**; the attempt stays open and the stale-`SENT` check flags it once for a person. **No webhook can settle it** (review M-1, corrected 2026-11-28): the attempt holds no provider message id, so its delivery fact, bounce or complaint finds no attempt and is refused retryable; a bounce or complaint of such a send is therefore not recorded and creates no suppression. G-ENG-006-3 holds the remedy; email stays off meanwhile. A malformed message (an empty subject or body, or the adapter's `TypeError`) is `FAILED_PERMANENT` `MESSAGE_MALFORMED`, refused before the spend claim (review m-1). Nothing is ever recorded `DELIVERED` by the send | Recording a timeout as failed or sent (section 17: ambiguity is never success; a failed record would also hide a later real delivery) |
| D-7 | Retries of `EMAIL` | No email retry setting exists (acceptance note 2026-11-25; a contact cadence is the founder's with OD-W7-10 and OD-W7-12). `RetryDelivery` passes no retry policy for an `EMAIL` notice: a transient failure ends `FAILED_FINAL` with `RETRY_POLICY_UNCONFIGURED`, escalated; nothing is re-sent. The in-app values are unchanged for `IN_APP` | Inheriting the in-app settings (forbidden by the note) |
| D-8 | Delivery webhooks (`ProcessProviderDeliveryWebhook`) | `POST /webhooks/messaging/resend`, `auth: signature`, composed only with the channel (D-4). The adapter's `WebhookVerifier` checks the Svix scheme (`svix-id`, `svix-timestamp`, `svix-signature`; HMAC-SHA256 of `id.timestamp.body` under the base64 secret after `whsec_`; any `v1` signature of the list compared with `signaturesEqual`; the timestamp within the configured tolerance) and returns `eventId = svix-id` (checked against FIX-API-005's 1 to 255 visible ASCII) and the normalised payload `{ provider_message_id, kind, occurred_at }` (`kind` `DELIVERED`, `BOUNCED`, `COMPLAINED`, `FAILED` or `OTHER`); nothing of the address or content crosses. The handler runs Engagement's `processEmailDeliveryWebhook` **in the receipt's transaction** (FIX-API-005 D7): the attempt is found by its provider reference on an `EMAIL` notice; an outcome is written only while the attempt is open, under an operation id derived from the attempt and the outcome (idempotent on `data.email_id`, the event type and the attempt record, ADR-0020); `DELIVERED` -> `DELIVERED`; `BOUNCED` and `FAILED` -> `FAILED_PERMANENT`; `COMPLAINED` and `OTHER` record no outcome. An unknown provider reference is refused retryable (409 `ENGAGEMENT_DELIVERY_FACT_UNMATCHED`), so a webhook that overtakes transaction 2 is retried by the provider rather than lost | A queued job (a second hop with no gain; the pipeline already gives one transaction for dedupe and record); acknowledging an unmatched event (a delivery fact lost for good) |
| D-9 | Spend guard (ADR-0020 Spend) | The evidence table records no usage read, so Fixora **counts its own sends**: table `engagement.email_send_claims` (migration `0110`), one row per idempotency key with its claim instant, no personal data and no foreign key (an erasure never lowers the count). A claim takes `pg_advisory_xact_lock`, counts the claims of the current UTC day and UTC month, and inserts only if both counts stay at or below the configured limits; a key already claimed is not counted twice. The limits are configuration the owner sets (`EMAIL_PROVIDER_DAILY_SEND_LIMIT`, `EMAIL_PROVIDER_MONTHLY_SEND_LIMIT`), capped by the vendor's published **free-tier** limits the table quotes (at most 100 a day and 3,000 a month; review M-2, lead ruling 2026-11-28: that is what ADR-0020's guard names; raising the caps to the paid tier's figure is a later code change tied to the owner's paid-plan decision), the daily at most the monthly. ADR-0020 has one provider account, so **each environment's limits are its share of one budget**: `RAILWAY_EMAIL_BUDGET` (`scripts/railway/rules.mjs`) holds the sum of each limit over every Railway manifest at or below its cap, and simulator sends count against it. **No limit configured: no email is sent.** A refusal sends nothing, records `FAILED_PERMANENT` with the reason (so the notice ends `FAILED_FINAL`, escalated), writes an error log line with closed context and counts `engagement.email.send_refused`: a person is told (OD-W7-19 option A) | An in-memory counter in the adapter (not durable across processes or restarts); counting `delivery_attempts` (an erasure deletes them and lowers the count) |
| D-10 | The address | A new Engagement port `DeliveryAddress` (manifest: provider `customer-identity`, operation `GetDeliveryAddress`), implemented in the worker composition over Customer & Identity's facade on the decision pool with the job's own actor. Only a non-empty string is an address; anything else (`null`, a rejection, a malformed answer) sends nothing. Never kept, logged, audited, evented, put on an error or a metric; the attempt stores the provider message id and status only | Reading the address in transaction 1 and carrying it (a copy in a command result) |
| D-11 | Bounces and complaints | `BOUNCED` and `COMPLAINED` create a suppression of the recipient on `EMAIL` (reasons `EMAIL_BOUNCED`, `EMAIL_COMPLAINED`), with an id derived from the provider message id and the kind, so a second copy of the fact creates nothing; `SUPPRESSION_CREATED` and the `engagement.suppression.created` audit row in the receipt's transaction, the actor the registered webhook actor. The recheck already refuses a suppressed recipient on the channel, so later sends stop | A staff-only suppression (the requirement: bounces and complaints create suppressions) |
| D-12 | The switch-on record and G-HO-017-2 | `EMAIL_SWITCH_ON` (`domains/engagement/src/domain/value-objects/email-switch.ts`) is `null` until a reviewed change records counsel's OD-W7-12 and OD-W7-13 answers with an instant. For an `EMAIL` send the preference fact is honoured only if Engagement's projection shows the person's preference for that channel and topic changed at or after that instant; otherwise it is treated as not set, so `PREFERENCE_NOT_ENABLED`. With no record every `EMAIL` preference is ignored. The projection only ever narrows (it can refuse a send, never permit one: invariant 1 is unchanged, the live Customer & Identity answer stays required). This holds for every topic, `marketing` included | Resetting rows in Customer & Identity (another lane's domain; registered as the better long-term home, G-ENG-006-1) |
| D-13 | Test environments | In every environment but production the Resend adapter refuses, before any call, a recipient that is not exactly one of the four simulator addresses the evidence table names (`delivered@`, `bounced@`, `complained@`, `suppressed@resend.dev`): the guard is Fixora's configuration, not the vendor's (criterion 9 PARTIAL). The sender must be an address on a domain other than `plaidware.com` and its subdomains (ADR-0020 decision 3) | Trusting the vendor's test mode (there is none) |
| D-14 | Configuration and manifests | Section `emailProvider` in `platform/notifications/src/resend/config.ts`: `EMAIL_PROVIDER` (`none` or `resend`, default `none`), `EMAIL_PROVIDER_SECRET` (secret, the API key; Initial Deployment Specification section 32 name), `EMAIL_PROVIDER_WEBHOOK_SECRET` (secret), `EMAIL_PROVIDER_FROM_ADDRESS`, `EMAIL_PROVIDER_WEBHOOK_TOLERANCE_SECONDS` (no default: the evidence table quotes none), `EMAIL_PROVIDER_DAILY_SEND_LIMIT`, `EMAIL_PROVIDER_MONTHLY_SEND_LIMIT`; all optional, required together as `resend` needs them. Composed by both bootstraps; both Railway manifests carry `EMAIL_PROVIDER=none` on `fixora-api` and `fixora-worker` in parity; sealed names `EMAIL_PROVIDER_SECRET` (worker) and `EMAIL_PROVIDER_WEBHOOK_SECRET` (API), listed only, no value; selector `EMAIL_PROVIDER=resend` in `SEALED_SELECTORS` | A key per environment file (parity rule) |
| D-15 | Webhook actor | Registry version 26 (24 on the branch, re-derived at the batch merge) adds `engagement.email-delivery-webhook` (kind `webhook`, owner FIX-ENG-006), the actor of every write the webhook makes. Re-derived at merge | Reusing a job actor (ADR-0012 R4: one actor per mechanism) |
| D-16 | API contract | `contracts/api/openapi.yaml` unchanged: no deployable composes the route while `EMAIL_PROVIDER` is `none` everywhere and the switch-on record is `null` (the FIX-COM-006 D-10 precedent). The switch-on change adds the operation with its path | Publishing an operation no deployable serves |
| D-17 | Content (OD-W7-13) | Unchanged and fail closed: no catalogue entry lists `EMAIL`, so no email template or notice can exist; a notice renders its template version verbatim (FIX-ENG-002 D-4: no variable, so no price, address, safety or scope text can enter from a record); the adapter sends plain text only. Interim wording can reach only the simulator addresses (D-13); production has no composition until the switch-on record exists | A content filter (it would decide wording, counsel's) |
| D-18 | Events and audit | Only catalogued events: `NOTIFICATION_SENT`, `NOTIFICATION_DELIVERED`, `NOTIFICATION_FAILED`, `SUPPRESSION_CREATED`, written by the existing commands. No new audit action: the outcome rows are `engagement.notification.delivery-recorded` with closed extra fields (`channel_reason`), the suppression rows `engagement.suppression.created`. Recording the provider reference writes no audit row (adapter metadata is never audited) | A new event (the catalog has none; the brief says stop) |

None of D-1 to D-18 is a Constitution section 31 trigger beyond what ADR-0020 decided: the port is the platform interface the Initial Deployment Specification names, and the adapter is the one ADR-0020 chose.

## 3. The hand-off answers (D-6)

| Provider answer (adapter) | Attempt | Notice next |
| --- | --- | --- |
| `200` with a message id | provider reference written once, no outcome | `SENT` until the webhook |
| `400`, `401`, `403`, `404`, `422` (definite refusal) | `FAILED_PERMANENT` | `FAILED` -> `FAILED_FINAL` (`FAILURE_PERMANENT`), escalated |
| `429` | `FAILED_TRANSIENT` | `FAILED` -> `FAILED_FINAL` (`RETRY_POLICY_UNCONFIGURED`), escalated (D-7) |
| timeout, any transport error, `409`, `5xx`, an unreadable or id-less `200` | no outcome | `SENT`; stale check flags it once; no webhook can settle it (no message id is held: G-ENG-006-3) |
| an empty subject or body, the adapter's `TypeError` | `FAILED_PERMANENT` (`MESSAGE_MALFORMED`), before the spend claim | as the permanent failure |
| channel off, no address, no spend claim, recipient rule | `FAILED_PERMANENT` with `channel_reason` (a failed address read: `FAILED_TRANSIENT`, `ADDRESS_UNAVAILABLE`) | as the permanent failure |

## 4. Acceptance criteria and key rules mapped to tests

| Criterion or rule | Test |
| --- | --- |
| The port and the test double exist; no test touches the network | `platform/notifications/src/sources.test.ts` (no third-party import, vendor only under `src/resend/`, no `fetch` outside the adapter); every adapter test injects `fetch` and counts its calls |
| A duplicate provider callback is applied once; an unsigned or wrongly signed callback is refused | `apps/api/src/email-webhook.integration.test.ts` (same `svix-id` twice; a different `svix-id` for the same message and type; unsigned, wrong secret, expired timestamp: 401 and nothing written); `platform/notifications/src/resend/verifier.test.ts` |
| A bounce or complaint creates a suppression and stops later sends | `domains/engagement/src/application/commands/email-channel.integration.test.ts` ("bounce", "complaint", then a later send of the same person withheld `SUPPRESSED`) |
| With the provider set to none, no email leaves any environment | `apps/worker/src/email-composition.test.ts` and `apps/api/src/email-webhook.integration.test.ts` (no channel, no route); `email-channel.integration` ("channel off": no provider call) |
| Unverified address never sent to | `email-channel.integration` ("no address": zero provider calls, `FAILED_PERMANENT`) |
| A timeout is not delivery | `email-channel.integration` ("unknown outcome": the attempt stays open); `resend/provider.test.ts` (timeout -> `PROVIDER_OUTCOME_UNKNOWN`) |
| Send idempotency key from the attempt | `resend/provider.test.ts`; `email-channel.integration` |
| Spend guard below, at, above, none configured | `email-channel.integration` ("spend guard") over real PostgreSQL |
| No address in logs, audit, events, metrics | `email-channel.integration` (forbidden scan of logs, audit rows, outbox rows) |
| G-HO-017-2 | `email-channel.integration` ("preferences stored before the switch-on") |
| Retries of EMAIL | `email-channel.integration` ("transient failure ends final") |

## 5. Open decisions and gaps

| Id | What | Fails closed meanwhile |
| --- | --- | --- |
| OD-W7-10 | Quiet hours | Every `EMAIL` send withheld `QUIET_HOURS_UNCONFIGURED` (unchanged) |
| OD-W7-12, OD-W7-13 | Consent and wording | `EMAIL_SWITCH_ON` is `null`: no deployable composes the channel; every `EMAIL` preference is ignored |
| OD-W7-14 | Retention | `engagement.email_send_claims` registered deferred (no personal data; nothing purged) |
| OD-ID-008-01 | Address verifier | Every address read is `null`: no hand-off reaches the provider |
| G-ENG-006-1 (new) | Preference rows stored before a channel's switch-on are ignored by Engagement's projection check (D-12), not reset in Customer & Identity | Narrowing only; recommended: Customer & Identity answers `NOT_SET` for rows older than the switch-on, in that lane |
| G-ENG-006-2 (new) | Spend windows are UTC calendar day and month; Resend's own reset of its free-tier counts is not stated in the evidence table (vendor question 6) | The owner sets limits with a margin |
| G-ENG-006-3 (review M-1) | An unknown-outcome send holds no message id, so no webhook settles it and its bounce or complaint is lost | Email off; the stale-`SENT` flag shows the open attempt to a person |
| Vendor questions | ADR-0020's six | Unchanged |

## 6. Out of scope

SMS and push (OD-W7-03); marketing email (Wave 9); any catalogue entry on `EMAIL` (OD-W7-18 with counsel); any value of OD-W7-10; the webhook operation in the API contract (D-16); the owner's actions (domain, account, keys, DNS).

## 7. Owner actions (no agent does these)

1. Register the separate Fixora sending domain and add it to the Cloudflare account of solutions@plaidware.com.
2. Create the Resend account, add the domain and place its DNS-only records.
3. At the lead's cue, seal `EMAIL_PROVIDER_SECRET` on `fixora-worker` and `EMAIL_PROVIDER_WEBHOOK_SECRET` on `fixora-api` (Development and Staging), and name the values of `EMAIL_PROVIDER_FROM_ADDRESS`, `EMAIL_PROVIDER_WEBHOOK_TOLERANCE_SECONDS`, `EMAIL_PROVIDER_DAILY_SEND_LIMIT` and `EMAIL_PROVIDER_MONTHLY_SEND_LIMIT`.
4. Decide whether to move from the free tier to a paid plan (inside the $20 ceiling). Until then the code caps every environment's limits, summed, at the free tier's 100 a day and 3,000 a month; raising the caps is a code change made after that decision (review M-2).

## 8. Implementation record

Built on `req/FIX-ENG-006-delivery-channels` from `origin/main` at `597191de`, not pushed. Not split (D-1). Review tier HIGH (header).

### What changed

- **New package `platform/notifications`** (`@fixora/platform-notifications`): `src/email.ts` (the `EmailProvider` port, `readEmailSendReceipt`, `readEmailDeliveryFact`), `src/testing.ts` (the test double), `src/resend/` (`provider.ts`, `verifier.ts`, `config.ts`, `index.ts`), README, source scan. Registered in `scripts/validate-workspace.packages.test.mjs`; the lockfile gained its importer and the two app links (workspace links only, no external package).
- **Engagement:** `application/commands/email-channel.ts` (the hand-off and `ProcessProviderDeliveryWebhook`), `application/commands/switch-on-basis.ts` (G-HO-017-2), `application/ports/email-channel.ts` (the `DeliveryAddress` and sender ports), `domain/value-objects/email-switch.ts` (`EMAIL_SWITCH_ON = null`), `domain/value-objects/email-channel-reasons.ts`, `infrastructure/repositories/email-send-claim-repository.ts`; `notification-repository.ts` (`recordProviderReference`, `findEmailAttemptsByProviderReference`); `RecordDeliveryStatus` carries an optional `channel_reason` into its audit row; `deliveryFactsOf` applies the switch-on basis; the jobs route `EMAIL` notices to `deliverEmail` and pass no retry policy for them (`retryPolicyOf`); the application entry gains `deliverEmail`, `processEmailDeliveryWebhook`, `createDeliveryAddressAdapter`; `ENGAGEMENT_DELIVERY_FACT_UNMATCHED` (409, retryable); `ProcessProviderDeliveryWebhook` moved to the built jobs; manifest port `DeliveryAddress`.
- **Migration** `platform/database/migrations/0089_engagement-delivery-channels.sql` (renumbered from `0083` at the batch merge): `engagement.email_send_claims`. `BUNDLED_MIGRATION_TABLES` and the retention registry (`engagement-email-send-claim`, deferred, OD-W7-14) follow it.
- **System actors:** registry version 26, `engagement.email-delivery-webhook` (kind `webhook`; re-derived at the batch merge: FIX-COM-004 holds 24, FIX-SVC-008 25).
- **`fixora-worker`:** `src/email-composition.ts` (`composeEmailChannel`), the `emailProvider` section in the bootstrap, the address adapter on the decision pool in `engagement-composition.ts`.
- **`fixora-api`:** `src/routes/email-webhook.ts` (`emailWebhookRoutes`, no route without a composition), `src/composition/email-webhook.ts` (`composeEmailWebhook`), the `emailProvider` section in the bootstrap, `ApiDomains.emailWebhook` (optional).
- **Configuration:** both Railway manifests carry `EMAIL_PROVIDER=none` on `fixora-api` and `fixora-worker` in parity; sealed names `EMAIL_PROVIDER_WEBHOOK_SECRET` (API) and `EMAIL_PROVIDER_SECRET` (worker), names only; `scripts/railway/rules.mjs` gains the section source and the `EMAIL_PROVIDER=resend` selector; both `.env.example` files list the section.
- **Docs:** this record; the specification amendment of 2026-11-28 (`docs/04-domains/09-engagement.md`); G-ENG-006-1 and G-ENG-006-2 in the Wave 7 register; the requirement status IN PROGRESS and the switch-on hand-off note; the package README. `contracts/api/openapi.yaml` unchanged (D-16).
- **Pinned suites updated:** the application error list, the repository walk (43 to 46 methods), the engagement table, comment and column inventories, the retention lists (Engagement, `platform/retention` contract, the worker bootstrap), the migration gate's engagement table count (9 to 10), the command-level authorization matrix (16 to 18 application keys), the sources scan (one named narrowing read), and two quiet-hours proofs: as merged an `EMAIL` send is now refused `PREFERENCE_NOT_ENABLED` (D-12) before quiet hours; `failures.integration` proves `QUIET_HOURS_UNCONFIGURED` with a test switch-on record.

### Test seam

While OD-W7-10 is open no command can move an `EMAIL` notice into `SENT`, so the hand-off suites seed a `SENT` `EMAIL` notice with one open attempt (the repository and a minted change in the domain suite, SQL in the API suite). Everything after the seed is production code.

### Break by hand

Each rule broken once by a scripted one-edit mutation, the named suite run, the file restored with `git checkout`; the tree was committed before the script and clean after it. 16 of 16 caught.

| # | Rule broken | Suite that failed |
| ---: | --- | --- |
| B1 | An unverified (null) address is sent to | `email-channel.integration` (no address, empty address) |
| B3 | Dedupe on the attempt record removed | `email-channel.integration` (delivered once; bounce once) |
| B4 | A timeout recorded as an outcome | `email-channel.integration` (provider answers) |
| B5 | The daily limit allows one too many | `email-channel.integration` (spend guard; concurrency) |
| B6 | No configured limit sends | `email-channel.integration` (spend guard) |
| B7 | The address reaches a log line | `email-channel.integration` (privacy scan) |
| B8 | An EMAIL preference from before the switch-on honoured | `email-channel.integration` (G-HO-017-2; as merged) |
| B9 | A bounce suppresses once per copy | `email-channel.integration` (bounce; complaint) |
| B10 | An unmatched delivery fact acknowledged | `email-channel.integration` (delivery facts) |
| B11 | The signature check skipped | `resend/verifier.test` |
| B12 | The timestamp tolerance skipped | `resend/verifier.test` |
| B13 | `resend` accepted without the switch-on record | `resend/config.test` |
| B14 | The worker composition ignores the switch-on record | `apps/worker` `email-composition.test` |
| B15 | An email failure decided with the in-app retry settings | `jobs.test` |
| B16 | A real recipient outside production | `resend/provider.test` |

(B2 was folded into B11 and B12.)

### Validation

Integration runs under `with-int-slot.sh`, `DATABASE_URL=postgres://nawaz@localhost:5432/fixora_test_eng006`, Redis database 1, with the provisional migration **temporarily renamed to `0082` in the working tree for the run only, never committed** (on the committed tree `db:validate` reports the expected version gap until the lead renumbers it). Whole-repository runs were not made, per the lead's rule of 2026-11-28; CI is the full gate.

| Command | Result |
| --- | --- |
| `pnpm turbo run build --concurrency=2 --filter=@fixora/api... --filter=@fixora/worker...` | successful |
| `pnpm turbo run lint typecheck` filtered to the seven touched packages | successful (after one lint fix) |
| `prettier --check` on every changed file | clean |
| `pnpm test:architecture` | 34 of 34 |
| `pnpm contracts:validate` | OK, 266 operations, generated artefacts current (none added) |
| `pnpm events:validate` | OK, 182 types, 119 contracts |
| `node scripts/engineering-control/check-planning-docs.mjs` | OK (181 files) |
| `pnpm db:validate` (renamed) | passed |
| Unit: `platform/notifications` 33, `domains/engagement` 230, `apps/worker` 98, `apps/api` 1221, `platform/events` 54 (contract 11), `platform/retention` 61, `platform/database` 403 (renamed), `platform/webhooks` 12 | all passed |
| `node --test scripts/railway/manifest.test.mjs` 286, `scripts/validate-workspace.packages.test.mjs` 15, `scripts/contracts/system-actors-history.test.mjs` 2 | all passed |
| Integration: `domains/engagement` (14 files) | 211 of 211 |
| Integration: `apps/api` `email-webhook`, `engagement-routes`, `engagement-matrix`, `bootstrap`, `webhook` | 29 of 29 |
| Integration: `apps/worker` `engagement-delivery`, `bootstrap` | 9 of 9 |
| Integration: `platform/database` (6 files) | 56 of 57 on the run before the gate pin fix; `migrations-gate` alone after it 10 of 10 |
| Integration: `platform/retention` | 11 of 11 |

## 9. Vendor facts to confirm (review m-3)

Each mapping below rests on the vendor's documentation as engineering read it, not on a capture; the evidence table quotes only some of them. Each is confirmed from the vendor's pages before the switch-on (G-ENG-006-3 and ADR-0020's vendor questions).

| # | Assumption the code makes | Where |
| ---: | --- | --- |
| 1 | A successful send answers `200` with a JSON body `{ id }`, the message id | `resend/provider.ts` |
| 2 | `429` is a refusal before acting (rate limit); every other `4xx` but `409` is a definite refusal that sent nothing; `5xx` may have sent | `resend/provider.ts` |
| 3 | `409` means the key was used with another payload or a request under it is still in progress: the first request may still deliver, so it is unknown | `resend/provider.ts` |
| 4 | The same key with the same payload inside 24 hours returns the original response (the original id) and sends nothing (evidence table criterion 5) | the basis of G-ENG-006-3 option A |
| 5 | Event names `email.delivered`, `email.bounced`, `email.complained`, `email.failed`; every other `email.*` type (`sent`, `scheduled`, `delivery_delayed`, `opened`, `clicked`, `received`, `suppressed`) changes nothing; the payload is `{ type, created_at, data: { email_id, ... } }` | `resend/verifier.ts`, `verifier.test.ts` |
| 6 | `email.bounced` is a permanent bounce only (a transient bounce would be another type or `delivery_delayed`) | `resend/verifier.ts` |
| 7 | `svix-id` is stable across retries of the same email event (stated for inbox events only) | dedupe; the record is also idempotent on the attempt |
| 8 | The Svix retry schedule, and when an endpoint that keeps failing is disabled | the retryable 409 of an unmatched fact (G-ENG-006-3 option C) |
| 9 | Simulator sends count against the quota (stated) and when the daily and monthly counts reset (not stated) | the spend guard (G-ENG-006-2) |
| 10 | Whether a send's tags are echoed in the webhook payload | G-ENG-006-3 option B |

## 10. Review round (2026-11-28, HIGH review on PR #503, head `37196d65`)

The independent review approved with changes, no blocker. The lead's rulings and what was done:

| Finding | Ruling | Done |
| --- | --- | --- |
| M-1 an unknown-outcome send is never settled; its bounces and complaints are lost | Not a blocker while email is off | D-6, section 3 and the specification amendment corrected; G-ENG-006-3 registered; option C not built (it needs an unnamed age) |
| M-2 the $20 ceiling can be exceeded (one account, per-environment claims, simulator sends count) | Caps are the free-tier limits; a cross-manifest sum rule; limits are per-environment shares | `MAX_DAILY_SEND_LIMIT = 100`, `MAX_MONTHLY_SEND_LIMIT = 3,000` and the section's `max`; `RAILWAY_EMAIL_BUDGET` in `scripts/railway/rules.mjs` (caps read from the section source); docs and `.env.example`; owner action 4 |
| m-1 a malformed message leaves an open attempt and burns a claim | Refuse before the claim; a `TypeError` is permanent | `MESSAGE_MALFORMED` before the claim; an adapter `TypeError` is `FAILED_PERMANENT` |
| m-2 a `409` recorded as a definite refusal | Unknown, as a timeout | `resend/provider.ts` |
| m-3 vendor mapping assumptions | Tests and a list | section 9; `OTHER` cases in `verifier.test.ts` |
| m-4 ADR-0020 still Proposed on main | Accepted (the owner's merge of #488) | ADR status line and the index row |
| NITs | `whsec_` required; the survivor signature listed last; first only | `resend/verifier.ts` and its tests; cancellation and the event id echo unchanged |
| G-ENG-006-1 | B stays recommended, in the switch-on change | the register |

### Review round validation

Filtered checks at `--concurrency=2`; integration under `with-int-slot.sh` with the provisional migration renamed to `0082` for the run only, never committed. No network was used (the lockfile did not change in this round).

| Command | Result |
| --- | --- |
| `pnpm turbo run build --concurrency=2 --filter=@fixora/api... --filter=@fixora/worker...` | 38 of 38 |
| `pnpm turbo run lint typecheck --concurrency=2` for `platform-notifications`, Engagement, `api`, `worker` | 44 of 44 |
| `prettier --check` on every file changed in the round | clean |
| `node scripts/engineering-control/check-planning-docs.mjs` | OK (182 files) |
| Unit: `platform/notifications` 41, Engagement 230, `apps/worker` 98, `apps/api` 1221 | all passed |
| `node --test scripts/railway/manifest.test.mjs` | 287 of 287 |
| Integration: `email-channel.integration` | 15 of 15 |
| Integration: `apps/api` `email-webhook.integration` | 5 of 5 |

**Break by hand, review round.** Committed before the script, each file restored with `git checkout`; 8 of 8 caught.

| # | Rule broken | Suite that failed |
| ---: | --- | --- |
| R1 | The daily cap above the free tier (`max: 101`) | `resend/config.test` (the free-tier cap) |
| R1b | The same mutation, against the manifest rule | `manifest.test.mjs` (`RAILWAY_EMAIL_BUDGET`: the caps read from the source) |
| R2 | The cross-environment sum allows double | `manifest.test.mjs` (`RAILWAY_EMAIL_BUDGET`) |
| R3 | No message check before the spend claim | `email-channel.integration` (empty subject) |
| R4 | An adapter `TypeError` left unknown | `email-channel.integration` (provider answers) |
| R5 | A `409` recorded as a definite refusal | `resend/provider.test` (409 is unknown) |
| R6 | A signing secret without `whsec_` accepted | `resend/verifier.test` |
| R7 | Only the first listed signature compared | `resend/verifier.test` (good signature listed last) |

**Renumbered at merge (batch `batch/w7-eng006-svc008`, 2026-11-29).** Assembled with FIX-SVC-008 on top of `main` with FIX-RISK-014 (migrations through `0086`; FIX-SVC-008 takes `0087` and `0088`). This requirement's migration merged as `0089_engagement-delivery-channels.sql` and its system actor at registry version 26. It adds no route, permission key or published operation by default, so no count pin moved for it.
