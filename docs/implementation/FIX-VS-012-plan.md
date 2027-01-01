# FIX-VS-012 - Plan (Partner integration and webhook flow)

**Requirement:** `docs/requirements/wave-10/FIX-VS-012.md` (Wave 10, sequence 08 of 8, P0; owner ecosystem). Proves the Phase K exit gate: "Partner integration failure cannot normally prevent core Fixora service fulfillment."
**State of this plan:** Part 1 built on 2026-12-02 (section 6). Written before build, on `main` at `1146bcdf`. **The requirement is IN PROGRESS from Part 1 and DONE only with Part 2.**
**Review tier:** HIGH (operating model section 13.3: the proof crosses staff authorization, signed delivery, inbound verification and the fallback's audit).
**Delivery in two parts (as FIX-VS-001 to FIX-VS-004):** Part 1, the server-side proof in CI. Part 2, the Management browser and Staging, with the scripted partner forced down while a homeowner journey runs.
**Decision rule:** recommended options adopted (owner's standing rule of 2026-11-30 and 2026-12-01). No founder, legal or commercial value is set. Every policy version in the proof is a test fixture authored through Trust & Risk's own commands.
**Binding:** OD-W10-03 A (scripted partner only), OD-W10-04 A (only Ecosystem's own health events and a test event leave), OD-W10-06 A, OD-W10-11 A (no automatic degrade), OD-W10-12 A, OD-W10-14 A (the items-needing-a-person fallback).

## 1. Start gates

| Part | Gate |
| --- | --- |
| Part 1 | FIX-ECO-002, FIX-ECO-004, FIX-ECO-005 DONE on `main` (FIX-ECO-001, 003, 006 are DONE on `1146bcdf`) |
| Part 2 | FIX-MGMT-009 DONE; FIX-SEC-005 live proof recorded (rule R-1 lifted for `management-web`); OD-W8-13 owner actions done (hostnames, Cloudflare Access, allow-lists); the owner at the keyboard for the Staging run, as FIX-VS-005 and 006 |

## 2. Decisions

| ID | Topic | Adopted option | Rejected alternatives |
| --- | --- | --- | --- |
| D-1 | Where Part 1 lives | One integration suite `apps/api/src/vs-012-partner-integration.integration.test.ts` over `startIdentityApi` (the FIX-VS-004 harness), real PostgreSQL and Redis, a real `fixora-worker` child process for the FIX-ECO-004 consumer; runs under `pnpm test:integration`; no new package, no new CI job | A Playwright spec (Part 2); a new `tests/*` package |
| D-2 | Partner | The FIX-ECO-006 scripted partner, driven by a script per scenario (answer, time out, refuse, answer ambiguously); the Fixora-controlled test receiver as the endpoint, listening on a loopback port the destination guard's test configuration admits | Any real host (OD-W10-03 A) |
| D-3 | Data Changes | None. No table, column, migration or seed. SQL is read-only assertion, except the trade/skill catalogue rows the replayed core journey already needs (as FIX-VS-004 D-2) | A seed |
| D-4 | Jobs | `WebhookDeliveryRetry` and `PartnerHealthCheck` run in process over the suite's pool and a controllable clock, driven by hand (scheduler interval too long for CI); that they run on the worker's schedule is Part 2 | Waiting real time; editing `next_attempt_at` by SQL |
| D-5 | Evidence | Every call through `act()` (the FIX-VS-004 D-8 recorder): number, scenario, step, actor, operation, status, code, outcome, time, correlation id; printed at the end and written to `VS012_EVIDENCE_FILE` when set. A final test traces each successful hop's correlation id to exactly its outbox events and audit rows, and each refusal to none | A hand-written note |
| D-6 | Secret and personal-data scan | Every response body, outbox payload, delivery body sent to the receiver, audit row and captured log line of the run is scanned for the credential's canary value and for any homeowner, home or job identifier the replayed journey produced; any hit fails the run (AC-4) | Sampling |
| D-7 | Core-not-affected proof | Part 1 runs a short core journey (the FIX-VS-004 book-to-dispatch path, reduced to request, match, accept, schedule) twice: once with the partner healthy, once with it forced to time out and the integration in `RETRYING`/`FAILED_FINAL`. The two runs' core fingerprints (states, versions, event types and counts, excluding ids and times) must be equal | Asserting only that the journey "completed" |
| D-8 | Negative authorization | Anonymous, homeowner, technician and an `ops_agent` without the keys call every integration route; each is refused with the code FIX-ECO-005 declares and leaves no row and no outbox event | Re-proving the whole FIX-ECO-005 battery (it is already in CI) |
| D-9 | Status | Part 1 merge sets `**Status:** IN PROGRESS`; DONE only in the pull request that lands Part 2's Staging record | |

## 3. Journey (Part 1)

1. Staff (`platform_admin`, second factor, recent sign-in): create partner; configure integration with a credential reference (canary variable set in the test environment); test (scripted partner answers): last test result recorded; activate.
2. Grant the test-event entitlement (closed list); register the receiver as endpoint. A disallowed destination is refused with the guard's code and changes nothing.
3. Emit the entitled test event: exactly one signed delivery reaches the receiver; the receiver verifies the signature with the reference's value; the delivery is `ACKNOWLEDGED` once, only from the confirmed answer. A replay of the same event id leaves one delivery.
4. Inbound: the scripted partner posts a signed webhook: verified, recorded once, applied to `ecosystem` state only; a replay (same id) changes nothing; a bad signature is refused and records nothing (as FIX-ECO-006 built the ingress; corrected at Part 1, review N-2).
5. Outage: the partner forced to time out: the delivery goes `RETRYING`, then `FAILED_FINAL` after the retry setting; the item appears in the items-needing-a-person list; a staff resolution with reason closes it, audited. An ambiguous answer is never success.
6. Core journey with the partner down (D-7): fingerprints equal.
7. Degrade, recover, rotate the credential reference (old signature refused after rotation), disable (no further delivery attempted).
8. Negative authorization (D-8); evidence and scans (D-5, D-6).

## 4. Facts to verify against merged FIX-ECO-002, 004 and 005 (before Part 1)

1. Route and operation names; which are staff power actions.
2. The retry setting's source (policy version or configuration; OD-W10-09 A) so the fixture is authored, not invented.
3. The event the test emits and its entitlement key; that it is the only exposed event besides health (OD-W10-04 A).
4. How the scripted partner is selected in the API composition (configuration key or test option) and whether the harness needs an opt-in like FIX-VS-004's `fulfillmentReal`; if so, it is test-support only, absent by default.
5. The items-needing-a-person query and its resolve command.

## 5. Part 2 checklist (built up to the Staging run: Part 2a in section 6, Part 2b in section 7; the run itself is open)

Management browser behind ADR-0015 and the staff factor; the same journey through FIX-MGMT-009 against Staging with no mocked server; the scripted partner forced down while a homeowner journey already proven on Staging runs; failed deliveries end in a recorded manual resolution; run record with actor, time, correlation id and outcome per step; no secret visible after creation; test data only.

## 6. Implementation record

### Part 1 (2026-12-02)

`apps/api/src/vs-012-partner-integration.integration.test.ts`: 11 tests, one journey, 174 recorded calls, on the real HTTP pipeline, PostgreSQL and the composed Authorizer. No production code, table, migration, route, event or contract changed.

**Section 4 facts, verified against `main`:**

1. Routes are the FIX-ECO-005 ones under `/api/v1/manage/partners` and `/api/v1/manage/integrations`; the version 2 entitlement and delivery routes (FIX-MGMT-009) are the ones that know the test event. Every mutation is a staff power action (a sign-in an hour old is refused `AUTH_RECENT_SIGN_IN_REQUIRED`).
2. The retry setting is the lane's `jobs.delivery` composition setting (`maxAttempts`, `backoffMs`), not a policy version. The suite composes 2 attempts and a 50 ms wait; no founder value is set.
3. The test event is `WEBHOOK_TEST`, made only by `sendTestDelivery`, under the `WEBHOOK_TEST` entitlement. The only other event that left for the partner is Ecosystem's own `INTEGRATION_ACTIVATED` (OD-W10-04 A); test 8b asserts that these two are the only types the receiver ever saw.
4. The scripted partner is injected through the harness's existing `ecosystem.adapters` option. No new opt-in was needed.
5. `listAttentionItems` and `resolveAttentionItem` (`resolution_code`).

**Deviations, adopted as the recommended option:**

| ID | Plan | As built | Why |
| --- | --- | --- | --- |
| D-1a | A real `fixora-worker` child process for the consumer | The Ecosystem part of the worker (`createEcosystemWorker`) composed in process with the scripted partner; its real consumer and jobs are driven by hand | `fixora-worker` composes no partner adapter on `main` (FIX-ECO-004 D-11), and the scripted partner's script lives in the test process. This is the "test composition of the worker" the FIX-ECO-004 hand-off asks of Part 1. Composing the adapter in the deployable by configuration, and the jobs running on the worker's schedule, stay with Part 2 |
| D-4a | A controllable clock for the jobs | The real clock, a 50 ms retry wait and one 100 ms pause; the hang is ended by a gate the test opens, never by a timer | The lane's due check and the test read the same clock, so nothing races; the gate, not a deadline, decides when the partner call ends. Redis is started by the harness as for every API suite but nothing in this journey uses it |
| D-2a | The receiver listens on a loopback port | The receiver is the adapter boundary: it takes the bytes and the keyring the lane resolved, signs as the transport does and verifies against its own copies of the two signing values. In this mode no production code signs, so what is proven is which referenced value the lane's keyring holds, not the transport's signing call | The destination guard has no setting that admits loopback, and adding one would be a production change for a test. The real transport and guard are FIX-ECO-006's own suites; the Staging receiver is Part 2 |
| D-7a | The core journey is the FIX-VS-004 path reduced to request, match, accept, schedule, run once with the partner down | A homeowner adds a home; the assigned technician goes en route; the homeowner reads the appointment. The request, assignment and appointment are seeded as the FIX-FUL-002 Part B suite seeds them. It runs three times: partner healthy; while a delivery and a health probe are both held inside their partner call; and after `FAILED_FINAL` | Booking and matching need the FIX-VS-004 fixture world (policy versions, five onboarded technicians, a published diagnosis), about a thousand lines that prove nothing about a partner. The fingerprint still spans two core domains and three events, and is pinned to a literal so it cannot go blind. The homeowner journey already proven on Staging is Part 2's |

**What the 11 tests prove:**

- **1.** Set-up to ACTIVE over the staff routes; a private address is refused `INTEGRATION_ENDPOINT_REFUSED` and no Ecosystem row, audit row or event changes.
- **3.** The test event is queued once (a replay answers the same delivery), leaves under the referenced signing credential, is verified by the receiver's own copy of the value, is `ACKNOWLEDGED` only after the confirmed answer and is never sent again.
- **3b.** The activation is delivered through the real FIX-ECO-004 consumer, once even when consumed twice; a healthy `PartnerHealthCheck` makes one probe and raises nothing.
- **4.** A signed inbound webhook is applied once, to `ecosystem` state only; a replay changes nothing; a bad signature is refused and records nothing.
- **5, 6a, 6b.** The outage. While the delivery job and the health check are both held inside their partner call, the core journey completes with the fingerprint of the healthy run and neither job has returned. Then `RETRYING`; a lost answer counted as a failure; `FAILED_FINAL`; `webhook_delivery_failed` announced once by the lane; one health item raised and not a second; the integration not moved (OD-W10-11 A); the core journey a third time, same fingerprint; a person resolves the item with a code, one audit row.
- **7.** Degrade and recover. Rotation: with both references current, either value verifies; once the old reference is retired, only the new one does. Disable: a queued delivery is refused before any send (`FAILED_FINAL`, no attempt) and a new one is refused.
- **8a.** All 30 Ecosystem routes, taken from the route module itself, are refused for anonymous, a homeowner, a technician and an `ops_agent`, and the 19 mutations for a stale staff session; no row of any Ecosystem table, no audit row and no event changes, and no partner call is made.
- **8b.** Each of the 27 successful staff calls leads, by its correlation id, to exactly its events and exactly one audit row per mutation, by that actor; each of the 141 refusals to neither. Every consumer that makes a delivery takes an Ecosystem event, and the receiver saw only `INTEGRATION_ACTIVATED` and `WEBHOOK_TEST` (OD-W10-04 A).
- **8c.** The three credential values and the variable-name prefix are absent from every response, delivery, log line, audit row, outbox row, stored replay and metric. No homeowner, home or job identifier is in an Ecosystem response, delivery, event, audit row, lane log line or API log line of an Ecosystem route. This second scan is a tripwire on identifiers only; it does not look for names or addresses.
- **9.** The evidence table, and that no partner call of the run was unscripted (the lane counts a throwing adapter as an ambiguous answer, so an empty script would otherwise pass for an outage).

Every job run is held to its exact summary (`acknowledged`, `retrying`, `failed_final`, `raised`, `already_raised`, `refused_before_send`, and `failed: 0`), so a unit that throws cannot pass for a refusal.

**Broken by hand, each caught and restored:**

| Break | Test that failed |
| --- | --- |
| The lane signs with a value the receiver does not hold | 3, 3b, 7 |
| A credential value placed in a response | 8c |
| The `ops_agent` given `platform_admin` | 8a |
| A homeowner identifier placed in a delivery body | 8c |
| The retry runs with no scripted answer | 9 |
| The core journey waits for the lane jobs to finish | 5 and 6b |
| The journey during the outage skips a step | 5 and 6b |

**Independent review (HIGH), 2026-12-02.** Two major and eight minor findings, all fixed before the pull request:

| Finding | Fix |
| --- | --- |
| M-1: the "partner down" journey ran with nothing in flight, so equal fingerprints proved little | The journey now runs while both partner calls hang, and again after `FAILED_FINAL` |
| M-2: 21 of 30 routes were negative-tested | The list is derived from the route module; 30 routes, 19 mutations |
| m-1, m-2: job results were not asserted; a healthy probe could be vacuous | Exact job summaries and probe counts; unscripted calls detected |
| m-3: "signed" overstated what the receiver proves | Titles and D-2a reworded |
| m-4: rotation covered only immediate retirement | The overlap case added |
| m-5: the identifier scan missed API log lines and could pass on an empty haystack | API lines of Ecosystem routes scanned; marker and non-empty checks |
| m-6: audit rows were not traced; counts were lower bounds | Audit trace per step; exact counts |
| m-7: the refused destination accepted any `INTEGRATION_` code | Pinned to 422 `INTEGRATION_ENDPOINT_REFUSED` |
| m-8: "nothing written" compared a few counts | A hash of every row of every Ecosystem table |

**Not done here, still open for Part 2:** the partner adapter composed in `fixora-worker` by configuration; the Management browser and Staging run; the jobs on the worker's schedule; the forced outage during a homeowner journey on Staging. The requirement is IN PROGRESS, not DONE.

### Part 2a, the repository half of Part 2 (2026-12-28)

Tests and test support only. No production code, route, table, event, configuration or price changed. **The requirement stays IN PROGRESS.**

| Section 5 asks for | Built here | Still open |
| --- | --- | --- |
| The Management browser, no mocked server | `tests/e2e/src/specs/vs-012-partner-outage.spec.ts`: the built Management app, its own server, the real API composition and PostgreSQL. Staff do every step on the partner page: partner, integration, endpoint (a private address is refused first), credential reference, test, entitlement, activation, test delivery | The same on Staging, behind the real sign-in and Cloudflare Access |
| The partner down while a homeowner's journey runs | The same file. One delivery and one health check are kept waiting inside the partner. Meanwhile a visit is booked, offered, accepted, scheduled, and followed by the homeowner on the real screen up to the technician's arrival. It ends exactly like the visit made with the partner healthy | The journey on Staging |
| Failed deliveries end in a recorded manual resolution | The delivery fails for good after its attempts. A person finds the item on the page and resolves it with a code. It is not sent again, and the integration does not move by itself | The run record on Staging |
| The jobs on the worker's schedule | `apps/worker/src/ecosystem-schedule.integration.test.ts`: the deployed worker with its real intervals runs all six jobs; two lanes side by side send each delivery once, and raise one item each for the delivery and the health check | A partner composed in the deployed worker: a plan of its own |

**Stand-ins.** The partner is the scripted one (OD-W10-03 A), inside the API composition, with the worker's own consumers and jobs on a real scheduler. Only the timings are shorter: rounds of 300 ms and three attempts. The sign-in provider's backend is the stand-in every browser test uses. No network call leaves the machine.

**A fact shown by the first worker test.** The deployed worker composes no partner, so a waiting delivery stays waiting: not attempted, not failed, not lost. It goes out once a lane with a partner runs.

**Broken by hand, each caught:** the item for a person is not raised (worker and browser test); one of the six jobs is not on the worker's schedule (worker test).

**Rollback:** revert; only tests and this document change.

## 7. Part 2b: the test partner in the deployed programs, off (plan, written before the build)

**Tier:** HIGH (a signed way in from outside, and a new outbound call of a deployed program). An independent reviewer reads it before it leaves draft.
**Goal:** the Staging run needs a partner in the deployed `fixora-worker` and a receiver on the deployed `fixora-api`. FIX-ECO-004 (D-11) and FIX-ECO-006 (D-3, D-17) left both to this part. It ships **off**, and nothing is set on any environment by this pull request.
**Basis:** OD-W10-03 A (the scripted partner only, never in Production), OD-W10-06 A (a secret is known by its variable's name), OD-W10-16 A (the jobs in `fixora-worker`; the receiver adds no service). No new decision is taken.

| ID | Topic | Adopted | Rejected |
| --- | --- | --- | --- |
| B-1 | The switch | One setting, `INTEGRATION_SCRIPTED_PARTNER`: `off` (the default), `answering`, `down`. Both programs read the same section. An unknown value stops the start; it never falls back to `off` | Two booleans, which allow a combination that means nothing |
| B-2 | Production | Any value but `off` stops the start before anything opens, and the manifest rules refuse it. The composition check of FIX-ECO-006 (D-14) stays as the second lock | A warning |
| B-3 | The secret | `INTEGRATION_SECRET_TEST_RECEIVER`, set by the owner on both services. The repository holds its name only. With the switch on, a missing or short value stops the start; the message names the variable, never the value | A generated value: the two programs could not share it |
| B-4 | The partner | `answering` sends each delivery through the real transport, with its destination guard and signature, and answers a probe as healthy. `down` sends nothing and answers every call as a time-out | The test script queues of `./scripted`: an empty queue throws, so a deployed program cannot use them |
| B-5 | The receiver | `POST /webhooks/integrations/fixora-test-receiver` on `fixora-api` exists only while the switch is on. It checks the signature before any statement, and records only the receipt marker. While off, the address answers 404 as today | A route that always exists and refuses |
| B-6 | While off | Same composition, same routes, same log lines as before. While on, one extra warning line at the start of each program, with the mode and no address | A new field in the start line |
| B-7 | A forced outage | The owner changes the switch to `down` on both services and redeploys. The deployed retry times stay: six attempts over about 8.6 hours, so the run starts the outage the day before | A shorter retry setting for Staging: it would not prove the deployed one |
| B-8 | Manifests | `off` in all three environments, for both services. The secret's name has its slot on Development and Staging only. `verify` reports a missing secret while the switch is on | Leaving the switch out: the state would not be visible |

**Not in this part:** the Staging run itself, any value on Staging, any table, migration, contract, route of the staff API, screen or price.

**Tests:** the settings (default, unknown value, Production for each value, missing or short secret); the partner in both modes; the deployed worker with the switch on (sent once, signed, confirmed) and with `down` (retrying, nothing sent); the deployed API off (404, same start line) and on (unsigned refused, signed taken, a repeat recorded once); the manifest rules. Each rule is broken by hand once.

**Run steps:** `docs/runbooks/partner-staging-run.md`, with an empty run record. Nothing in it is filled in before the run.

**Rollback:** set the switch to `off` and redeploy, or revert; no data is changed.

### As built (2026-12-28)

- **The switch and the partner:** `platform/integrations/src/stand-in.ts`, read by both programs. The secret's name is one more optional sealed setting.
- **Found by the worker test:** the test receiver read the body of a partner's callback, not the body Fixora sends, so it would have refused every delivery. Fixed in the receiver alone: the signature and its time window first, as before, then the partner contract, version 1, through the contract's own check. A callback body is refused there. The shared verifier, the contract and what Fixora sends are unchanged (FIX-ECO-006 plan, D-17, correction).
- **The release gate register** lists the switch and its Production refusal under PR-04.
- **One test changed its rule:** "the bootstrap composes no partner" now asks that it composes one only behind the switch; what the switch does is proven over HTTP.
- **Not proven here:** a call over the real network. The worker test replaces the lookup and the connection only; the guard, the signature, the body and the outcome are the real ones.
- **Broken by hand, each caught by a test (13):** the default is on; an unknown value is taken; Production is allowed; the secret is not required; a short secret is taken; `down` sends; the receiver is open while off; the body is read before the signature; the contract check is skipped; the Production manifest rule is gone; an unknown manifest value passes; the sealed secret is asked for in one mode only; the Staging manifest is on.
