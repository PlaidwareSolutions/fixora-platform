# FIX-OPSW-013 - Phase 1 Plan and Implementation Record (SLA-at-risk visibility)

**Requirement:** `docs/requirements/wave-8/FIX-OPSW-013.md` (Wave 8; owner platform; client Operations; dependencies FIX-OPS-004, FIX-OPSW-002). Review tier **HIGH** (staff authority; a founder value must not be invented).
**Branch:** Lane 1 (Operations), after FIX-OPSW-012 (#639).
**Decision rule:** the owner's standing rule (2026-12-01): every decision below is the recommended option. No founder, legal or commercial value is set.
**Binding:** OD-W8-05 B (age only: no target, no at-risk mark, no reminder until the FD-15 values are named); Constitution section 13 rule 6 (no threshold the founder has not named); OD-W8-20 (no timer); amendment A-43; rule R-1.

## 1. Facts verified in the code

- F1: the queue screens already show ages (FIX-OPSW-002 D-3, D-7): each queue's open count and oldest case's opened time and age on the home, and each case row's opened time and age on the queue page, from `ListOpsQueues` and `listOpsQueueCases` (those reads answer the opened time only, so the queue screens word the age from it against the browser's clock, `ageOf`; see G-OPSW-013-2); a source scan forbids any colour, "overdue", "at risk", "SLA" or "target" in them.
- F2: `GET /api/v1/manage/ops/cases/{caseId}/sla-status` (`getOpsCaseSlaStatus`, `ops-case.read`; writes no audit row) answers `opened_at`, the server's `measured_at` and `age_seconds`. It carries no target and no status of one (OD-W8-05 B). The case workspace does not call it yet.
- F3: `SLAMonitor` is not scheduled and no `SLA_AT_RISK` signal can exist while no target does (FIX-OPS-004 Part A2 left the scheduling in G-OPS-004-5). The realtime notice is FIX-OPSW-014's.
- F4: the dependency FIX-OPS-004 is IN PROGRESS for Part B (Commerce and claim signals). What this row uses of it (the SLA status read and the queue ages) is on `main` since Part A1 and FIX-OPS-002.

## 2. Decisions

- **D-0 (dependency; a recorded deviation from "every dependency is DONE").** As FIX-OPSW-004 D-0: the row uses only what FIX-OPS-004 has merged; Part B adds signals, not anything read here. The requirement's Preconditions carry the correction note.
- **D-1 (the case's age).** The case workspace reads `getOpsCaseSlaStatus` with the case (open, visibility, online, Refresh, after a command's answer; no timer) and shows a "Time since opened" section: "Since opened" from the server's `age_seconds`, the opened time, and the time the server measured it. The forwarder gains the operation.
- **D-2 (the server's measure).** The age shown is the server's seconds put into words ("Under a minute", whole minutes under an hour, whole hours under two days, whole days after; hours and days as on the queue screens, minutes are this section's own). In this section the browser's clock is not read and the two times are not subtracted.
- **D-3 (no mark, AC-1).** The contract has no at-risk field, so the screen has none: no mark, band, colour, goal or threshold, and a source scan forbids them and any clock read in the age code. The hint says no goal has been set. The section holds no control and never switches a case action on or off.
- **D-4 (AC-2, when a target exists).** The mark arrives with the server field that carries it (a contract change of the Operations domain once OD-W8-05 names values); the screen then shows what the server says. Nothing is prepared client-side that could show a mark without that field. Registered as G-OPSW-013-1.
- **D-5 (queues).** Unchanged (F1): the requirement's "each case and queue shows its age and the oldest open case" is already met by FIX-OPSW-002 and stays under its tests. Those ages are display wording of the server's opened time against the browser's clock, not a server measure (G-OPSW-013-2).

## 3. Gaps

- **G-OPSW-013-1 (owner).** No at-risk status can be shown until OD-W8-05 names the FD-15 targets and the server answers a status. Placeholder: age only.
- **G-OPSW-013-2 (engineering).** The queue reads answer no server-measured age, so the queue screens (FIX-OPSW-002) word it against the browser's clock; the case section uses the server's measure. Closing it is a contract change of the Operations queue reads, not made here.

## 4. Tests and hand-break plan

- Unit: the read's path and refusal mapping; the seconds-to-words table and refused values; the section shows the server's age and measure time with no control; the age follows `age_seconds` even when the two times disagree; the source scan (no goal words, colour or clock read); the call inventory.
- Browser (stub, `cases.spec.ts`): the age and measure time as the stub answered; no control in the section and no lateness words on the case or its age; after Refresh the server's next measure is shown.
- Hand breaks: 1. the age computed from the two times; 2. a mark added from the age; 3. the age not read again with the case.

## 5. Implementation record (2026-12-02)

### 5.1 What was built

- `apps/operations/src/lib/cases/case-age.ts` (D-1, D-2), `useCaseAge` in `lib/cases/use-case-data.ts`, `components/cases/case-age.tsx` (D-1, D-3), mounted in `case-workspace.tsx` after the case's details; the forwarder's `getOpsCaseSlaStatus`; the e2e case stub's route.

### 5.2 Tests

- Operations app unit 620 (case age 20, source scan updated); browser: `cases.spec.ts` 8.

### 5.3 Hand breaks (all caught, then restored)

1. Age from the two times: "follows the server's seconds" fails. 2. A mark from the age: the source scan fails. 3. No re-read: the browser test fails.

### 5.4 Notes

- Gap G-OPSW-013-1 is registered in `docs/execution/wave-8/founder-decisions-needed.md` section 27.

### 5.5 Independent review (HIGH, fresh context, 2026-12-02): approve with fixes, all applied

1. The server counts from the opening whatever the state, so a closed case would have read as still waiting: the section is now "Time since opened" / "Since opened" and its hint says the count runs whatever the state. Test added.
2. The no-mark test only forbade words: a young and a very old case must now render identically but for the age words, `age_seconds` may appear only as the words' input, and no computed class is allowed. Hand break (an attribute derived from the age) caught.
3. Missing cases added: loading, failed and stale renders; the boundaries 59, 119, 7,199, the largest safe integer and infinity.
4. Under a minute now reads "Under a minute" (was "0 minutes"); D-2 and the code comment state the units accurately.
5. F1 and D-5 now say the queue ages are worded against the browser's clock; registered as G-OPSW-013-2.
6. `case_id` of the answer is not checked against the request: no change (the workspace is keyed by the case and superseded answers are dropped).
7. Status, ledger row and reconcile are set in the pull request that completes the row, when a push branch is free.
