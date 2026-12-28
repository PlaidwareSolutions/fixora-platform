# FIX-TECH-016 - Phase 1 Plan and Implementation Record (technician: offline mutation queue)

**Requirement:** `docs/requirements/wave-5/FIX-TECH-016.md` (Wave 5, sequence 17 of 23, P1; owner platform (client); app `apps/technician`). Review tier: **HIGH** (privacy and device storage rules: what is kept on the device and when it is sent without a tap), although no server, contract, permission, event or migration changes.
**Branch / worktree:** `req/FIX-TECH-016-offline-queue`, `/Users/nawaz/projects/fixora-wt-tech016`, from `origin/main` at `d3b5f84a` (FIX-TECH-012 merged).
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option. No founder, legal or commercial value is set: no device retention window, no list, no wording of the founder's.
**Server, contract, migration, permission, event:** none. The replay is the normal route (API and Contract Specification section 15, option A), which already performs every check of Client Experience Standard section 13 (F2). The batching endpoint is not added.
**Split:** the requirement is built in parts. **Part 1 (this branch)** is the queue mechanism and the one operation type a recorded decision allows and a server command exists for (D-1). **Later parts** are each gated by a decision or a server record that does not exist yet (section 7); they are not built here.
**Status note (2026-11-30):** Parts 1 and 2 are merged. Parts 3 and 4 are not built for the alpha: OD-TECH-016-01 is decided option A for the alpha (founder round 31; ask again with counsel before the paid pilot), and G-TECH-016-1 and G-TECH-016-2 are ruled "nothing queued" for the alpha by the lead (2026-11-30; revisit points in section 11). The requirement stays IN PROGRESS; nothing in this plan marks it DONE.

## 1. Understanding

A technician in poor connectivity writes a finding and taps Save while the device says it is offline. Today (FIX-TECH-007) the send goes out, fails, and is kept as an unresolved send that is resent only by the person's tap. FIX-TECH-016 lets that tap be **queued**: kept on the device as a pending operation envelope (Client Experience Standard section 13) and **replayed by the app** when the connection is back, with its one idempotency key and the work-order version it was written against, so the server applies it at most once and re-validates it fully. A stale version is a conflict shown to the person with their text kept, never a retry with a new version. Every other technician action keeps its existing behaviour.

### 1.1 Facts from the code (base `d3b5f84a`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | **`recordTechnicianFinding`:** `POST /technician/work-orders/{id}/findings`, body exactly `{expected_version, description, observed_at, supersedes_finding_id}`, `Idempotency-Key` required, `concurrency: expected-version`; answer 200 `WorkOrderCommandResponse` | `apps/api/src/routes/service-execution.ts` | The replay is this route, unchanged |
| F2 | **Every check of CES section 13 runs on every replay:** the route authenticates; `asAssignedTechnician` re-authorizes (the work order's own `ACTIVE` technician via Supply, a live assignment via Fulfillment: one neutral 403), claims the operation id (idempotency inside the domain; the HTTP layer also replays the stored answer for the same key and body and refuses another body), then `requireExpectedVersion` (409 `VERSION_CONFLICT`); `prepareFinding` re-evaluates the domain rules (state, correctable row); the write is audited (`work-order.finding.record`). A child write bumps the work-order version | `domains/service-execution/src/application/commands/context.ts`, `technician-commands.ts` | No server change: the server is the only authority on the outcome |
| F3 | **The finding screen already keeps one unresolved send per job** (key and exact body) in `fixora.technician.finding-intents.v1`, owner-bound, cleared at every sign-out, removed on a definitive answer, 30-day engineering bound; it is "never a queue": resent only by a tap | `lib/job-intents.ts`, `lib/finding-intents.ts`, `components/findings.tsx` | The queue follows the same storage rules and the same "one unresolved send per job" |
| F4 | **`sendFinding`, `settleFinding`, `resolvesFinding`** send a stored key and body and read the answer by code (saved, forbidden, not_now, correction_stale, changed, invalid, key_reused, not_delivered, unconfirmed, failed) | `lib/findings.ts` | The replayer reuses them; it adds only the CES outcome classes |
| F5 | **Screens that refuse offline today, sending and keeping nothing:** scope confirm and start (FIX-TECH-008), scope change and the path (FIX-TECH-009), evidence (FIX-TECH-010), parts (FIX-TECH-011), completion (FIX-TECH-012), profile onboarding | `isOnline()` in each component | Unchanged (none is an allowlisted type) |
| F6 | **The findings screen's "Accept this job" does not check the device's word:** offline, the send goes out, fails, and is kept as an unresolved send | `components/findings.tsx` `accept` | AC-2: accepting is not an allowlisted type; D-9 makes it refuse offline |
| F7 | **The appointment detail already queues two taps on its own screen:** "I'm on my way" and "I've arrived" are written to `fixora.technician.action-intents.v1` while offline and sent on the browser's `online` event while the screen is open, or when it is next opened (FIX-TECH-005 D5, Wave 4, before OD-W5-12 was decided) | `components/appointment-detail.tsx`, `lib/action-intents.ts` | Conflicts with OD-W5-12 A and the requirement's "never queue arrival where policy requires a live assignment". Not changed here: G-TECH-016-3, lead ruling (D-12) |
| F8 | **No server record exists for three of the four spec types:** no notes command; no completion-checklist record (the checklist is the server's evidence minimums, G-TECH-012-2); evidence metadata alone (`requestEvidenceUpload`) is useless without the photo bytes, and its answer carries a signed link that is never persisted (G-TECH-010-2) | `contracts/api/openapi.yaml`; register | D-2 |
| F9 | **Storage access is pinned:** only `pending-intents.ts`, `action-intents.ts` and `job-intents.ts` touch `localStorage` | `lib/source-scan.test.ts` | The queue uses `deviceStorage()` of `job-intents.ts` and names no storage API itself |
| F10 | **The signed-in person** is `user_id` of `getOrganizationMemberships` (FIX-TECH-007 review M1) | `lib/context.ts` | The replayer reads it before sending anything and sends only the owner's entries |

### 1.2 Decisions the requirement depends on (Wave 5 register)

- **OD-W5-12 (decided A, 2026-11-16):** "Only the specification's four operation types queue offline; conflicts on scope, payment, assignment, safety or eligibility always go to review and are never merged silently; local job data clears on sign-out and when the server says the assignment ended; the brief is never cached. The device retention window stays the founder's (FD-14 F-4)." Placeholder for the window: none is assumed.
- **OD-W5-11 (decided A):** technician access ends with the assignment. No server signal says an assignment ended (G-TECH-007-2), so a queued entry for an ended job is answered by the server's neutral 403 on replay and kept as rejected for the person to read and forget; it is never resent.
- **Technician App Specification section 11 and amendment of 2026-11-15:** the four types; the brief is never persisted.

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | **The allowlist (Part 1)** | Exactly one operation type: **`service.record_finding`** (operation version 1, entity `WorkOrder`), the replay of `recordTechnicianFinding` (a new finding or a correction of one). It is the spec's "draft finding updates": the server keeps no draft, a finding is the technician's own correctable record (a correction supersedes it, the earlier one stays in the history), and it is none of the never-queue kinds. The allowlist is a frozen map in `lib/offline-queue.ts`; an envelope of any other type is unreadable (dropped when read, never sent) | An empty allowlist (the decision names finding updates; the requirement would build nothing usable); queueing `acceptWorkOrder` (a state transition, not one of the four types) |
| D-2 | **The other three spec types** | Not queued in Part 1, because nothing server-side takes them: **notes** have no command (G-TECH-016-1); **completion checklist progress** has no record (G-TECH-016-2, with G-TECH-012-2); **evidence metadata** needs the photo held on the device until it can be uploaded, which no register allows (OD-TECH-016-01, privacy, founder; since decided option A for the alpha, section 11) | Queueing the upload request alone (its answer is a signed link that must be used at once and is never persisted; without the photo it achieves nothing); holding photos in IndexedDB now (a device-retention choice of the founder's) |
| D-3 | **The envelope** (CES section 13) | `operation_id` (the `Idempotency-Key`, one per queued tap, never changed), `operation_type`, `operation_version`, `entity_type`, `entity_id` (the work order), `expected_entity_version` (equal to `payload.expected_version`; an entry where they differ is unreadable), `created_at` (ISO, device clock), `payload` (the exact request body), plus `subject_id` (the job's request id, the screen's key), `owner_id`, `correlation_id` and `status` (`QUEUED`, `CONFLICT`, `REJECTED`) with, for the last two, the settled reason. Stored as `{version: 1, operations: [...]}` | A separate store per operation type (the Sync Center needs one list) |
| D-4 | **Device storage and retention** | `localStorage` key `fixora.technician.offline-queue.v1`, through `deviceStorage()` (F9). It holds the technician's own words and ids only: no photo, link, brief, address, name or answer body. The same rules as the job intent stores: owner-bound (another person's entry or one with no owner is deleted when read, never shown or sent), **cleared at every sign-out** through the session's own cleanups, an entry removed once the server committed it or the person forgets it, and the 30-day engineering bound (the key is useless after the server forgets it, FD-14 statement 8), which is not a device retention window. Conflicted and rejected entries are kept with their text until the person forgets it or signs out, so the draft is never lost (AC-3). "When the server says the assignment ended" has no server signal yet (G-TECH-007-2); no window is invented | A founder window (none named); clearing conflicts automatically (loses the draft) |
| D-5 | One unresolved send per job | A job holds at most one queued entry, and none while its finding intent store holds an unresolved send (and the reverse): the second tap is blocked and the existing one is shown. This also keeps a second queued finding from carrying a version the first will make stale | Several queued findings per job (each later one would conflict by construction) |
| D-6 | **When a tap is queued** | Only when the device says it is offline **at the tap** (`isOnline()` false) on an allowlisted action. A send made online whose answer was lost keeps the FIX-TECH-007 behaviour (the unresolved send, "Check with Fixora" by tap). The device's word is a hint: a queued entry is sent the same way whatever the real state of the network | Converting lost answers into queued entries (changes FIX-TECH-007's semantics; can be a later part if wanted) |
| D-7 | **Replay** | `lib/offline-replay.ts`. **Triggers:** the browser's `online` event; the session becoming signed in while the device is online and the queue holds anything; opening the findings screen; the person's "Send now". **Before sending:** only while the session is signed in; the owner is read from the server (F10) and only the owner's `QUEUED` entries are sent, oldest first, one at a time. **Send:** `sendFinding` with the stored key, correlation id and body, unchanged (never a new key, never a new version). **Outcome classes** (API section 15): `saved` is **COMMITTED** (the entry is removed); `changed`, `correction_stale`, `not_now` are **CONFLICT**; `forbidden`, `invalid`, `key_reused`, `failed` are **REJECTED**; `unconfirmed`, `not_delivered` are **RETRYABLE_FAILURE** (the entry stays `QUEUED` and is sent again with the same key at the next trigger; no timer loop). A conflict or rejection is kept and shown; it is never resent. **Single flight** per tab; a second tab sending the same key at once is answered by the server's idempotency (the same stored answer, or "in progress", which is retryable) | A background timer (an endless retry loop, CES section 14 of the app specification); a service-worker Background Sync (FIX-TECH-015 owns the service worker; none exists) |
| D-8 | **The findings screen** | Offline Save on the form: the entry is queued and the screen says "Kept on this device, not sent yet", that it is not a finding until Fixora confirms it, that it will be sent when the connection is back, the text queued, "Send now" and "Forget it on this device". The form is not offered while the entry is unresolved (D-5). The screen follows the queue (a subscription): when a replay commits, the findings are read again and "Finding saved. Fixora confirmed it." is shown; on a conflict, the CONFLICT copy says the job changed before it was sent, nothing was saved, shows Fixora's findings now, and puts the text back into the form (a new save is a new tap: a new key and the version just read); on a rejection, the refusal copy of FIX-TECH-007 for that reason and the text kept. "Forget" removes the entry only (it undoes nothing at Fixora) | A separate queued banner on every screen (the Sync Center, FIX-TECH-017) |
| D-9 | Non-allowlisted actions offline | Every non-allowlisted technician command keeps "nothing sent, nothing kept" (F5). The findings screen's **Accept** joins them: offline, it says the job was not accepted, nothing was sent or kept, and to accept it when the connection is back | Queueing it (not one of the four types) |
| D-10 | Conflict handling | A stale version is answered by the server (409) and becomes CONFLICT; the client compares nothing and merges nothing. Conflicts on scope, payment, assignment, safety or eligibility cannot arise from a finding replay except as the server's refusal (403 for an ended or suspended assignment: REJECTED, kept, shown) | Reapplying with the new version automatically (forbidden: a silent merge) |
| D-11 | The Sync Center (FIX-TECH-017) | Not built. The store exposes `list(ownerId)` (every entry of the owner with its status and time) and `subscribe(listener)`, and the replayer exposes its last outcome per entry, so `/sync` can list pending, conflicted and rejected operations without changing the queue | Building `/sync` now (the next row) |
| D-12 | The appointment's queued taps (F7) | **Not changed in Part 1.** OD-W5-12 A ("only the four types") and the requirement ("never queue arrival where policy requires a live assignment") say en-route and arrival should not queue; FIX-TECH-005 D5 queues them on the appointment screen. Changing a merged Wave 4 behaviour is put to the lead (G-TECH-016-3) with a recommendation, and is Part 2 if the lead rules it out | Removing it silently here (a behaviour change on another requirement's screen, not asked in the brief) |
| D-13 | Observability and copy | Reports: `offline_operation_queued`, `offline_operation_committed`, `offline_operation_conflict`, `offline_operation_rejected` (route, operation type, no text, no ids). Plain words; every unknown outcome says "may or may not"; no time is promised for the send | |

None of D-1 to D-13 is a Constitution section 31 trigger: a client-side store of the same class as the three existing intent stores, replaying an existing route.

## 3. The replay outcome table (`classifyReplay` in `lib/offline-replay.ts`)

| `settleFinding` kind | Class | Entry | Shown |
| --- | --- | --- | --- |
| `saved` | COMMITTED | removed | "Finding saved. Fixora confirmed it." and the server's list |
| `changed`, `correction_stale`, `not_now` | CONFLICT | kept, `CONFLICT` with the reason | "The job changed before your finding was sent" + Fixora's findings now + the text back in the form |
| `forbidden`, `invalid`, `key_reused`, `failed` | REJECTED | kept, `REJECTED` with the reason | the FIX-TECH-007 refusal words + the text |
| `unconfirmed`, `not_delivered` | RETRYABLE_FAILURE | stays `QUEUED` | still "Kept on this device, not sent yet / may or may not" and "Send now" |

## 4. Test matrix mapped to the acceptance criteria

| Acceptance criterion / rule | Tests |
| --- | --- |
| AC-1 Each allowlisted operation queues offline and replays exactly once after reconnect | Browser, **unmocked** `tests/e2e/src/specs/tech-016-offline-queue.spec.ts` (no `page.route`): offline (`context.setOffline`) Save queues and sends NO request; the entry is in device storage with its key; back online, exactly one `POST /findings` with that key; the real read holds exactly one finding with the words; the queue is empty. Unit `lib/offline-replay.test.ts`: one send per queued entry with its stored key and body; a retryable failure keeps it and the next trigger sends the SAME key; a committed entry is not sent again; single flight |
| AC-2 A non-allowlisted operation is refused offline and never queued | Unit `lib/offline-queue.test.ts`: `enqueue` refuses any type outside the allowlist and writes nothing; a stored envelope of another type is dropped, never returned or sent. Unmocked: offline Accept sends nothing and keeps nothing (storage unchanged). Existing offline refusals of scope, scope change, evidence, parts and completion unchanged (their specs). Not met for en-route and arrival until G-TECH-016-3 is ruled (F7) |
| AC-3 A stale-version replay returns a conflict and keeps the local draft | Unmocked: queue offline, then the version moves on the real server (a finding recorded through the real route), back online: one replay, the real 409, the CONFLICT copy, the text back in the form, no second request, nothing saved by it. Unit: `changed` is CONFLICT, kept with the text, never resent |
| AC-4 Pending operations survive reload and are cleared on sign-out | Unmocked: reload while offline shows the queued entry; sign-out empties `fixora.technician.offline-queue.v1`. Unit: owner binding (another person's entry deleted, never sent), sign-out clear through `onSignOut`, the 30-day bound |
| Storage and privacy | Source scans: the queue and replayer touch no storage API directly, hold no link, photo, brief or address field, log nothing; the allowlist is exactly one type |
| Mocked states | `tests/e2e/src/specs/tech-016-offline-queue-states.spec.ts` (contract-guarded mocks): a replay with no answer stays queued and is resent with the same key; a 403 replay is REJECTED with the text kept and is not resent; a second person on the device never sees or sends the first person's entry |

## 5. Open decisions and gaps (registered in `docs/execution/wave-5/founder-decisions-needed.md`)

- **OD-TECH-016-01 (founder, privacy):** may a photo taken while offline be held on the device until it can be uploaded, and for how long? Placeholder: no photo or evidence metadata is kept on the device; offline, the evidence screen sends and keeps nothing (as built). **Decided 2026-11-29, option A for the alpha (founder round 31); ask again with counsel before the paid pilot (section 11).**
- **G-TECH-016-1 (lead, contract):** no server record of a non-authoritative note exists, so none is queued. **Ruled for the alpha: nothing queued** (lead, 2026-11-30; still registered; section 11).
- **G-TECH-016-2 (lead, contract):** no server record of completion-checklist progress exists (G-TECH-012-2), so none is queued. **Ruled for the alpha: nothing queued** (lead, 2026-11-30; still registered; section 11).
- **G-TECH-016-3 (lead ruling):** the appointment detail queues en-route and arrival taps offline (FIX-TECH-005 D5), which OD-W5-12 A and this requirement's never-queue list exclude.

## 6. Out of scope

The Sync Center screen (FIX-TECH-017), the batching endpoint, offline replication of history, the service worker (FIX-TECH-015), any server change, and every Part 2 item below.

## 7. Later parts (not built here)

- **Part 2 (on the lead's ruling of G-TECH-016-3):** the appointment's en-route and arrival taps refuse offline and keep nothing, or are moved onto this queue as allowlisted types if the lead and founder add them; their spec and unit tests change with them.
- **Part 3 (on OD-TECH-016-01; decided option A for the alpha on 2026-11-29, so not built for the alpha; only if the question asked again before the paid pilot allows a photo on the device):** evidence metadata with the photo held on the device under the founder's rule, uploaded on reconnect through a freshly requested link (never a stored one).
- **Part 4 (on G-TECH-016-1 or 2; ruled nothing queued for the alpha on 2026-11-30, so not built for the alpha):** notes or checklist progress, once a server record exists, each as one allowlisted type with its own sender and settle.

## 8. Implementation record (Part 1)

**Built as planned, with one addition during the build:** the replayer keeps, in this tab's memory only, the latest answer per job that no screen has shown (`Replayer.take`), because the app-level trigger (a sign-in) can finish a replay before the findings screen is open; the screen shows that answer once, and the memory is dropped at every sign-out. Found by the unmocked AC-1 journey (a race, the first run passed and the second did not).

**New files:** `apps/technician/src/lib/offline-queue.ts` (allowlist, envelope, store, sign-out clear), `lib/offline-replay.ts` (outcome classes, replayer, triggers), `lib/offline-queue.test.ts`, `lib/offline-replay.test.ts`, `tests/e2e/src/specs/tech-016-offline-queue.spec.ts` (unmocked), `tests/e2e/src/specs/tech-016-offline-queue-states.spec.ts` (mocked, contract-guarded).
**Changed (small, localized):** `lib/app-context.tsx` (the `offline` service, the sign-out clears, the triggers effect), `components/findings.tsx` (offline Save queues, offline Accept refuses, the queued, conflict and refusal states, the subscriptions), `components/findings.test.tsx`, `lib/source-scan.test.ts` (a FIX-TECH-016 block), the register, the technician app specification amendment, the requirement status. No server, contract, generated file, manifest, migration, event or permission changed. Migration 0079 not used.

### 8.1 Test evidence

| Check | Result |
| --- | --- |
| `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test:architecture`, `pnpm contracts:validate`, `pnpm test:contract`, `pnpm events:validate`, `pnpm db:validate`, `check-planning-docs.mjs` | all exit 0 (planning docs: 167 files OK) |
| `pnpm test` | exit 1 twice, both times only `@fixora/domain-marketplace-fulfillment#test`: the property test `visit-allowance.test.ts` timed out at 5 s (7.9 s) under the shared machine's load; that package run alone passes 332 of 332. No file of that package is touched here. Technician app alone: 55 files, 1058 tests passed (1 todo) |
| `pnpm test:integration --concurrency=1` (under the mutex, `fixora_test_tech016`, Redis 13) | exit 0, 56 of 56 tasks |
| Browser, technician project, `tech-016` | 8 of 8 passed (4 unmocked, 4 mocked); `tech-007` regression 25 of 25 passed |

### 8.2 Break-by-hand (committed tree first; each restored with `git checkout -- <file>`; the tree was clean after each)

| Rule broken | Change | Test that failed |
| --- | --- | --- |
| B1 allowlist | `isQueueable` true for any string | `offline-queue.test.ts`: 3 (one type only; non-allowlisted refused and nothing written; stored other type dropped) |
| B2 one key per operation | replay sends a fresh key | `offline-replay.test.ts`: 2 (stored key once; retry with the SAME key) |
| B3 a conflict is never resent | `changed` classed retryable | `offline-replay.test.ts`: 2 (class table; 409 kept, not sent again) |
| B4 owner binding | the owner filter removed | `offline-queue.test.ts` 2 and `offline-replay.test.ts` 1 (another person never sees or sends it) |
| B5 cleared at sign-out | the sign-out clear not registered | browser `tech-016-offline-queue.spec.ts` AC-4 |
| B6 accept not queued offline | the offline refusal of Accept disabled | browser AC-2 |
| B7 an offline Save queues | the queue branch disabled | browser AC-1 |

## 9. Review fix round (lead review of PR #463: two MAJORs, six MINORs)

**Rulings recorded:** D-1's mapping accepted by the lead (the owner is asked to confirm in the next question round; register G-TECH-016-0). G-TECH-016-3 ruled option A: the en-route and arrival taps refuse offline, built as Part 2, not in this pull request. Where this section and sections 2 to 8 disagree, this section wins (D-3's `CONFLICT` and `REJECTED` statuses, D-4's kept conflicts and its 30-day bound, the section 3 "kept" column).

| Item | Change |
| --- | --- |
| MAJOR-1 | Only `QUEUED` entries are stored. Every definite answer removes the entry from the device (committed, conflict, refusal, the neutral 403 of an ended assignment included); the words and the finding they correct go back into the form in the screen's memory only, and the screen says "This device no longer keeps these words ... copy them before you leave or reload this page". A reload after a conflict loses them (accepted by the lead). `settle`, `settledOf`, the `reason` field and the 30-day drop are removed: an unanswered entry waits for an answer, a forget or a sign-out; a late send is safe because the server checks its version |
| MAJOR-2 | `FIX-TECH-016.md` gains "Parts" (Part 1 to 4, AC-2 not met for the two taps until Part 2, stays IN PROGRESS after the Part 1 merge) and per-part acceptance criteria |
| MINOR-1 | A returned draft keeps `supersedes_finding_id` (`draftOfQueued`); the queued view says when the entry is a correction |
| MINOR-2 | `failed` (reached only by `provider_unavailable`, `not_registered`, `account_restricted`: sign-in answers that wrote and refused nothing of the finding) is RETRYABLE_FAILURE: the entry stays queued and the screen says "Fixora could not take it on the last try. It was not saved." |
| MINOR-3 | A replay round records the session (status and epoch) at its start; every request of the round, the command runner's own retries included, goes through a guarded caller that answers "aborted" without sending when the session changed; after each send the answer is neither applied to the queue nor kept in memory if the session changed |
| MINOR-4 | Reading filters to the owner and deletes nothing (others' entries go at sign-out, forget or commit only); one entry per job AND owner; `enqueue` checks storage as it is now, so a second tab's Save for the same job is refused with "Nothing new was kept ... only one can wait at a time", and the new words stay on the page |
| MINOR-5 | Behaviour tests added so the reviewer's mutations fail the unit suite (each checked by hand: M2b 1 failure, M4 1, M7 1, M12 1, M9 1, M16 2; also MAJOR-1 2, MINOR-3 2, MINOR-4 3). The Save, Accept and after-replay decisions moved to pure functions in `lib/offline-findings.ts` (`routeSave`, `routeAccept`, `draftOfQueued`, `shownAfterReplay`) with `offline-findings.test.ts`. **Component-level behaviour tests (a tap on a rendered screen) are not possible without a new dependency**: the app's component tests render static markup in Node (no DOM library), so none was added; the browser specs cover the taps |
| MINOR-6 | Hand-off section in `FIX-TECH-017.md`: a replay that finishes on another screen says nothing until the job's findings screen is opened |
| Note | `profile-onboarding.test.tsx` builds a real inert `offline` stub (`satisfies AppServices['offline']`) |

### 9.1 What is stored, why, and when it is removed (Client Experience Standard section 14)

| Data | Where | Class | Why | Removed when |
| --- | --- | --- | --- | --- |
| A finding saved offline and not yet answered: the words, the finding it corrects, the tap time (`observed_at`, `created_at`), the work-order version, ids (operation, correlation, work order, request, owner) | `localStorage` `fixora.technician.offline-queue.v1` | Pending operation envelope (section 14 "allowed"); sensitive: the technician's free text about a customer's home | It must survive a reload or a closed tab to be sent when the connection is back (journey 7) | Fixora answers it definitively (any answer); the person forgets it; every sign-out (all entries). No time limit; no retention window assumed (FD-14 F-4) |
| The answer of a replay not yet shown, with its envelope (words included) | This tab's memory (`Replayer`) | Same | So the findings screen can show the answer and return the words once | Taken by the screen; sign-out; reload or tab close |
| The returned words of a conflict or a refusal | The screen's memory (the form) | Same | So the draft is not lost (AC-3) | Leaving or reloading the screen (said on the screen) |

Nothing else of the queue is stored: no photo, signed link, brief, address, name or server answer.

**What is on the device after each outcome:** queued (offline Save): one envelope. Committed: nothing. Conflict: nothing (words on the screen only). Refusal (403 ended or suspended, 400, reused key): nothing (words on the screen only). No definite answer (timeout, network, 503, rate limited, signed out mid-send, a sign-in answer): the same envelope, unchanged key and version. Session changed mid-round: the envelope unchanged, nothing applied. Forget: nothing. Sign-out: nothing, anyone's.

### 9.2 Evidence of the fix round

| Check | Result |
| --- | --- |
| Technician unit suite | 56 files, 1078 passed, 1 todo |
| `pnpm typecheck`, `pnpm lint` (0 errors; one pre-existing homeowner warning), `pnpm format:check`, `pnpm test:architecture` (34 passed), `check-planning-docs.mjs` (173 files) | all exit 0 |
| Browser, technician project, `tech-016` (both specs) and `tech-007`, after rebuilding the app and the E2E API at the merged head | 33 of 33 passed |
| Integration | not run (no server change, as asked) |

## 10. Part 2: the appointment's en-route and arrival taps refuse offline (G-TECH-016-3, option A)

**Branch / worktree:** `req/FIX-TECH-016-part2-appointment-taps`, `/Users/nawaz/projects/fixora-wt-tech016b`, from `origin/main` at `918770fd` (Part 1, pull request #463, merged). **Server, contract, migration, permission, event, manifest:** none. **Review tier:** STANDARD (presentation; the only stored-data change is a removal: the Wave 4 queued tap is no longer written, and one left on a device is deleted unsent).

**Sources:** the requirement's Parts section (Part 2 and its acceptance criterion); G-TECH-016-3 (ruled A by the lead on 2026-11-27: both taps refuse offline and keep nothing; a tap already queued by the Wave 4 build is dropped, never sent); OD-W5-12 option A ("only the specification's four operation types queue offline"); the requirement's never-queue list; FIX-TECH-005 D5 (withdrawn by this part); Client Experience Standard sections 12 to 14.

### 10.1 Facts from the code (base `918770fd`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| P1 | **The Wave 4 queue:** `begin` computes `offline = isProgress(action) && !isOnline()`, writes the intent with `offline: true, sent: false`, shows the `queued` phase ("queued on this device", "Try sending now") and sends nothing; a `window` `online` listener sends it while the screen is open; the first load sends a stored `sent: false` intent by itself when the device is online, else shows it as queued; `run` calls `store.markSent` first | `components/appointment-detail.tsx` (`isProgress`, `begin`, the `online` effect, the first-load branch `if (!stored.sent)`, `run`) | All of it is removed |
| P2 | **The store's offline fields:** `ActionIntent.offline` and `.sent`, `markSent`, `begin(..., offline)`; an entry without the fields reads as sent | `lib/action-intents.ts` | The fields and `markSent` are removed; a stored entry with `sent: false` (a Wave 4 queued tap) is never returned and is deleted |
| P3 | **The display of an offline tap:** `queuedAt` on the `unconfirmed` and `settled` phases, the `queued-refused-note` and `queued-confirmed-note`, the `queued` phase and its announcement | `components/appointment-detail.tsx` | Removed (no tap is made offline any more) |
| P4 | **The online "lost answer" path is separate:** a send made online whose answer was lost keeps the intent (same key, same body), shows "We could not confirm ...", and is resent only by "Check with Fixora" (FIX-TECH-005 D7) | `run`, `handlers.check`, the first-load `unconfirmed` branch | Unchanged |
| P5 | **"Accept this job" on the findings screen** refuses offline through the pure `routeAccept` with the copy "This device is offline, so the job was not accepted" / "Nothing was sent and nothing is kept on this device. Accepting needs a connection to Fixora: accept the job when you are back online." | `lib/offline-findings.ts`, `components/findings.tsx` | The wording family for Part 2 |
| P6 | **Other technician writes while the device says it is offline** (inventory, section 10.4) | every component under `apps/technician/src/components` | Only the job-offer acceptance shares the effect of the Wave 4 queue and is on the never-queue list |

### 10.2 Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| P2-1 | The two taps offline | "I'm on my way" and "I've arrived" tapped while the device says it is offline send nothing and keep nothing: the decision is the pure `routeAppointmentTap(action, online)` in a new `lib/offline-taps.ts` (`refuse_offline` for `en_route` and `arrived` when offline, else `send`), applied in `begin` BEFORE `store.begin`. The screen shows a `refused_offline` state in place: the appointment and its server-allowed buttons stay, a focused notice says "This device is offline, so you were not marked on your way" (or "... marked as arrived"), "Nothing was sent and nothing is kept on this device. This needs a connection to Fixora: tap it again when you are back online.", announced in the live region | Queueing them on the Part 1 queue (not one of the four types; arrival is on the never-queue list); a disabled button while offline (the device's word is a hint and can change at any moment; the tap is refused only at the tap) |
| P2-2 | Reconnecting | Nothing is sent when the device comes back: the `online` listener is removed and nothing is held to send. The person taps again online, which is a new tap with a new key | Sending on reconnect (that is the queue) |
| P2-3 | **A tap queued by the Wave 4 build** (stored with `sent: false`) | Never sent. `readAll` never returns it (so `get`, `begin` and `run` cannot see it) and every write omits it, so the first write of any screen deletes it. The appointment screen also removes the one of its appointment at load through `store.dropQueuedTap(subjectId)` (returns its action, deletes it) and says so: "An earlier version of this app kept your <tap> on this device while it was offline. It was not sent to Fixora and is no longer kept. If it still applies, tap it again." The appointment is then shown as Fixora holds it, with its buttons | Sending it once on upgrade (it would arrive late with the server's time, and is what the ruling forbids); deleting it without a word (the person believed it was waiting) |
| P2-4 | A Wave 4 tap made offline and already sent (`offline: true, sent: true`) | An ordinary unresolved send: it was sent, so it is "We could not confirm ..." with "Check with Fixora" (same key, same body), as P4. The "you tapped this while offline" note goes with the flag | Dropping it (it may have reached the server; the same-key check is the honest answer) |
| P2-5 | Online behaviour | Unchanged: a tap online is stored before the send (key and empty body), sent once, pending until the server answers, a lost answer is "not confirmed" and checked with the same key; reschedule and cancel unchanged | |
| P2-6 | **The job-offer acceptance** (P6, never-queue list: "job acceptance where an offer may have changed") | Refuses offline: the pure `routeOfferResponse(action, online)` (`refuse_offline` for `accept` when offline) is applied before `store.begin`; the screen shows a settled `accept_offline` result in the Part 1 wording ("This device is offline, so the job was not accepted" / "Nothing was sent and nothing is kept on this device. Accepting needs a connection to Fixora: accept the job when you are back online.") with the offer and its buttons. The online path is unchanged. **Corrected by the review fix round (10.7, MAJOR-1):** a stored accept or decline is no longer sent by itself on the next load (FIX-TECH-003 D6's resend on load is withdrawn); it is "not confirmed" and only the person's "Check with Fixora" sends it, with the same key, after reading the offer again and only while it is still offered | Leaving it (today an offline accept is attempted, fails, is kept and is sent by itself the next time the offer is opened: the effect of the Wave 4 queue on a never-queue action) |
| P2-7 | Everything else found (section 10.4) | Registered, not changed: G-TECH-016-4 | Changing actions not on the never-queue list without a ruling |

**P2-3 amended (2026-12-28, technician follow-ups):** a queued tap of another visit was erased without a word by the first write of any screen. A write now keeps every queued tap as it is, still never returned and never sent; `dropQueuedTap` removes only the tap of the visit being opened, and that screen names it.

### 10.3 Test matrix

| Rule | Tests |
| --- | --- |
| Part 2 AC: both taps offline send nothing and keep nothing | Unit `lib/offline-taps.test.ts` (the decision table). Browser **mocked** `tech-005-enroute.spec.ts` "offline taps refuse" (each tap offline: the refusal, zero POSTs, no stored intent; back online and the `online` event: still zero POSTs). Browser **unmocked** `tech-016-appointment-taps.spec.ts` (no `page.route`; `seedVisit`): offline en-route refused, zero POSTs, nothing stored; back online, zero POSTs and the server's appointment unchanged; the same for arrival after a real online en-route |
| Part 2 AC: a Wave 4 queued tap is dropped, never sent | Unit `action-intents.test.ts` (a `sent: false` entry is never returned, `dropQueuedTap` returns and deletes it, any write deletes all of them, an `offline: true, sent: true` entry reads as an ordinary intent). Mocked and unmocked: a seeded Wave 4 entry, the screen opened online, the notice, zero POSTs, the entry gone, the server unchanged; the next tap online is a new key |
| Online unchanged | The existing `tech-005` round-trip and lost-answer tests (the second asserts the same key on the check); unmocked: a real online en-route and arrival after the refusals |
| Offer acceptance offline (P2-6) | Unit `offline-taps.test.ts`; component `job-offer-detail.test.tsx` (the `accept_offline` result); mocked `tech-003` (offline accept: zero POSTs, nothing stored, back online and a reload: zero POSTs); unmocked in `tech-016-appointment-taps.spec.ts` (a real offer stays `OFFERED`) |
| Pins | `source-scan.test.ts`: the appointment screen has no `online` listener, no `markSent`, no `queued` phase; `routeAppointmentTap(action, isOnline())` precedes `store.begin(` in `begin`; the offer screen's refusal precedes `store.begin(`; the action intent store writes no `offline` or `sent` field |

### 10.4 Inventory of technician writes while the device says it is offline (base `918770fd`)

| Screen and action | Offline today | Never-queue list | Part 2 |
| --- | --- | --- | --- |
| Appointment: "I'm on my way", "I've arrived" | Queued, sent on reconnect or next open (FIX-TECH-005 D5) | Arrival yes; en route by the ruling | **Fixed** (P2-1 to P2-4) |
| Job offer: Accept | Sent, fails, kept, sent by itself the next time the offer is opened (FIX-TECH-003 D6) | Yes ("job acceptance where an offer may have changed") | **Fixed** (P2-6) |
| Job offer: Decline | As Accept | No | Registered (G-TECH-016-4); **fixed in the review fix round** by the lead's ruling: no offer response is sent without a tap (10.7) |
| Appointment: Reschedule, Cancel | Sent, fails, kept as "not confirmed", resent only by the person's tap | No | Registered (G-TECH-016-4) |
| Availability: Save | As Reschedule | No | Registered (G-TECH-016-4) |
| My jobs: Set the visit time | As Reschedule | No | Registered (G-TECH-016-4) |
| Invitation acceptance | Sent, fails, nothing auto-resent | No | Registered (G-TECH-016-4) |
| Findings: Accept this job | Refuses (Part 1 D-9) | Yes | Unchanged |
| Findings: Save | Queued (Part 1, allowlisted) | No | Unchanged |
| Scope, scope change, evidence, parts, completion, profile onboarding | Refuse, nothing sent or kept | Scope and completion yes | Unchanged |

### 10.5 Out of scope

Parts 3 and 4; the Sync Center; any server or contract change; the actions registered under G-TECH-016-4.

### 10.6 Implementation record (Part 2)

**Built as planned.** New: `apps/technician/src/lib/offline-taps.ts` (`routeAppointmentTap`, `routeOfferResponse`) and `lib/offline-taps.test.ts`; `tests/e2e/src/specs/tech-016-appointment-taps.spec.ts` (unmocked). Changed: `lib/action-intents.ts` (the `offline` and `sent` fields, `markSent` and `begin`'s offline argument removed; `isQueuedTap`, `dropQueuedTap`; `readAll` skips a Wave 4 queued tap, so every write deletes it), `components/appointment-detail.tsx` (the `queued` phase, `queuedAt`, the review and time notes, `queuedRef`, the self-send at load and the `online` listener removed; the `refused_offline` phase and the `dropped` notice added), `components/job-offer-detail.tsx` (the offline refusal of Accept), their component tests, `lib/action-intents.test.ts`, three test fixtures that carried the removed fields, `lib/source-scan.test.ts` (a Part 2 block), `tech-005-enroute.spec.ts` (the Wave 4 queue tests replaced), `tech-003-accept-decline.spec.ts` (one mocked test), the register (G-TECH-016-3 built, G-TECH-016-4 new), the technician app specification amendment, the requirement's Parts section, a dated note on FIX-TECH-005 D5. No server, contract, generated file, manifest, migration, event or permission changed.

| Check | Result |
| --- | --- |
| `pnpm build`, `pnpm typecheck`, `pnpm lint` (0 errors; the one pre-existing homeowner warning), `pnpm format:check`, `pnpm test:architecture` (34 passed), `pnpm contracts:validate`, `pnpm test:contract`, `pnpm events:validate`, `pnpm db:validate`, `check-planning-docs.mjs` (177 files) | all exit 0 |
| `pnpm test` (and `turbo run test --continue`) | exit 1: 81 of 82 tasks; the one failure is `@fixora/domain-marketplace-fulfillment#test`, the property test `visit-allowance.test.ts` timing out at 5 s under the shared machine's load (the same flake as Part 1); that package alone passes 333 of 333. Technician app: 59 files, 1114 passed, 1 todo |
| `pnpm test:integration --concurrency=1` (under the mutex, `fixora_test_tech016b`, Redis 13) | exit 0, 57 of 57 tasks |
| Browser, technician project, `tech-003 tech-004 tech-005 tech-007 tech-016 tech-020 ful-008` (clean build, ports 5640 to 5646, `fixora_test_tech016b_e2e`) | 115 of 115 passed |

**Break-by-hand** (committed tree first; each restored with `git checkout`; the tree was clean after each):

| Rule broken | Change | Test that failed |
| --- | --- | --- |
| B1 the taps refuse offline | `routeAppointmentTap` always `send` | `offline-taps.test.ts` (1) |
| B2 a Wave 4 queued tap is never returned | `readAll` keeps `sent: false` entries | `action-intents.test.ts` (3) and the source scan (1) |
| B3 a Wave 4 queued tap is deleted and said so | `dropQueuedTap` a no-op | `action-intents.test.ts` (1); browser `tech-005` and unmocked `tech-016-appointment-taps` Wave 4 tests (1 each) |
| B4 the refusal comes before anything is stored or sent | the screen reads `true` for the device's word | source scan (1); browser `tech-005` both offline-tap tests and unmocked `tech-016-appointment-taps` first test |
| B5 accepting an offer refuses offline | `routeOfferResponse` always `send` | `offline-taps.test.ts` (1); browser `tech-003` offline test (the unmocked offer test was skipped in that run because its serial describe stopped at B3's failure) |
| B6 nothing is sent on reconnect | an `online` listener added to the screen | source scan (1) |

### 10.7 Review fix round (lead review of pull request #477: one MAJOR, two MINORs)

**Rulings recorded:** fixing the offer acceptance belongs in Part 2 (confirmed). G-TECH-016-4, offer responses: no offer response is ever sent without a tap, decline included; the rest of that list stays as registered. Where this section and 10.1 to 10.6 disagree, this section wins.

| Item | Change |
| --- | --- |
| MAJOR-1 | `reconcile` (resend on load) is replaced by two pure functions in `lib/offer-actions.ts`: `onLoadStep` (no send variant: `none`, `unconfirmed`, `confirm_accepted`, `confirm_declined`, `clear`) and `onCheckStep` (`send` only while the offer read just now is `OFFERED`). Opening the offer with a stored accept or decline (an older build's offline attempt, or an online send whose answer was lost) shows "We could not confirm ..." with "Check with Fixora" and sends nothing; the check reads the offer again and sends the SAME key only if it is still offered; an accept the server already holds as `ACCEPTED` is confirmed by the read (the assignment as revealed), a decline already `DECLINED` likewise, anything else clears the stored response and shows the server's state, nothing sent. A failed re-read sends nothing and keeps the response. Tests: `offer-actions.test.ts` (stored accept, stored decline, already accepted by this technician, offer gone or changed, nothing stored; no send step on load for any state); `job-offer-detail.test.tsx` (the unconfirmed state on opening takes no focus); source scan (the load effect calls no `run(` or sender; the check reads before it decides and decides before it sends); `tech-003` mocked (a stored decline: nothing on opening, a withdrawn offer cleared unsent on the check, an open one sent once with the same key) and real (AC-3: a reload sends nothing, the check sends the stored key once; a committed accept is confirmed by the read with no POST) |
| MINOR-2 | A repeated offline refusal moves focus and is announced again: each refusal carries a counter (`seq`) that is part of the focus key (`focusKeyOf`, exported, both screens), and the live-region text toggles a trailing no-break space between refusals so the text changes. Tests: component tests on both screens; `tech-005` (a second offline tap refocuses the refusal and changes the region's raw text) |
| MINOR-3a | `dropQueuedTap` returns `{action, removed}`; `removed` is false when the device refused the write. The notice then says "It was not sent to Fixora. This device would not let the app remove it, but the app will never send it." The entry is still skipped on every read |
| MINOR-3b | A Wave 4 queued tap of ANOTHER appointment is deleted silently by any write of any screen (the store writes only what it reads, and it never reads such an entry). Accepted: its appointment says nothing when next opened, and nothing is ever sent |
| MINOR-3c | The notice is kept on the "not confirmed" state too: the load decision is the pure `loadedDetail(appointment, store)`, which the screen calls as `show(loadedDetail(appointment, store))` |
| Tests (M8) | The reviewer's mutation M8 (the notice not wired at load) now fails the unit suite: `loadedDetail` is behaviour-tested over a real store on memory storage (3 tests fail under M8, checked by hand). The tap decision is the pure `startTap(store, subjectId, action, payload, online)`, behaviour-tested (an offline progress tap stores nothing; reschedule and cancel unchanged; a different unresolved response blocks); the scans stay |

**Old build still open in a tab (recorded, nothing built).** A tab that loaded the Wave 4 build before this one is deployed keeps running the old code until it is reloaded or closed: it can still send a tap it queued, on the browser's `online` event or when it opens that appointment through in-app navigation. The technician app has no service worker or update prompt (FIX-TECH-015 owns that), so nothing tells such a tab to reload; a full navigation or reload loads the new build, which then deletes any queued tap left in storage unsent. A tap sent by an old tab is the normal route: the server re-checks the actor, the live assignment and the state, and stamps its own time. **Note 2026-11-29 (FIX-TECH-015 D7):** builds from FIX-TECH-015 on have a service worker: when a newer build takes control of a tab from another tab, the tab says so, offers the reload and sends nothing from the offline queue by itself (the replay gate); a tab of a build before FIX-TECH-015 has no worker and stays as described above.

**Mutations checked by hand (committed tree, each restored):** M8 (notice not wired in `loadedDetail`): 3 unit failures. Load sends (`onLoadStep` answers send): 2. Check sends whatever the state: 2. `seq` out of the focus key: 1. `removed` always true: 1. Notice left off the unconfirmed state: 1. `startTap` stores before refusing: 2 (unit and scan). Browser: the offer load effect calling `run` for a stored response: `tech-003` mocked MAJOR-1 test and real AC-3 test fail.

**Evidence:** technician unit suite 61 files, 1148 passed, 1 todo; `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test:architecture` (34 passed) and `check-planning-docs.mjs` (178 files) all exit 0; browser, technician project, `tech-003 tech-005 tech-016` (both specs), clean build at the merged head, ports 5640 to 5646: 44 of 44 passed.

## 11. Decisions of founder round 31 and lead rulings (recorded 2026-11-30; hand-off for Parts 3 and 4)

No code changes with this section. It records what Parts 3 and 4 wait on now and when they are looked at again.

| Item | Kind | What it says | Ask again or revisit |
| --- | --- | --- | --- |
| OD-TECH-016-01 | Owner decision, founder round 31 (2026-11-29), `docs/01-business/founder-decisions/founder-round-31.md` | "option A for the alpha. Photos are added only while online; nothing of a photo is kept on a technician's device. To be asked again, with counsel, before the paid pilot." | Before the paid pilot, with counsel |
| G-TECH-016-1 | Lead ruling (session A, 2026-11-30) | No notes queue for the alpha. No Service Execution note record exists and none is added now; the offline allowlist stays `service.record_finding` only | Together with OD-TECH-016-01, before the paid pilot |
| G-TECH-016-2 | Lead ruling (session A, 2026-11-30) | No checklist-progress queue for the alpha. It stays tied to G-TECH-012-2 (the founder's list of checklist items), which is not answered | When G-TECH-012-2 is answered |

The two lead rulings are product mechanics under the owner's adopt-and-report rule. They are not owner decisions and they may be reopened. G-TECH-016-1 and G-TECH-016-2 stay registered in `docs/execution/wave-5/founder-decisions-needed.md`, marked "ruled for the alpha: nothing queued", not closed.

**Hand-off.** If OD-TECH-016-01 is answered otherwise before the paid pilot, Part 3 is planned then (section 7). If G-TECH-016-1 or G-TECH-016-2 is reopened, Part 4 needs a server record first (a Service Execution note command, read and audit; or the checklist items of G-TECH-012-2). Any type added to the allowlist also adds its Sync Center rows (FIX-TECH-017 plan, hand-off H-1). The per-criterion status is in the requirement's Parts section ("Where the criteria stand once Part 2 merges").
