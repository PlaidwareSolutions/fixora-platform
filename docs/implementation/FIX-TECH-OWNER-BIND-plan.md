# FIX-TECH-OWNER-BIND - Phase 1 Plan and Implementation Record (technician: the action and offer intent stores bound to the signed-in person)

**Defect:** ruled by the lead on 2026-11-29 (a defect on `main`; its own small pull request, not inside the Sync Center pull request #523, FIX-TECH-017). No requirement row: it corrects FIX-TECH-003 D6, FIX-TECH-004 D6 and the stores' later users (FIX-TECH-005, FIX-VS-003 section 7.5, FIX-TECH-016 Part 2, FIX-TECH-020). Review tier: **HIGH** (what is sent to the server and under whose session; device storage).
**Branch / worktree:** `fix/tech-intent-stores-owner-bound`, `/Users/nawaz/projects/fixora-wt-techowner`, from `origin/main` at `1664d133`.
**Decision rule:** the owner removed the plan-approval gate; every decision below is the recommended option. No founder, legal or commercial value is set, and none is needed (nothing is registered as a founder decision).
**Server, contract, migration, permission, event:** none. The owner is read through an operation the app already calls (`getOrganizationMemberships`).

## 1. Understanding

Two technician device stores keep an unresolved send (its one `Idempotency-Key`, and for the action store the exact body) so a retry, a reload or a second tab reuses it, and "Check with Fixora" sends it again. Unlike the job intent stores (`job-intents.ts`) and the offline queue, these two are **not bound to the signed-in person and are not cleared at sign-out**. On a shared or handed-over phone, a send person A left unresolved is shown to person B ("We could not confirm ..."), and B's "Check with Fixora" sends it, with A's stored key and body, under B's session.

**Lead ruling:** (1) nothing kept by person A may ever be sent, replayed or shown while person B is signed in: every entry is keyed to the signed-in person and refused on mismatch, fail closed (no owner known: nothing returned, nothing sent); (2) both stores are cleared at sign-out and on a person change through the session's own `onSignOut` cleanups, the way the job intent stores are; (3) behaviour otherwise unchanged (same storage keys, same request bodies, same wording; FIX-TECH-016 Part 2: no stored offer response is sent without a tap, a Wave 4 queued tap is never returned); (4) an existing stored entry without an owner is never returned and is deleted, and nothing new is said to users unless the existing code already says something.

### 1.1 Facts from the code (base `1664d133`)

| # | Fact | Where | Consequence |
| --- | --- | --- | --- |
| F1 | `fixora.technician.action-intents.v1`: entries `{subjectId, action, idempotencyKey, correlationId, payload, createdAt}`; `get(subjectId)`, `begin(subjectId, action, payload)`, `resolve(subjectId)`, `dropQueuedTap(subjectId)`; no owner field; never cleared | `apps/technician/src/lib/action-intents.ts` | The hole (send path and display path) |
| F2 | `fixora.technician.offer-intents.v1`: entries `{offerId, action, idempotencyKey, correlationId, createdAt}`; `get`, `begin`, `resolve`; its header names the limitation ("Entries are keyed by offer, not by user ... waits for the 30-day drop") | `lib/pending-intents.ts` | The same hole for accept and decline |
| F3 | Users of the action store: the appointment detail (en route, arrival, reschedule, cancel: `loadedDetail`, `startTap`, `run`, `check`), the availability editor (save, check), profile onboarding (`beginStep`: start and submit), the visit time (`run`, `submit`, `check`, `forget`) | `components/appointment-detail.tsx`, `components/availability.tsx`, `lib/profile-onboarding.ts` and `components/profile-onboarding.tsx`, `components/visit-time.tsx` | Every call site takes the owner |
| F4 | User of the offer store: the offer detail (load reconcile `onLoadStep`, `start`, `run`, `check`) | `components/job-offer-detail.tsx` | Same |
| F5 | The owner-bound precedent: every entry names `ownerId` (the signed-in person as the server names them); an entry of another person or with no owner is never returned and is deleted when read; memory copies of another owner are dropped; cleared at every sign-out through `session.onSignOut` (`clearJobIntentsOnSignOut`) | `lib/job-intents.ts`, `lib/finding-intents.ts` and the scope, scope-change and part stores; registered in `lib/app-context.tsx` | Reused as the pattern. `createJobIntentStore` itself does not fit (its subject and work order must be UUIDs; a profile subject is `profile_start:<id>`; the bodies differ), so the two stores keep their own code and gain the same rules |
| F6 | The owner is `user_id` of `getOrganizationMemberships` (required in the contract); the findings, scope and parts screens read it through `loadTechnicianContext`, the replayer reads it directly | `lib/context.ts`, `lib/offline-replay.ts` `owner()`, `contracts/api/openapi.yaml` `OrganizationMembershipsResponse` | A small `loadOwner` helper; already a context operation, so the source scan's operation set is unchanged |
| F7 | The availability screen and the home screen (profile onboarding) already hold `userId` from their context read | `components/availability.tsx` `AvailabilityScreen`, `components/technician-context.tsx` | No new request on those screens: the owner is passed down |
| F8 | The appointment detail, the visit time and the offer detail read no owner today | as above | One new self read on load (after the screen's own read); a failed read is the screen's ordinary error state |
| F9 | `signOut` and a different person signing in over an expired session both run the session cleanups and bump the epoch; the protected outlet remounts on the epoch | `packages/auth-client/src/session.ts`, `components/protected.tsx` | The clears registered with `onSignOut` cover both; a person signing in from `signed_out` without a sign-out (a reload after the session lapsed) is covered by the owner check |
| F10 | A Wave 4 queued tap (`sent: false`) has no owner; `dropQueuedTap` deletes it unsent and the appointment names it once ("An earlier version of this app kept your ... tap") | `lib/action-intents.ts`, `components/appointment-detail.tsx` | The existing notice stays (ruling 4: the existing code already says something); it never sends and shows no key or body |
| F11 | PR #523 (FIX-TECH-017, read only here) adds `list(): readonly ActionIntent[]` and `list(): readonly PendingIntent[]` reading every entry | `/Users/nawaz/projects/fixora-wt-tech017` branch `req/FIX-TECH-017-sync-center` | After this merges, #523 must take the owner (section 6) |

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | **Store API** | Every method that reads, reuses or removes an entry takes the owner: action store `get(subjectId, ownerId)`, `begin(subjectId, ownerId, action, payload)`, `resolve(subjectId, ownerId)`; offer store `get(offerId, ownerId)`, `begin(offerId, ownerId, action)`, `resolve(offerId, ownerId)`. `ownerId` is `string \| undefined`; undefined or empty is "no owner known": `get` returns nothing, `begin` starts nothing (action store `blocked`, offer store `undefined`), `resolve` does nothing. `dropQueuedTap(subjectId)` is unchanged (a Wave 4 tap has no owner and is never sent) | An owner-bound view object (`store.forOwner(id)`): a second shape beside the job intent stores; a store built per owner (the screens learn the owner after their first read) |
| D-2 | **What is stored** | Each entry gains `ownerId`; nothing else changes (same storage keys and versions, same bodies, same keys) | A new storage key or version (would need a migration step; the fail-closed read already drops ownerless entries) |
| D-3 | **Reading** | As `job-intents.ts`: only well-formed, unexpired entries WITH an owner are read; reading for an owner rewrites the storage with only that owner's entries when anything else is there (another person's entry, an ownerless one, a Wave 4 queued tap, a malformed one), and drops memory copies of another owner | Filtering without deleting (the offline queue's rule): another person's key and body would stay readable on the device until a sign-out that may never come |
| D-4 | **Migration** (ruling 4) | An existing entry without an owner is never returned, never reused, never sent, and is deleted at the first read for an owner; nothing new is said. A Wave 4 queued tap keeps its existing one-time notice on the appointment (F10) | Adopting ownerless entries for the first person who reads them (that is exactly the hole) |
| D-5 | **Sign-out and person change** | `clearActionIntentsOnSignOut(session)` and `clearOfferIntentsOnSignOut(session)` remove each whole key; registered in `lib/app-context.tsx` beside the job intent clears, so they run at every sign-out and when a different person signs in over an expired session | A clear only from the sign-out button (misses the in-place person change) |
| D-6 | **The owner on each screen** | `lib/owner.ts` `loadOwner(api, correlationId)`: `user_id` of `getOrganizationMemberships`, an empty one is a `malformed` failure. The appointment detail, the visit time and the offer detail read it right after their own read (through `withRenewal`) and keep it in a ref; a failed read shows the screen's ordinary error state with its reference, and nothing stored is shown. The availability editor and profile onboarding take `userId` of the context read they already make | Reading the owner in parallel (a refused offer read would still spend a request); the provider's subject id (not the server's name for the person; FIX-TECH-007 review M1) |
| D-7 | **Wording and behaviour** | Unchanged. No new copy. The only new behaviour is the owner read (one GET on three screens) and its error state when it fails | A notice to person B that something of A's was dropped (would itself show A's activity) |

## 3. Test matrix

| Rule | Tests |
| --- | --- |
| Owner mismatch: not returned, not reusable, not sendable | Unit `lib/action-intents.test.ts`, `lib/pending-intents.test.ts`: A's entry is not returned for B, B's `begin` makes a NEW key, A's entry is deleted from storage when B reads, A's memory copy is not returned to B |
| No owner known: nothing | Unit: `get(x, undefined)` and `get(x, '')` return nothing even when an entry exists; `begin` stores nothing (storage unchanged) and returns blocked or undefined; `resolve` writes nothing |
| Ownerless (pre-existing) entries | Unit: never returned, deleted on the first read for an owner; a Wave 4 queued tap is still named once by `dropQueuedTap` and never returned |
| Sign-out clears | Unit: `clear*OnSignOut` removes the whole key when the session's cleanups run, and not before; the unregister function stops it |
| Offer screen | Component `components/job-offer-detail.test.tsx`: `loadedStep` for A shows "not confirmed"; for B, for no owner, nothing stored is shown (Accept and Decline are offered) |
| Appointment screen | Component `components/appointment-detail.test.tsx`: `loadedDetail` for A is unconfirmed; for B or no owner it is ready; `startTap` for B never reuses A's key |
| Visit time, availability, profile | Unit `lib/profile-onboarding.test.ts` (`beginStep` never takes up or drops another person's step); existing component tests updated to the new signatures |
| Browser, unmocked | `tests/e2e/src/specs/tech-003-owner-bind.spec.ts` (technician project; the only `page.route` aborts A's own send so it stays unresolved, as `tech-003` AC-3 does): (1) A's acceptance is unanswered and stored under A's `user_id`; offline, A signs out: the store is gone; reconnected, B signs in on the same device, opens A's offer (the real 403) and B's own: nothing "not confirmed", zero POSTs, nothing stored, the real rows show no assignment. (2) An accept of A's left WITHOUT a sign-out for an offer B can read (the shape a reassignment leaves): B is shown the plain offer, no "Check with Fixora", zero POSTs, A's entry deleted; B's accept is ONE request with a new key. (3) The same for an appointment: A's unanswered en-route tap, sign-out clears it; an en-route tap of A's left for B's appointment is not shown, not sent, deleted; both appointments stay `CONFIRMED` until B's own ONE tap |
| Cross-store, real session controller | Unit `lib/owner-bind.test.ts`: A leaves a send in all four stores (action, offer, finding, offline queue); (a) A signs out: all four keys are gone, B sees nothing, the replayer sends nothing; (b) A never signs out (the provider session lapses, B signs in from signed out): B is returned nothing, the replay sends nothing, B's taps are new keys, the action, offer and finding stores deleted A's entries (the queue keeps them unread for the sign-out clear); (c) a different person over an expired session: the cleanups run (epoch 1), all four keys gone |
| Existing specs | `tech-003`, `tech-004-schedule`, `tech-005`, `tech-016-appointment-taps`, `tech-020-visit-time-states`: seeded entries carry the mocked or real owner; behaviour otherwise unchanged |
| Finding queue | Verified, not changed: `offline-queue.ts` and `finding-intents.ts` are owner-bound and cleared at sign-out; a unit test adds the A queues, sign-out, B signs in case (section 5) |

## 4. Open decisions and gaps

None registered. The lead may wish to confirm D-4's keeping of the Wave 4 one-time notice (it names an action word on an appointment the server let the current person read; it never sends).

## 5. Audit of technician device storage (every `localStorage`, `sessionStorage` and IndexedDB key under `apps/technician/src`)

| Key | Storage | Written by | Bound to the person | Cleared at sign-out | Verdict |
| --- | --- | --- | --- | --- | --- |
| `fixora.technician.action-intents.v1` | local | `lib/action-intents.ts` | **now yes** (was no) | **now yes** (was no) | fixed here |
| `fixora.technician.offer-intents.v1` | local | `lib/pending-intents.ts` | **now yes** (was no) | **now yes** (was no) | fixed here |
| `fixora.technician.finding-intents.v1` | local | `lib/finding-intents.ts` over `lib/job-intents.ts` | yes (others deleted on read) | yes (`clearFindingIntentsOnSignOut`) | no hole |
| `fixora.technician.scope-intents.v1` | local | `lib/scope-intents.ts` over `job-intents.ts` | yes | yes | no hole |
| `fixora.technician.scope-change-intents.v1` | local | `lib/scope-change-intents.ts` over `job-intents.ts` | yes | yes | no hole |
| `fixora.technician.part-intents.v1` | local | `lib/part-intents.ts` over `job-intents.ts` | yes | yes | no hole |
| `fixora.technician.offline-queue.v1` | local | `lib/offline-queue.ts` | yes (filtered on read; others kept unread until the sign-out clear, FIX-TECH-016 review MINOR-4); the replayer reads the owner first and sends only the owner's | yes (`clearOfflineQueueOnSignOut`, memory copy too) | no hole (verified by `lib/owner-bind.test.ts` and the existing `tech-016-offline-queue` AC-4 journey) |
| the deep-link destination (`@fixora/auth-client` `destination.ts`) | session (this tab) | `createDestinationStore(tabStorage())` in `lib/app-context.tsx` | per tab | yes (`destinations.clear()` at sign-out and at an in-place person change) | no hole |
| the fixture sign-in token (`FIXTURE_SESSION_KEY`) | session (this tab) | the fixture provider (development and test only) | the session itself | yes (removed at sign-out) | not a production key |
| IndexedDB, Cache Storage, cookies | none | none in `apps/technician/src` (the source scan forbids `indexedDB` and `document.cookie`; there is no service worker in this app) | n/a | n/a | none |

In memory: the replayer's unseen answers are taken only by their owner and dropped at sign-out (`offline.replayer.clear()`); every screen's state is remounted on a person change (`components/protected.tsx` keys the outlet on the session epoch). The four job intent kinds and the queue are the precedent this fix follows; no other store lacks owner binding or a sign-out clear.

## 6. Hand-off to PR #523 (FIX-TECH-017, `req/FIX-TECH-017-sync-center`)

#523 adds `list(): readonly ActionIntent[]` to `ActionIntentStore` and `list(): readonly PendingIntent[]` to `IntentStore` (each appended after `resolve` in the interface and in the frozen object of `createActionIntentStore` / `createIntentStore`), and `lib/sync-center.ts` `unconfirmedOf` lists both stores for everyone (G-TECH-017-2: "the two stores that are not bound to a person"). After this pull request merges, #523 must:

1. **Rebase over the changed store bodies** (a textual conflict is expected in the interface and in the object literal of both files, because `get`, `begin` and `resolve` changed here).
2. **Take the owner in both lists**, read only, nothing written (S-4): in `action-intents.ts`, `list(ownerId: OwnerId): readonly ActionIntent[]` returning `known(ownerId) ? readAll(storage, now()).filter((i) => i.ownerId === ownerId).sort((a, b) => a.createdAt - b.createdAt) : []`, plus `hasAny(): boolean` (any well-formed entry with an owner is stored, whoever's); the same in `pending-intents.ts` for `PendingIntent`. That gives both stores the `OwnedStore` shape (`list(ownerId)`, `hasAny()`) the four job intent kinds already have in `lib/sync-center.ts`.
3. **Move `action` and `offer` into the `owned` loop of `unconfirmedOf`** (so they are listed only for a known owner and set `hidden` when no owner is known), and delete the two unowned loops.
4. **Withdraw G-TECH-017-2** in `docs/execution/wave-5/founder-decisions-needed.md` and in the FIX-TECH-017 plan and specification amendment (the two stores are now person-bound; cite this plan), and update `sync-center.test.ts`, `sync-center.test.tsx` and the two `tech-017` specs: every seeded action or offer entry needs `ownerId` (the mocked `user_id`, or the real one from `/me/organization-memberships`), and a case "another person's entry is not listed" replaces any expectation that an unowned entry is listed.
5. Callers in #523 that call `get`, `begin` or `resolve` of these stores (none found in its diff outside the two store files) take the owner as the screens here do.

## 7. Implementation record

**Built as planned**, on `fix/tech-intent-stores-owner-bound` from base `1664d133`.

**Changed:** `apps/technician/src/lib/action-intents.ts` and `lib/pending-intents.ts` (owner on every entry and method, fail-closed reads, rewrite on an owner's read, `clearActionIntents[OnSignOut]`, `clearOfferIntents[OnSignOut]`), `lib/app-context.tsx` (the two clears registered), `lib/profile-onboarding.ts` (`beginStep` takes the owner), `components/appointment-detail.tsx`, `components/visit-time.tsx`, `components/job-offer-detail.tsx` (the self read after the screen's own read; `loadedStep` extracted), `components/availability.tsx`, `components/profile-onboarding.tsx`, `components/technician-context.tsx` (the owner passed down from the context read). **New:** `lib/owner.ts` (`loadOwner`), `lib/owner-bind.test.ts`, `tests/e2e/src/specs/tech-003-owner-bind.spec.ts`. **Tests updated:** the two store unit files, `appointment-detail.test.tsx`, `job-offer-detail.test.tsx`, `appointment-actions.test.ts`, `availability.test.ts`, `profile-onboarding.test.ts`, `visit-time.test.ts`, `source-scan.test.ts` (FIX-TECH-016 Part 2 pins follow the new signatures; a new FIX-TECH-OWNER-BIND block), `tests/e2e/src/specs/tech-003-accept-decline.spec.ts` (the mocked offer specs answer the self read; the seeded decline carries the owner), `tech-020-my-jobs.spec.ts` (the seeded send carries the technician's real `user_id`). **Docs:** the technician app specification amendment of 2026-11-29. No server, contract, migration, permission, event, manifest or register change.

### 7.1 Test evidence (local, scoped; CI on the pull request is the full gate)

| Check | Result |
| --- | --- |
| `pnpm --filter @fixora/technician-web run typecheck`, `lint` | pass |
| `pnpm --filter @fixora/technician-web run test` | 62 files, 1178 passed, 1 todo |
| `pnpm --filter @fixora/e2e-tests run typecheck`, `lint` | pass |
| `pnpm --filter @fixora/architecture-tests run test` (whole suite) | 38 files, 251 passed |
| `node --test scripts/*.test.mjs` | 240 tests, 239 pass, 1 skipped, 0 fail |
| `node scripts/engineering-control/check-planning-docs.mjs` | OK |
| `pnpm events:validate`, `pnpm db:validate`, `pnpm format:check`, `pnpm test:architecture` | pass |
| `pnpm contracts:validate` | fails with `OAS_BREAKING ... removed` for manage-policy, eligibility-block and override operations that are NOT in this branch's base: the local `origin/main` ref moved on to `1045d9e3` after the branch was cut at `1664d133`, and the check compares against it. This branch changes no contract file (`git diff 1664d133 HEAD -- contracts packages apps/api` is empty); a rebase onto the current `main` clears it |
| Browser, technician project (`--no-deps`, ports 5990-5996, database `fixora_test_techowner_e2e`): `tech-003` (both files, the new spec included), `tech-004-schedule`, `tech-005`, `tech-016` (all three), `tech-020` (both) | 91 passed |

### 7.2 Break-by-hand (committed tree first; each restored with `git checkout`; the tree was clean after each)

| Break | Failed |
| --- | --- |
| Owner filter removed from the action store's read | 4 unit or component tests (`action-intents.test.ts`, `appointment-detail.test.tsx`, `owner-bind.test.ts`); browser: the appointment case of `tech-003-owner-bind` (A's tap shown to B) |
| Owner filter removed from the offer store's read | 5 unit or component tests; browser: the offer case left without a sign-out (A's accept shown to B as "not confirmed") |
| No owner known falls back to any entry (action store) | 2 tests (the no-owner cases) |
| Ownerless offer entries adopted by the reader | 1 test (the pre-owner entry case). Removing only the `known(ownerId)` check of `readAll` fails nothing, by design: the owner filter still refuses such an entry (two layers) |
| Both sign-out clears unregistered in `app-context.tsx` | 1 source-scan test; browser: the offer sign-out case (the store still holds A's response after sign-out) |
| Only the action clear unregistered | browser: the appointment sign-out case |
| The offer clear made a no-op | 3 tests (`pending-intents.test.ts`, `owner-bind.test.ts`) |

## 8. Review fix round (independent HIGH review of `5be16a98`: no blocker or major, three minors)

**MINOR-1 (fixed, fail closed).** `packages/auth-client` `session.ts` treats an unknown provider subject on either side of an in-place re-sign-in as the same person (no cleanup, no remount), so a mounted screen's `ownerRef` could still name person A after the session lapsed and person B signed in again; B's "Check with Fixora" would then send A's stored key and body under B's session. Fixed inside `apps/technician` only (the auth package is untouched): `lib/owner.ts` `checkOwner(api, session, intent.ownerId, correlationId)` reads the owner AGAIN, through `withRenewal`, immediately before EVERY send of a stored key, on every screen that sends one: the appointment detail, the offer detail and the visit time (their one `run`, which the check, the retry and the first tap all go through), the availability editor and profile onboarding. Only `same` lets the send go out. `failed` (no answer, or no person named) shows the screen's ordinary error state (profile onboarding: its failed notice), nothing sent. `other` sends nothing and reads the screen again for the person the server now names (the three screens set the new owner and reload; availability and profile ask their context read to run again). A's entry is deleted only when that reload reaches `store.get(..., B)` (the three screens, after their own read succeeds); otherwise (a failed reload, or availability and profile before their editor reads the store) it stays on the device until B's next read of that store or the next sign-out, and in the meantime it is never shown or sent (every read and send is owner-checked). Cost: one GET before each send. A source scan pins, per screen, that `checkOwner(api, session, intent.ownerId` comes before the `other` branch and both before the first send call. *(Superseded 2026-11-29 by FIX-AUTH-CLIENT-RENEWAL-SUBJECT: since then an unknown subject on either side counts as a different person, with cleanups and a remount; `checkOwner` stays the send-time control.)*

**MINOR-2 (fixed).** `lib/owner.test.ts`: `loadOwner` with `''` (and a missing or non-string `user_id`) is a `malformed` failure carrying the correlation id; a failed read is returned as that failure; `checkOwner` is `same`, `other` with the new id, or `failed` (never `same`) for an outage or an empty id. Mocked browser state (`tech-003-accept-decline.spec.ts`): the self read answers 500: the offer shows the ordinary error state with its support reference, no "not confirmed", no Accept, no check, zero POSTs.

**MINOR-3 (accepted, recorded).** Reading either store for an owner rewrites the storage with only that owner's entries (D-3), so a Wave 4 queued tap (`sent: false`, no owner) of ANOTHER appointment is deleted by any read before that appointment is next opened, and its one-time notice ("An earlier version of this app kept your ... tap") is then never shown. Accepted: such a tap is never sent in any case (FIX-TECH-016 Part 2); losing the notice only loses a hint, and keeping ownerless entries readable would keep a key and body on the device that no owner check can attribute.

**Flake guard.** The two polls for an emptied store after the offline sign-out in `tech-003-owner-bind.spec.ts` wait up to 15 s (were the 5 s default).

### 8.1 Evidence of the fix round

| Check | Result |
| --- | --- |
| Technician unit suite; typecheck, lint, prettier on touched files; `node --test scripts/*.test.mjs`; check-planning-docs | 63 files, 1185 passed, 1 todo; pass; pass; 240 pass, 0 fail; OK |
| Browser, technician project, `--no-deps`, ports 5990-5996, `fixora_test_techowner_e2e`: `tech-003-accept-decline` (with the two new mocked states), `tech-005`, `tech-016` (three files) | 46 passed |
| `tech-003-owner-bind --repeat-each=3` | 9 passed on this machine; **withdrawn as evidence by the second review** (section 9): the reviewer saw both sign-out cases fail every time at `6279c101`, because the offline sign-out leaves the tab on the browser's error page where the poll's storage read can never succeed. Fixed and re-run in section 9 |

### 8.2 Break-by-hand (committed at `8b08d393` first; restored after each)

| Break | Failed |
| --- | --- |
| `checkOwner` always answers `same` | unit `owner.test.ts` (other); browser MINOR-1 state (B is not shown the plain offer: the stored decline went on to the send path) |
| The offer screen ignores `other` | browser MINOR-1 state |
| The offer load ignores `!owner.ok` (falls back to a fixed owner) | browser MINOR-2 state (no error state; the stored response is shown) |
| `loadOwner` accepts an empty `user_id` | 2 unit tests (empty id; `checkOwner` never `same`) |
| `loadOwner` turns a failed read into an owner | 2 unit tests (failed read; `checkOwner` failed) |

## 9. Second review fix round (review of `6279c101`: product fix correct, one MAJOR in the tests, five minors)

**MAJOR (test).** In `tech-003-owner-bind.spec.ts` the sign-out happened while the device was offline; the app's move to its sign-in screen then fails, the browser shows its own error page (`chrome-error://chromewebdata`), and `localStorage` cannot be read there, so the old poll read "unreadable" and could never pass on a machine where that navigation fails (it passed on mine only because the navigation outcome differs by timing). Fixed without timeouts: `signOutOfflineThenReconnect` waits until the screen is left (the session runs its cleanups before it reports `signed_out`, and the app leaves the screen only after that), reconnects, opens `/health` on the app's origin with nobody signed in, and reads storage there with a strict read (`storedNow`, which throws instead of answering "unreadable"). Every storage read of the spec now uses the strict read.

**MINOR-1.** One gate for every send of a stored key: `lib/owner.ts` `ownerAllows(api, session, ownerId, correlationId, refuse)` returns `true` only for the same person and otherwise runs exactly one refusal (`other` or `failed`) and returns `false`; each of the five screens calls it once and then `if (!allowed) return;`, so a refusal body can no longer fall through to the send (the reviewer's mutation, emptying the appointment `other` body, now still sends nothing by construction). The availability and profile refusals are exported factories (`saveRefusal`, `stepRefusal`) with unit tests through the same gate (`components/owner-refusal.test.ts`: another person runs `onOwnerChanged` once; no answer shows the ordinary error or the failed notice and does not re-read). New mocked browser states: `tech-005-enroute.spec.ts` and `tech-020-visit-time-states.spec.ts`, each with "another person at the FIRST tap" and "another person at Check with Fixora" (zero POSTs, the screen reads again, nothing of A's shown or kept). Removing the gate from the appointment `run` (the reviewer's mutation 2) now fails three behavioural browser states, not only the source scan.

**MINOR-2.** Mocked browser states where the self read works at opening and fails (500) at the send, for the appointment and the visit time: zero POSTs, the ordinary error with its support reference, the stored entry kept. Treating `failed` as `same` in the gate (mutation 4) now fails both browser states as well as three unit tests.

**MINOR-3.** Section 8's wording is corrected above (when A's entry is deleted, and that it is never shown or sent before then).

**MINOR-4: G-OWNER-BIND-1, closed for the renewal-retry path by the follow-on branch `fix/tech-owner-bind-renewal-race` (section 10); a time-of-check window remains (section 10.2).** The window: the send helpers keep their own `withRenewal`, so if the session expired between the gate's GET and the POST and the renewal signed in person B, the POST would be retried under B with A's key and body. Server facts (confirmed by the lead, session A, 2026-11-29): idempotency keys are scoped by verified identity, so such a retry is a fresh request by B, not a replay of A's; en route, arrival, reschedule, cancel, the visit time and the offer responses are refused by each route's own authorization against the caller's OWN live assignment or offer, so B cannot act on A's job through them; the two that act on the caller's own records, the availability save and the profile start or submit, would write A's values into B's own availability or profile: a wrong write for B, not an exposure of A. Section 10 closes the renewal-retry path in the client for all of them; section 10.2 states what remains.

**MINOR-5 (left, recorded).** A first tap that meets `other` reloads the screen with no notice. None of the five screens has a generic "nothing was sent" notice outside the offline refusal (whose words name being offline, which would be untrue here), so none is added and no new wording is invented.

### 9.1 Evidence (head after this round; technician app rebuilt first)

| Check | Result |
| --- | --- |
| Technician unit suite | 64 files, 1193 passed, 1 todo |
| Technician typecheck, lint; prettier on touched files; e2e-tests typecheck and lint | pass |
| `node --test scripts/*.test.mjs`; check-planning-docs | 240 pass, 0 fail; OK (190 files) |
| Browser, technician project, `--no-deps`, ports 5990-5996, `fixora_test_techowner_e2e`: `tech-003` (both files), `tech-005`, `tech-016` (three files), `tech-020-visit-time-states` | 73 passed |
| `tech-003-owner-bind --repeat-each=3 --workers=1` | 9 passed (load average about 7) |
| the same under CPU load (16 `yes` processes on 16 cores, load average about 35) | 9 passed |

### 9.2 Break-by-hand (committed at `fb38b2f1` first; each restored with `git checkout`, the app rebuilt after)

| Break | Failed |
| --- | --- |
| Appointment `run` ignores the gate (`if (!allowed) return;` removed) | all three new `tech-005` states |
| Visit time `run` ignores the gate | all three new `tech-020-visit-time-states` states |
| The gate treats `failed` as `same` | 3 unit tests; the send-time 500 state of `tech-005` and of `tech-020` |
| Availability `other` does not re-read the context | 1 unit test |
| Profile `other` does not re-read the context | 1 unit test |
| Both sign-out clears unregistered | `tech-003-owner-bind` offer sign-out case (the strict on-origin read finds A's entry) |

## 10. G-OWNER-BIND-1 closed for the renewal-retry path: no retry under another person after a renewal (branch `fix/tech-owner-bind-renewal-race`, from `e3a5a49a`)

**Change (client only, `apps/technician`; no per-screen settle-table change).** `ownerAllows` now returns an `OwnerGate` (or `undefined` when it refused): `gate.session` is the session the send helper is given, and its `withRenewal` wraps the real one: the first attempt goes out as before; when the answer is "session expired" and the real `withRenewal` has renewed, the wrapper reads the owner again (`checkOwner`, the same rule as the gate) BEFORE the retry, and on another person or no answer (an outage or no person named) the retry is dropped (no request), answering the helper with an `aborted` failure that is not an expiry (so the renewed session is left signed in), and every later attempt of that send is dropped too. Each of the five screens calls `if (gate.stopped()) return;` right after the send and before using its answer: `stopped()` runs the same refusal as the gate (`other`: the screen reads again as the new person, the entry kept until that person's read deletes it, nothing of A's shown; `failed`: the ordinary error). So nothing names A's action to B and nothing resolves A's entry. Edits per screen: the gate variable, the session passed to the send helper, and that one line.

**Tests.** Unit `lib/owner-renewal.test.ts` on the real session controller: the same person after the renewal (the retry goes out once), another person (one send, the session still signed in, `stopped()` and the `other` refusal; later attempts dropped without a request), the owner read failing after the renewal, no person named after the renewal, and no renewal at all (the owner is not read again). Mocked browser states, one per class of screen, where the first POST answers 401 (`AUTH_CREDENTIAL_EXPIRED`) and the fixture provider's renewal signs in while the self read now names person B: the appointment (`tech-005-enroute.spec.ts`), the offer (`tech-003-accept-decline.spec.ts`) and the availability editor (`tech-004-schedule.spec.ts`): exactly ONE POST, no "not confirmed", no confirmed state, the stored entry gone after the reload as B.

**Break-by-hand (committed at `cfed88f8` first; restored and the app rebuilt after each).** No re-check after the renewal: 3 unit tests and all three browser states (two POSTs). The appointment screen ignores `stopped()`: its browser state. `stopped()` never reports: 3 unit tests.

**Evidence (head of this branch).** Technician unit suite 65 files, 1198 passed, 1 todo; technician typecheck and lint pass; e2e-tests typecheck and lint pass; prettier on touched files pass; `node --test scripts/*.test.mjs` 240 tests, 239 pass, 1 skipped, 0 fail; check-planning-docs OK (190 files). Browser, technician project, `--no-deps`, ports 5990-5996, `fixora_test_techowner_e2e`, technician app rebuilt first: `tech-003` (both files), `tech-004-schedule`, `tech-005`, `tech-016` (three files), `tech-020-visit-time-states`: 98 passed.

### 10.1 Review of `846402bb` (one MAJOR in the tests, four minors)

**M-1.** A source-scan pin (`lib/source-scan.test.ts`, "G-OWNER-BIND-1: every gated send goes out on gate.session ...") checks, in all five screens and for EACH send call (`sendReschedule`, `sendCancel`, `sendProgress`, `sendAccept`, `sendDecline`, `sendSchedule`, `sendAvailability`, `sendStep`), that the helper is given `gate.session` (never the raw session), that it comes after the gate and before the one `if (gate.stopped()) return;`, and that nothing between the last send and that check uses the answer (no resolve, show, report, announce, draft, attempt or send notice). New browser renewal-race states (first POST answers 401 `AUTH_CREDENTIAL_EXPIRED`, the renewal lands on person B, exactly one POST): the visit time (`tech-020-visit-time-states.spec.ts`), profile onboarding (`tech-001-context.spec.ts`: the start; A's stored start stays on the device under A until B's own read deletes it, never sent) and the appointment's reschedule and cancel (`tech-004-schedule.spec.ts`).
**m-1.** Every renewal-race state asserts no `session_expired` state (no sign-in prompt): the dropped retry is not an expiry.
**m-2.** `tech-005-enroute.spec.ts`: the send answers 401 and the renewal is the SAME person: exactly two POSTs with the same key, the confirmed state, no expiry prompt.
**m-3.** Wording corrected: closed for the renewal-retry path only (10.2).
**m-4.** When the owner re-check after a renewal is itself refused as expired (its own renewal fails), the gate's `failed` refusal runs, so each screen shows its ordinary error state with `session_expired` (profile onboarding: its failed notice) instead of the settle table's expired branch; the stored key is kept, so the next press after signing in again still sends the same key (the profile-onboarding comment says so). The re-check now carries its own correlation id.

### 10.2 What remains (time-of-check window, not closed in the client)

Between the gate's owner read and the FIRST POST of a send, the credential can still change without a renewal by this send: another request's concurrent renewal, or person B signing in in another tab of the same browser profile. That first POST then goes out under B with A's key and body. Only a server-side binding of an idempotency key to its first actor closes it fully. Per the server facts above: idempotency keys are scoped by verified identity (a fresh request by B, never a replay of A's); en route, arrival, reschedule, cancel, the visit time and the offer responses are refused by each route's own authorization against B's own live assignment or offer; the availability save and the profile start or submit would write A's values into B's OWN availability or profile (a wrong write for B, not an exposure of A). Recorded; no founder decision.

### 10.3 Evidence and break-by-hand (committed at `34c07079` first; each restored, the app rebuilt)

| Break | Failed |
| --- | --- |
| Visit time sends on the raw session | the scan pin; the `tech-020` renewal-race state |
| Profile onboarding sends on the raw session | the scan pin; the `tech-001` renewal-race state |
| Profile onboarding's stop check removed | the scan pin; the `tech-001` renewal-race state |
| A dropped retry answered as an expiry (401) instead of `aborted` | all seven other-person renewal-race states (the expiry prompt appears) |
| Reschedule sends on the raw session | the scan pin; the `tech-004` reschedule renewal-race state |

**Evidence (this round, technician app rebuilt first).** Technician unit suite 65 files, 1199 passed, 1 todo; technician typecheck and lint pass; e2e-tests typecheck and lint pass; prettier on touched files pass; `node --test scripts/*.test.mjs` 240 tests, 239 pass, 1 skipped, 0 fail; check-planning-docs OK (190 files). Browser, technician project, `--no-deps`, ports 5990-5996, `fixora_test_techowner_e2e`: `tech-001-context` (with the new profile state), `tech-003` (both files), `tech-004-schedule`, `tech-005`, `tech-016` (three files), `tech-020-visit-time-states`: 117 passed.
