# FIX-ECO-002 - Ecosystem Platform: command/query application layer

**Status:** READY
**Wave:** 10 - Ecosystem
**Sequence:** 04 of 8 (approved, founder round 24 (2026-11-27); see `docs/execution/wave-10/execution-sequence.md`)
**Priority:** P0
**Owner:** ecosystem
**Participating domains:** Ecosystem Platform; Customer & Identity (staff permissions, through the authorization port)
**Client applications:** - (consumed by FIX-MGMT-009 and the audited staff script)
**Dependencies:** FIX-ECO-001, FIX-ECO-003, FIX-ECO-006, FIX-PLAT-005, FIX-PLAT-006, FIX-ID-005, FIX-API-003, FIX-API-004, ADR-0010, ADR-0011, ADR-0012, ADR-0014
**Required reading:** Ecosystem Platform Domain Specification (`docs/04-domains/13-ecosystem.md`), sections 7, 8, 11, 13 to 15, 18 and 24; API and Contract Specification section 18 (`/api/v1/manage/integrations`, lines 362 to 364) and section 22; Management Console Specification section 7, journey 5, and section 17; ADR-0012 (R8 to R12, R17), ADR-0014; the identity permission seed precedent `platform/database/migrations/0063_identity-engagement-permissions.sql`; the FIX-ENG-002 and FIX-COM-002 records; `docs/execution/wave-10/outline.md` (A-5, A-6, A-7, A-8); `docs/execution/wave-10/founder-decisions-needed.md`

> Early draft from the Wave 10 outline (`docs/execution/wave-10/outline.md`). **READY for planning: the owner approved the Wave 10 sequence in founder round 24 (2026-11-27) (OD-W10-01 A, OD-W10-02 A; `docs/01-business/founder-decisions/founder-round-24.md`), and the catalog edit lands in the same change.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (`FIX-ECO-001`; correction W10-C1, approved in founder round 24 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W10-nn` stub in `docs/execution/wave-10/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Expose the specification's commands and queries so a Fixora staff member can create a partner, configure an integration with a credential reference, test it against the partner through the port, activate, degrade, recover and disable it, register a webhook endpoint, grant entitlements, map external identifiers and record inbound webhooks, each authorized, idempotent, audited and written with its outbox event.

## User / Actor

A Fixora staff member holding the integration permissions (through the audited script until FIX-MGMT-009); the system actor of the inbound ingress.

## Preconditions

- Every dependency is DONE (FIX-ECO-006 is DONE after Part 1: OD-W10-03 A, founder round 24, dropped its Part 2); OD-W10-06 A and OD-W10-12 A were adopted in founder round 24.

## Primary Flow

1. Write `docs/implementation/FIX-ECO-002-plan.md` with the section 24 decision list, the permission keys and their holder (ADR-0012 R11 and R12: `platform_admin` until FIX-MGMT-001 settles OD-0012-3), and the routes added by amendment (A-5).
2. Implement the ten commands of section 7 with the handler order of section 7 (authenticate, authorize, load, version and idempotency, policy, invariants, mutate, persist with outbox), plus the commands the FIX-ECO-003 amendment adds (degrade, recover, retest, rotate credential reference).
3. Implement the six queries of section 8 as purpose-built DTOs, plus the list queries the Management journey needs (A-5); no query returns a secret or a credential value.
4. Staff routes under `/api/v1/manage/integrations` and `/api/v1/manage/partners` (A-7) under the staff factor and recent sign-in rules (ADR-0014); `TestIntegration` calls the partner through the FIX-ECO-006 port, never directly.
5. `RecordInboundWebhook` records the verified, normalized inbound event and applies its effect to `ecosystem` state only (OD-W10-10).

## Business Rules / Invariants

- Secrets are never returned after storage (section 18); a credential is set or rotated by reference only (OD-W10-06).
- A test or delivery result that is ambiguous is never recorded as success (section 17).
- An entitlement change is versioned, carries a reason and the granting staff member, and is audited (OD-W10-12).
- An inbound event changes only `ecosystem` state; no command here calls another domain's command (outline A-8).
- No core command of any other domain depends on an Ecosystem state (invariant 4).

## Policy Decisions

The OD-W10-11 health rule hook (unresolved: no automatic degrade). Any business threshold is a versioned policy value (section 14), never a constant.

## Authorization

Staff-only permission keys for every mutation and read, seeded by an identity migration (precedent `0063_identity-engagement-permissions.sql`); deny by default. Set by the plan: the key list. Negative tests in FIX-ECO-005.

## API Contracts

The `/api/v1/manage` integration and partner routes the plan adds to `contracts/api/openapi.yaml`, with stable error codes (`INTEGRATION_*`, Initial Deployment Specification error families). No `/api/v1/ecosystem` partner-facing route (OD-W10-08).

## Events Published

Written to the outbox by the commands; registered and published in FIX-ECO-004.

## Events Consumed

None.

## Background Jobs

None (FIX-ECO-004).

## Data Changes

The identity permission seed migration; any Ecosystem column the plan shows the commands need.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the specification (sections 13, 15, 19) and the FIX-ENG-002 record: idempotency keys on every mutation, aggregate version on concurrency-sensitive ones, audit on every privileged action with before and after summaries and no secret.

## Acceptance Criteria

- [ ] Every command enforces authorization, idempotency and the aggregate version, and writes its outbox row in the same transaction.
- [ ] No response, log, audit row or event contains a secret or credential value (tested).
- [ ] `TestIntegration` against the scripted partner records success, refusal and ambiguity correctly.
- [ ] An inbound webhook replay changes nothing.
- [ ] The OpenAPI contract and the domain manifest match the routes.

## Hand-off from FIX-ECO-001 (2026-11-28)

Carried from the FIX-ECO-001 review (`docs/implementation/FIX-ECO-001-plan.md`, sections 6 and 7). They add to the criteria above; nothing above is changed, and the dependencies and scope of this requirement are unchanged.

- [ ] Activate the `ecosystem-aggregate-operation` retention class: export its expiry operation from the domain, bind it in `apps/worker/src/retention.ts` and turn the class active with FD-14 statement 8's 30 days by one reviewed registry change (FIX-ECO-001 D-14, D-17; `platform/retention/src/registry.ts`). The FIX-ECO-001 retention test pins the class deferred today and cannot detect it never being activated.
- [ ] Decide and build the record of a verified inbound partner webhook (`RecordInboundWebhook`; G-ECO-001-3): no table of FIX-ECO-001 holds it. A new table arrives by expand migration with its own deferred retention class under OD-W10-07, or the plan records the reading that the mapping, catalogue-reference or checkpoint change is the record.
- [ ] Credential rotation and endpoint retirement are commands of this requirement over the FIX-ECO-001 repositories (`addCredentialReference`, `retireCredentialReference`; `webhook_endpoints` is append only, so retiring an endpoint needs an expand migration if a column is required). Every child write passes the integration version the command read.
- [ ] Resolve a credential reference only as a Railway variable name in the `INTEGRATION_SECRET_` format (G-ECO-001-1); the name is never returned with a secret, logged or audited.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Event registration and consumers (FIX-ECO-004); the failure battery (FIX-ECO-005).
- The Management screen (FIX-MGMT-009).
- A partner-facing API (OD-W10-08).

## Open Decisions

OD-W10-06, OD-W10-08, OD-W10-10, OD-W10-11, OD-W10-12, OD-W10-13.

Register: `docs/execution/wave-10/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 7 domain requirement files: plan written and recorded before it starts, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`.
