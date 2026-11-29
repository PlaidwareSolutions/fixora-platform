# FIX-SVC-008 - Service Execution: equipment identifiers on an installed part, and the technician-confirmed equipment facts they teach the Digital Twin

**Status:** IN PROGRESS
**Wave:** 7 - Completion / Digital Twin Learning / Engagement
**Sequence:** 12 of 19 (row added 2026-11-27, owner question round, `docs/01-business/founder-decisions/founder-round-22.md`; see `docs/execution/wave-7/execution-sequence.md`). Before FIX-VS-008, which proves the whole chain. Correction W7-C12 of the outline.
**Priority:** P0
**Owner:** service-execution, with home-intelligence for the consumer part and platform (client) for the screen
**Participating domains:** Service Execution (producer of the event); Home Intelligence (consumer; FIX-HOME-008 Part 2)
**Client applications:** Technician
**Dependencies:** FIX-HOME-008 Part 1, FIX-TECH-011, FIX-SVC-004 (Wave 5), FIX-SVC-002 (Wave 5), FIX-TECH-006 (Wave 4); OD-W7-08, OD-W7-22
**Required reading:** Service Execution Domain Specification (`docs/04-domains/06-service-execution.md`), sections 3, 6, 8, 9 and the amendments of FIX-SVC-004 and FIX-TECH-011; Home Intelligence Domain Specification (`docs/04-domains/02-home-intelligence.md`), sections 3, 5, 6, 10 and every amendment (the FIX-HOME-003 fact lifecycle and the FIX-HOME-008 amendment above all); Technician App Specification; Canonical Event Catalog (`docs/05-platform/canonical-event-registry.yaml`) and `contracts/events/registry.json`; ADR-0011 (E1, R2, S4); `docs/implementation/FIX-SVC-004-plan.md` (D-3, H-3); `docs/implementation/FIX-HOME-008-plan.md` (D-3, sections 6 and 9); `docs/implementation/FIX-TECH-011-plan.md`; `docs/implementation/FIX-SVC-006-plan.md` (D-9, the precedent for a second event version); `docs/execution/wave-7/founder-decisions-needed.md` (G-HOME-008-1, OD-W7-08, OD-W7-22)

> Draft. The owner decided on 2026-11-27 (`founder-round-22.md`) that the technician-confirmed equipment facts of a finished job are carried by a new Wave 7 requirement row using remedy (a) of G-HOME-008-1. The row and its place in the sequence are approved by the owner's merge of the pull request that adds this file. It has no plan and its body is not approved as written. Sections left at "Set by the plan" are decided when this requirement is planned. No founder, legal or commercial value is invented here.

## Business Objective

Deliver the equipment-fact half of OD-W7-08 option A: when a technician records a part fitted to a piece of the home's equipment, the home record learns the make, model and serial number as a technician-confirmed fact with its source, so a completed job leaves structured equipment data in the Digital Twin (Phase I exit gate). This requirement carries FIX-HOME-008 Part 2 (its amendment A-1).

## User / Actor

The active technician assigned to the work order (records the part and picks the equipment); system: the Home Intelligence consumer of the parts event.

## Preconditions

- Every dependency is DONE (FIX-HOME-008 Part 1 merged in pull request #454; the requirement as a whole stays IN PROGRESS until this row delivers Part 2).
- OD-W7-08 option A (round 19) and OD-W7-22 option A (lead-adopted) apply; G-HOME-008-1 is decided (round 22).

## Primary Flow

1. **Service Execution: the equipment reference on a part.** An installed part may name the home equipment it was fitted to (an equipment id of the work order's property, nullable). The record command and its route accept it; a part names at most one equipment. How the reference is stored (a column on the installed-part record, written once, append only as today) is set by the plan.
2. **Service Execution: the event.** Publish a second version of `PART_INSTALLED` (version 2 = version 1 plus the part's `manufacturer`, `model_number`, `serial_number` and the equipment id, each nullable), or a new catalogued event if the plan shows a version cannot carry it; the plan decides and records why. The event is registered in `contracts/events/registry.json` and `docs/05-platform/canonical-event-registry.yaml` with `pii_classification` `CONFIDENTIAL` (serial numbers), its schema and examples, through the transactional outbox in the transaction that records the part. Version 1 is retired in place as FIX-SVC-006 D-9 did for the scope events (registered, no longer published).
3. **Service Execution: the specification amendment.** A dated amendment of the Service Execution specification reverses FIX-SVC-004 D-3 ("`PART_INSTALLED` carries no make, model or serial: Home Intelligence reads them through a Service Execution query when FIX-VS-008 builds the equipment feed") for the new version, and withdraws hand-off H-3 (the Service Execution query keyed by `installed_part_id`): the identifiers travel in the event, read by the consumer from the payload (ADR-0011 R2), so no Home Intelligence port on Service Execution is added (it would close a cycle, ADR-0011 S4).
4. **Technician app: choosing the equipment.** On the parts screen built by FIX-TECH-011, the technician may pick the home equipment the part was fitted to, from a list read through Home Intelligence's `GetPropertyContextForTechnician` by route composition (ADR-0011 S4), as the technician brief does today (`apps/api/src/composition/technician-brief.ts`). Today that query answers at most the one equipment the caller names and the systems' category keys, so the plan sets the additive read that lists the property's equipment with its ids (a change to the query or a new query, in Home Intelligence's contract). The technician sees nothing of the property beyond what the brief already shows (OD-W4-09 unchanged). Picking no equipment is allowed and records no equipment fact.
5. **Home Intelligence: the consumer accepts version 2 first.** The Home Intelligence consumer of `PART_INSTALLED` lists version 2 in its `versions` before or in the same change as the producer publishes it: today it lists `[1]` (`domains/home-intelligence/src/infrastructure/projections/service-history-consumers.ts`), and the worker records any unlisted version as a contract failure and never applies it (`apps/worker/src/consumers.ts`). The installed-part projection of FIX-HOME-008 Part 1 keeps working on both versions.
6. **Home Intelligence: the technician-confirmed facts (FIX-HOME-008 Part 2).** From a version 2 event that names an equipment of the linked request's property, record the make, model and serial number as equipment facts with source `TECHNICIAN_CONFIRMED`, the technician (from the event's actor) as actor, the consumer as the recording mechanism and the work order as the source reference (OD-W7-22 option A, which clarifies invariant 2 by a dated Home Intelligence amendment). Supersession as OD-W7-22's recommendation states: a technician-confirmed fact supersedes reported, template and inferred facts, never another technician-confirmed fact without a person; a replaced unit is kept as a superseded fact with its successor, pending FIX-HOME-001 OI-1. Nothing is computed (OD-W7-08).
7. **Home Intelligence: the events.** Publish `PROPERTY_FACT_CONFIRMED` (registered from `pending` at version 1 with a strict payload), and `PROPERTY_FACT_SUPERSEDED` and `EQUIPMENT_IDENTIFIED` if the plan shows they are due, as the FIX-HOME-008 requirement names (v1, strict payloads, no make, model or serial unless the plan classifies the event `CONFIDENTIAL`).

## Business Rules / Invariants

- Service Execution stays the authority for the part; Home Intelligence's fact is a projection with its source (Home invariants 1 to 3; Service Execution invariant 6: a correction is a new part that names the one it corrects).
- A fact is written only when the event names an equipment id that belongs to the property of the request linked to the work order (`home.service_request_links`). A missing link, an unknown equipment or another property's equipment writes no fact and reaches a person through OD-W7-19's audited path; the plan sets the exact handling and its tests.
- A version 1 event, a version 2 event with no equipment id, or one with no make, model and serial writes no equipment fact. Nothing is backfilled for parts recorded before the deploy.
- Duplicate and out-of-order delivery produce one correct result (a superseding part arriving first, a redelivered event).
- Make, model and serial number are `CONFIDENTIAL`: never in a log line, an audit summary, a metric label or an error message. Every consumer of version 2 receives them; consumers are declared in their manifests.
- A failure of the Digital Twin update never rolls back the completed repair (Home specification section 17).
- No price, amount or payment is carried or projected (W7-C10).

## Policy Decisions

None known.

## Authorization

Server-side. Only the work order's assigned technician records a part and names an equipment, as today. The equipment list is read under the same access rule as the technician brief (FIX-TECH-006); the plan names it. The consumer acts as its registered system actor; the fact's actor is the technician (OD-W7-22 option A).

## API Contracts

Set by the plan: the additive field on the part record route (`RecordInstalledPart`), the equipment list read for the technician, and the regenerated contract and client files.

## Events Published

`PART_INSTALLED` version 2 (or the new event the plan names), `CONFIDENTIAL`. `PROPERTY_FACT_CONFIRMED` and, as the plan decides, `PROPERTY_FACT_SUPERSEDED` and `EQUIPMENT_IDENTIFIED`.

## Events Consumed

`PART_INSTALLED` versions 1 and 2 (Home Intelligence).

## Background Jobs

None new.

## Data Changes

Set by the plan: the equipment reference on the installed-part record (one expand-only migration in `service`, a reserved number set by the lead); any Home Intelligence storage the facts need beyond the existing fact and provenance tables.

## Idempotency, Concurrency, Audit, Observability, Security, Ops Fallback

Set by the plan, following the FIX-SVC-004, FIX-SVC-006, FIX-HOME-008 and FIX-TECH-011 records. The fallback is OD-W7-19's audited path.

## Acceptance Criteria

- [ ] A technician records a part, names the home equipment it was fitted to, and the stored part holds the reference.
- [ ] The event is registered at its new version with `CONFIDENTIAL` classification, schema and examples; version 1 is retired in place; the catalog validators pass.
- [ ] The Home Intelligence consumer lists version 2 before or with the producer; no delivery is recorded as an unknown version.
- [ ] A version 2 event naming an equipment of the linked property writes technician-confirmed facts with the technician as actor, the work order as source reference, and supersession as OD-W7-22 states; prior facts remain readable.
- [ ] A version 1 event, no equipment id, an unknown equipment or another property's equipment writes no fact; the mismatch cases reach a person.
- [ ] Duplicate and out-of-order delivery produce one correct result.
- [ ] `PROPERTY_FACT_CONFIRMED` is registered and published for each confirmed fact.
- [ ] No log, audit row, metric label or error carries a make, model or serial number.
- [ ] The Service Execution amendment reversing FIX-SVC-004 D-3 and withdrawing H-3, and the Home Intelligence amendment for Part 2, are dated notes in their specifications.
- [ ] No cross-domain table access (architecture suite).

## Tests

Set by the plan. Each key rule is broken by hand once and the named test must fail.

## Out of Scope

- Equipment facts from a finding's free text (never copied).
- A person-driven `IdentifyEquipment` route (remedy (c) of G-HOME-008-1, not chosen).
- Creating a new equipment record from the technician screen; a part fitted to unlisted equipment names none.
- Person references in the projections on account erasure (G-HOME-008-2).
- The homeowner's view of the facts (FIX-HO-003, FIX-HO-015).

## Open Decisions

None new is known. OD-W7-08 and G-HOME-008-1 are decided; OD-W7-22 is lead-adopted; FIX-HOME-001 OI-1 (a "historical" status for a replaced unit) stays open and the superseded-fact placeholder applies.

Register: `docs/execution/wave-7/founder-decisions-needed.md`. No value here is invented.

## Definition of Done

As the Wave 3 to Wave 5 domain requirement files: plan approved, independent review at the tier the plan assigns, CI on the exact head, contracts, manifests and docs updated, completion record. DONE only by the reconciliation after merge to `main`. When this row is DONE, the reconciliation also records FIX-HOME-008 Part 2 delivered and FIX-HOME-008 DONE.
