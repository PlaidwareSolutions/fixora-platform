# FIX-ECO-005 - Implementation Record (Ecosystem: authorization, policy, audit and failure tests)

**Requirement:** `docs/requirements/wave-10/FIX-ECO-005.md` (READY), including its "Hand-off from FIX-ECO-004 (2026-12-01)" section. Wave 10, sequence 06 of 8, P0, owner `ecosystem`. Review tier **HIGH** (operating model section 13.3): authorization of every Ecosystem staff route, two new permission keys, a new governed staff command with its audit row, and an expand migration that relaxes an append-only guard.
**Branch:** `local/eco005`, stacked on `local/eco004` at `db93df23` (FIX-ECO-004 after review round 2, itself on FIX-ECO-002 at `abe05ad4`; latest migration `0119`, system-actor registry version 38). Not pushed; the lead moves the commits onto the real branch after #565 and FIX-ECO-004 merge. No pull request from the builder.
**Plan gate:** removed by the owner (2026-10-31). Every recommended option below is adopted under the owner's standing rule; nothing here names a founder, legal or commercial value. The lead may overturn any decision in review.
**Binding (not reopened):** founder round 24 (2026-11-27) and the lead-adopted Wave 10 options: OD-W10-03 A (scripted partner only), OD-W10-04 A, OD-W10-08 A (no partner-facing API; staff routes under `/api/v1/manage`), OD-W10-11 A (no automatic degrade; **the value is not named**), OD-W10-12 A (closed keys, deny by default), OD-W10-13 A (every Ecosystem mutation a power action), OD-W10-14 A (a staff list of items needing a person; each resolution a governed, audited command), OD-W10-16 A. The FIX-ECO-002 section 10, FIX-ECO-003 and FIX-ECO-004 section 10 hand-offs (D-15: the list and the resolution are this requirement's) are binding.

## 1. Facts checked on the branch at `db93df23`

| Source | Finding |
| --- | --- |
| Routes | `apps/api/src/routes/ecosystem.ts`: **23** staff routes, all under `/api/v1/manage/partners` or `/api/v1/manage/integrations`, each `staffAccess` (two factors, the 8-hour staff session) with one of **7** platform keys; every POST a power action (a sign-in within 15 minutes), idempotent, versioned except the creations and the catalogue sync. The partner ingress `/webhooks/integrations/<partner>` (FIX-ECO-006) takes no session: a signature only |
| Keys | Migration `0115` (Customer & Identity): 7 `ecosystem.*` keys, `platform_admin` only; no other role holds any |
| Existing proofs | `ecosystem-routes.integration.test.ts` (deny by default on 4 routes with a homeowner, a stale sign-in on one write); `routes/ecosystem.test.ts` (the key per route, written out); FIX-ECO-004's delivery, worker and inbound suites. **No suite crosses every route with every actor kind, none proves a route needs exactly its own key, none scans every audit, outbox, log and metric record for a planted secret** |
| Attention items | `ecosystem.attention_items` (0121): closed kinds, closed reason codes, ids only; `attention_items_open_key` unique on `(kind, subject_id, reason_code)` (not partial); append only (UPDATE, DELETE, TRUNCATE refused); `raiseAttentionItem` `ON CONFLICT DO NOTHING` (unnamed target since 7af1f7fff). No list, no resolution, no route |
| Policy hook | `INTEGRATION_HEALTH_POLICY = { policyName: null, decision: 'OD-W10-11' }`; `automaticHealthMovePermitted()` false; a degrade or recover by `AUTOMATION` is refused `HEALTH_POLICY_UNNAMED` (unit tested) |
| Redis | Only `fixora-worker` uses Redis (the BullMQ consumer runner, the consumer marker path); the API test harness runs on PostgreSQL only |

Nothing stops the work. **No ADR** (no technology, vendor, deployable or boundary change; the routes extend FIX-ECO-002's namespace).

## 2. The authorization matrix (`apps/api/src/ecosystem-matrix.integration.test.ts`)

Over the real HTTP pipeline, PostgreSQL, the migrated seeds and the real Customer & Identity `Authorizer`. **25 routes** (the 23 above and the two of section 4). The inventory is two-way: the rows equal `ecosystemRoutes(stub)` by operation id, method, key and power-action mark, so a new route without a row (or a row without a route) fails.

Every route meets every kind below; each refusal is its own named test case (`<operationId>: refused to <kind>`):

| Kind | Who | Expected |
| --- | --- | --- |
| anonymous | no credential | 401 `AUTH_REQUIRED` |
| homeowner | a registered homeowner with a household | 403 `AUTH_FORBIDDEN` |
| technician | a company technician | 403 `AUTH_FORBIDDEN` |
| contractor administrator | a company administrator (`contractor_admin`) | 403 `AUTH_FORBIDDEN` |
| staff without the key | a staff role holding **every** Ecosystem key except the route's own (one role per key: 9) | 403 `AUTH_FORBIDDEN` |
| staff with only the key | a staff role holding **only** the route's key (one role per key) | allowed (proves the key suffices; with the row above, each route needs exactly its own key) |
| staff without the second factor | `platform_admin`, one factor | 401 `AUTH_MULTI_FACTOR_REQUIRED` |
| staff session too old | `platform_admin`, session started 9 hours ago | 401 `AUTH_SESSION_TOO_OLD` |
| staff without a recent sign-in | `platform_admin`, signed in 20 minutes ago | 401 `AUTH_RECENT_SIGN_IN_REQUIRED` on every POST (power action); allowed on every GET |
| malformed resource | `platform_admin`, a non-uuid path id (routes with a path id) | 400 `INTEGRATION_REQUEST_INVALID`, before any write |
| missing resource | `platform_admin`, an unknown uuid (routes with a path id) | 404 with the route's not-found code (or, for a write, the not-found code of the record it names) |

Every refusal writes nothing: a fingerprint of every `ecosystem` table, the `ecosystem.*` audit rows and the `fixora.ecosystem.*` outbox rows is equal before and after the refusals of a row. A count test pins the cells run, so the matrix cannot shrink silently. The ingress is pinned separately: a staff bearer token without a signature is refused there (the ingress takes no session).

## 3. The batteries

**Entitlement battery** (`domains/ecosystem/src/application/commands/battery.integration.test.ts`, real PostgreSQL, the scripted partner, the real consumers and lane jobs):

1. Deny by default: a partner with no entitlement for the key gets no delivery for any exposed event; one entitled for nothing at all gets none for any of the three.
2. A revoked entitlement stops the next delivery: after a delivery under a current entitlement is acknowledged, the entitlement is revoked; the next event creates no delivery, and a delivery created before the revocation is refused at its next attempt (`NOT_DELIVERABLE`, no call made), raising its attention item.
3. One key never covers another: an entitlement for `INTEGRATION_ACTIVATED` delivers the activation and never `INTEGRATION_DEGRADED` or `INTEGRATION_DISABLED` of the same integration; a `WEBHOOK_TEST` entitlement covers no health event.

**Secret battery** (invariant 5; section 18). One known secret value and one known `INTEGRATION_SECRET_*` variable name are planted (the signing and inbound references of the matrix's integrations resolve to them). The API suite drives every route (the matrix's allowed calls) and the worker suite every consumer and every lane job; then the value and the name are searched in: every log record of the sink, every `platform.audit_events` row, every `platform.outbox_events` row, every response body (refusals included), every stored idempotency answer, and every metric record (name, labels, value). Neither appears anywhere.

**Failure battery** (real PostgreSQL and Redis, the scripted partner):

| Case | Where | Ends in | Person needed: in the fallback list |
| --- | --- | --- | --- |
| Duplicate inbound | API suite, through the ingress | the second callback `duplicate: true`, one receipt marker, one audit row, the mapping moved once | no |
| Duplicate outbound | Worker suite: the event published to BullMQ twice (Redis, the real router) | one delivery per endpoint; the consumer answers `duplicate`; the partner called once | no |
| Timeout | Worker suite, the lane | `RETRYING` with `next_attempt_at`, then `FAILED_FINAL` (`RETRY_BUDGET_EXHAUSTED`) at the attempt cap; never `ACKNOWLEDGED` | yes, `DELIVERY_FAILED_FINAL` |
| Lost answer | Worker suite, the lane | the attempt counted, `RETRYING` (ambiguity never acknowledged), retried with the same delivery id; acknowledged when the partner answers | no (ends delivered) |
| Slow partner | Worker suite, the lane | a call slower than the deadline is cut and recorded as an ambiguous attempt, `RETRYING`; the delivery of another integration in the same run is acknowledged | no |
| Partner down during a core command | API suite: the lane's call hangs while a homeowner creates a property over HTTP | the homeowner command answers 201 while the call is in flight, and its record is unchanged after the delivery ends `FAILED_FINAL` | yes, `DELIVERY_FAILED_FINAL` |
| Definite refusal | Worker suite | `FAILED_FINAL` (`PARTNER_REJECTED`) at once | yes |

"In the fallback list" is proved through the list query of section 4 (the API suite over HTTP; the worker and domain suites through `queries.listAttentionItems`). Invariant 4 in every case: the integration's state and version are unchanged by any partner answer.

**Policy-version test (OD-W10-11)** (domain battery): the hook is at its placeholder (`policyName` null, the decision reference `OD-W10-11`, no version); repeated failing health checks raise one item and never move the integration nor write a policy decision; an automatic degrade or recover is refused `HEALTH_POLICY_UNNAMED`. Nothing names a value.

## 4. The OD-W10-14 interim fallback: list and resolution

| Route | Key | Shape |
| --- | --- | --- |
| `GET /api/v1/manage/integrations/attention-items` (`listAttentionItems`) | `ecosystem.attention-item.read` | `state` `OPEN` (default) or `RESOLVED`; keyset page (`limit` 1 to 50, `after` an item id). Items: `id`, `kind`, `partner_id`, `integration_id`, `subject_id`, `reason_code`, `raised_at`, `resolved_at`, `resolution_code` (ids, closed or opaque codes, instants; no person, no wording) |
| `POST /api/v1/manage/integrations/attention-items/:attentionItemId/resolve` (`resolveAttentionItem`) | `ecosystem.attention-item.resolve` | body `{ resolution_code }`; power action; idempotent (Idempotency-Key); 200 with the resolved item |

`ResolveAttentionItem` records that a person resolved the item: `resolved_at` (now), `resolved_by` (the acting staff user), `resolution_code`. It **moves no delivery, integration, entitlement or any other state** and writes no event; staff who want an integration moved use the existing governed commands. One audit row `ecosystem.attention-item.resolved` (before: unresolved; after: kind, reason code, resolution code, partner). A second resolution of the same item is `ECOSYSTEM_ATTENTION_ITEM_RESOLVED` (409); an unknown id `ECOSYSTEM_ATTENTION_ITEM_NOT_FOUND` (404). Once resolved, the same kind, subject and reason may be raised again as a new open item.

**Migrations (placeholders; renumbered at merge):**

- `0122_ecosystem-attention-resolution.sql` (owner `ecosystem`, expand): three nullable columns (`resolved_at`, `resolved_by`, `resolution_code`, all or none, `resolved_at` not before `created_at`); the append-only row trigger replaced by a guard that admits exactly one UPDATE, from unresolved to resolved with every other column unchanged (DELETE and TRUNCATE stay refused); `attention_items_open_key` dropped and recreated `WHERE resolved_at IS NULL`; a partial index for the open list.
- `0123_identity-ecosystem-attention-permissions.sql` (owner `customer-identity`): the two keys, held by `platform_admin` only.

No system actor (registry version unchanged at 38).

## 5. Decisions

| ID | Decision | Adopted (recommended) | Rejected |
| --- | --- | --- | --- |
| D-1 | Where the routes live | Under `/api/v1/manage/integrations/attention-items` (FIX-ECO-002's namespace, OD-W10-08 A; the router matches the literal segment before `:integrationId`) | `/manage/ecosystem-attention-items` (a third namespace for one domain) |
| D-2 | Permission keys | Two new platform keys, `ecosystem.attention-item.read` and `ecosystem.attention-item.resolve`, `platform_admin` only, seeded by a Customer & Identity migration (ADR-0012 R11, R12, R16) | Reusing `ecosystem.integration.read` / `.state.change` (resolving would ride on the key that moves integrations) |
| D-3 | Where a resolution is recorded | Resolution columns on the item row, written once under a guard trigger that admits only that write. A partial unique index cannot read another table, so only a column on the row lets the open key become `WHERE resolved_at IS NULL`, as the requirement's hand-off asks | A separate append-only resolutions table (the open key could not be made partial; a re-raise after resolution would conflict forever) |
| D-4 | The open key and the raise | `attention_items_open_key` partial on `resolved_at IS NULL`; `raiseAttentionItem` uses an unnamed `ON CONFLICT DO NOTHING` (FIX-ECO-004 7af1f7fff), which matches either the full index of 0121 or the partial one of 0122. Deploy order: 0122 runs before the new code (the list and the resolution read its columns); the old code keeps working after 0122 because its target is unnamed; the read-back after a conflict reads the open item only | Keeping the full unique key (an item could never be raised again) |
| D-5 | Resolution code | An opaque upper-case code typed by staff, the shape of the existing degrade and revoke reason codes (`^[A-Z][A-Z0-9_]{0,63}$`); **no closed list is invented** (a product list; FIX-MGMT-009 may propose one with the screen) | A closed list chosen here |
| D-6 | What a resolution changes | Only the item's resolution columns and one audit row; no state move, no event (Events Published: none new) | Resolving by moving the delivery or the integration (OD-W10-14 A: each resolution a governed command; a move already has its own) |
| D-7 | Concurrency and idempotency | Compare-and-set on `resolved_at IS NULL` (a concurrent pair: one resolves, the other 409); the HTTP Idempotency-Key replays the first answer; no `expected_version` (the item has no version; the compare-and-set is its guard) | A version column (a change to a table FIX-ECO-004 just created, for one write) |
| D-8 | The list | Keyset by `(created_at, id)`, at most 50, `state` `OPEN` or `RESOLVED`; a read only, no audit row (the staff reads of FIX-ECO-002 are not audited either) | A free-form filter |
| D-9 | Matrix shape | Section 2, after the FIX-ENG-005 and FIX-ID-005 pattern: a two-way inventory, every route x every kind, named refusals, a nothing-written fingerprint, a cell count | A sample of routes |
| D-10 | "Each route needs exactly its own key" | Per key, a staff test role holding all Ecosystem keys but that one (refused) and one holding only it (allowed), created in the test database only, never by a migration | Only the `platform_admin` and non-staff cases (cannot show which key a route needs) |
| D-11 | Secret battery | Section 3: a planted value and name; logs, audit rows, outbox rows, responses, idempotency answers and metrics scanned after every route and every job | Response-only checks |
| D-12 | Where the failure battery runs | Outbound cases in `apps/worker` (PostgreSQL, Redis, the real router and the lane); the inbound duplicate and the core command during an outage in `apps/api` (the ingress and a homeowner route exist only there) | One suite (the API harness has no Redis; the worker has no homeowner route) |
| D-13 | The OD-W10-11 hook | Tested at its placeholder (section 3); nothing named, no automatic transition | A threshold (an invented value) |
| D-14 | Specification and manifest | A dated amendment (2026-12-01) records `ResolveAttentionItem` and `ListAttentionItems`, the columns and the partial key; the manifest lists both | |

None of D-1 to D-14 is a Constitution section 31 trigger. No ADR.

## 6. Open decisions

| Id | State | Fails closed meanwhile |
| --- | --- | --- |
| OD-W10-11 (value open) | No automatic health move | Health findings are attention items; only staff move an integration |
| OD-W10-12 A | Closed keys, deny by default | No entitlement, no delivery |
| OD-W10-14 A | Interim list and resolution built here | The screen is FIX-MGMT-009's; until it exists the routes are called by the audited staff script (OD-W10-13 A) |
| OD-0012-3 | Management role open | The two new keys are `platform_admin` only |

Nothing is invented.

## 7. Acceptance criteria mapped to tests

| Criterion | Test |
| --- | --- |
| The authorization matrix passes, each negative case named | `apps/api` `ecosystem-matrix.integration.test.ts` (inventory; one test per route and refused kind; the nothing-written fingerprint; the cell count; the ingress pin); `routes/ecosystem.test.ts` (25 keys written out) |
| No secret appears anywhere the battery inspects | `ecosystem-matrix.integration.test.ts` "secret battery" (every route); `apps/worker` `ecosystem-battery.integration.test.ts` "secret battery" (every consumer and lane job) |
| The failure battery passes against real PostgreSQL and Redis with the scripted partner | `apps/worker` `ecosystem-battery.integration.test.ts` (duplicate outbound, timeout, lost answer, slow partner, definite refusal); `apps/api` `ecosystem-battery.integration.test.ts` (duplicate inbound, outage during a homeowner command) |
| A core command runs to completion while the scripted partner is down | `apps/api` `ecosystem-battery.integration.test.ts` "partner down during a homeowner journey" |
| Each failure needing a person appears in the fallback list | the same suites read the list (HTTP in the API suite, the query in the worker and domain suites) |
| Hand-off: list and governed, audited resolution with routes | `ecosystem-matrix.integration.test.ts` (both routes in the matrix), domain `battery.integration.test.ts` "OD-W10-14" (resolve audited, nothing else moves, a second resolve 409, a concurrent pair, re-raise after resolution) |
| Hand-off: partial open key; append-only relaxed for the resolution only | domain `schema.integration.test.ts` / battery (the guard refuses any other UPDATE, a second resolution, DELETE, TRUNCATE; the index is partial) |
| Hand-off: the battery over the delivery attempt and the six lane jobs | the worker battery (delivery jobs) and the secret battery (all six jobs) |
| Entitlement battery | domain `battery.integration.test.ts` "entitlement" (3 cases) |
| OD-W10-11 policy-version test | domain `battery.integration.test.ts` "OD-W10-11" |

Each key rule is broken by hand once (section 9).

## 8. Hand-offs

- **FIX-MGMT-009 (the screen):** shows the open list (`listAttentionItems`) and offers the resolution (`resolveAttentionItem`, a power action) with a resolution code; may propose a closed list of resolution codes (D-5) for the owner. Also inherited from FIX-ECO-004: the test-delivery action (`WEBHOOK_TEST`).
- **FIX-VS-012 (the Staging proof):** proves on Staging, with the scripted partner composed in the worker, that a forced outage ends in an open attention item visible through the list route, and that a resolution through the route is audited and moves nothing.
- **The OD-W10-11 value's requirement:** replaces the placeholder with a named, versioned policy and its evaluation; the policy-version test here is the one that must change.
- **The merge step:** renumber `0122` and `0123` to the next free values.

## 9. Completion record

Migration placeholders: `0122_ecosystem-attention-resolution.sql` (resolution columns, the
resolve-once guard, the no-delete trigger, the partial open key, the open-list index) and
`0123_identity-ecosystem-attention-permissions.sql` (`ecosystem.attention-item.read` and
`ecosystem.attention-item.resolve`, held by platform_admin). No system actor; the registry is
unchanged at 38. Both numbers are renumbered at merge if `main` has moved.

Rules broken by hand, each failing its named test and then restored:

| Break | Change | Test that failed |
| --- | --- | --- |
| key | resolve route given the read key | matrix inventory and the resolve refusal cells |
| power | resolve route not a power action | inventory and the no-recent-sign-in refusal |
| partial | open key not partial | D-4 (a new item after a resolution) |
| guard | guard trigger disabled | D-3 (resolved once) |
| cas | compare-and-set removed | second resolution and concurrent resolution |
| audit | audit row skipped | "an open item ... audits it" |
| policy | `policyName` set | OD-W10-11 test |
| entkey | consumer uses the activation key for every event | revocation and "one key never covers another" |
| leak (api) | variable name logged | api secret battery |
| leak (worker) | variable name logged | worker secret battery |
| deadline | deadline times ten | slow partner |
| noflag | wrong attention kind on FAILED_FINAL | api "partner down during a homeowner journey" |

Renumbered 2026-12-01 after `main` moved (commerce took 0117 and 0118; FIX-ECO-004 is 0119): this
requirement's placeholders are now `0120` and `0121`; the registry stays at v38.
Renumbered again 2026-12-01 at the merge with `main` after FIX-ECO-004 merged as #580 (engagement took 0119 and 0120; FIX-ECO-004 is 0121): this requirement's migrations are `0122` and `0123`; no system actor is added (main is at v39).

Review round 1 (2026-12-01), each fix with its break:

| Item | Fix | Break | Test that failed |
| --- | --- | --- | --- |
| 0 | merged FIX-ECO-004 7af1f7fff: the raise uses an unnamed `ON CONFLICT DO NOTHING`; deploy-order text corrected | none (no new rule) | the D-4 test covers the raise after 0122 |
| 1 | deny by default consumes each event while an integration operates (activation before the degrade, degrade before the disable, the disable with a second ACTIVE integration); positive control with every key granted; the same for "one key never covers another"; `drain` scripts only deliveries that will be attempted | entitlement check in `createDeliveriesForEvent` removed (a stand-in entitlement used) | deny by default, revocation, one key never covers another |
| 2 | the API battery drives the partner ingress (valid, duplicate, bad signature, unknown partner) and scans log records, response bodies, audit, outbox, idempotency and metrics for the inbound key, the expected signature and credential names | the signature failure carries the expected signature in its details; then the inbound key | the ingress secret battery (both, in responses) |
| 3 | the worker secret battery degrades and disables an entitled integration, so all three delivery consumers run through the router; the router gets the capturing telemetry | the degraded and disabled consumers log the integration's credential variable names; the router given a non-capturing telemetry | the worker secret battery (logs; metrics) |
| 4 | the partner-down call is held by a gate the test opens after the core command returned, then answers a timeout; no clock comparison | none (determinism fix) | - |
| 5 | dated note in `docs/05-platform/data-architecture.md`: one resolution update, partial open key | none (documentation) | - |

Checks: lint, format:check, typecheck, contracts:validate, events:validate and db:validate pass;
the architecture suite passes (36); turbo test passes 45 of 45 tasks; the integration suites
pass (ecosystem 107, api 587 in 7 files, worker 14 in 3 files).

Open: the OD-W10-11 value stays an unnamed placeholder with no automatic transition; OD-0012-3;
hand-offs to FIX-MGMT-009 and FIX-VS-012; deploy order: 0122 runs before the new code; the
FIX-ECO-004 code keeps working after 0122 because its conflict target is unnamed.
