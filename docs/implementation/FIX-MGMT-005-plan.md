# FIX-MGMT-005 - Plan and Implementation Record (Policy validate, approve, activate, retire)

**Requirement:** `docs/requirements/wave-8/FIX-MGMT-005.md` (Wave 8, sequence 10 of 30, P0; owner platform; client Management; dependencies FIX-MGMT-004, FIX-RISK-005, FIX-RISK-014 and ADR-0010, all DONE).
**Branch:** `claude/project-thread-rlnlux` (batch 1, lane 2: Management). Pull request #562.
**Review tier:** HIGH (staff authority: three power actions and the two-person rule; the lane brief and the requirement's Definition of Done agree), with a security read of the same diff.
**Decision rule:** every decision is the recommended option (the owner's standing rule, restated on 2026-12-01). No founder, legal or commercial value is set.
**Binding:** rule R-1 (stubs only); OD-W8-21 A (simulation is `previewPolicy`; the PE-19 rule shown and enforced by the server; a sole administrator's self-approval in Development needs a recorded reason, OD-0010-1); OD-W8-22 A (no rollback control: FIX-MGMT-014); OD-W8-24 A (approve, activate and retire are staff power actions); OD-W8-26 A (closed report names, axe, Chromium only).
**Server and contract:** none. The five routes exist (FIX-RISK-005, FIX-RISK-014); no route, operation, permission, table, event, migration or configuration key changes.

## 1. Facts verified in the code

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | Validate takes `{expected_version}`; approve and retire `{expected_version, reason}`; activate `{expected_version, reason, effective_from?, effective_to?}`, whose absent window keeps the stored one (start defaults to the stored start, else now) | `contracts/api/openapi.yaml` (`PolicyVersionValidateRequest`, `PolicyVersionReasonRequest`, `PolicyVersionActivateRequest`) | D-2, D-5 |
| F2 | The reason is 1 to 1,000 characters with no control character (`RISK_TRANSITION_REASON_REQUIRED` `missing`, `too-long`, `control-character`) | `risk-errors.ts` | D-4: a one-line field held to the same bounds |
| F3 | PE-12: `DRAFT -> VALIDATED -> APPROVED -> ACTIVE -> RETIRED`; a never-active version may be abandoned (`retirePolicyVersion` answers `operation: abandon`) | ADR-0010; `RetiredPolicyVersionResponse` | D-3 |
| F4 | Permissions `policy-version.validate`, `.approve`, `.activate`, `.retire` (retire covers abandon) and `policy.preview` | `domains/trust-risk/src/application/commands/permissions.ts` | D-3: each step is offered only to its holder |
| F5 | Approve, activate and retire are staff power actions (`AUTH_RECENT_SIGN_IN_REQUIRED`); validate is not | `apps/api/src/staff-routes.test.ts`; the routes' codes | D-4 |
| F6 | PE-19 with OD-0010-1: `POLICY_APPROVAL_SEPARATION_REQUIRED`, `details.reason` `self-approval-environment` (Staging, Production) or `self-approval-not-sole-holder` (Development) | `risk-errors.ts` | D-6: the screen states the rule and shows the server's reason |
| F7 | Activation closes the open-ended ACTIVE predecessor at the same exact scope at the new start (its end set, its state kept); a bounded or later-starting one is `POLICY_SCOPE_CONFLICT` | `effective-window.ts` `predecessorClose` | D-5: "Replaces" names it |
| F8 | Activation refuses a back-dated start (`POLICY_EFFECTIVE_WINDOW_INVALID` `back-dated`) | ADR-0010 PE-16 | D-5: stated before confirmation, confirmation off |
| F9 | No version is ever un-retired; with none applicable the policy is `POLICY_UNRESOLVED` and fails closed; otherwise the most specific applicable version wins (PE-4, PE-5) | ADR-0010 | D-5: what retiring stops |
| F10 | `previewPolicy` evaluates the version in force only, records nothing and takes no `Idempotency-Key`; its context is checked against the policy-context schema (`POLICY_CONTEXT_INVALID` `details.violation`) | FIX-RISK-014; `risk-errors.ts`; gap G-RISK-014-1 | D-7 |
| F11 | The list item carries `version` (the expected version) and no actor; no route says who authored a version | `PolicyVersionSummaryResponse` | the screen cannot pre-judge PE-19; the server decides |

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | Where | On `/manage/policies/{policyName}` (FIX-MGMT-004), a "Move a version on" section: each version that can still move, with the steps this person may take on it; then "Simulate a request" for a holder of `policy.preview`. Both are rendered only while actions are allowed (online); while the list is stale or being read, every step and "Simulate" are switched off | A screen per version |
| D-2 | Calls | `src/lib/policies/lifecycle-api.ts`: the four steps over the shared command layer at the version read, one key per submission (reused on a retry of the same body, so a step-up resend is the same request); the preview with no key | |
| D-3 | Steps offered | PE-12 by state (`stepsFor`), filtered by the step's permission (`STEP_PERMISSION`); RETIRED offers nothing | Showing every step and letting the server refuse |
| D-4 | Reason and power | Approve, activate, retire and abandon take a reason (one line, 1 to 1,000 characters, no control character); the shared command offers the sign-in in place on `AUTH_RECENT_SIGN_IN_REQUIRED` and keeps the reason | |
| D-5 | Statements | Validate: content fixed, not approved or in force. Approve: scope, reason, the PE-19 rule with the Development exception. Activate: scope, start (stored or "the moment you confirm"), end, the open-ended version at the same scope starting no later that it replaces (its end set to the start), any other overlapping active version there named as a conflict the server will refuse (`supersededBy`, as `predecessorClose`), and that a more specific active version still wins; a stored start in the past or an end not after the start is stated and confirmation is off (F8). Retire: by the version's period (`periodOf`): in force, what stops applying, the PE-5 fallback and fail-closed outcome; ended, nothing in force changes; not begun, it never applies; no return in any case. Abandon: never in force, nothing in force changes. Activation sends no window: the stored one is used (F1) | An activation window override (left to the server's stored window; a different period is a new version) |
| D-6 | Refusals | `refusals.ts` maps the eleven new codes; `because` is plain words from the closed `details` values only (separation reason, values reason, window reason, conflict rule and well-formed `v<n>` labels, reason problem, context violation, transition operation); a stale step (`POLICY_VERSION_TRANSITION_INVALID`, `POLICY_VERSION_IMMUTABLE`, `VERSION_CONFLICT`) reads the versions again; deny by default | Server prose |
| D-7 | Simulation | `previewPolicy` with a subject type and identifier, the subject path as its levels (every ancestor of the deepest level, PE-3), an optional trade (its own dimension, PE-1) and the context as a JSON object, the field at fault marked; a second-factor refusal replaces the screen as every command does; the answer shows the version, the outcome and the reason codes, and says nothing was recorded. The screen says it evaluates the version in force only (G-RISK-014-1) | Hiding simulation until a draft can be evaluated |
| D-8 | Analytics (OD-W8-26 A) | `policy_version_changed` with the closed action names `validate_policy_version`, `approve_policy_version`, `activate_policy_version`, `retire_policy_version`, `abandon_policy_version`; `policy_action` on failure; never a name, id, value or reason | |
| D-9 | Tests | Unit: steps, permissions, supersession, back-dating, reason bounds; calls (paths, bodies, keys, the step-up resend); refusals (codes tied to all ten routes' contract lists, closed details); the preview request. Browser: `e2e/policies-stub.ts` gains the lifecycle and preview routes with the domain's rules; `e2e/specs/policy-lifecycle.spec.ts` (7 tests) | |

## 3. Acceptance criteria to tests

| Criterion | Tests |
| --- | --- |
| AC-1 An author's own approval is refused outside Development and the screen shows why | browser "two staff members run a version from draft to active ... the author may not approve" (the refusal and its reason); "in Development the sole administrator may approve ..."; `refusals.test.ts` "a lifecycle refusal explains itself ..." |
| AC-2 Each power action needs a sign-in within 15 minutes and the screen offers it | browser "each power action without a recent sign-in opens the sign-in in place, keeps the reason, and sends the same request after"; `lifecycle-api.test.ts` "a step refused for a fresh sign-in is sent again with the same key and body" |
| AC-3 The full lifecycle of a fixture version by two staff members against the stub | browser "two staff members run a version from draft to active and retire its predecessor" (create, validate, refused self-approval, a second person's approval, activation replacing v1, retirement of v1; the bodies and keys asserted) |
| What each step changes | the same test (activation scope, start, "Replaces"; retirement "fails closed"); "a stored start in the past is stated before activation ..." |
| Online-only; gates | browser "offline: no step or simulation is offered"; "a person without the lifecycle permissions sees no step and no simulation" |
| Simulation | browser "simulates the version in force, recording nothing ..."; `preview-panel.test.ts` |

## 4. Open decisions and gaps

- **G-MGMT-005-1** (lead): the simulation's context is typed as JSON, because no route serves a policy's context schema (only its parameter kinds, FIX-MGMT-004 D-2). The server checks it against the schema and names the violation; nothing is recorded. Closing it: an additive context-schema field on `listPolicies` and fields generated from it (as FIX-MGMT-004 did for values). Recommended for a later row.
- Carried: G-RISK-014-1 (the preview cannot evaluate a draft; the screen says so); OD-W8-22 A (rollback is a new version; FIX-MGMT-014); G-MGMT-001-3 (one browser); rule R-1.
- The browser test's second person is the stub's `actor`, switched with a fresh sign-in: the stub cannot tell two sessions apart. The real PE-19 rule is proven server-side by FIX-RISK-005 (`policy-commands.integration.test.ts`).

## 5. Implementation record

Client only: `src/lib/policies/lifecycle.ts` (steps, permissions, supersession, back-dating, reason bounds), `lifecycle-api.ts` (the five calls), `refusals.ts` (eleven codes, `because`, `policyRefusalCopy`); `src/components/policies/lifecycle-forms.tsx` (the five confirmed steps), `preview-panel.tsx` (the simulation), `policy-screen.tsx` (the section, gated by permission and by actions allowed), `outcome-view.tsx` (the refusal's reason); `src/lib/access.ts` (`POLICY_PREVIEW_PERMISSION`); `src/lib/server/forwarded-operations.ts` (the five operations); the source scan.

Local evidence: `apps/management` typecheck and lint clean, unit 298/298, `next build`, browser `policy-lifecycle.spec.ts` 7/7 and `policies.spec.ts` 10/10.

**Break by hand (each run, then reverted):**

| Rule broken | How | Failing test |
| --- | --- | --- |
| PE-12 steps only | `activate` offered from VALIDATED | `lifecycle.test.ts` "offers exactly the PE-12 steps ..." |
| Each step only for its permission holder | the permission filter removed | browser "a person without the lifecycle permissions sees no step ..." |
| No confirmation of a back-dated activation | `blockedBy` dropped from `valid` | browser "a stored start in the past is stated before activation ..." |
| PE-3 complete subject path | the ancestor check removed from `previewOf` | `preview-panel.test.ts` "refuses a path with a missing ancestor" |

## 6. Review

Independent HIGH review with a security read (separate reviewer, read only, unit suite run): no blockers. Findings and what was done:

| # | Severity | Finding | Done |
| --- | --- | --- | --- |
| M1 | major | "Replaces" named every active version at the scope, including one already closed or bounded, which activation does not touch | Fixed: `supersededBy` follows `predecessorClose` (replaced vs conflicts); unit cases for a closed, a bounded, a later-starting and two open-ended predecessors |
| M2 | major | The retire statement claimed a change in force for a version whose period had ended (and the AC-3 test asserted it) | Fixed: the statement follows `periodOf` (ended, not begun, in force); AC-3 asserts "already applies nowhere", the step-up test asserts "fails closed" for an in-force version |
| 1 | minor | Detail values looked up through the prototype (`constructor`) | Fixed: own keys only; unit test with inherited names |
| 2 | minor | The simulation stayed usable while the list was stale | Fixed: "Simulate" is held with the steps; the stale notice says so |
| 3 | minor | The simulation ignored a second-factor refusal | Fixed: it replaces the screen as every command does |
| 4 | minor | No trade level in the simulation | Fixed: optional trade, its own dimension |
| 5 | minor | Only the context box was marked invalid | Fixed: the field at fault is marked |
| 6 | minor | The step-up browser test drives retire only | Renamed to say so; approve's same-key resend is in `lifecycle-api.test.ts`; the shared command's step-up is proven by FIX-MGMT-002 and 003 for every power action |
| 7 | minor | "Decisions use these values for this scope" overstated PE-5 | Fixed: "except where a more specific active version applies" |
| 8 | minor | Test-values copy said approval only | Fixed: approval and activation |
| 9 | minor | A stored end not after the start was not caught before sending | Fixed: stated, confirmation off; unit test |
| 10 | minor | The stub simplifies preview resolution and some refusal variants | Kept: the specs do not depend on them; the server's rules are proven by FIX-RISK-005 and FIX-RISK-014 |
| 11 | minor | DONE, ledger and reconcile missing | Done in this pull request |
| nits | nit | Abandon/retire done text ignored `operation`; outcome fallback; UTF-16 count | The first two fixed; the client's reason bound is only stricter (kept) |
