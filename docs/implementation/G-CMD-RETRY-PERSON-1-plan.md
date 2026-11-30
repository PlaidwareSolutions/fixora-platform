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
