# FIX-VS-007 - Implementation Plan (Payment and payout end to end, Part 1) - DRAFT

**Requirement:** `docs/requirements/wave-6/FIX-VS-007.md` (Wave 6, sequence 16 of 16, P0, owner `commerce`). **State: draft for the coordinator's answer; nothing is built and the status stays READY.** Read on `origin/main` `ddcb79c20`.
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
| D-3 | The real `fixora-worker` process delivers the events (`WORK_COMPLETED`, claim opened and closed). It is a separate process, so it cannot hold the scripted provider: the provider-calling jobs run in the test process, through the same application the routes use, on the same database. The completion record says so | A scripted provider inside the worker's shipped code (forbidden by the architecture rules) |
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
| 5 | B | **Refund.** Part, then the rest, each once; the payment's totals agree with the provider's |
| 6 | B | **Webhooks.** Duplicate, re-signed with another body, and a report that arrives before its call's answer |
| 7 | C | **Failed payment.** The charge is declined, reaches the staff list, and staff charge again |
| 8 | C | **Failed payout.** The release fails, reaches the staff list, and staff retry; exactly one payout is paid |
| 9 | D | **Reconciliation.** A timeout is never shown as success; a person reads and confirms the real outcome. A report of another amount reaches a person and moves nothing |
| 10 | all | Another homeowner, a household member, another company's administrator and a colleague technician are refused and nothing is written |
| 11 | all | Each money action has one audit row naming its actor; the event list Waves 7 and 8 will read, by type and version |
| 12 | all | No card number, secret or provider reference in logs (both processes), events or audit rows; the scan is shown to fire on a planted value |
| 13 | all | The evidence table, printed for the completion record |

**Hand-breaks (once each, restored):** charge the superseded price; ignore the open claim at release; accept the re-signed body; send the retry under the old id; drop one audit row.

## 5. Open points

| # | Point | Recommendation |
| --- | --- | --- |
| P-1 | Entry gate 1 of the execution sequence asks for FIX-VS-006 DONE first; it is IN PROGRESS (its Staging run is open), and so are six Wave 6 dependencies | Build Part 1 now, as FIX-VS-006 Part 1 was built before FIX-VS-005 was DONE. The coordinator confirms that the 2026-12-01 parallel-lanes decision covers it, and the pull request says so. Part 2b keeps the full gate |
| P-2 | **No screen raises the hold after extra work is approved.** `adjustAuthorization` has a route, but the homeowner app never sends it (`FIX-HO-013-plan.md` H-5) and its source scan forbids it. Box 2 needs it in the browser | A separate homeowner change under FIX-HO-013, before Part 2a. Register it now |
| P-3 | An approved price equal to or below the hold (OD-COM-003-02) has no rule | Not decided here. Not in the six scenarios; the suite only raises |
| P-4 | Whether CI alone may tick boxes 3 and 4 | No. Box 3's flow is Part 2's and box 4 says "both runs". Part 1 rehearses both and ticks box 1 only |
| P-5 | The payout job is refused the release rule on `main` (G-COM-004-11, #860) | Start now, merge after #860. Test 4 then evaluates through the job; until then, through the staff route |
| P-6 | Follow-ups in flight (stuck payout, withdrawn or repeated refund) | Not waited for. Each keeps its own tests |

## 6. Part 2 (not built here)

- **2a, local browser run:** homeowner, technician, contractor and Operations screens on the local stack. The local test server composes no payment provider today; it would need the scripted one and a stand-in for the card form. After P-2.
- **2b, Staging:** the provider's test account and sealed test keys at the owner's cue, `PAYMENT_PROVIDER` switched on for Staging (all manifests say `unselected`), active test rule versions, the named fallback person, and the go-live gaps that must be closed before a provider is selected (G-COM-006-1 and G-COM-006-3).
- **Paid pilot (W6-C5):** carried by FIX-PROD-007 in Wave 11. The completion record says so and closes W5-C6 with test 2.
