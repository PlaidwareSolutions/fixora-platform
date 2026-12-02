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
4. Inbound: the scripted partner posts a signed webhook: verified, recorded once, applied to `ecosystem` state only; a replay (same id) changes nothing; a bad signature is refused and recorded as refused.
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

## 5. Part 2 checklist (not started)

Management browser behind ADR-0015 and the staff factor; the same journey through FIX-MGMT-009 against Staging with no mocked server; the scripted partner forced down while a homeowner journey already proven on Staging runs; failed deliveries end in a recorded manual resolution; run record with actor, time, correlation id and outcome per step; no secret visible after creation; test data only.

## 6. Implementation record

### Part 1 (2026-12-02)

`apps/api/src/vs-012-partner-integration.integration.test.ts`: 11 tests, one journey, 130 recorded calls, on the real HTTP pipeline, PostgreSQL and the composed Authorizer. No production code, table, migration, route, event or contract changed.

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
| D-2a | The receiver listens on a loopback port | The receiver is the adapter boundary: it takes the bytes and the keyring the lane resolved, signs as the transport does and verifies against its own copies of the two signing values | The destination guard has no setting that admits loopback, and adding one would be a production change for a test. The real transport and guard are FIX-ECO-006's own suites; the Staging receiver is Part 2 |
| D-7a | The core journey is the FIX-VS-004 path reduced to request, match, accept, schedule | A homeowner adds a home; the assigned technician goes en route; the homeowner reads the appointment. The request, assignment and appointment are seeded as the FIX-FUL-002 Part B suite seeds them | Booking and matching need the FIX-VS-004 fixture world (policy versions, five onboarded technicians, a published diagnosis), about a thousand lines that prove nothing about a partner. The fingerprint still spans two core domains and three events, and is pinned to a literal so it cannot go blind. The homeowner journey already proven on Staging is Part 2's |

**What the 11 tests prove:** set-up to ACTIVE with a disallowed destination refused and nothing written (1); the test event queued once, signed, verified by the receiver's own value, `ACKNOWLEDGED` only after the confirmed answer, never sent again (3); the activation delivered through the real FIX-ECO-004 consumer, once even when consumed twice, and a healthy `PartnerHealthCheck` raising nothing (3b); inbound applied once to `ecosystem` state only, a replay changing nothing, a bad signature refused with no record (4); the outage: `RETRYING`, the core journey's fingerprint equal to the healthy run's, a lost answer counted as a failure, `FAILED_FINAL`, `webhook_delivery_failed` announced once by the lane, `PartnerHealthCheck` raising one item and not a second, the integration not moved (OD-W10-11 A), a person resolving the item with a code and one audit row (5, 6a, 6b); degrade, recover, rotation (the receiver's old value no longer verifies, the new one does), disable with a queued delivery never attempted and a new one refused (7); 21 routes refused for anonymous, a homeowner, a technician and an `ops_agent`, and 15 mutations for a stale staff session, with no row, audit row or event written and no partner call made (8a); each staff step's correlation id leading to exactly its events by that actor, every refusal to none (8b); the three credential values and the variable-name prefix absent from every response, delivery, log line, audit row, outbox row, stored replay and metric, and no homeowner, home or job identifier in anything Ecosystem said, sent, emitted, audited or logged (8c); the evidence table (9).

**Broken by hand, each caught and restored:**

| Break | Test that failed |
| --- | --- |
| The lane signs with a value the receiver does not hold | 3 |
| A credential value placed in a response | 8c |
| The `ops_agent` given `platform_admin` | 8a (and 8b, 9) |
| A homeowner identifier placed in a delivery body | 8c (and 8b) |

**Not done here, still open for Part 2:** the partner adapter composed in `fixora-worker` by configuration; the Management browser and Staging run; the jobs on the worker's schedule; the forced outage during a homeowner journey on Staging. The requirement is IN PROGRESS, not DONE.
