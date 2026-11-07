# FIX-SUP-001 - Marketplace Supply: schema, aggregate and repository foundation

**Status:** DONE  
**Wave:** 3 - Supply / Technician Onboarding  
**Sequence:** 01 (approved 2026-11-07; see `docs/execution/wave-3/execution-sequence.md`)  
**Priority:** P0  
**Owner:** marketplace-supply  
**Participating domains:** Marketplace Supply (owner of the `supply` schema); Customer & Identity, Home Intelligence and Trust & Risk by reference only (identifiers, no foreign keys across schemas)  
**Client applications:** none  
**Dependencies:** FIX-SEC-003, FIX-DATA-002, FIX-DATA-003, FIX-DATA-004, FIX-ID-001, ADR-0011, ADR-0012  
**Required reading:** Marketplace Supply Domain Specification (sections 1 to 6, 12, 13, 17 to 19, 22); Data Architecture sections 5 to 10, 15 to 17 and 25; `platform/storage/README.md`; FIX-DIAG-001 and FIX-HOME-001 records (the pattern to repeat); business plan section 8.8; ADR-0011 and ADR-0012; `docs/execution/wave-3/outline.md`; `docs/execution/wave-3/founder-decisions-needed.md`

**Early start (owner session of 2026-11-06):** Built ahead of the Wave 3 plan approval because every input is DONE on `main`. It touches only `domains/marketplace-supply`, one migration and the bundled-migration lists. Wave 2 merges come first; this lane pauses first.

## Business Objective

Give Marketplace Supply its own schema, aggregates and repositories, so that later requirements can add commands, state rules and events without redefining ownership. This repeats the pattern of FIX-ID-001, FIX-RISK-001, FIX-HOME-001 and FIX-DIAG-001.

## User / Actor

No end-user actor. Callers are the application layer of FIX-SUP-002.

## Preconditions

- FIX-DATA-002, FIX-DATA-003, FIX-DATA-004, FIX-SEC-003 and FIX-ID-001 are DONE.
- The `supply` schema exists from FIX-DATA-001.

## Trigger

The owner's early start, or sequence position 1 of Wave 3.

## Primary Flow

1. Read the required sources; write `docs/implementation/FIX-SUP-001-plan.md` with the decision list.
2. Define the aggregates around transactions, not tables (specification section 4): `Contractor`, `Technician` (with its service profile, skills, equipment expertise, job preferences, minimum tickets, availability, training records and background checks), `Credential` (with `License` or `InsurancePolicy` detail and evidence objects), `ServiceZone`, and the `Trade` and `Skill` reference data.
3. Write one migration in the layout FIX-ID-001 fixed: every owned entity of specification section 3, state as constrained text, a `version` column on each aggregate root, evidence objects carrying the Data Architecture section 17 columns.
4. Write repository interfaces and the PostgreSQL implementations inside the domain; export nothing but identifiers, DTO types and closed vocabularies through `contracts/public.ts`.
5. Leave `manifest.yaml` unchanged unless the specification changes.
6. Add repository integration tests on a real PostgreSQL, the contract surface test and the README.

## Alternative Flows

- A column whose meaning no source defines is omitted and recorded as a plan decision; none is invented.

## Failure Flows

- A migration that fails `pnpm db:validate` blocks the merge.
- A repository call outside a transaction is refused by the repository.

## Owned / Referenced Entities

All fifteen entities of specification section 3, owned. References only: `user_id`, `service_region_id` as opaque identifiers.

## State Transitions

The technician status column and its thirteen values and the credential status column and its six values are created here (specification section 5). Transitions are FIX-SUP-003's. No status is added for `Contractor`, `InsurancePolicy` or `BackgroundCheck`, because no source defines one.

## Business Rules / Invariants

- Credential evidence is private and only metadata is stored (invariant 6).
- Availability is supply intent: no assignment column exists (invariant 5).
- No cross-schema foreign key and no write to another schema (Constitution section 3).
- Document bytes are never stored in PostgreSQL.
- No role, permission or membership column exists here. Partner roles are Customer & Identity assignments (ADR-0012 R8, OD-W3-07), so this schema does not depend on that answer.

## Policy Decisions

None in this requirement.

## Authorization

None: repositories take an already-authorised context. Authorization is FIX-SUP-002 and FIX-SUP-005.

## API Contracts

None.

## Events Published

None (FIX-SUP-004).

## Events Consumed

None (FIX-SUP-004).

## Background Jobs

None.

## Data Changes

New tables in `supply` for every entity of section 3, plus `technician_skills` (Data Architecture section 3), `evidence_objects` (section 17) and `aggregate_operations` (idempotency key). Indexes on state, time and foreign references. Expand-then-contract rules of FIX-DATA-002 apply.

## R2 Objects

`evidence_objects` records objects under `contractors/{contractor_id}/credentials/`, `contractors/{contractor_id}/insurance/` and `technicians/{technician_id}/credentials/` (Data Architecture section 16). No object is written here. Retention is the named placeholder `SUPPLY_RETENTION_UNDECIDED` (OD-W3-09): nothing is deleted and no duration is stored.

## Redis Usage

None.

## Idempotency

A unique key per (aggregate, operation id), so FIX-SUP-002 commands can be retried. The HTTP idempotency store is FIX-API-003's.

## Concurrency

Version column on `Contractor`, `Technician` and `Credential`; compare-and-set repository methods.

## Audit Requirements

Repositories write no audit row; commands do (FIX-SUP-002).

## Observability

A log context helper carries `domain=marketplace-supply`, `aggregate_type` and `aggregate_id` (specification section 19). Repositories log nothing, so no licence, policy or evidence value can reach a log.

## Security / Privacy

Credential, licence, insurance, background-check and evidence data are RESTRICTED (Data Architecture section 9; specification section 18). The classification is recorded in column comments and the README.

## Offline Behavior

None.

## Realtime Behavior

None.

## Ops Fallback

None.

## Feature Flags

None.

## Acceptance Criteria

- [x] Migrations create every owned entity; `pnpm db:validate` passes statically and against PostgreSQL 16 and 18.
- [x] No foreign key crosses a schema; the architecture suite refuses a cross-domain table write or repository import.
- [x] A technician credential cannot name a contractor other than the technician's, and insurance is held by a contractor only.
- [x] Evidence metadata carries the section 17 columns, a unique object key whose prefix must match the credential holder, and classification `RESTRICTED`.
- [x] Background-check and training records have no update path (test).
- [x] No column stores a role, an assignment, a price, an insurance minimum or a retention duration (test).
- [x] Repository integration tests cover create, load, compare-and-set conflict and rollback.
- [x] Public contract exports no repository or persistence type.

## Unit Tests

Vocabulary validation, DTO mapping, object key construction, log context, SQL helper.

## Integration Tests

Repository tests on PostgreSQL 16 and 18 following the FIX-DIAG-001 pattern; rollback and conflict tests; migration validation.

## Contract Tests

Public contract surface snapshot.

## E2E Tests

None.

## Failure Tests

Rolled-back write leaves nothing; conflicting version is refused with the stable conflict code.

## Out of Scope

- Commands, queries and routes (FIX-SUP-002).
- State transition rules (FIX-SUP-003).
- Events and consumers (FIX-SUP-004).
- Organization membership, partner roles and invitations (FIX-ID-007, W3-C1).
- Any provider adapter or job.

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| OD-W3-07 | Partner roles | Founder | Nothing here: no column depends on it. One reading of its sole-proprietor question matters: `technicians.contractor_id` is `NOT NULL`, which fits the proposed default (a one-person organization). Another answer needs a small expand migration |
| OD-W3-09 | Retention of credential documents | Founder with counsel | The value of `retention_policy`; placeholder keeps everything |
| OD-W3-02, OD-W3-03 | Credential and insurance rules | Founder with counsel and broker | Nothing here: `credential_code` is opaque, no coverage column exists |
| OD-SUP-001-01 | The shape of `MinimumTicket` (FD-12 lists minimum ticket as open) | Founder | The amount column; the table stores no figure until then |
| OD-SUP-001-02 | Which identifier is the `organization` scope id of ADR-0012 R8. Proposed: `supply.contractors.id` | Founder, with the R9 amendment | Nothing here. **Decided 2026-11-07 (founder round 6): option A, `supply.contractors.id`;** FIX-ID-007 carries it out |

Register IDs and recommendations are in `docs/execution/wave-3/founder-decisions-needed.md`. No value above is invented.

## Definition of Done

- [ ] Architecture rules satisfied: no cross-domain table write or repository/infrastructure import; vendor SDKs only behind adapters; authorization server-side
- [ ] Migrations tested (or none, stated)
- [ ] Contracts updated: OpenAPI, event schemas and registry, generated client, as applicable
- [ ] Tests pass: unit, integration, contract, E2E and failure tests listed above
- [ ] Observability added; no sensitive content in logs, events or analytics
- [ ] Failure and Ops behaviour implemented as stated
- [ ] Docs updated: package and app READMEs, `docs/runbooks/` where named
- [ ] Independent review recorded at tier HIGH (operating model section 3): migration and personal data
- [ ] Progress report updated for this requirement by the lead; DONE only by the reconciliation after merge
