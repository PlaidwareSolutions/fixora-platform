# FIX-VS-001 - Account + Property end-to-end

**Status:** DONE  
**Wave:** 1 - Identity + Property + Policy  
**Sequence:** 21 of 21  
**Priority:** P0  
**Owner:** customer-identity/home-intelligence  
**Participating domains:** Customer & Identity; Home Intelligence; Trust & Risk (policy evaluated on the path, through its public interface per ADR-0011); platform capabilities on the path (`platform/auth`, `platform/audit`, `platform/outbox`, `platform/queues`, `platform/idempotency`, `platform/observability`)  
**Client applications:** Homeowner (`apps/homeowner`); deployables `fixora-api` and `fixora-worker`  
**Dependencies:** FIX-ID-001, FIX-HOME-001, FIX-ID-004, FIX-HOME-004, FIX-HOME-006, FIX-HO-002, FIX-HO-003, ADR-0011 Cross-domain call pattern  
**Required reading:** Wave 1 execution sequence (`docs/execution/wave-1/execution-sequence.md`, entry gates, exit gate and "Wave 2 Readiness"); the Wave 1 readiness proof (`docs/execution/wave-0/execution-sequence.md`, "Wave 1 Readiness Proof", and its suite from PR #145); Architecture Constitution sections 5, 6, 10, 16, 21, 22 and 23; Homeowner App Specification sections 7 "Onboard Home", 21 and 22; Customer & Identity and Home Intelligence Domain Specifications (sections 5 to 11); `apps/api/README.md`; `apps/worker/README.md`; `scripts/railway/smoke.mjs` and `deploy/railway/README.md`; FD-01 (statements 5 to 7); FD-14 (statements 1 to 3, "Waitlist entries"); ADR-0011 Cross-domain call pattern; the ADR that records the identity provider choice; `docs/requirements/wave-1/FIX-HO-001.md` to `FIX-HO-003.md`, `FIX-ID-004.md`, `FIX-HOME-004.md`, `FIX-HOME-006.md`

## Business Objective

Prove that a homeowner can sign up, create a household and add their home, and that the platform pattern holds for a real business journey across three domains, two deployables and the browser: authorization server-side, state changed only by the owning domain, the event written through the outbox in the same transaction, consumed once by another domain in the worker, audited by internal identifier, and traceable by one correlation identifier from the browser to the worker.

The run on Staging is the Wave 2 readiness evidence (Wave 1 execution sequence, "Wave 2 Readiness").

## User / Actor

- A new homeowner inside an open zone of the placeholder market.
- A new homeowner outside every open zone (the waitlist path).
- A second homeowner in another household (the negative paths).
- The worker as the system actor that dispatches and consumes `PROPERTY_CREATED`.

## Preconditions

- Every dependency is DONE on `main`, and the readiness proof suite of PR #145 passes on `main`.
- The placeholder market of FIX-HOME-006 is seeded in each environment the slice runs in, with empty coverage and a closed region. The run therefore opens coverage for itself:
  - in CI, a `platform_admin` test user sets fixture coverage and opens the region through the FIX-HOME-006 privileged commands;
  - on Staging, a `platform_admin` sets synthetic coverage that is marked as test data and is not a pilot ZIP code, opens the region for the run, and closes it and removes the coverage afterwards, with the owner's approval (OD-VS-001-03).
  No pilot ZIP code is used anywhere (FD-01 F-4).
- **CI run:** the API is composed with the test provider of `@fixora/platform-auth/testing` in the test composition only; PostgreSQL and Redis are the CI services.
- **Staging run:** the identity provider founder round is held, its ADR is Accepted, the provider adapter is deployed (FIX-HO-001), and Staging test identities exist (Open Decisions, OD-VS-001-01 and -02).

## Trigger

All dependencies merge. The CI run is part of every later CI run; the Staging run is executed once at delivery and again whenever the owner or a later wave asks for readiness evidence.

## Primary Flow

1. In the homeowner app, a new person signs in, is registered, accepts the terms and creates a household (FIX-HO-001).
2. They enter an address inside an open zone; the zone check answers "served" (FIX-HO-002, FIX-HOME-006).
3. They create the property. In one transaction the API commits the property, its audit row and the `PROPERTY_CREATED` outbox row (FIX-HOME-002, FIX-HOME-004, FIX-HOME-005); the household's access to the property is established by Customer & Identity per ADR-0011.
4. The worker's dispatcher publishes the outbox row to the queue; the Customer & Identity consumer of FIX-ID-004 consumes it once under `consumeOnce`, records its processed marker and applies its effect, the household grant (ADR-0011 option P-a). Until the grant arrives, a read of the new property answers 404 and the app retries for a bounded time (FIX-HO-002, FIX-HO-003). This requirement measures the time from creation to grant in CI and on Staging and records the bound the clients use (ADR-0011: "FIX-VS-001 sets the bound").
5. They add one piece of equipment in the optional step and open the dashboard, which shows it as user-provided (FIX-HO-003).
6. Every hop carries the same `correlation_id`: the browser's `x-correlation-id`, the API response and its log line, the audit row, the outbox row and its envelope, the queued job, and the worker's per-event log line and processed marker.

## Alternative Flows

- **Out of area.** A second new person enters an address outside every open zone and is offered the waitlist; no service is offered for that address (FD-01 statement 7). Joining needs the separate waitlist consent (FD-14, "Waitlist entries"), the fifth FD-14 consent type decided by the founder on 2026-11-02 (OD-0011-3): the person grants it and then joins. They may also create the property record for that address, which carries no market (OD-HOME-006-01, decided 2026-11-02).
- **Retry.** The property creation request is repeated with the same `Idempotency-Key` after a forced client timeout; the result is replayed.
- **Redelivery.** The same `PROPERTY_CREATED` event is delivered to the consumer twice; the second delivery has no effect.

## Failure Flows

The slice runs these negative paths and asserts the stated outcome:

- Anonymous property creation: 401; no audit row and no outbox row written.
- Authenticated without the permission: 403; no row of any kind written.
- The second homeowner requests the first homeowner's property: 404, identical to a missing property.
- The worker is stopped while the property is created: the outbox row stays pending and is delivered once the worker restarts; nothing is lost and nothing is duplicated.
- The consumer fails once on its first attempt (test fault injection): the event is retried and applied once.

## Owned / Referenced Entities

No entity is added. The slice exercises `User`, `Household`, `HouseholdMember`, `PropertyAccessGrant`, `Consent` and `TermsAcceptance` (Customer & Identity) and `Property`, `Address`, `Market`, `Community`, `Equipment`, `ProvenanceRecord` and the waitlist entry (Home Intelligence), plus `platform.audit_events`, `platform.outbox_events` and `platform.idempotency_records`.

## State Transitions

None added. Observed: account and household creation (FIX-ID-003), property `DRAFT -> ACTIVE` where the domain defines it (FIX-HOME-003), consent `NOT_GRANTED -> GRANTED` for the waitlist consent, outbox row pending to delivered, consumer marker absent to processed.

## Business Rules / Invariants

- Each domain writes only its own schema (`identity`, `home`); the slice proves no cross-domain table write happens on the path (architecture suite plus the per-step row checks).
- The state change and its outbox row commit in one transaction, or neither does (Constitution section 6).
- A duplicate delivery creates no duplicate effect (Constitution section 10.7).
- The audit actor is the internal user identifier, never the provider subject (FD-14 statement 3).
- The event envelope's `market_id` is the seeded placeholder market's identifier; no market, community or ZIP constant exists in code (FD-01).
- Assertions read platform and domain rows read-only; the test never writes a domain table directly. Fixture data is created through domain operations.

## Policy Decisions

No policy is added. Where a Wave 1 policy is evaluated on the path (ADR-0010), the slice asserts that its decision record names the policy name and version. No threshold is introduced.

## Authorization

- **Actor:** the homeowners above; the anonymous caller; the worker as system actor for consumption.
- **Permission:** as FIX-ID-005 and FIX-HOME-005 declare, in the ADR-0012 vocabulary.
- **Resource relationship:** household membership and property access through Customer & Identity.
- **Negative cases:** 401, 403 with nothing written, and 404 for another household's property, each asserted with a database check that no row was written.

## API Contracts

No operation is added. The slice calls only operations published in `contracts/api/openapi.yaml` by FIX-ID-002, FIX-HOME-002 and FIX-HOME-006, through `@fixora/api-client`.

- **Idempotency:** the property creation retry replays with `idempotency-replayed: true`.
- **Expected version/concurrency:** a stale `expected_version` on one versioned operation on the path answers `VERSION_CONFLICT` and overwrites nothing.

## Events Published

- **Event:** `PROPERTY_CREATED`, version as registered by FIX-HOME-004; plus the Customer & Identity events on the path (FIX-ID-004).
- **Payload:** as registered; the slice asserts the envelope fields `event_id`, `correlation_id`, `causation_id` and `market_id`.
- **Outbox required:** yes; asserted in the same transaction as the state change.

## Events Consumed

- **Event:** `PROPERTY_CREATED`, by the Customer & Identity consumer of FIX-ID-004.
- **Consumer behavior:** as FIX-ID-004 defines; the slice asserts the effect is visible through a Customer & Identity query.
- **Dedupe:** `consumeOnce` processed marker (FIX-EVT-004); a second delivery is a no-op.

## Background Jobs

- **Job:** the outbox dispatcher (FIX-EVT-003) and the consumer of FIX-ID-004, in `fixora-worker`.
- **Queue:** `core-jobs` (`platform/queues/src/topology.ts`).
- **Retry, timeout, dead-letter/Ops:** as FIX-EVT-003 and FIX-ID-004 define; the slice exercises one retry.

## Data Changes

- **Owner schema:** none added. No migration.
- **Retention/classification:** test data in CI is disposable. On Staging the run creates synthetic people, households, properties and a waitlist entry, and permanent append-only audit and outbox rows (`platform.audit_events`, `platform.outbox_events`); this needs the owner's approval (OD-VS-001-02).

## R2 Objects

None.

## Redis Usage

BullMQ transport only, as FIX-EVT-003 composes it. Authoritative? No: the slice proves a restarted worker delivers from the outbox, not from Redis state.

## Idempotency

Asserted at both ends: the HTTP retry replays (FIX-API-003) with one property, one audit row and one outbox row; the event redelivery leaves one processed marker and one effect (FIX-EVT-004).

## Concurrency

One stale-version command on the path is refused with `VERSION_CONFLICT`; no lost update.

## Audit Requirements

The audit row of property creation (and of terms acceptance and household creation where FIX-ID-005 audits them) carries the internal actor identifier, the action, the target, `request_id` and `correlation_id` equal to the request's (Constitution section 21). No audit row contains the provider subject, a credential or the address in clear unless the audit contract of FIX-HOME-005 defines it.

## Observability

- **Logs:** the API request log line and a worker log line per consumed event carry the `correlation_id`. The worker logs at info and today a successful dispatch logs nothing per event (`platform/outbox/src/dispatcher.ts`); if FIX-ID-004 or PR #145 did not add a correlated per-event line at info, this requirement adds one in the consumer runner as minimum supporting work (logging only, no behaviour change). No API or worker log line contains a credential, the provider subject or the address.
- **Metrics:** the API request metrics and the dispatcher metrics move for the run; consumer metrics where FIX-ID-004 built them.
- **Trace/correlation:** one `correlation_id` from the browser to the worker (Constitution section 22).
- **Business health:** none added.

## Security / Privacy

- The test provider is composed only in the CI test composition; the Staging run uses the chosen provider.
- No Railway, provider or database credential is added to GitHub (`deploy/railway/README.md`, "Release order"); the Staging run is executed by the engineering lead from the local machine, as the smoke check is (FIX-DEP-007 D7), with credentials held outside the repository.
- Staging test identities hold no real person's data.

## Offline Behavior

Not exercised beyond the client requirements; nothing is committed offline.

## Realtime Behavior

None.

## Ops Fallback

A failed Staging run stops Wave 2 readiness, not Wave 1 merges already done; the failure is recorded with its correlation identifier and the failing hop, and goes back to the owning requirement as a defect.

## Feature Flags

None. Wave 1 has no database-backed flag store (founder decision of 2026-11-02).

## Acceptance Criteria

- [x] AC-01: The primary flow passes in CI as a browser E2E (`pnpm test:e2e`, the FIX-HO-001 harness) against the API, the worker, PostgreSQL and Redis, with the test provider.
- [x] AC-02: One `correlation_id` is equal across the browser request, the API response header and `meta`, the API log line, the audit row, the outbox row and envelope, the queued job, the worker's per-event log line and the consumer's processed marker (CI).
- [x] AC-03: The property row, its audit row and its `PROPERTY_CREATED` outbox row commit together; a fault injected after the state change and before commit leaves none of the three (integration test on the same path).
- [x] AC-04: The audit actor equals the internal user identifier returned by the current-user query and differs from the provider subject (CI).
- [x] AC-05: The `PROPERTY_CREATED` envelope's `market_id` is the seeded placeholder market's identifier (CI).
- [x] AC-06: The consumer's effect is visible through the Customer & Identity query; a second delivery of the same event changes nothing and leaves one processed marker (CI).
- [x] AC-07: With the worker stopped, property creation succeeds and the outbox row stays pending; after restart it is delivered and consumed once (CI).
- [x] AC-08: The property creation retried with the same key replays with `idempotency-replayed: true`; one property, one audit row and one outbox row exist (CI).
- [x] AC-09: Anonymous creation is 401 and forbidden creation is 403, each with no audit, outbox or domain row written; another household's property is 404 (CI).
- [x] AC-10: The out-of-area path offers the waitlist and offers no service. The separate waitlist consent grant and the join record one waitlist entry; a join without the consent is refused with `HOME_WAITLIST_CONSENT_REQUIRED` and writes nothing (CI and Staging).
- [x] AC-11: The equipment added on the path is shown on the dashboard as user-provided (CI).
- [x] AC-12: No API or worker log line written during the run contains the credential, the provider subject or the address (CI log scan).
- [x] AC-13: The architecture suite passes: no cross-domain repository import or table write on the path (`pnpm test:architecture`).
- [x] AC-14: On Staging, with the chosen identity provider, the primary flow passes; the `correlation_id` is found in the `fixora-api` and `fixora-worker` logs of the deployments serving the run, and the audit and outbox rows carry it (checked through the access path of OD-VS-001-02). The output is posted on the PR as the Wave 2 readiness evidence.
- [x] AC-15: The smoke check (`node scripts/railway/smoke.mjs`) passes on Development and Staging at the commit the Staging run used.
- [x] AC-16: The time from property creation to the access grant is measured in CI and on Staging, and the retry bound the clients use is recorded in `apps/homeowner/README.md` with the measurement (ADR-0011 option P-a).
- [x] AC-17: The run uses only fixture coverage in CI and synthetic coverage on Staging, set through the FIX-HOME-006 privileged commands; after the Staging run the region is closed and the synthetic coverage removed (OD-VS-001-03).

**Recorded notes (2026-11-05, engineering, under the delegated spec amendments):**

- AC-01: the browser run and the worker and Redis hops are proved by two suites together, because the E2E composition has no worker process (plan section 2.2).
- AC-02: the processed marker has no correlation column. It is tied to the run by the event id in its key, and the event carries the correlation.
- AC-14: the "same suite, configured for Staging" of the test section below was run by hand from the runbook (plan D10), because the emailed code needs a person.

## Unit Tests

None specific; the slice is integration and E2E. Any helper it adds (log capture, row assertions) has unit tests.

## Integration Tests

AC-03 (transaction atomicity under a fault) and AC-06 (redelivery) at API and worker level against real PostgreSQL and Redis, in `pnpm test:integration`.

## Contract Tests

The operations and the `PROPERTY_CREATED` registration the slice relies on validate (`pnpm contracts:validate`, `pnpm events:validate`); the generated client is current.

## E2E Tests

The browser slice in `tests/e2e` for AC-01, AC-02 and AC-04 to AC-12 in CI; the same suite, configured for Staging and the chosen provider, for AC-14. It runs in the existing CI job; no new job.

## Failure Tests

Worker stopped and restarted; consumer failing once; HTTP retry with the same key; event redelivery; 401, 403 and 404 with no rows written; fault before commit.

## Out of Scope

- Any new feature, operation, event, migration or screen; a defect found on the path is fixed in the owning requirement's area with a regression test, not worked around here.
- Retention expiry of idempotency keys and outbox rows (FIX-DATA-007's tests).
- Diagnosis, media upload and the AI worker (Wave 2; FIX-HO-005 carries the Staging signed-upload smoke check, OD-DEP-007-04).
- Automating the Staging run in GitHub Actions.
- Production.

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-HO-001-04 | The identity provider (Constitution section 33), chosen in the identity provider founder round and recorded in an ADR | Founder | AC-14 (the Staging run); the CI run uses the test provider |
| OD-VS-001-01 | Staging test identities at the chosen provider and where their credentials are held (outside the repository and GitHub) | Founder (owner action) | AC-14 |
| OD-VS-001-02 | Approval to create synthetic records in Staging, including permanent append-only audit and outbox rows, and the read-only access path used to check those rows on Staging | Founder | AC-14 |
| OD-VS-001-03 | Approval for a `platform_admin` to set synthetic, non-pilot coverage on Staging and open the placeholder region for the run, then close it | Founder | AC-14, AC-17 |
| OD-VS-001-04 | The first `platform_admin` on Staging: no application path creates one (`assignRole` needs a registered operator), so the owner chooses an approved one-time, logged insert for the run (recommended), a new first-administrator requirement, or a run without the primary flow (`docs/implementation/FIX-VS-001-plan.md`, section 2.4) | Founder (owner action) | AC-14, AC-17 on Staging |
| OD-0011-3 | Which consent covers keeping waitlist details. Decided by the founder on 2026-11-02: a fifth FD-14 consent type | Founder | Nothing; AC-10 |
| OD-0012-1 | Household roles. Decided by the founder on 2026-11-02 (`owner` and `member`, ADR-0012 R20) | Founder | Nothing; the person who creates the household is its `owner` |
| OD-DATA-006-05 | How long deleted data may survive in backups and what a restore must re-apply | Founder with counsel | Nothing here; before beta |
| FD-01 F-1, F-4 | Pilot communities and their ZIP codes | Founder and operations | Nothing in Wave 1: the slice uses the placeholder seed |
| FD-14 F-1 | Counsel review of FD-14 statements 1 to 7 | Founder with counsel | Nothing here; before beta |

Known risk, recorded as OD-DEP-001-07 (`docs/implementation/FIX-DEP-001-plan.md`): CI runs PostgreSQL 16 and Railway runs PostgreSQL 18; the Staging run is the check on 18.

## Definition of Done

- [ ] Architecture rules satisfied: ownership, outbox, idempotent consumer, server-side authorization and audit proven on one real journey
- [ ] Migrations tested (none added; the slice runs on the migrated schemas)
- [ ] Contracts updated (none added; validated)
- [ ] Tests pass: CI slice green; Staging run passed and posted
- [ ] Observability added: correlated per-event worker log line present
- [ ] Failure/Ops behavior implemented: every failure path above asserted
- [ ] Docs updated: `tests/README.md` (the slice); the Staging evidence linked from the PR, for the reconciliation to record in the Wave 1 backlog and the progress report
- [ ] Independent review recorded at tier HIGH (authentication, personal data, Staging records); `/security-review` run
- [ ] Progress report updated for this requirement on the branch (Operating Manual section 24); DONE only by the reconciliation after merge
