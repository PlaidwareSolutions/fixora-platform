# Flaky tests: CI history, causes and fixes (2026-12-01)

| Field | Value |
| --- | --- |
| Status | Delivered on branch `claude/project-thread-ttnnun` |
| Scope | Test reliability only, plus one technician app fix (G-TECH-015-FLAKE-1). No contract, permission, event, migration or workflow change |
| Related | `docs/implementation/ci-run-time-2026-11.md` section 6; `docs/execution/wave-5/founder-decisions-needed.md` (G-TECH-015-FLAKE-1); `docs/execution/handover/2026-12-01-session-handover.md` section 3 item 2 |

## 1. How the flaky tests were found

The GitHub Actions history of the `CI` workflow from 2026-11-17 to 2026-12-01 holds 505 runs: 273
green, 146 cancelled, 86 failed. A failure counts as flaky here when either the same commit passed
on a re-run (10 runs: their first attempt failed) or it turned `main` red (10 runs). The failed
jobs' logs were read for the failing test and its message. Failures that were real faults of a
branch under development are not listed.

## 2. What failed, and what is done about each

| Test | Seen | Cause | Status |
| --- | --- | --- | --- |
| `tests/e2e/src/specs/tech-015-update-pwa.spec.ts` D7 (G-TECH-015-FLAKE-1) | 2 on `main` (train 1, train 3) | A fault in the technician app's update path (section 3) | **Fixed here** in `apps/technician/src/lib/pwa/update-controller.ts` |
| `domains/trust-risk/.../incident-repository.integration.test.ts` "newest first, bounded" | 2 on `main` (2026-11-28) | `created_at` is the database clock to the millisecond; two quick inserts share a tick and the `id` tiebreak is a random UUID, so insertion order is not the list order | **Fixed here**: the expected order is the documented key (`created_at DESC, id DESC`). Same pattern fixed before it failed in `complaint-repository`, `incident-commands` and `complaint-commands` |
| `domains/service-execution/.../scope-price.integration.test.ts` D-11 audit | 1 re-run | A random UUID contained `8000` | Already fixed on `main` (amount looked for as a value of its own). Same latent fault **fixed here** in `apps/api/src/risk-audit.integration.test.ts` (7919, 7907), `apps/worker/src/privacy-export` and `waitlist-deletion` (77407), `domains/home-intelligence/.../geography-commands.test.ts` (99901) |
| `domains/commerce/.../reconcile.integration.test.ts` review M2 | 1 on `main`, 1 re-run | Race between the advance and a staff READ | Already fixed on `main` (`c8d36d3e`, test split into three orders) |
| `domains/service-execution/.../concurrency.integration.test.ts` two creations | 1 re-run | Racers waiting on a barrier for ever | Already fixed on `main` (`4b559621`) |
| `platform/retention/src/expiry-job.integration.test.ts` AC-11 | 1 re-run | The first instance released its lease before the second tried | Already fixed on `main` (the first run is held inside its lease) |
| `platform/database/src/migrations-gate.integration.test.ts` | 1 re-run | 5 s test limit on a slow runner | Already fixed on `main` (30 s limit for integration suites) |
| `apps/operations/e2e/specs/review.spec.ts` conclude refusals | 1 re-run | Requests read before the last one reached the stub | Already fixed on `main` (`expect.poll`) |
| Contractor axe scans (`con-005`, `con-007`, `con-011`) | 3 re-runs | `document-title` reported in the gap where a client navigation re-renders the head | Already fixed on `main` in the shared fixture. **Fixed here** in the seven other axe helpers that lacked the same wait |
| `packages/auth-client/src/adapters/stytch.test.ts` | 1 on `main` | Date-bound fixture | Already fixed on `main` (#532) |
| `domains/operations/.../machines.test.ts` property walks | 1 re-run | 5 s limit on a slow runner | Already fixed on `main` (30 s) |

From `ci-run-time-2026-11.md` section 6 (not yet seen failing, fixed before they do):

| Test | Fix |
| --- | --- |
| `apps/api/src/risk-failures.integration.test.ts` effective-date race | A 2 s window, and the test waits until the job’s clock (Node) is past it, instead of a 400 ms window and a 600 ms sleep |
| `domains/marketplace-supply/.../transition-service.integration.test.ts` expired credential | The activation runs on a service whose clock is past the expiry, instead of a 1.5 s expiry and a 1.7 s sleep |
| `platform/security/src/rate-limit.integration.test.ts` | A 3 s window, and its end awaited (not a 600 ms window and an 800 ms sleep) |
| `platform/queues/src/redis.integration.test.ts` TTL, cache, lock and counter | 1.5 s TTLs and each expiry awaited, not a 400 ms TTL and a fixed sleep |
| `apps/worker/src/engagement-delivery.integration.test.ts` two `notification_failed` events | A tie on `recorded_at` sorts the final event last |
| vs-004 weekday clock | Already fixed on `main` (`32e060bf`, each request gets its own offered block) |

Left as they are, with the reason: the sleeps followed by a "nothing happened" check
(`vertical-slice`, `home-waitlist`, `home-queries`) can pass falsely but cannot fail falsely; the
`waitlist-pools` straggler check asserts invariants that hold whatever the timing; the
`supply-matrix` window on 2026-12-01 is not refused by the route (no past-window rule); the
`consumers` outbox read orders one row.

## 3. G-TECH-015-FLAKE-1: the cause

Reproduced locally (Chromium headless, the real E2E composition): the D7 test failed 1 in 6 to 1 in
10 runs. Instrumented with the DevTools service worker events, every failure had the same shape:

1. "Update now" posts `FIXORA_SKIP_WAITING` to the waiting worker. Chromium stops the old worker
   first, then activates the new one.
2. In that moment the page just loaded fires Next's link prefetches (`?_rsc=` requests). Each is a
   fetch event for the old worker, which Chromium starts again. The takeover then stalls: no
   `controllerchange` for 10 s. Asking the waiting worker again does not restart it (tried: no
   effect).
3. The app's bounded wait runs out and reloads. Chromium hands that navigation to the old worker,
   then completes the stalled takeover and stops the old worker under it. The navigation never
   finishes (seen for two minutes), so the tab stays on the old page: the test's "did not reload
   within 45 s".

In passing runs the takeover happens at once and the reload is served by the new worker. A
technician can hit the same stall in the field (any request in the takeover moment, such as a
poll), so this is an app fault, not only a test race.

**Fix:** if the new worker takes control while the fallback reload is still loading (the page is
still there to hear `controllerchange`), the page asks for the reload once more; the new load is
served by the new worker. A reload that already replaced the page never runs this. The retry is
reported as `pwa_update_failed` / `reload_retried`. Unit tests: two new cases in
`update-controller.test.ts`. Browser proof: section 4.

**Follow-up (done 2026-12-01, homeowner lane):** the homeowner app's update controller (`apps/homeowner/src/lib/pwa/update-controller.ts`, FIX-HO-018) had the same fallback and so the same fault. The same retry is ported there (`reload_retried`), with the same two unit cases.

## 4. Evidence

- Integration suites changed here, run locally against PostgreSQL 16 and Redis 7: trust-risk (4
  files, 71 tests), marketplace-supply transition service (20), platform-security rate limit (2),
  platform-queues Redis (9), api risk-failures and risk-audit (8), worker engagement-delivery,
  privacy-export and waitlist-deletion (16), home-intelligence geography unit (2): all pass.
- Technician unit tests (`src/lib/pwa`, `src/lib/telemetry`): 119 pass.
- D7 browser soak, technician-pwa project, one worker: before the fix 1 of 10, 2 of 20, 1 of 7 and 1 of 3 failed in four runs (the last two stopped at the first failure) (each failure after `takeover_timeout`); with only "ask the worker again" 3 of 29 failed (rejected); with the fix 40 of 40 passed, 12 of them through the stalled takeover and `reload_retried`.

## 5. G-HO-018-FLAKE-2: the retried reload was dropped by the browser

Seen in CI (`browser (2)`, 2026-12-25): `ho-018-pwa.spec.ts` "a build applied in another tab is
announced here" waited for the updating tab's load until the 30 s limit. The trace shows section 3's
stall (the other tab's link prefetch arrived in the takeover moment), then `takeover_timeout`, then
`reload_retried` 4 ms later, then nothing.

**Cause (an app fault, both apps):** the retry of section 3 asks for a reload while the first,
hung reload is still pending. Recorded with the DevTools page events in all three stalls of a local probe: the retry is
requested (`frameRequestedNavigation`) but never starts (no `frameStartedNavigating`). The browser
drops a page's reload identical to one still pending. The person pressed "Update now" and the tab
stayed on "applying".

**Fix:** the page cancels the pending load (`window.stop()`) before it asks again, in
`update-controller.ts` and `start.ts` of the homeowner and the technician app.
The reload asked again follows the hold like every other reload: when the person has moved to a
critical page meanwhile (or, technician, the tab holds words the device does not), nothing is
cancelled or reloaded until that ends. The page recovers when the new build takes control; if that
never happens, or the second load hangs too, it stays on "applying".

**Tests:** one unit case per app for the order (cancel, then reload) and one that an ordinary
takeover cancels nothing; unit cases for each hold; two homeowner browser cases (the reload is
replaced; it waits for a critical page). The browser cases simulate the hang and the takeover, so they
do not depend on hitting that moment; that the real stall recovers rests on the local probe. The test that failed in CI also now waits until the watching tab shows
the waiting build before the other tab applies it. No time limit was raised and nothing is retried or
skipped.

## 6. G-HO-018-FLAKE-3: the switched-off worker did not take over

Seen in CI (`browser (2)`, 2026-12-28): `ho-018-pwa.spec.ts` "switched off (the ops fallback)" still
found the registration after 5 s. The trace shows that the app had registered `/sw.js` before the
test registered the switched-off script, so the two did not run into each other. It shows the link
prefetches of the page in the milliseconds in which the switched-off worker installed.

**Cause (an app fault, homeowner app; the technician app has the same worker code):** the stall of
section 3. Chromium stops the old worker for the takeover, a request of the open page starts it again,
and the switched-off worker stays "installed". It deleted the caches and unregistered only when it
took over. Measured with the real worker script in a Chromium without a debugger, requests sent
during the takeover: it was held back until the old worker had been idle for 30 s, and 14 of 20 next
page loads were still answered by the old worker. So the ops fallback could be late for a real person,
most of all with a page that keeps asking. The old worker never came back after it was removed. A page that
registers late, after the removal, keeps the registration, but with the switched-off script, which
intercepts nothing; the next page of the new build removes it.

**Fix:** the switched-off worker deletes the caches and unregisters on install. An unregistered worker
answers no later page load, also while its takeover is held back (0 of 20 in the same measurement).

**Remaining gap (not new):** an old page that is still open can fill the caches again after this
clean-up: with public build files, and with the kept home summary (which holds the address) and service
history, which the page itself writes (`keep()` in `lib/offline/kept-reads.ts`). Closing that page does
not remove them. The next page load of the new build does, and signing out clears the kept summary and
history (by reading, not tested here). If the person never returns, they stay on the device. The
switched-off build also still keeps the summary and history when it shows those pages (by reading);
a follow-up is to stop that.

**Tests:** two unit cases; a browser case in which the page keeps asking during the takeover. The tests
that register another script now wait until the app has registered its own on that load.

## 7. G-HO-018-FLAKE-4: a due reload ran just after a critical page appeared

Seen in CI (`browser (2)`, 2026-12-27): "the replacing reload waits while the person is on a critical
page" loaded the critical page again. Not the cause of section 6.

**Cause (an app fault, homeowner app; the technician app has the same line):** the page told the update
controller about the hold in an ordinary effect, which React runs a moment after the page is shown. A
takeover in that moment reloaded the critical page. **Fix:** a layout effect, which runs in the same
step that shows the page. The browser case now sends the takeover in that very moment.

## 8. A short value looked for in text that holds random ids

`apps/api/src/home-geography.integration.test.ts` (AC-03) failed in CI on 2026-12-28: the refused ZIP
"9970" is not in the answer, but the random correlation id held these four digits. The answer is now
searched without `meta.request_id` and `meta.correlation_id`, and everything else of it still is.
All tests that say "not in the text" for a value of up to six digits or hex letters were read. The same
chance was in: the audit rows of the same file (2) and its refused coverage; `service-completion-policy`,
`payout-reads` (apps/api), `minimum-price` (service-execution), `rollback` (marketplace-fulfillment)
and the browser specs `ho-002-onboarding` and `tech-019-field-telemetry`. They leave the random ids out
first, as other suites already did.
