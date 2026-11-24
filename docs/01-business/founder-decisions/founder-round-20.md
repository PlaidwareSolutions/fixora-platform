# Founder Round 20: the Wave 4 Exit Through the Real Screens; the Pilot Trades; Diagnosis Processing on Staging Without AI

| Record | |
| --- | --- |
| Date | 2026-11-24 |
| Decided by | The owner (founder decision round in chat, 2026-11-24, on the exit-readiness plan; every answer the recommended option) |
| Related | `docs/execution/wave-4/exit-readiness-plan.md` (decisions D-1 to D-12), the owner's choice of 2026-11-24 "Option A, build the missing pieces properly", OD-W2-03 (FD-02, trades), OD-W4-04, OD-W4-09, the new OD-W4-17 (the homeowner's booking blocks), FIX-VS-004 Part 2, GAP-1 and GAP-2 (round 17) |

Earlier the same day the owner chose to close Wave 4 through the real homeowner and technician screens, not through script stand-ins, because the cofounder will test the product in the browser. The lead re-verified the Staging run sheet's readiness list and proposed the missing work as eight new rows (`exit-readiness-plan.md`). This round answers that plan. Values the founder did not name stay undecided; per-trade credentials and insurance still come from counsel.

## Wave 4 grows by eight rows (D-1)

- **Approved: eight new Wave 4 rows** (catalog 233 to 241, Wave 4 from 14 to 22): FIX-DIAG-009 (Diagnosis case processing on Staging without an AI provider), FIX-DIAG-010 (the reviewer names the bookable trade on a published result), FIX-SUP-006 (Supply operability for dispatch: trades and skills, staff skill change after review, the technician's own availability), FIX-FUL-006 (booking from a published result), FIX-FUL-007 (the visit read model), FIX-TECH-020 (technician: my jobs and setting the visit time), FIX-FUL-008 (GAP-1 and GAP-2), FIX-FUL-009 (automatic matching in the worker). They are placed in the Wave 4 sequence before FIX-VS-004, which stays the last row.
- **Approved: FIX-VS-004 Part 2a**, the book-match-dispatch journey in the homeowner and technician browsers on the local stack with no mocked server, before the Staging run.

## The founder's answers

- **D-2a, the pilot trades (answers OD-W2-03's trade list; FD-02 in part).** The pilot trades are **HVAC, plumbing and electrical**. This is the real pilot list, used on Staging and later in Production, not an interim. The per-trade licence, credential and insurance requirements still come from counsel before real technicians onboard: OD-W3-02 and OD-W3-03 are unchanged. The problem types Diagnosis covers per trade are not decided here.
- **D-3, diagnosis case processing on Staging without AI.** Staging checks and prepares uploaded videos, and a person (a staff reviewer) writes every result. The AI provider stays off; Production is unchanged. The owner seals the storage keys on `fixora-ai-worker` at the lead's cue (seal, then apply), as before. This is the owner's cue for FIX-DIAG-009's Staging activation, given effect when that requirement merges.
- **D-4, the booking blocks (new register item OD-W4-17).** A homeowner picks from a **morning and an afternoon block per day**; the technician then sets the exact arrival window (OD-W4-04, already decided: 120 minutes, 1 to 14 days ahead, two reschedules per side). The two-block shape is **decided**. The example in the chosen option, **8 am to 12 pm and 12 pm to 5 pm, Monday to Saturday**, was accepted unchanged as the **starting values**: they are held as policy or configuration values, never as code constants, so they can differ per region. The lead confirms the exact hours and days with the owner before real homeowners book. The blocks are in the local time of the property's service region.
- **D-10, the "two simultaneous accepts" evidence.** On Staging it is one technician pressing accept twice; the race between two technicians is proven by the existing tests (FIX-VS-004 Part 1 test 3, and the browser race on the local stack in `tech-003-accept-decline.spec.ts`). Recorded as a known limit of the run.

## Lead-adopted under the owner's standing delegation (2026-11-03), not founder decisions

- **D-2b.** The reviewer names the bookable trade with the result (FIX-DIAG-010).
- **D-5.** Staff maintain trades and skills through the audited script now; the screen is Wave 8 (FIX-MGMT-003). An active technician's skills are changed only by a staff member independent of the technician's company, with a recorded reason. The technician manages their own availability.
- **D-6.** GAP-1 and GAP-2 are built now, as FIX-FUL-008. It must expose why an assignment ended, because Service Execution's cancellation rule N (decided by the founder on 2026-11-24 and being recorded by the FIX-SVC-002 change) depends on it.
- **D-7.** Automatic matching is wired for the exit, as FIX-FUL-009; the staff commands stay as the fallback.
- **D-9.** No per-result booking limit; the homeowner sees their existing requests for a result.
- **D-12.** The no-mocked-server rule for exit-journey browser specs is adopted: written into FIX-VS-004 Part 2a, with a small source scan in Part 2a's scope. The wider provisional-read register stays a proposal.

## Needs no question, or not decided here

- **D-8.** The technician sets the visit time (OD-W4-04 A, round 12).
- **D-11.** What a technician may see of the customer (OD-W4-09) goes to counsel with the next package; it does not block the exit.

## What this round does not change

OD-W4-05 to 10 (other than the parts round 17 decided) and OD-W4-15/16 keep their fail-closed placeholders. OD-W3-02, OD-W3-03 and OD-W3-09 are unchanged. No AI provider is switched on anywhere. Production is not touched.
