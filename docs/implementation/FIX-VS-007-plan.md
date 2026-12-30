# FIX-VS-007 - Implementation Plan (Payment and payout end to end, Part 1)

**Requirement:** `docs/requirements/wave-6/FIX-VS-007.md` (Wave 6, sequence 16 of 16, P0, owner `commerce`). **State: Part 1 approved by the coordinator on 2026-12-25 with the answers in section 5, and built; IN PROGRESS.** Read on `origin/main` `ddcb79c20`; built on #860 (head `3709509bc`), which is on `main` since.
**Parts, as FIX-VS-005, 006 and 010:** Part 1, the server-side proof in CI (planned here). Part 2a, a local browser run. Part 2b, Staging with the provider's test account. The requirement is DONE only when Part 2b completes it. Test money only.

There is no matching prompt: `docs/prompts` holds Waves 0 to 2 only. The requirement and the FIX-VS-005, 006 and 010 plans stand in for it.

## 1. Tier

STANDARD, as FIX-VS-006: tests and documents only, but the exit proof of a P0 row. If the build has to change product code, that change leaves this branch and gets its own pull request and tier (HIGH for money).

## 2. What `main` already proves, and what it does not

| Proven today | Where | What it stands in for |
| --- | --- | --- |
| Hold, charge, refund, release, retry; the same key replayed calls the provider once | `commerce-routes`, `commerce-matrix` | The request and assignment are inserted rows; one short file per step |
| Lost answer read and confirmed by a person; a signed dispute, its duplicate and re-signed body; a secret scan | `commerce-matrix` | As above |
| Every Commerce event through the real outbox and dispatcher | `apps/worker` `commerce-events` | Service Execution's facts |
| Timeouts, races, webhooks out of order, a failed payout and its retry | the Commerce command suites | Other domains are stand-ins |
| Scope change over the real journey and a real worker process | `vs-006-scope-change` | No payment: it pins that none exists |

**Not proven anywhere: one job that goes from booking to a paid contractor**, with every domain real, the worker process delivering the events, and the money, audit and event trail read as one record. That is Part 1.

## 3. Decisions

| ID | Decision (recommended) | Rejected |
| --- | --- | --- |
| D-1 | One serial suite, `apps/api/src/vs-007-payment-payout.integration.test.ts`: `startIdentityApi` with real Fulfillment, Service Execution, Supply and Trust & Risk, the scripted provider of `@fixora/platform-payments/testing`, real PostgreSQL and Redis | Growing `commerce-routes`: it seeds its jobs |
| D-2 | Reach the job as FIX-VS-005 and 006 do. Four jobs, each used for several scenarios (section 4) | One job per scenario: too slow |
| D-3 | The real `fixora-worker` process delivers the events (`WORK_COMPLETED`, claim opened and closed). It is a separate process, so it cannot hold the scripted provider: the provider-calling jobs run in the test process, through the same application the routes use, on the same database. The test's header, section 8 and the completion record say so: what the worker's own payout and capture jobs do in their own process is not proven here | A scripted provider inside the worker's shipped code (forbidden by the architecture rules) |
| D-4 | The worker's own five-minute jobs may run during the suite. Assertions name final states and provider call counts, never "nothing ran" | Relying on the suite being faster than five minutes |
| D-5 | Webhooks are signed by the test verifier and sent to the real webhook route on a second server, as `commerce-matrix` does | Calling the recorder directly |
| D-6 | Fee, refund and release rules are test versions written by one person and approved by another through Trust & Risk. No value is proposed for real use | |
| D-7 | The price comes only from the approved scope: 125.50 USD, then 145.50 USD (the FIX-VS-006 values) | |
| D-8 | No shared helper is refactored; set-up is copied, as before | |

## 4. Scenarios to tests

| Test | Job | Proves |
| --- | --- | --- |
| 1 | A | **Transaction.** Confirmed scope, hold of the exact price; the hold's first answer is a decline and the homeowner tries again |
| 2 | A | **Scope change (W5-C6).** Raise refused while the change is only proposed; approved, the hold rises to the new price once; the superseded price is never charged |
| 3 | A | Completion through the worker; staff charge once; fee and contractor amount under the test rule version |
| 4 | A | An open claim stops the payout; its close lifts only that hold; a person releases; reported created, then paid |
| 5 | B | **Webhooks.** Duplicate, re-signed with another body, and a report that arrives before its call's answer |
| 6 | B | **Refund.** Part, then the rest, each once; the payment's totals agree with the provider's |
| 7 | C | **Failed payment.** The charge is declined, reaches the staff list, and staff charge again |
| 8 | C | **Failed payout.** The release fails, reaches the Operations `PAYMENT` queue (FIX-OPS-004 D-21; by design not the staff reconciliation list), and staff retry; exactly one payout is paid |
| 8a | E | **Forced failure (section 10).** A charge whose answer is lost; a sent payout the provider reports failed; a second payout whose answer is lost and which is later reported paid. Staff find each and end it; one charge, one payout paid |
| 8b | F | **Forced failure.** A refund whose answer is lost, then a declined one; staff settle and send again; the homeowner gets the charge back once |
| 8c | C, E, F | Every failure above was ended by a staff command: each item closed by a named person with an audit row of the same change, no request and no Operations case left open; the suite's own SQL is read only, held by the database |
| 9 | D | **Reconciliation.** A timeout is never shown as success; a person reads and confirms the real outcome. A report of another amount reaches a person and moves nothing |
| 10 | all | Another homeowner, a household member, another company's administrator and a colleague technician are refused and nothing is written |
| 11 | all | Each money action has one audit row naming its actor; the event list Waves 7 and 8 will read, by type and version |
| 12 | all | No card number, secret or provider reference in logs (both processes), events or audit rows; the scan is shown to fire on a planted value |
| 13 | all | The evidence table, printed for the completion record |

**Hand breaks:** section 7.

## 5. Open points

| # | Point | Recommendation |
| --- | --- | --- |
| P-1 | Entry gate 1 of the execution sequence asks for FIX-VS-006 DONE before FIX-VS-007 starts; it is IN PROGRESS (its Staging run is open) | **Answered 2026-12-25.** The owner decision of 2026-12-01 (Waves 5 to 11 in parallel lanes, operating model section 13) and the part-owner's standing rule of 2026-12-24 (earliest wave first, work ahead when blocked) let Part 1 be built now; FIX-VS-006 waits only for Staging access. The gate stays in force for Part 2 and for DONE. Noted in the sequence, the old text kept |
| P-2 | **No screen raises the hold after extra work is approved.** `adjustAuthorization` has a route, but the homeowner app never sends it (`FIX-HO-013-plan.md` H-5) and its source scan forbids it. Box 2 needs it in the browser | **Answered 2026-12-25:** registered as G-HO-013-1 (`docs/execution/wave-6/founder-decisions-needed.md`), a separate change under FIX-HO-013. Part 2a needs it |
| P-3 | An approved price equal to or below the hold (OD-COM-003-02) has no rule | **Answered:** left out. Not decided here and not in the six scenarios; the suite only raises |
| P-4 | Whether CI alone may tick boxes 3 and 4 | **Answered:** no. Box 3's flow is Part 2's and box 4 says "both runs". Part 1 rehearses both and ticks box 1 only |
| P-5 | The payout job is refused the release rule on `main` (G-COM-004-11, #860) | **Answered:** built on #860, which is on `main` since. Test 4 evaluates through the job |
| P-6 | Follow-ups in flight (stuck payout, withdrawn or repeated refund) | Not waited for. Each keeps its own tests |

## 6. Part 2 (not built here)

- **2a, local browser run:** homeowner, technician, contractor and Operations screens on the local stack. The local test server composes no payment provider today; it would need the scripted one and a stand-in for the card form. After P-2. **Built 2026-12-30: section 11.**
- **2b, Staging:** the provider's test account and sealed test keys at the owner's cue, `PAYMENT_PROVIDER` switched on for Staging (all manifests say `unselected`), active test rule versions, the named fallback person, and the go-live gaps that must be closed before a provider is selected (G-COM-006-1 and G-COM-006-3).
- **Paid pilot (W6-C5):** carried by FIX-PROD-007 in Wave 11. See section 8.

## 7. Hand breaks (run once each, then restored)

Each: a production rule changed, the packages of the API and the worker rebuilt, the suite run (14 tests), the file restored.

| Break | Rule changed | Tests red |
| --- | --- | --- |
| H1 | The charge takes the held price instead of the approved one | 2 (the charge of the superseded price answers 202 instead of 409); 3 to 11 follow from it |
| H2 | The release rule ignores an open claim | 4 (the payout reaches `HOLD` while the claim is open); 11 (the events move) |
| H3 | An event signed again with another body counts as a new event | 5 (answered as new); 4 and 11. This change does not pass the type check; the JavaScript was still produced and is what ran |
| H4 | The retry of a payout uses the request id of the failed attempt | 8 (refused as a defect, nothing sent twice); 11 |
| H5 | The charge writes no audit row | 11 |

## 8. Completion record (Part 1)

**Covered in CI**, on the real API, worker process, PostgreSQL and Redis, with every domain real and four jobs from booking to their end:

- hold of the exact confirmed price, a declined card and a second try; the raise after an approved change, once, and no charge of the superseded price;
- the charge, the fee and the contractor's share under an active test rule version; an open claim that stops the payout; release by a person, reported sent, then paid;
- a part refund and the rest; a declined charge and a refused payout, each found by a person and sent again as a new request, one charge and one payout in the end;
- a timeout settled by a person from the provider's record; a report of another amount that moves nothing and reaches a person;
- a report before the call's own answer, a duplicate, and the same event signed again with another body;
- four people who may not act refused alike on nine money routes (`commerce-matrix.integration.test.ts` holds the matrix for the others); one audit row for each money step; the events by type and version; no card number, secret, provider reference or street address in logs, events or audit rows.

**Where a failed payout reaches a person:** the Operations `PAYMENT` queue (FIX-OPS-004 D-21), not the reconciliation list. A declined charge opens both.

**Not covered here:**

- **The provider jobs of the worker process.** No provider can be composed in the shipped worker for a test, so the jobs that set up and evaluate payouts run in the test process, on the same application and database. The worker's own suites (FIX-COM-004) and Staging cover the rest.
- The browsers, Staging and the real provider (Part 2). An approved price equal to or below the hold (OD-COM-003-02).
- What comes before a booking (staff and company memberships, the household, the published diagnosis) is set up with SQL by the shared test helpers.

**W5-C6 (payment adjustment, Phase G gate):** proven in CI by test 2. It closes with the browser run of Part 2, which box 2 names. **W6-C5 (paid pilot, Phase H gate):** carried by FIX-PROD-007 in Wave 11.

**Events for Waves 7 and 8** (all version 1, except `reconciliation_exception_created`, version 2): `payment_created`, `payment_authorized`, `payment_captured`, `payment_capture_failed`, `refund_requested`, `refund_completed`, `payout_eligible`, `payout_held`, `payout_released`, `payout_failed`, `payout_paid`, `reconciliation_exception_created`. Test 11 pins their order for each job.

## 9. Evidence

Branch `req/FIX-VS-007-part1`, runs on `main` `ddcb79c20` joined with #860 (`3709509bc`, merged since), PostgreSQL and Redis on a developer's Mac.

- `apps/api/src/vs-007-payment-payout.integration.test.ts`: 14 of 14 passed in one run before the hand breaks and in three more runs after them. Joined with `main` `96cc5fb1a`: 14 of 14; `test:architecture` and `workspace:test` passed.
- The evidence table (test 13): 214 recorded steps in a run, 65 of them refusals with their exact code.
- No product code changed, and no real fault was found.

## 10. The repository half (2026-12-25)

Read on `main` `ca8906cba`, joined with `2a9f95abd`. Tests and documents only; no product code changed. The requirement stays IN PROGRESS and only box 1 is ticked.

| Box | Proven in the repository | Can still be built without Staging | Needs Staging, the provider's test mode or a person |
| --- | --- | --- | --- |
| 1 CI run | Ticked: tests 1 to 9 | Nothing | Nothing |
| 2 Browser run on Staging | The same steps on the server, tests 1, 2 and 6. In a local browser on the real server: the homeowner's hold and its raise (`ho-013-payment-live.spec.ts`, FIX-HO-013) | Nothing: Part 2a is built (section 11). Earlier text, superseded: the rest of Part 2a in a local browser: the refund, and one job through all four applications. The screen (G-HO-013-1, #868) and the local server's scripted provider (#879) are on `main` | The run itself: Staging access, the test account and its sealed keys |
| 3 Forced failure ends in the fallback through commands only | The half of CI: tests 7, 8, 8a, 8b, 8c and 9. Timeout (hold, charge, refund, payout), declined charge, declined refund, payout refused, payout reported failed | Nothing: built with Part 2a (section 11). Earlier text, superseded: the same run on the staff screens in a local browser, with Part 2a | A declined test card and a failed test payout on Staging; the named fallback person (OD-W6-08) |
| 4 Scan of both runs | The half of CI: test 12, over the whole suite with the forced failures, whose provider errors carry made-up keys and a card number. FIX-COM-005's own scans: `commerce-matrix`, `commerce-events` | Nothing | The same scan over the logs, events and audit rows of the Staging run |
| 5 Completion record | The text below, prepared and not claimed | Nothing | Box 2 (it closes W5-C6) and the owner's answer to OD-W11-12 for the pilot's evidence |

**How each failure reaches a person and ends**

| Failure | Where staff find it | The command that ends it |
| --- | --- | --- |
| Lost answer: hold, charge, refund | Reconciliation list, `PROVIDER_OUTCOME_UNKNOWN` | `ReconcilePayment`: `READ`, then `CONFIRM` |
| Lost answer: payout | The same list | `ReconcilePayout`: `READ`, then `CONFIRM` |
| Declined charge | Reconciliation list and the Operations `PAYMENT` queue | `RetryDeclinedCapture` |
| Declined refund | Reconciliation list only; no Operations case is opened | `RetryDeclinedRefund` |
| Payout refused, or reported failed after it was sent | Operations `PAYMENT` queue only | `RetryFailedPayout` |
| Paid report about a payout a person settled | Reconciliation list, `PROVIDER_ANSWER_CONFLICT` | `ReconcilePayout`: `READ`, `CONFIRM` of that read; then `ResolveReconciliationItem` |

The last row is the rule of FIX-COM-006 (a report about a call that was not settled by its own answer needs a person), so a payout whose answer was lost takes staff two looks, and its item says "conflict" although the report agrees. Observed, not changed: a matter for `domains/commerce`.

**Text prepared for the completion record (box 5). Not claimed: it counts only when box 2 is met.**

> The paid-pilot half of the Phase H exit gate is not proven by FIX-VS-007. Wave 6 used test money only (OD-W6-09), and this record shows the six scenarios in CI and in the provider's test mode on Staging. The half that needs Production and real money is carried by FIX-PROD-007 in Wave 11 (W6-C5; W11-C7), as OD-W11-12 decides which scenarios must happen with real money. Until that is decided and shown, FIX-PROD-007 records it as not met. W5-C6 is closed: the hold follows an approved scope change once and to the approved price, in CI (test 2) and in the browser run on Staging (link and date).

**Hand breaks** (each once, packages rebuilt, the 17 tests run, the file restored)

| Break | Rule changed | Tests red |
| --- | --- | --- |
| F1 | The second try of a declined refund leaves the item of the first open | 8b, 8c, 9 |
| F2 | A sent payout reported failed goes to the list instead of `FAILED` | 8a, 8c; 9 and 11 follow from it |
| F3 | The audit row of a confirmed payout read carries the provider's reference | 12 |
| F4 | The second try of a refund is audited as an ordinary refund | 11 |

The evidence table (test 13) has 287 steps.

## 11. Part 2a, the local browser run (2026-12-30)

Built on `main` `93e0ec7bb`. Tests, the test server and documents only; no product code changed. The requirement stays IN PROGRESS, and **no box is ticked by it**: boxes 2 and 3 name the Staging run (P-4).

`tests/e2e/src/specs/vs-007-payment-payout.spec.ts`, two journeys. A homeowner, a technician, the company's administrator and a staff member each work in their own application and session, on the real routes, Commerce, webhook route and PostgreSQL.

| Journey | What the screens show |
| --- | --- |
| 1. One job through the four applications | The homeowner lets Fixora hold the confirmed price; the technician completes the work; staff charge it once. The payout waits for a person. **Forced failure:** the provider refuses it; staff see "Failed", the company is told to contact support, and the payout check does not send it again. Staff send it again; it reads as sent, and as paid only after the provider's report. The company sees one payout of 109.95 USD, the technician the same state and no amount |
| 2. A lost answer, then the refund | **Forced failure:** the answer to the charge never comes. Staff find it in the list, ask the provider and confirm its answer; the card is charged once. The refund is given in two parts, and the homeowner sees each |

**Stand-ins:** the provider behind the server and its card form in the browser; the staff identity provider's backend; the visit up to the arrival, and the technician's steps up to the after-work photo, through the routes (their screens are the proof of FIX-VS-005 and FIX-VS-006); the worker's schedule (its consumer runs in process, each payout job is run once on request); test versions of the rules. No card, no provider and no money are involved.

**Not covered:** that a charge needs the completed work. It does not: the owner decided that a charge is allowed before the completion (`docs/01-business/founder-decisions/founder-round-25.md`, item 7; "only after completion" was not chosen). In both journeys staff charge after it, and the journeys prove no rule about that. Also not covered: the raise of the hold after a scope change in this journey (it is in `ho-013-payment-live.spec.ts`); a timeout of the payout; a payout reported failed after it was sent (both in CI, test 8a); Staging.

**Found while building it:** a staff page that is left before the server answered keeps the request as unanswered and offers no new refund. That is by design (FIX-OPSW-008 D-15), and the run waits for the page's answer as a person should.

**Hand breaks** (each once, the applications rebuilt, the file restored)

| Break | Rule changed | Journey red |
| --- | --- | --- |
| P1 | The homeowner's page names a part refund as a full charge | 2 |
| P2 | The provider's report that a payout was paid leaves it as sent | 1 |

**Evidence:** both journeys passed twice before the breaks on a developer's Mac, once alone and once with the browser specs that share the test server (FIX-HO-013, FIX-CON-010, FIX-TECH-013, FIX-VS-005, 006, 008, 009 and 010): 91 of 91. After the review, joined with `main` `17a3df5aa`: journey 2 also sets up the payout of its charge, so nothing is left for a later run on the same server; both journeys passed twice in one server start.
