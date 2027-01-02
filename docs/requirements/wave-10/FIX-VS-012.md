# FIX-VS-012 - Partner integration/webhook flow

**Status:** IN PROGRESS
**Wave:** 10 - Ecosystem
**Sequence:** 08 of 8 (approved, founder round 24 (2026-11-27); see `docs/execution/wave-10/execution-sequence.md`). Two parts: CI, then the Management browser and Staging with a forced partner outage.
**Priority:** P0
**Owner:** ecosystem
**Participating domains:** Ecosystem Platform; Customer & Identity (staff sign-in); the domains of the homeowner journey replayed in Part 2 (unchanged)
**Client applications:** Management (Part 2); Homeowner and Technician only to replay a journey already proven (FIX-VS-004)
**Dependencies:** Part 1: FIX-ECO-001, FIX-ECO-002, FIX-ECO-003, FIX-ECO-004, FIX-ECO-005, FIX-ECO-006 (OD-W10-03 A, founder round 24: Part 2 is dropped from FIX-ECO-006 and a real partner's adapter becomes a later new row, so FIX-ECO-006 is DONE after Part 1). Part 2: FIX-MGMT-009, FIX-VS-004; live: FIX-SEC-005 (Wave 8, approved round 23, PR #447: the staff backend-for-frontend that lifts rule R-1 for `management-web`). Before any Part 2 Staging run, the Wave 8 owner actions OD-W8-13 (hostnames, Cloudflare Access and allow-lists for the staff applications) must be done.
**Required reading:** Ecosystem Platform Domain Specification (`docs/04-domains/13-ecosystem.md`); revised roadmap section 17 (the Phase K exit gate); Management Console Specification section 7, journey 5; Day-4 target architecture section 33.1; Architecture Constitution section 23; FIX-VS-001 to FIX-VS-004 records (the slice pattern and the Staging run records); `docs/execution/wave-10/outline.md`; `docs/execution/wave-10/founder-decisions-needed.md`

> Early draft from the Wave 10 outline (`docs/execution/wave-10/outline.md`). **READY for planning: the owner approved the Wave 10 sequence in founder round 24 (2026-11-27) (OD-W10-01 A, OD-W10-02 A; `docs/01-business/founder-decisions/founder-round-24.md`), and the catalog edit lands in the same change.** It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. Dependencies are the real ones (outline section 2), not the catalog's column (`FIX-ECO-001`; correction W10-C2, approved in founder round 24 and applied to the catalog). No founder, legal or commercial value is invented here: every unknown is an `OD-W10-nn` stub in `docs/execution/wave-10/founder-decisions-needed.md` with a fail-closed placeholder.

## Business Objective

Prove the Phase K exit gate: a partner integration is governed end to end, and "Partner integration failure cannot normally prevent core Fixora service fulfillment" (`docs/02-architecture/revised-roadmap.md`, section 17).

## User / Actor

A Fixora staff member administering the integration; the scripted partner; a homeowner and a technician whose journey runs during the outage; the person running the interim fallback.

## Preconditions

- Every dependency is DONE and the Wave 10 plan is approved.
- OD-W10-03 was answered A in founder round 24: the partner proved is the scripted partner; OD-W10-14 was adopted at A in founder round 24.

## Primary Flow

1. Part 1, server-side in CI against real PostgreSQL and Redis: create a partner, configure an integration with a credential reference, test, activate, grant an entitlement, register an endpoint; an entitled event becomes one signed delivery acknowledged once; an inbound webhook is verified and recorded once and a replay changes nothing; the partner forced to time out leaves the delivery `RETRYING` then `FAILED_FINAL` and reaches the fallback; degrade, recover and disable.
2. Part 2, Management browser and Staging: the same journey through FIX-MGMT-009 behind ADR-0015 and the staff factor rules; the scripted partner and the Fixora-controlled test receiver as the endpoint; a secret never visible after creation.
3. Part 2, forced outage: with the scripted partner down, a homeowner journey already proven on Staging (FIX-VS-004's book-to-dispatch path, or a later proven path) runs to completion and no core record is changed, delayed or rolled back; the failed deliveries end in a recorded manual resolution.
4. Record the evidence with the actor, time, correlation id and outcome for each step; no real partner, person or data.

## Business Rules / Invariants

- Ambiguity is never success (Constitution section 23); external outage never corrupts core workflows (invariant 4).
- Nothing about a person, a home or a job leaves Fixora (OD-W10-04 A, founder round 24).
- The run uses test data only.

## Policy Decisions

Uses the policy hooks the earlier requirements built; creates none.

## Authorization

Each actor acts only through its own session; non-staff access to the integration routes is negative-tested.

## API Contracts

No new routes.

## Events Published

None new.

## Events Consumed

Proves the FIX-ECO-004 consumer and jobs.

## Background Jobs

Proves `WebhookDeliveryRetry` and `PartnerHealthCheck`.

## Data Changes

None.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

The forced-outage run ends in the interim fallback (OD-W10-14) with its audit record.

## Acceptance Criteria

- [ ] Part 1 passes in CI on the exact head.
- [ ] Part 2 passes on Staging, through the real Management screen with no mocked server, with a recorded run.
- [ ] During the forced outage the homeowner journey completes and the core records match a run without the outage.
- [ ] No secret and no personal data appear in any recorded payload, log or screen of the run.

## Hand-off from FIX-ECO-004 (2026-12-01)

Carried from FIX-ECO-004 (`docs/implementation/FIX-ECO-004-plan.md`, decisions D-11 and D-18, and its review round 1). They add to the criteria above; the dependencies and the rest of the scope of this requirement are unchanged.

- [x] Compose a partner adapter in `fixora-worker`: `createEcosystemWorker` takes `adapters`, and the worker composes none on `main`, so until then every delivery stays `PENDING` and the delivery jobs read none of them (D-11). The outbound signing secrets are the process's `INTEGRATION_SECRET_*` variables, by name only.
  Evidence: since FIX-VS-012 Part 2b (`ab1c97cc1`) the first sentence no longer describes `main`: `fixora-worker` composes the scripted partner itself (`createStandInPartner`, `apps/worker/src/bootstrap.ts`; plan section 7), and the secret is named by its variable only. `apps/worker/src/ecosystem-schedule.integration.test.ts`, test 3, starts the worker by its own start-up code with the switch on: a waiting delivery is sent once, signed and accepted, and with `down` it is tried again. That test replaces the address lookup and the connection, so no call over the real network is proven. Passed in CI run 52978685468 on `main` at `a69a60279` (job `integration (rest)`). The switch `INTEGRATION_SCRIPTED_PARTNER` is `off` in the manifests of all three environments and refused in Production; while it is off a delivery still stays `PENDING`. Switching it on for Staging is the next item.
- [ ] Part 1 (CI) composes the scripted partner in a test composition of the worker; Part 2 (Staging) composes it by configuration and proves a health event delivered and acknowledged, and the forced outage ending `RETRYING`, then `FAILED_FINAL` with `WEBHOOK_DELIVERY_FAILED` and one attention item, on the integration lane, with no core consumer delayed.

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- A real partner (OD-W10-03 A, founder round 24); Production.
- A partner-facing pull API (OD-W10-08).

## Open Decisions

OD-W10-03, OD-W10-04, OD-W10-13, OD-W10-14.

Register: `docs/execution/wave-10/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the FIX-VS-001 to FIX-VS-004 slices: plan written and recorded before it starts, Part 1 in CI, Part 2 on Staging with its run record, independent review at the tier the plan assigns, completion record. DONE only by the reconciliation after merge to `main`.

## Implementation

Part 1 (server side, CI) is built: `apps/api/src/vs-012-partner-integration.integration.test.ts`, recorded in `docs/implementation/FIX-VS-012-plan.md` section 6 with its three deviations (D-1a, D-2a, D-7a). Part 2 is built up to the Staging run (2026-12-28), recorded in the same section and in section 7:

- **Part 2a (#1067), tests only:** a partner outage beside a real visit in the browser, through the real Management app, and the integration jobs on the worker's own schedule.
- **Part 2b (#1068):** a test partner and its receiver in the deployed programs, behind `INTEGRATION_SCRIPTED_PARTNER`. It is `off` in every environment and refused in Production.

**Still open:** the recorded run on Staging, with a forced outage and a check for secrets and personal data (`docs/runbooks/partner-staging-run.md`). Its gates are in the plan's section 1. No acceptance criterion about Part 2 and not the second hand-off box is ticked before that run is recorded and reviewed. The first hand-off box, the adapter, rests on CI alone.
