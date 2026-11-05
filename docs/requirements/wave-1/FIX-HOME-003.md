# FIX-HOME-003 - Home Intelligence: state-machine and invariant enforcement

**Status:** DONE  
**Wave:** 1 - Identity + Property + Policy  
**Sequence:** 07 of 21  
**Priority:** P0  
**Owner:** home-intelligence  
**Participating domains:** none  
**Client applications:** none  
**Dependencies:** FIX-HOME-001  
**Required reading:** Home Intelligence Domain Specification sections 5, 6 and 22 (`docs/04-domains/02-home-intelligence.md`), Architecture Constitution sections 5, 8 and 29, Data Architecture Specification section 8, FIX-HOME-001 requirement and implementation record, ADR-0012 Role vocabulary (actor types; accepted on 2026-11-02)

## Business Objective

Make the Property lifecycle and the fact-provenance rules impossible to bypass. Every transition is an explicit domain operation with a test, illegal transitions fail explicitly, and the Digital Twin invariants hold in the domain layer before any command or route exists. In particular:

- AI inference never silently becomes confirmed truth.
- A confirmation supersedes an earlier fact but does not erase it.
- A homeowner's own statement never reads as a confirmed fact.

## User / Actor

No end-user actor. The callers are the application operations of FIX-HOME-002 and FIX-HOME-006 and their tests. Each transition receives the acting actor as an actor type and an internal id (ADR-0012: `user`, `system`, `anonymous`).

## Preconditions

- FIX-HOME-001 is merged: the aggregate, the fact and provenance storage, and the repositories.
- The Wave 1 entry gates hold.

## Trigger

FIX-HOME-003 reaches sequence position 07 and FIX-HOME-001 is DONE on `main`.

## Primary Flow

1. Read the required sources and the FIX-HOME-001 record.
2. Write `docs/implementation/FIX-HOME-003-plan.md` with the decision list (see Open Decisions).
3. Implement the Property lifecycle as domain operations on the aggregate.
4. Implement the fact lifecycle and the provenance invariants as domain operations.
5. Persist transitions through the FIX-HOME-001 repositories under the aggregate version.
6. Add an exhaustive transition-table unit test, invariant tests and repository integration tests.
7. Apply any specification amendment the plan adopts (for example an explicit activation operation) to `docs/04-domains/02-home-intelligence.md` first and then to `domains/home-intelligence/manifest.yaml`.
8. Run every applicable root check and write the completion report.

## Alternative Flows

- If the specification has no command for a transition the lifecycle needs, the plan records the gap and recommends an explicit operation. The amendment goes into the specification first and then the manifest, in this requirement's PR, and the PR body names it under "Architecture impact" so the owner can object (operating model section 2 step 3). It adds an operation inside the domain; it changes no ownership.
- If a rule needs a business threshold (for example a confidence level that permits confirmation), it is not invented. The rule takes the value as an input from a later policy, or it is recorded as open.

## Failure Flows

- An illegal transition fails with a stable error (for example `HOME_PROPERTY_TRANSITION_INVALID`, `HOME_FACT_TRANSITION_INVALID`, `HOME_PROPERTY_ARCHIVED`; the plan fixes the codes). The aggregate is unchanged and nothing is persisted.
- A confirmation without a confirming `user` actor, or by a `system` or `anonymous` actor, fails with a stable error.
- A stale version on persistence: `VERSION_CONFLICT`, nothing written.

## Owned / Referenced Entities

- Owned: `Property` (lifecycle), facts and `ProvenanceRecord` (lifecycle and invariants), `Equipment` and `EquipmentIdentifier` (identification as facts).
- Referenced: actor identifiers (internal ids), evidence references (opaque references supplied by the caller).

## State Transitions

Property (Home Intelligence Domain Specification section 5):

```text
DRAFT -> ACTIVE -> ARCHIVED
```

- `DRAFT -> ACTIVE` requires a complete address. The specification names no command for this transition; the plan decides how it is triggered (see Open Decisions).
- `ACTIVE -> ARCHIVED` through `ArchiveProperty`. Whether `DRAFT -> ARCHIVED` is allowed for abandoned onboarding is a plan decision.
- `ARCHIVED` is terminal. An archived property refuses every mutation with `HOME_PROPERTY_ARCHIVED`.

Fact status (section 5):

```text
EXPECTED/TEMPLATE -> INFERRED -> HUMAN_REVIEWED -> TECHNICIAN_CONFIRMED
DISPUTED and SUPERSEDED reachable without deleting provenance
```

- Each transition is a named domain operation (dispute, confirm, supersede). Controllers never set a status field (Constitution section 5).
- `SUPERSEDED` is terminal for a fact. The superseding fact is a new fact with its own provenance and a `supersedes_reference`.
- A `USER_PROVIDED` fact must start in a status that reads neither as confirmed nor as inferred or template. The specification does not say which status that is, so the plan decides (see Open Decisions).

## Business Rules / Invariants

From Home Intelligence Domain Specification section 6 and Architecture Constitution section 8:

1. Every material fact records provenance: source type, observed and recorded time, and confidence or status.
2. A fact with `source_type` `AI_INFERRED` never becomes `HUMAN_REVIEWED` or `TECHNICIAN_CONFIRMED` except through the confirm operation. That operation records a new provenance record with the confirming source type and a `user` actor. A `system` or `anonymous` actor cannot confirm.
3. A confirmation supersedes the earlier fact and keeps it readable, with its provenance, as history.
4. At most one current fact exists per subject and attribute; current means not `SUPERSEDED`. The plan decides whether `DISPUTED` counts as current.
5. Disputing records who disputed it and when, with an optional reason code, and keeps the disputed fact visible as disputed.
6. Equipment identification (model, serial) is stored as facts with provenance. A later identification supersedes an earlier one and never overwrites it.
7. A mutation of an `ARCHIVED` property is refused.
8. The domain layer checks permissions nowhere and branches on no role name (ADR-0012 R16, R19). Who may dispute or confirm is decided by permissions at the route (FIX-HOME-002 and FIX-HOME-005). The domain enforces only the actor type rule of invariant 2.

Property access (invariant 4 of section 6) is decided by Customer & Identity per ADR-0011 and is not part of this requirement. Documents (invariant 5) and service history (invariant 6) are deferred with their entities.

## Policy Decisions

None. No transition evaluates a business policy in Wave 1. A confidence level that would allow automatic confirmation is FD-03, and none is introduced.

## Authorization

- **Actor:** none at this layer.
- **Permission:** none declared here. Route permissions belong to FIX-HOME-002.
- **Resource relationship:** none.
- **Negative cases:** the actor-type rule of invariant 2 is tested here. Permission negatives are FIX-HOME-005's.

## API Contracts

None.

## Events Published

None. Each transition returns enough information (old and new status, fact ids, actor) for FIX-HOME-004 to build its events without reloading the aggregate.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

- **Owner schema:** `home`.
- **Tables:** no new table expected. If a transition needs a column (for example a dispute reason code), it is added by a forward-only migration in the FIX-ID-001 layout.
- **Migration:** only as above, tested on an empty database and on the schema at `main`.
- **Indexes:** a partial unique index enforces invariant 4, if the plan stores it that way.
- **Backfill:** none.
- **Retention/classification:** unchanged from FIX-HOME-001. Superseded and disputed facts are history and stay with the house (FD-14 statements 2 and 6).

## R2 Objects

None.

## Redis Usage

None.

- **Queue/cache/lock only:** not applicable.
- **TTL:** not applicable.
- **Authoritative?** No.

## Idempotency

Domain operations are deterministic for a given aggregate state and input. Request idempotency belongs to FIX-HOME-002.

## Concurrency

Every transition is persisted under the Property aggregate version. When two transitions race on the same property, one commits and the other fails with `VERSION_CONFLICT`. Invariant 4 also holds under concurrency, either through the database or through the version check (integration test).

## Audit Requirements

None written here. FIX-HOME-002 writes the audit rows for the commands that call these operations. Provenance records who changed a fact and when; that record is domain history, not audit.

## Observability

- **Logs:** none added in the domain layer. Errors carry stable codes.
- **Metrics:** none.
- **Trace/correlation:** not applicable.
- **Business health:** the transitions return stable outcomes that FIX-HOME-002 can count.

## Security / Privacy

- Fact values and serial numbers never appear in error messages or error details.
- A confirmation can never be attributed to a `system` or `anonymous` actor.

## Offline Behavior

None.

## Realtime Behavior

None.

## Ops Fallback

None at this layer. A correction goes through dispute or supersession, never through a direct table edit.

## Feature Flags

None.

## Acceptance Criteria

- [x] AC-01: An exhaustive transition-table test covers every pair of Property statuses: each allowed transition succeeds through its named operation, and each other pair fails with a stable code and leaves the aggregate unchanged.
- [x] AC-02: The same exhaustive test covers the fact statuses, including `DISPUTED` and `SUPERSEDED`.
- [x] AC-03: `DRAFT -> ACTIVE` fails without a complete address and succeeds with one.
- [x] AC-04: Every mutation of an `ARCHIVED` property fails with `HOME_PROPERTY_ARCHIVED` (test per operation).
- [x] AC-05: An `AI_INFERRED` fact cannot reach `HUMAN_REVIEWED` or `TECHNICIAN_CONFIRMED` except through the confirm operation. A confirmation by a `system` or `anonymous` actor fails (tests).
- [x] AC-06: After confirmation or supersession, the earlier fact and its provenance remain readable, marked `SUPERSEDED`, and the new fact's `supersedes_reference` points to it (integration test).
- [x] AC-07: A `USER_PROVIDED` fact never reads as confirmed, inferred or template-derived under the category mapping of FIX-HOME-001 (test).
- [x] AC-08: At most one current fact per subject and attribute, including when two writes race (integration test).
- [x] AC-09: A later equipment identification supersedes the earlier one and keeps it as history.
- [x] AC-10: Two concurrent transitions on one property: exactly one commits; the other fails with `VERSION_CONFLICT` and writes nothing.
- [x] AC-11: Every specification amendment the plan adopts is applied to the specification and the manifest, and `pnpm workspace:validate` passes. *Met on 2026-11-02: the Home Intelligence specification amendment (`ActivateProperty` with its section 7 row and manifest line, `DRAFT -> ARCHIVED`, `REPORTED` and the fact lineage; OD-HOME-003-01 and OD-HOME-003-02) merged through pull request #166, approved and merged by the founder (merge commit `b2d6fbf`), recorded by the post-merge reconciliation.*
- [x] AC-12: Error details never contain a fact value or serial number (test).

## Unit Tests

- Exhaustive transition tables for Property and fact status.
- Invariants 1 to 7.
- The actor-type rule for confirmation.
- Error codes and the redaction of error details.

## Integration Tests

Against real PostgreSQL:

- persisted transitions under the version check
- one current fact per subject and attribute under concurrency
- supersession history readable after confirmation

## Contract Tests

None. Workspace validation covers any manifest change.

## E2E Tests

None.

## Failure Tests

- Illegal transitions.
- Archived mutations.
- System-actor confirmation.
- Stale version.
- Concurrent transitions.

## Out of Scope

- Commands, routes, idempotency and audit (FIX-HOME-002).
- Events (FIX-HOME-004).
- Permission checks and their negative tests (FIX-HOME-005).
- Geography (FIX-HOME-006).
- Warranty, document and maintenance lifecycles (deferred entities).
- Automatic confirmation of any kind.

## Open Decisions

Founder, legal and vendor items:

| Register ID | Item | Blocks |
| --- | --- | --- |
| FD-03 | AI confidence and human-review thresholds | Nothing here: no automatic confirmation exists |
| FD-13 | Warranty language and the warranty lifecycle (`UNKNOWN -> ACTIVE -> EXPIRING -> EXPIRED`) | The warranty lifecycle (deferred); nothing here |
| FD-14 F-4 | Retention of property documents | Nothing here |
| OD-HOME-003-03 | Which sources may supersede which (truth precedence). Safe default in force: a confirmed fact is replaced only by an equal or stronger confirmation | Nothing |

Engineering decisions for the plan:

- How `DRAFT -> ACTIVE` is triggered. Recommended: an explicit activation operation, added to the specification and the manifest, so that every transition stays explicit (specification section 5). Alternative: create the property `ACTIVE` when the address is complete and keep `DRAFT` for incomplete onboarding.
- Whether `DRAFT -> ARCHIVED` is allowed.
- The initial status of a `USER_PROVIDED` fact.
- Whether `DISPUTED` counts as current for invariant 4.
- The error codes.

## Definition of Done

- [x] Acceptance criteria pass, each mapped to a test or recorded evidence in the PR body. *Met on 2026-11-02: AC-01 to AC-10 and AC-12 are mapped in the pull request body and the implementation record section 2.6; AC-11 met through pull request #166 (merge commit `b2d6fbf`).*
- [x] Any migration is tested on an empty database and on the schema at `main`.
- [x] Applicable lint, format, typecheck, architecture, unit, integration, migration and build checks pass at the final commit.
- [x] Specification, manifest, README and implementation record are current. *Completed on 2026-11-02: the specification and the manifest's `ActivateProperty` line merged through pull request #166 (OD-HOME-003-01 and OD-HOME-003-02, merge commit `b2d6fbf`; see AC-11).*
- [x] Failure behaviour is explicit and tested.
- [x] No hidden architecture, founder, legal or commercial decision was introduced; open decisions carry their register IDs.
- [ ] Independent review recorded at tier HIGH (CONFIDENTIAL property data; possible migration); progress report row updated on the branch; reconciliation follows the merge. *Left unticked: the HIGH-tier review is recorded (implementation record section 2.4: 7 findings confirmed, 6 fixed on the branch, the seventh, the migration number, resolved by renumbering to `0013` when `main` was merged, and to `0014` after FIX-RISK-003 took `0013`). The progress report keeps `main`'s text on this branch; its row is updated only by the post-merge reconciliation, which follows the merge.*
