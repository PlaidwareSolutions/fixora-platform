# FIX-OPSW-010 - Phase 1 Plan and Implementation Record (Case workspace)

**Requirement:** `docs/requirements/wave-8/FIX-OPSW-010.md` (Wave 8, sequence 14 of 30, P1; owner platform; client Operations; dependencies FIX-OPS-002, FIX-OPS-003, FIX-OPS-005, FIX-OPSW-002). Review tier **HIGH** (staff authority, protected data). `/security-review` before ready.
**Branch:** `claude/project-thread-fid5kg`, after FIX-OPSW-002 (#585).
**Decision rule:** the owner's standing rule (2026-12-01): every decision below is the recommended option. No founder, legal or commercial value is set.
**Binding:** rule R-1 (`apps/operations/README.md`: built and proven on stubs; no staff member uses real data before FIX-SEC-005 and its live proof); OD-W8-07 A (free-text notes, staff only, deferred retention); OD-W8-26 A (section 15 names, identifiers and categories only; axe); amendment A-43 (online-required, drafts in memory only); founder round 34 item 4 (escalation reasons: the owner's provisional closed list); G-OPS-002-3 A (the assignee is picked from FIX-ID-009's staff read).

## 1. Split

Client only (`apps/operations`). No route, permission, table or event is added. The six operations the requirement names already exist (FIX-OPS-002).

## 2. Facts verified in the code (base: #585 head)

- F1: `getOpsCase` (`ops-case.read`) answers the case summary, the current assignment, the assignment history, the escalations (`reason_code`) and the notes (`body_text`, author, time). Every read is audited with the note count, never the text.
- F2: commands and keys: `assignOpsCase` (`ops-case.assign`; the caller's own id is a take), `escalateOpsCase` (`ops-case.escalate`, `reason_code` of `ESCALATION_REASONS`), `addOpsCaseNote` (`ops-case.note.add`, 1 to 4000 characters, not only whitespace), `resolveOpsCase` (`ops-case.resolve`), `closeOpsCase` (`ops-case.close`). Each takes `expected_version` and an `Idempotency-Key`, and answers the case.
- F3: the case machine (`case-machine.ts`): assign from OPEN, reassign in every working state but OPEN; escalate from OPEN, ASSIGNED, IN_PROGRESS and both WAITING states; resolve from ASSIGNED, IN_PROGRESS, ESCALATED and both WAITING states, only when taken (`OPERATIONS_CASE_NOT_TAKEN`); close from RESOLVED; a note in every state but CLOSED.
- F4: StartCaseWork, AwaitExternal, AwaitCustomer and ResumeCaseWork exist in the machine only. There is no application command and no route for them.
- F5: `listUsers` (FIX-ID-009, `user.read`, held by platform_admin and ops_agent since founder round 33) lists users by `status` and `role_key`, 50 per page, with their active role keys and no contact address. Every read writes one audit row.
- F6: the queue rows of FIX-OPSW-002 link nowhere (its hand-off H-1).

## 3. Decisions

- **D-1 (workspace).** `/ops/cases/:id`, gated by `CasesOnly` (`ops-case.read`). It shows the server's answer only:
  - the case: short reference, kind, subject type and short subject id, state, version, opened, last change;
  - the current assignee (short id, "you" when it is the signed-in person), and the assignment history;
  - the escalations (reason label and code, by, when);
  - the notes, as plain text, newest last.
- **D-2 (actions).** Each is offered only when the person's list holds its key and the state the server listed allows it (presentation only; the route decides). Each states what it changes, asks for confirmation, sends the version that was read with one idempotency key per submission, and reads the case again when the server answers.
  - **Take**: `ops-case.assign`, a working state, and not already the person's (closes FIX-OPSW-002 low 4 here).
  - **Assign to someone else**: `ops-case.assign` and `user.read`. The picker lists the ACTIVE holders of `ops_agent` and of `platform_admin` (`listUsers`, first page of each, merged by id), without the current assignee. Without `user.read` the workspace says assigning to another person needs it.
  - **Escalate**: `ops-case.escalate`, a state the machine escalates from, a reason from the approved list (`OPS_ESCALATION_REASONS`, tied to the server's list by the reason-code contract test).
  - **Add a note**: `ops-case.note.add`, any state but CLOSED; free text 1 to 4000 characters with one that is not whitespace. The draft is kept in the in-memory draft store (A-43) and cleared only when the server accepts the note.
  - **Resolve**: `ops-case.resolve`, a state the machine resolves from, with a current assignment.
  - **Close**: `ops-case.close`, RESOLVED only.
- **D-3 (mark waiting).** Not offered: no route exists (F4). Registered as G-OPSW-010-1 with the recommendation that an Operations server row adds the four work moves; the workspace states the state the server answered and offers no control for them.
- **D-4 (online-required).** Offline, a failed re-read or a read in flight switch every action off (as FIX-OPSW-002 D-6). Reads on open, visibility, back online and Refresh; no timer.
- **D-5 (refusals).** Each refusal has its own text: version conflict (reads again), already assigned, not taken (resolve), move not allowed (reads again), unknown reason, case not found, request invalid, write rejected; the session refusals use the shell's states.
- **D-6 (queue link).** Each queue row's case reference links to `/ops/cases/:id` (FIX-OPSW-002 H-1).
- **D-7 (notes stay staff-only).** A note's text is rendered as text, never reported, logged or put in a URL. A contract test pins that `body_text` of a note appears in no response of a route outside `/api/v1/manage/`.
- **D-8 (analytics, OD-W8-26 A).** `case_opened` when the workspace mounts; `case_assigned` for a take or an assignment; `case_action` with the closed `<action>:<ok|refused|failed>` state for the others; `case_load_failed` for a failed read. Identifiers and categories only: no case id, subject id, note text or user id.
- **D-9 (forwarder).** `getOpsCase`, `escalateOpsCase`, `addOpsCaseNote`, `resolveOpsCase`, `closeOpsCase` and `listUsers` join `FORWARDED_OPERATION_IDS`.

## 4. Acceptance criteria to tests

| Criterion | Test |
| --- | --- |
| Every case command reachable and confirmed by the server before shown done | component tests: each action's offer by key and state; e2e: each command sends its body, key and version, and "done" shows only after the answer, then a re-read |
| A stale version refetches and shows the current state | e2e: a version conflict re-reads and shows the new state; unit: the refusal's effect is `refetch` |
| A note is free text, never on a customer route, deferred retention | contract test over `openapi.yaml` (D-7); the deferred retention is the server's (migration 0095, OD-W8-12), unchanged |

## 5. Gaps (registered in `docs/execution/wave-8/founder-decisions-needed.md`, section 19)

- **G-OPSW-010-1.** Mark waiting, start and resume have no route. Placeholder: not offered. Recommendation: an Operations server row adds them.
- G-OPS-002-3 A is applied on the screen; the server check stays with that gap.

## 6. Hand-break plan

1. Take offered on a case that is already the person's;
2. an action offered without its key;
3. resolve offered on RESOLVED;
4. close offered on a state other than RESOLVED;
5. a note sent with only whitespace;
6. the note draft cleared on a refusal;
7. an action stays on while offline;
8. a version conflict does not read again;
9. the picker includes the current assignee;
10. an escalation reason outside the server's list.

## 7. Hand-offs

- H-1 to FIX-OPSW-011: manual actions of the case, and the stranded review hand-over (FIX-DIAG-005 minor 6).
- H-2 to FIX-OPSW-004: the cross-domain timeline.
- H-3 to an Operations server row: G-OPSW-010-1.

## 8. Implementation record

Delivered in one pull request, client only.

### 8.1 What was built

- `/ops/cases/:id` (`app/ops/cases/[caseId]/page.tsx`, `CasesOnly` on `ops-case.read`) mounts `CaseWorkspace` (`components/cases/case-workspace.tsx`): the case, the holder ("you" when it is the signed-in person), the assignment history, the escalations (label and code) and the notes as text, each from `getOpsCase`.
- `lib/cases/offer.ts` (`caseOffer`): the machine's state sets (`WORKING_STATES`, `ESCALATE_FROM`, `RESOLVE_FROM`, `NOTE_IN`) and the keys decide which of Take, Assign, Escalate, Add a note, Resolve and Close is offered; Take is never offered on the person's own case, and Resolve never on a case nobody holds.
- `components/cases/case-forms.tsx`: each command through the shared `ActionPanel` and `useAction` (statement, confirmation, busy, refusal). `lib/cases/case-api.ts` sends each with the version read and one key per submission (`submitCommand`, scope `case-<id>:<action>`); success and every `refetch` refusal read the case again. The note and the picked reason and assignee are drafts in the in-memory store; the note draft is cleared only when the server has the note.
- The assignee picker (`readStaff`): `listUsers` with `status=ACTIVE` and `role_key` for each of `PICKER_ROLE_KEYS` (`ops_agent`, `platform_admin`), first page of each, merged by id, erased users dropped, the current holder left out. It is the one module allowed a role name by the source scan, and `seed.contract.test.ts` holds it equal to the roles the seed grants `ops-case.read` and `ops-case.assign`. Without `user.read` the workspace says why there is no picker.
- `OPS_ESCALATION_REASONS` in `lib/reason-codes.ts`, tied to `ESCALATION_REASONS` by `reason-codes.contract.test.ts`.
- Refusals: `lib/cases/refusals.ts` (`already_assigned`, `case_not_found`, `move_not_allowed`, `not_taken`, `reason_unknown`, `write_rejected`; everything else through the review mapping, deny by default), shown by `CaseNotice`.
- Online-required (D-4): offline, a failed re-read or a read in flight switch every command off; reads on open, visibility, back online and Refresh.
- Queue rows link to `/ops/cases/:id` (D-6); "Back to the queue" links back.
- Reports (D-8): `case_opened`; `case_assigned` (take, assign); `case_action` with `<action>:<ok|refused|failed>`; `case_load_failed` and `staff_list_load_failed` on `/ops/cases`. No id, note text or reason is reported.
- The forwarder allow-list gains `getOpsCase`, `escalateOpsCase`, `addOpsCaseNote`, `resolveOpsCase`, `closeOpsCase` and `listUsers`.

### 8.2 Corrections to the plan

- None of substance. The staff read also reports `staff_list_load_failed`, and erased users are left out of the picker.

### 8.3 Tests

- App unit (`lib/cases/case-api.test.ts`, `components/cases/cases.test.tsx`): each read's and command's method, path, body, key and bearer; the staff read's query and merge; key reuse on a retried note and a new key for another; every refusal's id, effect and text (never the server's); the offer for every state with every key, and without each key; Take never on one's own case; Resolve never untaken; Close only RESOLVED; a CLOSED case offers nothing; no picker without `user.read`; every command off while stale or reading again; the note rule and the kept draft; the picker without the current holder; a failed staff read; the escalation list; the case shown as answered with a note escaped as text; the gate.
- Contract (`seed.contract.test.ts`, `reason-codes.contract.test.ts`, `source-scan.test.ts`): the seven keys declared once and in no household cell; the picker's roles equal the seed's grants of the case read and assignment, both staff roles; the six operations at their paths; `OpsCaseViewResponse` is answered only under `/api/v1/manage/` and only it and the note request hold `body_text`; the escalation list equals the server's; the calls and the role-name exception.
- Browser (`e2e/specs/cases.spec.ts`, stateful stub `e2e/case-stub.ts`): take, escalate, note, resolve and close in order with the versions 1 to 5 and five keys, each shown only after the server answered and followed by a read; assign to another from the staff list without the holder; a lost race reads again and the resend carries the new version; a refused note keeps its draft and is accepted once after; offline switches every command off and keeps the draft; a queue row links to the workspace. axe on the workspace. Green three runs in a row; the whole browser suite (106) green.

### 8.4 Hand breaks (each made from a committed state, then restored)

| # | Break | Failed |
| --- | --- | --- |
| 1 | Take offered on the person's own case | app unit |
| 2 | Escalate offered without `ops-case.escalate` | app unit |
| 3 | Resolve offered on RESOLVED | app unit |
| 4 | Close offered on every state but CLOSED | app unit |
| 5 | a note of only whitespace accepted | app unit |
| 6 | the note draft cleared before the server answers | browser |
| 7 | commands stay on while offline | browser |
| 8 | a refusal that says the case changed does not read again | browser |
| 9 | the picker includes the current holder | app unit |
| 10 | an escalation reason outside the server's list | contract |
| 11 | the actions are not remounted when a re-read changes the case (review M-1) | browser |

### 8.5 Reviews

- **Independent review (HIGH).** No high finding.
  - **M-1 (fixed).** A confirmation open across a re-read was sent at the new version, so a case changed by someone else in between could be resolved or reassigned without a conflict. The action panels are now keyed by the version and the holder, so such a confirmation is dropped (drafts stay in the store). A browser test covers it (break 11).
  - **Fixed lows.** L-1: Confirm is also off while the form is not valid. L-2: the note rule is the server's `isNoteText` (code points; no control character but tab, line feed and carriage return). L-4: Refresh also reads the staff list again, and the hint says it holds the first 50 of each role. L-5: the seed test also requires `user.read` for each picker role.
  - **Accepted lows.** L-3: a `keep` refusal (`write_rejected`, `reason_unknown`, `forbidden`) does not read the case again; D-2's "reads the case again when the server answers" means an accepted command or a refusal that says the case changed. L-4: the staff list is read again on every return to the tab, and each read writes one Identity audit row (OD-W8-06 A); an on-demand read is a later refinement. L-6: the D-7 test checks the schemas by reference, which is how the contract is written today. L-7 and L-8: the offline rule is proven in the browser; a second panel's confirmation during another send is caught by the version and shown as a conflict.
- **Security review.** No findings: the `listUsers` forward is still authorised by `user.read` and audited by the API; note text is only in the request body; reports carry closed names only; no browser storage; no unsafe HTML.
