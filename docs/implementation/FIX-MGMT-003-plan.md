# FIX-MGMT-003 - Plan and Implementation Record (Trade/service category configuration)

**Requirement:** `docs/requirements/wave-8/FIX-MGMT-003.md` (Wave 8, sequence 07 of 30, P0; owner platform; client Management; dependencies FIX-MGMT-001, FIX-SUP-006 and, for the retire control, FIX-SUP-007, all DONE).
**Branch:** `claude/project-thread-rlnlux` (batch 1, lane 2: Management), from `main` at `c6da806e`. Pull request #548.
**Review tier:** STANDARD (operating model section 13.3: a screen over existing routes; no authorization, audit, money or personal-data change). The requirement's Definition of Done names HIGH; it predates section 13 (owner decision 2026-12-01), and the lane brief sets STANDARD for screens over existing routes.
**Decision rule:** every decision is the recommended option (owner's standing rule of 2026-11-30 and 2026-12-01). No founder, legal or commercial value is set.
**Binding:** rule R-1 (stubs only; no administrator uses real data before FIX-SEC-005 Part 3); OD-W8-23 A (retire flag, no rename, no delete); OD-W8-24 A (the four commands are power actions); OD-W8-26 A (closed report names, axe, Chromium only); OD-W8-20 A (no polling).
**Server, contract, migration, event:** none. No route, operation, permission, table, event or configuration key is added.

## 1. Facts verified in the code (base `c6da806e`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | `listTradesWithSkills` returns every trade in code order with its skills in code order, retired ones included with `retired_at` | `supply-queries.ts`; contract `TradesWithSkillsResponse` | One read feeds the screen; retired codes are shown, not hidden |
| F2 | `createTrade` (`{trade_code}`), `createSkill` (`/trades/{tradeId}/skills`, `{skill_code}`), `retireTrade` (`/trades/{tradeId}/retire`) and `retireSkill` (`/skills/{skillId}/retire`), both `{reason_code}`; every code matches `^[A-Z][A-Z0-9_]{0,63}$` | contract; `routes/supply.ts` | D-4: the pattern is checked before sending |
| F3 | All five routes need `trade.manage`; the four commands are staff power actions (`POWER_ACTIONS`) and declare `AUTH_RECENT_SIGN_IN_REQUIRED` | `routes/supply.ts`; `staff-routes.test.ts`; contract | D-1 gate on `trade.manage`; D-5 step-up |
| F4 | `trade.manage` has no resource type and is granted to `platform_admin` only (migration 0058) | `0058_identity-supply-reference-permissions.sql` | A contract test ties the key to the seed |
| F5 | Retiring a trade stamps the trade's `retired_at` only, but its skills are retired with it by derivation (a skill counts as retired when it or its trade is); a retired trade takes no new skill (`SUPPLY_REFERENCE_RETIRED`) | contract `retireTrade`; `reference-commands.ts`; `application-repository.ts` `retiredSkillIds` | The statement says the active skills are retired with it; a skill of a retired trade shows "Retired with its trade"; a retired trade offers no control |
| F6 | A duplicate code is `409 SUPPLY_WRITE_CONFLICT` and writes nothing | runbook; contract | D-6: read again, resend nothing |
| F7 | The commands take no version (create and retire are set-once) and no reason on create | contract | No `expected_version`; G-MGMT-003-1 |

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | Route, gate and navigation | `/manage/trades`; the page mounts only for a holder of `trade.manage` (`TradesOnly`); a "Trades and skills" navigation entry and home link follow the same key (presentation only, ADR-0012 R19). Every route needs the same key, so no separate read-only mode exists | A read-only view for other staff (no route allows it) |
| D-2 | Calls | `src/lib/trades/trades-api.ts` over the FIX-MGMT-002 command layer: one `Idempotency-Key` per submission from the draft store, reused on a retry of the same body and across the step-up, forgotten on success; the BFF forwards the five operations (the scan holds the list equal to the calls) | |
| D-3 | Reads and shared pieces | `useScreenRead` (extracted from the markets read) on open, tab visible, back online, after every command and on "Read the trades again"; a failed re-read keeps what is shown and switches actions off. `components/common/command.tsx` (extracted from the geography forms) runs every confirmed command for both screens | Copying the markets hooks |
| D-4 | Forms | Create a trade (top), add a skill and retire (each active trade), retire (each active skill). A code field shows the pattern rule and names what is wrong in plain words; nothing is upper-cased for the person, because what is confirmed must be exactly what was typed. Controls are not rendered while actions are not allowed (specification section 11) | Auto upper-casing |
| D-5 | Confirmation and step-up | The statement shows the exact code (or reason) in full, says a code cannot be corrected or deleted, and that this is a power action. `AUTH_RECENT_SIGN_IN_REQUIRED` raises the notice and ends the session in place (FIX-MGMT-001 D10); the draft keeps the code and the key, so after the sign-in the same request is confirmed again | Renewing and resending (renewal does not make a sign-in recent) |
| D-6 | Refusals | `src/lib/trades/refusals.ts`: the five `SUPPLY_*` codes the routes declare (held equal to the contract by a test): conflict, unknown and retired read again; invalid and rejected keep what was typed. Deny by default; the message is never shown | Server prose |
| D-7 | Reason | Retire asks for a typed reason code (pattern-checked, shown back); create asks for none, because the command records none. No reason list is invented (G-MGMT-003-1) | An invented closed list |
| D-8 | Analytics (OD-W8-26 A) | Through the reporter only: `trades_opened`, `trade_configuration_changed` (`<action>:ok`), `trade_action` errors and `trades_load_failed`; never a code, id or reason | |
| D-9 | Out of scope | `reviseTechnicianSkills` and technician availability (technician-level, not in this row's contracts); a contractor skill picker; per-trade licensing (OD-W3-02) | |
| D-10 | Tests | Unit: code pattern, refusals against the contract, the calls through the real client (paths, bodies, keys, step-up not renewed or resent, same key after, 503 retry), page gate, seed and contract ties, scans, navigation. Browser: `e2e/trades-stub.ts` (stateful: pattern, duplicate, retired trade, power-action switch, idempotent replay, bearer, key and closed body fields) and `e2e/specs/trades.spec.ts` with axe | |

None of D-1 to D-10 is a Constitution section 31 trigger (no ADR).

## 3. Acceptance criteria to tests

| Criterion | Tests |
| --- | --- |
| AC-1 Every trades-and-skills leg of the staff-script runbook from the screen (see what exists, create a trade, create its skill) | browser "creates a trade and a skill ..." and "lists the trades and skills ..."; `trades-api.test.ts` "every command goes to its route ..." |
| AC-2 The confirmation shows the exact code; the server requires a recent sign-in and its refusal is shown | browser "creates a trade and a skill; the statement shows the exact code in full", "without a recent sign-in the sign-in opens in place, the code is kept, and the same request is sent after"; `trades-api.test.ts` "a power action without a recent sign-in ..."; `refusals.test.ts` |
| AC-3 No retire control until FIX-SUP-007 merges | FIX-SUP-007 is merged (#508), so the control is shown: browser "retires a skill and a trade with a reason ..." |
| Duplicate and pattern | browser "a code that exists is refused ..." and "a code that does not match the pattern ..."; `codes.test.ts` |
| Online-only | browser "offline: no change control is offered; back online the trades are read again" |
| Gate and seed | browser "a person admitted to the shell without trade.manage ..."; `trades-screen.test.tsx`; `access.test.ts`; `seed.contract.test.ts` "the trades screen" |

## 4. Open decisions and gaps

- **G-MGMT-003-1** (lead): no reason on create; no approved retirement reason list. Placeholder: typed, pattern-checked reason on retire only.
- Carried: G-MGMT-001-3 (one browser), rule R-1.

## 5. Implementation record

Added `src/lib/trades/` (codes, refusals, calls, `useTrades`), `src/components/trades/` (screen, forms), the page `src/app/manage/trades/page.tsx`, `TradesOnly`, the navigation entry and home link, the five forwarded operations, the browser stub and spec, and `src/lib/test-api.ts` (the recording client the call tests share). Extracted `components/common/command.tsx` and `lib/commands/use-screen-read.ts`; the markets screen now uses both, unchanged in behaviour (its 9 browser tests pass).

Local evidence after the review fixes: typecheck and lint clean; unit 248/248; `next build`; browser suite 46/46 (9 new).

**Break by hand (each run, then reverted):**

| Rule broken | How | Failing test |
| --- | --- | --- |
| The same key after the step-up | the create-trade key scope made unique per call | `trades-api.test.ts` "a power action without a recent sign-in is refused once ..." |
| The refusal table equals the contract | `SUPPLY_REFERENCE_RETIRED` removed from `TRADE_CODES` | `refusals.test.ts` "maps every Marketplace Supply code ..." and "a code that exists reads again ..." |
| A skill of a retired trade is shown as retired (review M1) | `withTrade` forced to false in `trades-screen.tsx` | browser "lists the trades and skills ..." and "retiring a trade says its active skills are retired with it ..." |
| Stub ids distinct from fixtures | a new trade given a fixture's id | browser "creates a trade and a skill ..." (strict-mode collision; found while writing the stub and fixed) |

## 6. Review

Independent STANDARD review of `599100a7`: no blocker, one major, two minors, four nits. All fixed in the following commit.

- **M1 (major).** The retire-trade statement said the trade's skills were not retired with it, and those skills stayed "Active" with retire controls; the server retires them by derivation (F5 as first written was wrong). Fixed: the statement says the active skills are retired with it; a skill of a retired trade shows "Retired with its trade"; a retired trade offers no control; the stub's retired trade now holds a skill; a new browser test covers the statement and the state after.
- **m2.** Heading levels skipped (h1 to h3, h2 to h4). The panel now accepts level 2: create-trade is h2, the per-trade forms h3.
- **m3.** The conflict text spoke of creating only, though the retire routes declare the same code. Neutral wording.
- **Nits.** "Its 1 active skills" wording (gone with M1); the analytics comment; an over-claiming unit test title; the shared `Command` adds the step-up branch to markets, unreachable there because no geography route is a power action (noted; correct if one becomes one).
