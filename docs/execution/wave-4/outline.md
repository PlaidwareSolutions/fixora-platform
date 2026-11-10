# FIXORA
# Wave 4 Outline: Booking / Matching / Dispatch

**Status:** Drafted 2026-11-09. Approved by the owner with the sequence (pull request #291, 2026-11-09); OD-W4-13 and OD-W4-01 decided in founder round 11 (2026-11-10). This file is not a plan.
**Source of the wave:** Master Requirements Catalog (`docs/06-build/master-requirements-catalog.yaml`, 14 rows with `wave: 4`); revised roadmap section 12 (Phase F, "Vertical Slice 3: Book, Match & Dispatch"; exit gate: "Fixora can fulfill a real job with automated matching and a manual Operations fallback"); Marketplace Fulfillment Domain Specification (`docs/04-domains/05-marketplace-fulfillment.md`); Technician and Homeowner App Specifications; Day-4 architecture section 20 (matching and ranking).
**Rule:** nothing here invents a founder, legal or commercial value or chooses a vendor. Open decisions are `OD-W4-nn` in `founder-decisions-needed.md`. Where a source is silent this file says "the plan decides".

## 1. What Wave 4 is for

A homeowner who has a diagnosis and wants a professional creates a service request. Fixora generates candidates by hard eligibility first (active technician, trade, credentials, insurance, zone, policy, availability), orders what remains by a deterministic rule, offers the job, a technician accepts atomically, an appointment is made, the technician is marked en route and arrives. When automation cannot decide safely, the request reaches a person (specification section 17). Matching stays deterministic; real-time is REST with polling or SSE; technician location stays limited and purpose-specific (roadmap section 12).

Domains built: Marketplace Fulfillment only (state machines of specification section 5, invariants of section 6). Domains used through ports and read APIs, already built: Marketplace Supply, Trust & Risk, Home Intelligence, Diagnosis & AI, Customer & Identity. Domains the roadmap lists for Phase F but this wave does not build: Service Execution (Wave 5; the work-order handoff is the `TECHNICIAN_ASSIGNED` event only), Engagement (Wave 7; no notifications), Operations (Wave 8; see OD-W4-01), Intelligence (Wave 9).

## 2. The 14 catalog rows

Count check: the catalog has 227 rows, 14 with `wave: 4`: FIX-FUL-001 to 005 (5), FIX-VS-004 (1), FIX-HO-008 to 010 (3), FIX-TECH-002 to 006 (5). FIX-TECH-002 to 004 arrived by correction W3-C3 (2026-11-08); FIX-TECH-005 and 006 were Wave 4 in the original catalog.

"Catalog deps" is the catalog's column. "Real dependencies" come from the specifications and the merged Wave 1 to 3 records. Every named predecessor is a catalog row, DONE on `main` unless marked "Wave 3 open" or "Wave 4".

| ID | Title | Catalog deps | Real dependencies | Scope |
|---|---|---|---|---|
| FIX-FUL-001 | Fulfillment: schema, aggregate and repository foundation | - | FIX-DATA-002, 003, 004, FIX-SEC-003, FIX-ID-001, ADR-0011, ADR-0012; FIX-SUP-001 to 005 as the supply side | Creates the `fulfillment` schema for the nine entities; sets the layout; one migration; repositories inside the domain |
| FIX-FUL-003 | Fulfillment: state-machine and invariant enforcement | FIX-FUL-001 | FIX-FUL-001 | `ServiceRequest`, `JobOffer`, `Appointment` machines and invariants 1 to 6 as pure rules with explicit operations |
| FIX-FUL-002 | Fulfillment: command/query application layer | FIX-FUL-001 | FIX-FUL-001, 003, FIX-SUP-005, FIX-RISK-002, 010, FIX-HOME-006, FIX-ID-005, FIX-API-003, 004, ADR-0010, 0011, 0012 | Fifteen commands and seven queries; deterministic candidate generation behind hard eligibility; manual-dispatch escalation. May land in two parts |
| FIX-FUL-004 | Fulfillment: canonical events and consumers | FIX-FUL-002, FIX-EVT-002 | FIX-FUL-002, FIX-EVT-001 to 004, 003B, FIX-DIAG-004, FIX-SUP-004, FIX-RISK-004 | Fourteen events through the outbox; five consumed events; the time-driven jobs (offer expiry, dispatch retry, unfulfilled escalation) |
| FIX-FUL-005 | Fulfillment: authorization, policy, audit and failure tests | FIX-FUL-002 | FIX-FUL-002, 004, FIX-SUP-005, FIX-RISK-010, FIX-ID-005 | The authorization matrix, policy, audit, failure and duplicate-delivery battery |
| FIX-TECH-002 | Job-offer inbox | FIX-FUL-001 to 005, FIX-SUP-005 | FIX-FUL-001 to 005, FIX-SUP-005, FIX-TECH-001 | Technician sees open offers, expiry, blocked and empty states |
| FIX-TECH-003 | Job-offer accept/decline | FIX-FUL-002, 004 | FIX-FUL-002, 004, FIX-TECH-002 | Accept (atomic, server-confirmed) and decline |
| FIX-TECH-004 | Schedule and appointment detail | FIX-FUL | FIX-FUL-002, 004, FIX-TECH-002, 003 | Schedule list and appointment detail; availability entry if OD-W4-11 puts it here (gap G-3 of Wave 3) |
| FIX-HO-008 | Create service request / booking | - | FIX-FUL-002, 004, 005, FIX-HO-007, FIX-DIAG-005, FIX-HOME-006 | Homeowner turns a result into a request; no price or payment |
| FIX-HO-009 | Assignment and appointment tracking | - | FIX-HO-008, FIX-FUL-002, 004 | Request progress, assigned technician (policy-limited), appointment |
| FIX-TECH-005 | En-route/arrival workflow | - | FIX-TECH-004, FIX-FUL-002, 003, 004 | Explicit en-route and arrival transitions; location only if OD-W4-05 allows |
| FIX-HO-010 | Technician ETA/status | - | FIX-HO-009, FIX-TECH-005, FIX-FUL-004, FIX-API-006 | On-the-way and arrived status; ETA only if OD-W4-06 has a source |
| FIX-TECH-006 | Technician diagnostic brief | - | FIX-TECH-003, FIX-FUL-002, FIX-DIAG-002, 005, FIX-HOME-002, FIX-HO-007 (wording) | Assigned technician reads the AI hypothesis and permitted property context; labelled as not a finding |
| FIX-VS-004 | Book + Match + Dispatch end-to-end | FIX-FUL-001, FIX-SUP-005 | All Wave 4 rows, FIX-VS-003 (Wave 3 open: an active eligible technician), FIX-VS-002, the OD-W4-01 path | Exit proof in two parts: CI, then browsers and Staging with a forced-failure run |

## 3. Gaps and ambiguities found while deriving dependencies

- **G-1, the Operations fallback has no tool until Wave 8.** The exit gate says "manual Operations fallback", but the dispatch exception workbench is `FIX-OPSW-006` (Wave 8) and the Operations domain is Wave 8. Same shape as OD-W3-11 and OD-W2-05. OD-W4-01.
- **G-2, notifications.** A technician must learn of an offer and a homeowner of an assignment. Engagement is Wave 7. Until then in-app polling or SSE only. OD-W4-07.
- **G-3, price and payment.** Booking happens before Commerce (Wave 6) and Wave 2 decided no estimate figures. OD-W4-08.
- **G-4, location, ETA and routing.** The specification owns `TechnicianOperationalLocation` and `ETARecord` but fixes no capture, consent, retention or routing source. OD-W4-05, OD-W4-06.
- **G-5, the catalog's dependency column is unreliable for this wave.** FIX-HO-008 to 010 and FIX-TECH-005 and 006 show `-`; FIX-VS-004 lists only FIX-FUL-001 and FIX-SUP-005; FIX-FUL-002 to 005 omit their Supply, Trust & Risk and event predecessors. Correction W4-C1.
- **G-6, Phase F lists domains Wave 4 does not build** (Service Execution, Engagement, Operations, Intelligence). The slice exercises them only as event consumers that do not exist yet, or as the interim fallback.
- **A-1, `SERVICE_REQUEST_CANCELLED`** is consumed by Fulfillment (specification section 10) but is published by no domain specification, and the Fulfillment command list has no `CancelServiceRequest` (only `CancelAppointment`) though `ServiceRequest` has a `CANCELLED` state. The plan of FIX-FUL-002 and 004 decides the producer; the founder should confirm who may cancel a request (OD-W4-10).
- **A-2, `WITHDRAWN` and `UNFULFILLED`** are states with no entering command in specification section 7. The plan records the gap; no transition is invented without a source.
- **A-3, how eligibility is obtained.** Section 11 says synchronous Supply and Trust & Risk calls; ADR-0011's port graph governs the shape. The plan names the ports; nothing here chooses.
- **A-4, `ELIGIBILITY_BLOCK_CLEARED`** is not in the Fulfillment consumed list though Supply consumes it. The plan decides whether to amend.
- **A-5, list queries.** Specification section 8 has no "list my offers" or "list my appointments" query though FIX-TECH-002 and 004 need them. The plan adds them by specification amendment.
- **A-6, the technician diagnostic brief** (FIX-TECH-006) has no backend row for a technician-scoped read of the Diagnosis and Home Intelligence projections. The plan decides which domain adds it.
- **A-7, who sets availability** (Wave 3 gap G-3 stays open until OD-W4-11).

## 4. Lanes (proposed)

| Lane | Requirements, in order | Owner | Notes |
|---|---|---|---|
| A - Fulfillment | FIX-FUL-001, 003, 002, 004, 005 | marketplace-fulfillment | FIX-FUL-001 first and alone: it sets the `fulfillment` layout. The Supply order (001, 003, 002, 004, 005) repeated |
| B - Technician app | FIX-TECH-002, 003, 004, 005, 006 | client/technician | One `apps/technician` owner at a time. Starts when FIX-FUL-005 is DONE (the catalog's own dependency) |
| C - Homeowner app | FIX-HO-008, 009, 010 | client/homeowner | One `apps/homeowner` owner at a time. Starts when FIX-FUL-004 and FIX-HO-007 are DONE; may run beside lane B |
| D - Slice | FIX-VS-004, server-side part, then browser and Staging part | marketplace-fulfillment | Last |

Same concurrency convention as Waves 1 to 3 (proposed): one requirement alone first, then up to three in implementation, disjoint packages, file-ownership maps for `apps/api/src/bootstrap.ts`, the permission seed and `contracts/api/openapi.yaml`.

## 5. Entry gates

1. Wave 3 exit gate met (`FIX-VS-003` DONE). Lane A can start earlier only on the owner's approval, as FIX-SUP-001 did; its inputs are all DONE except FIX-VS-003, which it does not use.
2. The founder has approved this outline and the sequence.
3. OD-W4-13 (catalog corrections) decided.
4. Each requirement's plan approved before it starts.
5. OD-W4-01 (the interim fallback) decided before FIX-FUL-005 starts; every other OD-W4 has a fail-closed placeholder and blocks no build.

## 6. Exit criteria (draft)

- A homeowner can create a service request from a result in Development and Staging, and see its progress.
- Candidates are admitted by hard eligibility before ranking; an ineligible technician is never offered a job, even when a projection is stale (invariants 1 and 4).
- Two simultaneous acceptances produce exactly one assignment (invariants 2 and 3).
- The technician can accept, see the appointment, mark en route and arrived.
- With no active matching policy, or any unknown dependency answer, the request reaches a person; eligibility is never relaxed (specification section 17).
- Manual dispatch applies the same eligibility checks and is audited (invariant 6).
- No price, payment, location or address field leaks beyond what policy allows.
- `FIX-VS-004` passes in CI and on Staging, including a forced-failure run that ends in the interim fallback.

## 7. Open decisions (all with options in `founder-decisions-needed.md`)

OD-W4-01 interim dispatch fallback; 02 offer rules; 03 ordering rule among eligible candidates; 04 appointment model and lead time; 05 technician location; 06 ETA source; 07 offer notification before Engagement; 08 what booking commits the homeowner to; 09 address exposure to technicians; 10 cancellation, no-show and unfulfilled requests; 11 where availability is set; 12 bookable trades and urgency; 13 catalog corrections.

## 8. Catalog corrections (W4-C1 to W4-C4 approved and applied 2026-11-10, round 11)

| # | Proposal | Reason |
|---|---|---|
| W4-C1 | Replace `-` and the short lists with the real dependencies of section 2 | G-5 |
| W4-C2 | Add the missing list queries (A-5) and the producer of `SERVICE_REQUEST_CANCELLED` (A-1) to the Fulfillment specification by amendment, at FIX-FUL-002 planning | Specification gaps |
| W4-C3 | Record the interim fallback of OD-W4-01, once decided, as the "manual Operations fallback" exit evidence; do not pull `FIX-OPSW-006` forward unless the founder chooses to | G-1; mirrors W3-C4 |
| W4-C4 | Optionally split FIX-FUL-002 into two catalog rows (requests and candidates; offers, assignment, appointments) if its plan shows it too large for one review | Size; the plan decides, nothing is split now |

## 9. Specification amendments (approved 2026-11-10, round 11; recorded as dated amendment notes, wording closed at planning)

- Marketplace Fulfillment specification section 8: list queries (A-5).
- Section 7 or 9: who cancels a service request and who publishes `SERVICE_REQUEST_CANCELLED` (A-1).
- Section 10: whether `ELIGIBILITY_BLOCK_CLEARED` is consumed (A-4).
- Technician App Specification section 5: availability entry (OD-W4-11).
