# FIX-MGMT-009 - Plan (Partner/integration administration)

**Requirement:** `docs/requirements/wave-10/FIX-MGMT-009.md` (Wave 10, sequence 07 of 8, P1; owner platform; client Management).
**State of this plan:** written before build, on `main` at `1146bcdf`, while FIX-ECO-002 and FIX-ECO-005 are being built (lane 5b). Sections 1 and 2 hold the decisions that do not depend on their final shape; section 3 lists the facts to verify against the merged FIX-ECO-002 and FIX-ECO-005 code before the first line of the screen is written. **The requirement stays READY until build starts; nothing here marks it IN PROGRESS or DONE.**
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

## 3. Facts to verify against merged FIX-ECO-002 and FIX-ECO-005 (before build)

1. The exact route paths, operation ids and request bodies for partners, integrations, entitlements, endpoints and the items-needing-a-person list (requirement FIX-ECO-002 A-5, A-7).
2. The permission keys, their holders (`platform_admin`; whether `ops_agent` holds any read) and which commands are staff power actions (`POWER_ACTIONS`).
3. Which command bodies carry `reason` and `expected_version`; the conflict code and its `details`.
4. The stable error codes per route, and the destination guard's refusal code.
5. That no list or detail DTO carries a secret or a credential value (FIX-ECO-005 asserts it server-side; this screen asserts it client-side too).
6. The closed entitlement key list and how the server exposes it (a query or a contract enum).

Each fact is recorded in a table here (as FIX-MGMT-002 section 1) when verified, and any change to section 2 is recorded beside its decision.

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

- OD-W10-11 (health threshold): unresolved; no automatic state shown.
- OD-W10-13: the audited script stays the fallback; the README says the screen replaces it only after rule R-1 is lifted.
- Carried: G-MGMT-001-3 (one browser), rule R-1.

## 6. Implementation record

Not started.
