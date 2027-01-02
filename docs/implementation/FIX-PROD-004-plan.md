# FIX-PROD-004 - Plan and Implementation Record (Failure drills)

**Requirement:** `docs/requirements/wave-11/FIX-PROD-004.md` (Wave 11, sequence 07 of 9, P0; owner
platform; OD-W11-16 adopted at the recommended option in founder round 28: drills run on Staging).
**Branches:** Part 1 `req/FIX-PROD-004-outage-drills` (#790), stacked on
`fix/database-connection-loss-crash` (#786). Part 2 `req/FIX-PROD-004-part-2`, stacked on Part 1, with
`fix/stalled-file-store-holds-connection` (#798). Part 3 `req/FIX-PROD-004-payment-outage`.
**Review tier:** HIGH (the requirement's own tier).
**Decision rule:** no founder, legal or commercial value is set: no alert threshold, no accepted
outage length, no escalation person, no customer wording. Nothing is spent, keyed or deployed.

## 1. Parts

| Part | What | Needs |
| --- | --- | --- |
| **1** | PostgreSQL and Redis outages, rehearsed against the real API pipeline and the real worker process, automated in CI | Nothing outside the repository |
| **2** | R2, AI and email failures: the real adapters over a server of the suite on `127.0.0.1`, after listing what the existing suites already prove | Nothing outside the repository |
| **3** | Payment: the real Stripe adapter and Commerce over a server of the suite on `127.0.0.1`. On Staging: with Part 4 | Nothing outside the repository |
| 4 | The drills on Staging, following each runbook; alerts | Staging access; a telemetry sink (OD-W11-06, OD-W11-22); escalation persons (FD-15, OD-W11-09) |

**The requirement stays IN PROGRESS after Parts 1 to 3.** A local rehearsal is not the Staging drill, so
no acceptance box is ticked and each runbook keeps "last drilled: never" for Staging.

## 2. What already existed

Failing databases were mostly a stand-in that throws (`apps/api/src/*-failures.integration.test.ts`).
Redis cut during consumption is proved in `apps/worker/src/consumers.integration.test.ts` (review F),
and the redispatch sweep in `redispatch.integration.test.ts`, both with parts of the worker composed
by the suite. Missing: a real PostgreSQL outage, and either outage through the real worker process.

For Part 2, much is proved already, mostly with a fake provider inside the program:

| Provider | Already proved | Missing, so drilled in Part 2 |
| --- | --- | --- |
| R2 | The adapter's answers (`platform/storage/src/storage.test.ts`); an outage verifies nothing (the domains' failure suites, `supply-failures.integration`); a deletion that fails is tried again (`deletion-pass.integration`); the browser uploader's retries (`uploader.test.ts`) | The real adapter behind the real API: an outage and its recovery, expired links, a store that never answers |
| AI | The orchestrator's fallback (`orchestrator.integration`, `orchestrator.part2`); the adapter's answers (`real-provider/adapter.integration`, `anthropic.test`); the queue without a provider (`media-worker.integration`) | The started worker, the real queue and the real adapter together, during an outage and after it |
| Email | The sender's answers (`platform/notifications/src/resend/provider.test.ts`); the hand-off with a scripted sender (`email-channel.integration`); a failed notice leaves the business record alone (`engagement-delivery.integration`); the webhook (`email-webhook.integration`) | The real sender with the hand-off and the jobs, when an email was taken but the answer was lost |

For Part 3 most is proved with a provider that is scripted inside the program: lost answers of a hold, a
charge, a refund and a payout, declined ones, a report that comes twice
(`apps/api/src/vs-007-payment-payout.integration.test.ts`, steps 5 to 9), and the worker's alerts for a
check that keeps failing (`apps/worker/src/commerce-worker.integration.test.ts`). The adapter's answers are
proved against recorded replies (`platform/payments-stripe/src/adapter.test.ts`). Missing, so drilled: both
together over a real connection that breaks, with the provider's side of the count: what moved, and how often.

## 3. Decisions

| ID | Topic | Decision |
| --- | --- | --- |
| P-1 | The fault | A TCP proxy of the suite in front of PostgreSQL and of Redis: `cut` drops every connection and refuses new ones, `restore` listens again on the same port. The servers are not stopped, so no other suite on the machine or in CI is disturbed |
| P-2 | What runs | The API pipeline of the integration harness over the proxied database, and the real `fixora-worker` process (`apps/worker/dist/main.js`) over both proxies |
| P-3 | Redis rebuilt empty | The worker's queue keys are deleted through a direct connection while the worker is cut off. No `FLUSHDB`: a local Redis can be shared |
| P-4 | The moment of the cut | Made certain with a table lock held by the suite, never with a sleep |
| P-5 | Redispatch interval | The production constant (60 s) is not changed for the drill, so that drill takes about a minute |
| P-6 | Durations | The suite asserts that recovery happens, inside a generous bound. Times taken on a shared machine or in CI are not published as detection or recovery times; those come from Staging (Part 4) |
| P-7 | Rate limits | Not drilled: no route binds a rate limit, so the API composes no limiter and uses no Redis. The limiter's fail-closed answer is proved in its own package |
| P-8 | Providers (Part 2) | No real provider is called. Each real adapter talks to a server of the suite on `127.0.0.1` that can answer, fail, or take a request and stay silent. Keys are made up |
| P-10 | Payment (Part 3) | The stand-in keeps the provider's keys and a list of the money that moved, so "once" is counted at the provider. The adapter's payouts are switched on in the suite only; every deployable withholds them (`DEPLOYED_PAYOUTS`). The fee, refund and release rules are test versions. The worker's two payment checks are called through the application at a chosen time, not by the started worker: its adapter has a fixed address and cannot be pointed at a stand-in |
| P-9 | What is seeded | The first active AI rollout (no command can make one until the owner's approval is recorded, OD-DIAG-011-01) and an email notice in `SENT` (no command can send one while the quiet hours are undecided, OD-W7-10). Both follow the existing suites; everything after the seed is production code |

## 4. Drill records (rehearsal, local; not Staging)

Environment: a developer machine with PostgreSQL 16 and Redis 7, synthetic people only.

**Part 1.** Suite: `apps/api/src/outage-drills.integration.test.ts`. No time to detect or recover is given (P-6).

| Drill | Fault | Expected | Observed |
| --- | --- | --- | --- |
| 1. PostgreSQL, a request | Cut while the request's last write is in progress | A retryable 503, nothing stored, both programs up and reporting not ready, the same request then succeeds once | As expected with the fix of #786; without it a lost connection in use ends the API process. `DATABASE_UNAVAILABLE`; property, audit row, event and request record all absent; after recovery the same key gives one property |
| 2. PostgreSQL, worker jobs | Cut while two jobs write and a third waits, until the retries run out | The worker stays up; no job lost or applied twice; nothing marked done that is not | As expected with the fix of #786. Before it the worker process ended. The final failure cannot be recorded while PostgreSQL is away, so the job is kept and delivered again |
| 3. Redis, lost | Cut, then two properties created | The API works; events wait in PostgreSQL without using attempts; delivered once afterwards | As expected |
| 4. Redis, lost and rebuilt empty | Cut with two jobs running and three only in Redis; the queue's keys deleted | The worker reports Redis as lost (`timeout`); the lost jobs are sent again from PostgreSQL and applied once | As expected; the redispatch sweep sent them within its next run |

No drill ended with an ambiguous outcome recorded as success. A cut `COMMIT` is proved in
`platform/database/src/connection-loss.integration.test.ts`: always "unknown", never success.

**Part 2.** Suites: `apps/api/src/file-store-outage-drills.integration.test.ts` and
`apps/api/src/stalled-file-store.integration.test.ts` (5, 6, 7),
`apps/ai-worker/src/analysis/real-provider/outage-drill.integration.test.ts` (8, 9) and
`domains/engagement/src/application/commands/provider-outage-drill.integration.test.ts` (10, 11).

| Drill | Fault | Expected | Observed |
| --- | --- | --- | --- |
| 5. R2, down | 503 while a landed upload is confirmed | A retryable refusal, nothing verified or announced; the same request then confirms it once | As expected, with an error code the API does not publish (section 5) |
| 6. R2, silent | The store takes the question and never answers | The request ends; no database connection is kept | **Not as expected** at first: the connection was kept. Fixed in #798, then as expected |
| 7. R2, links | An upload link and a document link that expired; a file that never arrived | Nothing is stored or opened with an old link; a new link works; a stored file is never replaced | As expected |
| 8. AI, failing | 503, no answer, or an unreadable answer, for one case each | The case goes to a person, nothing is made up, no job is left open; a repeated event changes nothing | As expected |
| 9. AI, late and back | A good answer after the time limit; then the provider returns | The late answer is not used; a new case is analysed with one call; the earlier case stays with its person | As expected |
| 10. Email, outcome unknown | The provider takes the email and stays silent, or cuts the connection, or answers 500 | Sent at most once, never recorded as delivered, a person told once | As expected; "told" is an audit row only (section 5) |
| 11. Email, refused and back | 429; then the provider returns; delivery and bounce reports arrive twice | The refused notice ends failed and is escalated; a new notice is sent once; each report counts once | As expected |

**Added 2027-01-01, in the same suites** (the AI provider's suite, and the silent file store's):

| Drill | Fault | Expected | Observed |
| --- | --- | --- | --- |
| 17. PostgreSQL, the AI worker | Cut while the AI provider has a case | Nothing half-stored, the worker stays up, and the case is finished once afterwards | As expected. The answer that could not be stored is lost, so the provider is asked once more: that call is paid twice. The log says `ai provider call may not be recorded` |
| 18. Redis, the AI worker | Cut while the provider has one case and another waits | The case in hand is not lost; the other follows by itself; each is analysed once | As expected. The first case is stored during the outage, because that needs only PostgreSQL. Not shown: whether the first job was delivered a second time |
| 6, a third upload. Completion photos | The store takes the question and never answers | The requests end, no photo counts as proof, no connection is kept; the same requests then succeed | As expected (G-PROD-004-1, fourth row) |

For these, one rule at a time was broken in the code and the drill failed: a failed job counted as done (17),
a lease that cannot be given back fails the work (18), and the request's signal taken from the confirmation (6).

**Each recovery of Part 2 was removed once, and its drill failed:** an outage taken for a verified
upload; links that live too long; an upload that may replace a file; a failed analysis not handed to a
person; no time limit on the AI call; an unknown email outcome recorded as refused; the flag for a
person written more than once; a second bounce report applied again; and the request's signal taken from
each upload confirmation (#798).

**Part 3.** Suite: `apps/api/src/payment-outage-drills.integration.test.ts`. Runbook:
`docs/runbooks/payment-provider-outage.md`.

| Drill | Fault | Expected | Observed |
| --- | --- | --- | --- |
| 12. Payment, not reachable | Connections refused while a card form, a hold and a charge are asked for | Nothing is held or charged, and nobody is told that it was; afterwards each is done once | As expected. The form answers a retryable 503. The hold ends its payment and the homeowner starts again. The charge waits with an item; the worker's checks send nothing; a person's `READ` sends it once, under the same number |
| 13. Payment, answers lost | The provider takes a hold and stays silent; it takes a charge and a refund and the connection breaks | Never shown as done, never sent twice; a person confirms each from what the provider shows | As expected. The homeowner sees "pending"; a second request is refused; the worker's check learns nothing during the outage and finds the hold after it, and still a person confirms. Three requests, three movements |
| 14. Payment, error page | Something in front of the provider answers a hold with a 503 page; the provider never got it | The outcome is unknown, and "not found" is not taken for "nothing happened" | As expected: nothing moved and the item stays open. **Nothing in Fixora can close it** (section 5) |
| 15. Payment and PostgreSQL | The database is cut while the provider charges the card | The charge is neither lost nor made again | As expected. The job opens an item once the request's time is over; a person reads and confirms; one charge |
| 16. Payout | Not reached at release; at the repeat the provider takes it and the connection breaks | A second person repeats it under the same number; the company is paid once | As expected. The person who released it cannot repeat it, and an unclear payout cannot be repeated at all. `READ` finds a payout only once it has arrived at the bank |

**Six rules of Part 3 were broken once, and a drill failed each time:** a broken connection read as "not sent"
(13, 16); an error page read as "not taken" (14); a result read from the provider applied without a person
(13, 16); a repeat by the person who released (16); a new number at every sending (12, 16); a request without
an answer that waits for good (15). **One was not noticed by the drills:** a sweep that may send. Its own test
holds that rule (`domains/commerce/src/application/commands/sweep.integration.test.ts`).

## 5. Findings

| Finding | Result |
| --- | --- |
| A lost connection in use ended the API or worker process | Fixed with tests in #786 |
| Both outage runbooks named health words that never appear (`failed`, `ok`). The real ones are `pass`, `fail` and `timeout`, and a lost Redis reads `timeout` | Runbooks corrected |
| `redis-unavailable.md` and `postgresql-restore.md` said no tool sends lost jobs again; FIX-EVT-003B does | Runbooks corrected |
| **Part 2.** A file store that never answers kept the API's database connection after the request had ended; ten such uploads would stop the API | Fixed with tests in #798. The other waits inside a transaction are G-PROD-004-1; the privacy export blocks live use |
| When R2 is down, confirming a homeowner's or a contractor's upload answers `PROVIDER_UNAVAILABLE` (503, retryable), a code those operations do not publish. Both apps show the general "unavailable" state, so people are not misled | Open: publish the code, or answer the domain's own; a change of the API contract, for its owners (G-PROD-004-5) |
| An email with an unknown outcome is flagged once, in the audit log only: no Operations case, no count | Open: Engagement; nobody sees it without looking (G-PROD-004-3) |
| Nothing can send a refused or unknown email again; the runbook pointed to a command and a script that do not exist | Runbook corrected; the way to send again is open (G-PROD-004-2) |
| `messaging-provider-outage.md` said a refused email (429) is sent again by itself. It is not: it ends `FAILED_FINAL` and is escalated. It also named a delivery state `UNKNOWN` that does not exist, and a missing count that exists since G-ENG-005-3 | Runbook corrected |
| `ai-provider-outage.md` said an outage shows as failed and exhausted jobs. It does not: the job succeeds and the case goes to a person, so those signals stay silent. The log also never names the provider's error code: an outage and a rejected request differ only in the number of `error` lines | Runbook corrected. **Built 2027-01-01 (G-PROD-004-4):** the line of a failed call names the code in `failure`, from a closed list; anything else is `UNKNOWN`. A case with nothing to send also gives one `error` line |
| `r2-upload-failure.md` did not name a store that never answers | Runbook corrected |
| **Part 3.** A hold that the provider never got, behind an error page, stays unclear for good: `READ` finds nothing, the item cannot be closed, and the homeowner cannot enter another card for that job | Open: recorded as G-COM-002-16, which now names a first hold and a charge as well. No money moves. **Built 2026-12-29:** two staff members end it (FIX-COM-005 plan, last part) |
| The payment runbook did not say that `READ` finds nothing for a payout that was sent and has not arrived | Runbook corrected |

Not covered here: raising and freeing a hold during an outage, and the started worker with the real payment
adapter (P-10); the AI worker's media tool during an outage; a database
that answers slowly instead of not at all, and an alert (none exists).

## 6. Acceptance criteria

| Criterion | After Part 3 |
| --- | --- |
| Six drill records | Open: all six rehearsed locally, none drilled on Staging |
| No ambiguous outcome recorded as success | Open for Staging; held in all six rehearsed |
| Findings fixed or recorded; runbooks carry "last drilled" | Open: each finding above is fixed or a recorded item; "last drilled" stays "never" until Staging |
