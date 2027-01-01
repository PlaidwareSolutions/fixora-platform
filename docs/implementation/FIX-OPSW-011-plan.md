# FIX-OPSW-011 - Phase 1 Plan and Implementation Record (Authorized manual actions)

**Requirement:** `docs/requirements/wave-8/FIX-OPSW-011.md` (Wave 8, sequence 15 of 30, P1; owner platform; client Operations; dependencies FIX-OPS-002, FIX-OPS-005, FIX-OPSW-010, FIX-FUL-008, FIX-SVC-007, ADR-0014). Review tier **HIGH** (staff authority, power actions). `/security-review` before ready.
**Branch:** `claude/project-thread-fid5kg`, after FIX-OPSW-010.
**Decision rule:** the owner's standing rule (2026-12-01): every decision below is the recommended option. No founder, legal or commercial value is set.
**Binding:** rule R-1 (stubs only until FIX-SEC-005's live proof); OD-W8-17 A (closed kinds, each one owning command); OD-W8-04 B (separation of duties, decided by the server); OD-W8-24 A (execute is a power action: a sign-in within 15 minutes); founder round 34 item 4 (a reason from the owning domain's closed list); amendment A-43 (online-required, drafts in memory).

## 1. Split

- **Part 1, client only.** Manual actions in the case workspace: history, propose, authorize, execute, the outcome. It meets acceptance criteria 1 and 2; criterion 3 is met for the refusals the server can give today (see 6.4).
- **Part 2, client only.** The service-exception lists the hand-offs name (needs-person records, refused completions, unconfirmed rejection paths, work orders whose assignment ended, job failures) on a read-only Operations page with a prompt to look (section 7). Registered as G-OPSW-011-2 while it was planned; closed by Part 2.
- Both parts ship in one pull request, which completes the row (the merge queue takes one pull request at a time, so one is faster than two).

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
- **D-7 (reports).** `manual_action_started` (propose, authorize), `manual_action_execution_sent` (an execute the server accepted: the outcome is not known when it answers, so it is never reported as completed), `manual_action_rejected` (any refusal), with the closed `<step>:<ok|refused|failed>` state only.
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

## 6. Implementation record (Part 1)

### 6.1 What was built

- `lib/cases/manual-actions.ts`: the kinds (kind, record type, owning key, what it changes, the owning reason list), `proposableKinds` (the key, a working case, the case's subject type, a closed list) and `actionOffer` (authorize on PROPOSED with its key; execute on AUTHORIZED with its key and the owning key), and the state texts (EXECUTING never reads as a success).
- `lib/cases/case-api.ts`: `readManualActions`, `proposeAction` (the case's own subject, the case version), `authorizeAction` and `executeAction` (the action version), each with one key per submission.
- `components/cases/manual-actions.tsx` (`ManualActionsSection`): the history, the propose form (kind and reason in the draft store), and per action its authorize or execute panel, keyed by the action's version so a re-read drops an open confirmation; the section is keyed by the case version.
- The workspace reads the history with the case and again with it; the commands are off while either read is stale or in flight; a `step_up` refusal raises the recent sign-in notice and asks for a sign-in in place, as the dispatch takeover does.
- `WORK_ORDER_CLOSE_REASONS` mirrors Service Execution's provisional list; the takeover uses the existing `TAKEOVER_REASONS`.
- Refusals: `second_person`, `fresh_sign_in`, `recent_sign_in`, `action_changed`, `action_not_found`, `target_not_allowed`, `kind_unknown`, `case_not_open`, `reason_required`, `money_unnamed`.
- Reports: `manual_action_started` (propose, authorize), `manual_action_execution_sent` (an accepted execute), `manual_action_rejected` (any refusal); `manual_actions_load_failed`.
- The forwarder gains the four operations. The role-name scan allows the close reason code `HOMEOWNER_CANCELLED_MID_VISIT` (a reason, not a role), by its one line.

### 6.2 Tests

- App unit: the kinds and record types equal `MANUAL_ACTION_KINDS`, each owning key equals the execute route's (`routes/index.ts` and the domains' permission declarations); the offer per state, key and subject; EXECUTING never a success and no step on a finished action; the four calls' paths, bodies and keys; every refusal's id, effect and text.
- Contract: the close reasons equal the server's; the four calls and the forwarder.
- Browser (`e2e/specs/manual-actions.spec.ts`, the case stub extended): propose, authorize and execute with the bodies and versions, EXECUTING then SUCCEEDED after a read, every write to an Operations route (the stub records any other call); REJECTED and FAILED with their codes and no step offered; the second-person refusal shown and the execute's stale sign-in asking for a sign-in with nothing executed; axe. Three runs in a row green; the whole browser suite (110) green.

### 6.3 Hand breaks (each from a committed state, then restored)

| # | Break | Failed |
| --- | --- | --- |
| 1 | a kind offered for another subject type | app unit |
| 2 | a proposal that targets the case instead of its subject | browser |
| 3 | authorize offered on an AUTHORIZED action | app unit |
| 4 | execute offered without the owning key | app unit |
| 5 | EXECUTING shown as success | app unit |
| 6 | execute offered again on FAILED | app unit |
| 7 | a close reason outside the owning list | contract |
| 8 | the client calls an owning command | source scan |

### 6.4 Reviews

- **Security review:** no findings.
- **HIGH review:** changes requested, then fixed.
  - M-1 (fixed): authorize and execute were offered on an action of a case that is no longer working. `actionOffer` now takes the case state and offers neither step unless the case is working; the stub refuses both with `OPERATIONS_MANUAL_ACTION_CASE_NOT_OPEN` the same way. Unit tests for RESOLVED and CLOSED.
  - M-2 (record corrected): every declared kind's duty is `STANDARD` (F2), so no kind on the server today needs a second person or a fresh sign-in, and no eligibility-override kind exists. The second-person and fresh-sign-in screens are proven against the case stub only; they are wired to the server's stable codes and will apply unchanged when a kind with that duty is declared. The power action's recent sign-in (execute) is real today.
  - L-1 (fixed): an accepted execute is reported as `manual_action_execution_sent`, not as completed.
  - L-2 (fixed): a kind is not offered again while an action of that kind is PROPOSED, AUTHORIZED or EXECUTING on the case.
  - L-3 (fixed): the stub replays only answers below 300 for a repeated key.
  - L-4 (fixed): the step panels' ids use the full action id.
- After the fixes: app unit 550, browser 110, build green.

## 7. Part 2: the service-exception lists

### 7.1 Facts verified in the code

- F5: five staff reads already exist, each one keyset page from `after` (`next_after`), each audited by its owner: `listNeedsPersonRecords`, `listRefusedCompletions`, `listUnconfirmedRejectionPaths`, `listEndedAssignmentWorkOrders` (Service Execution, `work-order.staff-read`), and `listJobFailures` (Platform, `job-failure.read`, `status` open or resolved). Each answers ids, closed codes, instants and versions only; no personal data, no work text.
- F6: the seed grants both keys to staff-kind roles only, and every role that holds either also holds a key that admits to the shell (`seed.contract.test.ts`).
- F7: no count route exists for these lists, and every page read writes an audit row.

### 7.2 Decisions

- **D-9 (where, who).** `/ops/exceptions`, a navigation entry and a page gate for a holder of either key; each list is read only with its own key, so a person with one key never sends the other's read.
- **D-10 (reads).** One page at a time from the server's cursor (Next page, First page); the job failures narrowed to `status=open`. Read on open, visibility, back online and Refresh, no timer (OD-W8-20), through the shared `useRead`; each page is its own read, keyed by its cursor, so a new page shows nothing of the previous one. Refresh is off while any list is reading. A refusal is the case screens' mapping (deny by default, the support reference; a refused read never shows the write-recovery text) and stays on its list; a second-factor refusal is asked once, by the page.
- **D-11 (what is shown).** The server's closed values in plain words, a later value shown as sent; codes and ids as sent; whether a rejection path can be confirmed and a work order closed, as the server decided; the close reasons the server states now, or that none is composed. A job failure's case links to the case workspace for a holder of `ops-case.read`. The page decides nothing (no age band, priority or count) and offers no control but Refresh and each list's paging: each record is resolved through its owning command, from a case's manual actions where a kind exists, or through the staff script.
- **D-12 (prompt to look).** The Operations home links the page for a holder of either key and names the five lists. It reads none of them and states no count (F7: no count route, and each read is audited).
- **D-13 (reports).** `queue_opened` on `/ops/exceptions`; a failed read `needs_person_load_failed`, `refused_completions_load_failed`, `rejection_paths_load_failed`, `ended_assignments_load_failed` or `job_failures_load_failed`, with the refusal id and reference only.
- The forwarder gains the five reads. The home's "Case pages are not available yet" placeholder is removed (FIX-OPSW-010 built them).

### 7.3 Tests

- App unit: each read's path, the cursor as `after`, open job failures only, GET with no `Idempotency-Key`, no server prose in a refusal; the gate per key, each list only with its key, no control but Refresh; each table's words, a later closed value shown as sent, the close-reason states, the case link only with `ops-case.read`, the withheld fields named; navigation per key.
- Contract: both keys declared once with no resource type, held only by staff-kind roles, in no household cell; every holder can enter the shell; the five operations exist as GETs at their paths and each states the key the screen gates it by.
- Browser (`e2e/specs/exceptions.spec.ts`, a stub that records any write or other route as a violation): the home's prompt to the page and every list with the server's values; paging by the cursor and back; each list only with its key; a failed page shows nothing of the previous page and a double click sends one read; the only controls in answered lists are paging; one list's refusal kept to it and cleared by Refresh; no access without a key; axe. The whole browser suite (116) green.

### 7.4 Hand breaks (each from the working state, then restored)

| # | Break | Failed |
| --- | --- | --- |
| 9 | the job failures read with the work-order key | app unit |
| 10 | the job failures not narrowed to open | app unit |
| 11 | the cursor not sent | app unit |
| 12 | a write control at the top of the page (a control inside a list is caught by the browser test of the lists' controls) | app unit |
| 13 | a case link without `ops-case.read` | app unit |
| 14 | a later closed value hidden | app unit |
| 15 | the page's read not keyed by its cursor (the reviewed version) | browser |

### 7.5 Reviews

- **HIGH review:** changes requested, then fixed.
  - M-1 (fixed): a page change kept showing the previous page as current with Next enabled (`busy` did not cover a new cursor), and a failed page read showed the previous page's rows. Each page is now its own read keyed by its cursor; a repeated Next pushes one cursor. Browser test with a failed page and a double click (break 15).
  - L-2 (fixed): a second-factor refusal is asked once, by the page, as the dispatch list does.
  - L-3 (fixed): Refresh is off while any list is reading (each read is audited).
  - L-4 (fixed): the browser test asserts the only controls in answered lists are paging; D-11 and break 12 reworded.
  - L-5 (fixed): a refused list read never shows the write-recovery text.
- After the fixes: app unit 570, browser 116, build green.

**Note 2026-12-30 (D-11, layout only).** Codes, versions and the names of withheld fields stand under "Details for support" of each list, with the whole references; the rows say them in words. A record's request is a link for a holder of `dispatch.exception.read`, the key of the page it opens. The page still decides and changes nothing.
