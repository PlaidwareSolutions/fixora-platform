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
