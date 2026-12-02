# FIX-MGMT-006 - Plan and Implementation Record (Feature flag management)

**Requirement:** `docs/requirements/wave-9/FIX-MGMT-006.md` (Wave 9, sequence 13 of 16, P1; owner platform; client Management; dependencies FIX-MGMT-001, FIX-MGMT-013, FIX-MGMT-014, FIX-PLAT-007 and FIX-PLAT-010, all DONE; FIX-SEC-005 for live use only).
**Branch:** `claude/project-thread-eorolx` (lane 2: Management).
**Review tier:** HIGH (staff authority over runtime behaviour), with a security read of the same diff.
**Decision rule:** every decision is the recommended option (the owner's standing rule, restated on 2026-12-01). No founder, legal or commercial value is set.
**Binding:** rule R-1 (stubs only); founder round 27 (OD-W9-18 A as adopted: the flag keys are the platform administrator's only, a second staff member different from the proposer approves every change, rollback is a new version, no event); OD-W9-25 A (section 15 `flag_changed`, WCAG 2.2 AA); OD-W8-24 A (propose and approve are power actions, OD-PLAT-010-01); Architecture Constitution section 13 (a flag is not authority).
**Server and contract:** none. The four FIX-PLAT-010 routes are used as they are. Client only.

## 1. Facts verified in the code

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | `listFeatureFlags` returns every declared flag in key order with owner, description, version (0: no state), rules, `updated_at` and `open_rollouts` (at most one) | `contracts/api/openapi.yaml`; `platform/feature-flags/src/store/reads.ts` | D-1, D-7 |
| F2 | `proposeFeatureFlagRollout` takes `kind` (`change` with the full ordered rule list, or `rollback`), `expected_version` (absent only when the flag has no state) and a reason; one open rollout per flag; a stale version is `VERSION_CONFLICT` with `details.current_version` | the route's description; `store/commands.ts` | D-4, D-6, D-9 |
| F3 | `approveFeatureFlagRollout` refuses the proposer (`FEATURE_FLAG_SECOND_PERSON_REQUIRED`), a proposer who lost the key (`FEATURE_FLAG_PROPOSER_INELIGIBLE`), an approver whose key ended (`FEATURE_FLAG_APPROVER_INELIGIBLE`) and a rollout whose flag moved (`VERSION_CONFLICT`, it stays PROPOSED); `declineFeatureFlagRollout` is open to any decide holder, the proposer included (a withdrawal) | the routes; FIX-PLAT-010 D-6 to D-8, D-16 | D-7 |
| F4 | A rule targets only `environment`, `market`, `trade`, `cohort` (each one line, not blank, at most 64), with an optional integer percentage 0 to 100 on an enabled rule; at most 1000 rules; the first matching rule wins | `platform/feature-flags/src/state.ts`; README | D-4, D-5 |
| F5 | The reason is not blank, at most 1000 characters, no control character | `store/commands.ts` `readReason` | D-4: the same bounds |
| F6 | A rollback restores the rules of the version before the current one, as a new version; version 1 has none (409) | FIX-PLAT-010 D-8 | D-6 |
| F7 | Propose and approve are power actions; decline is not | `apps/api/src/pins/power-actions.txt` | D-10 |
| F8 | The PostgreSQL source caches a success for 30 seconds | `FLAG_CACHE_TTL_MS` | the statement says a change reaches services within about 30 seconds |
| F9 | No flag is declared yet (`apps/api/src/flag-definitions.ts` is empty), and no exposure read exists (FIX-PLAT-007 F-12) | the code | D-11; rule R-1 |

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | Where | `/manage/flags` (the specification's path; the API is `/api/v1/manage/feature-flags`, FIX-PLAT-007 F-10). Gate, navigation entry and home link: `feature-flag.read`. Each flag: description, owner, version, rules in force in plain words, the waiting proposal. Commands shown only to the holder of their key, only while actions are allowed | A page per flag (the list is short; one page keeps the second person's view simple) |
| D-2 | Calls | `src/lib/flags/flags-api.ts` over the shared command layer: the list with no key; every command one key per submission (the same key on a step-up resend) | |
| D-3 | Refusals | `src/lib/flags/refusals.ts`: the nine `FEATURE_FLAG_*` codes the four routes declare (held to the contract by a test). A moved flag (`VERSION_CONFLICT`), another person's proposal (`ROLLOUT_ALREADY_PROPOSED`), a decided rollout (`TRANSITION_NOT_ALLOWED`), an undeclared flag and an unknown rollout read the list again; the second person and eligibility refusals keep the screen. Only closed `details` read: field names, and `current_version` as a whole number | |
| D-4 | The change form | The full ordered rule list, starting from the rules in force: per rule the four targets (empty: any), on or off, and a percentage (only when on; empty: all). Add, remove, move up, move down. The typed list lives in the in-memory draft store (it survives a step-up sign-in). The same shape checks as the server (F4, F5); a list equal to the rules in force cannot be proposed | A free-form JSON field (unsafe and unreadable); a per-attribute matrix (hides the order, which decides) |
| D-5 | What it changes | The confirmation lists the rules now, the rules after approval and what turns on or off. The effect is computed as the resolver applies it (review M-1): for each kind of request (one value per attribute, from the values the rules name or a value no rule names) both lists are resolved, first match wins, and every request whose share changes is listed. Above 4096 kinds it compares one request per rule and says the summary is partial. It says a request no rule matches is off (no default) and that a change reaches services within about 30 seconds (F8). The shared confirmation adds the reason and the power-action rule (FIX-MGMT-014) | Showing the new rules only |
| D-6 | Rollback | Offered from version 2, for a flag with no waiting proposal. The screen does not hold earlier versions, so the statement names the version restored (and says a rollback of a rollback puts back what it replaced); the restored rules are shown with the waiting proposal before anyone approves it (`rules`, `restores_version`) | A version history read (no route; out of scope) |
| D-7 | The second person | The waiting proposal shows kind, proposer (you or a short account id), time, version and its rules. Approve is not offered to the proposer (a sentence says another administrator must) nor on a proposal whose flag moved since (it can only be declined); decline is offered to every decide holder, and to the proposer as "Withdraw". Propose is not offered while a proposal waits (one per flag). The server decides again | Offering both to everyone |
| D-8 | Not authority | Only the four targeting attributes and a percentage exist on the screen; a notice says a flag never grants a permission, records consent or replaces a safety or business rule; no flag can be created (flags are declared in code) | |
| D-9 | Versions | Every proposal carries the version the screen read (absent when 0); a conflict reads again, keeps what was typed and says the current version; the next confirmation is a new body, so a new key | |
| D-10 | Power actions and analytics | `proposeFeatureFlagRollout` and `approveFeatureFlagRollout` join `POWER_OPERATIONS` (held to the server's pin). Reports (OD-W9-25 A, the README catalogue): `flags_opened`, `flags_load_failed`, `flag_changed` (section 15) and `flag_action` with the closed actions `propose_flag_change`, `propose_flag_rollback`, `approve_flag_rollout`, `decline_flag_rollout`; never a key, an id or a reason | |
| D-11 | Exposure | Not shown: no read of it exists (F9). The screen says so. Gap **G-MGMT-006-1** | Inferring a number (the requirement forbids it) |
| D-12 | Online only | No control while offline or degraded; the list is read again when actions return (specification section 11), as every Management screen | |
| D-13 | Tests | Unit: `rules.test.ts` (targets, percentage, reason, conversion, plain words, effects, decisions, rollback), `refusals.test.ts` (codes tied to the contract, closed details, effects). Browser: `e2e/flags-stub.ts` with the store's rules; `e2e/specs/flags.spec.ts` (9); the axe baseline (`baseline.spec.ts`) gains the screen in every state | |

## 3. Acceptance criteria to tests

| Criterion | Tests |
| --- | --- |
| AC-1 A rollout and its rollback end to end against the routes | browser "a rollout is proposed by one administrator, approved by another, and rolled back as a new version (AC-1)" (bodies, versions 1 to 3, the proposer not offered approval); "a flag with no state is proposed with no expected version" |
| AC-2 A stale version is refused and refetched | browser "a stale version is refused and read again; what was typed is kept and sent again at the new version (AC-2)"; `refusals.test.ts` "a stale version is read again ..." |
| AC-3 No control for a permission, consent or safety rule | browser "lists the declared flags ... only four targets and a percentage exist (AC-3)" (the exact field and label list); `rules.test.ts` "offers exactly the four targeting attributes ..." |
| AC-4 Accessibility | axe in the flags spec (ready, confirming, waiting proposal, offline) and `baseline.spec.ts` "flags: ready, offline, its read failing, and refused" |
| Power actions | browser "without a recent sign-in the sign-in opens in place, the rules and reason are kept, and the same request is sent after"; `power-actions.test.ts` |

## 4. Open decisions and gaps

- **G-MGMT-006-1** (lead): exposure (how many requests each flag turned on) is not shown, because no read of it exists (FIX-PLAT-007 F-12; FIX-OBS-002 records no flag telemetry). Closing it needs a server read first; registered in the Wave 9 register.
- No flag is declared yet, so the live list is empty until a requirement declares one (FIX-PLAT-010 hand-off). Proven on stubs (rule R-1).
- Carried: rule R-1; G-MGMT-001-3 (one browser). The second-person, eligibility and version rules are proven server-side by FIX-PLAT-010 (`feature-flags.integration.test.ts`); the browser's second person is the stub's actor, switched with a fresh sign-in.

## 5. Implementation record

Client: `src/lib/flags/rules.ts`, `flags-api.ts`, `refusals.ts` (with tests); `src/components/flags/flag-forms.tsx` (the change editor, rollback, approve and decline), `flags-screen.tsx`; `src/app/manage/flags/page.tsx`; `src/lib/access.ts` (`FEATURE_FLAG_READ_PERMISSION`, the navigation entry), `require-permission.tsx` (`FlagsOnly`), the home link; `forwarded-operations.ts` (four operations); `power-actions.ts`; the source scan; the README (screen section and catalogue rows); `e2e/flags-stub.ts`, `e2e/specs/flags.spec.ts`, `baseline.spec.ts`.

**Break by hand (each run, then reverted):**

| # | Broken | Failed |
| --- | --- | --- |
| B1 | `decisionsFor` lets the proposer approve | `rules.test.ts` "never lets the proposer approve ..." |
| B2 | a fifth targeting attribute (`role`) added | `rules.test.ts` "offers exactly the four targeting attributes ..." and "names the first rule ..." |
| B3 | a percentage accepted on a rule that turns the flag off | `rules.test.ts` "takes a percentage only ..." |
| B4 | approve dropped from `POWER_OPERATIONS` | `power-actions.test.ts` |
| B5 | another person's proposal keeps the screen instead of reading again | `refusals.test.ts` "the second person and the eligibility refusals keep the screen ..." |
| E1 | no `expected_version` sent | browser AC-1, AC-2, withdraw and step-up tests |
| E2 | approve offered to the proposer | browser AC-1 |
| R1 | the effect match made exact-target only (the review's M-1 bug) | `rules.test.ts` "states what a new rule list turns on or off ... (D-5; review M-1)" |

## 6. Independent review (HIGH, with a security read)

One pass by an independent reviewer on the first commit. No blocker. Security read clean: server authority kept, no flag-as-authority control, closed report names, closed `details`, no server prose, no raw HTML.

| ID | Finding | Resolution |
| --- | --- | --- |
| M-1 | The effects compared identical targets only, so overlapping rules (a broad rule after a narrow one) were misstated | Fixed: `effectsOf` runs the resolver per kind of request (D-5); the three overlap cases, a reorder and a two-attribute case are tests; R1 above |
| m-1 | An untyped change form kept an old version's rules after a re-read | Fixed: the form is keyed by the flag version; a typed draft is still kept across a conflict (AC-2); browser test "a proposal whose flag moved since ..." |
| m-2 | "Unchanged" compared JSON key order (`jsonb` does not keep it) | Fixed: canonical comparison through `toRule(toDraft(...))` |
| m-3 | DONE without the ledger row and reconcile | Done in the completing pull request |
| m-4 | Decision panels at heading level 3 inside an h3 section | Fixed: level 4 |
| m-5 | Focus lost or misplaced after move or remove | Fixed: focus follows the moved rule's button, or the next rule, or "Add a rule" |
| m-6 | Second-person refusal, the moved state and the reader's rules untested | Added: browser "the server's second-person refusal is shown ...", "a proposal whose flag moved since ...", the reader test reads the rules |
| nits | "turning off" timing wording; 0% wording; times without a zone; list captions | Fixed (a change takes about 30 seconds; "On for 0% (so off)"; "UTC"; `aria-labelledby`). The shared layer's key reuse after a non-aborted refusal is noted, not changed here |

Local evidence after the fixes: Management typecheck and lint clean, unit 413, browser `flags.spec.ts` 11 and `baseline.spec.ts` 11, architecture 36.
