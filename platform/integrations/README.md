# @fixora/platform-integrations

The integrations capability of the Fixora platform, created by **FIX-ECO-006** (plan
`docs/implementation/FIX-ECO-006-plan.md`). Server-only and vendor-neutral: no partner SDK and no
third-party module. Only a scripted partner exists (OD-W10-03 A, founder round 24); a real partner's
adapter is a later row.

| Item         | Value                                                                                                                                        |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Directory    | `platform/integrations`                                                                                                                      |
| Entry points | `@fixora/platform-integrations` (port, guard, transport, signing, keyring, secrets, settings, composition check) and `./scripted` (the fake) |
| Preset       | `@fixora/tsconfig/node.json`                                                                                                                 |
| Authority    | Constitution sections 10, 14, 23; Ecosystem specification sections 6, 11, 16 to 18; API spec sections 22, 23; OD-W10-06, 09, 10 A            |

## What it holds

- **`PartnerPort`**: `testConnection`, `deliver`, `fetchCatalogPage` and the partner's `inboundVerifier`. Ecosystem calls a partner only through it, so it never imports a partner SDK or opens a socket.
- **The scripted partner** (`./scripted`, adapter key `scripted-partner`): scripted success, refusal, timeout, lost answer and slow answers, and signed duplicate callbacks. Composable in Development and Staging; `assertPartnerComposition` refuses it, and the test receiver `fixora-test-receiver`, in Production.
- **The `fixora-v1` signing scheme** both ways: headers `fixora-webhook-id`, `fixora-webhook-timestamp`, `fixora-webhook-signature: v1=<hex>[ v1=<hex>]`, HMAC-SHA256 over `<timestamp>.<delivery id>.<body>`. `createSignedWebhookVerifier` checks it (tolerance `INBOUND_TIMESTAMP_TOLERANCE_SECONDS`, `signaturesEqual`).
- **Keyrings**: one secret, or two during a rotation; both valid until the newer one has been active for `INTEGRATION_SECRET_ROTATION_OVERLAP_MS` (7 days). `assertDistinctKeyrings` keeps inbound and outbound secrets apart.
- **Secrets by variable name** (`resolveIntegrationSecret`): only `INTEGRATION_SECRET_*` names (the FIX-ECO-001 format) can be read, so a stored name never reaches a platform secret.
- **The outbound transport** (`createOutboundTransport` over injected seams; `createSystemTransport` for a deployable). One `send` is one attempt: pre-send refusals (`REFUSED_BEFORE_SEND`, no attempt counted), the destination guard at send, the signature, one POST to the pinned address, and an outcome (`ACKNOWLEDGED` only on a 2xx within the deadline and the cap; a timeout or a lost answer is `AMBIGUOUS`). `deliveryStateAfter` maps an outcome onto the `WebhookDelivery` states.
- **The destination guard** (`checkDestination`, `checkEndpoint`): HTTPS on port 443 only; no user information, query or fragment; refused host names before resolution; every resolved address checked against the refused ranges (IPv4-mapped IPv6 judged by its IPv4 address); the first checked address pinned for the connection. TLS verification, no proxy and no redirect are fixed in code.
- **Named engineering settings** (`OUTBOUND_DELIVERY_SETTINGS`): timeout 10 s, 6 attempts, backoff 1 min, 5 min, 30 min, 2 h, 6 h; request body at most 256 KiB, answer read at most 64 KiB.

## Tests and the no-network guard

`src/test-support/no-network.ts` is the Vitest setup file: every DNS lookup of a name, and every
connection to a non-loopback address, throws for the whole run. The requester's live tests connect
only to loopback servers they start.

```text
pnpm --filter @fixora/platform-integrations test
pnpm --filter @fixora/platform-integrations typecheck
pnpm --filter @fixora/platform-integrations lint
```
