# FIX-MGMT-007 - Plan (AI/model rollout management)

**Requirement:** `docs/requirements/wave-9/FIX-MGMT-007.md` (Wave 9, sequence 14, P1; owner platform; client Management).
**State of this plan:** written before build on 2026-12-02, on `main` at `3a43e44a` with FIX-MGMT-006 (pull request #636) underneath, whose shared pieces this screen follows.
**Review tier:** HIGH (the requirement: AI behaviour for customers).
**Decision rule:** recommended options adopted (owner's standing rule). No founder, legal or commercial value is set. OD-W9-17 is as decided in founder round 27.
**Delivery in two parts.** Part 1 (this plan): the screen over the eight FIX-DIAG-011 routes, client only. Part 2: the evaluation and cost evidence, which waits for FIX-INT-004 (READY, not built) and a read of the AI worker's cost record (no route exists). **The requirement goes IN PROGRESS with Part 1 and is DONE only with Part 2.** Part 2 is recorded in sections 7 to 9 (built 2026-12-02 over the two reads the decision on G-MGMT-007-1 added: FIX-INT-006 and FIX-DIAG-012).

## 1. What exists on `main` (verified)

- Eight staff routes (FIX-DIAG-011): `listAiVersions`, `registerModelVersion`, `registerPromptVersion`, `registerRuleVersion`, `listAiRollouts`, `proposeAiRollout`, `approveAiRollout`, `declineAiRollout`. Keys `ai-rollout.read`, `ai-version.register`, `ai-rollout.propose`, `ai-rollout.decide`, all `platform_admin` only (migration 0132).
- One version set (model, prompt, rule) is live per environment. The server answers its own environment only; there is no cross-environment read.
- The server refuses, at proposal and again at approval: a provider change (`DIAGNOSIS_AI_PROVIDER_CHANGE_NOT_A_ROLLOUT`, ADR-0016), no change, and **every model version switch** (`DIAGNOSIS_AI_MODEL_SWITCH_OWNER_APPROVAL_REQUIRED`): the owner's approval has no mechanism yet (OD-DIAG-011-01, decided in founder round 34: the approver cites the owner's recorded decision; not built, hand-off H-2 of the FIX-DIAG-011 plan). With no active set, every proposal is a model switch, so the first set of an environment cannot be proposed here.
- What can be proposed today: a prompt change, a rule change, or both, with the model unchanged; and a rollback to an earlier superseded rollout. A second staff member approves, never the proposer.
- A proposal names the active rollout the proposer read (`expected_active_rollout_id`); a decision names the proposal's version (`expected_version`).
- Register, propose and approve are staff power actions (the server pin); decline is not.
- `getModelEvaluation` exists (FIX-INT-002) but no evaluation can be recorded or computed (FIX-INT-004), and every count is withheld until the minimum group size is named (OD-W9-15).

## 2. Decisions

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | Route and gate | `/manage/ai`, navigation "AI versions", gate `ai-rollout.read`. Each form is shown only to a holder of its own key; every route authorises again | A tab on the flags screen (outline A-6 keeps them apart) |
| D-2 | Calls | The eight routes through the shared command layer (`src/lib/ai/ai-api.ts`). The screen reads the rollouts and the registered versions together; either failing fails the read | A new backend route |
| D-3 | Environments | The screen shows the environment the server names and says the others are not visible from here. AC-1's "per environment" is met per deployment: each environment's Management shows its own | Inventing a cross-environment read |
| D-4 | Version names | A version is shown by what the server holds: provider, model key and label; prompt or rule key, number and the first 12 characters of the checksum. An id not among the 100 newest registered is shown as its short id and said to be so. Content is never shown: the server holds none | Showing prompt text |
| D-5 | Proposing a rollout | The prompt and the rule are chosen from the registered versions; the model is shown, not chosen: it is the active one. With no active set the form is not offered and the screen says why. The statement before "Confirm" names what changes and what stays, the evidence reference and the second-person rule | Offering a model picker the server always refuses |
| D-6 | Model switch | Not offered. The screen says a model change needs the owner's approval, which cannot be recorded yet (OD-DIAG-011-01), and that the provider is not changed here (ADR-0016). The refusal codes are still mapped, because the server is the authority | A disabled control |
| D-7 | Evidence reference | A required field, the server's pattern (a document or ticket id, no spaces), said to be recorded and not checked. No evaluation figures are shown (Part 2; gap G-MGMT-007-1) | Free text; showing withheld zeros |
| D-8 | Rollback | A new proposal naming an earlier superseded rollout among those read (the 50 newest). The statement shows the set it returns to against the active set. A target whose model differs from the active one is not offered (the server refuses the switch) | Editing history |
| D-9 | Decision | Approve (never offered to the proposer) or decline (the proposer's decline reads "Withdraw"), with a reason, at the version read. A proposal made against a set that is no longer active cannot be approved: the screen says so and offers only the decline | |
| D-10 | Registering a version | Three forms. Prompt and rule: key, number, SHA-256 checksum, reason. Model: model key and label, with the provider fixed to the active model's and shown, never typed; with no active set the model form is not offered. A registration changes nothing that runs | A provider field (AC-3) |
| D-11 | Refusals | Every `DIAGNOSIS_AI_*` code of the eight routes mapped to closed copy (`src/lib/ai/refusals.ts`), held to the contract by a test. No server prose reaches the screen | |
| D-12 | Switch-off | No control names `DIAGNOSIS_AI_PROVIDER`. The screen says the switch-off is configuration and is not controlled here (AC-3), and a browser test asserts no control for the provider or the switch-off exists | |
| D-13 | Safety statement | A fixed notice: a rollout never removes human review or the deterministic safety rules (Constitution section 11 rules 4 and 8) | |
| D-14 | Analytics | `ai_opened`, `ai_load_failed`, `ai_rollout_changed` (section 15's started and rolled back, as closed action names; "expanded" has no meaning with one set per environment), `ai_rollout_action`; README catalogue rows (FIX-MGMT-015) | Per-version analytics |
| D-15 | Real data | Rule R-1 holds until FIX-SEC-005's live proof: the screen is proven on stubs and carries the not-for-real-data notice | |

## 3. Acceptance criteria and tests

| AC | Proof |
| --- | --- |
| AC-1 live versions as the server reports them | Browser: the active set and its environment; an unresolved id; no active set |
| AC-2 a rollout and a rollback complete in the browser tests with the approval OD-W9-17 decides | Browser, on a stateful stub that applies the server's rules: propose a prompt change, a second person approves, the active set moves; propose a rollback, approve, it returns; the proposer is not offered approve and the server's refusal is shown if forced |
| AC-3 no control changes the provider or the switch-off | Browser: no provider input, no model picker, no switch-off control; unit: the model registration body takes the provider from the active set |
| AC-4 accessibility | The axe baseline covers the screen in its ready, empty and failed states |

Unit tests: the version labels, the change statement, the proposal and registration checks, the rollback targets, who may decide, and the refusal table against the contract.

**Broken by hand (each must fail its named test):** B1 approve offered to the proposer; B2 the model made choosable; B3 a proposal sent without the active rollout read; B4 a stale proposal still offered for approval; B5 a refusal code unmapped; B6 the provider typed in the model form.

## 4. Gaps registered

- **G-MGMT-007-1** evaluation and cost evidence are not shown: FIX-INT-004 is not built, no read of the AI worker's cost record exists, and counts are withheld until OD-W9-15 names N. The screen says so. Closing it is Part 2.
- **G-MGMT-007-2** the first version set of an environment, and any model switch, cannot be proposed from the screen: the server refuses both until the owner's approval mechanism decided in founder round 34 (OD-DIAG-011-01 A) is built. The screen says so. Closing it: the server change, then a model choice and the owner decision reference on the proposal form.

## 5. Implementation record (Part 1)

Built on 2026-12-02 as planned; client only, no contract, migration or server change.

Client (`apps/management`): `src/lib/ai/versions.ts`, `ai-api.ts`, `refusals.ts` (each with tests); `src/components/ai/ai-forms.tsx` (propose a change, propose a rollback, approve and decline, the three registrations), `ai-screen.tsx`; `src/app/manage/ai/page.tsx`; `src/lib/access.ts` (`AI_ROLLOUT_READ_PERMISSION`, the navigation entry), `require-permission.tsx` (`AiOnly`), the home link; `forwarded-operations.ts` (eight operations); `power-actions.ts` (five); the source scan; the README (screen section, four catalogue rows, seven action names); `e2e/ai-stub.ts`, `e2e/specs/ai.spec.ts`, `baseline.spec.ts`.

**Deviations from the plan.**

- D-8a: a rollback target must also differ from the active set in its prompt or rule (the server answers `DIAGNOSIS_AI_ROLLOUT_NO_CHANGE` otherwise), so a rollout identical to what runs is not offered.
- D-10a: with an active set whose model is not among the 100 newest registered, the model form is not offered either (the provider is then unknown and is never typed). The screen says so.
- D-14a: the "started" and "rolled back" events of section 15 are one report name, `ai_rollout_changed`, with the action as its state (`propose_ai_rollout:ok`, `propose_ai_rollback:ok`, `approve_ai_rollout:ok`), as the flag screen does.

**Acceptance criteria.**

| AC | Proof |
| --- | --- |
| AC-1 | `ai.spec.ts` "shows the version set the server reports ...", "with no version set ...", "an id that is not among the registered versions read ..." |
| AC-2 | `ai.spec.ts` "a prompt change is proposed by one administrator, approved by another, and rolled back as a new rollout", "the proposer may withdraw; the server's second-person refusal is shown if an approval is forced", "a set that moved since it was read ..." |
| AC-3 | `ai.spec.ts` first test: the closed list of every control on the screen, no label or button naming a provider or a switch-off; `ai-api.test.ts` "a registration sends the checksum ... the model's provider is the one passed from the active set"; `versions.test.ts` "the proposed set always carries the model that runs" |
| AC-4 | axe in `ai.spec.ts` (ready, the confirmation, a waiting proposal, the moved proposal, no version set) and in `baseline.spec.ts` (ready, failed read, refused page, offline) |

**Break by hand (each run, then reverted):**

| # | Broken | Failed |
| --- | --- | --- |
| B1 | `decisionsFor` lets the proposer approve | `versions.test.ts` "the proposer may withdraw and never approve ..." |
| B2 | a model picker added to the proposal form | `ai.spec.ts` "shows the version set ... no provider, model or switch-off control exists" |
| B3 | `expected_active_rollout_id` not sent | `ai-api.test.ts` "a proposal always names the active rollout read ..." |
| B4 | `stillCurrent` always true | `versions.test.ts` "a proposal made against a set that is no longer active cannot be approved" |
| B5 | `DIAGNOSIS_AI_ROLLBACK_TARGET_INVALID` unmapped | `refusals.test.ts` "maps every Diagnosis code the eight routes declare ..." |
| B6 | a provider input added to the model form | `ai.spec.ts` "shows the version set ... no provider, model or switch-off control exists" |

Local evidence after the review fixes: Management typecheck and lint clean, unit 433 (20 new), browser `ai.spec.ts` 9 and `baseline.spec.ts` 12; `shell.spec.ts` and `flags.spec.ts` passed before the fixes.

**Not done (Part 2, so the requirement stays IN PROGRESS):** the evaluation and cost evidence (G-MGMT-007-1), after FIX-INT-004 and a read of the AI worker's cost record.

## 6. Independent review (HIGH, with a security read)

One pass by an independent reviewer on the first commit. No blocker. Verified clean: the field patterns against the contract, the list reads (50 rollouts, 100 versions, newest first), the idempotency scopes, closed analytics names, no client authority, no control for the provider, the model that runs or the switch-off, and the proposer never offered an approval.

| ID | Finding | Resolution |
| --- | --- | --- |
| M-1 | With more than 100 registered versions, an active prompt or rule that is no longer listed could not be kept, so a change of the other one could not be proposed; the browser test asserted it vacuously | Fixed: what runs is always a valid choice (`rolloutProblem`); a unit case; the browser test now proposes the rule change with the active prompt unlisted |
| m-1 | A touched prompt, rule or rollback choice survived a change of the active set | Fixed: those drafts are keyed by the active rollout; the evidence reference and the reason are kept |
| m-2 | A drafted version no longer among those read left a select with no matching option | Fixed: it falls back to what runs |
| m-3 | Registration errors were one unassociated paragraph | Fixed: each field carries its own problem (`aria-invalid`, `aria-describedby`); the proposal notice is tied to both selects |
| m-4 | The reason check allowed C1 control characters the server refuses | Fixed: `\p{Cc}` |
| m-5 | The stub replayed refusals and used 409 where the server answers 422 | Fixed; what the stub does not model is listed in its header |
| m-6 | The "50 newest" notice and the rollback fallback were untested | The notice is asserted; the fallback is now reachable only within one active set (m-1) and is left untested |
| nit-1 | Decision forms nested under "Proposed versions" in the outline | Fixed: level 3 |
| nit-2, nit-3 | Unreachable defensive branches; the requirement's Definition of Done predates the 2026-11-29 owner decision | Left; the second is amended when Part 2 completes |

## 7. Part 2: the evaluation and cost evidence (plan, 2026-12-02)

**State:** written before build on `main` at `5df6ce870` (FIX-INT-006 merged, pull request #668) with FIX-DIAG-012 (pull request #671) underneath. Client only: no contract, migration or server change. Review tier HIGH. Recommended options adopted (owner's standing rule); no founder, legal or commercial value is set.

**What exists (verified).**

- `getModelEvaluationAgreement` (FIX-INT-006; `analytics.read`, `platform_admin` only; no audit row): one exact version set by its three ids, all required; `evaluations`, `review_agreement` (agreed over reviewed) and `technician_confirmed`, each a displayed value the server marks shown or withheld, and `minimum_group_size` (null on main: OD-W9-15 is not answered, so every figure is withheld). Its hand-off H-1: render a withheld value as withheld, with its reason.
- `getAiCost` (FIX-DIAG-012; `ai-rollout.read`): the sums of one calendar month in UTC of this environment (calls, unpriced calls, units, cost in whole micro-US-dollars) beside the monthly ceiling (OD-W2-12: $50, monitored, never a hard stop). No verdict in the answer. Its hand-off H-1: show the cost beside the ceiling and say the cost is a floor when an answer had no price.

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| D-16 | Which sets | The figures of the set that runs and of the proposal waiting, each read by its three ids from the rollout record, after the two governing reads; the evidence reads run together, so a slow one holds the screen for one timeout, not three | A read per row of the history (50 reads a page); a read while a choice is still being typed in the proposal form (a set that has never run has no figures) |
| D-17 | A figure | The server's answer in words: a count as its number, agreement as its two counts ("29 of 37"), a withheld figure as the words of why. Never zero, never a percentage, no difference between two figures, no colour or ranking. A figure that is missing or not well formed reads as withheld. The words reuse the analytics screens' rule (`valueText`, FIX-MGMT-011) | A percentage or a "better than" mark (arithmetic the page does not own, and the complement of a shown figure can be a small group: G-INT-006-1) |
| D-18 | The technician stage | Shown as a count labelled "a count, not agreement": that stage holds no coded finding (G-INT-004-5) | Calling it agreement |
| D-19 | A failed evidence read | Does not fail the screen and switches no command off: the place says the figures could not be read, with the support reference, and the failure is reported as `ai_evidence_unread` with a closed state (which read, and the refusal's id). An answer naming another set than the one asked for, one that is no record at all, or a cost answer that is not well formed (its bounds not the UTC month it names included), is treated the same (`malformed`, under the reference that was sent). One exception: a refusal for the second factor is the screen's refusal, so the gate's own screen is shown | Failing the whole screen (the evidence is advisory and a second domain's outage would stop a rollback); showing nothing silently |
| D-20 | Which month | The server's current month in UTC: no month is sent, and the answer's own month and bounds are shown | A month picker (no reader has asked; G-MGMT-007-4) |
| D-21 | The cost | The sums as sent beside the ceiling, in a table, with whole micro-US-dollars written as dollars exactly: at least two decimal places, never rounded ("$12.345678"). The section is a statement: it holds no control | Rounding to cents (a cost a fraction under the ceiling would read as at it) |
| D-22 | Verdicts | With an unpriced answer the cost reads "At least ..." and a sentence says it is a floor. At or over a ceiling above zero the page says the recorded cost has reached it. Both are said of the recorded figure only and are words the server's answer does not send: an accepted reading of FIX-DIAG-012 D-5, which rejected a server flag because an unpriced call could falsify it; "reached" is not falsified by an unpriced or unrecorded call, though each call's cost is rounded up by under a micro-dollar, and the provider's invoice stays the authority. Nothing says the cost is under the ceiling, and no share or remainder is worked out: an unpriced or unrecorded answer could make that false (FIX-DIAG-012 D-5, G-DIAG-012-1 and 2). Reaching the ceiling switches nothing off (OD-W2-12) | A progress bar; "under budget" |
| D-23 | Permission | Both reads are sent to every holder of the page's key (`ai-rollout.read`). The agreement read needs `analytics.read`, which `platform_admin` also holds; an account without it sees the unread notice (D-19) | Hiding the figures by a client check of `analytics.read` (the server decides; a second gate to keep in step) |

**Acceptance criteria added by Part 2 (the requirement's flow step 3).**

| AC | Proof |
| --- | --- |
| AC-5 The evaluation figures of the set that runs and of the proposal waiting are shown as the server answers them; as main composes it every figure is withheld and no number reaches the page | `ai.spec.ts` "as main composes it every evaluation figure is withheld ..."; `ai-api.test.ts` "reads the evaluation figures of the set that runs and of the proposal waiting ..."; `evidence.test.ts` "a withheld figure is the words of why ..." |
| AC-6 A figure is shown only when the server shows it, as the counts sent; nothing is worked out | `ai.spec.ts` "once a minimum is composed ..."; `evidence.test.ts` "a shown figure is the counts as sent ...", "a malformed or missing figure reads as withheld" |
| AC-7 The month's recorded AI cost is shown beside the monthly ceiling as a statement with no control; a floor and a reached ceiling are said, and "under" never is | `ai.spec.ts` "shows the month's recorded AI cost beside the monthly ceiling ..."; `cost.test.ts` (all five) |
| AC-8 An evidence read that fails leaves the versions and every command as they are, says what could not be read, and is reported | `ai.spec.ts` "evidence reads that are refused leave the versions and every command as they are ..."; `ai-api.test.ts` "an evidence read that is refused does not fail the screen ...", "an answer that names another set ...", "a cost answer that is not well formed ..." |

AC-4 (accessibility): axe runs in each of the four new browser tests and in `baseline.spec.ts`, whose ready state now holds both tables.

## 8. Implementation record (Part 2)

Built on 2026-12-02 as planned; client only.

Client (`apps/management`): `src/lib/ai/evidence.ts` (the figures in words, the unread states), `cost.ts` (the cost in words), `ai-api.ts` (`readAgreement`, `readCost`; `readAi` now answers the evidence with the view), each with tests; `src/components/ai/ai-evidence.tsx` (`AgreementView`, `CostView`), `ai-screen.tsx` (the figures under each set, the cost section, the report of an unread read; the "not shown yet" notice is replaced by what the figures are); `forwarded-operations.ts` and the source scan (two operations); the README (the screen section, one catalogue row); `e2e/ai-stub.ts` (both reads; the agreement read applies the server's rule as FIX-INT-006 D-3 has it, the number that did not agree included, and can be made to send a count with a withheld figure), `e2e/specs/ai.spec.ts` (four tests).

**Deviations from the plan.** None before review; the review's changes are in section 9.

**Break by hand (each run, then reverted):**

| # | Broken | Failed |
| --- | --- | --- |
| B7 | a withheld figure prints the number sent with it | `evidence.test.ts` "a withheld figure is the words of why, never zero and never a number ..." |
| B8 | agreement printed as a percentage | `evidence.test.ts` "a shown figure is the counts as sent ..." |
| B9 | a refused evidence read fails the read | `ai-api.test.ts` "an evidence read that is refused does not fail the screen ..." |
| B10 | an answer of another set accepted | `ai-api.test.ts` "an answer that names another set than the one asked for is not shown" |
| B11 | dollars rounded to cents | `cost.test.ts` "writes whole micro-dollars as dollars exactly, never rounded" |
| B12 | the floor not said | `cost.test.ts` "an answer with no price makes the cost a floor ..." |
| B13 | the ceiling said reached only when passed | `cost.test.ts` "says the ceiling is reached at or over it, and only then" |
| B14 | a malformed cost answer shown | `ai-api.test.ts` "a cost answer that is not well formed is not shown" |
| B15 | an answer that is no record is read (the record check and the catch both removed) | `ai-api.test.ts` "an evidence answer that is no record at all is unread and never fails or hangs the read" |
| B16 | a second-factor refusal of an evidence read swallowed | `ai-api.test.ts` "an evidence read refused for the second factor is the screen's refusal ..." |

Local evidence after the review fixes: Management typecheck and lint clean, unit 488 (55 new since Part 1's count), browser `ai.spec.ts` 13 and `baseline.spec.ts` 16. B9, B10, B14, B15 and B16 were run again on the reworked reads.

**Gaps.**

- **G-MGMT-007-1** is closed by this part: both figures are on the screen.
- **G-MGMT-007-3** (new) a candidate set has no figures before it runs: the agreement read is of sets that have run, so the page compares nothing for a new prompt or rule, and the evidence before a rollout stays what the evidence reference names. The figures serve a rollback (the set returned to has run) and the watch after a rollout. Closing it: an evaluation of a candidate on recorded cases before it runs, which no requirement holds.
- **G-MGMT-007-4** (new) only the current month's cost is shown; an earlier month is readable by the server (`month=YYYY-MM`) and is not offered.
- G-MGMT-007-2 is unchanged.

## 9. Independent review of Part 2 (HIGH, with a security read)

One pass by an independent reviewer on head `3877e8dec`. No blocker. Verified clean: no withheld or unmarked number reaches the page on any path; no percentage, difference or "under" is rendered; the dollar formatting against an exact reference over about 8.4 million values; the copy against the server (consent, the technician count, unrecorded calls, the UTC month, the exact set); the report's closed state; no client permission gate, no new query beyond the three ids, both operations on the allowlist; captions and header scopes on both tables.

| ID | Finding | Resolution |
| --- | --- | --- |
| M-1 | An evidence answer of `null` threw inside the read, which never settled: the screen stayed "reading" and every command stayed blocked | Fixed: an answer that is no record is unread, and a read that throws is unread (`readEvidence`); unit case over five such bodies (B15) |
| M-2 | The browser check that no withheld number reaches the page looked for numbers the stub never held, and the stub never sent a count with a withheld figure | Fixed: the stub holds 947, 853, 761 and 673 and, as a faulty server, sends them with the withheld figures; the page's HTML holds none |
| m-1 | The three evidence reads ran one after another and hold the commands while they run | Fixed: they run together (D-16) |
| m-2 | A second-factor refusal of an evidence read was shown as "could not be read" | Fixed: it is the screen's refusal and the gate is shown (D-19, B16) |
| m-3 | A malformed answer lost its support reference | Fixed: the reference that was sent is kept |
| m-4 | The stub did not withhold agreement when the number that did not agree is small, and omitted `denominator: null` | Fixed; a browser case (36 of 37 at a minimum of 5 is withheld) |
| m-5 | The sentence on the minimum did not say the remainder rule | Fixed: "for agreement that includes the number that did not agree" |
| m-6 | "Reached" and "At least" are words the server does not send, and "can only stay true" ignored the per-call rounding up; a ceiling of zero read as reached | Recorded as an accepted reading of FIX-DIAG-012 D-5 (D-22), the wording corrected; a ceiling of zero says nothing |
| nit-1 | The bounds were not checked as UTC or as the month named | Fixed: `Z` only, the start is the month's first instant, the end is after it |
| nit-2 | "Sections 7 to 9" named a section that did not exist | This section |
| nit-3 | An account with the page's key and without `analytics.read` reports `ai_evidence_unread` at each read; a tab left open over a month's end shows the earlier month under "this month" until read again (the caption names the month) | Left: no role holds one key without the other, and the next read corrects the month |
| nit-4 | The refusal table's header claimed a contract test the two new reads are not in | The header says they add no code |

