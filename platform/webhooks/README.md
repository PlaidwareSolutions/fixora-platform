# @fixora/platform-webhooks

The inbound webhook foundation of **FIX-API-005**. A provider (payments, identity, messaging, a partner) calls Fixora back when something happens on its side. This package defines how such a delivery is proven to come from that provider and what it becomes once proven. The API's pipeline uses it and deduplicates the delivery through `receiveOnce` of `@fixora/platform-idempotency`. The implementation record is `docs/implementation/FIX-API-005-plan.md`.

Server-only and vendor-neutral. It selects no provider, imports no SDK, reads no configuration, opens no transaction and mounts no route.

## What it provides

- **`WebhookVerifier`**, the port a provider adapter implements (FIX-PLAT-008 conventions). `verify({ rawBody, header }, context)` checks the delivery by the provider's own scheme, headers, secret and timestamp tolerance, all of which belong to the adapter. It returns a `VerifiedWebhook`: the provider's event id, its event type and the payload normalised for the owning domain (Constitution section 14.5).
- **Three codes**, owned by FIX-API-005:

  | Code                           | Category   | Status         | When                                                                                                  |
  | ------------------------------ | ---------- | -------------- | ----------------------------------------------------------------------------------------------------- |
  | `WEBHOOK_SIGNATURE_INVALID`    | AUTH       | 401            | the signature is missing, malformed, wrong or expired; the answer never says which                    |
  | `WEBHOOK_PAYLOAD_INVALID`      | VALIDATION | 400            | verified bytes that yield no usable event id or type                                                  |
  | `WEBHOOK_DELIVERY_IN_PROGRESS` | CONFLICT   | 409, retryable | another request is applying this provider event right now; raised by `receiveOnce` instead of waiting |

  Anything else an adapter throws is an unexpected failure, which the provider retries.

- **Namespaces and paths.** `WEBHOOK_NAMESPACES` is `payments`, `identity`, `messaging` and `integrations` (API & Contract Specification section 22). `webhookPath(namespace, provider)` gives `/webhooks/<namespace>/<provider>` and `webhookSource` gives `<namespace>.<provider>`, the source receipt markers are stored under. A provider label is a lower-case path segment of at most 64 characters.
- **`readVerifiedWebhook`** checks what a verifier returned. An event id is 1 to 255 visible ASCII characters, an event type follows `WEBHOOK_EVENT_TYPE_PATTERN`, and the payload must be plain JSON (no date, bigint, class instance or non-finite number; at most 64 levels deep). Anything else is `WEBHOOK_PAYLOAD_INVALID`.
- **`verifyDelivery(verifier, delivery, context)`** (FIX-COM-006 review C2) runs the verifier, checks its result with `readVerifiedWebhook` and registers the frozen event, so a consumer can recognise with `isVerifiedWebhook` an event a verifier really produced. The API pipeline is its one production caller.
- **Helpers.** `signaturesEqual` compares in constant time and never matches an empty expected value. `hmacSha256` is the primitive most provider schemes build on. `bodyFingerprint` is the SHA-256 of the raw body that the receipt marker keeps.
- **`@fixora/platform-webhooks/testing`** (test files only, enforced by lint): `createTestWebhookVerifier({ secret })` with a made-up scheme (hex HMAC-SHA256 of the body in `x-test-signature`, JSON body `{ id, type, data }`) and `signTestWebhook`. It is not a provider's scheme and is never composed by a deployable.

## Rules for an adapter

- Compare signatures with `signaturesEqual`, never with `===`. A delivery without a signature is refused.
- Enforce the provider's timestamp tolerance, if its scheme has one, from the adapter's own configuration. No tolerance is invented here.
- Return the provider's own event id. Deduplication keys on it.
- Never put the signature, a secret or a header value into the verified event, an error or a log.
- Read the signing secret through `@fixora/platform-config` as a `.secret()` field of the adapter's own section, added when the provider is selected.

## Boundaries

- No provider, scheme, header name, secret or tolerance is chosen (Architecture Constitution section 33). Each arrives with the adapter of the requirement that selects the provider.
- No record of a provider event is kept here. The receipt marker is `@fixora/platform-idempotency`'s. The business record (`RecordProviderEvent`, `RecordInboundWebhook`, `RecordDeliveryStatus`) is the owning domain's, written by its handler.
