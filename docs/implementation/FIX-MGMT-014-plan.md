# FIX-MGMT-014 - Plan and Implementation Record (Rollback and confirmation UX)

**Requirement:** `docs/requirements/wave-8/FIX-MGMT-014.md` (Wave 8, sequence 23 of 30, P1; owner platform; client Management; dependencies FIX-MGMT-002, FIX-MGMT-003, FIX-MGMT-005 and FIX-MGMT-012, all DONE).
**Branch:** `claude/project-thread-rlnlux` (batch 1, lane 2: Management).
**Review tier:** HIGH, as the requirement's Definition of Done asks (staff authority: which actions are power actions, and what a confirmation tells a staff member), with `/security-review` of the same diff.
**Decision rule:** every decision is the recommended option (the owner's standing rule, restated on 2026-12-01). No founder, legal or commercial value is set.
**Binding:** rule R-1 (stubs only); OD-W8-22 A (rollback is a new governed change that restores earlier values; no history edited, no command added); OD-W8-24 A (the staff power actions); OD-W8-26 A (closed report names, axe, Chromium only).
**Server and contract:** none. One test pin is added beside the API's staff-route pin (`apps/api/src/pins/power-actions.txt`, the power actions by name) so the client's copy of the list cannot drift.

## 1. Facts verified in the code

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | Every Management mutation already goes through one component, `Command` over `ActionPanel`: fields, "Review and confirm", a statement, "Confirm", locked fields while confirming, switched off offline or stale | `src/components/common/command.tsx`, `action-panel.tsx`; no other control sends a mutation (the preview and the decision lookup are reads) | D-1 builds on it rather than adding a second component |
| F2 | The power-action sentence is copied in four places (trades, users, lifecycle, audit) and each form decides by hand whether to show it; the reason is quoted by each statement in its own words | `trade-forms.tsx`, `users/forms.tsx`, `lifecycle-forms.tsx`, `audit-screen.tsx` | D-1, D-2: one place for both |
| F3 | The server's power actions are the list in `apps/api/src/staff-routes.test.ts` (`POWER_ACTIONS`), held equal to the routes that declare `recentAuthentication`; the contract does not mark them | `staff-routes.test.ts`; `contracts/api/openapi.yaml` | D-2: a pinned copy |
| F4 | A power action without a recent sign-in is refused `AUTH_RECENT_SIGN_IN_REQUIRED`; the shared command then opens the sign-in in place and resends the same request (the same key) | `command.tsx`, the step-up specs | D-3: no pre-check |
| F5 | The geography commands, `createTrade`, `createSkill` and `createPolicyVersion` take no reason (G-MGMT-002-1, G-MGMT-003-1, G-MGMT-004-1); "API contracts: none new" | contract; requirement | D-4 |
| F6 | A version's values and full scope path are readable (`getPolicyVersion`); `createPolicyVersion` takes scope, values and window | contract | D-5 |
| F7 | No read returns an earlier coverage list: `updateServiceRegionCoverage` answers the new list, and its audit row's summaries hold counts only | `geography-commands.ts` `regionSummary` | D-6 |
| F8 | Roles are revoked (`revokeRole`, or a staff proposal) and the assignment stays as history | `users/forms.tsx` | D-7 |

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | The shared confirmation | `Command` takes two more required props, `operation` (the contract operation it sends) and `reason` (the reason it records, or `null` when the command records none), so a control that skips them does not compile. `ActionPanel` shows, under every statement, one block (`<id>-facts`): the reason recorded or that none is, the sign-in rule when the operation is a power action, and that the change is a new entry in the audit history, never an edit of one | A second component beside `Command`; leaving each form to word these lines |
| D-2 | Which actions are power actions | `src/lib/commands/power-actions.ts` holds the Management operations that are power actions. A unit test holds it equal to the server's list (pinned as `apps/api/src/pins/power-actions.txt` by `staff-routes.test.ts`) restricted to the operations this app forwards, so the client shows the server's rule and never its own | Reading the rule from the contract (not marked there); a hand list with no pin |
| D-3 | The recent sign-in | Stated in the block; enforced by the server on the command, and the shared command's step-up (F4) is unchanged. `confirmRecentSignIn` stays unused here | A check before the confirmation opens: a second call whose answer can age before "Confirm", and it would change the four step-up journeys already proven |
| D-4 | Commands that record no reason | The block says so plainly ("This change records no reason: the command takes none. The audit history records who made it, when and what it changed"). No discarded reason field. G-MGMT-002-1, G-MGMT-003-1 and G-MGMT-004-1 stay open with this as their placeholder; closing them is a contract row per owning domain | A reason field that is sent nowhere |
| D-5 | Policy rollback (OD-W8-22 A) | On a version's values, for the holder of `policy-version.create` when the policy is authorable: "Start a new draft from <version>". It fills the draft form with that version's values and scope (the deepest node of the stored path) and names the source; the window is not copied (it was that version's own). The person reviews and confirms as for any draft, which then goes through validation, approval by another administrator and activation. The source version is not touched. A value a field cannot hold (a parameter no longer declared, a text with a line break, a list with an empty item) is left empty and named; a market or region not in the list is left to choose | A reactivate command (OD-W8-22 B, out of scope); copying the window |
| D-6 | Coverage rollback (OD-W8-22 A) | After a replace, the screen keeps the list it replaced (in memory, as drafts are) and offers "Put back the list from before your change", which fills the replace field with it; sending it is an ordinary replace with its own coverage version and audit row. No earlier list is offered after a reload, because no read returns one (F7, gap G-MGMT-014-1) | A coverage history read (a contract change, not in this row) |
| D-7 | Role rollback | Revoke, as built by FIX-MGMT-012 (a staff role through a second person); the block says the assignment stays as history | |
| D-8 | Analytics (OD-W8-26 A) | No new report name: filling a form from a version or putting a list back is not an action and is not reported; the commands it leads to report as before (`create_policy_version`, `replace_coverage`) | A report per fill |
| D-9 | Accessibility | The source notice is a labelled region and takes focus once after a fill; a button that removes itself hands focus to the field it filled (put back) or the first field (start from empty); the facts block is plain text inside the statement, read with it | |

None of D-1 to D-9 is a Constitution section 31 trigger (no ADR): a client of existing routes.

## 3. Acceptance criteria to tests

| AC | Test |
| --- | --- |
| Every high-impact control uses the shared confirmation | `operation` and `reason` are required props (type check); `power-actions.test.ts` (the client list equals the pinned server list for forwarded operations); `action-panel.test.tsx` (the block: reason, none, power); the browser specs assert the block on a power action, a reasonless command and a reasoned one |
| A rollback always produces a new governed change with its own audit row | `policies.spec.ts` (start from v1: the form is filled, the request is a `createPolicyVersion` of a new draft, v1 unchanged); `markets.spec.ts` (put back the earlier list: a second `updateServiceRegionCoverage` with the earlier codes); `seed.test.ts` (the value and scope mapping, each value a field cannot hold named) |

## 4. Open decisions and gaps

- **G-MGMT-014-1** (lead): no read returns an earlier ZIP coverage list (the coverage audit row keeps counts). Placeholder: the list replaced in this visit is offered back; after a reload, an earlier list is typed. Closing it is a Home Intelligence read.
- Carried, unchanged: G-MGMT-002-1, G-MGMT-003-1, G-MGMT-004-1 (D-4), G-MGMT-001-3 (one browser), rule R-1.

## 5. Implementation record

- **Shared confirmation.** `src/components/common/action-panel.tsx` (`ConfirmationFacts`, `POWER_TEXT`), `command.tsx` (`operation`, `reason` required); `src/lib/commands/power-actions.ts`. Every call site names its operation and reason: `geography-forms.tsx` (six, no reason), `trade-forms.tsx` (create: none; retire: the reason code), `version-form.tsx` (none), `lifecycle-forms.tsx` (validate: none; the rest: the reason), `users/forms.tsx` (the reason), `audit-screen.tsx` (the reason). The four copies of the power sentence are gone.
- **Pin.** `apps/api/src/pins/power-actions.txt`, checked by `apps/api/src/staff-routes.test.ts`; `power-actions.test.ts` holds the client list equal to it for the forwarded operations.
- **Policy rollback.** `src/lib/policies/seed.ts` (`fieldOf`, `scopeFieldsOf`, `seedFromVersion`); `version-form.tsx` (`seedVersionDraft`, the source notice, "Start from empty instead", the statement's source line); `policy-screen.tsx` (the button on a version's values, the form remounted by key).
- **Coverage rollback.** `geography-forms.tsx` `CoverageForm`: the replaced list kept as a draft and offered back.
- **Tests.** Unit: `action-panel.test.tsx` (3), `power-actions.test.ts` (1), `seed.test.ts` (6); management unit 345/345. Browser: `policies.spec.ts` (the rollback journey with axe), `markets.spec.ts` (put back; the facts of a reasonless command), `policy-lifecycle.spec.ts` (the facts of a power action with a reason); 79/79. API `staff-routes.test.ts` 883/883 with the pin.
- **Broken by hand.** A power action removed from the client list: `power-actions.test.ts` fails. A line break allowed in a copied text: `seed.test.ts` fails (2). The power line dropped from the facts: `action-panel.test.tsx` fails.

## 6. Review

`/security-review` of the diff: no findings (the drafts stay in the in-memory draft store; nothing new reaches browser storage, logs or reports; React text only).

Independent review (briefed at STANDARD before the tier was corrected to HIGH; it checked every `operation` against what each form sends, every `reason`, the pin, the draft keys and the seeding's fidelity). No blocker. Findings and their disposition:

| # | Finding | Disposition |
| --- | --- | --- |
| M1 | The plan set STANDARD; the requirement asks HIGH | Fixed: tier HIGH; the review covered the staff-authority questions |
| m1 | "Start a new draft" could be pressed while a create was in flight, and the old form's answer then cleared the new drafts | Fixed: offered only while the screen is neither stale nor reading; a form answered after it was replaced clears nothing |
| m2 | The notice took focus again on every remount (offline and back) | Fixed: focus once, cleared after |
| m3 | "Put back" and "Start from empty instead" removed themselves and dropped focus | Fixed: focus to the ZIP field and to the scope field |
| m4 | A replayed answer could set the "earlier" list to the new list | Fixed: not set when the replay found the form already showing the new list |
| m5 | The start button sat in the values list as a second "Approved" value | Fixed: a paragraph after the list |
| m6 | No test that a reasoned non-power action leaves out the power line, or that validate does | Fixed: `access.spec.ts` (decline), `policy-lifecycle.spec.ts` (validate) |
| m7 | `ManagementOperation` accepted operations this app does not forward | Fixed: the forwarded list's type |
| m8 | A fill replaces a draft typed part-way, without warning | Accepted: the fill is an explicit choice on a named version, and the notice says what was filled; the form keeps no hidden state |
| n1 | The reason is quoted in the statement and again in the facts | Accepted: the facts block is the same on every screen; the statement's own wording is kept so no screen's meaning changes |
| n2 | The "not offered" scope wording while the markets are reading | Fixed: the wording names both cases |
| n3 | Plan text (D-9, the test name, sections 5 and 6) | Fixed |

After the fixes: management unit 345/345, browser 79/79.
