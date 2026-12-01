# FIX-HO-015 - Phase 1 Plan and Implementation Record (homeowner: service history)

**Requirement:** `docs/requirements/wave-7/FIX-HO-015.md` (Wave 7, sequence 11 of 19, P1; owner platform; apps `apps/api` and `apps/homeowner`). Amendment A-1 (2026-11-27) is the binding scope: the authorised history route, its OpenAPI operation, the regenerated contract artefacts and API client, and the screen.
**Review tiers:** the route part **HIGH** (a new API contract and an authorization path: A-1); the screen **STANDARD** (presentation). One pull request, merged whole.
**Branch:** `req/FIX-HO-015-service-history`, from `origin/main` at `2fc62d22` (FIX-HOME-008 Part 1, FIX-HO-014 and FIX-HO-016 merged). Not pushed by the builder; the lane lead opens the pull request.
**Decision rule:** the owner removed the plan-approval gate (2026-10-31) and on 2026-12-01 told the lanes to proceed on the recommended options; every decision below is the recommended option, **lead-adopted**, built at once. No founder, legal or commercial value is set here.
**Binding:** OD-W7-09 (OPEN; placeholder C without evidence: only the request's creator sees findings, parts and outcome as text, no photo, nothing for a later owner); OD-W7-20 (OPEN; placeholder B: app shell only, no data read cached) [note 2026-12-01: the register records OD-W7-20 lead-adopted at option A on 2026-11-23; FIX-HO-019 keeps the history text the screen showed on the device under A, `docs/implementation/FIX-HO-019-plan.md`]; W7-C10 and OD-W2-06 (no price, estimate or payment); FD-14 statements 2 and 6 (the history stays with the house; what a later owner sees is OD-W7-09's); Home Intelligence invariant 6 (Service Execution is the authority; the history is a projection); ADR-0011 R1, S4, S5, S6, P1; ADR-0012 (property access through the household grant; R17 (b) staff read); ADR-0013 (no client authority); FIX-HOME-008 plan D-10, hand-offs H-1 and H-2; FIX-HO-014 D-2 and review MINOR-1 (the household reads only current records of completed work, creator only); the FIX-HO-016 record (screen patterns: pure functions, static markup, source scans, a stubbed browser spec held to the contract).

## 1. Understanding

The person who booked a job opens `/history` for one of their homes and sees the completed professional work on it, newest first: when it was completed, the trade, what the technician found, which parts were installed and the outcome, each labelled as confirmed by the technician. The list comes from Home Intelligence's service-history projection (FIX-HOME-008), which already returns an entry only to the request's creator (OD-W7-09 placeholder C, enforced in `ListServiceHistory`). The projection stores no trade and no text, so the API route reads the trade from Marketplace Fulfillment and the text from Service Execution by the ids each entry carries, through their existing reads, and composes the response (ADR-0011 R1, S4). Another household member, a later owner and anyone without access see nothing; a property the caller may not read is indistinguishable from an unknown one. No price, payment, estimate or photo appears anywhere.

### 1.1 Facts read on the branch (`2fc62d22`)

| # | Fact | Where |
| --- | --- | --- |
| F1 | `ListServiceHistory(propertyId, requestingUserId, after?)` is on the Home Intelligence application entry (`queries.listServiceHistory`). It returns `{ property_id, entries, next_after }`, pages of 50 newest first, each entry `work_order_id`, `service_request_id`, `completed_at`, `source_type`, and `findings`, `installed_parts`, `outcomes` with ids, instants, quantity, outcome code, `status` (`CURRENT`/`SUPERSEDED`) and successor ids. No trade, no text, no actor, no price. A malformed `requestingUserId` is a `TypeError`; an unknown or `ARCHIVED` property answers `HOME_PROPERTY_NOT_FOUND`; a malformed or foreign `after` answers `HOME_REQUEST_INVALID` | `domains/home-intelligence/src/application/queries/service-history-queries.ts`; `contracts/application.ts` |
| F2 | Every projected row's `source_type` is `TECHNICIAN_CONFIRMED` (a migration check); outcomes carry no source type (recorded by staff or a system actor) | `0074_home-service-history.sql`; `service-history-projection.ts` |
| F3 | The trade of a request is `trade_code` on Fulfillment's `ServiceRequest`. The existing read `queries.getServiceRequest(id)` returns it (with id, state, version, appointment id: no price, no requester, no property); an unknown id answers `FULFILLMENT_SERVICE_REQUEST_NOT_FOUND`. `lookups.requestFacts` does not carry the trade | `domains/marketplace-fulfillment/src/application/queries/queries.ts`; `contracts/application.ts` |
| F4 | Service Execution's existing household reads `queries.getTechnicianFindings(viewer, id)`, `queries.getInstalledParts(viewer, id)` and `queries.getServiceOutcome(viewer, id)` with a `HOMEOWNER` viewer answer only the request's creator (`forRequestCreator`, asked after the read's transaction closed) and only for completed work (`COMPLETED`, `CUSTOMER_REVIEW`, `CLOSED`), and return only the current rows (review MINOR-1). Any other household viewer gets `SERVICE_ACTOR_NOT_PERMITTED`; a failed Fulfillment port read is `SERVICE_PORT_UNAVAILABLE` (503). The finding DTO has `description`; the part DTO `description`, `manufacturer`, `model_number`, `serial_number`, `equipment_id`; the outcome view `outcome.summary`. No DTO of the three names a price | `domains/service-execution/src/application/queries/queries.ts`; `domain/aggregates/dto.ts` |
| F5 | The household routes over those reads (`getTechnicianFindingsAsHomeowner`, `getInstalledPartsAsHomeowner`, `getServiceOutcome`) already exist (FIX-HO-014); the homeowner app reads them on `/service/[requestId]/complete` (the request's current work order) | `apps/api/src/routes/service-execution.ts`; `apps/homeowner/src/components/service-work/completion-screen.tsx` |
| F6 | The Home routes module may reach only Home's application entry (`ARCH_ROUTE_SINGLE_APPLICATION`); a fact from another domain arrives as a function the bootstrap composes (`propertyAccess`; the technician brief's `composeTechnicianBrief`, which imports one domain and types the others by shape) | `apps/api/src/routes/home.ts`, `routes/index.ts`, `composition/technician-brief.ts`; `tests/architecture/src/lib/rules/domain-application-import.ts` |
| F7 | Property reads use `access(PROPERTY_READ, visibleProperty)`: `property.read` on `property:<id>` in the pipeline before any handler (ADR-0011 S5); a deny answers `HOME_PROPERTY_NOT_FOUND`, the same status, code and body as an unknown id. `property.read` is held by a household `owner` and `member` and by `platform_admin` through ADR-0012 R17 (b) | `apps/api/src/routes/home.ts`; FIX-HOME-009 plan F7 |
| F8 | Every composed route must be a contract operation with the same method, path, operation id, security and the declared error codes (`api.contract.test.ts`); the Home route table is pinned in `routes/home.test.ts` and the Home matrix (`home-matrix.integration.test.ts`, every route by every actor kind, both providers) | those files |
| F9 | The api-client is generated (`node platform/api-contract/dist/cli.js generate`: `contracts/generated/api/*` and `packages/api-client/src/generated/*`); `contracts:validate` fails when stale | `platform/api-contract`; `contracts/generated/README.md` |
| F10 | No `/history` page exists; every page must be classified in `lib/pwa/critical.ts`. The homeowner app tests pure functions, static markup and source scans (no DOM library) and has browser specs under `tests/e2e/src/specs` (FIX-HO-016: a stubbed states spec whose 2xx bodies are held to the contract) | `apps/homeowner/src/lib/pwa/critical.ts`; `tests/e2e/src/specs/ho-016-records-states.spec.ts` |
| F11 | The reporter accepts only allowlisted funnel names (`FUNNEL_EVENTS`, pinned by count) with a closed state | `apps/homeowner/src/lib/reporting.ts`, `reporting.test.ts` |
| F12 | The Homeowner App Specification section 5 lists `/history` "Service history: past work and outcomes"; section 4 places Service History under Property; journey 6 ends in "service history/Digital Twin" with "Technician-confirmed outcome must remain distinguishable from earlier AI hypothesis" | `docs/03-apps/homeowner-app-specification.md` |

## 2. Decisions

| ID | Topic | Adopted (recommended) option | Alternatives rejected, and why |
| --- | --- | --- | --- |
| D-1 | **Split** | **Not split.** Route, contract, client, screen in one pull request; the route part reviewed at HIGH, the screen at STANDARD | Two pull requests: the screen cannot be exercised without the operation, and A-1 moved the route here to land with its consumer |
| D-2 | **Operation** | `GET /api/v1/properties/{propertyId}/service-history`, operation `listServiceHistory`, query `after` (uuid, the previous page's `next_after`), on the Home routes module beside `listWarranties` | A top-level `/service-history?property=`: every property read is nested under the property, so S5's resource is the path id |
| D-3 | **Authorization (ADR-0011 S5)** | `access(PROPERTY_READ, visibleProperty)`, the property reads' own: `property.read` on the property in the pipeline before the handler; a deny is `404 HOME_PROPERTY_NOT_FOUND`, exactly as an unknown id (D5 of FIX-HOME-002). No new permission key, role cell or migration. The handler passes `actingUser(request).userId` (the principal's internal user id) to `ListServiceHistory`, which narrows to the creator's entries (placeholder C); the route neither widens nor repeats that filter (A-1 (1)). A staff reader through R17 (b) passes the check and sees only requests they created (none) | A new `service-history.read` key: a Customer & Identity migration and role cells for no difference in who may open the page (the creator filter is the query's); a route-side creator check: would duplicate the query's rule (A-1 forbids repeating it) |
| D-4 | **Trade (FIX-HOME-008 H-2; A-1 (2))** | Read from Marketplace Fulfillment by the entry's `service_request_id` through its existing read `getServiceRequest` (F3), once per distinct request on the page; only `trade_code` is taken. An unknown request (`FULFILLMENT_SERVICE_REQUEST_NOT_FOUND`) gives `trade_code: null`; any other failure propagates (S6, no partial body) | `requestFacts` plus a new `tradeCode` field: a Fulfillment change (lookup contract) when an existing read already answers; storing the trade in Home: A-1 forbids reading it from Home's tables, and FIX-HOME-008 D-2 stores none |
| D-5 | **Text (FIX-HOME-008 H-2; A-1 (2); OD-W7-09 placeholder C)** | Read from Service Execution through its **existing** household reads (F4) with a `HOMEOWNER` viewer of the principal's id, by the entry's `work_order_id`: findings only when the entry lists a current finding, parts only when it lists a current part, the outcome only when it lists a current outcome. Joined to the projected ids: a finding's `description`, a part's `description`, the outcome's `summary`; a projected record Service Execution does not return as current (superseded, or not yet visible) carries `null` text. `SERVICE_ACTOR_NOT_PERMITTED` (the owner's refusal, F4) leaves that entry's text `null` and is not an error; every other failure propagates (S6). Service Execution re-applies its own creator and completed-work rules, so the owner, not the route, decides what text the household reads (invariant 6) | **A new Service Execution facade query** (text by work-order ids, batched): smaller cost per page but a new owning-domain contract when an existing read fits (the brief: prefer an existing read); recorded as hand-off H-2 if the page cost is measured too high. **Omit the text and link to the completion page only:** loses placeholder C's "as text" on the history page while the reads exist. **Reading Service Execution's tables:** forbidden (no cross-domain repository import) |
| D-6 | **What text and fields are returned (data minimisation)** | Finding description, part description and outcome summary only. Not the part's make, model, serial number or equipment id (the completion page shows those to the creator; the history is a summary, and FIX-HOME-008 D-2 kept make, model and serial out of the projection); not the outcome code as a label (no code list is configured, OD-SVC-002-02, so the screen says "An outcome is recorded." when the summary is null). No actor, technician, evidence, price, estimate, payment or address field exists in the schema (`additionalProperties: false`) | Pass the Service Execution DTOs through: would add version, write options and technician fields the page has no use for |
| D-7 | **Composition (ADR-0011 R1, S4, P1; `ARCH_ROUTE_SINGLE_APPLICATION`)** | `apps/api/src/composition/service-history.ts` (`composeServiceHistoryText`) imports only Service Execution's error catalogue and types the Fulfillment and Service Execution reads by shape; the bootstrap (and the test and E2E compositions) pass `fulfillment.queries` (only `getServiceRequest` is typed) and the Service Execution queries (only the three household reads are typed). The Home routes module receives `serviceHistoryText` (types in `routes/service-history-types.ts`, importing no domain). The route is a `GET` with no request transaction, so each owner read runs on its own short transaction on the request pool (no connection is held while waiting: P1); Service Execution asks Fulfillment for the creator after its own transaction closed (FIX-HO-014 lesson 8). Reads run one at a time: at most 50 entries, at most one trade read per distinct request and three text reads per entry | Concurrent reads per page: could exhaust the request pool under load; a home-routes import of the other applications: refused by the architecture rule |
| D-8 | **Errors** | Declared: `HOME_REQUEST_INVALID` (400: a malformed path id or `after`), `HOME_PROPERTY_NOT_FOUND` (404), `SERVICE_PORT_UNAVAILABLE` (503: Service Execution could not ask Fulfillment who created the request; fail closed). Pipeline codes as every authenticated `access` route | Mapping the port failure to empty text: would show an entry as if the technician recorded nothing (S6) |
| D-9 | **Response shape** | `ServiceHistoryListResponse { property_id, entries[≤50], next_after }`; `ServiceHistoryEntryResponse` = the query's entry plus `trade_code` (string or null) and each child with its text field (`description` / `summary`, string or null); statuses and successor ids kept as the projection states them (invariant 3). Every object `additionalProperties: false` | Dropping superseded records in the route: the projection states them and the server's `status` already tells the screen what is current |
| D-10 | **Screen: page and placement** | `/history?property=<id>` (app specification section 5), with the FIX-HO-016 home picker (`chooseView`) when no property is named; links from the property dashboard ("Service history for this home") and a "History" header entry. Not production-gated: no wording here waits for counsel (contrast FIX-HO-016 D-2) | A panel on the property dashboard: the specification names `/history`, and the dashboard's FIX-HO-003 scan forbids several words a history needs |
| D-11 | **Screen: reads** | `lib/history/load.ts` is the only caller of `listServiceHistory` (pinned by the source scan); reads the first `pages` pages following `next_after`; "Show older work" raises `pages` (a new load key: every shown page is read afresh, the FIX-HO-016 D-6 pattern). `lib/history/read.ts` checks every entry against the contract (uuids, instants, the closed `source_type` and `status` values, `trade_code` shape, text through `serverHeldText`); one unreadable entry makes the page "unreadable", said so, never partly shown. Server data lives in component state only (`useRevalidatingLoad`): refetched on return, `online` and retry; dropped on 403, 404 and sign-out | A local cache of the read: OD-W7-20 placeholder B and FIX-HO-019's scope |
| D-12 | **Screen: what is shown** | Each entry, newest first as the server orders it: "Completed" with the instant (`formatInstant`, the property's time zone from the twin, as FIX-HO-016), the trade ("Trade: Plumbing", the code in sentence case; "Trade not available" when null), the current findings' text, the current parts' text with quantity, the current outcome's summary (or "An outcome is recorded."), and the provenance label of each technician record: **"Confirmed by your technician"** for `TECHNICIAN_CONFIRMED`; any other source reads **"Other source"** (fail closed, the FIX-HO-003 rule), never "confirmed". A current record whose text is null reads "Fixora holds this record but cannot show its text here." Superseded records are not listed; the entry says how many earlier records were corrected ("One earlier record of this visit was corrected by your technician.") so nothing is silently dropped. The page states once that the list is the technician's record, apart from any preliminary diagnosis result (journey 6) | Showing reported, template or AI-inferred facts: the projection holds none (F2); a label per source exists for when one arrives ("Other source") |
| D-13 | **Work-order link** | Each entry links "See the completed work" to `/service/{requestId}/complete` (FIX-HO-014), the only work-order page the app has and one the creator may read (the history lists only the creator's entries). It shows the request's current work order, which is the completed one in every flow built today (a reassignment cancels the earlier work order before completion); recorded as hand-off H-3 | A link to a page per work order: none exists; no link: the requirement asks for one where the actor may read it |
| D-14 | **Empty, loading, error, offline (Client Experience Standard)** | Loading: `StateView` loading. Empty, only when the server says there is no next page: "No completed work is recorded for this home yet. Completed work you booked through Fixora appears here." (honest: placeholder C means only the caller's own bookings). Error: the shared `StateView` with retry and support reference; 404 the not-found state; offline the shared offline state (nothing cached) | A generic "Nothing here": does not say why another member's work is absent |
| D-15 | **No price or payment (AC-3)** | Neither the route nor the screen holds a price, estimate, payment, amount, cost, fee, invoice or currency field or word. Server: the contract schema has no such property and the route test asserts no such key in a live response. Client: a TypeScript-parsed source scan of `lib/history`, `components/history`, `app/history` refuses those words in shown text and identifiers | A raw-text grep: comments would need exemptions |
| D-16 | **Accessibility** | One `h1`, an `h2` per entry with its completion date, lists with accessible names, the provenance label as text (never colour only), links with distinct names ("See the completed work, completed <date>"), the stale and error notices in a polite live region (`StateView`), axe in the browser spec | |
| D-17 | **Reporting** | One funnel event `service_history_viewed` with state `entries` or `empty` (a closed code), route only: no property id, request id, trade or text. Added to `FUNNEL_EVENTS` and the README list | Reporting the trade: a closed code but tied to a home's work; not needed for the funnel |
| D-18 | **PWA classification (FIX-HO-018 D6)** | `/history` is **non-critical**: "read only" | Critical: nothing is typed or sent |

## 3. Acceptance criteria and rules mapped to tests

| Criterion / rule | Test |
| --- | --- |
| AC-1: entries come from the server and carry provenance labels | Route: `home-service-history.integration.test.ts` "the creator reads their completed work with trade and text" (entries, `source_type`, `trade_code`, text from the owners). Screen: `lib/history/read.test.ts` (labels from `source_type`, unknown source "Other source", contract checks), `components/history/history-view.test.tsx` (each record shows its label; nothing rendered before the server read), browser `ho-015-history-states.spec.ts` |
| AC-2: a property the actor may not access is unreachable, indistinguishable from not-found | Route test "a property the caller may not read answers exactly like an unknown one" (status, code and body equal); Home matrix row for `listServiceHistory` (every actor kind, both providers); `routes/home.test.ts` (access `property.read`, resource function `visibleProperty`) |
| AC-3: no price or payment text (source scan) | `lib/history/source-scan.test.ts` (words and identifiers), route test "no price, estimate or payment key (nor make, serial, actor or evidence) anywhere in the response", composition test "D-6: only the declared fields" (`composition/service-history.test.ts`); the OpenAPI schemas are `additionalProperties: false` and name no such property |
| A-1 (3): a household member who did not create the request sees no entry | Route test "another household member sees no entry" |
| A-1 (3): a later owner sees no entry | Route test "a later owner of the house sees no entry" (the property's household is changed to a new owner's, who may read the property; the earlier owner's entry stays hidden) |
| A-1 (1): the principal's user id is passed, not widened | Route test (creator sees, member does not); composition unit test (`composition/service-history.test.ts`) that text reads run with a `HOMEOWNER` viewer of the caller's id |
| D-4, D-5: trade and text from the owners, refusals and failures | `composition/service-history.test.ts`: trade per distinct request; unknown request gives null; `SERVICE_ACTOR_NOT_PERMITTED` leaves text null; `SERVICE_PORT_UNAVAILABLE` and any other error propagate; superseded records carry null text; reads skipped when no current record of that kind |
| D-11: one reader, contract checks | `lib/history/load.test.ts`, `read.test.ts`, the source scan (only `load.ts` names the operation) |
| D-14 empty state only on the last page | `read.test.ts`, `history-view.test.tsx` |
| D-17 reporting allowlist | `reporting.test.ts` (count and membership) |
| D-18 PWA classification | `lib/pwa/critical.test.ts` (existing walk over `src/app`) |
| Architecture | `tests/architecture` (no cross-domain import from the Home routes module; the composition imports one domain) |

Each key rule is broken by hand once and the named test must fail (section 8.3).

## 4. Open decisions and gaps

- **OD-W7-09 (OPEN):** placeholder C without evidence holds: the creator only, as text, no photo, nothing for a later owner. Enforced by `ListServiceHistory` (entries) and by Service Execution's household reads (text). When the founder decides, the query's filter and the screen's empty-state wording change; no route change is needed for option A beyond the query.
- **OD-W7-20 (OPEN):** placeholder B: nothing of this read is cached on the device. FIX-HO-019 may cache it only if the decision allows. (Note 2026-12-01: OD-W7-20 is lead-adopted at option A in the register since 2026-11-23; FIX-HO-019 keeps the history text under A: `docs/implementation/FIX-HO-019-plan.md`.)
- No new register entry: every gap is already registered.

## 5. Out of scope

The projection (FIX-HOME-008); warranties and maintenance (FIX-HO-016); documents and manuals (FD-14 F-4); evidence photos (OD-W7-09); offline caching (FIX-HO-019, OD-W7-20); any Service Execution or Fulfillment change.

## 6. Hand-offs

| ID | Hand-off | To |
| --- | --- | --- |
| H-1 | When OD-W7-09 is decided, `ListServiceHistory`'s filter and Service Execution's `forRequestCreator` change together, and the empty-state sentence of D-14 is revised. The trade read (`getServiceRequest`) is not scoped to the caller; it is safe only because the Home query already narrows to the creator, so a widened OD-W7-09 needs a caller check on it too (HIGH review minor 5) | lead (OD-W7-09) |
| H-2 | The route makes up to one Fulfillment read per distinct request and three Service Execution reads per entry (each with its own Fulfillment creator read), bounded by the page of 50. If production latency of the history read is measured too high, Service Execution adds one batched household query (current text by work-order ids for one creator) and the composition switches to it; no contract change. The same query should read outcome text without the sign-off step: `getServiceOutcome` runs `withSignoffRight`, which on a not-yet-signed-off order also calls the technician-owner lookup, so that lookup being down fails the history page (HIGH review minors 3 and 4) | Service Execution owner |
| H-3 | The work-order link opens the request's current work order (D-13). If a later flow lets a request complete more than one work order, a page per work order is needed | homeowner app owner |
| H-4 | FIX-HO-019 may cache `listServiceHistory` only if OD-W7-20 allows; this requirement stores nothing (2026-12-01: taken up by FIX-HO-019 under OD-W7-20 A, display text only) | FIX-HO-019 |

## 7. Contradictions with higher-authority sources

- **C-1.** The requirement's Primary Flow 2 names "technician-confirmed findings and outcome ... with provenance labels" from the projection; the projection stores no text (FIX-HOME-008 D-2). A-1 (2) resolves it: text is read from Service Execution by route composition (D-5). No contradiction remains.

## 8. Completion record

### 8.1 What was built

- **API.**
  - `apps/api/src/routes/home.ts`: `serviceHistoryRoute` (D-2, D-3, D-8).
  - `apps/api/src/routes/service-history-types.ts`: shape types, with no domain import.
  - `apps/api/src/composition/service-history.ts`: `composeServiceHistoryText` (D-4 to D-7).
  - Wiring in:
    - `bootstrap.ts`;
    - `routes/index.ts`;
    - `test-support/identity-api.ts`;
    - `test-support/e2e-server.ts` (the Service Execution application is hoisted so the composition can read it);
    - `test-support/domains.ts` (the real composition over reads that reject).
- **Contract.**
  - `contracts/api/openapi.yaml`:
    - the path `/api/v1/properties/{propertyId}/service-history`;
    - five schemas, `ServiceHistoryListResponse`, `...EntryResponse`, `...FindingResponse`, `...PartResponse` and `...OutcomeResponse`, every one `additionalProperties: false`.
  - Regenerated, not hand-edited:
    - `contracts/generated/api/{openapi,operations}.json`;
    - `packages/api-client/src/generated/{types,operations}.ts`.
  - Route pins (`apps/api/src/pins/routes.txt`) updated through `FIXORA_UPDATE_PINS`.
  - Contract counts:
    - Home operations 33 → 34;
    - property routes 19 → 20.
- **Homeowner.**
  - `lib/history/{words,read,load}.ts`.
  - `components/history/{history-view,history-screen}.tsx`.
  - `app/history/page.tsx`.
  - `ROUTES.history` and `ROUTES.historyFor`.
  - The "History" header entry.
  - The dashboard's `HistoryLink`.
  - `service_history_viewed` in `FUNNEL_EVENTS`.
  - `/history` classified "read only" (D-18).
  - The README section.
- **Docs.**
  - This record.
  - The amendment of 2026-12-01 to `docs/04-domains/02-home-intelligence.md`.
- **No migration**, no new permission key, and no change to the Home, Fulfillment or Service Execution domain code.

### 8.2 Deviations from the plan

None in substance. The text of section 2 was brought in line with the code in four places:

- the handler's id is `actingUser(request).userId`;
- the corrected-records sentence;
- the link's accessible name;
- the composition is passed the owners' query objects, typed by shape, rather than closures.

The AC-2 row no longer claims "no owner read made". The pipeline refuses before the handler runs, and the route test proves that the 404 is identical to an unknown id.

### 8.3 Rules broken by hand

Each break was applied to the committed tree, its test was run, and the file was restored. Every named test failed.

| # | Break | Failing test(s) |
| --- | --- | --- |
| B1 | The route passes another user's id to `ListServiceHistory` (A-1 (1)) | `home-service-history.integration.test.ts`: 3 failed. The failures were "AC-1 ... the creator reads their completed work", "A-1 (3): a household member ... sees no entry of it (only their own)" and "D-8: a cursor ..." |
| B2 | The route drops the property resource: `access(PROPERTY_READ)` with no `visibleProperty` (S5, AC-2) | `routes/home.test.ts`: 2 failed. The failures were "every property route resolves through the D5 check" and "ADR-0012 R17: a key with a resource type is declared with a resource function" |
| B3 | The composition no longer recognises `SERVICE_ACTOR_NOT_PERMITTED`, so the refusal propagates (D-5) | `composition/service-history.test.ts`: "D-5: the owner refusing this viewer leaves the text null" |
| B4 | A price word ("Price paid") is added to `HISTORY_WORDS` (AC-3) | `source-scan.test.ts`: "AC-3: no price, estimate or payment text ... in any shown string" |
| B5 | Every source is labelled "Confirmed by your technician" (AC-1, D-12) | `read.test.ts`: "only TECHNICIAN_CONFIRMED reads as confirmed". `history-view.test.tsx`: "a source other than the technician reads Other source" |
| B6 | `'listServiceHistory'` is named outside `load.ts` (D-11) | `source-scan.test.ts`: "D-11: reads the history only in load.ts" |
| B7 | The empty state ignores whether more pages follow (D-14) | `read.test.ts`: "D-14: the list says it is empty only when the server says no page follows". `history-view.test.tsx`: "the honest empty state only on the last page" |

### 8.4 Validation (2026-12-01)

- `turbo run lint typecheck test`, filtered to `@fixora/api`, `@fixora/homeowner-web`, `@fixora/e2e-tests` and `@fixora/api-client`: 50 of 50 tasks passed. Unit tests:
  - api: 1395 passed;
  - homeowner: 989 passed;
  - api-client: 39 passed.
- New unit tests:

  | File | Tests |
  | --- | --- |
  | `composition/service-history.test.ts` | 6 |
  | `routes/home.test.ts` (the FIX-HO-015 describe, plus the access-table row) | 1 |
  | `lib/history/read.test.ts` | 14 |
  | `lib/history/load.test.ts` | 4 |
  | `lib/history/source-scan.test.ts` | 6 |
  | `components/history/history-view.test.tsx` | 14 |
  | `components/history/history-page.test.tsx` | 2 |

- Integration tests (PostgreSQL 16 and Redis):
  - `home-service-history.integration.test.ts`: 7 passed;
  - `home-matrix`, `authorization-matrix`, `identity-authorization` and the api-client integration: 55 passed.
- `tests/architecture`: 287 passed.
- Contracts:
  - `contracts:validate`: OK, 307 operations, artefacts current, baseline compared;
  - `contracts:generate`: every artefact already current.
- `scripts/check-homeowner-geography.mjs`: 0 findings.
- `prettier --check` on the touched files: clean.
- `ho-015-history-states.spec.ts`: 5 tests. The e2e typecheck is clean. The spec was not run in a browser locally, because no Playwright browser is installed in the build container. It runs in CI's browser job.
- `scripts/check-planning-docs.mjs` does not exist in this repository.
