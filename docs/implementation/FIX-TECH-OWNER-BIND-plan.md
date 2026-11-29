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
| Browser, unmocked | `tests/e2e/src/specs/tech-owner-bind.spec.ts` (no `page.route` except to make A's send go unanswered): A accepts an offer whose answer is lost (unresolved, stored), signs out: the store is gone; B signs in on the same device and opens the same offer: nothing of A's is shown, the POST count stays 0. Same for an appointment's en-route tap. A second case leaves A's entry WITHOUT a sign-out (the session lapses): B signs in, opens the screen, nothing of A's is shown or sent, and A's entry is deleted |
| Existing specs | `tech-003`, `tech-004-schedule`, `tech-005`, `tech-016-appointment-taps`, `tech-020-visit-time-states`: seeded entries carry the mocked or real owner; behaviour otherwise unchanged |
| Finding queue | Verified, not changed: `offline-queue.ts` and `finding-intents.ts` are owner-bound and cleared at sign-out; a unit test adds the A queues, sign-out, B signs in case (section 5) |

## 4. Open decisions and gaps

None registered. The lead may wish to confirm D-4's keeping of the Wave 4 one-time notice (it names an action word on an appointment the server let the current person read; it never sends).

## 5. Audit of technician device storage

To be completed in the implementation record (section 7).

## 6. Hand-off to PR #523 (FIX-TECH-017)

To be completed in the implementation record (section 7).

## 7. Implementation record

To be completed.
