# FIX-AUTH-CLIENT-RENEWAL-SUBJECT: a renewal or in-place re-sign-in that cannot name the same person fails closed (plan)

**Status:** IN PROGRESS (built; browser states written, not yet run). Branch `fix/auth-client-renewal-subject`, cut on `origin/train/2-base` at `24f48f5b`.
**Ruling (lead, session A, 2026-11-29):** fix the root cause in `packages/auth-client` so that a renewal or an in-place re-sign-in whose signed-in subject cannot be compared with the earlier one is treated as a different person (the registered session cleanups run and mounted screens remount), for every app that uses the package. Lead note of the same day (from the technician lead): the scope is wider than the unknown-subject rule, because `renew()` and the public `restore()` make no comparison at all.
**Precedents:** `docs/implementation/FIX-TECH-OWNER-BIND-plan.md` section 8 MINOR-1, sections 9 and 10; `docs/implementation/FIX-TECH-OWNER-BIND-2-plan.md` ("Same exposure, reported, not fixed", about line 100); FIX-HO-001 review 16 (the in-place comparison this plan extends).

All line numbers are at `24f48f5b`.

## 1. How `session.ts` decides "same person" today

State kept by the controller (`packages/auth-client/src/session.ts`):

- `let epoch = 0;` (line 92) and `let person: string | undefined;` (line 94: "The provider's id of the person last signed in, for the in-place re-sign-in comparison").
- `set(status, signedOutByUser, bump)` (lines 97-112): `bump` adds 1 to `epoch` and always notifies; `epoch` is published on the state only when above 0 (line 107).
- `subjectOf()` (lines 114-120) returns `provider.subject?.()`, and `undefined` when the provider has no `subject` or it throws.

There is exactly one comparison in the file, in `signIn()` (lines 200-213):

```ts
const now = subjectOf();
// a different person over an expired session: nothing of the first person stays (review 16)
const other =
  before === 'session_expired' &&
  person !== undefined &&
  now !== undefined &&
  now !== person;
if (now !== undefined) person = now;
if (other) {
  options.destinations?.clear();
  runCleanups();
}
set('signed_in', false, other);
```

Every path where a person is signed in or kept, and what happens:

| Path | Lines | Subject read? | What happens today |
| --- | --- | --- | --- |
| `restore()` (page load, and the "try again" of the `unavailable` state) | 174-189 | after only: `if (outcome === 'signed_in') person = subjectOf();` (181) | No comparison. `person` is overwritten (to `undefined` too, when unknown). No cleanups, no epoch bump. |
| `signIn()` over `session_expired` (the in-place panel of `Protected`) | 190-219 | before = remembered `person`; after = `subjectOf()` | Cleanups + `destinations.clear()` + epoch bump ONLY when before and after are both known and differ. Before unknown, after unknown, or both unknown: treated as the same person (screen kept, nothing cleared). When after is unknown, `person` keeps the earlier value (208). |
| `signIn()` from `signed_out` / `signing_in` / `restoring` | 190-219 | after only | No comparison (no earlier person is mounted). `person` set when known. |
| `signIn()` while `signed_in` (address attach, `set_password`, step-up on a held session) | 190-219 | after only | `before !== 'session_expired'`, so no comparison at all. |
| `renew()` inside `withRenewal` | 137-149, 286-292 | never | `provider.restore()` and `=== 'signed_in'` only. No subject read, `person` not updated, no cleanups, no bump. `withRenewal` then resends the SAME call (the first person's stored key and body) under whoever the provider now holds (289), and marks expired only if the resend is still refused (290). |
| `signOut()` | 293-300 | n/a | `person = undefined`, cleanups, `signed_out` with `signedOutByUser`. |

Where a subject can be unknown:

- **Before** (`person === undefined` while someone is signed in): the provider has no `subject` (the fixture adapter, `adapters/fixture.ts` lines 44-73, has none; so do every app's `UNAVAILABLE` provider and every app's unit-test `scriptedProvider`); or `subject()` returned `undefined` at the earlier `restore()` (181 overwrites with `undefined`) or the first `signIn()`.
- **After**: same causes at the moment of the renewal or re-sign-in; or `subject()` throws (114-120).
- **Both**: any provider without `subject` (fixture, scripted test providers).

Agreement with the lead's notes (all verified against the code): (1) correct: `renew()` never reads a subject, never updates `person`, never runs cleanups; `withRenewal` resends under the renewed session; the public `restore()` assigns with no comparison. (2) correct. (3) and (4): covered in section 2. One precision: the public `restore()` over a different person is **not reachable from any caller today**. Every caller runs it only while the state is `restoring` or `unavailable` (`apps/*/src/lib/app-context.tsx` boot effect; `apps/{homeowner,technician,contractor}/src/app/page.tsx:32` and `components/protected.tsx:68`, both inside the `unavailable` branch; `packages/staff-shell/src/access-gate.tsx:30`, `retry: 'restore'` only for `unavailable`, `gate.ts:63-70`), and `unavailable` is only ever set by `restore()` itself (a failed `signIn()` keeps the earlier state, line 216). So after a person has been signed in, nothing calls `restore()` again. The package exports it, so the rule below covers it anyway (cheap, and it closes the hole for a future caller).

## 2. The proposed rule

### 2.1 One comparison for every way into `signed_in`

New controller state: `held: boolean`, true from the first time any person reaches `signed_in` on this controller until `signOut()` (which sets it false together with `person = undefined`). `held` exists because `person` alone cannot say "someone was here but could not be named".

One private function, `arrive(now: string | undefined): 'first' | 'same' | 'changed'`, used by `signIn()` (outcome `signed_in`), `renew()` (outcome `signed_in`) and `restore()` (outcome `signed_in`):

- `!held` (nobody earlier on this controller): `'first'`. No cleanup, no bump. `person = now`, `held = true`.
- `held` and `person !== undefined` and `now !== undefined` and `now === person`: `'same'`. Nothing cleared.
- otherwise (`held` and the two differ, or either is unknown): `'changed'`, fail closed: `options.destinations?.clear()`, `runCleanups()`, epoch bump (`set('signed_in', false, true)`), and `person = now` (which is `undefined` when the new subject is unknown, so the NEXT arrival also fails closed until a known subject is seen; deliberate: the controller then genuinely does not know who is there).

Behaviour table (A, B are known subjects; `?` unknown):

| Earlier (`person`) | Now (`subject()`) | Result | Cleanups | `destinations.clear()` | Epoch | Resend (renewal only) |
| --- | --- | --- | --- | --- | --- | --- |
| A | A | same | no | no | unchanged | yes, once (as today) |
| A | B | changed | yes | yes | +1 | **no** |
| ? | B | changed | yes | yes | +1 | **no** |
| A | ? | changed | yes | yes | +1 | **no** |
| ? | ? | changed | yes | yes | +1 | **no** |
| (nobody: `held` false) | anything | first | no | no | unchanged | n/a |

Where the rule applies: (a) `signIn()` over `session_expired` (today's case, widened to unknowns); (b) `renew()` (new); (c) `restore()` while `held` (new; unreachable today, see section 1). Open question Q1 asks whether (d) `signIn()` while `signed_in` (attach, `set_password`, step-up) is included; recommended: yes.

### 2.2 What "fail closed" does concretely

- `runCleanups()`: every `session.onSignOut(...)` registration runs (the same set sign-out runs). Today these are, among others: the technician's intent and offline stores (`apps/technician/src/lib/*-intents.ts`, `offline-queue.ts`, `pending-intents.ts`), the homeowner's in-memory stores (`lib/property/stores.ts`, `lib/capture/flow.ts`, `lib/diagnose/flow.ts`, `lib/pwa/local-state.ts`), and the staff shell's profile and services (`packages/staff-shell/src/services.tsx`). Exact list re-derived from `git grep onSignOut` in the implementation turn.
- `destinations.clear()`: the remembered deep link is dropped.
- Epoch bump: the state becomes `{ status: 'signed_in', epoch: n+1 }` and listeners are told. Consumers keyed on it: `Protected` remounts its children (`apps/{homeowner,technician,contractor}/src/components/protected.tsx:27-30, 49-51`, `key={mountId}`); the contractor organization resolver remounts (`apps/contractor/src/lib/organization.tsx:83`); staff drafts read another epoch as empty (`packages/staff-shell/src/drafts.ts:41,60`); staff access answers reset (`packages/staff-shell/src/use-access.ts:65,81,125`); the technician replay stops and forgets its remembered id (`apps/technician/src/lib/offline-replay.ts:169-173, 222, 355`).
- Status: stays `signed_in` (the new person IS signed in; nothing asks them to sign in again).
- Nothing else is cleared: the provider's session is the new person's and is kept.

### 2.3 Renewal: cleanups and remount, AND no resend (lead point 4)

`renew()` becomes `Promise<'same' | 'changed' | 'failed'>`, still one shared promise for concurrent callers (`renewing`, line 139), with `arrive()` run once inside it, and only if the state is still `signed_in` when the provider answers (a sign-out during the renewal wins: `'failed'`, nothing bumped). `withRenewal`:

- `'same'`: resend once, exactly as today (lines 289-290).
- `'failed'`: no resend, `markExpired()`, as today.
- `'changed'`: **no resend**; return the first (expired) answer; **do not** `markExpired()` (the session is live and belongs to the new person, who must not be put on a sign-in panel). The epoch bump has already remounted the screens, so the caller's component is gone; a non-component caller that receives the expired answer is either cleared by its cleanup or stopped by its own epoch check (offline replay).

Why both, and not only one: running the cleanups without dropping the resend would still send the first person's stored key and body under the second person's session (the request is already in the caller's closure; a remount does not cancel it). Dropping the resend without the cleanups would leave the first person's state on the mounted screen (the FIX-TECH-OWNER-BIND-2 "same exposure"). Alternative rejected: resend after the cleanups (sends A's body as B); `markExpired()` on change (asks the new, valid person to sign in again for nothing, and the in-place sign-in that follows would then compare B with B and keep a screen that was already wiped by the remount anyway).

Effect on the technician's per-screen gate (`apps/technician/src/lib/owner.ts:101-154`): with a known, changed subject the package now returns before the gate's second call, so `bound.withRenewal` never reaches its re-check (`renewed` stays false), the helper gets the expired answer, `stopped()` answers false, and the screen has already remounted. With the same provider subject and a server-side person change (the technician's mocked states, where the fixture token does not change), the package says `'same'`, resends, and the gate's re-check catches it exactly as today. The gate stays (section 5).

## 3. Consumers, and whether the subject is known in normal operation

THE KEY RISK is a provider that commonly answers no subject: failing closed would then remount every screen and drop typed input on every renewal. Established adapter by adapter:

**Stytch adapter** (`packages/auth-client/src/adapters/stytch.ts`), used in deployment by `apps/homeowner`, `apps/technician`, `apps/contractor` (each `src/lib/sign-in-provider.ts`; `restrict()` spreads the provider, so `subject` is kept). `subject()` (661-666) is `loaded.session.getSync()?.user_id` once the SDK has loaded. `restore()` (599-612) answers `signed_in` only after `beyondCap(sdk)` is false, and `beyondCap` (352-355) is true when `getSync()` is null or has no parsable `started_at` (`Number.isNaN(started)`), which ends the session (`signed_out`). So whenever a Stytch renewal answers `signed_in`, the SDK's local session object exists; `user_id` is a field of that object (typed at line 43). `signIn()` awaits the SDK too, so `loaded` is set. Conclusion: in normal operation the subject is **known** on renewal and on re-sign-in; unknown only if the vendor returned a session without `user_id`, which is not normal operation. The browser stand-in follows the same shape: `tests/e2e/src/harness/idp.ts:135` returns `user_id: user.principal.subject`, stored at 319 and served by `getSync` at 336-337. The only Stytch fake with an unknown subject is the unit fake of `stytch.test.ts:327-329` (no local session).

**Server-session adapter** (`adapters/server-session.ts`), used in deployment by `apps/operations` and `apps/management` (via `packages/staff-shell`). `restore()` (126-139) reads `GET /session` and keeps `person` when it matches `PERSON` (`/^[A-Za-z0-9_-]{16,128}$/`, line 34); `subject` is `() => person` (193); `signIn` confirm learns it through `restore()` (120-123). The server always names the person on `signed_in`: the only `signed_in` answer of the staff session layer is `platform/auth/src/staff-session/layer.ts:293`, `{ state: 'signed_in', person: personOf(...) }`, a 43-character base64url SHA-256 (190), which matches `PERSON`. Conclusion: **known** whenever signed in. The staff browser suites (`apps/{operations,management}/e2e/playwright.config.ts`, `PUBLIC_AUTH_PROVIDER: 'stytch'`) run this adapter against the real BFF, so known there too.

**Fixture adapter** (`adapters/fixture.ts`), development only (each app composes it only when `appEnv === 'development'`), and the provider of the homeowner, technician and contractor browser suites (`tests/e2e/src/harness/servers.ts:70, 93`, `contractor.ts:24`). It has **no `subject` at all**: unknown on both sides, always. Its `restore()` (49-52) re-reads the tab's token, so a fixture "renewal" always answers `signed_in` while a token is stored.

So the regression the lead feared **does happen, but only with the fixture adapter** (and with unit-test scripted providers that omit `subject`), and there it is severe, not cosmetic:

- In-place re-sign-in by the same person (`tests/e2e/src/specs/ho-001-journeys.spec.ts:130-155`, AC-08: asserts the `data-mount-id` is unchanged and the household form still submits) would remount and lose the input.
- A fixture renewal after an expired answer would remount and, with no resend and no `markExpired()`, never reach the sign-in panel: the next tap answers 401 again, renews again, remounts again; the person is never asked to sign in (`tests/e2e/src/specs/tech-000-invitation-acceptance.spec.ts:375-400` expects the in-place sign-in to appear).
- Every technician "renewal is the SAME person" state would see one POST instead of two (`tech-005-enroute.spec.ts:474`, and the matching states in tech-001, tech-003, tech-004, tech-020).

Proposal (not accepting the regression): **give the fixture adapter a subject**, carried by the fixture token, so that the development and browser path behaves like the deployed adapters (known subject):

- E2E composition (`apps/api/src/test-support/e2e-server.ts:274-312`, test support only, not a deployable route): `mint` keeps `fixture-<uuid>`; `renew` returns `fixture-<uuid>-<8 hex>` keeping the original `<uuid>` stem instead of a fresh `fixture-<randomUUID()>` (306). The token grammar `^fixture-[A-Za-z0-9-]{8,128}$` (`fixture.ts:20`) already admits it; nothing else checks the shape (verified: `git grep` finds no other fixture-token pattern).
- Fixture adapter: `subject()` answers the `<uuid>` stem of the held token when it matches `^fixture-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(-[0-9a-f]{8})?$`, else `undefined` (a hand-typed token of another shape fails closed, which is correct). It is a comparison value only, never authority: the API still verifies the token.
- Alternatives considered: (i) "remember the last known subject" does not help the fixture, which never knows one; it is already what `person` does for an unknown AFTER, and the ruling says that must fail closed anyway. (ii) Compare a server-read person id inside the package (a `personOf` hook each app supplies, reading its self endpoint on every renewal): robust, but one extra request per renewal in every app, a new port on a frozen package, and per-app endpoints (the technician reads `/me/organization-memberships`; the homeowner and contractor have different ones); the two deployed adapters already know the subject, so it buys nothing in deployment. Recommended only if the lead wants the package to stop trusting the provider's id; Q2. (iii) Exempt providers that declare no `subject`: contradicts the ruling ("every app"). Rejected. (iv) Keep the fixture subject-less and move the same-person specs to the IdP stand-in: the technician has no IdP environment, and development would still loop as described. Rejected.

What users see change, per consumer (deployed adapters, known subjects):

| Consumer | Adapter in deployment | Same person renews or re-signs in | A different person (two tabs on one origin share the provider session; or a second person at the in-place panel) |
| --- | --- | --- | --- |
| `apps/homeowner` | Stytch | no change | today: in-place sign-in already remounts; a renewal resends A's request as B and keeps A's screen. After: the screen starts afresh as B, A's request is not resent, A's in-memory copies are cleared. |
| `apps/technician` | Stytch | no change | as homeowner; the per-screen owner gate becomes a second line (it no longer sees the package-detected case; still catches a server-only change). |
| `apps/contractor` | Stytch | no change | as homeowner; the organization resolver also restarts. |
| `apps/operations`, `apps/management` (`packages/staff-shell`) | server-session | no change | renewal today is invisible to `guardDrafts` (`packages/staff-shell/src/person-guard.ts:26-37` reacts only to a `session_expired` to `signed_in` transition); after: epoch bump drops drafts and the access answer, cleanups run. `guardDrafts` stays (it is already fail-closed on unknowns). |
| Development with the fixture adapter | fixture | no change once the fixture carries a subject; without it, every renewal and re-sign-in would remount (see above) | the screen starts afresh. |

If a deployed provider ever stopped naming the subject, the visible effect would be that every renewal and in-place re-sign-in restarts the screen (typed input lost): safe, noticeable, and covered by a unit test so it is a deliberate behaviour, not an accident.

## 4. Tests

### 4.1 Existing tests that assert today's behaviour and will change

Package (`packages/auth-client`, baseline run at `24f48f5b`: 6 files, 78 tests, all passed):

- `src/session.test.ts:297-314` "keeps the screen when the same person signs in again, or the provider cannot tell": the `[undefined, 'user-b']` and `['user-a', undefined]` cases flip to "changed". Rewritten as the table of 2.1.
- `src/session.test.ts:169-251` renewal tests: their scripted provider (171-187) has no `subject`, so under the rule every renewal is "changed". Give that provider a fixed subject (these tests are about renewal mechanics, same person); the unknown case gets its own tests (4.2).
- `src/session.test.ts:27-107` (fixture adapter): unchanged in intent; `:77` (expired, outage) re-checked once the fixture has a subject.

Apps and shared packages (unit), to be confirmed by running each suite in the implementation turn; candidates found by `git grep` for a scripted provider plus renewal or expiry with no `subject`:

- Every `test-services.tsx` `scriptedProvider` (`apps/{homeowner,contractor,operations,management}/src/lib/test-services.tsx`, `packages/staff-shell/src/test-support.tsx`): add a default `subject: () => 'test-subject'`, so the default models the deployed adapters; a test of the unknown case overrides it with `subject: undefined`.
- `apps/technician/src/lib/owner-renewal.test.ts` and `owner-job-intents.test.ts` (provider at `owner-renewal.test.ts:32-48` has no `subject`; the person changes only in the server's answer): add a fixed provider subject so these keep testing the gate on a server-side change; add one case each where the PROVIDER subject changes (package fails closed: one send, epoch bumped, cleanups ran, gate not reached).
- `apps/technician/src/lib/owner-bind.test.ts:199-216` (has `subject`): expected unchanged; re-run.
- `packages/staff-shell/src/person-guard.test.ts`: expected unchanged; re-run.
- Candidates to re-run (renewal or expiry with scripted providers): `apps/{homeowner,contractor}/src/components/protected.test.tsx`, `apps/{homeowner,contractor}/src/lib/commands.test.ts`, `apps/homeowner/src/lib/diagnose/flow.test.ts`, `apps/{operations,management}/src/lib/load-access.test.ts`, `apps/{operations,management}/src/components/access-gate.test.tsx`, `apps/management/src/lib/recent-sign-in.test.ts`, `apps/operations/src/lib/review/review-api.test.ts`, `apps/technician/src/lib/offline-replay.test.ts` (sets `state.epoch` by hand at 374, 529).

Browser specs: with the fixture subject in place, none is expected to change, because in every fixture spec the renewal keeps the same token (same stem) and every in-place re-sign-in by the same person uses `renewPrincipal` (same stem). To be proven by running: `ho-001-journeys` (AC-08), `ho-006-status` (405), `ho-012-scope-change-live` (AC-4), `tech-000-invitation-acceptance` (375-400), and the technician renewal-race states (`tech-001-context:440`, `tech-003`, `tech-004`, `tech-005:446,474`, `tech-007`, `tech-008`, `tech-009`, `tech-011`, `tech-020`). Stytch stand-in specs (`ho-021-passkeys`, `ho-privacy`) keep known subjects; re-run.

### 4.2 Tests to add

Package unit (`src/session.test.ts`, new `describe('one comparison for every way into signed_in (FIX-AUTH-CLIENT-RENEWAL-SUBJECT)')`), on a scripted provider whose subject is set per step:

1. In-place `signIn()` over `session_expired`, the five rows of the table: cleanups count, `destinations.take()`, `getState()` (epoch present or absent).
2. `withRenewal`, renewal to B (known/known different): exactly ONE call, result is the first answer, state `{ status: 'signed_in', epoch: 1 }` (not `session_expired`), cleanups ran once, deep link dropped.
3. `withRenewal`, A to unknown, unknown to B, unknown to unknown: same as 2.
4. `withRenewal`, A to A: two calls, no cleanup, no epoch (today's test, now with a subject).
5. Concurrent: two `withRenewal` calls sharing one renewal that changes the person: ONE `restore()`, ONE cleanup run, ONE bump, zero resends.
6. Sign-out during a renewal: the renewal answers after `signOut()`; no bump, no resend, state stays `signed_out`.
7. Public `restore()` while held, to B and to unknown: cleanups and bump; `restore()` at boot (not held), subject unknown: no cleanup, no epoch.
8. After a "changed" to unknown, the next renewal fails closed again; after a known subject is seen, the next same-subject renewal is "same".
9. Sign-out resets: A signs out, B signs in: "first", no bump (the sign-out already cleaned).

Fixture adapter unit (`src/session.test.ts` fixture block or `adapters/fixture` test): `subject()` is the stem for `fixture-<uuid>` and `fixture-<uuid>-<8 hex>`, the same for both; `undefined` for other shapes and when signed out.

E2E composition unit (`apps/api`, the existing e2e-server test file if one covers `renew`, else the control route test): `renew` keeps the stem; the renewed token verifies for the same subject.

Browser (one new state, homeowner fixture suite, in `ho-001-journeys.spec.ts` beside AC-08): a different person signs in over the expired panel with a freshly minted principal: the mount id changes and the form is empty; the existing AC-08 same-person state proves the mount id is kept. One technician mocked state where the API answers 401 and the test swaps the fixture token in `sessionStorage` to another principal's before the renewal: exactly ONE POST, the screen restarts, no `session_expired` panel.

### 4.3 Break-by-hand (commit before each, restore after)

1. `arrive()` treats unknown as same (today's rule): package tests 1 and 3 fail; the technician provider-change cases fail.
2. `withRenewal` resends on `'changed'`: package tests 2, 3, 5 and the technician browser state (two POSTs) fail.
3. `withRenewal` calls `markExpired()` on `'changed'`: package test 2 (state) fails.
4. `renew()` runs `arrive()` per caller instead of once: package test 5 (two cleanups) fails.
5. Fixture `subject()` returns `undefined`: `ho-001-journeys` AC-08 (mount id) and `tech-005:474` (two POSTs) fail.
6. E2E `renew` mints a fresh stem: the same two browser states fail.

## 5. Contracts, routes, migrations, count pins, architecture tests; the technician workaround

- No OpenAPI change, no route, no permission key, no table, no migration, no retention class, no system actor, no event: verified by the change list (two package source files, one test-support file of `apps/api`, tests, docs). The `apps/api` edit is in `src/test-support/e2e-server.ts` (the loopback control server of the browser suites), not in route registration; `bootstrap` route totals are unaffected. To be re-verified by running `pnpm --filter @fixora/architecture-tests run test` whole and the `apps/api` bootstrap unit test.
- Port surface: `SignInProvider` is unchanged (`subject?` already exists, `port.ts:207-212`); the fixture adapter gains an implementation of the optional member. `SessionController` is unchanged in type; `withRenewal`'s documented behaviour (`session.ts:69-75`) and the `epoch` comment (35-39) gain the "changed" case. The package README and the FIX-HO-001 plan D3 get a dated amendment (D3 is marked frozen; see Q4).
- Workspace package list unchanged (`scripts/validate-workspace.packages.test.mjs`).
- The technician `checkOwner` / `ownerAllows` gate (`apps/technician/src/lib/owner.ts:42-154`) **stays**, as defence in depth: it still catches a change the provider cannot see (the server names someone else while the provider subject is unchanged), and it is the only protection on a path where the package answers "same". Not removed or edited in this lane beyond test-provider subjects. `packages/staff-shell` `guardDrafts` stays too.

## 6. Open questions for the lead (each with a recommendation)

- **Q1. Does the comparison also cover `signIn()` while already `signed_in`** (homeowner address attach, `set_password`, a step-up on a held session)? Recommended: **yes**. With Stytch the subject is known there, so the same person sees no change, and a different person arriving on a held session is the same exposure. Alternative: keep it to `session_expired` (today's scope), smaller diff.
- **Q2. Fixture subject from the token stem (recommended) or a server-read person id in the package?** Recommended: the token stem (test composition and fixture adapter only; the deployed adapters already know the subject). The server-read id is a new port, an extra request per renewal and per-app endpoints, for no deployed benefit; it would merit its own requirement.
- **Q3. On a person-changing renewal, return the first (expired) answer and leave the session `signed_in`, without resending (recommended), or return a distinct "aborted" answer?** A distinct answer would need a new member on `withRenewal`'s contract (every caller's `T` would have to accept it); the remount already discards the caller. Recommended: the expired answer, no `markExpired()`.
- **Q4. Is this a dated amendment to FIX-HO-001 D3 (frozen) or does the lead want an ADR note?** It tightens the documented intent of `port.ts:207-211` ("a different person never inherits the first person's screen") rather than changing the architecture. Recommended: a dated amendment to the FIX-HO-001 plan D3 and the package README; no ADR. If the lead reads "frozen" as needing an ADR, this lane stops and reports before editing code.
- **Q5. Lane scope for the `apps/api` test-support edit and the per-app test providers.** They are outside `packages/auth-client`. Recommended: in this lane (minimum supporting work; without them the fix is a development and browser-suite regression), additive and localized; confirm no sibling lane holds `apps/api/src/test-support/e2e-server.ts`.

No founder, legal or privacy value is involved: the rule chooses no threshold, window, wording or list.

## 7. Out of scope

- Removing or simplifying the technician per-screen owner gate or `guardDrafts`.
- The FIX-TECH-OWNER-BIND-2 "same exposure" per-screen load path (each screen's own `findWorkOrder` load): the package fix covers it when the provider subject changes; a purely server-side change there remains the technician gate's concern and is not addressed here.
- Any change to session length, sign-in methods or the provider configuration.

## 8. Lead rulings (session A, 2026-11-29)

Q1 yes (the comparison also applies to `signIn()` while `signed_in`). Q2 the fixture subject from the token stem; no server-read id in the package. Q3 return the first expired answer, no resend, no `markExpired()`, no new answer kind. Q4 a dated amendment to FIX-HO-001 D3 (plan section 2.15) and the package README, no ADR; authority "lead ruling, session A, 2026-11-29". Q5 yes: `apps/api/src/test-support/e2e-server.ts` (the renew stem only) and every app's `scriptedProvider` default subject, as minimum supporting work.

## 9. Implementation record

**Product change (`packages/auth-client`).** `session.ts`: `held` flag and one `arrive(now)` (`'first' | 'same' | 'changed'`) used by `restore()`, `signIn()` (any earlier state) and the shared `renew()`, which now answers `'same' | 'changed' | 'failed'` and compares once per shared renewal, only if the state is still `signed_in` when the provider answers. `withRenewal`: `'changed'` returns the first answer, no resend, no `markExpired()`. `signOut()` resets `held`. `held` is deliberately NOT reset by a `restore()` that answers `signed_out` (someone was here and no cleanup ran; the next arrival compares and fails closed). `adapters/fixture.ts`: `subject()` is the uuid of `fixture-<uuid>` or `fixture-<uuid>-<8 hex>`, else `undefined` (`fixtureSubject`).

**Supporting work.** `apps/api/src/test-support/e2e-server.ts` `renew`: `fixture-<minted uuid>-<8 hex>`. Default `subject: () => 'test-subject'` in the `scriptedProvider` of `apps/{homeowner,contractor,operations,management}/src/lib/test-services.tsx` and `packages/staff-shell/src/test-support.tsx`.

**Tests changed because they asserted the old rule.** `packages/auth-client/src/session.test.ts` (review-16 "provider cannot tell" now the five-row table; the renewal block's provider names a fixed subject). `packages/staff-shell/src/person-guard.test.ts` (an unknown person: the controller now moves the epoch too) and the guard's doc comment in `person-guard.ts` (comment only; the guard is unchanged). `apps/{operations,management}/src/lib/app-context.test.tsx` (`'subject' in provider` is now `provider.subject?.()` undefined for the non-uuid token). `apps/technician/src/lib/owner-renewal.test.ts` and `owner-job-intents.test.ts` (providers name a fixed subject; the person changes only in the server's answer, the case the owner gate exists for). `apps/technician/src/lib/owner-bind.test.ts` "A never signs out" (B arriving on the same controller now runs the cleanups, so the queue is emptied and the epoch is 1; the stronger outcome).

**Tests added.** Package: the describe "one comparison for every way into signed_in" (9 cases: renewal to another person; renewal with an unknown on either or both sides; same person resends once; concurrent renewal shared; sign-out during the renewal; `restore()` while held and at boot; a sign-in on a held session (Q1); repeated fail-closed after an unknown; sign-out resets) and "the fixture adapter names its person by the minted uuid" (3 cases). Technician unit: `owner-renewal.test.ts` "the PROVIDER names another person after the renewal": one send, epoch 1, no owner re-read, gate not stopped. Browser (written, not run): `tests/e2e/src/specs/ho-001-journeys.spec.ts` "a DIFFERENT person signing in over the expired panel starts the screen afresh"; `tests/e2e/src/specs/tech-005-enroute.spec.ts` "the renewal holds ANOTHER provider person (the server still names A): ONE POST, the screen starts afresh, no sign-in prompt".

**Unit evidence (this head).** `packages/auth-client` 6 files, 90 tests passed (78 before). `packages/staff-shell` 77 passed. `apps/homeowner` 116 files, 912 passed. `apps/contractor` 32 files, 246 passed. `apps/operations` 16 files, 266 passed. `apps/management` 15 files, 192 passed. `apps/technician` 87 files, 1501 passed, 1 todo. `@fixora/architecture-tests` 38 files, 251 passed; `pnpm test:architecture` 42 tasks successful. `apps/api` `src/bootstrap.test.ts` 11 passed. `node --test scripts/*.test.mjs` 240 tests, 239 pass, 1 skipped, 0 fail. `check-planning-docs` OK (215 files). Typecheck and lint (turbo, the eight touched workspaces) 55 tasks successful (one pre-existing homeowner lint warning, not in a touched file). Prettier check on every changed file passes. Not run (lead's limit): browser projects, integration suites.

**Break-by-hand (unit; each on a committed tree, restored after).** B1 unknown subject treated as same: 4 package tests fail. B2 resend on `'changed'`: 3 fail. B3 `markExpired()` on `'changed'`: 4 fail. B4 `restore()` compares nothing: 1 fails. B5 fixture `subject()` always undefined: 2 fail. B6 `signIn()` compares only over `session_expired` (Q1 undone): 1 fails. B7 no state check after the renewal's restore (sign-out race): 1 fails. B8 `signOut()` keeps `held`: 1 fails. Browser-level breaks (resend on `'changed'` makes the new tech-005 state see two POSTs; fixture subject undefined makes ho-001 AC-08 remount and tech-005 "SAME person" see one POST) are for the lead's scheduled browser run.

No contract, route, permission, table, migration, event, retention class or system actor change; no count pin moved (architecture suite and bootstrap unit test pass unchanged). The technician `checkOwner`/`ownerAllows` gate and the staff `guardDrafts` stay.

## 10. Review fix round 1 (HIGH review of `03a85e8a`: no blocker, one MAJOR, four minors)

**MAJOR 1 (fixed).** The resend compared the person now held with the controller's CURRENT person, not the person the call was sent as: a late "expired" answer (call Y in flight as A after call X's renewal found B), a sign-out and sign-in during a pending renewal, or a person-changing sign-in during a pending renewal would each resend A's call under B. `session.ts` now keeps a `generation` that moves on every `'changed'` arrival and at the start of every `signOut()`. `withRenewal` records it before the first `call()`: a late expired answer whose generation has moved returns at once (no renewal, no resend, no `markExpired()`); after the renewal it resends only on `'same'` with the generation unmoved, and marks expired only with it unmoved. `renew()` records it before `provider.restore()` and answers `'changed'` (without a second arrival) when it moved. The post-renewal check in `withRenewal` and the one in `renew()` overlap on purpose for the two pending-renewal races. Unit tests: "a late expired answer after another call already renewed to B is never resent as B" (one send, one restore, epoch 1, not expired), "A signs out and B signs in while the renewal is pending" (one send, signed in, no prompt), "a person-changing sign-in on the held session while the renewal is pending" (one send, one cleanup, epoch 1); each asserts the renewal is pending at the provider before the interleaving.

**MINOR 1 (fixed).** `apps/technician/src/lib/owner-bind.test.ts`: the reload case builds a SECOND controller over the same device storage and provider (`world(storage, idp)`), so no cleanup runs, B's restore is a first arrival (no epoch), and the original assertions hold again (the queue keeps A's one unread entry, never shown or sent). The same-controller behaviour is its own test ("A never signs out and B arrives on the SAME controller": cleanups, queue emptied, epoch 1).

**MINOR 2 (fixed).** The earlier ho-001 state (a different person over the expired panel) passes with the old `session.ts`, because the old rule already handled two known, different subjects there; it is kept, retitled "review 16", with a comment saying so. New homeowner state that only the new rule covers: "a renewal that finds ANOTHER person in the tab never resends the first person's household creation (one POST), starts the screen afresh and asks nobody to sign in" (A expired, the tab's fixture token swapped to a freshly minted B before the click; the old controller resent the POST under B, two POSTs). `runCommand` does not retry a `session_expired` state, so the one POST is the controller's doing.

**MINOR 3 (fixed).** README and FIX-HO-001 plan 2.15: the deep link is dropped "on this controller (a reload or a redirecting sign-in starts over; the destination is in sessionStorage)"; both also record the generation rule.

**Stytch adapter through a renewal (added).** `packages/auth-client/src/adapters/stytch.test.ts`, describe "the provider user id through a renewal" on the real adapter over a stubbed vendor object: the subject is known and equal before and after a `restore()` that answers `signed_in`, and a renewal through the controller resends once with no epoch; a vendor session without `user_id` names nobody and the renewal fails closed (one send, cleanups, epoch 1: loss of input, not a leak); another `user_id` after the restore fails closed. **Open check, not verified:** that the live vendor SDK always fills `session.getSync().user_id` after `session.authenticate()`. The stand-ins say so; the live SDK is unproven here. To be checked on the next Staging sign-in run (sign in, force a renewal, confirm the screen is not restarted).

**Evidence (head of this round).** `packages/auth-client` 96 passed. `packages/staff-shell` 77. `apps/technician` 1502 passed, 1 todo. `apps/homeowner` 912. `apps/contractor` 246. `apps/operations` 266. `apps/management` 192. Package typecheck and lint clean; `@fixora/e2e-tests` typecheck and lint clean. Browser and integration runs not done (lead's limit).

**Break-by-hand (unit, committed at `1e458123`, restored after each).** BA no generation checks in `withRenewal`: the late-answer test fails. BB neither `renew()`'s check nor the post-renewal check: both pending-renewal tests fail. BC `signOut()` does not move the generation: the sign-out-and-sign-in test fails. BD a `'changed'` arrival does not move it: the late-answer and the person-changing sign-in tests fail.

### 10.1 Design note: a submission run bound to the person (review MINOR 4, not built; for the lead to register as its own gap)

**Gap.** `packages/api-client/src/command.ts` `runCommand` (lines 59-90) sends one intent up to `attempts` times, sleeping between attempts on `timeout`, `offline`, `in_progress`, `rate_limited` and `unavailable`. Each app's `send` wraps ONE attempt in `session.withRenewal` (for example `apps/homeowner/src/lib/commands.ts:33-34`), so each attempt records the generation current when IT starts. If another call's renewal (or a sign-out and sign-in) changes the person during the sleep, attempt 2 records the new generation and goes out as B with A's intent, key and body. The controller cannot see it: from its side attempt 2 is a new call.

**Proposed shape.** (1) The session controller gains `bind(): { withRenewal, current(): boolean }`, additive: the bound `withRenewal` uses the generation at `bind()` time as `sentAs` for every call made through it, and refuses to call at all once the generation has moved (answering without a request, through an `isExpired`-neutral path the caller supplies, or by the caller checking `current()` first). (2) `runCommand` gains an optional `stillCurrent?: () => boolean`, checked before every attempt after the first (after the sleep); when false the run ends with the existing `aborted` failure kind and client state (`packages/api-client/src/failure.ts:23, 42, 91`), no request sent. The api-client stays session-agnostic: it needs only that predicate, not the controller. (3) Each app's submit wrapper binds once per submission and passes both: `const bound = session.bind(); runCommand((intent) => bound.withRenewal(() => send(intent), isExpiredAnswer), { stillCurrent: bound.current })`. A screen treats `aborted` as it already does (it remounts anyway on a person change).

**Where it lands.** `packages/auth-client` (`bind`), `packages/api-client` (`stillCurrent`), and every caller of `runCommand`/`submitCommand`: `apps/homeowner` (`lib/commands.ts`, `lib/use-server.ts`, `lib/capture/flow.ts`, `lib/diagnose/flow.ts`, `lib/booking/use-booking.ts`, `lib/onboarding-property/use-command-book.ts`, `lib/tracking/use-appointment-action.ts`, `app/onboarding/terms/page.tsx`), `apps/contractor` (`lib/commands.ts`, `lib/use-server.ts`, `components/credentials.tsx`), `apps/operations` (`lib/review/review-api.ts`), `apps/technician` (`lib/appointment-actions.ts`, `availability.ts`, `completion.ts`, `evidence.ts`, `findings.ts`, `offer-actions.ts`, `parts.ts`, `profile-onboarding.ts`, `scope-change.ts`, `scope.ts`, `visit-time.ts`, `components/invitation-acceptance.tsx`; the owner gate's `bound.withRenewal` composes with it). Most apps route through one `submitCommand`, so the per-app edit is mostly one wrapper; the technician has one send helper per screen. Tests: a unit per package (the predicate stops attempt 2 after a generation move during the sleep; nothing is sent) and one mocked browser state per app class (a 503 then a person change during the backoff: one POST).
