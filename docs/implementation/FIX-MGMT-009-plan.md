# FIX-MGMT-009 - Plan (Partner/integration administration)

**Requirement:** `docs/requirements/wave-10/FIX-MGMT-009.md` (Wave 10, sequence 07 of 8, P1; owner platform; client Management).
**State of this plan:** written before build on `main` at `1146bcdf`; section 3 verified against `main` at `e55ffd0c` (FIX-ECO-002 #565, FIX-ECO-004 #580 and FIX-ECO-005 #587 merged) and Part 1 built on it (section 6). The requirement is IN PROGRESS: Part 1 (this screen) and Part 2 (the "send a test delivery" producer, section 5.1).
**Review tier:** HIGH (operating model section 13.3: staff authority and secret handling; the requirement's Definition of Done names HIGH). `/security-review` before ready.
**Decision rule:** every decision below is the recommended option (owner's standing rule of 2026-11-30 and 2026-12-01). No founder, legal or commercial value is set.
**Binding:** rule R-1 (`apps/management/README.md`: built and proven on stubs; no administrator uses real data before FIX-SEC-005 Part 3 and OD-W8-13); OD-W10-03 A (scripted partner only), OD-W10-04 A (nothing about homeowners, homes or jobs leaves), OD-W10-06 A (credential by Railway variable name only), OD-W10-11 A (no automatic degrade), OD-W10-12 A (closed entitlement list, deny by default), OD-W10-13 A (audited script until this screen), OD-W10-14 A (items needing a person); OD-W8-20 A (no polling); OD-W8-26 A (analytics, axe, Chromium only).
**Server, contract, migration, event:** none expected. Client only. If a route the journey needs is missing from FIX-ECO-002, it is asked of that row's owner, not added here.

## 1. Start gates (checked on `main` before the branch is cut)

| Gate | Check |
| --- | --- |
| FIX-ECO-002 DONE | `docs/requirements/wave-10/FIX-ECO-002.md` bare `**Status:** DONE` on `main` |
| FIX-ECO-005 DONE | same for FIX-ECO-005 (the negative-authorization battery makes the routes safe to put behind a screen) |
| FIX-MGMT-001, FIX-SEC-004 DONE | already DONE on `1146bcdf` |
| `apps/management` handed over | the coordinator confirms the Management lane is not editing the shared command layer (`src/lib/commands/`) in the same window |

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | Route, gate, navigation | `/manage/partners` (Management specification section 5 and the navigation tree's "Partners / Integrations"). One page with a partner list and an integration detail panel; deep link `/manage/partners?integration=<id>` keeps the panel on reload. The page mounts only for a holder of the FIX-ECO-002 read key (expected `ecosystem.read` or similar; verified in section 3), with the `RequirePermission` gate FIX-MGMT-002 added; navigation entry and home link follow the same key. Presentation only (ADR-0012 R19) | A page per integration (more routes, no gain); widening the shell's entry permission |
| D-2 | Calls | The shared Management command layer (`src/lib/commands/`, FIX-MGMT-002 D-2): generated client, one renewal, one `Idempotency-Key` per submission (reused on retry of the same body, new when the body changes, forgotten on success), person-bound retry, never retrying `AUTH_RECENT_SIGN_IN_REQUIRED`. `src/lib/ecosystem/ecosystem-api.ts` makes the calls; the BFF forwards exactly those operations (the scan holds the forward list equal to the calls) | A second command layer |
| D-3 | Reads | The FIX-ECO-002 list queries on open, on tab visible, on back online, after every command and on "Read again"; latest read wins; a failed re-read keeps what is shown, says so and turns actions off | Polling (OD-W8-20 A) |
| D-4 | Commands offered | Create partner; configure integration (name, partner, credential reference); test; activate; degrade; recover; rotate credential reference; disable; grant and revoke entitlement; register endpoint; resolve an item needing a person. Each is offered only when the integration's state (from the server's answer, FIX-ECO-003 machine) allows it and the person holds the command's key. The client computes nothing the server does not also check | Offering every button and relying on the refusal (noisy, misleading) |
| D-5 | Confirmation and reason | Every command through the shared `ActionPanel`: the effect stated first (state before and after; for disable and degrade, that deliveries stop and the core journey is unaffected, invariant 4), a reason field when the command body accepts one (FIX-ECO-002 requires a reason on entitlement changes, OD-W10-12), fields locked while confirming, nothing sent until "Confirm". The server's answer is shown, never assumed (section 17) | A modal dialog |
| D-6 | Secrets | The screen never has a secret field. The credential field takes a Railway variable name only and is validated client-side against the shape FIX-ECO-002 declares; the screen displays the reference name and the server's "set/not set" answer, never a value. A unit scan asserts no response type the client parses has a field named like a secret (`secret`, `token`, `password`, `key_value`, `signing_key`), and the redacting reporter is the only logger. Browser test: the stub returns a canary secret in an unexpected field and the page text, console and analytics never contain it | Masked secret display (still transmits the value) |
| D-7 | Entitlements | The grant form offers only the keys the server lists (OD-W10-12 A, OD-W10-04 A); no free-text key. A grant shows the key's server description; a revoke states that deliveries for that key stop | A typed key |
| D-8 | Endpoint registration | Destination URL field; the server's destination guard (FIX-ECO-006) decides. A refusal shows its stable code through the ecosystem refusal table (AC-4); the client does no URL allow-listing of its own beyond "is a URL" | Client-side allow-list (a second policy) |
| D-9 | Health | Shows the recorded health results and the last test result with time and correlation id; no automatic state change, no threshold, no colour that implies one (OD-W10-11 A); degrade and recover are staff commands | A health score |
| D-10 | Items needing a person | A section listing the OD-W10-14 items from the FIX-ECO-002/004 query, each resolved through its governed command with reason and confirmation | A separate page (one more route) |
| D-11 | Power actions | The commands the server lists as staff power actions (expected: activate, rotate, disable, entitlement grant; verified in section 3) show the server's `AUTH_RECENT_SIGN_IN_REQUIRED` refusal with a sign-in-again link; the client never decides recency (AC-3) | Client-side timer |
| D-12 | Refusals | `src/lib/ecosystem/refusals.ts` maps every `INTEGRATION_*`/`ECOSYSTEM_*` code the routes declare (held equal to the contract by a test) over the base table of `src/lib/commands/refusals.ts`; code is read, never the message | Server prose |
| D-13 | Analytics (OD-W8-26 A) | Redacting reporter only: `partners_opened`, `partner_integration_changed` (`<action>:ok`, the specification's event name), `partner_action` errors and `partners_load_failed` with the correlation id. No id, partner name, URL or reference name | A vendor |
| D-14 | Tests | Unit: calls through the real client (paths, bodies, keys, retry), refusals against the contract, the gate, the seed and contract ties, the secret scan. Browser: `e2e/ecosystem-stub.ts` (stateful, real-shaped: versions, the FIX-ECO-003 state machine, idempotent replay, the destination guard's refusal, the recent-sign-in refusal, a canary secret) and `e2e/specs/partners.spec.ts` with axe | Mocking in the page |

None of D-1 to D-14 is a Constitution section 31 trigger (no ADR): a client of existing routes.

## 3. Facts verified against merged FIX-ECO-002, FIX-ECO-004 and FIX-ECO-005 (`main` at `e55ffd0c`)

| # | Fact | Verified | Effect on section 2 |
| --- | --- | --- | --- |
| 1 | Routes | 23 FIX-ECO-002 routes under `/api/v1/manage/partners` and `/api/v1/manage/integrations` plus FIX-ECO-005's `listAttentionItems` and `resolveAttentionItem` (`apps/api/src/routes/ecosystem.test.ts` PLAN). Lists are keyset paged (`limit` 1 to 50, `next_after`) | The screen calls 19 of them (`src/lib/server/forwarded-operations.ts`); it follows `next_after` up to 20 pages. Not called: `getPartner`, `mapExternalIdentifier`, `resolveExternalIdentifier`, `getCatalogReference`, `syncExternalCatalog`, `getWebhookDelivery` (not in the requirement's flow; the audited script keeps them) |
| 2 | Keys | `ecosystem.partner.read` (partners, entitlements), `ecosystem.partner.create`, `ecosystem.entitlement.change`, `ecosystem.integration.read` (integration list and status), `ecosystem.integration.configure` (create, configure, test, endpoints, rotation), `ecosystem.integration.state.change` (activate, degrade, recover, disable), `ecosystem.attention-item.read`, `ecosystem.attention-item.resolve`; all `platform_admin` only (migrations 0115, 0123). Every mutation is a power action (FIX-ECO-002 D-3, `POWER_ACTIONS`) | D-1 page gate `ecosystem.partner.read`; each part and form shown by its key (D-4); D-11: every command, not a subset, shows the step-up |
| 3 | Bodies | `expected_version` on every integration command, revoke and endpoint retire; none on create partner, create integration, grant, resolve. `reason_code` on degrade, recover, disable, grant, revoke; `resolution_code` on resolve. Conflict: `VERSION_CONFLICT` (base table: read again) | D-5 as planned |
| 4 | Codes | Thirteen refusal ids over 18 `ECOSYSTEM_*`/`INTEGRATION_*` codes the 19 routes declare (`src/lib/ecosystem/refusals.ts`, held equal by `refusals.test.ts`). Destination guard: `INTEGRATION_ENDPOINT_REFUSED` (details `reason`) | D-8, D-12 as planned; the refusal title names the code (AC-4) |
| 5 | No secret in a DTO | `IntegrationReference` carries purpose, endpoint and dates, never the variable name; `IntegrationWebhookEndpoint.url` is redacted to scheme and host | D-6: the screen cannot show "set/not set" per variable; it shows each reference by purpose. `secret-scan.test.ts` holds every response schema reached from the 19 operations free of secret-named fields |
| 6 | Entitlement keys | No query; the contract enum of `GrantEntitlementRequest.entitlement_key` (eight keys) | D-7: `src/lib/ecosystem/entitlements.ts`, held equal to the enum by `ecosystem-api.test.ts` |
| 7 | Integration machine | `domains/ecosystem/src/domain/state-machines/transitions.ts`: configure from DRAFT, FAILED, DISABLED (needs an unretired reference); test from CONFIGURED, FAILED (a pass stays TESTING, anything else FAILED); activate from TESTING on a stored pass; degrade from ACTIVE; recover from DEGRADED; disable from ACTIVE or DEGRADED | D-4 offers each command only in those states; endpoint and rotation commands in any state (the server decides) |
| 8 | Credential reference | Added through `rotateIntegrationCredential` (`add`: purpose, endpoint for OUTBOUND_SIGNING only, `INTEGRATION_SECRET_*` variable name), not at configure | D-6: the reference form is the rotation form (add, retire, or both) |
| 9 | `WEBHOOK_TEST` | FIX-ECO-004 D-5: admitted by migration 0121 and the exposable list, no producer and no route; the grant enum does not list it | Part 2 (section 5.1) |

Decisions changed by these facts:

- **D-1:** no `?integration=` deep link. Every partner is shown with its integrations on one page (only the scripted partner exists, OD-W10-03 A), each partner with its own read, so nothing depends on a URL parameter.
- **D-4:** two commands added that the journey needs: retire a webhook endpoint, and retire a credential reference (with or without adding one, one rotation).

## 4. Acceptance criteria to tests (planned)

| Criterion | Tests |
| --- | --- |
| AC-1 Every integration leg of the audited script from the screen | browser "every integration operation can be done from the screen (AC-1)"; `ecosystem-api.test.ts` "every command goes to its route ..." |
| AC-2 No secret on screen, in a response the client keeps, or in a client log | browser "a canary secret in any response never reaches the page, console or analytics (AC-2)"; `secret-scan.test.ts` |
| AC-3 Recent sign-in required by the server for power actions, refusal shown | browser "a power action refused for recent sign-in shows the refusal and a sign-in link (AC-3)" |
| AC-4 Refused endpoint registration shows the stable code | browser "a refused destination shows the server's code (AC-4)"; `refusals.test.ts` |
| Online-only (specification section 11) | browser "offline: no change control; back online the integrations are read again first" |
| Gate and seed | browser "a person admitted to the shell without the read key ..."; `access.test.ts`; `seed.contract.test.ts` |

Break-by-hand (planned): gate admits without the key; the secret scan allows a `token` field; a refusal code removed from the table; a key not forgotten on success; mutation controls rendered offline. Each must fail its named test.

## 5. Open decisions and gaps

### 5.1 Part 2: the "send a test delivery" producer (FIX-ECO-004 hand-off; built, section 7)

The hand-off makes this screen the only producer of `WEBHOOK_TEST`, created "through an Ecosystem operation, never a table write, only under the partner's current `WEBHOOK_TEST` entitlement". No route or operation exists, and `WEBHOOK_TEST` is not in the grant enum, so no partner can hold the entitlement yet. Part 2 adds, in one pull request: the Ecosystem operation and its staff route (a power action, `ecosystem.integration.configure`), `WEBHOOK_TEST` in the grant enum, a domain specification section 7 amendment, and the button on this screen. The requirement's "API Contracts: no new route" is superseded for that one route by the hand-off.


- OD-W10-11 (health threshold): unresolved; no automatic state shown.
- OD-W10-13: the audited script stays the fallback; the README says the screen replaces it only after rule R-1 is lifted.
- Carried: G-MGMT-001-3 (one browser), rule R-1.

## 6. Implementation record

### Part 1 (this pull request)

- `src/lib/ecosystem/`: `ecosystem-api.ts` (the 19 calls), `refusals.ts`, `codes.ts`, `entitlements.ts`, `use-partners.ts`; tests `ecosystem-api.test.ts`, `refusals.test.ts`, `secret-scan.test.ts`.
- `src/components/ecosystem/`: `partners-screen.tsx`, `ecosystem-forms.tsx` on the shared `Command` and `ActionPanel` (no change to `src/lib/commands/` or `components/common/`).
- `src/app/manage/partners/page.tsx`, the `PartnersOnly` gate, the navigation entry and home link, the forwarded operations, eight key-to-seed tests in `seed.contract.test.ts`.
- `e2e/ecosystem-stub.ts` and `e2e/specs/partners.spec.ts`: 10 browser tests (axe; AC-1 full journey; AC-2 canary; two endpoints on one host; AC-3 step-up with the same key; AC-4 refused destination, then accepted once the cause is fixed; a refused move; offline; partner-only reader; the gate).
- Results: unit 346 of 346 (Management app); browser 73 of 73 (whole Management suite, Chromium).
- Break-by-hand: a refusal code removed (refusals test fails); a typed key added to the entitlement list (enum test fails); an endpoint id sent with an inbound reference (calls test fails); a forwarded operation removed (scan fails); a secret-scan pattern widened to `purpose` (scan fails, so it reads nested schemas); the page gate bound to the shell's entry key (browser gate test fails).

#### Independent review (HIGH) and what changed

No blocker. Fixed in this pull request:

- **M-1.** Two endpoints on one host read the same (the server returns scheme and host only), so a power action could name the wrong one. Every endpoint is now named by origin, registration day and a short id tag (`endpointName`), and every reference by purpose, day and tag (`referenceName`): in the tables, the option lists, the retire titles and the statements. A browser test registers two endpoints on one host and retires the right one; it failed against the old build.
- **m-1.** The screen now takes the origin of an endpoint address itself, so a full address returned by mistake shows no path. The canary stub returns the full address; the test checks the screen shows no path and that the tab's storage holds no canary, variable name or path.
- **m-3.** The stub replayed refusals; the server keeps only successes. The stub now stores only answers below 400, and the AC-4 test resends the same request after the cause is fixed and it is accepted.
- **m-4.** The `INTEGRATION_CREDENTIAL_REQUIRED` copy now also covers a rotation that would leave a purpose without a reference.
- **m-5.** A partner read that needs the second factor now turns the whole page to the second-factor view.
- **n-1.** The unused `refreshOwn` parameter is gone.

Recorded, not changed here: m-2 (the secret scan walks YAML by pattern, not by parser; it was shown to read nested schemas by the break-by-hand above), m-6 (browser cases still missing: endpoint retire refused in use, REFUSED or AMBIGUOUS test outcomes and retest, configure from DISABLED, an inbound reference, a version conflict), and n-2 to n-5 (a double read on coming back online, scope captured at mount, the 20-page read limit has no notice, a mismatched idempotency key is kept: the last is shared-layer behaviour).

## 7. Part 2: the test delivery (the FIX-ECO-004 D-5 hand-off)

### Decisions

| # | Decision | Chosen | Rejected |
| --- | --- | --- | --- |
| P2-D1 | The operation | `SendTestDelivery` in Ecosystem (`application/commands/test-delivery-command.ts`): one `PENDING` `WEBHOOK_TEST` delivery to one unretired endpoint of an operating integration, under the partner's current `WEBHOOK_TEST` entitlement read `FOR SHARE` and `assertDeliveryCreatable`, one audit row, no event, no version moved. `source_event_id` is a fresh uuid per action, the subject is the integration under test, the instant is the action's (the hand-off's words) | Every endpoint of the integration at once (a staff member tests one destination); every integration of the partner (the health-event fan-out; a test is about one integration) |
| P2-D2 | Publishing `WEBHOOK_TEST` | The four operations whose answers carry the key get `/v2` successors (`getPartnerEntitlementsV2`, `grantPartnerEntitlementV2`, `revokePartnerEntitlementV2`, `getWebhookDeliveryV2`); version 1 is retired in place and never answers the key (list omits it, grant refuses it, revoke answers not found and rolls back, delivery read answers not found). The contract check refuses widening a list clients read, and its remedy is a new versioned path, never an exemption (API specification section 31; the FIX-TECH-021 convention) | Widening version 1's enums (refused by `contracts:validate`, `OAS_BREAKING`); hiding test entitlements from staff (they could not be revoked from the screen) |
| P2-D3 | The route | `POST /api/v1/manage/integrations/{id}/test-deliveries`, `ecosystem.integration.configure`, a power action, idempotent, not versioned (it moves no integration version, as the catalogue sync, FIX-ECO-002 D-7); body `{ webhook_endpoint_id }`; answers 201 with the delivery (`WebhookDeliveryV2Response`) | A new permission key (none is named; configure already governs endpoints and tests) |
| P2-D4 | Refusals | `ECOSYSTEM_DELIVERY_NOT_PERMITTED` with reason `INTEGRATION_NOT_OPERATING` or `ENTITLEMENT_NOT_CURRENT` (the existing closed reasons of the delivery gate), `INTEGRATION_WEBHOOK_ENDPOINT_NOT_FOUND` for a retired or foreign endpoint; each decided before any row is written. The screen maps the first to a refetch | A new code |
| P2-D5 | The screen | "Send a test delivery" per unretired endpoint, offered only with the configure key, while the integration is `ACTIVE` or `DEGRADED` and the partner holds a current `WEBHOOK_TEST` entitlement; `WEBHOOK_TEST` joins the grant list (version 2). The statement names the endpoint and the test event | Offering it always and letting the server refuse |

None of these is a Constitution section 31 trigger. No ADR. Specification amendments: Ecosystem section 7 and API sections 23 and 31 (2026-12-01).

### Implementation record

- Ecosystem: `test-delivery-command.ts`; `sendTestDelivery` on the application's commands; `TEST_DELIVERY_REQUESTED_ACTION` and `TEST_EVENT_KEY` exported; the manifest lists `SendTestDelivery`.
- API: the route and the four successors in `routes/ecosystem.ts`; the route-table test (30 routes), the power-action list and the pins; the authorization matrix grows to 30 rows; `ecosystem-test-delivery.integration.test.ts` proves the delivery's columns, the fresh source event, the audit row, no event and no version, the replay, each refusal writing nothing, the lane sending the partner contract with `WEBHOOK_TEST`, and version 1 never answering the key.
- Contract: the route, the successors, four V2 schemas, the retired descriptions; the generated client.
- Management: the screen calls the successors and `sendTestDelivery`; `SendTestDeliveryForm`; the refusal `delivery_not_permitted`; the source scans accept operation ids with digits; the stub serves version 2 only, so a version 1 call is a violation.
- Results: Ecosystem unit 329 of 329; API unit 1,513 of 1,513; API integration: matrix and battery 666 of 666, test-delivery suite 5 of 5 (after the review); Management unit 370 of 370 and browser 83 of 83 (Chromium; after merging FIX-MGMT-012).
- Break-by-hand: the not-operating check removed from the command (the refusals case fails); the version 1 key filter emptied in the routes (the retired-in-place case fails); the entitlement gate removed from the screen's test button (both Part 2 browser tests fail). Each restored and green.

### Independent review (HIGH) of Part 2 and what changed

No blocker or major finding. Fixed here:

- **M1, M2.** Version 1 revoke checked the key only after the command ran, so a revoked or stale `WEBHOOK_TEST` entitlement answered 409 instead of 404, and a rolled-back revocation was counted as done. Version 1 now reads the partner's entitlements first and answers `ECOSYSTEM_PARTNER_ENTITLEMENT_NOT_FOUND` before the command runs; the test sends three versions after the revocation and each answers 404.
- **M3.** Added cases: a retired endpoint, a disabled integration and a body without an endpoint id are refused writing nothing; a `DEGRADED` integration is accepted; the audit row's summary is asserted exactly (ids, key and state only).
- **N1.** A comment records that the integration is read without a lock, as the consumers read it; the lane's gate catches a disable that commits meanwhile.

Accepted, not changed:

- **M4 (no cap on test sends).** Each confirmed press with a new key queues one delivery. The risk is accepted for now: the action needs the configure key, two factors and a sign-in within 15 minutes, every send is audited, and the lane reads at most ten due rows of an integration per run (OD-W10-16 A), so one integration's backlog cannot starve another. A cap (for example, refusing while a test to the same endpoint is still pending) is a later decision if staff use shows a need.
- **M3 (a domain unit test of the `FOR SHARE` read).** The read is the consumers' call, written the same way; the integration suite proves the revoked-entitlement refusal.
- **N2.** `sendTestDelivery` declares `INTEGRATION_IDEMPOTENCY_MISMATCH` through the shared write list; harmless.


## 8. Integration with FIX-MGMT-014 (2026-12-02, pull request #619)

FIX-MGMT-014 merged first and made `operation` and `reason` required on every Management command, with the reason and the sign-in rule stated once by the shared confirmation. #619 (which replaces #591) applies it here: each partner and integration command names its contract operation and its reason (the entitlement reason, the move reason code, the resolution code; `null` for the commands that take none), the screen's own power-action sentence is removed in favour of the shared one, and the fifteen Ecosystem operations this application forwards join `POWER_OPERATIONS`. The server's pinned list (`apps/api/src/pins/power-actions.txt`) gains the three Part 2 routes that were added after it was pinned: `grantPartnerEntitlementV2`, `revokePartnerEntitlementV2` and `sendTestDelivery` (all three already declared a recent sign-in). Management typecheck, unit (394) and the partners browser suite (12) pass.
