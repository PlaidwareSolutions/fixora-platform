# FIX-OPSW-011 - Phase 1 Plan and Implementation Record (Authorized manual actions)

**Requirement:** `docs/requirements/wave-8/FIX-OPSW-011.md` (Wave 8, sequence 15 of 30, P1; owner platform; client Operations; dependencies FIX-OPS-002, FIX-OPS-005, FIX-OPSW-010, FIX-FUL-008, FIX-SVC-007, ADR-0014). Review tier **HIGH** (staff authority, power actions). `/security-review` before ready.
**Branch:** `claude/project-thread-fid5kg`, after FIX-OPSW-010.
**Decision rule:** the owner's standing rule (2026-12-01): every decision below is the recommended option. No founder, legal or commercial value is set.
**Binding:** rule R-1 (stubs only until FIX-SEC-005's live proof); OD-W8-17 A (closed kinds, each one owning command); OD-W8-04 B (separation of duties, decided by the server); OD-W8-24 A (execute is a power action: a sign-in within 15 minutes); founder round 34 item 4 (a reason from the owning domain's closed list); amendment A-43 (online-required, drafts in memory).

## 1. Split

- **Part 1 (this pull request), client only.** Manual actions in the case workspace: history, propose, authorize, execute, the outcome. It meets the three acceptance criteria.
- **Part 2 (a later pull request), client only.** The service-exception lists the hand-offs name (needs-person records, refused completions, unconfirmed rejection paths, work orders whose assignment ended, job failures) on a read-only Operations page with a prompt to look. Registered as G-OPSW-011-2 so it is not lost; this row is DONE only when Part 2 merges.

## 2. Facts verified in the code

- F1: four routes (FIX-OPS-002 Part 2): `getOpsCaseManualActions` (`ops-case.read`), `proposeOpsManualAction` (`ops-manual-action.propose`; body `action_kind`, `target_type`, `target_id`, `reason_code`, `expected_version` of the case), `authorizeOpsManualAction` (`ops-manual-action.authorize`; the action's version), `executeOpsManualAction` (`ops-manual-action.execute` and the kind's owning key; a power action; answers 202 with the action EXECUTING, the owning call runs after the answer).
- F2: the kinds (`MANUAL_ACTION_KINDS`): `DISPATCH_TAKEOVER` (`SERVICE_REQUEST`, owning key `dispatch.assign`, reasons = Fulfillment `STAFF_TAKEOVER_REASONS`, checked at proposal), `REJECTION_PATH_CONFIRM` (`WORK_ORDER`, `work-order.rejection-path.confirm`, no closed reason list), `WORK_ORDER_STAFF_CLOSE` (`WORK_ORDER`, `work-order.ended-assignment.close`, reasons = Service Execution `SERVICE_CLOSE_REASONS_PROVISIONAL`, checked by the owning command). Every duty is `STANDARD`.
- F3: the action machine: PROPOSED -> AUTHORIZED -> EXECUTING -> SUCCEEDED, FAILED or REJECTED (with the owning domain's `outcome_code`). No row leaves a terminal state, so there is no retry of an action; a new proposal is the way to try again.
- F4: a proposal claims the case's version (D-20); authorize and execute take the action's version.

## 3. Decisions

- **D-1 (where).** A "Manual actions" section of `/ops/cases/:id`: the case's actions as the server listed them (kind, record reference, reason, state, proposer, authorizer, times, outcome code), then the commands.
- **D-2 (propose).** Offered with `ops-manual-action.propose` on a working case, for each kind whose record type is the case's subject type, on the case's own subject (the target is never typed). The reason is picked from the owning domain's list, tied to it by the reason-code contract test. A kind with no closed list is not offered (G-OPSW-011-1).
- **D-3 (authorize, execute).** Authorize on a PROPOSED action with `ops-manual-action.authorize`; execute on an AUTHORIZED action with `ops-manual-action.execute` and the kind's owning key (presentation only; the route checks both). Each states what it does and that the server calls the owning command; the client never calls an owning command (tested by the stub).
- **D-4 (outcome).** SUCCEEDED, REJECTED (with the owning code), FAILED and EXECUTING ("the answer is not known yet; read again, and do not propose again until it is known") each have their own text. No retry button: the server offers none (F3).
- **D-5 (refusals).** The duty refusals (`OPERATIONS_SECOND_PERSON_REQUIRED`, `OPERATIONS_FRESH_SIGN_IN_REQUIRED`), the power action's recent sign-in (step up, as the dispatch takeover), version conflict and move refusals (read again), target and kind refusals each have their own text.
- **D-6 (online-required and confirmation).** As FIX-OPSW-010: offline, stale or reading switch every command off, and a re-read that changes an action's version drops its open confirmation.
- **D-7 (reports).** `manual_action_started` (propose), `manual_action_completed` (an execute the server accepted), `manual_action_rejected` (any refusal), with the closed `<step>:<ok|refused|failed>` state only.
- **D-8 (forwarder).** `getOpsCaseManualActions`, `proposeOpsManualAction`, `authorizeOpsManualAction`, `executeOpsManualAction`.

## 4. Gaps

- **G-OPSW-011-1.** `REJECTION_PATH_CONFIRM` needs a reason, and no closed list exists for it. Placeholder: not offered. Recommendation: the owner adopts a provisional list, as round 34 did for the others.
- **G-OPSW-011-2.** Part 2 (the service-exception lists).

## 5. Hand-break plan

1. a kind offered for another subject type;
2. a propose that targets anything but the case's subject;
3. authorize offered on an AUTHORIZED action;
4. execute offered without the owning key;
5. EXECUTING shown as success;
6. a retry offered on FAILED;
7. a reason outside the owning list;
8. the client calls an owning command.

## 6. Implementation record

(Filled at delivery.)
