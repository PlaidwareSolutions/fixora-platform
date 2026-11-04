# FIX-HO-003 - Property dashboard / Digital Twin

**Status:** DONE  
**Wave:** 1 - Identity + Property + Policy  
**Sequence:** 20 of 21  
**Priority:** P0  
**Owner:** client/homeowner  
**Participating domains:** Home Intelligence (property, systems, equipment, facts and their provenance, market and community); Customer & Identity (property access, checked by Home Intelligence per ADR-0011 and never by the client)  
**Client applications:** Homeowner (`apps/homeowner`, Railway service `homeowner-web`)  
**Dependencies:** FIX-HO-001, FIX-HOME-002, FIX-HOME-005, FIX-HOME-006  
**Required reading:** Homeowner App Specification (sections 3 to 5, 7 "Onboard Home", 8, 9, 11, 14, 16, 17); Client & Experience Architecture Standard (sections 3, 7, 8, 10, 20, 22, 24, 25, 28); Home Intelligence Domain Specification (sections 3, 5, 6, 8, 11); Architecture Constitution sections 8 and 16; revised roadmap Phase C exit gate (`docs/02-architecture/revised-roadmap.md`, section 9); FD-14 (statements 2 and 6, follow-up F-4); `docs/requirements/wave-1/FIX-HO-001.md`, `FIX-HOME-002.md` and `FIX-HOME-005.md`

## Business Objective

Show the homeowner what Fixora knows about their home, and how it knows it. The dashboard is the first view of the Property Digital Twin: the property, its market and community, its systems and equipment, and for each fact whether it was provided by the homeowner, inferred, derived from a template or confirmed. It makes the revised roadmap's Phase C exit gate visible to the homeowner: Fixora "can clearly distinguish user-provided, inferred, template-derived, and confirmed facts".

## User / Actor

- A signed-in homeowner or household member with access to at least one property.
- A signed-in user whose access to a property was revoked while they were looking at it.

## Preconditions

- FIX-HO-001 is DONE: sign-in, household entry, `@fixora/api-client`, `@fixora/auth-client` and the E2E harness exist.
- FIX-HOME-002 and FIX-HOME-005 are DONE: the property and twin queries are in `contracts/api/openapi.yaml` with server-side authorization and negative tests. FIX-HOME-006 is DONE (through FIX-HOME-005): those responses carry the market reference and name, the market's IANA time zone, and the region and community when known.

## Trigger

The homeowner opens the property route (`/property`, Homeowner App Specification section 5), arrives from onboarding (FIX-HO-002), or selects one of several properties.

## Primary Flow

1. The app loads the household's properties through the FIX-HOME-002 query. With one property it opens its dashboard; with several it shows a property picker.
2. The dashboard loads the twin query (API & Contract Specification section 13 names `GET /api/v1/properties/{id}/twin` as illustrative) and shows the address, the market and community names from the server, and a summary of systems and equipment.
3. Each fact shows, in plain language, the provenance category the server returns (user-provided, inferred, template-derived or confirmed; FIX-HOME-001 fixes the mapping and FIX-HOME-002 returns it), and its status where it is disputed or superseded. The Constitution section 8 `source_type` is shown only as detail. The client maps no source type to a category itself.
4. The equipment screen (`/property/equipment`) lists equipment; an item opens a detail view with its facts, each with source type, observed or effective time and confidence or status (Home Intelligence Domain Specification section 6, invariant 1).
5. Times are shown in the time zone the server data names for the property's market; none is hard-coded.

## Alternative Flows

- **A property just created** (from FIX-HO-002) whose read answers 404 before the access grant arrives: the app retries for a bounded time, then shows a pending state (ADR-0011 option P-a; FIX-VS-001 records the bound).
- **No equipment yet.** An empty state says nothing is recorded and links to the equipment step of FIX-HO-002 for this property (whichever of the two requirements merges second adds the link).
- **Several properties.** The picker lists only properties the server returns for the caller.
- **A fact superseded by a later one.** The current fact is shown; the superseded one is reachable in the fact's history where the query returns it, labelled as superseded, never deleted from view silently.

## Failure Flows

- **Access revoked or property not visible** (404 or 403): the not-found or access-denied state; the client drops every cached copy of that property's data.
- **Twin query unavailable** (retryable code): a retry state; cached data, if shown, is labelled as possibly out of date and no action is taken on it.
- **Unknown provenance category or status value** (a value added to the contract later): shown as "other source" with no confirmation claim, never as confirmed.
- **Session expired:** re-authenticate through FIX-HO-001 and return to the same view.
- **Unexpected failure:** generic error with the correlation reference and a support path.

## Owned / Referenced Entities

No business entity is owned by the client. It reads `Property`, `Address`, `Market`, `Community`, `PropertySystem`, `Equipment`, `EquipmentIdentifier` and `ProvenanceRecord` through Home Intelligence queries only. `PropertyObservation` is deferred to Wave 2 (FIX-HOME-001).

## State Transitions

None. The dashboard is read-only. Fact confidence transitions (`EXPECTED/TEMPLATE -> INFERRED -> HUMAN_REVIEWED -> TECHNICIAN_CONFIRMED`, `DISPUTED`, `SUPERSEDED`) are server transitions of FIX-HOME-003; the client shows them.

## Business Rules / Invariants

- An inferred or template-derived fact is never shown with the wording, icon or style of a confirmed fact (Constitution section 8: "AI inference MUST NOT silently become technician-confirmed or human-confirmed truth").
- Provenance comes from the server; the client never derives or upgrades it.
- The query cache is derived and may be stale (Constitution section 16); it is refetched on navigation and on return to the app, and dropped on 403, 404 and sign-out.
- Property facts belong to the property, not the person (FD-14 statements 2 and 6); the dashboard offers no action that deletes or transfers them.
- No market, community or time-zone value is a client constant.

## Policy Decisions

None. The dashboard evaluates no policy and shows no threshold.

## Authorization

- **Actor:** an authenticated homeowner or household member.
- **Permission:** the read permissions FIX-HOME-002 declares for the property and twin queries, in the ADR-0012 vocabulary, enforced by FIX-HOME-005.
- **Resource relationship:** property access through the household, decided by Customer & Identity.
- **Negative cases:** anonymous (401, sign-in state), another household's property (404, same state as a missing property), access revoked during use (next read 404 or 403, cached data dropped).

## API Contracts

- **Method/path:** the FIX-HOME-002 queries for the property list, the property, the twin, equipment and, where published, provenance history, as published in `contracts/api/openapi.yaml`.
- **Request:** through `@fixora/api-client` only; correlation and client headers as FIX-HO-001.
- **Response:** the `{ data, meta }` envelope; provenance and status values as the contract enumerates them.
- **Errors:** mapped by `code`.
- **Idempotency:** not applicable; read-only.
- **Expected version/concurrency:** not applicable; read-only.

No API operation is added here.

## Events Published

None.

- **Outbox required:** not applicable.

## Events Consumed

None. Freshness comes from refetching over HTTP.

## Background Jobs

None.

## Data Changes

- **Owner schema:** none. No migration.
- **Retention/classification:** the property address and facts are personal data while linked to the household. They are held only in the in-memory query cache, never in persistent browser storage, and cleared on sign-out and on loss of access. The retention of property documents (FD-14 F-4) is not met here because documents are not shown.

## R2 Objects

None. Documents, photos and manuals are not shown.

## Redis Usage

None. Authoritative? No.

## Idempotency

Not applicable: no mutation.

## Concurrency

Not applicable: no mutation. A newer server state replaces the cached one on refetch.

## Audit Requirements

None from the client. Reads are not audited unless FIX-HOME-005 audits a sensitive read; the client sends one `x-correlation-id` per view load.

## Observability

- **Logs:** no client report contains an address or a fact value.
- **Metrics:** query failures by `code` and unknown provenance values through the FIX-HO-001 reporting port.
- **Trace/correlation:** one `x-correlation-id` per view load.
- **Business health:** funnel events `property_dashboard_viewed`, `equipment_list_viewed`, `fact_provenance_viewed`, defined in the app README with `market_id` at most; no analytics vendor or pipeline.

## Security / Privacy

- Authenticated pages are `Cache-Control: no-store`; no service worker caches them.
- Access-denied and not-found states reveal nothing about another household's property.
- Revoked access removes cached data at once.

## Offline Behavior

Online-only for this requirement. When offline, the app shows a connectivity state and does not present cached data as current. Selected safe offline reads are FIX-HO-019 (Wave 7).

## Realtime Behavior

None. HTTP refetch on navigation and on return to the app.

## Ops Fallback

A homeowner who reports a wrong fact is directed to support with the correlation reference. Disputing or correcting a fact in the app is not in this requirement; Operations uses approved Home Intelligence commands.

## Feature Flags

None. Wave 1 has no database-backed flag store (founder decision of 2026-11-02).

## Acceptance Criteria

- [x] AC-01: The dashboard shows the address and the market and community names the server returns for a property created through FIX-HO-002 (E2E). Proof: E2E `ho-003-dashboard.spec.ts` "AC-01, AC-11" (a property created over HTTP, `drainOutbox()` before the first read; the address and the server's market and community names shown; axe clean); passed in the battery at `2889abc`. The address fixture is cast (see the plan, section 2.5).
- [x] AC-02: With a twin fixture containing user-provided, inferred, template-derived and confirmed facts, each is labelled distinctly, and no inferred or template-derived fact uses the confirmed label, icon or style (component tests over every enumerated provenance category; the client shows the category the server returns). Proof: `provenance.test.ts` (exhaustive over the four categories, the confirmed token used by no other), `property-components.test.tsx`, `contract.test.ts` (typed fixtures validated against the generated schema) and the mocked E2E "AC-02, AC-11" (four distinct labels, only the confirmed fact has the confirmed icon, axe clean). Proof limit (HO3-F1): no Wave 1 operation produces inferred, template-derived or confirmed facts, so these categories are proven by schema-validated fixtures, mocked specs and component tests, not by facts created through Home Intelligence operations.
- [x] AC-03: Disputed and superseded facts are labelled as such; an unknown provenance or status value is shown as "other source" and never as confirmed (component test). Proof: unit and component tests for `DISPUTED` and `SUPERSEDED`, unknown category, status and source type ("Other source", never "Confirmed"), the mocked E2E "AC-03" and the real-flow "AC-03" (Disputed badge). Proof limit (HO3-F1): no Wave 1 operation produces inferred, template-derived or confirmed facts, so these categories are proven by schema-validated fixtures, mocked specs and component tests, not by facts created through Home Intelligence operations.
- [x] AC-04: Each fact detail shows source type, observed or effective time and confidence or status (component test). Proof: `fact-detail.test.ts`, component tests and the real-flow E2E "AC-04" (item page: source, times, status; history on request). Facts in the real flow are limited to what Wave 1 operations create; other categories follow HO3-F1 (fixtures).
- [x] AC-05: Times are rendered in the time zone named by the server data; changing the fixture's market time zone changes the rendering and no time-zone literal exists in the client (unit test and bundle check). Proof: `time.test.ts` (one instant under two fixture zones differs; `UTC` fallback), the source scan in `source-scan.test.ts` (no zone literal in the dashboard modules) and `pnpm bundles:check` (`check-homeowner-geography.mjs`, 100 files, 0 findings). Limit: the no-literal part is a source scan plus the bundle check, not a runtime proof.
- [x] AC-06: A household with several properties sees only its own in the picker; another household's property identifier shows the not-found state (E2E against FIX-HOME-005's authorization). Proof: real-flow E2E "AC-06" (another household's id reads exactly like an unknown id), the two-property picker spec and the mocked "AC-06" (same not-found copy for any id). Limit: the second property in the picker spec is created with a varied address cast `as unknown as` the fixture address type (plan, section 2.5).
- [x] AC-07: After the household's access to a property is revoked through the server operation, the next view load shows the not-found or access-denied state and no cached data of that property remains (E2E). Proof: real-flow E2E "AC-07" (revoke through the server operation; next revalidation shows no data) and "AC-07 ... created through the screens" (a property created in the same tab and read once is dropped at once after a revoke); `revalidating-load.test.ts`. The second spec and its test came from the review finding in the plan, section 2.4.
- [x] AC-08: Anonymous access shows the sign-in state and fetches nothing (E2E). Proof: real-flow E2E "AC-08" and mocked "AC-08" (sign-in state, zero property calls).
- [x] AC-09: A property with no equipment shows the empty state; a twin query failure shows the retry state (component tests). Proof: component tests and mocked E2E "AC-09" (a 503 shows the retry state and retrying works; an empty twin shows the empty state with the equipment link); `revalidating-load.test.ts` (stale data kept only through a retryable failure).
- [x] AC-10: No warranty coverage statement and no document is shown (review checklist; FD-13 and FD-14 F-4 stay open). Proof: `source-scan.test.ts` (no warranty, coverage, document, manual or photo wording). Limit: the scan strips the contract key `DOCUMENT_EXTRACTED` and `document.` (browser global) before matching, and the label "Read from a record" for that source type is worth an owner glance.
- [x] AC-11: Each screen passes automated accessibility checks for WCAG 2.2 AA rules that tooling can test; provenance is conveyed by text, not colour alone. Proof: axe (WCAG 2.2 AA) in the E2E specs on the states they cover (dashboard, provenance categories, item page, retry and empty states); labels are text plus an icon with an accessible name, tested in the component tests.
- [x] AC-12: A read of a just-created property that answers 404 is retried for a bounded time and then shows a pending state, never the not-found state of another household's property (component test; ADR-0011 option P-a). Proof: `gated-read.test.ts` (scripted clock: 404 for a recent-creation id waits then pends; another id is not-found at once; 403 never waits), component test of the pending state and real-flow E2E "AC-12" (404 first, then the dashboard). Limit: the real 30-second bound is not E2E-tested on the dashboard; the unit test uses a scripted clock.

## Unit Tests

Provenance category and status to label mapping, exhaustive over the contract's enumeration with an "other source" fallback; time-zone rendering from data; cache invalidation on 403, 404 and sign-out.

## Integration Tests

`@fixora/api-client` against the API with the test provider: property list, twin, equipment and provenance queries; 401, 403 and 404; revoked access.

## Contract Tests

The queries and the provenance and status enumerations the screens rely on exist in `contracts/api/openapi.yaml`; the generated client is current. A new enumeration value fails a test until the mapping names it or accepts the fallback.

## E2E Tests

AC-01, AC-06, AC-07 and AC-08 in `tests/e2e` (the FIX-HO-001 harness), with the real outbox dispatcher and the FIX-ID-004 `PROPERTY_CREATED` consumer running in-process in the E2E composition (`drainOutbox()` waits for it; amended 2026-11-04: no worker or Redis is started here) so that the access grant arrives. Facts of each provenance kind are created only through Home Intelligence operations or the domain's own test fixtures, never by writing `home` tables from the client or the E2E suite.

## Failure Tests

Twin query unavailable; access revoked mid-session; session expiry; unknown enumeration value; offline on load.

## Out of Scope

- Adding or editing equipment and systems (the FIX-HO-002 equipment step); disputing, confirming or correcting facts.
- Warranties and maintenance (FIX-HO-016, Wave 7); documents and manuals; service history (FIX-HO-015, Wave 7).
- Map display.
- Any server operation, migration or event.

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| FD-13 | Warranty and insurance language | Founder | Nothing here: no warranty coverage statement is shown |
| FD-14 F-4 | Retention of property documents and other media classes | Founder; engineering proposes | Nothing here: documents are not shown |
| OD-HO-001-05 | Client analytics vendor (Constitution section 33, "final observability provider") | Founder | Delivery of the funnel events; they are defined only |

## Definition of Done

- [x] Architecture rules satisfied: provenance and access are server-side; the client never upgrades a fact
- [x] Migrations tested (none; stated)
- [x] Contracts updated: generated client current
- [x] Tests pass: unit, integration, contract, E2E, failure, accessibility
- [x] Observability added
- [x] Failure/Ops behavior implemented
- [x] Docs updated: `apps/homeowner/README.md` (routes, events, states)
- [x] Independent review recorded at tier STANDARD
- [ ] Progress report updated for this requirement on the branch (Operating Manual section 24); DONE only by the reconciliation after merge
