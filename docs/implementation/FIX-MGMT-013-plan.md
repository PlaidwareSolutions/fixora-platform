# FIX-MGMT-013 - Plan and Implementation Record (Audit and change history)

**Requirement:** `docs/requirements/wave-8/FIX-MGMT-013.md` (Wave 8, sequence 22 of 30, P1; owner platform; client Management; dependencies FIX-MGMT-001 and FIX-PLAT-009, both DONE).
**Branch:** `claude/project-thread-rlnlux` (batch 1, lane 2: Management).
**Review tier:** HIGH (staff authority and protected data: the per-row reveal of free text), with `/security-review` of the same diff.
**Decision rule:** every decision is the recommended option (the owner's standing rule, restated on 2026-12-01). No founder, legal or commercial value is set.
**Binding:** rule R-1 (stubs only); OD-W8-08 A (administrators only; every audit read is itself audited); OD-W8-06 A (personal detail only on an explicit, logged reveal); founder round 31, OD-PLAT-009-01 A ("A `platform_admin` reveals one row's reason and summaries; every reveal is itself audited") and its follow-up 2 ("The audit reveal route is built with FIX-OPSW-012 and FIX-MGMT-013"); OD-W8-24 A (power actions); OD-W8-26 A (closed report names, axe, Chromium only); the session hand-over of 2026-12-01 (`audit-event.reveal`, `platform_admin` only, with FIX-MGMT-013).
**Server and contract:** one new route, `revealAuditEvent` (`POST /api/v1/manage/audit/{auditId}/reveal`), one new permission `audit-event.reveal` (migration `0128`, `platform_admin` only), one new read port in `@fixora/platform-audit` (`revealAuditEventText`), and one additive relaxation of `listAuditEvents` (an area: `resource_type` alone). No table, event, index or configuration key.

## 1. Facts verified in the code

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | `listAuditEvents` (`audit-event.read`, `platform_admin` only) returns identifiers, the action, the resource type and the time, newest first, 50 a page with `next_after`; never the reason or the summaries, only `reason_recorded`, `before_recorded`, `after_recorded`; a non-uuid identifier is null and named in `withheld`; each read writes one audit row | `apps/api/src/routes/platform-records.ts`; `composition/platform-records.ts`; `platform/audit/src/read.ts` | D-1, D-6: the screen shows the server's rows; nothing reconstructed (AC-2) |
| F2 | The list's `resource_type` must come with `resource_id` (both or neither) | `readAuditEventQuery`, `checkPairAndWindow` | D-2: "filtered by area" needs the type alone |
| F3 | The index `audit_events (resource_type, resource_id, occurred_at DESC, audit_id DESC)` leads with the type | migration `0083` | D-2: a type-only filter is served by it; no index added |
| F4 | OD-PLAT-009-01 was decided A on 2026-11-29 and no reveal route exists; the register entry's placeholder is "never selected" | founder round 31; register section 5 | D-4: this requirement builds it |
| F5 | The contact reveal (`revealUserContactDetails`) is a POST read with a reason kept in the audit row only, a power action by founder round 33 (OD-ID-009-02 point 2), not idempotent | `apps/api/src/routes/identity.ts` | D-5: the same shape |
| F6 | Resource types the requirement names: `user`, `role_assignment`, `role_change_request`, `market`, `trade`, `skill`, `policy_version` | the domains' `recordAuditEvent` calls | D-2 areas; D-3 links |
| F7 | Management pages: `/manage/access/{userId}` (by id), `/manage/markets`, `/manage/trades`, `/manage/policies` (lists; a policy page is addressed by name, not by version id) | `apps/management/src/app/manage` | D-3 |

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | Where | `/manage/audit`: a filter (area, the account that acted, a time window) and the entries, newest first, page by page ("Show older entries"). Gate and navigation entry: `audit-event.read`. Each entry: the action, when (UTC), who (an account link, or the actor type), the record (its area and short id) with a link to where it is managed, what was recorded with it, and the fields the server withheld | A table (a per-entry reveal form does not fit a row) |
| D-2 | The area filter | `listAuditEvents` accepts `resource_type` alone (an area); `resource_id` still needs its type. The port binds `resource_type = $n` only. The screen offers the areas the requirement names, plus "Audit reveals" (`audit_event`) and "Every area"; the list is a filter vocabulary, not a rule | Filtering on the client (would read every page); an action-prefix search (not in the read's grammar) |
| D-3 | Links | An account (`user`) to its page by id; `market` to `/manage/markets`; `trade` and `skill` to `/manage/trades`; `policy_version` to `/manage/policies`; any other type has no page here and shows its identifier only. The actor links to its account page when it is a user with a shown id | Links to pages that do not exist |
| D-4 | The reveal (OD-PLAT-009-01 A) | `POST /api/v1/manage/audit/{auditId}/reveal` (`revealAuditEvent`), permission `audit-event.reveal` (migration `0128`, `platform_admin` only). Body exactly `{ reason }`. One transaction: `revealAuditEventText` (one SELECT of `reason`, `before_summary`, `after_summary` by a bound id), then the reveal's own audit row (action `audit-event.reveal`, resource `audit_event` and the row's id, the revealer, the reason given, `after` `{ revealed: [the fields that held something] }`, never their text), then the commit; the text is returned only after it. An id that is not a uuid or names no row: 404 `PLATFORM_RECORD_NOT_FOUND`, nothing written. Not idempotent (a stored answer would keep the text) | Text in the list (OD-PLAT-009-01 B, not chosen); copying the text into the reveal's audit row |
| D-5 | Power action and reason (**OD-MGMT-013-01**, lead-adopted at the recommended option, reported) | A power action (a sign-in within 15 minutes, `AUTH_RECENT_SIGN_IN_REQUIRED`) with a required reason (`PLATFORM_RECORD_REASON_REQUIRED`, 422: not blank, at most 500 characters, no control character), the rule the founder set for the contact reveal (round 33). Added to `POWER_ACTIONS` with the founder told | Neither (the round 31 text names only "audited"; the stricter rule fails closed) |
| D-6 | What the screen keeps | The revealed text lives in the entry's component state only: not in the draft store, a report, a log, a URL or browser storage; "Hide what was revealed" drops it. The reason is drafted (kept across a step-up sign-in) and cleared after a reveal | |
| D-7 | Refusals | `src/lib/audit/refusals.ts`: the three `PLATFORM_RECORD_*` codes the two routes declare (held to the contract by a test); only the closed `fields` are read | |
| D-8 | Analytics (OD-W8-26 A, specification section 15) | `audit_history_viewed` on open; `audit_row_revealed` and `audit_action` (closed action name `reveal_audit_row`) through the shared action reports; never an id, a reason or revealed text | |
| D-9 | Tests | Package: the reveal statement (`reveal.test.ts`), the area statement (`read.test.ts`), the root exports. API: the query and body readers and the route table (`routes/platform-records.test.ts`); the power-action list (`staff-routes.test.ts`); the contract's codes (`api.contract.test.ts`); integration (`platform-records.integration.test.ts`, CI): the area filter, the reveal and its audit row, every refusal with nothing written, a failed audit write returning nothing, POST only; the seed pins and the authorization matrix. Client: rules, calls and refusals; browser `e2e/audit-stub.ts` and `e2e/specs/audit.spec.ts` (6 tests) | |

## 3. Acceptance criteria to tests

| Criterion | Tests |
| --- | --- |
| AC-1 A staff member without `platform_admin` cannot reach the screen or the audit read (server refusal shown), and every read writes its own audit row | browser "gates" (no `audit-event.read`: the refusal, no navigation entry, no request; a reader without the reveal key: no reveal); `platform-records.integration.test.ts` AC-2 (FIX-PLAT-009) and "D-4, D-5: everyone but a platform_admin with a recent sign-in is refused, and nothing is written"; each list read and each reveal writes one audit row (integration "D-2", "D-4"; browser counts the stub's rows) |
| AC-2 Entries come only from the server; nothing is reconstructed | browser "lists the server entries newest first" (order, links, flags and `withheld` as served; no free text before a reveal); `rules.test.ts` (only links and words are computed) |

## 4. Open decisions and gaps

- **OD-MGMT-013-01** (lead-adopted, reported): the reveal is a power action with a reason (D-5). Registered in `docs/execution/wave-8/founder-decisions-needed.md` section 20.
- Deviation from the requirement's "Data Changes: None (client only)" and "API Contracts: the audit read of FIX-PLAT-009": the reveal route, its permission and its port (founder round 31 follow-up 2 puts the route here) and the area relaxation (D-2), the minimum for "filtered by area". Recorded here.
- Carried: rule R-1; G-MGMT-001-3 (one browser); G-PLAT-009-1 (non-uuid identifiers withheld, shown as such on the screen); counsel's view on OD-PLAT-009-01 is still asked in the OD-W8-12 annex.

## 5. Implementation record

Server: `platform/audit/src/reveal.ts` (new), `read.ts` (area), the root exports, README and description; `apps/api/src/routes/platform-records.ts` (the permission, the two errors, the readers, the route), `composition/platform-records.ts` (the reveal's transaction); migration `0128_identity-audit-event-reveal-permission.sql`; the contract and its generated artefacts; the route, staff-route and permission pins; the contract, route and integration tests.

Client: `src/lib/audit/rules.ts`, `audit-api.ts`, `refusals.ts`; `src/components/audit/audit-screen.tsx`; the page; `src/lib/access.ts` (`AUDIT_READ_PERMISSION`, the navigation entry), `require-permission.tsx` (`AuditOnly`), the home link; `forwarded-operations.ts` (two operations); the source scan.

Local evidence: `apps/management` typecheck and lint clean, unit 335/335, `next build`, browser 77/77 (`audit.spec.ts` 6/6, re-run after the review fixes); `apps/api` unit 1509/1509 and lint clean; `platform/audit` unit 40/40; `customer-identity` unit 217/217; contract validate and generate current; `db:validate` 124 migrations; architecture 36/36; scripts 362/362. The integration tests run in CI.

**Break by hand (each run, then reverted):**

| Rule broken | How | Failing test |
| --- | --- | --- |
| D-5 the reveal is a power action | `powerAction` removed from the route | `staff-routes.test.ts` "exactly the founder power actions ..."; `platform-records.test.ts` "the reveal is a staff power action ..." |
| D-2 an area alone | the pair rule restored | `platform-records.test.ts` "an area alone ..." |
| D-5 no renewal on a stale sign-in | `isExpiredForCommand` removed from the client's reveal | `audit-api.test.ts` "a reveal refused for a fresh sign-in ..." |
| D-7 every code mapped | `PLATFORM_RECORD_NOT_FOUND` unmapped | `refusals.test.ts` two tests |
| D-4 the reveal reads the free text only | `SELECT *` | `reveal.test.ts` "is one SELECT of the free-text columns ..." |

## 6. Review

`/security-review` (separate reader, read only): no finding. It checked the following:
- the route's ordering (the session, second-factor and recent sign-in rules, then authorization, then the handler and its transaction);
- that a failed audit write returns no text;
- that the reveal's audit row, error bodies, logs, URLs, reports, the draft store and browser storage never carry the text;
- rendering (text nodes only; links built from uuids only);
- SQL binding and the path id;
- the backend-for-frontend matcher for the new template;
- that the area relaxation returns no new column or row.

Independent HIGH review (separate reviewer, read only): CHANGES REQUIRED on one blocker. Findings and what was done:

| # | Severity | Finding | Done |
| --- | --- | --- | --- |
| B1 | blocker | An existing FIX-PLAT-009 integration case still expected `?resource_type=work_order` alone to be refused, which D-2 now accepts (CI only) | Fixed: the case is `?resource_id=` alone (still refused) and `?resource_type=Work` (off grammar) |
| m1 | minor | The stub checked the reveal's body before its id; the server refuses a malformed id first | Fixed: the server's order (malformed id, body, unknown row) |
| m2 | minor | The stub never listed its own reveal rows, so "Audit reveals" was untested | Fixed: each reveal adds an `audit_event` row; the browser test lists it and finds no text |
| m3 | minor | The route module's header still described two GET routes only | Fixed |
| m4 | minor | The revealed text sat in a live region and could be read aloud at once | Fixed: a labelled section, focus moved to its heading; asserted in the browser test |
| m5 | minor | "Show older entries" had no guard against an answer of an earlier list | Fixed: a generation counter drops answers of an older read |
| m6 | minor | `instantOf` let 30 February roll over | Fixed: the typed parts must survive the round trip; unit cases |
| m7 | minor | The completion record was not yet in the diff | Fixed: status DONE, ledger row and reconciliation in the completing commit |

## Dated note (2026-12-30): D-1, the time of an entry

Owner's standing instruction of 2026-12-30 for the staff screens: every staff screen shows the time of the person's own computer, with the short name of its zone ("Dec 21, 2026, 4:00 AM CST"); the UTC time is the title of the element. One helper of the staff shell writes it for both apps (`packages/staff-shell/src/when.tsx`). What is sent to the server and what is stored stay UTC. The entries are grouped by the day of that zone. The filter was already typed in it.
