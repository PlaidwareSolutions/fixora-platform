# Founder Direction 2026-12-28: Business Policies

| Record | |
| --- | --- |
| Date | 2026-12-28 |
| Decided by | Founder direction, entered by a part-owner in the project session of that day |
| How reached | One written text of eight statements, pasted into the session. No question was put and no option was offered |
| Related | OD-W4-10, OD-FUL-008-01, OD-SVC-003-01, OD-COM-001-01, OD-W6-05, OD-W6-06, OD-W12-06, OD-W2-04, FD-11, FD-15, OD-W8-05, OD-W11-09; pull requests #980, #910, #912 |

**No amount, no hours, no supplier and no wording was named.**

## Decision

The text as given:

> 1. Preserve free customer cancellation before the technician is on the way, with release of applicable payment holds.
> 2. After dispatch, allow staff-assisted cancellation. Support configurable dispatch and diagnostic fees. Keep actual amounts as placeholders pending approval.
> 3. Once work starts, protect payment for authorized work performed and applicable materials.
> 4. Provide explicit resolution paths for technician suspension, cancellation, no-shows, emergencies and safety incidents. Never leave a customer or work order stranded.
> 5. Refunds require authorized handling, recorded reasons, auditability and duplicate-refund prevention.
> 6. Minimum job prices and payment processing thresholds must be configurable by trade and market.
> 7. Voice input requires separate, explicit, revocable consent. Preserve non-voice alternatives.
> 8. Design for AI-first customer support with mandatory human escalation for safety, disputes and financial exceptions.
>
> Record these directions in the appropriate decision registers. Reconcile existing decisions and identify any conflicts before implementation. Update the proposal for PR #980 accordingly.
> Continue authorized development and independent review. Keep final monetary values, customer-facing legal wording, real payments and production activation pending separate approval.
> Do not bypass existing engineering or governance controls.

Working instructions were given with it. In summary, not quoted: safety escalation, duplicate refunds and the open payout defect come first, each with regression tests and an independent review before the beta is accepted. For #980 a staff-assisted cancellation after dispatch is prepared, which covers suspended technicians, emergencies, no-shows and stranded assignments and keeps the audit history. The final cancellation fee and the refund policy stay undecided; prices stay marked placeholders; voice stays off, with a way without it.

## Options considered

None were offered. The direction is a text, not an answer to a question.

## Not decided

- Every amount: the minimum job price, a dispatch fee, a diagnostic fee, any threshold.
- The refund policy: when a refund is given, in full or in part, and whether a second person must approve one.
- What a customer pays after dispatch, and who keeps a fee.
- Legal and customer-facing wording. It waits for counsel.
- Support hours, the people, the channel and the supplier of an AI agent.
- Real payments, spending and Production.

## Consequences (engineering readings, not the founder's words)

**Nothing is built by this record.** Where the text has two readings, both are named and the cautious one is used until the founder says otherwise.

| # | Reading used | The other reading, or what is unclear |
| --- | --- | --- |
| 1 | It confirms answer 5 of 2026-12-26 and the release of the whole hold of 2026-12-24. "Applicable" holds are the holds of the job that ends | None |
| 2 | "After dispatch" starts when the technician is on the way: statement 1 keeps everything before that free | It could also mean from the moment a technician is assigned. Statement 1 speaks against it |
| 2 | "Staff-assisted" means that a staff member cancels, with a reason and an audit record. The homeowner asks; they cannot do it alone | The homeowner cancels alone and staff only help |
| 2 | "Configurable" means a governed policy without a value. With no approved version there is no fee, and none is shown | A placeholder amount that is charged in tests |
| 3 | A hold is not freed by itself once work has started. A person decides, and nothing is charged by itself | Fixora charges a part of the price by itself |
| 3 | "Authorized work" is work under a scope version the homeowner approved. "Applicable materials" are at most the `MATERIALS` line of that version, if it has one | Which materials apply when a job stops halfway is not said: the ones used, or all that were approved |
| 4 | Every stop gets a way on that a person can take. Which way, and at whose cost, is still to be proposed | The way on happens by itself |
| 5 | It is a floor for every refund. It does not amend the record of 2026-12-24 on a declined refund (C-20) | Sending a declined refund again is itself what the statement wants to prevent |
| 6 | "Minimum job price" is the rule of 2026-12-24. **"Payment processing threshold" is defined nowhere**, so nothing is built for it | A price that covers the card fee; an amount above which a second person approves; the smallest charge or payout |
| 7 | It decides option A of OD-W12-06 as a rule: a consent of its own. It stays off until counsel's wording exists | The text names nobody. That it covers technicians as well as homeowners is a reading |
| 8 | A design direction. The idea of 2026-12-26 becomes the direction to design for; it is not an order to build or buy | An approved requirement |

### Conflicts and gaps

Checked against `main` at `efc856d6b` and the registers on 2026-12-28: 21 rows, of which C-11 is neither a conflict nor a gap. A conflict needs an answer before the part it touches is built. A gap needs work, not an answer.

| # | Kind | What exists | What the direction says | Proposed resolution |
| --- | --- | --- | --- | --- |
| C-1 | Gap | Nothing frees a card hold when a job is cancelled. The work is in #910 and #912, not merged (OD-W6-06, G-COM-004-1) | 1: with release of the hold | Finish #910 and #912, after C-8. Until then the hold stays until a person acts or the bank drops it |
| C-2 | Conflict | #980 refuses the homeowner's cancellation from "on the way" on and adds no other way. That is close to option C of OD-SVC-003-02 (the homeowner cannot cancel once the technician has arrived), which the owner did not choose in founder round 21. A technician who can continue still finishes the visit; when they cannot, OD-FUL-008-01 leaves the visit without a way out | 2 and 4: staff-assisted cancellation, nobody stranded | #980 is not merged alone. Its proposal gains the staff command, or it waits for it |
| C-3 | Conflict | OD-SVC-003-01 option N (founder, 2026-11-24): no general cancel of a work order. Staff close one only after its assignment has ended (OD-SVC-003-02, -05) | 2: staff cancel after dispatch | Keep option N. The staff command ends the visit and the assignment in Fulfillment; the existing staff close then ends the work order. No new general cancel |
| C-4 | Conflict | The staff takeover refuses a visit that is on the way or has arrived (`takeover-commands.ts`, `VISIT_UNDER_WAY`). The state table has a no-show move, but no command uses it. A technician suspended on the way cannot mark the arrival either. A work order whose technician is no longer active while the assignment is live cannot be closed (G-SVC-003-05-1), and a cancelled work order does not end the assignment by itself (OD-SVC-004-01, checklist Z-48). An assignment can end for a cancelled request, a takeover or completed work only: no reason says no-show or unsafe | 4: a path for suspension and no-shows | One staff path that first records how the visit ended (no-show, stopped, unsafe), then takes over or cancels. OD-FUL-008-01 option B becomes the proposal. A new end reason is a change of Fulfillment's closed list, and Commerce must learn it before it is used |
| C-5 | Conflict | A charge is always the approved price of the current scope (OD-COM-001-01, open; `CapturePayment` accepts no amount). No fee other than the platform fee exists | 2: dispatch and diagnostic fees; 3: payment for the part that was done | The founder answers OD-COM-001-01, or a fee and part of the work become a price the homeowner approves. Nothing charges another amount until then |
| C-6 | Gap | The card is usually held only when the scope is confirmed on site (OD-W6-03). A customer who cancels while the technician is on the way often has no hold | 2: a dispatch fee | A fee needs a hold or a saved card before the technician sets out, and the customer's consent to it first (OD-W6-12, counsel). Decide that together with the amount |
| C-7 | Conflict | OD-W6-05 (founder, 2026-11-23): Fixora's fee is a percentage of the job. FD-11: the contractor sells and is the payee | 2: dispatch and diagnostic fees | Not said: whose fee it is, whether the 15% applies to it, and who gives it back. For the founder, with counsel. No fee is built before |
| C-8 | Conflict | Record of 2026-12-24: when a job is cancelled before the card is charged, the whole hold is freed, by itself. The rule is in #910 (`jobEndOf`): a work order that was cancelled or taken back before completion counts as ended, whether work had started or not. #912 only starts the release by itself. After the staff close a work order reads `CANCELLED`, so that work had started is no longer visible | 3: protect payment once work starts | Free by itself only where no work has started. Once work has started a person decides. This narrows the record of 2026-12-24, so the founder confirms it, and #910 and #912 change before they merge: that work had started must be known when the hold is released. Not said: a hold that exists between setting out and the start of work, which is after the free part and before the protected one (F-2) |
| C-9 | Gap | A price has one or two lines, `LABOR` and `MATERIALS`, and their total, so an approved amount for materials can exist. Nothing records how much of the labor was done or which materials were used, and installed parts carry no price. A hold also lapses at the bank after some days (G-COM-006-1) | 3: work performed and applicable materials | No figure for "work done so far" can be worked out from the records. A person needs a new approved price, or a rule from the founder |
| C-10 | Gap | A minimum price can be set for a country, a state, a market or a region. **It cannot be set for a trade:** a version with a trade is refused (ADR-0010 PE-2, `request-bodies.ts`) and the price check passes no trade | 6: by trade and market | Amend ADR-0010 (PE-2 refuses any trade in a version and names this as an amendment), then pass the trade of the job. Engineering work of its own; no value needed |
| C-11 | Consistent | With no approved amount no minimum applies (record of 2026-12-24) | 6: must be configurable | No change. Configurable does not mean that a value exists |
| C-12 | Gap | The platform fee and the refund rule are read for all areas and trades at once (`payment-commands.ts` passes no area) | 6, if "thresholds" covers them | Define the word first (see reading 6) |
| C-13 | Gap | A refund needs a staff permission, a reason and an audit record. Known cases in which a second refund can be sent, or a refund cannot be finished, are open in the Wave 6 register | 5: duplicate-refund prevention | First in the order of work, with the regression tests and the independent review the instructions ask for before the beta |
| C-14 | Gap | An incident opens an urgent staff case. It has no severity, no owner and no end (OD-RISK-007-02). A "yes" to a safety question changes nothing and alerts nobody (G-HO-004-1, blocks the beta). Nobody is paged (G-OPS-004-10) | 4: paths for emergencies and safety incidents | G-HO-004-1 first. Which answers stop a case stays with the founder and counsel (OD-W2-04) |
| C-15 | Gap | Only standard urgency is booked (OD-W4-12, adopted by the lead) | 4: emergencies | Read as an emergency during a job, not as an emergency service. Offering one stays undecided |
| C-16 | Gap | A review of a diagnosis whose reviewer is gone cannot be handed on (OD-OPSW-005-03 (b)) | 4: never leave a customer stranded | Build the hand-over that was adopted on 2026-11-07 |
| C-17 | Gap | No consent for voice input exists. `audio_narration` is for the diagnosis video, and technicians have none (OD-W12-06) | 7: separate, explicit, revocable | A new consent, for homeowners and, as a reading, technicians (#971). Voice stays off; typing stays possible everywhere |
| C-18 | Conflict | Answer 6 of 2026-12-26 "is an idea, not a decision" | 8: design for it | The idea is now a design direction. The record of 2026-12-26 stays as written; the proposal in `docs/execution/wave-12/support-agent-proposal.md` is the starting point |
| C-19 | Gap | No support hours and no people are named (FD-15, OD-W8-05, OD-W11-09). The support page has no real contact | 8: mandatory human escalation | An escalation with nobody behind it is none. The agent cannot open before FD-15 is answered. "Disputes" and "financial exceptions" are not defined; every one counts until they are |
| C-20 | Conflict | The record of 2026-12-24 on a declined refund lets staff send it again and names the risk that the homeowner is paid twice. The lead took it for test money under the standing instruction; no owner was asked, and it leaves real money to an owner. The lead also adopted its additions, among them that a refund that was sent can never be withdrawn | 5: duplicate-refund prevention | Both stay for test money, with the safeguards of the Wave 6 register. An owner decides for real money (F-6) |
| C-21 | Gap | A payout can stay blocked after a refund that took no money (G-COM-005-28) | The working instructions put it among the first; 3: protect payment for the work | First in the order of work, with C-13. Money that may still move keeps blocking |

## Follow-ups

| # | Item | Who | Needed |
| --- | --- | --- | --- |
| F-1 | C-5, C-6, C-7: whose fee it is, on what it is charged, and whether a charge may differ from the approved price | Founder, with counsel | Before any fee is built |
| F-2 | C-8: free the hold by itself only when no work has started; and what happens to a hold between setting out and the start of work | **Answered 2026-12-28 for test money** (a part-owner, recommended option confirmed): only when work never started, also when the technician was on the way (`owner-decision-2026-12-28-card-hold-only-before-work.md`) | Real money: a separate decision, before live keys |
| F-3 | What a "payment processing threshold" is | Founder | Before it is built |
| F-4 | C-2 to C-4: the staff-assisted cancellation, in the proposal of #980 | Engineering | Before #980 merges |
| F-5 | C-19: hours, people, channel | Founder (FD-15) | Before the pilot |
| F-6 | C-20: whether a declined refund may be sent again with real money | An owner | Before live keys |

## Counsel status

Not asked. Counsel is needed for a fee and its consent, the cancellation and refund wording (OD-W6-06, OD-W6-12), the voice consent (OD-W12-06), an AI agent that talks to customers, and the safety wording (OD-W2-04).
