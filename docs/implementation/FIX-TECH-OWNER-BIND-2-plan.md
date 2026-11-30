# FIX-TECH-OWNER-BIND-2 - Phase 1 Plan and Implementation Record (technician: the job-intent sends gated by the signed-in person, renewal retry included)

**Gap:** G-OWNER-BIND-2, `docs/execution/wave-5/founder-decisions-needed.md` (lead item, engineering; lead ruling, session A, 2026-11-29). No requirement row. It extends FIX-TECH-OWNER-BIND (`docs/implementation/FIX-TECH-OWNER-BIND-plan.md` section 8 MINOR-1, section 9 MINOR-1, section 10) from the five screens to the four job-intent screens. Review tier: **HIGH** (what is sent to the server and under whose session).
**Branch / worktree:** `fix/tech-owner-bind-2-renewal`, `/Users/nawaz/projects/fixora-wt-ownerbind2`, cut from `be242636` and moved onto `origin/train/2-base` at `49a043a2` (lead instruction).
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option. No founder, legal or commercial value is set or needed.
**Server, contract, migration, permission, event, telemetry name:** none. The owner re-read uses `getOrganizationMemberships`, which every one of the four screens already calls through `findWorkOrder` (`lib/findings.ts`, `loadTechnicianContext`).

Folded in at the lead's request (separate commits): two wording fixes on the parts screen (FIX-SVC-008 Part B review m1, m2; section 7) and the T-TF-5 load timeout (section 8).

## 1. Facts from the code (base `49a043a2`)

| # | Fact | Where |
| --- | --- | --- |
| F1 | The five screens call `ownerAllows(api, session, intent.ownerId, correlationId, refusal)` right before every send of a stored key, send on `gate.session`, and call `if (gate.stopped()) return;` right after the send | `lib/owner.ts`; `components/appointment-detail.tsx`, `visit-time.tsx`, `job-offer-detail.tsx`, `availability.tsx`, `profile-onboarding.tsx` |
| F2 | The four job-intent screens send from one `run` each, on the RAW session, with no owner re-read at all: findings `sendAccept` and `sendFinding`, scope `sendScopeIntent` (confirm and start), scope change `sendScopeChangeIntent` (request and path), parts `sendPart`. The first tap, "Check with Fixora" and "Try again" all go through that `run` | `components/findings.tsx`, `scope.tsx`, `scope-change.tsx`, `parts.tsx` |
| F3 | Each send helper wraps its one command call in `session.withRenewal(..., sessionExpired)`; on an expiry the real controller renews and the call is made again with the stored key and body | `lib/findings.ts`, `lib/scope.ts`, `lib/scope-change.ts`, `lib/parts.ts` |
| F4 | The stores are already owner-bound: `JobIntent.ownerId`; `get(subjectId, ownerId)` deletes another person's entry; cleared at sign-out | `lib/job-intents.ts` and the four kind files |
| F5 | Each screen's load reads the owner from `findWorkOrder` (`userId`), and when it names a different person than `ownerRef` it clears the earlier person's draft and outcome (scope change: also the path choice; parts: also the gone notice) before reading the store as that person | the load effect of each screen |
| F6 | Each screen has `phase: 'loading'` and `phase: 'error'` with `{ state, reference }` in its `Screen` type, and an `attempt` counter that re-runs the load | as above |

## 2. Decisions

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | Where the gate goes | In each screen's one `run`, after the stored intent is taken, `sendingRef` is set and "sending" is announced (unchanged, so an earlier answer is never left on the page while the person is read again; the refusal drops it), before any send: `const gate = await ownerAllows(api, session, intent.ownerId, ...)`; `if (gate === undefined) return;` | A gate inside the send helpers (they are pure send functions shared by the Sync Center; the screens own the refusal) |
| D-2 | The send and the stop check | Every send helper is given `gate.session`; `if (gate.stopped()) return;` comes right after each send, before the answer is settled into any state, store resolve, report or announcement. Findings has two sends (accept, record) in two branches, so it has two stop checks, one per send | One stop check after a merged send (would reshape the accept branch for no gain) |
| D-3 | The refusal (shared) | `lib/owner.ts` `jobSendRefusal(screen)` gives all four screens the same refusal. **other:** `forget()` drops at once everything the earlier person left in the screen's memory (typed words, outcome, problems, the path choice, an open confirm state, the parts gone notice; review M-1), the screen shows loading and its load runs again; that load, as the new person, deletes A's stored entry (kept on the device until then, never shown or sent: every send goes through the gate again). **failed before the send:** the outcome is dropped, the typed words stay (the person is unchanged as far as the app knows) and the screen shows its ordinary error with the failure's reference; the entry is kept. **failed after a renewal** (`OwnerRefusal.failedAfterRenewal`, optional, used by `stopped()`): the person now signed in is unknown, so `forget()` runs too, then the ordinary error; the entry is kept | Relying on the load's own person-change step (it runs only after `findWorkOrder` succeeds, so a failed read would show A's words in the error state: review M-1); four hand-written refusals (four places to drift) |
| D-4 | Telemetry | None added. The refusals report nothing, as on the five screens | A new event for a dropped retry (new vocabulary) |
| D-5 | Wording | None added by the owner gate (FIX-TECH-OWNER-BIND section 9 MINOR-5 applies). The folded parts fixes (FIX-SVC-008 Part B review m1, m2 and m-4) add the parts notices `EQUIPMENT_NOT_READ`, `EQUIPMENT_EARLIER_GONE` and `EQUIPMENT_EARLIER_NOT_READ` (section 7) | |

## 3. Acceptance criteria and tests

| Criterion | Tests |
| --- | --- |
| AC-1 Before each send of a stored key the owner is read again; another person: nothing sent, the screen reads again; no answer: nothing sent, the ordinary error | Unit `lib/owner-job-intents.test.ts` (the refusal through `ownerAllows`: other, failed, same). Mocked browser, each screen: "another person at the tap: zero POSTs" in `tech-007-findings-states`, `tech-008-scope-states`, `tech-009-scope-change-states`, `tech-011-parts-states`; findings also "the self read fails at the send: zero POSTs, the ordinary error, the entry kept" |
| AC-2 A renewal that signs in another person never retries A's key and body | Unit `lib/owner-job-intents.test.ts`: each real send helper (`sendFinding`, `sendAccept`, `sendScopeIntent`, `sendScopeChangeIntent`, `sendPart`) on the REAL session controller, first call 401: renewal to B gives ONE call, `stopped()` true, the other refusal once; renewal to the same person gives two calls with the same key; an outage after the renewal gives one call and the failed refusal. Mocked browser, each screen: "G-OWNER-BIND-2: the send answers 401 and the renewal lands on another person: ONE POST, no expiry prompt, nothing confirmed, the entry gone after B's read"; findings also "the renewal is the same person: two POSTs, same key" |
| AC-3 The pattern is pinned in source | `lib/source-scan.test.ts` "G-OWNER-BIND-2: every job-intent send goes out on gate.session and its answer is used only after gate.stopped()": per screen the gate exists with `intent.ownerId`, every send call is given `gate.session`, comes after the gate, and is followed by a stop check with nothing between them that uses the answer |
| AC-4 Nothing else changes | Existing technician unit suite and the four screens' browser specs pass unchanged |

## 4. Break-by-hand (committed tree first, restored after each)

1. The gate removed from findings `run` (sent on the raw session). 2. The same on scope. 3. On scope change. 4. On parts. Each must fail the scan pin and that screen's browser states.
5. A `gate.stopped()` check removed (parts). 6. The wrapper in `ownerAllows` retries after a renewal without the owner re-check (unit and every renewal-race state).

## 5. Out of scope

The offline queue replayer (already reads the owner first and sends only the owner's, FIX-TECH-OWNER-BIND section 5); the Sync Center's "Check with Fixora" (sends through the screens); the time-of-check window of FIX-TECH-OWNER-BIND section 10.2 (server-side only); the server, contract and API.

## 6. Implementation record

**Built as planned**, with one correction found by the unmocked journeys: the "sending" announcement stays before the owner read (D-1), because announcing it only after the gate left the earlier answer ("Finding saved.") on the page during the read, and `tech-007-findings` and `tech-011-parts` (correction step) read that stale answer as the new one.

**Changed:** `apps/technician/src/lib/owner.ts` (`JobSendScreen`, `jobSendRefusal`), `components/findings.tsx`, `scope.tsx`, `scope-change.tsx`, `parts.tsx` (the refusal, the gate, `gate.session`, the stop checks), `lib/source-scan.test.ts` (the G-OWNER-BIND-2 pin; the read-gate count pins of the four screens now take out the one refusal block first, `withoutRefusal`). **New:** `lib/owner-job-intents.test.ts`. **Browser:** the four `*-states` specs (section 3). **Docs:** this plan; the G-OWNER-BIND-2 register entry's built line. The technician specification is not amended: the earlier change (FIX-TECH-OWNER-BIND section 10) did not amend it for the renewal rule, and no screen wording changes. No server, contract, migration, permission, event, telemetry or manifest change.

### 6.1 Evidence (local, scoped; CI is the full gate)

| Check | Result |
| --- | --- |
| Technician unit suite (`apps/technician`, `vitest run`) | 87 files, 1491 passed, 1 todo |
| `pnpm --filter @fixora/technician-web --filter @fixora/e2e-tests run typecheck` and `lint` | pass |
| `pnpm format:check` | pass |
| `pnpm --filter @fixora/architecture-tests run test` (whole suite); `pnpm test:architecture` | 38 files, 251 passed; 41 tasks successful |
| `node --test scripts/*.test.mjs` | 240 tests, 239 pass, 1 skipped, 0 fail |
| `node scripts/engineering-control/check-planning-docs.mjs` | OK (209 files) |
| Browser, the four job-intent states specs, `tech-007-findings`, `tech-008-scope`, `tech-009-scope-change`, `tech-011-parts` and `svc-008` (both files), after the correction | 100 passed |
| Browser, whole `technician` and `technician-pwa` projects, `--no-deps`, ports 5970 to 5976, `fixora_test_ownerbind2_e2e` | 438 passed (12.7 min) |

### 6.2 Break-by-hand (committed tree first; each restored with `git checkout`, the app rebuilt after)

| Break | Failed |
| --- | --- |
| Findings: the gate removed (no owner read, raw session) | the scan pin; 5 findings browser states |
| Scope: the gate removed | the scan pin; 3 scope browser states |
| Scope change: the gate removed | the scan pin; 3 scope-change browser states |
| Parts: the gate removed | the scan pin; 3 parts browser states |
| Parts: `if (gate.stopped()) return;` removed | the scan pin; the parts renewal-race state |
| The wrapper retries after a renewal without the owner re-check | 15 unit tests (12 in `owner-job-intents.test.ts`, 3 in `owner-renewal.test.ts`); 5 browser states (each screen's renewal-race state and the findings accept state) |

## 7. Parts wording (FIX-SVC-008 Part B review m1, m2)

The single gone notice becomes one of three, by why the choice was cleared: the list was read and no longer offers the item (unchanged words); the list could not be read just now (m1, new words that claim only that); "Correct this part" when the earlier part's item is not offered (m2, new words). Tests C-6, the `correctionOf` unit and mocked T-M-5 pin each; break-by-hand per wording.

Break-by-hand: the m1 reason folded into "not offered" fails C-5, C-6d and T-M-5b; the m2 correction given the plain reason fails C-5 and T-M-5c.

## 8. T-TF-5 under load

Measured: alone the test took about 2.6 to 3.6 s; beside a whole technician unit run it failed with `Error: Test timed out in 5000ms.` (9144 ms). The cost was the per-sample `expect` calls (about 30 per delivered report). Now one fixed-seed stream (seed 19, the same 5000 reports, generated once) is checked in five tests of 1000 reports each, plus one test that the stream is 5000 long and more than 100 reports are delivered; the checks are collected and asserted once per slice, each test with a 30 s timeout. The reporter is stateless, so each slice delivers what the single run did. Total time now about 0.2 s. Break-by-hand: the reporter accepting fields outside the list fails all five slices and T-TF-4.

## 9. Review fix round (independent HIGH review of `d0bd9d35`: one MAJOR, four minors)

**M-1 (fixed).** The `other` refusal cleared only the outcome and left the earlier person's typed words in screen memory for the load's person-change step, which runs only after `findWorkOrder` succeeds; every error phase renders the draft, so a failed read as person B showed A's words. `JobSendScreen.forget()` now drops them at once (D-3), for another person and for a failed owner read after a renewal. New mocked states per screen ("review M-1"): a renewal to B, then B's work-order read fails; another person at the tap, then the read fails; A's words are absent from `main`, and after the renewal the stored entry is still on the device (deleted only by the right person's read).
**m-1 (fixed).** The findings accept renewal-race state now asserts no answer or pending view of B's accept and that B's stored accept is gone after the re-read.
**m-2 (fixed).** The scan's ban list between a send and its stop check is every state setter (`setX(`), `apply`, `applyRead`, ref writes, `store.resolve`, `report`, `announce`, `reread`, a `resolves` check, a branch or a return.
**m-3 (fixed).** The scope-change path (`recordRejectionPathChoice`) is in the unit SENDS (four cases) and has two browser states in `tech-009-scope-change-states` (another person at the path tap; a renewal to another person: one POST).
**m-4 (fixed).** A correction while the list could not be read has its own words, `EQUIPMENT_EARLIER_NOT_READ` (reason `earlier_not_read`): "The equipment list could not be read just now, so Fitted to is set to None of these for this correction. Read the parts again to choose the earlier part's item, or record the part without it." Unit C-5, C-6d, C-6e; mocked T-M-5d. `withoutRefusal` moved so the `callSpans` comment sits on `callSpans`.

## 10. Second review fix round (review of `d6dfd913`: one MAJOR, two minors)

**MAJ-1 (fixed).** A renewal INSIDE the owner read before the send (the read answers "expired", `withRenewal` renews, possibly as someone else, and the re-read then fails) reached `refuse.failed`, which keeps the typed words, so they could show to the next person in the error state. `ownerAllows` now counts the owner read's calls through `withRenewal`; a failure after more than one call goes to `failedAfterRenewal ?? failed`, so the four job-intent screens drop the words (`forget()`) and the five earlier screens (no `failedAfterRenewal`) are unchanged. Unit cases on the real session controller (`owner-job-intents.test.ts`, "second review MAJ-1"); one mocked browser state per job-intent screen (zero command POSTs, the words absent from `main`, the entry kept).
**Same exposure, reported, not fixed (out of scope):** each screen's own load ("Read again", or any load) calls `findWorkOrder` and then its screen read through `session.withRenewal`; when a renewal there signs in someone else and the retried read then fails, the error state still renders the earlier person's draft, because the load's person-change step runs only after `findWorkOrder` succeeds and the session controller treats an unknown provider subject as the same person (FIX-TECH-OWNER-BIND section 8 MINOR-1). It is not a one-line use of the same flag (each load would need its own counting wrapper and a forget on failure), so it is left for the lead.
**Closed 2026-11-29 by FIX-AUTH-CLIENT-RENEWAL-SUBJECT plus FIX-TECH-OWNER-BIND-3** (`docs/implementation/FIX-TECH-OWNER-BIND-3-plan.md`): the package now treats a renewal that cannot name the same provider person as a person change (no resend, cleanups, epoch remount), which closes this load path without a per-load wrapper; the tests of FIX-TECH-OWNER-BIND-3 prove it for each of the four screens. Residue: a server-only person change under an unchanged provider subject during a load (that plan, D-2).
**min-1 (fixed).** The scan is an allow-list: between a send call and its stop check only `/^[\s);]*$/` may stand (comments are stripped first).
**min-2 (fixed).** `goneAfterRead` (parts): a list Fixora answered (`list` or `not_listed`) clears a `not_read` or `earlier_not_read` notice, so "Read the parts again" removes it; other notices stay. Unit C-6f; mocked T-M-5e.

