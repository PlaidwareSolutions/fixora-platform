# FIX-TECH-OWNER-BIND-3 - Phase 1 Plan and Implementation Record (technician: each job-intent screen's own load after a renewal that signs in someone else)

**Gap:** the open exposure reported in `docs/implementation/FIX-TECH-OWNER-BIND-2-plan.md` section 10 ("Same exposure, reported, not fixed") and in the G-OWNER-BIND-2 register entry, `docs/execution/wave-5/founder-decisions-needed.md` ("Open, for the lead: a screen's own load that is renewed to someone else and then fails still shows the earlier person's draft"). No requirement row. Review tier: **HIGH** (whose data a screen shows after a session renewal).
**Branch / worktree:** `fix/tech-own-load-after-renewal`, `/Users/nawaz/projects/fixora-wt-techload`, cut from `origin/fix/auth-client-renewal-subject` at `f641038a` (the root-cause package change, `docs/implementation/FIX-AUTH-CLIENT-RENEWAL-SUBJECT-plan.md`).
**Scope (lead brief):** tests, this plan and, only if the tests prove it necessary, a minimal change in `apps/technician`. No change to `packages/*`, `apps/api`, domains or contracts. If closing the exposure needs a package change, this lane stops and reports.
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option. No founder, legal or commercial value is set or needed.

## 1. Facts from the code (head `f641038a`)

| # | Fact | Where |
| --- | --- | --- |
| F1 | Each of the four job-intent screens loads in one effect: `session.withRenewal(() => findWorkOrder(...), isExpiredAnswer)`, then (only when that succeeded) the person-change step (`ownerRef.current !== owner` clears the draft and outcome), then the screen read through `session.withRenewal` again (`loadFindings`, `loadScope`, `loadScopeChange`, `loadParts`; parts also `loadEquipment`, scope change also its poll) | `apps/technician/src/components/findings.tsx` 1041-1131; `scope.tsx` 1050, 1085; `scope-change.tsx` 1304, 1340, 1379; `parts.tsx` 1305, 1339, 1363 |
| F2 | Every error phase renders the outcome (a pending send shows the stored words) and `UnsavedText` (the draft) | `findings.tsx` 761-773; the same shape in the other three |
| F3 | The exposure before the package change: a renewal inside the load answered `signed_in`, the controller compared nothing (`renew()` read no subject; the fixture adapter had none), `withRenewal` resent the read under the new person, the resent read failed, and the error phase showed the earlier person's words from component memory | FIX-TECH-OWNER-BIND-2 plan section 10; `FIX-AUTH-CLIENT-RENEWAL-SUBJECT-plan.md` section 1 |
| F4 | After the package change, `renew()` compares the provider subject once (`arrive`); anything but "both known and equal" is `'changed'`: `generation += 1`, the deep link dropped, `runCleanups()`, then `set('signed_in', false, true)` (epoch + 1, listeners told). `withRenewal` on `'changed'` returns the FIRST (expired) answer: no resend, no `markExpired()` | `packages/auth-client/src/session.ts` 159-206, 329-344 |
| F5 | Every page of the four screens wraps the screen in `Protected`, which renders its children inside `<div key={mountId}>` with `mountId = <base>-<epoch>`: an epoch move unmounts the screen (all component state, draft included, is gone) and mounts a fresh one, whose load runs as the new person | `apps/technician/src/components/protected.tsx` 27-30, 49-51; `app/jobs/[requestId]/{findings,scope,scope-change,parts}/page.tsx` |
| F6 | `useSessionState` reads the controller through `useSyncExternalStore`, so the epoch change re-renders `Protected` | `apps/technician/src/lib/app-context.tsx` 211-218 |
| F7 | The cleanups the app registers clear the four job-intent stores (finding, scope, scope-change, part), the action and offer intent stores, the offline queue and the replayer's remembered answers | `apps/technician/src/lib/app-context.tsx` 99-151; `lib/job-intents.ts` 279-287 |
| F8 | The unmounted screen's load continues with the expired answer; its `ReadGate` was closed by the unmount (`isLatest` false once closed), so it applies nothing; between the expired answer and its `return` it only reports `load_failed` (telemetry, no person data) and writes nothing to a store | `lib/read-gate.ts` 16-25; `findings.tsx` 885-891, 1060-1065 |
| F9 | The fixture adapter (the browser suites' provider) now names the uuid of `fixture-<uuid>[-<8 hex>]` as its subject; a renewal re-reads the tab's token, so a test that puts another uuid's fixture token in `sessionStorage` before the renewal makes the provider name another person | `packages/auth-client/src/adapters/fixture.ts`; `tests/e2e/src/specs/tech-005-enroute.spec.ts` (the FIX-AUTH-CLIENT-RENEWAL-SUBJECT state) |

## 2. Decision

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| D-1 | Is the load exposure closed by the package change? | **Expected closed, to be proven by tests that can fail.** With a provider-detected person change (F4), the load's read is never resent (so "B's retried read fails" cannot happen in the same mount), the cleanups empty every store (F7) and the epoch remounts the screen (F5), so the earlier person's draft and outcome are gone with the old component; the new mount's load runs as the new person and its failure shows an error with an empty draft. No technician code change unless a test below fails for a reason the package does not cover | A per-load counting wrapper plus a forget-on-failure in each screen (the FIX-TECH-OWNER-BIND-2 section 10 sketch): duplicates what the remount already does, four places to drift |
| D-2 | What stays open | A purely server-side person change under an unchanged provider subject during a load (the provider says "same", the read is resent and fails): the earlier person's words stay in the error state of the SAME mount. This is not reachable with the deployed adapters (Stytch and server-session name the subject; a different person is a different subject) and is the case the per-send owner gate exists for at send time. Recorded as the residue in the register, not fixed here (it would be the per-load wrapper of D-1, rejected above) | Fixing it here (no deployed path reaches it; client-only change of four loads for a test-only case) |
| D-3 | Same-person renewal at the load | Unchanged by the package (`'same'`: one resend); one new browser state pins "the screen stays mounted, the stored entry is kept, the retry goes out once with the same key" because no existing state asserts the mount id and the kept entry together | |

## 3. Acceptance criteria and tests

| Criterion | Tests |
| --- | --- |
| AC-1 On the REAL session controller, with the app's REAL cleanup registrations and a provider that names B at the renewal, each screen's load read (`findWorkOrder` and the screen read) that answers "expired" is NOT resent, its expired answer comes back, the state is `signed_in` with epoch 1 (no sign-in prompt), and A's stored entries of all four job-intent stores are gone (asserted by `held()` in `owner-load-renewal.test.ts`; the action intents and the offline queue are cleared by the same registered cleanups and are covered by `owner-renewal.test.ts` and `owner-bind.test.ts`) | Unit `apps/technician/src/lib/owner-load-renewal.test.ts` "FIX-TECH-OWNER-BIND-3: a load renewed to another person": `findWorkOrder` (one memberships read, no work-order list), and each screen read (`loadFindings`, `loadScope`, `loadScopeChange`, `loadParts`, `loadEquipment`) |
| AC-2 Same person at the load renewal: one resend, the same answer path, no epoch, every stored entry kept | Unit, same file, "the SAME person": two reads, epoch absent, stores kept |
| AC-3 A provider that cannot name the person (unknown subject) fails closed at the load too | Unit, same file, one case with `subject: undefined` after the renewal |
| AC-4 In the browser, each of findings, scope, scope change and parts: A's words on the screen and A's lost send stored; the load ("Read ... again") answers 401 and the tab's token is now B's (another uuid, `FIXTURE_SESSION_KEY`); B's read fails (500): the mount id changes, A's words absent from `main`, no command POST after A's one lost send, A's stored entry gone, the support reference shown, no sign-in prompt | Mocked states "FIX-TECH-OWNER-BIND-3: the load is renewed to another person whose read then fails" in `tests/e2e/src/specs/tech-007-findings-states.spec.ts`, `tech-008-scope-states.spec.ts`, `tech-009-scope-change-states.spec.ts`, `tech-011-parts-states.spec.ts` |
| AC-5 Same-person expiry and renewal keeps the screen mounted and the stored entry, and the retry goes out once with the same key | Mocked state "FIX-TECH-OWNER-BIND-3: a renewal of the SAME person keeps the screen mounted and the stored send; the retry goes out once with the same key" in `tech-007-findings-states.spec.ts` |
| AC-6 Nothing else changes | Technician unit suite, architecture suite, the four screens' states specs and the whole `technician` and `technician-pwa` projects pass |

## 4. Break-by-hand (committed tree first, restored after each)

Unit-level (run in this lane):

1. `packages/auth-client` `withRenewal` resends on `'changed'` (the old rule): AC-1 unit cases fail (two reads). Temporary, never committed (a package edit is outside this lane's change set; used only as a break).
2. `renew()` skips the subject comparison (`arrive` treated as `'same'`): AC-1 and AC-3 fail.
3. The app's cleanups not registered in the unit world (stand-in for a store that is not cleared on a person change): the "stores gone" assertions fail.

Browser-level:

4. Break 1 again with the app rebuilt (expected: the AC-4 states; found: they pass, see 6.2).
4a. Break 2 with the app rebuilt: the four AC-4 states fail on A's words.
5. `Protected` ignores the epoch (`mountId` without the epoch): the AC-4 states fail on the mount id and on A's words.

## 5. Out of scope

The residue of D-2 (server-only person change under an unchanged provider subject, during a load); the submission-run binding of `FIX-AUTH-CLIENT-RENEWAL-SUBJECT-plan.md` section 10.1; the five earlier screens (FIX-TECH-OWNER-BIND), whose loads have the same shape and are covered by the same package rule, but are not part of this brief; the server, contract and API; any `packages/*` change.

## 6. Implementation record

**Finding: closed by the package change; no technician code change.** With FIX-AUTH-CLIENT-RENEWAL-SUBJECT in place, a load renewed to another provider person never resends the read, the app's cleanups empty the stores and the epoch remounts the screen, so the failed read of the next person shows an error with nothing of the first person. Every test below passed on the unmodified `apps/technician`; breaks 2 and 5 reproduce the original exposure (the first person's words in the error state) in all four screens.

**Added.** Unit `apps/technician/src/lib/owner-load-renewal.test.ts` (13 cases): for `findWorkOrder` and each screen read (`loadFindings`, `loadScope`, `loadScopeChange`, `loadParts`, `loadEquipment`), on the real controller with the app's four job-intent cleanups registered over one device storage: renewal to another person (one read, the expired answer back, `{ status: 'signed_in', epoch: 1 }`, all four stores empty); renewal to the same person (two reads, no epoch, all four stores kept); a provider that cannot name the person after the renewal (fails closed). Browser, one state per screen, "FIX-TECH-OWNER-BIND-3: the screen's own load after a renewal" in `tech-007-findings-states`, `tech-008-scope-states`, `tech-009-scope-change-states`, `tech-011-parts-states`: A writes, the send is lost (A's words on screen and stored), the load ("Read ... again") answers 401 while the tab's fixture token is now another uuid's, the next self read fails (500): the support reference shows, A's words are absent from `main`, no command POST after A's own attempts, the mount id changed, no sign-in prompt, A's stored entry gone. Plus, in `tech-007-findings-states`, "a renewal of the SAME person keeps the screen mounted and the stored send; the retry goes out once with the same key" (the check: the runner's attempts again plus exactly one resend after the renewal, every POST one key and one body, mount id unchanged, the entry kept). Note for reviewers: a lost answer is sent `n` times by the command runner's own attempts (3 here), so the states count POSTs relative to that `n`, never as a literal 1.

**Residue (D-2), for the register.** A server-only person change under an unchanged provider subject during a load still leaves the first person's words in that mount's error state. Not reachable with the deployed adapters; not fixed here.

### 6.1 Evidence (local, scoped; CI is the full gate)

| Check | Result |
| --- | --- |
| Technician unit suite (`turbo run test --filter=@fixora/technician-web`) | 88 files, 1515 passed, 1 todo (1502 before; +13) |
| `turbo run typecheck lint --filter=@fixora/technician-web --filter=@fixora/e2e-tests` | 9 tasks successful |
| Prettier check on every changed file | pass |
| `pnpm --filter @fixora/architecture-tests run test` (whole suite); `pnpm test:architecture` | 38 files, 251 passed; 42 tasks successful |
| `node --test scripts/*.test.mjs` | 240 tests, 239 pass, 1 skipped, 0 fail |
| `node scripts/engineering-control/check-planning-docs.mjs` | OK (216 files) |
| Browser, the five new states (`technician`, `--no-deps`, ports 5960 to 5966, `fixora_test_techload_e2e`) | 5 passed |
| Browser, whole `technician` and `technician-pwa` projects, `--no-deps`, same ports and database | 460 passed (12.2 min), no flaky test |
| Browser, every `FIX-TECH-OWNER-BIND-3`, `FIX-AUTH-CLIENT-RENEWAL-SUBJECT` and `G-OWNER-BIND` state of the technician project (the tech-005 package-branch states included) | 43 passed |

### 6.2 Break-by-hand (committed tree first; each restored with `git checkout`, the app rebuilt after)

| Break | Failed |
| --- | --- |
| 1 and 4. `withRenewal` resends on `'changed'` (package, temporary) | unit: 7 new cases (two reads) and the existing `owner-renewal.test.ts` provider-change case. Browser: the five states still pass, because the resent READ's answer goes to the unmounted screen and is discarded; the resend of a read is therefore caught at unit level only (recorded, not a gap: the epoch remount is what keeps the words off the screen, see break 5) |
| 2. The subject comparison removed (`same = true` in `arrive`, package, temporary: the old exposure) | unit: 10 (the 7 new, `owner-renewal` provider change, two `owner-bind` cleanups cases). Browser: the four other-person states fail on "A's words absent from `main`" (the exposure reproduced); the same-person state passes |
| 3. The app's cleanups not registered in the unit world | unit: the 7 other-person cases (stores still held) |
| 5. `Protected` ignores the epoch (`mountId` without it) | browser: the four other-person states fail on A's words in `main` |


### 6.3 Break-by-hand of the package branch's tech-005 state (lead request)

`packages/auth-client/src/session.ts` replaced by its `24f48f5b` version (`origin/train/2-base`, before FIX-AUTH-CLIENT-RENEWAL-SUBJECT), technician app rebuilt, never committed. `tech-005-enroute` "FIX-AUTH-CLIENT-RENEWAL-SUBJECT: the send answers 401 and the renewal holds ANOTHER provider person" fails: as written, on the mount id (`expect.poll(...).not.toBe(mounted)`, line 503: the screen was not remounted); with the POST count checked first (a temporary, uncommitted reorder), `Expected length: 1, Received length: 2` (A's request resent under B). In the same run the four FIX-TECH-OWNER-BIND-3 other-person states fail on A's words in `main`, and the same-person state passes. Restored with `git checkout`, rebuilt: those 6 states pass.
