# FIX-MGMT-004 - Plan and Implementation Record (Policy version management)

**Requirement:** `docs/requirements/wave-8/FIX-MGMT-004.md` (Wave 8, sequence 09 of 30, P0; owner platform; client Management; dependencies FIX-MGMT-001, FIX-RISK-005, FIX-RISK-014, all DONE).
**Branch:** `claude/project-thread-rlnlux` (batch 1, lane 2: Management). Pull request #554.
**Review tier:** STANDARD (operating model section 13.3: screens over existing routes), with the one server change below read at HIGH depth by the same reviewer: it is an additive, read-only field on a staff read, with no authorization, audit, money or personal-data change. The requirement's own Definition of Done names HIGH and `/security-review`; this plan follows the lane brief's tier for screens over existing routes (operating model 13.3, which ranks above an individual requirement), and the reviewer read the security-relevant surface (permission gates, deny-by-default refusals, no values in analytics, no values exposed by the new field) at depth. Recorded here as a known departure from the requirement's text.
**Decision rule:** every decision is the recommended option (owner's standing rule of 2026-11-30 and 2026-12-01). No founder, legal or commercial value is set.
**Binding:** rule R-1 (stubs only); OD-W8-21 A (forms generated from each declared policy's own value schema, no free JSON; the preview is FIX-MGMT-005's); OD-W8-22 A (no rollback command; FIX-MGMT-014); OD-W8-26 A (closed report names, axe, Chromium only); OD-W8-20 A (no polling).
**Server and contract:** one additive field, `parameters`, on each `listPolicies` item (D-2). No route, operation, permission, table, event, migration or configuration key is added; no count pin moves.

## 1. Facts verified in the code

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | No route exposed a policy's parameters: `listPolicies` answered name, owner, declared, registered and active labels; `PolicyValues` is an open object | contract; `list-policies.ts` | A form "generated from the policy's own value schema" (OD-W8-21 A) had nothing to read: D-2 |
| F2 | A declared policy's parameters are code (`definePolicy({ parameters: { name: kind } })`, kinds `number`, `integer`, `boolean`, `string`, `string-list`) | `platform/policy/src/definition.ts` | The field is structure, never a value |
| F3 | `createPolicyVersion` takes `{scope, values, effective_from?, effective_to?}`; the scope is one node (`{}`, `{country}`, `{country,state}`, `{market}`, `{service_region}`); a value is a finite number, boolean, string (≤ 1,000), list of such strings (≤ 1,000) or `{kind: unresolved, decision}` with an `FD-09`-form reference; an end needs a start and may not precede it | `request-bodies.ts`; `policy-version.ts`; `platform/policy/src/version.ts` | D-4, D-5 |
| F4 | `RISK_REQUEST_INVALID` names the fields at fault (`details.fields`); `POLICY_SCOPE_INVALID` gives a closed `details.reason` (plus the route's `unknown-node`) | `request-bodies.ts`; `policy-scope.ts`; `risk-errors.ts` | D-6: refusals shown field by field |
| F5 | `createPolicyVersion` is not a staff power action; validate, approve, activate and retire are FIX-MGMT-005 | `staff-routes.test.ts` `POWER_ACTIONS` | No step-up here |
| F6 | No command edits a version (FIX-RISK-002 H-11); activation refuses a back-dated window (ADR-0010 PE-16) | domain | AC-2 holds by construction; the form also refuses a past start and an end not after the start (D-5), so no draft is created that could never activate as shown |
| F7 | `policy-version.read`, `policy-version.create` and `policy-decision.read` are granted to `platform_admin` only (migration 0020) | `0020_identity-risk-permissions.sql` | D-1 |

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | Routes, gates and navigation | `/manage/policies` (list and decision lookup) and `/manage/policies/{policyName}` (versions and the draft form), both gated on `policy-version.read` (`PoliciesOnly`); the form is rendered only for a holder of `policy-version.create`, the lookup only for a holder of `policy-decision.read`; a "Policies" navigation entry and home link. Presentation only (ADR-0012 R19) | One page with every policy expanded |
| D-2 | The value schema | Additive `parameters` on each `listPolicies` item: the declared parameters' kinds by name from the code definition, `null` for a registered policy this deployable does not declare. Trust & Risk owns it (`list-policies.ts`, `responses.ts`), contract and generated client updated, domain and API integration tests assert it | Hard-coding schemas in the client (drift); free JSON (OD-W8-21 rejects); a new definition route (more surface for the same data) |
| D-3 | Calls | `src/lib/policies/policies-api.ts` over the shared command layer: four reads with no key, the create with one key per submission (reused on a retry of the same body) | |
| D-4 | Values | One field per parameter by kind: number and whole number (digits only), yes/no radios, text, a list (one item per line); each can instead be "Not decided yet" with the decision it waits for (the governed placeholder). The client checks the domain's bounds (stricter in one place: an empty text value is refused, though the domain accepts one) and names what is wrong; the server checks again. A policy with an unknown kind, or not declared, offers no form (fail closed) | Defaults for undecided values (Constitution 13.6 forbids) |
| D-5 | Scope and window | Global, a country, a state, a market or a service region; markets and regions chosen from `listMarkets` (offered only to a holder of `geography.read`; a failed read says so and Refresh retries it). Optional start and end typed in local time, sent in UTC; a start in the past and an end at or before the start are refused before anything is sent (requirement Primary Flow step 3, "no back-dating"; ADR-0010 PE-16) | Typing identifiers |
| D-6 | Refusals | `src/lib/policies/refusals.ts`: the eight Trust & Risk codes the five routes declare (held equal to the contract by a test); `fields` and the scope reason read from closed sets and shown at the field; deny by default | Server prose |
| D-7 | Confirmation | The statement lists the policy, the scope (with names), every value in words and the window, says it is a draft that decides nothing until validated, approved by a second person and activated, and that no version changes | |
| D-8 | Decision lookup | `getPolicyDecision` by identifier: outcome, reason codes, subject, times, actor type and id, the inputs it was evaluated on | |
| D-9 | Reason | Create takes no reason (no field exists); recorded with G-MGMT-002-1's pattern as G-MGMT-004-1 | An unrecorded reason field |
| D-10 | Tests | Unit: values, scope, window, refusals against the contract and the domain's reasons, calls (paths, bodies, keys), `authorableParameters`, the page gate, the seed and contract ties, scans, navigation. Browser: `e2e/policies-stub.ts` and `e2e/specs/policies.spec.ts` (9 tests, axe). Server: domain and API integration tests for `parameters` | |
| D-11 | Analytics (OD-W8-26 A) | `policies_opened`, `policy_opened`, `policy_version_changed` (`create_policy_version:ok`), `policy_action` errors, `policies_load_failed`, `policy_versions_load_failed`, `policy_decision_load_failed`; never a name, id or value | |

## 3. Acceptance criteria to tests

| Criterion | Tests |
| --- | --- |
| AC-1 A version can be created for each declared policy; validation refusals shown field by field | browser "creates a draft of an integer policy ...", "every parameter kind and a governed placeholder ...", "the server's refusals are shown at the field they name ..."; `policies-api.test.ts`; `values.test.ts`; `refusals.test.ts` |
| AC-2 No historical version can be edited | browser "a policy's versions ... nothing editable (AC-2)" (no input or edit control on any version row) |
| AC-3 With OD-W8-21 on its placeholder the screens are read-only | OD-W8-21 is adopted at A, so authoring is offered; read-only holds for a person without `policy-version.create` (browser "a reader without policy-version.create ...") and for an undeclared policy ("a policy the service does not declare offers no form") |
| Decision lookup | browser "looks up a recorded decision ..." |
| Online-only | browser "offline: no form is offered; back online the versions are read again" |
| Gate and seed | `policies-screen.test.tsx`; `access.test.ts`; `seed.contract.test.ts` "the policy screens" |

## 4. Open decisions and gaps

- **G-MGMT-004-1** (lead): creating a policy version records no reason (specification section 17); the command has no reason field. Placeholder: the statement and confirmation only. FIX-MGMT-014 (one confirmation pattern) is where to decide it with G-MGMT-002-1 and G-MGMT-003-1.
- Carried: OD-W8-22 A (rollback is a new version; FIX-MGMT-014), G-MGMT-001-3 (one browser), rule R-1.

## 5. Implementation record

Server (Trust & Risk, D-2): `list-policies.ts` and `responses.ts` add `parameters`; `contracts/api/openapi.yaml` (`PolicyListResponse`) and the generated artefacts; the domain integration test (`policy-queries.integration.test.ts`) and the API integration test (`risk-routes.integration.test.ts`) assert it, both run locally against PostgreSQL 16.

Client: `src/lib/policies/` (calls, refusals, values, scope, window, reads), `src/components/policies/` (list screen, policy screen, version form, decision lookup, outcome), the pages `src/app/manage/policies/page.tsx` and `src/app/manage/policies/[policyName]/page.tsx`, `PoliciesOnly`, the keys and navigation entry, the four forwarded operations, the browser stub and spec.

Local evidence: `apps/management` typecheck and lint clean, unit 278/278, `next build`, browser suite 55/55 (9 new); `apps/api` unit 1,398/1,398 and contract 7/7; Trust & Risk query unit 49/49; the two integration files above; `contracts:validate`; `tests/architecture`; `node --test scripts/*.test.mjs`.

**Break by hand (each run, then reverted):**

| Rule broken | How | Failing test |
| --- | --- | --- |
| A refusal names its fields | `fieldsOf` returns nothing | `refusals.test.ts` "a request refusal names the create fields ..."; `policies-api.test.ts` "a refused body keeps its key ..." |
| Fail closed on an unknown kind | the kind check removed from `authorableParameters` | `use-policies.test.ts` "fails closed ..." |
| No form while offline | the `actionsAllowed` condition removed from the policy screen | browser "offline: no form is offered ..." |

## 6. Review

Independent STANDARD review (separate reviewer, server change read at depth): no blockers; the server change was found sound. Findings and what was done:

| # | Severity | Finding | Done |
|---|---|---|---|
| 1 | major | The form accepted a back-dated start and an end equal to the start, against "no back-dating" | Fixed: `windowOf` refuses both, shown at the field; unit and browser tests |
| 2 | minor | "Approved by a second person" is untrue under OD-0010-1 (sole admin in Development) | Fixed: copy names the Development exception |
| 3 | minor | `not_declared` and `version_not_found` copy claimed a re-read that never happens | Fixed: copy no longer claims it |
| 4 | minor | A declared policy with an unknown parameter kind was labelled "not declared" | Fixed: `notAuthorableReason` distinguishes the two |
| 5 | minor | A failed or pending markets read said the person lacked the permission | Fixed: reading / failed / not permitted are told apart; Refresh retries a failed read |
| 6 | minor | A body-level request refusal pointed at field marks that do not exist | Fixed: copy says "any field it named" |
| 7 | minor | Window and country/state inputs were not linked to their errors | Fixed: `aria-invalid` and `aria-describedby`; browser test checks the description |
| 8 | minor | Review not recorded; tier departure from the requirement not stated | Fixed: this section and the tier note above |
| 9 | nit | Scope-reason test name overclaimed | Renamed |
| 10 | nit | No test that two identical drafts get distinct keys | Added |
| 11 | nit | Client refuses an empty text value the domain accepts | Kept (stricter, safe); recorded in D-4 |
| 12 | nit | A server scope mark stayed after the scope was changed | Fixed: changing the scope clears it |

Evidence after the fixes: management unit 280/280, browser 56/56 (fresh build), type check and lint clean.
