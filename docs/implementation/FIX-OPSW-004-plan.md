# FIX-OPSW-004 - Phase 1 Plan and Implementation Record (Customer/property/service timeline)

**Requirement:** `docs/requirements/wave-8/FIX-OPSW-004.md` (Wave 8, sequence 16 of 30, P0; owner platform; client Operations; dependencies FIX-OPS-004 (`TimelineProjection`), FIX-OPS-005, FIX-OPSW-010). Review tier **HIGH** (staff authority, protected data). `/security-review` before ready.
**Branch:** Lane 1 (Operations), after FIX-OPS-004 Part A2 and FIX-OPSW-003 (#622).
**Decision rule:** the owner's standing rule (2026-12-01): every decision below is the recommended option. No founder, legal or commercial value is set.
**Binding:** Operations invariant 4 (the timeline is a projection, never transactional authority); OD-W8-06 A (identifiers, status and case facts; address, contact details and photos only on an explicit logged reveal); OD-W8-18 C (a projection table fed by consumers, read by `GetUnifiedTimeline`); OD-W8-20 (no timer); amendment A-43 (online-required, nothing in browser storage); rule R-1 (stubs only until FIX-SEC-005's live proof).

## 1. Facts verified in the code

- F1: `GET /api/v1/manage/ops/cases/{caseId}/timeline` (`getOpsCaseTimeline`, `ops-case.read`) answers the case's subject and its entries, oldest first (`occurred_at`, `id`), 1 to 50 a page, with `next_after` (FIX-OPS-004 Part A2, plan D-17). Each entry is `entry_id`, `event_id`, `event_type`, `event_version`, `producer`, `subject_type`, `subject_id`, `occurred_at`: no payload field (Part A2 D-14 reads identifiers only).
- F2: the case workspace (`/ops/cases/:id`, FIX-OPSW-010) reads the case and its manual actions through `useRead`, on open, visibility, online and Refresh, and after every command's answer; actions are off while a read is stale, in flight or offline.
- F3: no staff read answers one event's detail. The owning domains' staff reads are by record (a user, a work order, a payment), and the entries' subject is the case's own subject, which the workspace already shows.
- F4: the dependency the requirement names is FIX-OPS-004's `TimelineProjection` (Part A2, #622). FIX-OPS-004 stays IN PROGRESS for Part B (Commerce and claim signals), which this requirement puts out of scope ("payment and claim spans until their producers exist"); FIX-OPSW-008 and 009 name "FIX-OPS-004 (Part B)" where they need it.

## 2. Decisions

- **D-0 (dependency; a recorded deviation from the Preconditions' "every dependency is DONE").** The row is built on Part A2 and set DONE when it merges: what it depends on (the projection and its route) is merged, and Part B adds entries to the same read without any change here. FIX-OPS-004 itself stays IN PROGRESS for Part B (Commerce and claim signals) and the SLA job scheduling (G-OPS-004-5). The requirement's Preconditions carry a correction note saying so.
- **D-1 (read).** `lib/cases/timeline.ts` `readTimeline(deps, caseId, after?)`: the generated client's `getOpsCaseTimeline` with `limit` 50 (the server's maximum) and the cursor for a later page; one correlation id, the credential renewed once, the case refusal mapping (codes only, never server prose). The forwarder gains the operation.
- **D-2 (presentation, OD-W8-06 A, AC-2).** A "Timeline" section in the workspace, after the actions: each entry as a readable name made from the event type's last segment, the type and its version, the producing domain's name (an unknown owner as sent), the time, and short event and subject identifiers (full value in `title`). Nothing else: no payload, person, address or note text.
- **D-3 (reads).** The first page is read with the case and again with it (open, visibility, online, Refresh, after every command's answer). "Show later entries" reads the page after the last entry shown and appends it, each entry once; any new read of the first page drops the later pages. A refused later page is shown in its own words and what is shown stays. No timer.
- **D-4 (never authority, AC-1).** The section holds no form, link or action; its only control is "Show later entries". Its read state never switches an action on or off: actions follow the case read alone.
- **D-5 (reports).** A failed first read reports `timeline_load_failed` on `/ops/cases` (the shared reader's error report, identifiers only).

## 3. Gaps

- **G-OPSW-004-1.** Detail of one entry on request (primary flow step 2) has no read to call (F3). Placeholder: the entry shows its identifiers; the subject's detail is the case's own. What would close it: a staff read of an event's detail by the owning domain, under OD-W8-06's logged reveal for anything personal.

## 4. Tests and hand-break plan

- Unit: the read's path and query (first and later page), the refusal mapping without prose, the labels (every registered producer named, an unknown one as sent), paging keeps each entry once; the section renders only returned entries in order, holds no form, link or input, offers only "Show later entries", disabled offline or while reading; the source scan lists the new call.
- Browser (stub, `e2e/specs/timeline.spec.ts`): entries in order with kind, producer, type and version, and identifiers; axe on the section; later pages after the last entry; a command's answer re-reads the first page; a refused read shown in its own words while the case's actions stay enabled; the empty timeline.
- Hand breaks: 1. the timeline's failed read switches the actions off; 2. a later page read without the cursor; 3. a command's answer does not re-read the timeline; 4. an entry rendered as a link; 5. a producer with no name.

## 5. Implementation record (2026-12-02)

### 5.1 What was built

- `apps/operations/src/lib/cases/timeline.ts` (D-1, D-2), `useTimeline` in `lib/cases/use-case-data.ts` (D-3), `components/cases/timeline-section.tsx` (D-2, D-4), the workspace reads it with the case (`case-workspace.tsx`), the forwarder's `getOpsCaseTimeline`, the e2e case stub's timeline route (checks `limit` and the cursor).

### 5.2 Tests

- Operations app unit 587 (timeline 8, section 4, source scan updated); browser: `timeline.spec.ts` 5, with `cases.spec.ts` and `manual-actions.spec.ts` passing beside it.

### 5.3 Hand breaks (all caught, then restored)

1. Failed timeline read switches actions off: "a refused timeline read ... leaves the case's actions as they were" fails. 2. Later page without the cursor: "later entries are read on request ..." fails. 3. No re-read after a command: "a command's answer reads the timeline again ..." fails. 4. An entry as a link: "holds no form, link or action button" fails. 5. A producer without a name: "names every registered producer" fails. 6. (after review) Later pages kept across a new read of the first page: "shows later pages only with the read of the first page they followed" fails.

### 5.4 Review (HIGH, 2026-12-02)

No blocker. Fixed: M-1 (the later-page rules are pure functions `visibleLater` and `afterLaterPage`, unit-tested, and the browser test refreshes after paging), M-2 (a read that throws ends the loading state and shows the service as unavailable), M-3 (D-0 recorded as a deviation, with a correction note in the requirement), L-4 (a refetch refusal of a later page reads the first page again), L-5 (an empty later page with a cursor set reads the first page again), L-6 (the timeline's notices offer no control), L-7 (a polite status line says how many entries are shown and whether more follow). Accepted: N-8 (a visibility change starts the timeline again from its first page, as D-3 says), N-9 (AC-1 rests on the browser test of a refused read and on `busy` excluding the timeline). Security review: no findings (one read-only operation forwarded; path and query built by the generated client and checked by the server; nothing in URL, storage or reports beyond the closed `timeline_load_failed`).

### 5.5 Notes

- Gap G-OPSW-004-1 is registered in `docs/execution/wave-8/founder-decisions-needed.md` section 25.

**Note 2026-12-30 (D-2, layout only).** The event type, its version, the producing domain and the identifiers stand under "Details for support" of each entry. The line a person reads holds the name and the time. Nothing shown before is removed.
