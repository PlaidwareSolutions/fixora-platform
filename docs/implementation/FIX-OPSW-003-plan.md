# FIX-OPSW-003 - Phase 1 Plan and Implementation Record (Unified operational search)

**Requirement:** `docs/requirements/wave-8/FIX-OPSW-003.md` (Wave 8, sequence 17 of 30, P0; owner platform; client Operations; dependencies FIX-OPS-002, FIX-OPS-005, FIX-ID-009). Review tier **HIGH** (staff authority, protected data). `/security-review` before ready.
**Branch:** `claude/project-thread-fid5kg`, after FIX-OPS-004 Part A2.
**Decision rule:** the owner's standing rule (2026-12-01): every decision below is the recommended option. No founder, legal or commercial value is set.
**Binding:** OD-W8-06 A (search by identifier; by exact address or email only for staff holding a named permission; identifiers, status and case facts by default); OD-W8-19 A (PostgreSQL behind a `SearchService` port, each domain answering its own lookup through its facade, no search engine); Constitution section 25 (search is derived, never authoritative); rule R-1 (stubs only until FIX-SEC-005's live proof); amendment A-43 (online-required, nothing in browser storage).

## 1. Facts verified in the code

- F1: `SearchOperationalEntities` is declared (manifest, domain spec section 8) and not built: no route, no query, no port.
- F2: each domain already has a staff read by identifier behind its own key: Operations `getOpsCaseSlaStatus` (`ops-case.read`; answers the state, writes no audit row); Customer & Identity `getUser` (`user.read`; audited by Identity, an unknown id unaudited); Service Execution `getWorkOrder` as staff (`work-order.staff-read`); Commerce `getPaymentAsStaff` (`payment.staff-read`).
- F3: the named permission of OD-W8-06 for email exists: Identity's `findUsersByEmail` behind `user.find-by-email` (exact, compared as stored with no case folding, audited by Identity, summaries without any address; FIX-ID-009).
- F4: no exact-address lookup exists in any domain (Home Intelligence holds no staff property read; `getProperty` is the owner's route). No staff read of a service request or a property by identifier exists either.
- F5: the Operations route module may reach only Operations' entry (ADR-0011 T1); the owning keys of other domains are supplied by the composition module `routes/index.ts`, as `MANUAL_ACTION_OWNING_PERMISSIONS` is.

## 2. Decisions

- **D-1 (route).** `POST /api/v1/manage/ops/search` (`searchOperationalEntities`), body `{ "query": "<text>" }`: POST so the text is never in a URL or a request log line (as `findUsersByEmail`). A staff route with the staff session rules, gated on `ops-case.read` (every Operations staff role holds it; no new key is seeded). Not idempotent-keyed: a read writes nothing but its audit row, as Identity's staff reads.
- **D-2 (keys, OD-W8-06 A).** The server classifies the trimmed text: a uuid is an **identifier**; an address of the form `local@domain` is an **email**; anything else (a name, an address, a phone, partial text) is refused `OPERATIONS_SEARCH_KEY_REFUSED` (400, `details.key` `unsupported`). An email from a caller without `user.find-by-email` is refused the same code with `details.key` `email_not_permitted`. Exact address search waits for a domain lookup (G-OPSW-003-1); until then an address is `unsupported`.
- **D-3 (the port, OD-W8-19 A).** Operations declares `SearchService { byIdentifier(id), byEmail(email) }` answering hits `{ kind, id, status }` (and `service_request_id` for a work order, to open the dispatch workbench). The api composes it per request in `routes/index.ts` from each domain's facade read (F2, F3), so the Operations route module imports no other domain.
- **D-4 (authorization of results).** A kind is looked up only if the caller holds that kind's own read key (asked of the authorizer, a refusal skips the kind and is not an error); a not-found skips it. So a search never answers a record its caller could not open on its own route. Kinds: `OPS_CASE`, `CUSTOMER` (a user), `WORK_ORDER`, `PAYMENT`. Service requests and properties wait for a staff read by identifier (G-OPSW-003-2).
- **D-5 (answer).** `{ key: "identifier" | "email", results: [{ kind, id, status, service_request_id? }] }`: identifiers and status only (OD-W8-06 A), never a name, address or amount; the query text is not echoed.
- **D-6 (audit).** Every accepted search writes one Operations audit row `operations.search.performed` (actor the staff user; `after`: the key kind and the number of hits per kind), never the text. A refused key writes nothing. The lookups the domains audit themselves (Identity's reads) keep their own rows.
- **D-7 (screen).** `/ops/search`: one input and a Search button; the text lives in component state only (no URL, no storage, no report). Results list kind, identifier and status; a case opens `/ops/cases/:id`, a work order opens `/ops/dispatch/:serviceRequestId`; a customer and a payment show the identifier only (no Operations screen exists for them). Each refusal has its own text. The navigation entry shows to holders of `ops-case.read`.
- **D-8 (reports).** `search_performed` with the key kind and result count only; `search_refused` with the refusal kind. No text.
- **D-9 (forwarder).** `searchOperationalEntities` joins the forwarded operations.

## 3. Gaps

- **G-OPSW-003-1.** Exact-address search (OD-W8-06 A) needs a named permission and a Home Intelligence lookup that do not exist. Placeholder: an address is refused as `unsupported`.
- **G-OPSW-003-2.** Service requests and properties are not search kinds: no staff read by identifier exists (F4). Placeholder: those identifiers find nothing.
- **G-OPSW-003-3.** The search gate is `ops-case.read`, not a key of its own. Recommendation: keep it until a role should search without reading cases.

## 4. Tests and hand-break plan

- Domain unit: the key classifier (uuid in any case, email, refused text); the query's audit row carries no text; refusals write nothing.
- API integration (real PostgreSQL and the real Authorizer): an admin finds a case, a user and a work order by identifier; an `ops_agent` (no payment key) never sees a payment; email refused without the key and answered with it; an address, a name and an empty text refused; the text in no audit row; the matrix row.
- Client: unit (refusal texts, result links, no storage), e2e on a stub (search, refusals, the text never in the URL), the source scan (no search text in a report).
- Hand breaks: 1. a kind looked up without its key; 2. an email accepted without `user.find-by-email`; 3. free text accepted; 4. the text written to the audit row; 5. the text put in the URL; 6. a refused search reported with its text.

## 5. Implementation record (2026-12-01)

### 5.1 What was built

- **Operations.** `application/queries/search.ts`: `readSearchText` (body `{ query }`, 1 to 254 characters trimmed), `classifySearchKey` (uuid in any case to a lowercase identifier, exact email, else `OPERATIONS_SEARCH_KEY_REFUSED` `unsupported`), `lookUp` (null from `byEmail` is `email_not_permitted`), `recordSearch` (one audit row `operations.search.performed`: `key_kind`, `result_count` and a count per kind; never the text). The facade's `searchOperationalEntities(viewer, body, service)` checks the key first, runs the lookups outside any Operations transaction, then writes the audit row. New error `OPERATIONS_SEARCH_KEY_REFUSED` (400). Exports `SEARCH_HIT_KINDS`, `SEARCH_TEXT_MAX` and the port types.
- **API.** `POST /api/v1/manage/ops/search` (`searchOperationalEntities`, `ops-case.read`, staff rules, no idempotency key). `routes/index.ts` `operationalSearch(domains)` builds the port per request: `OPS_CASE` by `getOpsCaseSlaStatus` (`ops-case.read`), `CUSTOMER` by Identity `getUser` (`user.read`), `WORK_ORDER` by Service Execution `getWorkOrder` as staff (`work-order.staff-read`), `PAYMENT` by Commerce `getPaymentAsStaff` (`payment.staff-read`, absent where Commerce is not composed); each asked only after the authorizer allows its key, each owner's not-found skipped. Email by Identity `findUsersByEmail` only with `user.find-by-email`. OpenAPI path and schemas; generated client; route pins.
- **Client.** `/ops/search` (`CasesOnly`), the navigation entry for `ops-case.read`, `lib/search/search-api.ts` (`runSearch`, `searchRefusalOf`, `resultLink`), `components/search/operational-search.tsx`; three refusal ids with their own text; reports `search_performed` (`<key>:ok`) and `search_refused` (`search:<refused|failed>`); the forwarder gains the operation.

### 5.2 Tests

- Domain unit 388 (search 13; the audit inventory lists the new action); api unit 1,501; api integration: the route test (identifier in any case, customer, email with and without the key, refused text, malformed bodies, the audit rows, no text in logs or audit) and the D-4 key test, the matrix row (16 routes); Operations app unit 570 and six browser tests (`e2e/specs/search.spec.ts`).

### 5.3 Hand breaks (all caught, then restored)

1. a kind looked up without its key: the D-4 route test fails. 2. an email accepted without `user.find-by-email`: the D-2 to D-6 route test fails. 3. free text accepted: the classifier test fails. 4. the text written to the audit row: the audit-row test fails. 5. the text put in the URL: the AC-2 browser test fails. 6. a refusal reported with its text: the AC-2 browser test fails.

### 5.4 Notes

- `dispatch.spec.ts` "offline: actions are switched off" failed once in a full local browser run and passed three runs alone; it is not touched by this change.
- Gaps G-OPSW-003-1 to 3 are registered in `docs/execution/wave-8/founder-decisions-needed.md` section 21.
- Review (HIGH, 2026-12-01): no blocker. S-1 fixed (an address with a control character is refused `unsupported` before Identity sees it, tested); S-2 fixed (F3: Identity compares the address as stored, no case folding); N-3 and N-4 fixed (a new text clears the shown answer; the form is `aria-busy` while searching). Security review: no findings. Identity's own read audit rows are written by Identity in its own transaction, before the Operations row.
