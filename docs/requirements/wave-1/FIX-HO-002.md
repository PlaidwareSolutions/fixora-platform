# FIX-HO-002 - Property onboarding

**Status:** DONE  
**Wave:** 1 - Identity + Property + Policy  
**Sequence:** 19 of 21  
**Priority:** P0  
**Owner:** client/homeowner  
**Participating domains:** Home Intelligence (property, address, market, service region, community, ZIP-list zones, waitlist, equipment and provenance); Customer & Identity (property access for the household, granted asynchronously after creation per ADR-0011 option P-a; the waitlist consent, granted and withdrawn by the client through the FIX-ID-002 consent operations); Trust & Risk (server-evaluated policy, never called by the client)  
**Client applications:** Homeowner (`apps/homeowner`, Railway service `homeowner-web`)  
**Dependencies:** FIX-HO-001, FIX-HOME-002, FIX-HOME-005, FIX-HOME-006  
**Required reading:** Homeowner App Specification (sections 2, 3, 5, 7 "Onboard Home", 8, 11, 14, 16, 17); Client & Experience Architecture Standard (sections 3, 7, 8, 18, 21, 22, 25, 26, 28, 31); Home Intelligence Domain Specification (sections 3, 5 to 8, 11); Architecture Constitution sections 8, 16 and 26; FD-01 (`docs/01-business/founder-decisions/FD-01-launch-corridor.md`, statements 5 to 7 and the consequences); FD-14 (`docs/01-business/founder-decisions/FD-14-retention-consent.md`, statements 1 and 2 and the "Waitlist entries" row); ADR-0011 (Wave 1 interactions: "Property creation", "Waitlist"; sub-decision P-a); `docs/requirements/wave-1/FIX-HO-001.md`, `FIX-ID-002.md`, `FIX-HOME-002.md`, `FIX-HOME-005.md` and `FIX-HOME-006.md`

## Business Objective

Let a signed-in homeowner add their home with as little effort as possible: enter the address, learn whether Fixora serves it, and create the property record; outside the open zones, also join the waitlist for their area. Optionally they record systems and equipment they know about. The waitlist is demand evidence for expansion (FD-01 statement 7).

Value comes before completeness: onboarding never forces exhaustive data entry (Homeowner App Specification section 7, "Onboard Home"; section 3).

## User / Actor

- A signed-in homeowner whose household has no property yet, or who adds another one.
- A signed-in homeowner whose address is outside the open service zones.
- A household `member`, who may view and edit property details but not create a property (OD-ID-005-01, decided by the founder on 2026-11-02; FIX-HOME-002 permission table). The app follows the server's effective permissions, never the role name (ADR-0012 R19).

## Preconditions

- FIX-HO-001 is DONE: sign-in, household entry, `@fixora/api-client`, `@fixora/auth-client` and the E2E harness exist.
- FIX-HOME-002, FIX-HOME-005 and FIX-HOME-006 are DONE: the property, equipment, zone-check and waitlist operations are in `contracts/api/openapi.yaml` with server-side authorization and negative tests. FIX-ID-002's consent operations and FIX-ID-004's `PROPERTY_CREATED` consumer are DONE (through FIX-HO-001's dependency on FIX-ID-005).
- The placeholder market of FIX-HOME-006 is seeded in the environment. Pilot community names and ZIP codes are not known (FD-01 F-1 and F-4); the seed is a placeholder.

## Trigger

The homeowner chooses "add your home" on the authenticated home (FIX-HO-001) or opens the onboarding route directly.

## Primary Flow

1. The app shows an address form: street, unit (optional), city, state and ZIP code. The client checks only format and completeness (Client Standard section 21).
2. The app calls the FIX-HOME-006 zone-check operation with the ZIP code only. The check is ZIP-first (FD-01 statement 6; Initial Deployment Specification section 44); the client holds no zone or ZIP list.
3. **Inside an open zone:** the app shows the market and region the server names and calls the FIX-HOME-002 property creation operation for the household. The server records the address and links the property to its market; Customer & Identity grants the household access asynchronously when it consumes `PROPERTY_CREATED` (ADR-0011 option P-a). The client does none of this itself. It shows the property from the creation response; if a later read of the new property answers 404, it retries for a bounded time and then shows a pending state. FIX-VS-001 measures and records the bound.
4. *(Partly met in Wave 1, amended 2026-11-04: the published contract records no brand and no approximate age of equipment, so the step offers system type, equipment type, model and serial; brand and age wait for the Home Intelligence owner's change request HO2-F1.)* The app offers the optional systems and equipment step: the homeowner adds what they know (system type, equipment type, brand, model, approximate age) through the FIX-HOME-002 operations, or skips it. Facts the homeowner enters are stored by the server as user-provided (Constitution section 8, `USER_PROVIDED`); the client sends no provenance claim of its own.
5. The app lands on the property dashboard (FIX-HO-003), or on a confirmation screen with the property summary until FIX-HO-003 merges.

## Alternative Flows

- **Outside the open zones (FD-01 statement 7).** The app explains that Fixora does not serve the area yet and offers the waitlist. Joining asks a separate consent to keep the homeowner's details for that purpose (FD-14, "Waitlist entries"), not pre-selected and not combined with any other consent or with the terms (FD-14 statement 1). With consent, the app makes two separate calls: it grants the waitlist consent through the FIX-ID-002 consent operation, then calls the FIX-HOME-006 `JoinWaitlist` operation, and confirms (ADR-0011 T1: one domain per transaction). Without consent, nothing is kept and the app says so. The homeowner keeps their account either way. The waitlist consent is the fifth FD-14 consent type, whose purpose is "contact me when Fixora serves my area" (OD-0011-3, decided by the founder on 2026-11-02); its wording is a governed placeholder until counsel reviews it (FD-14 F-1). Whether or not they join, the homeowner may also create the property record for that address (OD-HOME-006-01, decided by the founder on 2026-11-02): the server records it with no market, and the app offers no service action for it.
- **Leave the waitlist.** A homeowner on the waitlist can leave it through the FIX-HOME-006 `LeaveWaitlist` operation, which deletes the entry and does not change consent. The app offers withdrawing the waitlist consent as a separate choice, through the FIX-ID-002 consent operation. The app shows the server-confirmed results.
- **Equipment later.** Skipping step 4 leaves the property complete. The equipment step is its own route, usable for any property the household can see, so the homeowner can return to it after onboarding; FIX-HO-003 links to it (whichever of the two merges second adds the link).
- **Another property.** A household that already has a property may add another when the server allows it.

## Failure Flows

- **Address rejected by the server** (`VALIDATION_*` or the operation's codes): field-level errors; input kept.
- **Zone check unavailable** (a retryable `PROVIDER_*` or `INTERNAL_*` code): a retry state. An unknown answer is never shown as "served" or as "not served" (Constitution section 23).
- **Duplicate or conflicting property** (the stable code FIX-HOME-002 or FIX-HOME-003 returns): the server's explanation, with a path to the existing property when the server returns one the caller may see.
- **Forbidden** (403): the access-denied state; nothing written. **Not found** (404 for a property the caller may not see): the not-found state.
- **Timeout or network failure:** retry with the same idempotency key (see Idempotency).
- **Conflict** (`VERSION_CONFLICT`): refetch, explain, keep input where safe (Client Standard section 26).
- **Session expired:** re-authenticate through FIX-HO-001 and keep the form input.

## Owned / Referenced Entities

No business entity is owned by the client. It reads and changes, only through Home Intelligence operations, `Property`, `Address`, `PropertySystem`, `Equipment` and the waitlist entry of FIX-HOME-006, and it reads `Market`, `ServiceRegion` and `Community`. Property access and the waitlist consent are Customer & Identity records. Access is granted by the server (ADR-0011 option P-a); the consent is granted and withdrawn only through the FIX-ID-002 consent operations.

## State Transitions

None defined here. Property `DRAFT -> ACTIVE` (Home Intelligence Domain Specification section 5), waitlist entry states and consent `NOT_GRANTED -> GRANTED -> WITHDRAWN` (Customer & Identity Domain Specification section 5) are server transitions of FIX-HOME-003, FIX-HOME-006 and FIX-ID-003. The client shows the state the server returns.

## Business Rules / Invariants

- Whether an address is served is decided by the server from data; the client contains no ZIP code, zone, market or community constant (Constitution section 26; FD-01, "Consequences").
- The market's time zone is market data (America/Chicago for the placeholder); the client never hard-codes a time zone (FD-01).
- No pilot community name or ZIP code appears in code, copy, fixtures or tests (FD-01 F-1 and F-4). Tests use the placeholder seed of FIX-HOME-006 or fixture zones created through FIX-HOME-006 operations.
- Homeowner-entered facts are user-provided; nothing the client shows calls them confirmed (Constitution section 8).
- Precise device location is not requested (Homeowner App Specification section 17; Client Standard section 18).
- The waitlist consent is separate, not pre-selected and individually withdrawable (FD-14 statement 1).

## Policy Decisions

The client evaluates no policy. Service availability is a domain and policy decision on the server (Constitution section 26). No threshold is introduced.

## Authorization

- **Actor:** an authenticated homeowner or household member.
- **Permission:** the permissions FIX-HOME-002 and FIX-HOME-006 declare for property creation, equipment, zone check and waitlist, in the ADR-0012 vocabulary, enforced server-side by FIX-HOME-005.
- **Resource relationship:** household membership and property access, decided by Customer & Identity (Home Intelligence Domain Specification section 11).
- **Negative cases:** anonymous (401, sign-in state), a role without the permission (403, nothing written), another household's property identifier (404), a cached role that shows an action the server refuses (403 handled).

## API Contracts

- **Method/path:** the FIX-HOME-002 operations for property creation and read, systems and equipment (API & Contract Specification section 13 names `POST /api/v1/properties`, `GET /api/v1/properties/{id}` and `POST /api/v1/properties/{id}/equipment` as illustrative), the FIX-HOME-006 zone-check (`postal_code` only) and waitlist operations, and the FIX-ID-002 consent grant and withdraw operations, as published in `contracts/api/openapi.yaml`.
- **Request:** through `@fixora/api-client` only; correlation and client headers as FIX-HO-001.
- **Response:** the `{ data, meta }` envelope.
- **Errors:** mapped by `code` (Client Standard section 8).
- **Idempotency:** property creation, equipment addition, consent grant and withdrawal, and waitlist join and leave send an `Idempotency-Key` where the contract declares it.
- **Expected version/concurrency:** sent where the contract declares a versioned operation.

No API operation is added here. A gap goes back to the Home Intelligence owner.

## Events Published

None by the client. `PROPERTY_CREATED`, `PROPERTY_SYSTEM_ADDED` and `EQUIPMENT_ADDED` are written by Home Intelligence through the outbox (FIX-HOME-004); the consent events by Customer & Identity (FIX-ID-004). The waitlist publishes no event.

- **Outbox required:** not applicable to the client.

## Events Consumed

None.

## Background Jobs

None.

## Data Changes

- **Owner schema:** none. No migration.
- **Retention/classification:** the address is personal data. The client keeps the address form only in memory until submission and clears it on sign-out; nothing is written to persistent browser storage. The server keeps waitlist details only with consent, deletes them when the homeowner leaves (FIX-HOME-006), and deletes them on consent withdrawal or account deletion through the FIX-HOME-005 consumers (FD-14 statement 2).

## R2 Objects

None. Property documents and photos are out of scope.

## Redis Usage

None. Authoritative? No.

## Idempotency

One `Idempotency-Key` per submission, reused for every retry of it, as FIX-HO-001 defines. A retried property creation after a timeout yields one property; a retried waitlist join yields one entry; a replayed response is success.

## Concurrency

Versioned operations send the `expected_version` of the last read. Two household members adding the same address at once get the server's answer (one property or a stable conflict code), never two client-side merges.

## Audit Requirements

The client writes no audit. Home Intelligence and Customer & Identity audit property creation, access grants and consent changes (FIX-HOME-005, FIX-ID-005) with the actor as an internal identifier only (FD-14 statement 3). The client sends one `x-correlation-id` per user action.

## Observability

- **Logs:** no client report contains an address, ZIP code or consent text.
- **Metrics:** client failures by `code` and zone-check failures through the FIX-HO-001 reporting port.
- **Trace/correlation:** one `x-correlation-id` per action; shown as the support reference on an unexpected error.
- **Business health:** funnel events `property_onboarding_started`, `zone_check_completed` (result `in_area` or `out_of_area`), `property_created_viewed`, `equipment_step_completed`, `equipment_step_skipped`, `waitlist_offer_viewed`, `waitlist_joined_viewed`, defined in the app README. They carry `market_id` when appropriate (Client Standard section 28) and never an address or ZIP code. No analytics vendor or pipeline is added.

## Security / Privacy

- Address and waitlist details are personal data: no caching beyond the session, no logging, no analytics.
- Out-of-area homeowners are not contacted for marketing without the separate marketing consent (FD-14 statement 1); the client offers no marketing opt-in on the waitlist screen.
- Consent text is legal text and stays a governed placeholder marked "not for release" until counsel review (FD-14 F-1).
- Access-denied and not-found states reveal nothing about another household's property.

## Offline Behavior

Online-only. Property creation, the zone check and the waitlist are never committed offline. Offline keeps the form input in memory and shows a connectivity state.

## Realtime Behavior

None. HTTP only.

## Ops Fallback

A homeowner who cannot complete onboarding after a retry sees a support path with the correlation reference. Operations uses approved Home Intelligence commands, never direct table edits.

## Feature Flags

None. Wave 1 has no database-backed flag store (founder decision of 2026-11-02). Whether an area is open is zone data, not a flag.

## Acceptance Criteria

- [x] AC-01: An address inside an open zone of the placeholder market creates one property for the household, shows the market and region the server names, and lands on the dashboard or the confirmation screen once the access grant arrives (E2E).
- [x] AC-02: An address outside every open zone is never shown as served; the app offers the waitlist and offers no service action for it (E2E).
- [x] AC-03: The waitlist consent is a separate, unselected choice (OD-0011-3). Joining without consent keeps nothing; joining with it makes the consent grant call and then the join call, and creates one waitlist entry (E2E with a server read of the consent through the Customer & Identity query).
- [x] AC-04: A homeowner on the waitlist can leave it, and the entry is gone while the consent is unchanged; withdrawing the consent is a separate action through the FIX-ID-002 operation (E2E).
- [x] AC-05: The browser bundle contains no ZIP list, zone, market or community constant and no time-zone literal; the zone decision comes only from the zone-check operation (bundle check and unit test).
- [x] AC-06: A zone-check failure shows a retry state and neither the served nor the waitlist outcome (component test).
- [x] AC-07: The equipment step can be skipped; equipment added there is returned by the server as user-provided, and the client sent no provenance field the contract does not define (integration test). Partly met (HO2-F1): the contract has no write for brand or approximate age, so the step offers system type, equipment type, model and serial only; brand and age wait for the Home Intelligence owner's change request.
- [x] AC-08: A property creation retried after a timeout reuses its key and yields one property (integration test).
- [x] AC-09: Anonymous access shows the sign-in state; a role without the permission gets the access-denied state with nothing written; another household's property identifier gets the not-found state (E2E against FIX-HOME-005's authorization).
- [x] AC-10: No client report or analytics event contains an address, ZIP code or consent text (test on the reporting port).
- [x] AC-11: Outside the open zones the homeowner can create the property record, with or without joining the waitlist; the dashboard shows it with no market and offers no service action (E2E; OD-HOME-006-01).
- [x] AC-11: No real pilot community name or ZIP code appears in the change (review checklist and a fixture scan for the placeholder markers FIX-HOME-006 defines).
- [x] AC-12: Each screen has loading, empty, error, retry, conflict and access-denied states and passes automated accessibility checks for WCAG 2.2 AA rules that tooling can test.
- [x] AC-13: The app never requests device location (test that the geolocation API is not called).
- [x] AC-14: A read of a new property that answers 404 before the access grant arrives is retried for a bounded time, then shows a pending state; it is never shown as an error or as another household's property (component test; ADR-0011 option P-a).

## Unit Tests

Address format and completeness checks; zone-result to screen mapping; consent choice state (not pre-selected); error-code mapping; idempotency key per submission.

## Integration Tests

`@fixora/api-client` against the API with the test provider: property creation, zone check in and out of area, consent grant and withdrawal, waitlist join and leave, equipment addition with server-assigned provenance, idempotent retry, 401, 403 and 404.

## Contract Tests

Every operation the screens call exists in `contracts/api/openapi.yaml` with the security, idempotency and expected-version rules the screens assume; the generated client is current.

## E2E Tests

AC-01 to AC-04 and AC-09 in `tests/e2e` (the FIX-HO-001 harness), against the API composed with the test provider, real PostgreSQL, the real outbox dispatcher and the FIX-ID-004 `PROPERTY_CREATED` consumer running in-process in the E2E composition (`drainOutbox()` waits for it; amended 2026-11-04: the worker and Redis are not started here, FIX-VS-001 proves the worker-stopped and redelivery cases), and fixture zones opened through the FIX-HOME-006 privileged command.

## Failure Tests

Zone check unavailable; timeout followed by a same-key retry; duplicate address; session expiry during the form; offline at submission.

## Out of Scope

- The property dashboard and equipment screen (FIX-HO-003); editing an address after creation; documents, photos, warranties and maintenance (Wave 7 client requirements).
- Map display, drawn zone boundaries, geocoding and address autocomplete: no geocoder or address-validation vendor is chosen, and the ZIP-first check needs none.
- Naming pilot communities or their ZIP codes (FD-01 F-1 and F-4, before Wave 3).
- Any server operation, migration, event or zone data change.
- Marketing consent and the other FD-14 consents.

## Open Decisions

| ID | Decision | Owner | Blocks |
| --- | --- | --- | --- |
| FD-01 F-1, F-4 | The two pilot communities and the ZIP codes of each zone | Founder and operations | Nothing in Wave 1: placeholders only; real zones before Wave 3 supply onboarding |
| OD-0011-3 | Which consent covers keeping waitlist details. Decided by the founder on 2026-11-02: a fifth FD-14 consent type | Founder | Nothing |
| OD-HOME-006-01 | Out-of-area property creation. Decided by the founder on 2026-11-02: allowed while waitlisted | Founder | Nothing; AC-11 |
| FD-14 F-1 | Counsel review of the consent wording and the waitlist's handling of personal data | Founder with counsel | Beta, not the build: the consent text is a governed placeholder |
| OD-HO-001-05 | Client error reporting and analytics vendor (Constitution section 33, "final observability provider") | Founder | Delivery of the funnel events; they are defined only |
| OD-HOME-006-02 | Geocoder, maps and address-validation vendor (Constitution section 33; Initial Deployment Specification section 44) | Founder | Nothing here: the ZIP-first check needs none |

## Definition of Done

- [x] Architecture rules satisfied: zone decision, provenance and access are server-side; no geography constant in the client
- [x] Migrations tested (none; stated)
- [x] Contracts updated: generated client current
- [x] Tests pass: unit, integration, contract, E2E, failure, accessibility
- [x] Observability added: correlation per action, funnel events defined without personal data
- [x] Failure/Ops behavior implemented
- [x] Docs updated: `apps/homeowner/README.md` (routes, events, states)
- [ ] Independent review recorded at tier HIGH (personal data); `/security-review` run Open: an independent security review is recorded in the plan, but the `/security-review` skill itself was not run.
- [ ] Progress report updated for this requirement on the branch (Operating Manual section 24); DONE only by the reconciliation after merge
