# G-CMD-RETRY-PERSON-1: a submission's retry is bound to the person it was started for (plan)

**Status:** IN PROGRESS. Branch `fix/command-retry-person-bound`, cut on `origin/train/3-base` at `68337e7c`.
**Authority:** lead ruling, session A, 2026-11-29 (engineering; not an owner decision). Design: `docs/implementation/FIX-AUTH-CLIENT-RENEWAL-SUBJECT-plan.md` section 10.1. Also folds in the three minors of the second review of `f641038a` (m1, m2, m3).

## 1. The gap (facts at `68337e7c`)

`packages/api-client/src/command.ts:58-90` `runCommand` sends one intent up to `attempts` times (3 by default), sleeping between attempts on `timeout`, `offline`, `in_progress`, `rate_limited` and `unavailable` (`RETRIED`, 46-52; `Retry-After` up to 10 s, 44). Each caller wraps ONE attempt in `session.withRenewal`, and `withRenewal` records the generation when that attempt starts (`packages/auth-client/src/session.ts:329-345`). So if another call's renewal (or a sign-out and a sign-in) changes the person during the sleep, attempt 2 records the new generation and goes out under person B with person A's intent, key and body. The controller cannot tell: to it attempt 2 is a new call.

Call sites (every `runCommand` or `submitCommand` outside `apps/technician`, verified with `git grep`):

| App | Wrapper | Callers of the wrapper |
| --- | --- | --- |
| `apps/homeowner` | `src/lib/commands.ts:32-43` `submitCommand` (the only `runCommand`) | `lib/use-server.ts:111`, `lib/capture/flow.ts:160`, `lib/diagnose/flow.ts:59`, `lib/booking/use-booking.ts:40`, `lib/onboarding-property/use-command-book.ts:31`, `lib/tracking/use-appointment-action.ts:51` (`app/onboarding/terms/page.tsx:25` is a comment only) |
| `apps/contractor` | `src/lib/commands.ts:32-43` `submitCommand` (the only `runCommand`) | `lib/use-server.ts:116`, `components/credentials.tsx:278, 308` |
| `apps/operations` | `src/lib/review/review-api.ts:68-84` `submit` (the only `runCommand`) | every review command of that file |
| `apps/management`, `packages/staff-shell` | none: no `runCommand` or `submitCommand` | - |
| `apps/technician` | out of scope (session D builds on this head) | - |

Every wrapper takes `session: Pick<SessionController, 'withRenewal'>` and is given the app's real controller by its callers, so the fix lives in the three wrappers only.

## 2. Package API (final; documented in both package READMEs)

**`@fixora/auth-client`** (additive):

```ts
interface BoundSession {
  /** As `withRenewal`, but every call is sent under the generation of `bind()`; once it has moved the call is NOT made and `SessionChangedError` is thrown. */
  withRenewal<T>(call: () => Promise<T>, isExpired: (answer: T) => boolean): Promise<T>;
  /** `true` while no person change and no sign-out has happened since `bind()`. */
  current(): boolean;
}
interface SessionController { bind(): BoundSession; /* existing members unchanged */ }
class SessionChangedError extends Error {}
```

**`@fixora/api-client`** (additive): `RunCommandOptions.stillCurrent?: () => boolean`, checked before every attempt after the first (after the wait). When it answers `false` the run ends with `{ ok: false, state: 'aborted', failure: { kind: 'aborted', correlationId: intent.correlationId }, intent }` (the existing kind and state, `failure.ts:23, 42, 91`) and nothing is sent. Without the option the code path is exactly today's.

**Wrapper pattern:** `const bound = session.bind?.(); const via = bound ?? session; runCommand((intent) => via.withRenewal(() => send(intent), isExpiredAnswer), { ...today, ...(bound ? { stillCurrent: bound.current } : {}) })`. The wrapper's `session` type becomes `Pick<SessionController, 'withRenewal'> & Partial<Pick<SessionController, 'bind'>>`, so the test fakes that pass only `withRenewal` keep today's behaviour.

## 3. Behaviour table

| During the run | Attempt 2 (after a retryable failure and the wait) | Outcome |
| --- | --- | --- |
| Nothing changes | sent, same intent | as today |
| Same person renewed (generation unchanged) | sent | as today |
| Another call's renewal found another (or unnamed) person | not sent | `aborted` |
| Sign-out (with or without a sign-in after it) | not sent | `aborted` |
| Session marked expired, same person signs in again in place | sent (generation unchanged: the same person) | as today |
| A wrapper with no `bind` (test fake) | sent | as today |

**m1 (second review of `f641038a`).** A caller whose own generation is current but who joins a renewal that started before the counter moved got `'changed'` and returned its expired answer with no resend and no sign-in prompt. `withRenewal` now starts ONE fresh renewal in that case (`renewal === 'changed'` and the generation still the caller's), then proceeds as usual.

## 4. Tests

- `packages/auth-client`: `bind()` `current()` true, false after a person change, false after a sign-out, still true after a same-person renewal; the bound `withRenewal` throws without calling once stale; a bound call sent before a change is never resent. m1: a caller sent after a change that joins the stale renewal gets one fresh renewal and its resend.
- `packages/api-client`: `stillCurrent` false after attempt 1: one send, `aborted`, the intent kept; true: as today; checked after the wait, not before attempt 1.
- Apps (unit, on the real session controller): homeowner and contractor `commands.test.ts`, operations `review-api.test.ts`: a 503, then a sign-out (and for homeowner a person-changing renewal by another call) during the wait: ONE send, `aborted`; no change: three sends as today.
- Browser (written, not run): homeowner (`tests/e2e/src/specs/ho-001-journeys.spec.ts`): the household POST answers 503 with `Retry-After: 6`; during the wait the person signs out and B signs in through the fixture screen: exactly ONE POST. Operations (`apps/operations/e2e/specs/review.spec.ts`): the complete POST answers 503 with `Retry-After: 6`; during the wait the reviewer signs out: exactly ONE POST to `/complete`.

Break-by-hand: `stillCurrent` ignored (app and api-client tests see two or three sends); `current()` always true; `signOut()` not moving the generation (already covered); the wrapper not passing `stillCurrent`; m1 fresh renewal removed.

## 5. Open questions

- **Q1. Throw or answer when a bound call is stale?** The bound `withRenewal` cannot make up an answer of the caller's type `T`, so it throws `SessionChangedError` without sending. `runCommand` with `stillCurrent` never reaches it (it checks first), and attempt 1 is sent in the same tick as `bind()`. Recommended: throw (fails closed, nothing sent); a caller that drives its own retries checks `current()` first. Alternative: a third `stale: () => T` argument; rejected as a wider API for no current caller.

## 6. Out of scope

`apps/technician` wrappers (session D). Read paths (`readWith`, loads) are not retried by `runCommand` and are not changed.

## 7. Implementation record

**Built as planned (Q1: throw).** `packages/auth-client/src/session.ts`: `SessionController.bind(): BoundSession`, `BoundSession { withRenewal<T>(call, isExpired): Promise<T>; readonly current: () => boolean }` (`current` is a function property so it can be passed as is; the lint rule `unbound-method` refuses a method there), `SessionChangedError`; all three exported from the package root. The controller's own `withRenewal` and the bound one share `withRenewalAt(sentAs, call, isExpired)`. m1: one fresh `renew()` when the joined renewal answered `'changed'` and the caller's generation still holds. `packages/api-client/src/command.ts`: `RunCommandOptions.stillCurrent`, asked only when `attempt > 1`, before the send; `false` returns `{ ok: false, state: 'aborted', failure: { kind: 'aborted', correlationId: intent.correlationId }, intent }`. Without the option the condition is false and the loop is the earlier one. Wrappers: `apps/homeowner/src/lib/commands.ts` and `apps/contractor/src/lib/commands.ts` `submitCommand`, `apps/operations/src/lib/review/review-api.ts` `submit`. m2: the unused `restores` counter removed from `stytch.test.ts`. m3: the README paragraph rewrapped to 100 columns. Both package READMEs document the API.

**Tests added.** auth-client: m1 (a call sent after the change that joins the older renewal: one fresh renewal, its resend, A's call never resent) and five `bind()` cases (current through a same-person renewal with a normal resend; stale after another call's renewal to B, the bound call rejected with no request; stale after a sign-out even when the same person signs in again; stale after a person-changing sign-in, a new bind current; current through an expiry and the same person signing in again in place). api-client: three cases (aborted after the wait with one send and the intent kept, asked only after the wait; retried as today while true; never asked without a retry). homeowner and contractor `commands.test.ts`: three each (a 503 then a sign-out in the wait; a 503 then another call's renewal to another person; a 503 with the same person, three sends, one key). operations `review-api.test.ts`: two (a 503 then a sign-out in the wait: one request; same reviewer: retried, one success). Browser (written, not run): `tests/e2e/src/specs/ho-001-journeys.spec.ts` "G-CMD-RETRY-PERSON-1: a 503, then A signs out and B signs in during the wait" (Retry-After 6, client-side navigation only, exactly one POST); `apps/operations/e2e/specs/review.spec.ts` "G-CMD-RETRY-PERSON-1: a 503, then a sign-out and a sign-in during the wait" (exactly one POST to `/complete`).

**Evidence.** `packages/auth-client` 102 passed. `packages/api-client` 39. `apps/homeowner` 915. `apps/contractor` 249. `apps/operations` 268. `apps/management` 192. `packages/staff-shell` 77. `apps/technician` 1515 passed, 1 todo (unchanged code; run because the interface gained `bind`). `@fixora/architecture-tests` 251. Typecheck and lint of the eight workspaces: 27 tasks successful (one existing homeowner warning). `@fixora/e2e-tests` typecheck and lint clean. Not run: browser and integration (lead's limit).

**Break-by-hand (committed first, restored after each).** BK1 `runCommand` ignores `stillCurrent`: api-client 1, homeowner 2, contractor 2, operations 1 fail. BK2 `current()` always true: auth-client 3, homeowner 2 fail. BK3 the homeowner wrapper does not pass `stillCurrent`: homeowner 2 fail (attempt 2 then reaches the stale bound call, which refuses). BK4 m1 fresh renewal removed: 1 fails. BK5 the bound call does not refuse when stale: 1 fails.

## 8. For session D (technician send helpers)

Build on this head; the package API is final:

1. Bind once per submission, before the first attempt: `const bound = session.bind();` (`session` is the app's `SessionController`; for the owner gate, `gate.session` wraps `withRenewal` only, so bind the REAL controller and route sends through the gate as today: the gate's `withRenewal` must call `bound.withRenewal`, not the raw controller's, for the send).
2. Send every attempt through `bound.withRenewal(() => send(intent), isExpiredAnswer)`.
3. Pass `stillCurrent: bound.current` to every `runCommand` (as a property, `bound.current`, not a method call).
4. A helper that retries on its own (outside `runCommand`, for example the offline replay or a "Check with Fixora" re-send) checks `bound.current()` before each retry and stops without sending when it is `false`; a stale `bound.withRenewal` rejects with `SessionChangedError` (exported) and sends nothing, so catch it where a send could start after a wait.
5. Treat the outcome state `aborted` (failure kind `aborted`) as "nothing sent; the person may have changed": no error copy is needed beyond what the screen already does on a remount; keep any stored intent for its owner (the owner-checked stores already never show it to another person).
6. Tests in the same shape: a 503, then a sign-out (or another call's renewal to another provider subject) during the `sleep`: one send, `aborted`.

## 9. Review fix round 1 (HIGH review of `d590b574`: one MAJOR, four minors)

Merged `origin/train/3-base` (`f63cddde`, session B's sign-off and report-a-problem controls) first, without conflict.

**MAJOR 1 (fixed): bind once per user action, or once per mounted screen.**

- `submitCommand` (homeowner, contractor) takes `session: SubmitSession = Pick<SessionController, 'withRenewal' | 'bind'> | BoundSession`. A `BoundSession` (it has `current`) is used as is; the controller is bound for this one submission. A stale binding answers `aborted` at once, without a request (`boundOf`, exported). There is no unbound form.
- Homeowner `createCaptureFlow` and `createIntakeFlow` bind once at creation (each is created per mount of its screen with `useMemo`; a person change remounts it under `Protected`), and every command of the flow defaults to that binding: an upload handle's request, PUT, confirm, the frees of its abandoned assets, every retry and the discard; every answer of `saveAnswers`; the grant, withdraw, people confirmation, abandon and submit. The upload loop checks the binding at the top of every iteration, after the abandon flush, after the PUT and before the confirm, and once it is stale stops with `cancelled` (not retryable) without flushing abandons or retrying anything; `flushAbandons` stops at a stale binding; `reasonOf` maps `aborted` to `cancelled`, not retryable.
- Homeowner command hooks bind once per mount (`const [owner] = useState(() => session.bind())`): `useCommandBook` (every multi-step action: grant then join, the equipment and waitlist steps), `useCommand` (`lib/use-server.ts`), `useSend` (booking), `useAppointmentAction` (tracking). Contractor `useCommand` likewise.
- Contractor evidence upload: moved from `components/credentials.tsx` into `lib/credential-upload.ts` `uploadEvidence` (bound once; the request and the confirm on the same binding; a stale binding after the PUT ends it as `gone`, nothing confirmed). The component maps the result as before.
- Operations `review-api.ts` `submit`: one command per action (bound per submission); the drafts' kept intent is dropped on `aborted`.
- Kept intents: an intent book (`intent-book.ts`) and the hooks' `useCommand` drop the intent of an `aborted` run; the operations drafts forget it. Decision: drop, not key the book to the binding, because the book already belongs to one mount (one person) and dropping is the smaller rule.
- **The orphaned upload loop after a person change** ends as `cancelled`: one anonymous `upload_failed` funnel event (route and reason only), A's unverified asset is left un-freed, nothing is sent under B, and A recovers it later through the existing unfinished-asset removal.
- **Unmount cancel of uploads: not done.** Cancelling on unmount would also stop a same-person upload when the person navigates away (today it finishes and is confirmed), and the cancel path frees the asset (an abandon). With the flow bound to its mount, a remount after a person change already sends nothing more from the old loop (tested), so the cancel would buy nothing for the gap and change same-person behaviour.

**Sweep (homeowner, contractor, operations, management, staff-shell): every user action that sends more than one command or re-sends a stored intent.**

| Where | What | Handling |
| --- | --- | --- |
| homeowner `lib/capture/flow.ts` upload `run()`/`work()`, `discard()` | request, PUT, confirm, abandons, retries | flow binding; loop checks; stops `cancelled` |
| homeowner capture screen withdraw (`components/capture/capture-screens.tsx` 594-615) | discards then `withdrawConsent` | the same flow binding |
| homeowner `lib/diagnose/flow.ts` `saveAnswers` | one command per changed answer | flow binding; stops at the first `aborted` |
| homeowner `onboarding/onboard-flow.tsx` 201/222 | grant then join | `useCommandBook` mount binding |
| homeowner `onboarding/equipment-flow.tsx`, `waitlist-flow.tsx`, `notifications/inbox-screen.tsx`, `service-work/scope-change-screen.tsx` | kept intents across presses, multi-step | `useCommandBook` mount binding; aborted dropped |
| homeowner `service-work/completion-screen.tsx` (session B) | one command per tap, failed attempt kept | `useCommandBook` mount binding (see finding below) |
| homeowner `booking/use-booking.ts`, `tracking/use-appointment-action.ts`, `lib/use-server.ts` `useCommand` | kept intent across presses | mount binding; aborted dropped |
| contractor `lib/credential-upload.ts` | request, PUT, confirm | one binding; `gone` after the PUT |
| contractor `lib/use-server.ts` `useCommand` | kept intent across presses | mount binding; aborted dropped |
| operations `lib/review/review-api.ts` | one command per action; intent kept in epoch-keyed drafts | per-submission binding; aborted forgets; drafts cleared at sign-out and keyed by epoch |
| management, staff-shell | no command with a key (`confirmRecentSignIn` is a keyless single call; reads only) | nothing to bind |

**Completion book finding (session B's `completion-actions.ts`, read only).** The book is `useCommandBook(retry)` inside `CompletionScreen` (`completion-screen.tsx:56`), a `useRef` of the hook (per mount), rendered under `<Protected>` (`:294-301`), whose children are keyed by the epoch (`protected.tsx`). So it does NOT outlive the mount: a person change remounts the screen and drops the book; a sign-out unmounts it. Proven in `apps/homeowner/src/lib/person-bound.test.ts` on the real controller: the same person after an in-place step-up reuses the kept key; after another person signs in in place the epoch moves (the screen remounts) and the new mount sends a new key, never the kept one; plus a source scan pinning the hook-local book, the `Protected` wrapper and the epoch key. No edit to session B's files.

**MINOR 1 (fixed).** Both browser states assert no page error (`page.on('pageerror')`): the run must end by the runner's own `aborted`, not by a rejected send. **MINOR 2 (fixed).** `bind` is required in every production session type (`SubmitSession`, `CaptureDeps`, `FlowDeps`, `ReviewDeps`, `EvidenceUploadDeps`); no test fake needed changing. **MINOR 3 (recorded).** README and register: a person change made in another tab is not seen by this tab's controller until a renewal or an arrival here names the other person; whether the identity provider's token store is shared across tabs is unverified. **MINOR 4 (fixed).** README: `current` is a function property, passed as `bound.current`, called as `bound.current()`.

**Evidence.** homeowner 947 passed; contractor 252; operations 268; management 192; staff-shell 77; auth-client 102; api-client 39; architecture 251; typecheck and lint of the touched apps clean (one existing homeowner warning, `diagnose-views.tsx:240`).

**Break-by-hand (committed first, restored after each).** BH1 capture flow binds per command: 2 fail. BH2 capture loop checks removed: the backoff test fails (the file is sent again; before that test was added the break survived, because `submitCommand`'s own check also stops the commands). BH3 intake flow binds per command: 2 fail. BH4 intent book keeps aborted intents: 1 fails. BH5 `submitCommand` stale pre-check removed: 1 fails. BH6 contractor confirm on a fresh bind and no check after the PUT: 1 fails. BH7 a hook binds per command: the source scan fails.

**For session D (technician), in addition to section 8.** Bind once per mounted screen or user action, not per command: a screen's send helpers, its owner gate's re-check, its kept intents and any loop share one `BoundSession`; a loop checks `bound.current()` at the top of each iteration and after every long await; an intent kept after `aborted` is dropped; a `BoundSession` can be passed wherever a session is taken (it has `withRenewal`), and `bound.current` is passed as is to `stillCurrent`.
