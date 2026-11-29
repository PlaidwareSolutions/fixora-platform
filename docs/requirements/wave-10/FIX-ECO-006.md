# FIX-ECO-006 - Integrations: partner port, scripted fake partner, inbound webhook ingress and signed outbound transport

**Status:** IN PROGRESS
**Wave:** 10 - Ecosystem
**Sequence:** 03 of 8 (approved, founder round 24 (2026-11-27); see `docs/execution/wave-10/execution-sequence.md`). Merges before FIX-ECO-002 is planned for build. OD-W10-03 was answered A (a scripted partner only), so Part 2 (a real partner's adapter) is dropped from this row: a real partner's adapter becomes a later new row when a partner exists, and FIX-ECO-006 is DONE after Part 1. Dependants (FIX-ECO-002, 004, 005, FIX-VS-012) depend on this row. May run beside FIX-ECO-003.
**Priority:** P0
**Owner:** platform
**Participating domains:** - (platform capability used by Ecosystem)
**Client applications:** -
**Dependencies:** FIX-PLAT-001, FIX-PLAT-003, FIX-PLAT-008, FIX-API-005, FIX-EVT-004, FIX-DATA-007, FIX-SEC-001; OD-W10-09, OD-W10-10 (both adopted A, founder round 24 (2026-11-27))
**Required reading:** `platform/adapters/README.md` (the convention: the port lives in a platform capability, lines 20 to 24); `platform/webhooks/src/verifier.ts` (the `integrations` namespace); `apps/api/src/routes/payments-webhook.ts` and the FIX-COM-006 requirement and plan (the precedent); `apps/ai-worker/src/analysis/real-provider/anthropic.ts` (lines 41 and 163 to 166: the only outbound call on `main`, to a fixed address, behind an injected `fetch` seam that is required under a test runner; the precedent for this row's fetch seam and no-network guard); the FIX-API-005 plan (D2 and the business-record rule); `platform/retention/src/registry.ts` (`webhook-receipt-marker`); Ecosystem Platform Domain Specification sections 6, 11, 16 to 18; API and Contract Specification sections 22 and 23; Architecture Constitution sections 14 and 23; ADR-0019; `docs/execution/wave-10/outline.md` (G-3, G-13); `docs/execution/wave-10/founder-decisions-needed.md`

> Draft added with correction W10-C3 (`docs/execution/wave-10/outline.md` section 8), approved in founder round 24 (2026-11-27) (OD-W10-01 A; `docs/01-business/founder-decisions/founder-round-24.md`); the catalog row is added in the same change. **READY for planning.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. No founder, legal, commercial or vendor value is invented here: every unknown is an `OD-W10-nn` stub in `docs/execution/wave-10/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Give Ecosystem a partner-independent integrations capability: a port for calling a partner and verifying its callbacks, a scripted fake partner every test runs against, the `/webhooks/integrations/<partner>` ingress and a signed outbound delivery transport that refuses unsafe destinations, so Ecosystem never imports a partner SDK or opens a raw socket.

## User / Actor

Engineers and the Ecosystem domain; a partner system calling Fixora back; Fixora's worker calling a partner.

## Preconditions

- Every dependency is DONE; OD-W10-09 and OD-W10-10 were adopted at option A in founder round 24 (2026-11-27).
- No real partner: OD-W10-03 was answered A (a scripted partner only; no agreement, no spend, no counsel work).

## Primary Flow

1. Write `docs/implementation/FIX-ECO-006-plan.md`: the package (a new platform capability beside `platform/payments`), the port's methods (for example `testConnection`, `deliver`, `verifyInbound`, `fetchCatalogPage`), whether ADR-0019's write-before-send rule applies to deliveries as is or needs its own decision record, and the named engineering settings for timeout, retry count and backoff (OD-W10-09).
2. Part 1: the port, a scripted fake partner (scriptable answers: success, refusal, timeout, lost answer, duplicate callback, slow answer), a Fixora-controlled test receiver for Staging, the per-partner verifier for `/webhooks/integrations/<partner>` on the FIX-API-005 framework, and the outbound transport.
3. Part 1: compose the ingress so that without a composed partner every delivery under `/webhooks/integrations/` is refused as not found before any statement, as the payments ingress does (`apps/api/src/routes/payments-webhook.ts:37-52`).
4. (Dropped, OD-W10-03 A, founder round 24 (2026-11-27).) A real partner's adapter behind the same port is a later new row, asked when a partner exists.
5. Part 1: the plan names where the Staging test receiver lives (no new Railway service, OD-W10-16; reached through its public HTTPS address with no guard exception).

## Business Rules / Invariants

- Only an adapter imports a partner SDK or speaks a partner's protocol (Constitution section 14; invariant 1).
- Every vendor or network failure becomes a `providerFailure`; a timeout or lost answer is ambiguous, never success (Constitution section 23).
- The transport sends only HTTPS, refuses unsafe destinations after DNS resolution, follows no redirect, and enforces a timeout (outline G-13; OD-W10-09). The destination rules are in "Outbound destination guard" below.
- Every outbound request is signed and carries a stable delivery id (API spec section 23); the signing rules are in "Signing and secrets" below.
- An inbound delivery is verified before any statement and deduplicated by the partner's event id; the business record is Ecosystem's (`RecordInboundWebhook`, FIX-ECO-002), not this package's (FIX-API-005 plan, line 22).
- No secret appears in a log, error, metric or response (`SecretValue`, `platform/config/src/secret.ts`).
- The transport takes its `fetch` (or dispatcher) as an injected seam and refuses to build without one under a test runner, as the AI worker's provider does (`apps/ai-worker/src/analysis/real-provider/anthropic.ts:163-166`); no test reaches the network.

### Outbound destination guard

- **Refused address ranges**, checked on every resolved address, IPv4 and IPv6: private (10/8, 172.16/12, 192.168/16), loopback (127/8, ::1), link-local (169.254/16, IPv6 fe80::/10), IPv6 unique local fc00::/7, carrier-grade NAT 100.64/10, the unspecified addresses 0.0.0.0 and ::, multicast (224/4, ff00::/8), broadcast 255.255.255.255, and the reserved and documentation ranges; an IPv4-mapped IPv6 address (::ffff:0:0/96) is judged by the IPv4 address it carries. The plan records the exact list and its test table.
- **Refused host names:** `*.railway.internal`, single-label names, and any internal host name the plan lists (for example `localhost` and the names of Fixora's own services), refused before resolution.
- **Port 443 only**; any other explicit port is refused.
- **TLS verification is mandatory**; no option, setting or environment variable turns it off.
- **A response body cap**: the transport reads at most a named engineering limit of the answer and stops; the value is set by the plan (OD-W10-09), not a governed policy.
- **Proxy environment variables are ignored** (`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` and their lower-case forms): the transport never routes through a proxy it was not composed with.
- **DNS rebinding:** the transport connects to the address it checked, not to a second resolution of the name: the resolved address is pinned for the connection (for example an `undici` dispatcher whose `connect.lookup` returns only the checked address; whether `undici` becomes a direct dependency is the plan's), with the original host name kept for TLS server-name checking. The destination is validated twice: when staff register the endpoint, and again at every send.
- **The Staging test receiver** is reached through its public HTTPS address, through the same guard, with no exception, allow-list entry or test-only bypass in the guard. It adds no new Railway service (OD-W10-16) and no spend; the plan names where it lives.
- **The scripted partner is refused at composition in Production**: a Production composition that names the scripted fake partner or the test receiver fails at start, with a test.

### Signing and secrets

- **Outbound signature:** an HMAC over the timestamp, the delivery id and the body together, so none of the three can be changed or replayed alone; the receiver can check the timestamp against a tolerance and deduplicate by the delivery id.
- **Separate secrets each way:** the secret that signs Fixora's outbound deliveries to a partner is never the secret that verifies that partner's inbound deliveries.
- **Rotation:** during a rotation two secrets are valid at once (the old and the new), on both sides, until the old one is retired; how long the overlap lasts is a named engineering setting the plan sets (secret storage is OD-W10-06).
- **Inbound verification** uses the verifier contract of `platform/webhooks/src/verifier.ts:76-83`: signatures compared with `signaturesEqual`, never `===`; no delivery accepted without a signature; the adapter's own timestamp tolerance.
- **Inbound deduplication:** the receipt marker is scoped by the webhook namespace (`integrations`) and the partner label, so two partners' event ids never collide; the dedupe window is longer than the timestamp tolerance, so a replay inside the tolerance is always caught.

### Retry safety (departure from ADR-0019, stated)

Redelivering an outbound webhook with the same stable delivery id is safe under retry (Architecture Constitution section 10, rule 4: "Important integration mutations MUST be safe under retry"), because the receiver deduplicates by that id. Outbound deliveries therefore **depart from ADR-0019's rule that a provider call is never repeated blind**: that rule covers payment-provider calls, where a repeat can move money; a webhook delivery is retried with the same delivery id under the retry settings of OD-W10-09. A timeout or lost answer is still never success (Constitution section 23): it leaves the delivery `RETRYING`, never `ACKNOWLEDGED`.

### Delivery state edges this row needs (proposed amendment A-2, recorded with W10-C8 and built by FIX-ECO-003)

- `PENDING -> FAILED_FINAL` for a pre-send refusal (the destination guard refuses the address, the endpoint or integration is not deliverable): nothing is sent, so the delivery never passes through `SENT`.
- A delivery refused because the integration is disabled leaves no receipt marker and is not counted as an attempt.

## Policy Decisions

None. Timeouts and retry settings are named engineering settings recorded by the plan (OD-W10-09), not a governed policy.

## Authorization

The ingress is authenticated by the partner verifier only (`signature` route kind), never by a bearer credential.

## API Contracts

`/webhooks/integrations/<partner>` (API spec section 22), outside `/api/v1`, not versioned by the API's scheme, as FIX-API-005 decided. The OpenAPI change is set by the plan.

## Events Published

None.

## Events Consumed

None.

## Background Jobs

None of its own; FIX-ECO-004's `WebhookDeliveryRetry` and `PartnerHealthCheck` call the port.

## Data Changes

None expected in Part 1, unless the plan's answer on ADR-0019 adds a call record (as ADR-0019 PC-2 did for payments). Configuration sections and secrets per OD-W10-06.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the FIX-COM-006, FIX-PLAT-008 and FIX-API-005 records. The plan states whether this requirement binds the first webhook provider and so changes the `webhook-receipt-marker` retention class (W10-C9).

## Acceptance Criteria

- [ ] The port and the scripted fake exist; no test touches the network.
- [ ] A duplicate inbound delivery is applied once; an unsigned, wrongly signed, stale or unknown-partner delivery is refused before any statement.
- [ ] With no partner composed, every delivery under `/webhooks/integrations/` is refused (tested).
- [ ] The transport refuses an `http://` URL, a port other than 443, every refused range of the destination guard (one test per range, IPv4-mapped IPv6 included), a refused host name, an address that resolves to a refused one, a redirect, and a body over the cap (tested).
- [ ] A name that resolves to a public address when checked and to a refused one on a second lookup is connected to the checked address only (DNS rebinding test); the guard runs at registration and at send.
- [ ] Proxy environment variables do not change the route; TLS verification cannot be turned off (tested).
- [ ] A Production composition naming the scripted partner or the test receiver fails at start (tested).
- [ ] The outbound signature covers timestamp, delivery id and body; changing any one fails verification; inbound and outbound secrets are distinct; both secrets verify during a rotation overlap (tested).
- [ ] The same inbound event id from two partners is recorded once per partner; a replay inside the tolerance is refused as a duplicate (tested).
- [ ] A pre-send refusal ends the delivery `FAILED_FINAL` from `PENDING`; a delivery refused because the integration is disabled leaves no receipt marker (tested).
- [ ] A timeout and a lost answer are reported as ambiguous, never as delivered (tested).
- [ ] No secret appears in any log or error produced by the tests.

## Hand-off from FIX-ECO-001 (2026-11-28)

Carried from the FIX-ECO-001 review (`docs/implementation/FIX-ECO-001-plan.md`, sections 6 and 7). They add to the criteria above; nothing above is changed, and the dependencies and scope of this requirement are unchanged.

- [ ] The destination guard and every server-side request forgery rule of this requirement apply to `ecosystem.webhook_endpoints.url`, at registration and at send. FIX-ECO-001 holds only a storage rule (https, a host with no user information, optional `:443`, no query or fragment, at most 2048 characters); it checks no address range, DNS answer or redirect.
- [ ] Credential rotation overlap (two valid secrets at once) uses the FIX-ECO-001 references: several unretired references of one purpose may exist, each naming its own `INTEGRATION_SECRET_*` variable; the overlap length is this requirement's named setting.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The Ecosystem business records, commands and jobs (FIX-ECO-001 to 005).
- Choosing a partner (OD-W10-03) or a secrets service (OD-W10-06).
- A partner-facing pull API (OD-W10-08).

## Open Decisions

OD-W10-03 (answered A: Part 2 dropped), OD-W10-06, OD-W10-09, OD-W10-10.

Register: `docs/execution/wave-10/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 6 FIX-COM-006 requirement: plan written and recorded before it starts, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`; OD-W10-03 was answered A (founder round 24 (2026-11-27)): Part 2 is dropped from this row (a real partner's adapter becomes a later new row) and FIX-ECO-006 is DONE after Part 1.
