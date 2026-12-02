# FIX-OPSW-012 - Phase 1 Plan and Implementation Record (Audit history UX)

**Requirement:** `docs/requirements/wave-8/FIX-OPSW-012.md` (Wave 8, P0; owner platform; client Operations; dependencies FIX-PLAT-009, FIX-OPS-002, FIX-OPSW-011, all DONE once #622 merges). Review tier **HIGH** (staff authority, protected data). `/security-review` before ready.
**Branch:** Lane 1 (Operations), after FIX-OPSW-004 (#635).
**Decision rule:** the owner's standing rule (2026-12-01): every decision below is the recommended option. No founder, legal or commercial value is set.
**Binding:** OD-W8-08 A (administrators only, every audit read itself logged); OD-PLAT-009-01 A (the list never carries a reason or a summary; a reveal is per row, audited, `platform_admin` only); Constitution section 21 (audit records are append-oriented, never edited); amendment A-43 (online-required, nothing in browser storage); rule R-1 (stubs only until FIX-SEC-005's live proof).

## 1. Facts verified in the code

- F1: `GET /api/v1/manage/audit` (`listAuditEvents`, `audit-event.read`, held by `platform_admin` only; migration 0084) filters by `resource_type` (a type token) and `resource_id` (a uuid, only with a type), newest first, with `next_after`. Each row: ids, actor type and id, action, resource, request and correlation ids, time, three "recorded" flags and the list of fields the server withheld. The composition writes one audit row per read (FIX-PLAT-009).
- F2: Operations writes its audit rows under resource type `ops_case` (case commands and views) and `manual_action` (propose, authorize, execution). The owning domains write theirs under the subject type in lower case (`service_request`, `work_order`, `technician`, `contractor`, `notification`, `diagnostic_case`, `complaint`, `claim`), which is each case subject type lower-cased.
- F3: `GetManualActionHistory` (the case's manual actions) is already on the workspace (FIX-OPSW-011): kind, target, reason code, proposer, authorizer, times, outcome.
- F4: the reveal of one row's reason and summaries (`revealAuditEvent`, `audit-event.reveal`) is a staff power action with a reason; its screen is Management's `/manage/audit` (FIX-MGMT-013), which the requirement puts out of scope.

## 2. Decisions

- **D-1 (read).** `lib/cases/audit-history.ts` `readAuditTrail(deps, { resourceType, resourceId }, after?)`: the generated client's `listAuditEvents` with exactly those filters and the cursor; one correlation id, the credential renewed once, the case refusal mapping. The forwarder gains the operation.
- **D-2 (who, AC-1).** An "Audit history" section in the case workspace, mounted only when the person's list holds `audit-event.read`. Without it the section is absent and no audit read is sent. Presentation only; the route authorises.
- **D-3 (on request).** Every audit read is audited (F1), so a trail is read only when the person asks ("Show the audit trail of ..."), never with the case, on visibility or after a command. "Read ... again" reads the first page again; "Show older records" reads after the last row shown, each row once.
- **D-4 (trails).** Three kinds: the case (`ops_case`, the case id); the record the case concerns (the subject type in lower case, the subject id; none offered if the type is not a type token); each manual action of the case (`manual_action`, its id), listed from the manual actions already read (F3).
- **D-5 (rows, AC-2).** Exactly the server's answer: time, action, actor type and short id ("you" for the signed-in person), which of reason, before and after are recorded (never their text), and the audit id as reference. A field the server withheld is shown as "withheld"; a null as "not recorded". Nothing is derived or joined client-side.
- **D-6 (never authority).** The section holds no form or link; its buttons only read. Its state never switches a case action on or off. Offline switches its buttons off.
- **D-7 (no reveal here).** The reason and the summaries are not revealed in Operations (F4); the hint says so. Registered as G-OPSW-012-1.

## 3. Gaps

- **G-OPSW-012-1.** "Reason where allowed" (primary flow step 2) is shown only as "a reason is recorded": the per-row reveal lives in Management (`/manage/audit`, FIX-MGMT-013). Recommendation: keep one reveal screen; link to it from here when Operations and Management share a session (FIX-SEC-005).

## 4. Tests and hand-break plan

- Unit: the read's path and query (first and older page), the refusal mapping without prose; the subject's audit type; withheld and null fields; the recorded parts; paging keeps each row once; the section absent without the key, one trail per case, subject and action with nothing read yet; the seed grants `audit-event.read` to `platform_admin` only and the contract states the key; the source scan lists the call.
- Browser (stub, `e2e/specs/audit-history.spec.ts`): an agent sees no section and sends no audit read; an administrator's trail is read only on request, rows as sent, axe on the section, the subject's trail its own read, a command's answer sends no audit read; older pages after the last row and the empty trail; a refused read in its own words with the case's actions left enabled.
- Hand breaks: 1. the section mounted without the key; 2. a trail read on mount; 3. a withheld field shown as its value; 4. an older page read without the cursor; 5. the read sent without the resource id.

## 5. Implementation record (2026-12-02)

### 5.1 What was built

- `apps/operations/src/lib/cases/audit-history.ts` (D-1, D-5), `components/cases/audit-history.tsx` (D-2 to D-6), mounted in `case-workspace.tsx`; `AUDIT_EVENT_READ_PERMISSION` in `lib/access.ts`; the forwarder's `listAuditEvents`; the e2e case stub's audit route (checks the query, refuses without the key) and an administrator identity.

### 5.2 Tests

- Operations app unit 600 (audit read and presentation 6, section and rows 5, seed 2, source scan updated); browser: `audit-history.spec.ts` 4, with `timeline.spec.ts`, `cases.spec.ts` and `manual-actions.spec.ts` passing beside it.

### 5.3 Hand breaks (all caught, then restored)

1. Section without the key: the unit "is absent without audit-event.read" and the browser AC-1 test fail. 2. A trail read on mount: the browser "only on request" test fails. 3. A withheld field shown: both "withheld" unit tests fail. 4. An older page without the cursor: the browser "older records" test fails. 5. No resource id: the unit read test fails.

### 5.4 Notes

- Gap G-OPSW-012-1 is registered in `docs/execution/wave-8/founder-decisions-needed.md` section 26.
