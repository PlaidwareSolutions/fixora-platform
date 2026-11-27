# FIX-ECO-006 - Integrations: partner port, scripted fake partner, inbound webhook ingress and signed outbound transport

**Status:** DRAFT (proposed row; exists only if the founder approves correction W10-C3)
**Wave:** 10 - Ecosystem
**Sequence:** 03 of 8 (PROPOSED 2026-11-27; see `docs/execution/wave-10/execution-sequence.md`). Two parts: Part 1 (port, fake, ingress, transport) before FIX-ECO-002 is planned for build; Part 2 (a real partner's adapter) only if OD-W10-03 names a real partner. May run beside FIX-ECO-003.
**Priority:** P0
**Owner:** platform
**Participating domains:** - (platform capability used by Ecosystem)
**Client applications:** -
**Dependencies:** FIX-PLAT-001, FIX-PLAT-003, FIX-PLAT-008, FIX-API-005, FIX-EVT-004, FIX-DATA-007, FIX-SEC-001; OD-W10-03 (Part 2 only)
**Required reading:** `platform/adapters/README.md` (the convention: the port lives in a platform capability, lines 20 to 24); `platform/webhooks/src/verifier.ts` (the `integrations` namespace); `apps/api/src/routes/payments-webhook.ts` and the FIX-COM-006 requirement and plan (the precedent); the FIX-API-005 plan (D2 and the business-record rule); `platform/retention/src/registry.ts` (`webhook-receipt-marker`); Ecosystem Platform Domain Specification sections 6, 11, 16 to 18; API and Contract Specification sections 22 and 23; Architecture Constitution sections 14 and 23; ADR-0019; `docs/execution/wave-10/outline.md` (G-3, G-13); `docs/execution/wave-10/founder-decisions-needed.md`

> Draft added with proposed correction W10-C3 (`docs/execution/wave-10/outline.md` section 8). **DRAFT, not READY: the row does not exist until the founder approves W10-C3 in the Wave 10 round (OD-W10-01).** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. No founder, legal, commercial or vendor value is invented here: every unknown is an `OD-W10-nn` stub in `docs/execution/wave-10/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Give Ecosystem a partner-independent integrations capability: a port for calling a partner and verifying its callbacks, a scripted fake partner every test runs against, the `/webhooks/integrations/<partner>` ingress and a signed outbound delivery transport that refuses unsafe destinations, so Ecosystem never imports a partner SDK or opens a raw socket.

## User / Actor

Engineers and the Ecosystem domain; a partner system calling Fixora back; Fixora's worker calling a partner.

## Preconditions

- Every Part 1 dependency is DONE; OD-W10-09 and OD-W10-10 are decided or adopted.
- Part 2 only: OD-W10-03 names a real partner, its agreement exists and OD-W10-06 holds its secret.

## Primary Flow

1. Write `docs/implementation/FIX-ECO-006-plan.md`: the package (a new platform capability beside `platform/payments`), the port's methods (for example `testConnection`, `deliver`, `verifyInbound`, `fetchCatalogPage`), whether ADR-0019's write-before-send rule applies to deliveries as is or needs its own decision record, and the named engineering settings for timeout, retry count and backoff (OD-W10-09).
2. Part 1: the port, a scripted fake partner (scriptable answers: success, refusal, timeout, lost answer, duplicate callback, slow answer), a Fixora-controlled test receiver for Staging, the per-partner verifier for `/webhooks/integrations/<partner>` on the FIX-API-005 framework, and the outbound transport.
3. Part 1: compose the ingress so that without a composed partner every delivery under `/webhooks/integrations/` is refused as not found before any statement, as the payments ingress does (`apps/api/src/routes/payments-webhook.ts:43-46`).
4. Part 2 (conditional): the named partner's adapter behind the same port, switched off until the founder's go-ahead.

## Business Rules / Invariants

- Only an adapter imports a partner SDK or speaks a partner's protocol (Constitution section 14; invariant 1).
- Every vendor or network failure becomes a `providerFailure`; a timeout or lost answer is ambiguous, never success (Constitution section 23).
- The transport sends only HTTPS, refuses private, loopback and link-local destinations after DNS resolution, follows no redirect, and enforces a timeout (outline G-13; OD-W10-09).
- Every outbound request is signed with the endpoint's secret over the body and a timestamp and carries a stable delivery id (API spec section 23).
- An inbound delivery is verified before any statement and deduplicated by the partner's event id; the business record is Ecosystem's (`RecordInboundWebhook`, FIX-ECO-002), not this package's (FIX-API-005 plan, line 22).
- No secret appears in a log, error, metric or response (`SecretValue`, `platform/config/src/secret.ts`).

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
- [ ] The transport refuses an `http://` URL, a private or loopback address, an address that resolves to one, and a redirect (tested).
- [ ] A timeout and a lost answer are reported as ambiguous, never as delivered (tested).
- [ ] No secret appears in any log or error produced by the tests.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- The Ecosystem business records, commands and jobs (FIX-ECO-001 to 005).
- Choosing a partner (OD-W10-03) or a secrets service (OD-W10-06).
- A partner-facing pull API (OD-W10-08).

## Open Decisions

OD-W10-03 (Part 2), OD-W10-06, OD-W10-09, OD-W10-10.

Register: `docs/execution/wave-10/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 6 FIX-COM-006 requirement: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`; Part 1 may merge alone and the row stays IN PROGRESS while Part 2 is owed, unless OD-W10-03 removes Part 2.
