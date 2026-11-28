# Founder Round 25: Close Reasons for a Stuck Work Order, Interim Test Lists, Claim Separation and Withdrawal, and When Payment Steps Are Allowed

| Record | |
| --- | --- |
| Date | 2026-11-28 (UTC) |
| Decided by | The owner (question round in chat with the lead; every answer the recommended option) |
| Related | OD-SVC-003-03, OD-SVC-003-04, OD-SVC-003-05 and OD-W5-14 (`docs/execution/wave-5/founder-decisions-needed.md`); OD-W6-15, OD-W6-16, OD-RISK-009-03, OD-RISK-009-04 and OD-COM-004-01 (`docs/execution/wave-6/founder-decisions-needed.md`); round 21 (OD-SVC-003-02); founder rounds 23 and 24 exist and are recorded separately |

The lead put these questions to the owner on 2026-11-28 (UTC). Each item below states the question, the options as offered, the owner's answer and what it means for building. Values the owner did not name stay undecided; no list value beyond those quoted here is decided.

## The owner's answers

1. **OD-SVC-003-03, the reason recorded when staff close a stuck work order: a provisional closed list in code.**
   - Question: which reasons may a person record when closing a work order whose assignment has ended, and how is the list held?
   - Options offered: a provisional closed code list in code, marked provisional (the way request cancellations already work, `CANCEL_REASONS_PROVISIONAL` in Fulfillment); a governed list the owner activates; free text; leave the close refused.
   - Answer: **the provisional closed code list in code, marked provisional.** The codes proposed to the owner and accepted as the provisional list are: homeowner cancelled mid-visit; technician could not continue; duplicate work order; opened in error; other.
   - Not chosen: a governed list the owner activates; free text; leave refused.
   - For building: the close records its reason from this list and the list is marked provisional in code. The exact code identifiers are the lead's to name in the build. The list stays provisional until the owner approves a final one.

2. **OD-W5-14 (incident reasons), OD-W6-15 (complaint categories) and OD-W6-16 (claim outcomes): an interim ruling; the three decisions stay open.**
   - Question: until counsel and the broker supply the real lists, how are the incident, complaint and claim flows to be exercised?
   - Options offered: wait for counsel and the broker everywhere; clearly labelled TEST lists in Development and Staging only; the owner states the lists now.
   - Answer: **clearly labelled TEST lists.** The engineering lead drafts them and the owner activates them in Development and Staging only, so the flows can be exercised. Production stays refused. The test values carry no legal meaning.
   - Not chosen: wait for counsel and the broker everywhere; the owner states the lists now.
   - For building: nothing is activated in Production. OD-W5-14, OD-W6-15 and OD-W6-16 stay OPEN for their real lists, which come from counsel and the broker.

3. **OD-RISK-009-03, who may decide and close a claim: separation in Production only.**
   - Options offered: a second person everywhere; a second person in Production only (one person may do both in Development and Staging); one person may do both everywhere.
   - Answer: **in Production the person who decides a claim must differ from the person who opened it; in Development and Staging one person may do both.** A recent sign-in stays required to decide or close a claim in every environment.
   - Not chosen: a second person everywhere; one person may do both everywhere.
   - For building: the separation check (`CLAIM_DECISION_SEPARATION_REQUIRED`) applies in Production only. The recent-sign-in rule is unchanged in every environment.

4. **OD-RISK-009-04, withdrawing a claim opened by mistake: an "opened in error" withdrawal.**
   - Options offered: (A) an "opened in error" withdrawal from OPEN or EVIDENCE_GATHERING; (B) an outcome usable at any stage; (C) nothing until outcomes are decided.
   - Answer: **option A.** A staff action withdraws a claim that is still OPEN or EVIDENCE_GATHERING. It is audited with who did it, by a person different from the opener in Production, and it releases the payout hold.
   - Not chosen: an outcome usable at any stage; nothing until outcomes are decided.
   - For building: it needs one new step in the claim machine, a specification amendment written by the lead. Whether it publishes `CLAIM_CLOSED` or a new event is part of that amendment.

5. **OD-SVC-003-04, what "independent of the job" excludes: also the property's household.**
   - Options offered: keep the three refusals; also refuse other members of the property's household; also refuse earlier handlers of the case.
   - Answer: **"independent of the job" also refuses other members of the property's household.** Staff of the contractor company who are not technicians are not checked, because nothing in the system can state that today; that stays a recorded limit.
   - Not chosen: keep the three refusals; also refuse earlier handlers of the case.
   - For building: the staff close adds a refusal for household owners and members of the property. The contractor-staff gap is recorded as a limit, not closed.

6. **OD-SVC-003-05, work orders stranded in other states: extend the staff close.**
   - Options offered: extend the audited staff close and its list; list them only; leave for the Wave 8 operations workbench.
   - Answer: **extend the audited staff close and its list to any work order whose assignment has ended, in any state before completion,** with the same independence and reason rules.
   - Not chosen: list them only; leave for the Wave 8 operations workbench.
   - For building: the close needs arrows from those states into the cancelled state, by a dated specification amendment written by the lead.

7. **OD-COM-004-01, in which work order states payment steps are allowed: through completion and customer review.**
   - Options offered: through completion and customer review, refused once closed; allow in every state but cancelled; capture only after completion.
   - Answer: **creating a payment, holding or raising a hold, and capturing are allowed through completion and customer review, and refused once the work order is closed.**
   - Not chosen: allow in every state but cancelled; capture only after completion.
   - For building: FIX-COM-004 refuses these steps on a closed work order. The full register entry arrives with FIX-COM-004 Part 1 (its pull request, #479, was unmerged when this was written); the Wave 6 register carries a short note pointing here.

## Other answers

- **Continuous integration run time (not a register decision).** A pull request run takes about 55 minutes of GitHub Actions time. The owner chose to shorten the run first within one job (no extra parallel jobs, per the earlier rule) and to see the saving before any budget change.

## Not decided here

- The real incident reasons, complaint categories and claim outcomes (OD-W5-14, OD-W6-15, OD-W6-16): open, for counsel and the broker.
- Any final close-reason list for stuck work orders.
- Any fee or refund for a cancellation during a visit (Commerce, FD-09).

## Questions that remain unasked

Names only, from the registers on this branch. All of these were found in the registers.

- Wave 6 register: OD-COM-002-03, OD-COM-002-01, OD-COM-002-02, OD-RISK-008-01, OD-RISK-008-02, OD-RISK-008-03, OD-RISK-009-01, OD-RISK-009-02, OD-W6-12.
- Wave 5 register: OD-RISK-007-01, OD-RISK-007-02, OD-TECH-016-01, G-TECH-016-0, G-TECH-014-1.
