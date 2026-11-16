# FIX-TECH-006 - Phase 1 Plan (technician diagnostic brief)

**Requirement:** `docs/requirements/wave-4/FIX-TECH-006.md` (Wave 4, sequence 13 of 14, P1; owner `client/technician`, but this plan adds a server part). Status stays READY until the build lane starts.
**Branch:** `req/FIX-TECH-006-diagnostic-brief`, worktree `/Users/nawaz/projects/fixora-tech006`, from `main` at `5514a02a`.
**Status of this file:** plan only. Nothing is built, no battery was run, nothing is pushed. The server-surface decision (ambiguity A-6) is for the lead to rule before any build.

## 0. What the check of the code found (facts the plan rests on)

| # | Finding | Where |
| --- | --- | --- |
| F1 | **No technician-scoped HTTP read exists** for the brief. `contracts/api/openapi.yaml` has `getPreliminaryResult` (`/api/v1/diagnostics/{diagnosticId}/result`, permission `diagnostic.read`, a *property* grant of the household), `getDiagnosticEvidence` (`/manage/...`, permission `diagnostic.evidence.read`, staff reviewer, only while a case is under review) and the homeowner property reads (`getPropertyTwin`, `listEquipment`, `getEquipment`, all `property`-typed). A technician holds none of those grants. | `openapi.yaml` 6949, 7604, 3115 |
| F2 | **A domain query for the brief already exists but is unrouted and is wrong for a technician today.** `getTechnicianDiagnosticBrief(deps, caseId)` (Diagnosis, `diagnosis-queries.ts:421`, on the facade as `queries.getTechnicianDiagnosticBrief`, listed in `manifest.yaml:73`) returns `label`, `technician_confirmed`, `diagnostic_case_id`, `property_id`, `equipment_id`, `recommendation_codes` (raw codes). It has **no stop check** (it was not given FIX-HO-007's A-46 rule: a case with a recommendation and a later recorded stop is served), **no governed wording** (raw codes only), and it exposes `property_id` and `diagnostic_case_id`. Only two integration tests touch it. It was a "DTO contract only" in Wave 2 (FIX-DIAG-002 table, `FIX-DIAG-002-plan.md:52`). | `diagnosis-queries.ts:419-436` |
| F3 | **Which domain can prove "assigned technician of this request, while the assignment is live".** Marketplace Fulfillment only. `fulfillment.assignments` row with `ended_at IS NULL` (`loadActiveAssignment`); `getAssignment(userId, requestId)` answers the same refusal (`FULFILLMENT_ACTOR_NOT_PERMITTED`) for an unknown request, a request with no live assignment and another technician's, via `requireOwnTechnician` (lead ruling 13, no existence oracle). The route layer resolves the organization from the active assignment's technician (`lookups.technicianOfRequest`, `technician: 'request'`) and authorizes `technician.appointment.read` in that contractor. An assignment ends (`endAssignment`) when the request is cancelled (`request-commands.ts:414-418`). | `queries.ts:209-225`, `routes/fulfillment.ts:205-226` |
| F4 | **The case and property of a request live in Fulfillment**: `ServiceRequest.diagnosticCaseId`, `propertyId` (`model.ts:26-42`). Fulfillment DTOs deliberately return **no** case id, address, name or contact ("area level only until OD-W4-09", `queries.ts:24-28`). `RequestFacts` (the route-side lookup) carries `propertyId`, area and requester but **not** `diagnosticCaseId`. | `application.ts:202-208` |
| F5 | **The cross-domain pattern for exactly this shape is already in the fulfillment routes.** `FulfillmentRoutesOptions` takes bootstrap-built reader closures over other domains (`diagnosisCase` over `diagnosis.queries.getDiagnosticCase`, `propertyArea` over `homeIntelligence.queries.getProperty`, `contractorOfTechnician` over Supply). The bootstrap is the only module that reaches several domains' application entries (`ARCH_ROUTE_SINGLE_APPLICATION`; ADR-0011 R1 "a response that combines domains is composed in the API layer", S4, depth 1 under P2). The CON-007 `getServiceZoneOptions` route (`routes/supply.ts:304`) is the same idea: the Supply route module composes `options.listServiceRegions()` (Home) with `queries.listTrades()` (Supply). | `routes/fulfillment.ts:61-79`, `bootstrap.ts:386-423` |
| F6 | **Media-link machinery to reuse.** Diagnosis `getDiagnosticEvidence` (reviewer) issues per-asset signed read links: `ObjectStore.signRead` through `withLifetime(..., EVIDENCE_LINK_SECONDS = 300)` (`runtime.ts:358-377`), only for verified, non-rejected, active, `original`/`audio` objects, with an audit row (`diagnostic-evidence.read`) written in the read's own transaction before any link is returned. The reviewer path refuses unless the case is under review, so it cannot be reused as-is; its filter, link and audit steps can. FIX-DIAG-006 is the capture/upload side and the processed-media status; no technician link exists. | `diagnosis-queries.ts:310-366` |
| F7 | **The Home Intelligence reads are homeowner-wide**: `getPropertyTwin` returns the full address, `household_id`, every fact with provenance (`created_by` actor ids, dispute reasons, confidence). Not fit for a technician. HI has `getEquipment` / `listEquipment` (category, model, serial) but nothing technician-scoped, no attribute allowlist, and `PropertyResponse.address` is full. | `dto.ts:41-152` |
| F8 | **Permissions are reference rows in `identity.permissions`, added by a Customer & Identity migration** (0047/0048 did the Part B technician keys; latest migration on `main` is 0051). The `technician` role holds eight technician keys bound to an organization. | `0048_...sql`, `permissions.ts:80-128` |
| F9 | **The technician app so far** reads offers, assignment and appointments (`apps/technician/src/lib/appointments.ts`, `offers`, `schedule`); no brief route. The Technician App Specification lists `/jobs/:id/brief` ("AI/customer evidence and known property context") and says to cache "the diagnostic brief needed for current job" offline (section 11), which collides with "access ends as the server states" (see D6). | spec lines 52, 75, 182, 219 |

## 1. The A-6 answer

### 1.1 Ruling proposed: Fulfillment-owned route, composed in the API layer (R1/S4), reading three owner-domain projections

**One new route in the Marketplace Fulfillment route module, three owner-domain reads behind it.** Fulfillment answers *who may see it and until when* (it owns the assignment); Diagnosis answers *what the result says and the media*; Home Intelligence answers *what the property context is*. The route composes them in `apps/api` exactly as `propertyArea` and `diagnosisCase` already do for booking. Not chosen, and why:

| Option | Verdict |
| --- | --- |
| **(a) Diagnosis read with a Fulfillment authorization port** | Diagnosis would declare a port to Fulfillment ("is this user the live technician of the request that owns this case"). Fulfillment already depends on Diagnosis (it reads the case at booking, via the route), so a Diagnosis -> Fulfillment port closes a cycle in the declared port graph (ADR-0011 S4, `ARCH_DOMAIN_CYCLE`). Rejected. |
| **(b) Fulfillment-composed read (Fulfillment calls Diagnosis and Home from inside its application)** | Violates "Domains do not call one another to build a response" (R1) and the facade-only rule; Fulfillment would need ports to two domains for a read. Rejected. |
| **(c) API-layer composition on the CON-007 precedent** | Chosen. The authorization question is answered by Fulfillment's own query before any other domain is read; the other two domains are called by bootstrap-built closures on their own connections (P1), each facade depth 1 (P2). No new port, no cycle, the pattern the booking route already uses. |

The authorization gate is **Fulfillment's `getAssignment(userId, requestId)` run in the handler**, after the route's resolve-then-authorize (`technician: 'request'`, permission below). That is two independent server-side proofs: the route proves the actor holds the permission in the contractor of the live assignment's technician; the handler proves the signed-in *user* is that technician of the *live* assignment (`requireOwnTechnician`). Both refuse with the one `FULFILLMENT_ACTOR_NOT_PERMITTED` for any non-assigned case (unknown request, no live assignment, another technician, another organization, a suspended or removed technician): no existence oracle. **Corrected in the fix round (M1):** the shared `requireOwnTechnician` admits a `SUSPENDED` Supply row (ACTIVE or SUSPENDED are "working"), so the claim about a suspended technician was false as first built. The brief now adds its own status-aware proof (`activeTechnicianIdsOfUser`, ACTIVE only, in the resolver and the handler); the shared proof and the Supply facade are unchanged, so no other route moves. A removed (`INACTIVE`) row was already not "working" and is refused by the shared proof. Only after this does the handler resolve the case id and property id (server-side, never from the client, never returned).

### 1.2 Proposed operations

All three owners add a **read**; there is **no** write, event, or table change.

**Operation 1 (Fulfillment route, the client's only call): `getTechnicianDiagnosticBrief`**

- `GET /api/v1/technician/service-requests/{requestId}/diagnostic-brief`
- Actor: an authenticated user who is the technician on the request's live assignment. Permission: new `technician.diagnostic-brief.read`, resource type `organization` (D3 of section 6 is the lead's choice between this and reusing `technician.appointment.read`). `technician: 'request'`. Not idempotent (GET), no body, no query parameters.
- Errors: `FULFILLMENT_REQUEST_INVALID` (400, bad id), `FULFILLMENT_ACTOR_NOT_PERMITTED` (403, every non-assigned case), `DIAGNOSIS_RESULT_NOT_READY` (409, no readable result yet), `DIAGNOSIS_STORAGE_UNAVAILABLE` (503 when media is requested and the store is missing), and the standard auth/database codes. A stopped case is **not** an error (D4 below).
- Response `data` (`TechnicianDiagnosticBriefResponse`, replaces the unrouted Diagnosis DTO of the same name; field for field):

```
state:                'READY' | 'STOPPED'                 // the server's word, never recomputed
label:                'PRELIMINARY'                       // constant
technician_confirmed: false                               // constant
request_id:           uuid                                // the path id echoed; no case id, no property id
safety:               { notice: string }                  // ALWAYS present: the governed safety text; first and, when STOPPED, alone
recommendations:      [] when STOPPED, else
                      { text: string, source_type: string, confidence: number | null }[]
                                                          // governed words (recommendationTextFor); no raw code
presentation:         null when STOPPED, else
                      { wording_set_id, wording_version, release_status,
                        preliminary_label, confidence_notice, limitations_notice,
                        reviewed_notice: string | null }  // HO-007's governed words; NOT next_step/booking (homeowner-voiced)
scope:                null                                 // never served to a technician: no prose, no template in Wave 4
equipment:            { category_key, model: string|null, serial: string|null } | null
area:                 { postal_code: string|null, service_region_id: string|null }   // the OD-W4-09 placeholder: area only
property_context:     { systems: { category_key }[],
                        facts: { subject: 'property'|'system'|'equipment', attribute: string,
                                 value: string|number|boolean|null, status: string }[] }
                                                          // allowlisted attributes only; provenance, actor ids, dispute detail removed
media:                { state: 'AVAILABLE' | 'NOT_RELEASED',
                        assets: { asset_id, content_type, read_url, expires_at }[] }   // [] unless AVAILABLE
```

No price, range, figure, address, name, contact, household or requester id, case id, property id, reviewer, policy, prompt, or model detail appears. A currency/price test pins it (as FIX-HO-007 does).

**Operation 2 (Diagnosis query, facade only, no route): `GetTechnicianDiagnosticBrief` (rewritten)**

`queries.getTechnicianDiagnosticBrief(caseId, { actor, serviceRequestId })` returns the result part: `state`, safety notice, recommendations with governed text, `presentation` subset, `equipment_id` (used only by the composition to ask Home; not forwarded), `media`. Rules:
1. Status in `{CUSTOMER_DECISION, CLOSED}` and at least one recommendation, else `DIAGNOSIS_RESULT_NOT_READY` (as today and as `getPreliminaryResult`).
2. **The A-46 stop rule, shared** (`isStopRecorded` over stored check, analyses, reviews; F2 is a live defect of the unrouted query that the build fixes): a recorded stop returns `state: 'STOPPED'`, the A-17 `deny` notice as `safety.notice`, no recommendations, no presentation, no media.
3. In READY state `safety.notice` is the HO-007 `safety_instruction` (governed, placeholder, refused in release composition by the existing gate).
4. Scope prose is **never** returned (`scope` is not a field; D5).
5. Media (section 1.3) is attached by a separate Diagnosis query `getTechnicianBriefMedia`, not by this one, so the gate is testable on its own.

**Operation 3 (Home Intelligence query, facade only, no route): `GetTechnicianPropertyContext(propertyId, equipmentId | null)`**

Returns the technician projection of the twin: the case's equipment (category, model, serial), the property's systems (category only), and current facts (status not `SUPERSEDED`) **filtered by an allowlist of attributes** held as governed HI configuration. The allowlist is a founder/privacy value that does not exist (section 4); until it is set the list is empty and `facts: []` (fail closed). No address, no `household_id`, no provenance block, no `created_by`, no dispute reason. An unknown or archived property answers `HOME_PROPERTY_NOT_FOUND` which the composition maps to the same refusal as a non-assigned request (no oracle).

**Composition (bootstrap)**: `FulfillmentRoutesOptions` gains `diagnosticBrief(caseId, ctx)` and `propertyContext(propertyId, equipmentId)` closures (over `diagnosis.queries` and `homeIntelligence.queries`, each on its own connection, S4), and `RequestFacts` gains `diagnosticCaseId` (additive; still never returned to a client). The route module still imports one domain's application entry (Fulfillment).

### 1.3 Media links: short-lived, assignment-scoped, existing machinery

- New Diagnosis query `getTechnicianBriefMedia(caseId, { actor, serviceRequestId })`, in `diagnosis-queries.ts` beside `getDiagnosticEvidence`, reusing `withLifetime(store.signRead(...), EVIDENCE_LINK_SECONDS)` (300 s, the store may shorten), the **same asset filter** (`sourceAssetId === null`, `verifiedAt !== null`, `processingStatus !== 'REJECTED'`, `deletionStatus === 'ACTIVE'`, `original|audio` key) and the same audit step. It refuses (empty list, state `NOT_RELEASED`) unless the case is READY and not stopped. It does **not** relax the reviewer path's "under review" rule; it is a separate query with its own rule.
- **Assignment-scoped means three things:** (1) the links are minted only by a handler that has just passed `getAssignment` for this user and request, in the same HTTP request; (2) the audit row is written *before* any link leaves, naming actor (`user`, the technician), action `technician-brief.media-read`, resource `diagnostic_case`, `after: { asset_count, service_request_id }`; (3) every brief read mints fresh links, so there is no stored, forwardable or refreshable link. A link is a bearer credential and is never logged or put in a URL the app stores.
- **What "access ends when the server says" means concretely (OD-W4-09, fail-closed interim):** access exists exactly while `fulfillment.assignments.ended_at IS NULL` for the request and the actor passes `requireOwnTechnician`. The next read after the assignment ends (cancel, reassignment, any other end path, a suspended technician) answers the same 403 and mints no link. A link already minted outlives the end by at most its own lifetime (300 s or the store's shorter value); that residual is stated, not hidden. Nothing is granted after completion: the period the founder and counsel may allow after completion (OD-W4-09's open half) is **not built**; the interim is "none". The client persists nothing (D6), so no cached copy outlives the session.
- **Release gate for media (design choice, section 6 D2):** the machinery is built and tested; whether a homeowner's media may be shown to a technician at all is a consent question no decision answers (section 4, new stub). Until decided the composition returns `media.state = 'NOT_RELEASED'` and `assets: []`, and the screen says so with a server sentence. No link exists in that state, so the acceptance rule "no media is reachable without a short-lived server-issued link" holds in both states.

### 1.4 Contract and docs

`contracts/api/openapi.yaml` gains `getTechnicianDiagnosticBrief` and its schema (regenerate `contracts/generated`), the Diagnosis and Home specs (`docs/04-domains/03-diagnosis-ai.md`, `02-home-intelligence.md`) gain one amendment each (the new reads, the rewrite of `GetTechnicianDiagnosticBrief`, the A-46 rule applied to it), the Fulfillment spec one line (the route, the `diagnosticCaseId` lookup), `docs/02-architecture` none (no new pattern; ADR-0011's S4 table row added in the existing "declared ports and route compositions" table, as the earlier requirements did), the manifests (`domains/diagnosis-ai/manifest.yaml`, `home-intelligence`), the migration `0052_identity-technician-diagnostic-brief-permission.sql` (number provisional, renumbered at merge, as 0047 did; owner customer-identity; one `identity.permissions` row and one `role_permissions` row for the `technician` role; staff hold none).

## 2. Scope split

### Part A: server (review tier HIGH + security review; authorization, private media, a cross-domain read, a migration)

Files (estimate 28 to 34 files, about 1,000 to 1,300 lines including tests; one lane, one PR):
- Diagnosis: rewrite `getTechnicianDiagnosticBrief`, add `getTechnicianBriefMedia`, DTO (`dto.ts`), facade (`contracts/application.ts`), manifest, error-code lists; domain integration tests over PostgreSQL (stop rule, READY, not ready, safety-closed, media filter, audit row, no link when not released). About 250 lines production, 400 test.
- Home Intelligence: `GetTechnicianPropertyContext`, DTO, governed allowlist (empty default), facade, manifest, integration tests (allowlist applied, no address/household/provenance, unknown property). About 120 production, 200 test.
- Fulfillment + API: `RequestFacts.diagnosticCaseId`, route, options, bootstrap closures, permission const, migration, OpenAPI plus generated copies. About 200 production, 120 contract.
- Authorization matrix rows (section 5), the inventory guards, the leak scan, the audit-before-link test.

### Part B: client (review tier STANDARD, presentation)

`apps/technician`: `lib/brief/{load,use-brief}.ts`, `components/brief/*`, `app/jobs/[requestId]/brief/page.tsx` (or the existing route layout: confirmed at build), a link from the assignment/schedule screen, labels/safety-first/stale/not-ready/stopped/not-assigned views, media tiles from the links (no URL persisted), reporter funnel events without content, source scan, unit + view tests, one e2e route plus axe. Estimate 14 to 18 files, about 700 to 900 lines including tests. Depends on Part A being on `main` (or stacked on it) for the generated client types; it cannot start until A's contract is merged.

**Order:** A first (ruled, built, reviewed, merged), then B. Do not combine: A needs HIGH review and security evidence, B does not, and a combined PR would lift B to HIGH.

## 3. What is NOT built

- Recording findings, scope, or any technician input (Wave 5; Service Execution). No write route, no event, no table.
- **Any price, range or estimate**: the DTO has no field for one (OD-W2-06/FD-12; OD-W4-08 open) and the client has no code path for one.
- **Any public or stable URL**: media links are signed, short-lived, never stored or logged by the app; no unsigned object URL exists.
- Address, name, contact, household or requester identity (OD-W4-09: area only until decided; full address after acceptance is the recommended option A, not decided).
- Scope prose or any template content; the homeowner's `next_step_notice` / `booking_notice` (homeowner-voiced, wrong audience).
- The post-completion access period (OD-W4-09's open half); the allowlist of property facts a technician may see (empty until decided).
- Any AI call (the brief reads stored results); any new event; any consumer.
- Offline persistence of the brief (D6).

## 4. Open decisions touched

| Ref | What | Interim in this plan (fails closed) |
| --- | --- | --- |
| **OD-W4-09** (founder, privacy; register `docs/execution/wave-4/founder-decisions-needed.md:96`) | What a technician may see of the customer, and when; period access lasts after completion is the founder's and counsel's | Technician DTOs carry area-level fields only (the register's own placeholder). Access = live assignment only; the 403 on the next read after `ended_at`; nothing after completion; links at most 300 s. Recommended option A is not applied beyond what the placeholder allows (no address in the brief). |
| **New stub needed: technician sight of homeowner media** (not in the register; the lead assigns the `OD-W4-nn` number and the founder-with-counsel owner) | May the homeowner's captured photos, video and audio be shown to an assigned technician, under which consent? The existing `media_capture` and `audio_narration` consents were written for capture and analysis (FIX-DIAG-004); no decision says they cover technician access. FD-14 covers one-year raw media retention, not onward viewing. | `media.state = NOT_RELEASED`, no link. The machinery is tested but off. |
| **New stub needed: allowlist of property facts a technician may see** (founder, privacy) | Which attributes of the twin are "permitted property context" (requirement: "the property context they are allowed to see"). No decision names any. | Empty allowlist: the equipment's category, model and serial, system categories, and the area only. |
| **Release wording** (OD-W2-04 and OD-W2-07, counsel): the technician-facing safety instruction, preliminary label, limitations, confidence sentence | Reuses HO-007's governed `ResultWording` set; today a "PLACEHOLDER (not for release)" set, refused by the release composition. A technician-voiced variant is counsel's. | Reuse the homeowner fields that are audience-neutral (label, limitations, confidence, reviewed); omit `next_step`/`booking`. A release composition refuses the placeholder unchanged. |
| **OD-W4-13** (decided round 11, 2026-11-10) | Referenced by the requirement; nothing further to apply here beyond reading it before build. | Read in full by the build lane before use. |
| Ambiguity **A-6** | This plan's answer (section 1) | Recorded here; the Diagnosis and Home amendments carry the next free A-numbers at build (do not reuse numbers held by an unmerged lane). |

No value is invented: no allowlist entries, no link lifetime beyond the existing 300 s constant, no retention period, no wording.

## 5. Test strategy

### Part A

- **Domain (PostgreSQL):** Diagnosis brief: READY serves governed text, never a raw code, never `property_id`/case id, never scope; a case with a recommendation **and** a later recorded stop (stored `deny`, escalated analysis, escalated review: each branch, as HO-007 M4) answers `STOPPED` with no recommendations; a safety-closed case and a case with no recommendation answer `DIAGNOSIS_RESULT_NOT_READY`; media: filter (unverified, REJECTED, deleted, derivative objects excluded), audit row written before links, links carry the 300 s lifetime, a missing store answers `DIAGNOSIS_STORAGE_UNAVAILABLE` only when media is released, `NOT_RELEASED` mints nothing. Home: allowlist applied, empty by default, no address/household/provenance field in the JSON (a deep key scan), unknown and archived property.
- **API (route-level, real authorizer and bootstrap):** the happy path; **assigned, ended-assignment, other technician (same company), other organization, suspended technician, removed member, homeowner owner and member, every staff role, a user with no technician row, unauthenticated** each answer the stated status with the identical 403 body for the non-assigned set (no oracle: the response for an unknown request id equals that of another technician's request); the permission is exercised by revoking only it; a request whose assignment ends **between two reads** answers 403 on the second and mints no link; a failing Diagnosis, Home or store read fails closed with a stable code and no partial body (S6); log scan (no link, no wording, no case id in logs or in the audit `after`); response key allowlist test (the exact field set above, nothing else); the replay/ordering of audit before links.
- **Authorization matrix (FUL-005 two-way inventory pattern):** `apps/api/src/fulfillment-matrix.integration.test.ts` asserts the matrix covers **exactly** the operation ids of the real route table, each with its permission key (26 today, so 27 with this route: a 28th route without a row, or a row for a route that vanished, fails). The new row is run against every actor kind of the existing grid (13 kinds); the expected cell is allow for the assigned technician only. Add the matching permission-inventory guard: the technician role holds the new key; no staff role and no household role does (`identity.role_permissions` read back). The domain-level matrix (`authorization-matrix.integration.test.ts` in Fulfillment) has no new command, so its command inventory stays unchanged and the guard is asserted to still pass.
- **Contract:** `contracts:validate`, generated client current, `x-fixora-error-codes` equal to the route's declared errors; migration schema test (the key exists once, `organization`-typed, `recovery_allowed = false`, held by `technician` only); architecture suite (`ARCH_ROUTE_SINGLE_APPLICATION`, `ARCH_DOMAIN_CYCLE`, no `Transaction` in facades) green with no allowlist change.

### Part B

Unit/view tests: every section from the DTO; label first; safety first and alone when `STOPPED` (no recommendations, no media tiles, no next step); stale notice keeps the safety text (memory only); not-ready and not-assigned (403) show the shared state view with no data leak; media tiles render from `read_url` only when `AVAILABLE`, `NOT_RELEASED` shows the server sentence, the link is not persisted, logged, reported or put in a router URL (source scan); **hostile-field proofs**: every server string (text, notices, attribute, value, category, model, serial) rendered as text, with `<script>`, `javascript:`/`data:` link text, HTML entities, very long strings, RTL marks and control characters in each field; a hostile `read_url` (non-https, `javascript:`, a data URL, a different host) is not rendered as a link or is rejected by a URL check; source scan (no sentence, no currency, no price/estimate/quote word, no `localStorage`/`sessionStorage`/IndexedDB/cache API). Accessibility: heading order, the safety section takes focus on arrival and is described by its sentence (HO-007 D3), axe on each state, tap targets per the Client Experience Standard. One e2e path from the schedule/assignment screen to the brief and back, plus the not-assigned state. No real device was run (stated at hand-over, as before).

### Break-by-hand table (skeleton; each rule broken once after commit, test run, failure read for its reason, restored with `git checkout`; recorded in section 8 of this file at build)

| # | Rule | Break | Expected failing proof |
| --- | --- | --- | --- |
| A1 | Only the live assignment's technician reads | skip `getAssignment` in the handler | matrix: other-technician and ended-assignment cells |
| A2 | Another technician of the same company is refused | route authorizes by organization only | same-company cell |
| A3 | Assignment end closes access | read the assignment without `ended_at IS NULL` | ended-assignment test |
| A4 | A recorded stop is never a result (A-46) | remove the stop check in the brief | the three stop-branch domain tests |
| A5 | Brief returns no case id, property id, address, household, requester | add `property_id` to the DTO | key-allowlist test |
| A6 | Media only via signed, short-lived link | return an object key / unsigned URL | media test and scan |
| A7 | Link lifetime is the constant | sign with no lifetime | lifetime test |
| A8 | Audit row precedes any link | audit after links | audit-order test |
| A9 | `NOT_RELEASED` mints nothing | sign regardless | not-released test |
| A10 | Property context strips provenance and actors | return `created_by` | deep key scan |
| A11 | Allowlist applied; empty by default fails closed | return all facts | allowlist test |
| A12 | A failing read fails closed | catch and return partial | S6 test |
| A13 | Matrix inventory is exact | add a route with no row | inventory guard |
| A14 | No oracle | unknown id answers 404 | oracle-equality test |
| B1 | Safety first and alone | move or render recommendations on `STOPPED` | view test |
| B2 | Labels match HO-007 | drop the preliminary label | view test |
| B3 | No price | add a currency formatter | scan + render test |
| B4 | No persisted brief | write to storage | scan |
| B5 | No link persisted or reported | put `read_url` in a report | scan |
| B6 | Hostile fields are text | render with `dangerouslySetInnerHTML` | hostile-field tests |
| B7 | Hostile URL refused | render any `read_url` as is | URL test |
| B8 | 403 shows nothing | keep the last brief on 403 | load test |

## 6. Risks and the genuine design choices (for the lead's ruling)

**Risks.** (1) The first routed use of a technician reading homeowner-created content: a privacy and consent exposure, hence tier HIGH and the two new stubs. (2) A time-of-check gap between the assignment proof and the Diagnosis and Home reads and the link lifetime: bounded to one request plus at most 300 s, stated. (3) The unrouted domain query F2 is already a latent leak (no stop rule); the build fixes it, and the test pins it. (4) Rewriting `TechnicianDiagnosticBriefResponse` changes a facade DTO that only two tests use (checked), so no consumer breaks. (5) Part A touches four areas (Diagnosis, Home, Fulfillment/API, migration) and risks merge conflicts with other lanes on `openapi.yaml`, `bootstrap.ts` and the domain specs (additive one-liners; lead orders the merges). (6) Wording is homeowner-voiced; technician-voiced wording is counsel's and not available.

**D1. Where the route and the authorization live.** *Recommended:* Fulfillment route composed in the API layer (section 1.1, option c). Alternatives (a) and (b) are rejected on ADR-0011 grounds (S4 cycle; R1). A fourth, a new Diagnosis route with the assignment passed in as a bootstrap closure, is workable but puts the authorization decision in the domain that does not own it and splits "who may" from the route that enforces it; it also needs the organization resolved from a Fulfillment lookup anyway. Ruling needed: confirm (c).

**D2. Media: build-and-gate or defer.** *Recommended:* build the link machinery now, tested, with media off (`NOT_RELEASED`) until a founder/counsel decision on technician sight of homeowner media exists. The requirement's third acceptance criterion needs the link path to exist, and building it later would reopen Part A. Alternative: omit `media` from the DTO entirely and add it in a later requirement (smaller Part A, but AC-3 and "show media only through short-lived links" would be unmet and a Wave 4 follow-up needed). Ruling needed: build-and-gate (recommended) or defer; and whether the lead records the new stub number.

**D3. New permission key or reuse `technician.appointment.read`.** *Recommended:* a new key `technician.diagnostic-brief.read` (one migration, reference rows only, `technician` role): the brief exposes AI output and homeowner-derived data, a materially wider read than an appointment window, and a separate key lets Operations withdraw it independently and keeps the matrix honest. Alternative: reuse the appointment key (no migration, no Customer & Identity file, smaller Part A), at the cost of one key guarding two sensitivities. Ruling needed.

**D4. A stopped case: 200 with `STOPPED` or 409 not-ready.** *Recommended:* 200 with `state: 'STOPPED'` and the governed safety notice alone, so a technician about to travel is told rather than shown an error page (safety first, HO-007 shape); no analysis detail is revealed. Alternative: the homeowner's 409 `DIAGNOSIS_RESULT_NOT_READY` (simpler, one fewer state, but the technician learns nothing and may not know why the brief vanished). **Note (fix round, m2):** a stop recorded BEFORE a result exists (the case is not `CUSTOMER_DECISION` or `CLOSED`, or a safety-closed case has no recommendation) answers 409 `DIAGNOSIS_RESULT_NOT_READY`, not `STOPPED`, because the status and recommendation checks come first. "The technician is told" holds only for a stop after a result. Part B treats 409 as a safe not-ready state. **Stop rule (m3):** `isStopRecorded` reads the LATEST safety check (the shared HO-007 rule), so a later `allow` check clears a stored `deny`; inherited, not new here.

**D5. Scope prose.** *Recommended:* never served to a technician in Wave 4 (reviewer free prose is internal; templates are not decided). Not a ruling request unless the lead disagrees.

**D6. Offline caching** (spec section 11 says to cache the brief; the requirement says access ends as the server states). *Recommended:* component memory only, marked stale with the safety text inside the same block, no browser storage (HO-007 M9, D-12 precedent), because a persisted brief cannot be recalled when access ends and OD-W4-09's retention is open. A later PWA cache needs the OD-W4-09 answer plus a server-driven purge. Ruling needed only if the lead prefers a persisted cache.

## 7. Phase 1 summary for the lead

Needed from the lead before build: rulings on D1 to D4 (D5 and D6 as stated unless overruled); the numbers and owners for the two new register stubs (technician sight of media; the property-facts allowlist); whether Part A may stack on a lane that touches `openapi.yaml`/`bootstrap.ts`. Part A is HIGH + security; Part B is STANDARD and stacks on A. Nothing here needs an ADR (no new pattern; S4/R1 as already used), a vendor, or spend.

## 8. Build record, Part A (2026-11-15)

Part A is built on branch `req/FIX-TECH-006-diagnostic-brief`. Lead rulings applied: D1 (Fulfillment route composed in the API layer), D2 (media machinery built, `media.state = NOT_RELEASED`, no link until OD-W4-15), D3 (key `technician.diagnostic-brief.read`, migration 0052), D4 (a stopped case is a 200 `STOPPED`), D5 (no scope prose), D6 (memory-only brief, recorded as an amendment to Technician App Specification section 11). Founder stubs added: OD-W4-15 (media consent) and OD-W4-16 (fact allowlist).

**Departures from the plan text, for the lead.** (1) The route proves the live assignment **before** it names the organization (`technician: 'assigned'`: `GetAssignment` runs inside the organization resolver), so every authenticated actor who is not the caller's own live assignment (a colleague, another company, an administrator, staff, a homeowner, a user with no technician row, an unknown request, an ended assignment) meets the one `FULFILLMENT_ACTOR_NOT_PERMITTED` 403 with byte-identical bodies; the plan's two-proof wording had a colleague refused with a different code than everyone else (the existing `getAssignment` behaviour). The handler proves the assignment a second time right before any data is read. (2) The Diagnosis brief query takes a case id only (it decides no access); the actor and the request id go to the media query, which is where the audit row is written. (3) The media gate is the composition option `technicianMediaReleased` (default off), so flipping OD-W4-15 later is a value plus a consent check in the release condition. (4) The fact allowlist is the Home composition option `technicianFactAllowlist` (default empty).

### Break-by-hand (Part A), each break committed-state, test run, failure read, restored with `git checkout`

| # | Break | Failing proof (reason read) |
| --- | --- | --- |
| A1 | resolver skips `getAssignment` | no-oracle test through the outsider, unknown-request and no-technician-row kinds (`AUTH_FORBIDDEN` instead of the domain code) and the access-ends test; **corrected record:** the colleague cell does not fail (the handler's proof refuses it with the same bytes) |
| A1b | handler skips its second proof | **corrected in the fix round (M2):** the first build recorded "no failure, by design", which was an overclaim: a counting stub CAN open the gap without a race. The new test (`technician-brief-proof.test.ts`) injects an application whose `getAssignment` succeeds on call 1 (the resolver) and refuses on call 2 (the handler) and expects the 403 and ZERO calls to the brief, property-context and media readers; without the handler's proof it fails (the readers are called) |
| A2 | organization only (no assignment proof) | **corrected record:** the colleague refusal is redundant per layer: with the resolver proof removed, the colleague passes the authorizer and the handler's proof refuses with the same `FULFILLMENT_ACTOR_NOT_PERMITTED` bytes, so the colleague cell does NOT fail. The no-oracle test fails through the outsider and unknown-request kinds (they become `AUTH_FORBIDDEN`). Each layer alone refuses the colleague with the same bytes |
| A3 | assignment read without `ended_at IS NULL` | no-oracle and access-ends tests: an ended assignment still answers 200 |
| A4 | no stop check in the brief | domain stop-rule test (three branches): `READY` instead of `STOPPED` |
| A5 | `property_id` added to the response | key-allowlist test (and the response schema check) |
| A6 | object key returned as the link | media test: link is not a signed store link |
| A7 | signed with no lifetime | media test: lifetime `[undefined]` instead of `[300]` |
| A8 | audit written after the links | media test: order `sign, audit` instead of `audit, sign` |
| A9 | `NOT_RELEASED` mints regardless | not-released test: `AVAILABLE` returned |
| A10 | `created_by` added to the context | context test: extra key |
| A11 | allowlist ignored | context and happy-path tests: every fact served |
| A11b | `next_step_notice` added to the presentation | brief test: presentation key set |
| A12 | a failed Home read caught, partial brief returned | S6 test: 200 instead of 5xx |
| A13 | a route with no matrix row (row removed) | inventory test: 26 rows, 27 routes |
| A14 | unknown request answers 404 | no-oracle test |

### Part B contract (cross-field invariants the client may rely on; fix round m8)

The schema is a flat object, not a union on `state`, so these rules are stated here. They are enforced by the route and pinned by tests.

- `state = STOPPED` implies `presentation` null, `recommendations` `[]`, `equipment` null, `area` with both fields null, `property_context` empty (`systems` `[]`, `facts` `[]`) and `media` `{ state: NOT_RELEASED, assets: [] }`. The `safety.notice` is the only content.
- `403 FULFILLMENT_ACTOR_NOT_PERMITTED` is the only refusal a non-assigned caller sees (unknown request, no live assignment, an ended one, a colleague, another company, a suspended or removed technician, any other user), with byte-identical bodies.
- `409 DIAGNOSIS_RESULT_NOT_READY` means not ready (a safe state, not data): no readable result yet, including a stop recorded before a result exists (D4 note).
- `403 AUTH_FORBIDDEN` means an assigned technician whose key was withdrawn or whose membership ended; only a live assignee can see it.
- Media links are never stored: the brief is memory-only on the client, and every read mints fresh links (none while `NOT_RELEASED`, which is the case until OD-W4-15 flips).
- A READY body with an empty or unusable `safety.notice` is unreadable (safety must lead; the client shows nothing rather than a brief without it).
- `scope` is always null. `confidence` is null for `HUMAN_REVIEWED` recommendations. `technician_confirmed` is always false and `label` always `PRELIMINARY`.
- Not rechecked by the client, on purpose: the `confidence` / `HUMAN_REVIEWED` combination (confidence is validated as a number or null and never shown) and the STOPPED implications (the body is ignored apart from the notice). The client does check `scope === null` on READY, because its "not a scope of work" line rests on it.
- `DIAGNOSIS_STORAGE_UNAVAILABLE` is declared on the route and in OpenAPI but unreachable while media is dark (the gate answers before any store check); it becomes reachable at the OD-W4-15 flip, so it stays declared.

### Hand-offs recorded by the fix round

- **Wave 5 (assignment end on completion).** Today only a cancel calls `endAssignment`; completing a request does not end the assignment. Brief access therefore follows the request state until Wave 5 ends assignments on completion. Wave 5 must close this (the OD-W4-09 "after completion" period is still undecided; the interim intent is none).
- **OD-W4-16.** The fact allowlist is keyed as (subject, attribute) pairs; `DISPUTED` facts currently pass `isCurrentStatus` (decide when the list is filled).
- **OD-W4-15 flip.** The stop check and a media read run in separate transactions: `READY` with `NOT_RELEASED` is a possible transient pairing to revisit at release time.
- **Founder rule for suspended-but-assigned** (queued under OD-W4-10, from FIX-FUL-004 H-9): the brief refuses a non-ACTIVE assignee until the rule decides; the rule may widen it.

### Deferred, not built

- **Log scan.** Section 5 promised a log scan (no link, no wording, no case id in logs or in the audit `after`). It was NOT built. Media is dark (no link exists to leak), the audit `after` holds only ids and a count and is asserted by the media tests, and the key-allowlist test pins the body. Deferred explicitly to the OD-W4-15 flip, where a link first exists.

### Matrix narrative (m9)

The Fulfillment authorization grid has had 13 actor kinds since FIX-FUL-005; the old title said 12 and was stale. This requirement adds a ROW (27 routes), not an actor kind. The "26x12 to 27x13" growth in the diff is a title correction plus the new row, not a new actor.

## 9. Fix round (2026-11-15; HIGH review ACCEPT WITH NOTES, security review clean)

| Finding | What changed |
| --- | --- |
| **M1** suspended technician not refused | New route option `activeTechnicianIdsOfUser` (bootstrap, e2e server, identity-api harness: Supply `techniciansOfUser` filtered to `status = ACTIVE`; the stub refuses). One helper `proveActiveAssignee` runs `getAssignment`, then the request's technician, then membership in the ACTIVE list, in the resolver AND the handler. `requireOwnTechnician` and the Supply facade are untouched. The no-oracle test gains a suspended and a removed (INACTIVE) technician with live assignments (nine kinds, one body); a status-flip test shows the refusal is the status, and that `getAssignment` still answers 200 for the suspended technician; a removed-member test pins `AUTH_FORBIDDEN` (assignee-only). Plan 1.1 and the register corrected; interim recorded under OD-W4-10 in `founder-decisions-needed.md`. |
| **M2** second proof untested; A1/A1b/A2 text | `routes/technician-brief-proof.test.ts`: counting stub, call 1 succeeds, call 2 refuses, zero reads. Break-by-hand rows corrected. |
| **m1** | A-49 / A-50 labels and the stub line fixed in `03-diagnosis-ai.md` (manifest comment follows). |
| **m2, m3** | D4 note (409 before a result; latest-check rule), also in `03-diagnosis-ai.md` A-49. |
| **m4, m7** | Lines under OD-W4-15 and OD-W4-16; OD-W4-16 keyed as (subject, attribute) pairs. |
| **m5, m8** | Part B contract block above. |
| **m6** | Log scan marked deferred. |
| **m9** | Narrative corrected above. |
| **Security observation (Wave 5)** | Hand-off recorded above. |

## 10. Build record, Part B (2026-11-15)

Part B is built on branch `req/FIX-TECH-006-brief-screen`, stacked on `main` after Part A (PR #355). Files: `apps/technician/src/lib/brief.ts` (the allowlist parse and the one read), `components/brief.tsx` (the screen), `app/jobs/[requestId]/brief/page.tsx`, `lib/routes.ts` (`briefPath`, UUID-validated: returns no link for any other id and never throws), a link from the appointment detail, unit tests for the parse and the renderings, scan pins in `lib/source-scan.test.ts`, and the e2e spec `tests/e2e/src/specs/tech-006-brief.spec.ts`.

**Rules applied.**
- Copy comes only from codes that prove it. Any 403 (the byte-identical `FULFILLMENT_ACTOR_NOT_PERMITTED`, and `AUTH_FORBIDDEN`) is one neutral "This brief is not available to you" with no reason and no retry. A 409 `DIAGNOSIS_RESULT_NOT_READY` is a calm not-ready state with a retry. Any other failure stays an ordinary failure state. "Preliminary, not a confirmed finding and not a scope" is stated only because `label = PRELIMINARY` and `technician_confirmed = false` are both present exactly; otherwise the body is unreadable and nothing from it shows.
- `STOPPED` reads the safety notice and nothing else of the body; the view is the notice and a way back.
- Media is dark unless `media.state = AVAILABLE` and every asset is valid in full (uuid id, `image|video|audio` content type, https link without credentials, parseable and unexpired `expires_at`); otherwise no tile, heading or placeholder exists. The link is held in memory for one render and appears only as the `src` of a media element; it is never reported, stored, logged or put in a route.
- No href is built from server data. The contract carries no address, so `lib/maps-link.ts` does not exist in this app and is not needed. The only links are routes of this app.
- No time is rendered, so no UTC label applies (the only time field, `expires_at`, is checked and never shown).
- Every server string is cleaned of control and format characters (bidi overrides, isolates, zero-width marks), length-bounded and rendered as React text. `UNSAFE_CHARS` strips Cc and Cf only, not U+2028/U+2029, variation selectors or combining stacks: a cosmetic spoofing surface only, accepted because rendering is React text with length bounds.
- The appointment-detail link is drawn only when the appointment's request id passes the UUID check in `briefPath`; otherwise no link (fix round M1: the first build claimed validation that did not exist).
- `scope` must be exactly null on a READY body, else the body is unreadable (fix round m1).

**Departures from the Part B plan text, with reasons.**
1. Route `/jobs/[requestId]/brief` as planned; a link from the appointment detail (the app has no other job screen yet). The link is always shown, since the client cannot know the server will refuse; the server's 403 is the only authority.
2. No stale notice and no polling: the brief is read on arrival and on an explicit "Check for an update" or retry. A stale copy therefore never exists (D6 is satisfied more strictly).
3. Recommendations are shown only together with the governed `presentation` words (label, confidence and limitations notices). A malformed or absent `presentation` hides the recommendations but keeps the safety text. The numeric `confidence` and `source_type` are validated and never shown (the governed sentence is the only confidence statement; no wording maps a number or a source code).
4. A READY body whose `request_id` differs from the requested one, or whose safety notice is empty, is unreadable and shows nothing (fail closed).
5. The planned host check on a hostile `read_url` ("a different host") is not built: no store host is decided or in the contract. The check is https only, no credentials, no whitespace or controls; the CSP (`img-src 'self' data:`, unchanged) blocks any media origin until OD-W4-15 decides one.
6. The planned reporter funnel events were not added (the shared `load_failed` report from `useLoad` is unchanged); no report carries the link or content.
7. The e2e spec runs the screen against mocked API answers except one test against the REAL route (a signed-in non-technician meets the real 403 and the neutral view). A seeded technician with a live assignment and a published diagnosis cannot be built by the E2E composition (the TECH-004 precedent); Part A's API suite proves the route itself.
8. No real device was run.

**Hand-offs for the founder queue.** When OD-W4-15 is decided and media is released, the technician CSP needs an `img-src`/`media-src` entry for the signed-link origin (and the screen then needs a real-device pass); until then released media cannot load even if the server sent it.
