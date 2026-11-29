# FIX-ENG-006 - Engagement: delivery channels, provider adapters and delivery webhooks

**Status:** IN PROGRESS
**Wave:** 7 - Completion / Digital Twin Learning / Engagement
**Sequence:** 07 of 19 (approved 2026-11-23; see `docs/execution/wave-7/execution-sequence.md`). Added by correction W7-C7 in founder round 19. Email only; may merge switched off.
**Priority:** P1
**Owner:** engagement
**Participating domains:** Engagement, Customer & Identity (contact-address port)
**Client applications:** -
**Dependencies:** FIX-ENG-002, FIX-ENG-004, FIX-ENG-005, FIX-PLAT-008, FIX-API-005, FIX-SEC-001, FIX-ID-008
**Required reading:** Engagement Domain Specification (`docs/04-domains/09-engagement.md`), sections 6, 16 to 18; Initial Deployment Specification sections 16 and 43 (`EmailProvider`); Railway and Cloudflare Deployment Manifest (`EMAIL_PROVIDER_*`); Architecture Constitution sections 14, 23, 33; `platform/adapters` and `platform/webhooks` READMEs; ADR-0016 and the AI vendor evidence table (the selection precedent); FIX-DIAG-007 record (adapter merged switched off); `docs/execution/wave-7/outline.md`; `docs/execution/wave-7/founder-decisions-needed.md`

> Early draft from the Wave 7 outline (`docs/execution/wave-7/outline.md`). **READY for planning: the owner approved the sequence and OD-W7-01 in founder round 19 on 2026-11-23** (`docs/01-business/founder-decisions/founder-round-19.md`). It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (corrections W7-C1 to W7-C4, applied 2026-11-23). No founder, legal or commercial value is invented here: every unknown is an `OD-W7-nn` stub in `docs/execution/wave-7/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Add email as a delivery channel behind a provider-neutral port, with a provider the owner picks from an evidence table, so Engagement can deliver email once counsel and the founder allow it, and never before.

## User / Actor

System: Engagement's delivery jobs and the provider's delivery-status webhook.

## Preconditions

- Every dependency is DONE.
- The real adapter needs the owner's provider pick from the evidence table (OD-W7-15) recorded by a new ADR; until then only the port and a test double are built.
- Switching email on for real people needs counsel's answers (OD-W7-12, OD-W7-13) and the founder's go.

## Primary Flow

1. Define the `EmailProvider` port (Initial Deployment Specification section 43) under the FIX-PLAT-008 conventions, with a test double that never delivers.
2. Wire `SendNotification` and `RetryDelivery` to the email channel: the recipient address read from Customer & Identity's port (FIX-ID-008) at delivery time, consent, preference and suppression rechecked, an idempotency key per send.
3. Add the delivery-status webhook under `/webhooks/messaging/<provider>` through FIX-API-005 (verification, dedupe on the provider event id) and `ProcessProviderDeliveryWebhook`, recording `RecordDeliveryStatus`; bounces and complaints create suppressions.
4. After the pick and its ADR: the real adapter, its configuration section and secrets (`EMAIL_PROVIDER_*`), merged with the provider set to none in every environment; activation is a reviewed change at the owner's cue.

## Business Rules / Invariants

- No vendor SDK outside the adapter (Constitution section 14); provider ids are metadata (invariant 5).
- A timeout or ambiguous answer is never recorded as delivered (section 17).
- Email bodies follow the content-minimised templates of OD-W7-13; no address, price, safety or scope detail beyond what counsel allows.
- No SMS or push adapter is built (OD-W7-03).
- Nothing is sent to a real address before counsel's answers and the founder's go; test environments use test addresses and the provider's test mode only.

## Policy Decisions

Quiet hours and frequency (OD-W7-10, OPEN) are read from versioned configuration; with none configured, no external message is sent.

## Authorization

None for users; the webhook is authenticated by the provider's signature only.

## API Contracts

The webhook route (not part of the public API surface); no user route.

## Events Published

`NOTIFICATION_SENT`, `NOTIFICATION_DELIVERED`, `NOTIFICATION_FAILED`, `SUPPRESSION_CREATED` for the email channel (registered by FIX-ENG-004).

## Events Consumed

None new.

## Background Jobs

`SendNotification`, `RetryDelivery` (email path), `ProcessProviderDeliveryWebhook`.

## Data Changes

Configuration sections and secrets; delivery-attempt metadata; no new domain table unless the plan shows one is needed.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the FIX-DIAG-007 and FIX-API-005 records. Delivery failures reach the OD-W7-19 fallback.

## Acceptance Criteria

- [ ] The port and the test double exist; no test touches the network.
- [ ] A duplicate provider callback is applied once; an unsigned or wrongly signed callback is refused.
- [ ] A bounce or complaint creates a suppression and stops later sends to that recipient.
- [ ] With the provider set to none, no email leaves any environment (tested).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- SMS and web push (not in Wave 7).
- Marketing email (Growth, Wave 9).
- Choosing the provider (the owner's pick, OD-W7-15).

## Open Decisions

OD-W7-10, OD-W7-12, OD-W7-13, OD-W7-14, OD-W7-15 (provider not chosen).

Register: `docs/execution/wave-7/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 5 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.

> **Acceptance note 2026-11-25 (FIX-ENG-004 review m-5).** FIX-ENG-004's retry settings (`ENGAGEMENT_DELIVERY_SETTINGS` in `apps/worker/src/engagement-composition.ts`: three attempts, one minute doubling to fifteen) are engineering settings for the in-app channel, which does not fail in practice. They are not a contact cadence. How often a person may be contacted again by EMAIL after a failed delivery (attempts, spacing, and whether a retry is a fresh contact) is a product question the founder owns, decided with OD-W7-10 and counsel's OD-W7-12; this requirement must not inherit the in-app values for EMAIL. The retry rule records the settings it used under the name `engineering.in-app-delivery-retry`, which is not a governed policy.

> **Hand-off note 2026-11-27 (FIX-ID-008 plan H-1).** Customer & Identity offers the address on its facade: `createCustomerIdentityFacade({ database }).getDeliveryAddress(actor, userId, { channel: 'email' })` answers `{ userId, channel, address }`, where `address` is a string only for a `VERIFIED` address of an `ACTIVE`, not erased account and `null` in every other case. The actor must be `engagement.send-notification` or `engagement.retry-delivery` (any other is a `TypeError` before any statement). This requirement declares the Engagement port (`DeliveryAddress`, provider `customer-identity`, operation `GetDeliveryAddress`) in Engagement's manifest, adapts it in the compositions on the decision pool, reads it at each send, keeps no copy and never logs it. No address is verified anywhere until OD-ID-008-01 names a verifier, so until then every email send finds "no address". For H-3 (the requirement that adds a verifier): `VerifyContactAddress` compares the proven address with the stored one exactly (plan D-2, no case folding), so a provider that returns addresses in lower case would never verify a capitalised stored address.

> **Hand-off note 2026-11-27 (FIX-HO-017 plan, G-HO-017-2).** `PUT /api/v1/me/communication-preferences/{channel}/{topic}` accepts any channel token (FIX-ID-002 D11, unchanged), so preference rows may already be stored for `email` before this requirement switches email on; switching it on adds `email` to Customer & Identity's `SWITCHED_ON_CHANNELS` and, per G-HO-017-2's recommendation, ignores or resets the rows stored before the switch-on, for every topic including `marketing`, so that no earlier row takes effect by itself.

> **Hand-off note 2026-11-28 (FIX-ENG-006 plan, section 8): what the email switch-on change must do.** Email is merged switched off. The reviewed change that switches it on, after counsel's OD-W7-12 and OD-W7-13 answers, the address verifier (OD-ID-008-01), OD-W7-10 and the owner's go: (1) sets `EMAIL_SWITCH_ON` (`domains/engagement/src/domain/value-objects/email-switch.ts`) with the instant and the decision record; (2) adds `email` to Customer & Identity's `SWITCHED_ON_CHANNELS` and, per G-ENG-006-1, has `GetContactFacts` answer `NOT_SET` for an `email` row last changed before that instant; (3) adds `EMAIL` to the catalogue entries counsel allows, with content-free templates (OD-W7-13); (4) adds `receiveEmailDeliveryWebhook` (`POST /webhooks/messaging/resend`) to `contracts/api/openapi.yaml`; (5) decides an email retry setting, if any (acceptance note 2026-11-25); and only then sets `EMAIL_PROVIDER=resend` with the owner's sealed `EMAIL_PROVIDER_SECRET` (worker) and `EMAIL_PROVIDER_WEBHOOK_SECRET` (API) and the four named values.
