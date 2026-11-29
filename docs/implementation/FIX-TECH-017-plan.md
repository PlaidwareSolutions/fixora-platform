# FIX-TECH-017 - Phase 1 Plan and Implementation Record (technician: reconnect and conflict Sync Center)

**Requirement:** `docs/requirements/wave-5/FIX-TECH-017.md` (Wave 5, sequence 18 of 23, P1; owner platform (client); app `apps/technician`). Review tier: **HIGH** by the lead's rule for this lane (the replayer, which decides what is sent and what the tab keeps in memory, gains a log and a re-arm), although nothing new is stored on the device and no server, contract, permission, event, route or migration changes.
**Branch / worktree:** `req/FIX-TECH-017-sync-center`, `/Users/nawaz/projects/fixora-wt-tech017`, from `origin/main` at `681d1505` (FIX-TECH-016 Parts 1 and 2 merged).
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option. No founder, legal or commercial value is set: no retention window, no list of codes, no support contact, no wording of the founder's.
**Server, contract, migration, permission, event, manifest:** none. The screen reads two operations the app already calls (`getOrganizationMemberships`, `getTechnicianFindings`) and sends only what FIX-TECH-016 Part 1 already sends (the replay of a queued finding, on the person's "Send now").
**Split:** none. The requirement is built whole for what exists; what is left to FIX-TECH-016 Parts 3 and 4 is stated in section 0 and fails closed.

## 0. What is left to FIX-TECH-016 Parts 3 and 4 (lead ruling, session A, 2026-11-29)

FIX-TECH-016 Parts 3 and 4 are not built and FIX-TECH-016 stays IN PROGRESS. The Sync Center lists **only what actually exists on the device or in this tab's memory**:

- **Listed:** findings queued offline (`service.record_finding`, the one allowlisted type), the unresolved sends every screen already keeps as "not confirmed" (seven stores, section 1.1 F4), and the answers of replays this tab received (conflicts, refusals, confirmations; memory only).
- **Left to Part 3 (OD-TECH-016-01, founder, privacy):** photos or evidence metadata waiting on the device. Nothing of a photo is kept on the device, so the Sync Center has no "pending upload" row, no upload progress, no retry of an upload and no count of photos. The requirement's "pending upload" is therefore empty by construction, and the screen never draws a placeholder row or a "photos: 0" line for it.
- **Left to Part 4 (G-TECH-016-1, G-TECH-016-2):** notes and completion-checklist progress. No such type is queued, so none is listed and no placeholder is drawn.
- **Fails closed:** the Sync Center reads the queue through `OfflineQueue.list`, which returns only allowlisted, well-formed entries (FIX-TECH-016 D-1); an entry of any other type is never returned, so a later type cannot appear here until its part adds it to the allowlist and its own sender. When Part 3 or 4 adds a type, it adds its row here (hand-off, section 8).

## 1. Understanding

A technician whose work did not reach Fixora must see it in one place: what is waiting to be sent, what was sent but has no answer, and what Fixora answered with a conflict or a refusal, with the words kept, Fixora's current state, a way to review and a person to ask. Today each screen shows only its own job's unresolved send, and a replay answer that arrives on another screen says nothing until the job's findings screen is opened (FIX-TECH-016 hand-off).

### 1.1 Facts from the code (base `681d1505`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | **The queue** holds only `QUEUED` entries of the allowlisted type, owner-bound; `list(ownerId)` (oldest first), `get`, `remove`, `hasAny`, `subscribe`; cleared at every sign-out; another person's entry is filtered on read, never deleted then | `lib/offline-queue.ts` | Listed as is; the Sync Center adds nothing to it |
| F2 | **The replayer** sends the owner's entries one at a time with the stored key and body, on the browser's `online` event and at sign-in (app level), on opening the findings screen and on "Send now". Every definite answer removes the entry; a conflict's or refusal's words live in this tab's memory only, in `unseen` (one per job, taken once by the findings screen), dropped at sign-out and reload. `onResult` notifies listeners | `lib/offline-replay.ts`, `lib/app-context.tsx` | An answer that arrives while the person is elsewhere is held until taken; nothing tells them (hand-off) |
| F3 | **The owner** is the server's `user_id` of `getOrganizationMemberships` (FIX-TECH-007 review M1); the session holds no person id | `lib/context.ts`, `lib/findings.ts` `findWorkOrder`, `packages/auth-client/src/session.ts` | Offline, after a reload, no owner can be named (G-TECH-017-1) |
| F4 | **Unresolved sends ("not confirmed") are kept in seven stores**, each resent only by the person's tap: the job intent stores `finding-intents` (record, accept), `scope-intents` (confirm, start), `scope-change-intents` (request, path), `part-intents` (record), all owner-bound and cleared at sign-out; `action-intents` (reschedule, cancel, availability, en route, arrived, profile start and submit, visit time) and `offer-intents` (accept, decline), keyed by subject, **not bound to a person and not cleared at sign-out** | `lib/job-intents.ts`, `lib/*-intents.ts`, `lib/action-intents.ts`, `lib/pending-intents.ts`, `lib/app-context.tsx` | The Sync Center lists all of them; the last two cannot be tied to a person (G-TECH-017-2) |
| F5 | **No store has a list method**: `get(subjectId, ...)` only | the stores | Read-only `list` added (section 2, S-4); `JobIntentStore`'s owner read keeps its existing rule (another person's entry is deleted when read) |
| F6 | **A Wave 4 queued tap** (`sent: false`) is never returned by the action intent store and is deleted at the next write; it is never sent (FIX-TECH-016 Part 2) | `lib/action-intents.ts` | Not listed: by ruling it is not an unsynced item (it will never be sent) |
| F7 | **The findings screen** shows a replay answer taken from `unseen` (`take`), puts a conflict's words back into an empty form, and shows Fixora's findings read again | `components/findings.tsx` | "Review" re-arms `unseen` for that job, so the job's own screen does the reapply (a new tap, a new key) |
| F8 | **Refusals are neutral:** one 403 for an ended, suspended or foreign assignment; `not_now` is the work order's state refusing a finding; the client cannot tell what changed in a version conflict | `lib/findings.ts` `settleFinding`; register G-TECH-007-2 | The client never names the cause; it fails closed toward a person (section 2, S-7) |
| F9 | **No `/sync` route exists**; no support contact is registered beyond "Ask your company or Fixora support" (FIX-TECH-014 D-8) | `lib/routes.ts`; `components/credentials.tsx` | New route; that wording and the correlation id as the reference |
| F10 | **Storage access is pinned** to `pending-intents.ts`, `action-intents.ts` and `job-intents.ts` | `lib/source-scan.test.ts` | The Sync Center names no storage API |

### 1.2 Decisions the requirement depends on

- **OD-W5-12 (decided A):** only allowlisted types queue; conflicts on scope, payment, assignment, safety or eligibility always go to review, never merged silently; local job data clears on sign-out; no device retention window assumed (FD-14 F-4). Placeholder in force: nothing new is kept on the device.
- **OD-W5-11 (decided A):** access ends with the assignment; a replay for an ended job is the neutral 403.
- **FIX-TECH-016 rulings:** G-TECH-016-0 (the finding replay stands for "draft finding updates", owner to confirm), G-TECH-016-3 and G-TECH-016-4 (no offer response or appointment tap sent without a tap), MAJOR-1 (nothing refused or conflicted stays on the device).

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| S-1 | Where | **`/sync`** (protected), "Sync" in the main navigation (one list item in `app-shell.tsx`, rendered by its own component), as section 5 of the specification names it | A panel on `/home` only (not reachable from a job screen) |
| S-2 | **What is listed (no unsynced item hidden)** | Four groups, each with its time (`whenUtc`, UTC, labelled) and its job or screen: (1) **Not sent yet**: the owner's queued findings with their words; (2) **Sent, not confirmed by Fixora**: every unresolved send of the seven stores, each named in plain words with a link to the screen where "Check with Fixora" is; (3) **Needs your review**: the conflicts and refusals this tab received; (4) **Confirmed by Fixora**: the commits this tab received. Each group is drawn only when it holds something; an empty page says nothing is waiting. No row for photos, notes or checklist progress (section 0) | Showing only the queue (hides the "not confirmed" sends that are just as unsynced) |
| S-3 | **What is sent** | Only **"Send now"** on the queued group, which calls the Part 1 replayer (`replay()`: the stored key and body, unchanged). It refuses at the tap while the device says it is offline ("Nothing was sent"). Opening the page sends nothing; the page adds no trigger. The "not confirmed" sends are never sent from here: the person opens their screen and taps "Check with Fixora" there | An automatic replay on opening the page (a send without a tap the Part 1 triggers do not already make); a "Check all" button (would send seven kinds of command from one tap, outside each screen's own confirmation) |
| S-4 | **Store reads** | Read-only `list` methods: `JobIntentStore.list(ownerId)` (through its owner read, so its rule is unchanged), `JobIntentStore.hasAny()`, `ActionIntentStore.list()`, `IntentStore.list()` (offers). They return what `get` would, for every subject; nothing is written that `get` would not write | Reading `localStorage` from the screen (breaks F10) |
| S-5 | **The owner** | Read from the server on open (`getOrganizationMemberships`, through the session's renewal: the reauthentication step). When that read fails, the owner the replayer or this page last read **in this session** is used (memory only, dropped at sign-out and when the session's person changes); the page then says Fixora could not be reached and this is what the device holds. With no owner at all (offline after a reload) the owner-bound groups are not drawn and the page says this device holds work it cannot show until Fixora says who is signed in (G-TECH-017-1); the two person-free stores are still listed | Trusting a person id stored on the device (the owner is the server's word, FIX-TECH-007 M1) |
| S-6 | **Replay answers on any screen** (hand-off) | The replayer keeps, in this tab's memory only, a **log** of every definite answer (`answers()`): for a conflict or refusal the words as Part 1 already holds them; for a commit no words. The navigation item shows "Sync (n to review)" while the log holds conflicts or refusals, and a polite live region in it announces each new answer on whatever screen is open. The log is dropped at sign-out, on reload, and an entry when the person removes it (an in-place confirmation, because the words exist nowhere else). Retryable tries are noted per entry ("may or may not") and cleared when the entry leaves the queue | Storing the answers on the device (MAJOR-1 of FIX-TECH-016 forbids it); a toast that disappears (an answer must not be missable) |
| S-7 | **Conflict review (Client Experience Standard section 26)** | For each conflict or refusal: what happened in the Part 1 words; **Fixora's current state**, read fresh (`getTechnicianFindings` of that work order: Fixora's findings now and whether Fixora takes a finding on the job now), never compared or merged with the draft; the **words kept** (memory only, said so). **Reapply/review** ("Put my words back on the job's screen"): offered only for `changed`, `correction_stale` and `invalid`, and only when that fresh read says Fixora takes a finding now (`can_record_finding` exactly true); it re-arms the answer for the job's findings screen and opens it, where the words go back in the form and a Save is a new tap with a new key and the version just read. **Escalation:** every entry shows the support path ("Ask your company or Fixora support") with the operation's correlation id as the reference; for `forbidden` (assignment or eligibility), `not_now` (the work order's state), `key_reused`, or when no reapply is offered, it is the only path offered and is worded so ("A person needs to look at this"). Because a version conflict cannot say what changed, its entry also says not to save again before asking when the change may concern the scope, the price or who is assigned | Reapplying automatically with the new version (a silent merge); hiding the refusal's words (the draft must be kept) |
| S-8 | Accessibility and copy | Headings per group, lists, the live region in the navigation, the page's own live region for "Send now" and removal; tones never by colour alone; plain words; every unknown outcome says "may or may not"; no time promised; axe in both browser specs and 360 px | |
| S-9 | Observability | Reports `sync_center_viewed`, `sync_send_now`, `sync_review_reapply`, `sync_answer_removed` (route only; no text, no ids) | |

None of S-1 to S-9 is a Constitution section 31 trigger: one client screen over existing reads and the existing replay; nothing new on the device.

## 3. What is kept, and where (Client Experience Standard section 14)

Nothing new on the device. In this tab's memory only, dropped at every sign-out and on reload: the replay log (S-6; a conflict's or refusal's words as Part 1 already holds them in `unseen`, plus ids, the time and the answer kind), the last retryable try per queued entry, and the last owner read in this session (S-5). The fresh reads of S-7 are component state.

## 4. Test matrix mapped to the acceptance criteria

| Acceptance criterion / rule | Tests |
| --- | --- |
| AC-1 Every pending operation appears and clears on commit | Unit `lib/sync-center.test.ts`: every kind of every store is listed with its link and words; the Wave 4 queued tap is not; nothing of another person in owner-bound stores. Unit `lib/offline-replay.test.ts`: the log records each definite answer, a commit with no words. Browser **unmocked** `tech-017-sync-center.spec.ts`: a finding queued offline appears on `/sync` with its words and nothing is sent; back online, the app replays it once; `/sync` then lists it under "Confirmed by Fixora" and no longer as waiting; the server holds one finding. Mocked: an unconfirmed finding send, a reschedule and an offer accept kept by their stores are listed with links; nothing is sent by opening the page |
| AC-2 A conflict shows current state, keeps the draft and offers review | Unmocked: queued offline, the job moved on through the real route, back online on `/sync`: the real 409, the entry under "Needs your review" with the words, Fixora's findings now (the other finding), "Put my words back" opens the findings screen with the words in the form; zero further sends. Unit `reviewOf` |
| AC-3 A conflict on scope or assignment cannot be resolved without a server decision | Unit `reviewOf`: `forbidden` and `not_now` never offer a reapply; `changed` offers it only when the fresh read says Fixora takes a finding now. Mocked: a 403 replay: no reapply control, the support path with the reference; a 409 with `can_record_finding` false: no reapply. The page sends nothing but "Send now" (request counts) |
| No unsynced item hidden | Unit: with no owner, the page states the owner-bound work it cannot show; mocked spec: offline reload |
| Hand-off: answers on any screen | Mocked: an answer arriving while `/schedule` is open: the navigation shows "to review" and the live region announces it |
| Rules | Source scans: the Sync Center files name no storage API, no timer, no console; call only the two reads; send only through `replayer.replay`; no `enqueue`; no placeholder row for photos, notes or checklist |

## 5. Open decisions and gaps

- **G-TECH-017-1 (lead, engineering):** offline after a reload, the app cannot name the signed-in person (the owner is the server's word), so the Sync Center cannot show the owner-bound work's details; it says this device holds work it cannot show yet, and lists the person-free stores. Remedy, if wanted: a signed statement of the person the client can check offline; owner: the lead.
- **G-TECH-017-2 (lead, privacy):** the action and offer intent stores (F4) are not bound to a person and are not cleared at sign-out (FIX-TECH-003 and FIX-TECH-004, before OD-W5-12); the Sync Center lists them for whoever is signed in on the device, with their kind, time and a link only (the linked screen reads the server, which refuses another person's record). Remedy: bind them to the owner and clear them at sign-out like the job intent stores; owner: the lead.

No founder decision is opened.

## 6. Out of scope

FIX-TECH-016 Parts 3 and 4 (section 0); the service worker and update behaviour (FIX-TECH-015); operations workbench views (Wave 8); any server or contract change; changing any screen's own send behaviour (G-TECH-016-4 stays as registered).

## 7. Implementation record

Written after the build (below).
