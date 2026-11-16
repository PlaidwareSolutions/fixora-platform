# FIXORA
# Wave 5 Outline: Service Execution / Scope Change

**Status:** Drafted 2026-11-16. NOT approved; the wave opens with its founder round. This file is not a plan.
**Source of the wave:** Master Requirements Catalog (`docs/06-build/master-requirements-catalog.yaml`, 23 rows with `wave: 5`, FIX-CON-009 among them since correction W3-C3); revised roadmap section 13 (Phase G, "Vertical Slice 4: Technician Performs Work"); Service Execution Domain Specification (`docs/04-domains/06-service-execution.md`); Marketplace Fulfillment Domain Specification (`docs/04-domains/05-marketplace-fulfillment.md`) for the boundary; Technician, Homeowner and Contractor App Specifications; API and Contract Specification sections 13 to 15; Client Experience Standard sections 9 to 14 and 26.
**Rule:** nothing here invents a founder, legal or commercial value, chooses a vendor or approves a sequence. Open decisions are `OD-W5-nn` in `founder-decisions-needed.md`. Where a source is silent this file says "the plan decides".

## 1. What Wave 5 is for

A technician who has arrived at an assigned visit (Wave 4) reviews the diagnostic brief, records what they find as their own finding (distinct from the AI hypothesis), and confirms the scope of work. If new work turns up, the technician proposes a versioned scope change; the homeowner reviews the difference and approves or rejects it; no extra work proceeds without current valid approval and a stale approval conflicts rather than overwrites. The technician records tasks, installed parts and evidence, and completes the work once the configured evidence conditions are met. The homeowner's own sign-off and the final outcome close the record. Failures that need a human reach a person (specification section 17).

Roadmap Phase G states the non-negotiable invariant: "Professional work does not receive final scope/price commitment solely from the AI result. Technician confirmation remains required according to approved policy." It states the exit gate: "Scope changes are versioned, approved, auditable, and tied to payment adjustments."

Domains built: Service Execution (state machine of specification section 5, invariants of section 6) and the Trust & Risk incident row FIX-RISK-007. Domains used through ports and read APIs, already built: Marketplace Fulfillment (assignment and appointment context), Customer & Identity, Trust & Risk policy, Diagnosis & AI and Home Intelligence (brief and context), storage. Domains the roadmap lists for Phase G that this wave does not build: Commerce (Wave 6; see section 6), Operations (Wave 8; see OD-W5-02). Wave 7 builds the Digital Twin learning slice, the homeowner sign-off screen and the notifications; Wave 5 publishes the events they will consume.

## 2. The 23 catalog rows

Count check: the catalog has 227 rows, 23 with `wave: 5`: FIX-SVC-001 to 005 (5), FIX-RISK-007 (1), FIX-VS-005 and 006 (2), FIX-HO-011 and 012 (2), FIX-TECH-007 to 012 (6), FIX-TECH-014 to 019 (6), FIX-CON-009 (1). FIX-TECH-013 (earnings and payout status) is Wave 6. The progress report's "0 / 22" for Wave 5 predates the move of FIX-CON-009 in and reads 22; the catalog is the count.

"Catalog deps" is the catalog's column. "Real dependencies" come from the specifications and the merged Wave 1 to 4 records. Every named predecessor is a catalog row, DONE on `main` unless marked "Wave 4 open" or "Wave 5". Full proposed corrections are in section 8.

### 2.1 Service Execution domain (lane A)

| ID | Title | Catalog deps | Real dependencies | Scope |
|---|---|---|---|---|
| FIX-SVC-001 | Service Execution: schema, aggregate and repository foundation | - | FIX-DATA-002, FIX-DATA-003, FIX-DATA-004, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012 | Creates the `service` schema for the eleven entities of specification section 3; sets the layout; one migration; repositories inside the domain |
| FIX-SVC-003 | Service Execution: state-machine and invariant enforcement | FIX-SVC-001 | FIX-SVC-001 | The `WorkOrder` machine and the scope-change branch (section 5) and invariants 1 to 6 as pure rules with explicit operations |
| FIX-SVC-002 | Service Execution: command/query application layer | FIX-SVC-001 | FIX-SVC-001, FIX-SVC-003, FIX-FUL-002, FIX-RISK-002, FIX-ID-005, FIX-API-003, FIX-API-004, FIX-DATA-004, ADR-0010, ADR-0011, ADR-0012, ADR-0014 | Fifteen commands and seven queries (sections 7 and 8); policy evaluation; evidence upload through storage; list queries added by amendment (A-3). May land in two parts |
| FIX-SVC-004 | Service Execution: canonical events and consumers | FIX-SVC-002, FIX-EVT-002 | FIX-SVC-002, FIX-EVT-001 to FIX-EVT-004, FIX-EVT-003B, FIX-FUL-004 | Fifteen events through the outbox; consumed events (section 10); the four jobs of section 16 |
| FIX-SVC-005 | Service Execution: authorization, policy, audit and failure tests | FIX-SVC-002 | FIX-SVC-002, FIX-SVC-004, FIX-ID-005, FIX-RISK-002 | Authorization matrix, policy-version, audit, failure and duplicate-delivery battery |
| FIX-RISK-007 | Trust & Risk: incidents | FIX-RISK-002, FIX-SVC-004 | FIX-RISK-002, FIX-RISK-004, FIX-SVC-004 | `Incident` entity (no table exists yet), `OpenIncident`, `INCIDENT_OPENED`; who opens one and from what is OD-W5-14 |

### 2.2 Technician app (lane B)

| ID | Title | Catalog deps | Real dependencies | Scope |
|---|---|---|---|---|
| FIX-TECH-007 | Record findings | - | FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-TECH-005, FIX-TECH-006 | Technician-confirmed findings, clearly separate from the AI brief |
| FIX-TECH-008 | Confirm scope | - | FIX-TECH-007, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005 | Confirm or revise the proposed scope; cannot start work until the server confirms a valid scope state |
| FIX-TECH-009 | Request scope change | - | FIX-TECH-008, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005 | Propose a delta against the current scope version; offline draft allowed, approval server-authoritative |
| FIX-TECH-010 | Evidence capture/upload | - | FIX-TECH-007, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-DATA-004, FIX-DEP-005, FIX-SEC-002 | Before/after/completion evidence through the media contract (API section 19); local evidence is not preserved evidence until attached |
| FIX-TECH-011 | Parts recording | - | FIX-TECH-008, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005 | Parts used or planned; append-friendly |
| FIX-TECH-012 | Complete work | - | FIX-TECH-008, FIX-TECH-010, FIX-TECH-011, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005; OD-W5-08 | Checklist and technician completion; server validates evidence conditions |
| FIX-TECH-014 | Credential alerts | - | FIX-TECH-001, FIX-SUP-002, FIX-SUP-004, FIX-RISK-010 | Expiring, expired or suspended credential state shown before travel; independent of Service Execution (G-14) |
| FIX-TECH-015 | PWA install/update behavior | - | FIX-TECH-001, FIX-HO-001, FIX-TECH-016 | Manifest, service worker, versioned caches, update that never interrupts a critical workflow (Client Experience Standard sections 9 to 11) |
| FIX-TECH-016 | Offline mutation queue | - | FIX-TECH-001, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-TECH-007, FIX-TECH-010, FIX-TECH-012, FIX-API-003, FIX-API-004 | Allowlisted operations only, with operation id and expected version; replay re-validates (Client Experience Standard section 13) |
| FIX-TECH-017 | Reconnect/conflict Sync Center | - | FIX-TECH-016 | Pending operations visible; conflicts on scope, assignment, safety or eligibility reviewed, never silently merged |
| FIX-TECH-018 | Location/ETA permission behavior | - | FIX-TECH-005, FIX-TECH-016; OD-W4-05, OD-W4-06 (Wave 4, open) | Permission asked at moment of use, purpose-limited; inherits the Wave 4 location and ETA decisions |
| FIX-TECH-019 | Accessibility and field observability | - | FIX-TECH-007 to FIX-TECH-012, FIX-TECH-014 to FIX-TECH-018, FIX-OBS-002 | WCAG 2.2 AA gates and the telemetry of the Technician App Specification sections 15, 16 and 20 across the Wave 5 screens |

### 2.3 Homeowner app (lane C)

| ID | Title | Catalog deps | Real dependencies | Scope |
|---|---|---|---|---|
| FIX-HO-011 | Current scope review | - | FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-HO-009, FIX-TECH-008 | The homeowner reads the technician-confirmed scope, labelled apart from the AI preliminary result (`/service/:id/scope`) |
| FIX-HO-012 | Scope-change approval/rejection | - | FIX-HO-011, FIX-TECH-009, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005, FIX-ID-005, ADR-0014 | Review the delta, approve or reject; stale version conflicts; server confirms |

### 2.4 Contractor app (lane D)

| ID | Title | Catalog deps | Real dependencies | Scope |
|---|---|---|---|---|
| FIX-CON-009 | Job/performance reporting | FIX-FUL (Wave 4), FIX-SVC (Wave 5) | FIX-CON-001, FIX-CON-003, FIX-FUL-002, FIX-FUL-004, FIX-SVC-002, FIX-SVC-004, FIX-SVC-005; OD-W5-15 | Reads assignments and completed work for the contractor's own organization; reporting surface only, Commerce stays financial truth |

### 2.5 Slice (lane E)

| ID | Title | Catalog deps | Real dependencies | Scope |
|---|---|---|---|---|
| FIX-VS-005 | Service execution end-to-end Vertical Slice | FIX-SVC-001, FIX-VS-004 | FIX-SVC-001 to FIX-SVC-005, FIX-TECH-007, FIX-TECH-008, FIX-TECH-010 to FIX-TECH-012, FIX-TECH-016, FIX-TECH-017, FIX-HO-011, FIX-VS-004 (Wave 4: Part 2 open) | Exit proof for findings, scope, evidence, parts and completion, in two parts: CI, then browsers and Staging with a forced-failure run |
| FIX-VS-006 | Scope change approval end-to-end Vertical Slice | FIX-VS-005 | FIX-VS-005, FIX-TECH-009, FIX-HO-012 | Exit proof for the versioned scope-change cycle including stale-version conflict and rejection; the payment-adjustment half of the roadmap gate is W5-C6 |

## 3. Gaps and ambiguities found while deriving dependencies

- **G-1, the exit gate names payment adjustments and Commerce is Wave 6.** "Tied to payment adjustments" cannot be proved without a Commerce domain, a payment provider, a merchant of record (FD-11) and no-figures decisions (OD-W2-06). FIX-VS-007 (Wave 6) already depends on FIX-VS-006. Correction W5-C6; OD-W5-04.
- **G-2, the Operations fallback has no tool until Wave 8.** Specification sections 17 and 20 say human Ops resolves disputes and conflicts and an `OpsCase` is linked; the Operations domain is Wave 8. Same shape as OD-W3-11, OD-W4-01. OD-W5-02.
- **G-3, the homeowner's sign-off has no client in this wave.** `RecordCustomerSignoff` and `CloseWorkOrder` are Wave 5 commands; the homeowner screens for completion and sign-off are FIX-HO-014 (Wave 7) and payment status is FIX-HO-013 (Wave 6). OD-W5-09.
- **G-4, notifications.** A homeowner must learn a scope change awaits them and a technician that it was decided. Engagement is Wave 7. Until then in-app polling or SSE only. OD-W5-07.
- **G-5, the catalog's dependency column is unreliable for this wave.** Seventeen rows show `-`; FIX-SVC-002 to 005 omit their Fulfillment, policy, identity and event predecessors; FIX-VS-006 omits the rows that make it a scope-change proof; FIX-CON-009 lists prose, not requirement IDs. Corrections W5-C1 to W5-C5.
- **G-6, consumed events with no producer in this wave.** Specification section 10 consumes `PAYMENT_AUTHORIZED` (Commerce, Wave 6) and `CLAIM_OPENED` (Trust & Risk claims, FIX-RISK-009, Wave 6). Same shape as Wave 3 gap G-8: the consumers wait and nothing is invented. `TECHNICIAN_ASSIGNED` and `TECHNICIAN_ARRIVED` already exist (FIX-FUL-004).
- **G-7, the Home Intelligence feed.** Invariant 6 and the `HomeIntelligenceProjection` job feed installed parts and outcome to the Digital Twin asynchronously; the Digital Twin learning slice is FIX-VS-008 (Wave 7). Wave 5 publishes the events; whether the job exists in Wave 5 or only its events is for the plan of FIX-SVC-004.
- **G-8, two state machines overlap.** `WorkOrder` lists `SCHEDULED`, `EN_ROUTE` and `ARRIVED` (section 5) and Fulfillment's `Appointment` owns the same facts. Fulfillment's `ServiceRequest` has no state after `SCHEDULED`. Service Execution consumes `TECHNICIAN_ARRIVED` but not `TECHNICIAN_EN_ROUTE`, and the Wave 4 slice schedules an appointment at assignment, before any technician review, while `WorkOrder` puts `SCHEDULED` after `SCOPE_CONFIRMED`. The plan of FIX-SVC-003 decides how the two relate; nothing is invented here (A-1, A-2).
- **G-9, completion does not end an assignment.** Recorded in the Fulfillment specification amendment of 2026-11-15 and in `docs/implementation/FIX-TECH-006-plan.md` (hand-off "Wave 5 (assignment end on completion)"): only a cancel calls `endAssignment`, so the technician's diagnostic-brief access follows the request state until Wave 5 ends assignments on completion. Wave 5 must close this: which command ends the assignment, who calls it (Fulfillment does not consume `WORK_COMPLETED` today) and what is kept afterwards. OD-W5-11; amendment W5-C7.
- **G-10, what the homeowner sees during and after the visit.** Hand-off H-7 of `docs/implementation/FIX-HO-010-plan.md`: once the request leaves `ASSIGNED` or `SCHEDULED` the appointment panel disappears (HO-009 gating, fail-closed), so the homeowner loses the arrived card. Service execution decides what replaces it. OD-W5-10.
- **G-11, identifier mismatch.** The API specification keys the brief and the technician work routes by work order (`/work-orders/{id}/...`) and the built brief route is keyed by service request (`/technician/service-requests/{requestId}/diagnostic-brief`). Which id the technician and homeowner clients carry once a work order exists is for the plan of FIX-SVC-002 (A-6).
- **G-12, the suspended-but-assigned rule reaches every technician work route.** FIX-VS-004's GAP-1 (a suspended assignee can still move a visit forward) and GAP-2 (a flagged assigned request cannot be taken over through any merged route) and the founder item of OD-W4-10 decide what a suspended or blocked technician may still do on an assigned request. Findings, start, tasks, parts, evidence and completion are exactly such routes. Referenced here, not resolved: carried in `founder-decisions-needed.md` section 3.
- **G-13, no Commerce prerequisite exists.** Specification section 11 lists "Commerce for payment authorization prerequisites where required". Before Wave 6 nothing is required and `PAYMENT_AUTHORIZED` has no producer. Until Commerce ships, the supply-side `PAYMENT_PENDING` activation gate is satisfied by a manual confirmation by a person with authority (W3-C5, FIX-SUP-002); Wave 5 neither reads nor changes it.
- **G-14, three technician rows do not need Service Execution.** FIX-TECH-014 (credential alerts), FIX-TECH-015 (PWA install and update) and FIX-TECH-018 (location and ETA permission) sit in Wave 5 because the catalog puts them here. They have no Service Execution dependency, so they are sequenced by their own dependencies and block nothing in lane A (section 4).
- **G-15, the Wave 4 live half is open.** Wave 4 is 13 of 14 DONE; FIX-VS-004 Part 2 (browsers and Staging) waits on owner items and the founder round. FIX-VS-005 needs an arrived technician in Staging and so waits on it (entry gate 1).
- **A-1, who creates the `WorkOrder` and when.** `CreateWorkOrder` is a command; Fulfillment's synchronous list names "Service Execution to create work-order handoff after assignment" and Service Execution consumes `TECHNICIAN_ASSIGNED`. Whether creation is by the consumer, by a call, and whether the work order exists before or after the appointment is for the plan.
- **A-2, states without a command.** `CANCELLED` (from `CUSTOMER_REJECTED`), withdrawal of a pending scope change by the technician, expiry of a stale approval and the exception states of the business plan (section 9.4: `SAFETY_ESCALATED`, `DISPUTED`, `NO_TECH_AVAILABLE`) have no entering command in specification section 7. The plan records the gap; no transition is invented without a source. The founder confirms who may cancel a work order and when (OD-W5-06).
- **A-3, list queries.** Specification section 8 has only `Get*` queries. The technician's Today view, the homeowner's service history, the contractor's jobs report (FIX-CON-009) and the dispatch fallback need lists by actor or organization. The plan adds them by specification amendment (W5-C7).
- **A-4, who approves in a household** (owner or member) and with what recent-sign-in strength (ADR-0014). OD-W5-05.
- **A-5, the approved policy the roadmap invariant names.** "Technician confirmation remains required according to approved policy" has no policy kind, shape or threshold in any source. The plan names the kind (ADR-0010); every threshold is the founder's (OD-W5-03).
- **A-6, the brief route key** (G-11).
- **A-7, installed parts versus equipment.** `InstalledPart` has no field list in the specification; how it relates to the Digital Twin equipment record (make, model, serial) is for the plan with Home Intelligence, asynchronous per invariant 6.
- **A-8, completion conditions.** "Configured evidence/checklist conditions" (invariant 5) have no configuration source. OD-W5-08.
- **A-9, who records `ServiceOutcome` and who closes.** `RecordServiceOutcome` and `CloseWorkOrder` name no actor; the review window after completion is "policy-driven" (business plan section 8.10). OD-W5-09.

## 4. Lanes (proposed)

| Lane | Requirements, in order | Owner | Notes |
|---|---|---|---|
| A - Service Execution | FIX-SVC-001, 003, 002, 004, 005, then FIX-RISK-007 | service-execution; trust-risk for the last | FIX-SVC-001 first and alone: it sets the `service` layout. The Fulfillment order (001, 003, 002, 004, 005) repeated. FIX-RISK-007 needs FIX-SVC-004 and may run beside lane B |
| B - Technician app | FIX-TECH-007, 008, 009, 010, 011, 012, then 016, 017, 015, 018, 019; FIX-TECH-014 any time | client/technician | One `apps/technician` owner at a time. Starts when FIX-SVC-005 is DONE (the Wave 4 convention). FIX-TECH-014 has no Service Execution dependency |
| C - Homeowner app | FIX-HO-011, 012 | client/homeowner | One `apps/homeowner` owner at a time; starts when FIX-SVC-005 is DONE and FIX-TECH-008 is DONE; may run beside lane B |
| D - Contractor app | FIX-CON-009 | client/contractor | After FIX-SVC-005; may run beside lanes B and C |
| E - Slice | FIX-VS-005, then FIX-VS-006, each in two parts | service-execution | Last. Part 2 of each needs Staging |

Same concurrency convention as Waves 1 to 4 (proposed): one requirement alone first, then up to three in implementation, disjoint packages, file-ownership maps for `apps/api/src/bootstrap.ts`, the permission seed and `contracts/api/openapi.yaml`.

## 5. Entry gates

1. Wave 4 exit gate met (`FIX-VS-004` DONE, including Part 2). Lane A can start earlier only on the owner's approval, as FIX-FUL-001 did; its inputs (FIX-FUL-002 and FIX-FUL-004, the assignment and event facts) are DONE and it does not use FIX-VS-004. FIX-VS-005 cannot start before FIX-VS-004 is DONE.
2. The founder has approved this outline and the sequence.
3. OD-W5-01 (catalog corrections and specification amendments) decided.
4. Each requirement's plan approved before it starts.
5. OD-W5-02 (the interim fallback) decided before FIX-SVC-005 starts; OD-W5-03 (what needs customer approval) and OD-W5-08 (completion conditions) decided before FIX-SVC-002 is planned for build; every other OD-W5 has a fail-closed placeholder and blocks no build.

## 6. Boundaries

**With Wave 6 (Commerce).** Wave 5 builds no price, estimate, payment authorization, capture, refund, payout or earnings field. A scope version records what work is authorized; what it costs and how a payment is adjusted is Commerce, which consumes `SCOPE_CONFIRMED`, `SCOPE_CHANGE_APPROVED` and `WORK_COMPLETED` (Commerce specification section 10). The roadmap's "tied to payment adjustments" is therefore evidenced by the Wave 6 slice FIX-VS-007 unless the founder decides otherwise (W5-C6, OD-W5-04). Rows left in Wave 6: FIX-COM-001 to 005, FIX-HO-013, FIX-TECH-013, FIX-CON-010, FIX-RISK-008, 009, 011, FIX-VS-007.

**With Wave 7.** The homeowner's completion and sign-off screen (FIX-HO-014), service history (FIX-HO-015), notifications (Engagement, FIX-VS-010) and the Digital Twin learning slice (FIX-VS-008, which depends on FIX-VS-005) are Wave 7. Wave 5 publishes `CUSTOMER_SIGNED_OFF`, `SERVICE_OUTCOME_RECORDED` and `PART_INSTALLED`; it does not consume them.

**With Wave 8.** The Operations domain and its workbenches (FIX-OPS-001 to 005, FIX-OPSW-009 to 011, FIX-VS-009) are Wave 8; the interim path for dispatch and service exceptions is OD-W5-02, never a table edit (specification section 20).

**With the open Wave 4 live halves.** FIX-VS-004 Part 2 is open. The suspended-but-assigned founder item (OD-W4-10, GAP-1, GAP-2), the technician location and ETA decisions (OD-W4-05, OD-W4-06), the offer notification path (OD-W4-07), booking terms (OD-W4-08), the after-completion access period (OD-W4-09) and the brief's media and facts (OD-W4-15, OD-W4-16) stay open and are referenced, not resolved, here.

## 7. Exit criteria (draft)

- A technician can record a finding, confirm scope, record tasks, parts and evidence and complete work in Development and Staging; the homeowner can read the confirmed scope (FIX-VS-005).
- A technician-confirmed finding is stored and shown distinct from the AI preliminary diagnosis (invariant 1).
- Every approved scope references an immutable scope version; a scope change is versioned, approved or rejected by the homeowner and auditable (invariants 2 and 3).
- No extra work requiring approval proceeds without a current valid approval; an approval of a stale version returns a conflict and writes nothing (invariants 3 and 4).
- Completion is refused unless the configured evidence conditions are met, and with none configured it reaches a person (invariant 5; OD-W5-08).
- With any unknown dependency answer, scope approval, safety and required evidence fail closed and a person resolves (specification section 17).
- No price, payment, location or address field leaks beyond what policy allows.
- `FIX-VS-005` and `FIX-VS-006` pass in CI and on Staging, including a forced-failure run that ends in the interim fallback. The roadmap's "tied to payment adjustments" is carried as W5-C6 decides.

## 8. Catalog corrections (proposed: W5-C1 to W5-C8; the founder round decides each; nothing here edits the catalog)

| # | Proposal | Reason |
|---|---|---|
| W5-C1 | Replace the dependencies of FIX-SVC-001 (`-`) and FIX-SVC-002 to 005 with the real ones of section 2.1 | G-5 |
| W5-C2 | Replace `-` for FIX-TECH-007 to 012, FIX-TECH-014 to 019, FIX-HO-011 and FIX-HO-012 with the real dependencies of sections 2.2 and 2.3 | G-5 |
| W5-C3 | FIX-VS-005: list the work-performing rows (catalog has only FIX-SVC-001 and FIX-VS-004). FIX-VS-006: add FIX-TECH-009 and FIX-HO-012 (catalog has only FIX-VS-005) | G-5 |
| W5-C4 | FIX-CON-009: replace "FIX-FUL (Wave 4), FIX-SVC (Wave 5)" with requirement IDs (section 2.4). The draft file `docs/requirements/wave-5/FIX-CON-009.md` carries the same prose line and is left as it is; it takes the correction on approval | G-5; prose tokens are unmet in the sequence tooling |
| W5-C5 | FIX-RISK-007: keep the catalog's two dependencies, add FIX-RISK-004; record that the requirement creates the `Incident` entity and its migration (no table exists) | A reviewer cannot otherwise see the schema change |
| W5-C6 | Record that the "tied to payment adjustments" half of the Phase G exit gate is evidenced by FIX-VS-007 (Wave 6, which already depends on FIX-VS-006), and that Wave 5's exit evidence is the versioned, approved, auditable scope change with the approval event Commerce consumes; do not pull any Commerce row forward unless the founder chooses to | G-1; mirrors W3-C4 and W4-C3 |
| W5-C7 | Specification amendments (section 9), recorded as dated notes at planning: list queries, work-order creation and its relation to Fulfillment states, assignment end on completion, commands for states without one | A-1 to A-3, G-8, G-9 |
| W5-C8 | Optionally split FIX-SVC-002 into two catalog rows (findings, scope and scope change; work, parts, evidence, completion and sign-off) if its plan shows it too large for one review | Size; the plan decides, nothing is split now |

## 9. Specification amendments (proposed; approved only with W5-C7; wording closed at planning)

- Service Execution specification section 8: list queries by technician, homeowner and organization (A-3).
- Section 5 and section 10: how `WorkOrder` relates to Fulfillment's `Appointment` and `ServiceRequest` states, whether `TECHNICIAN_EN_ROUTE` is consumed, and the creation trigger (A-1, G-8).
- Section 7: commands for the states that have none (A-2), once the founder confirms the rules.
- Marketplace Fulfillment specification sections 7 and 10: the command that ends an assignment on completion and the consumer that calls it (G-9).
- Technician App Specification section 5: the work routes keyed as G-11 decides.

## 10. Open decisions (all with options in `founder-decisions-needed.md`)

OD-W5-01 approval, catalog corrections and specification amendments; 02 interim fallback for service exceptions; 03 what needs technician confirmation and customer approval; 04 scope, price and payment adjustments before Commerce; 05 who approves and how strongly; 06 approval timing, rejection outcome, cancellation and concurrency of changes; 07 how the homeowner learns before Engagement; 08 completion evidence and checklist conditions; 09 sign-off, review window and closure before the Wave 7 screen; 10 what the homeowner sees during and after the visit; 11 assignment end, access and retention after completion; 12 offline queue allowlist and device data; 13 credential alert lead times; 14 incidents; 15 contractor job and performance report; 16 field telemetry retention.
