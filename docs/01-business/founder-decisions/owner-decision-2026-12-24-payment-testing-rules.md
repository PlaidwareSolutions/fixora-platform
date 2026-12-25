# Owner Decision 2026-12-24: Payment Rules While Testing (Stuck Payouts, Own Company, Disputes)

| Record | |
| --- | --- |
| Date | 2026-12-24 |
| Decided by | A part-owner of Fixora, in the Claude Code session of that day |
| How reached | Three question cards. The recommended option was chosen on the first; the second and third were answered in the part-owner's own words, summarised below |
| Related | G-COM-002-10, OD-COM-002-03, OD-W6-13 and OD-COM-003-03 (`docs/execution/wave-6/founder-decisions-needed.md`); ADR-0019; `owner-decision-2026-12-02-commerce-retry-disputes-onboarding-fee-shortfall.md` |

**These rules are for test money. Statements 2 and 3 must be looked at again before real money.**

## Decision

1. **G-COM-002-10: when the provider never says whether a payout arrived, staff may ask the provider and record its answer.** Staff record only what the provider reports. This covers a payout the provider accepted and never mentioned again, and one it reported as created but never as paid. A staff member confirms what the provider shows, and a confirmed payout is recorded as paid. The rule is the ADR-0019 amendment of 2026-12-24, approved on two further cards the same day.
2. **OD-COM-002-03, option B for now: a staff member who also belongs to the contractor company may charge or refund that company's jobs.** The reason given: everything has to be testable from every side. It may change closer to release.
3. **Disputes: staff handle each one for now, and both results must be testable** (the homeowner wins, the homeowner loses). The final rule is not decided.

## Options considered

1. Staff ask the provider and record its answer, or the payout stays open until the provider reports. Chosen: staff ask.
2. Block the staff member, as payout release already does, or allow it as today. The recommendation was to block. Chosen: allow while testing.
3. Staff handle each dispute, or set a fixed rule now on who pays. Chosen: keep both possible for testing, or whatever is recommended. The recommendation was that staff handle each one.

## Consequences (engineering reading)

- **Stuck payout.** The amendment (pull request #731) is the design; the build follows it. The part-owner was told that a payout returned after it was recorded as paid cannot be retried and goes to a person.
- **Own company.** No code changes: capture and refund already work this way. Releasing or retrying a payout, and confirming a lost answer, still refuse a member of the company being paid. Only charge and refund were asked about.
- **Disputes.** No code changes: the provider's report already records the result as won, lost or other, and a staff member handles each case. Statement 2 of the decision of 2026-12-02 stands: Fixora sends no evidence automatically.

## Raised by the part-owner, not decided

**Evidence for a dispute.** The part-owner wants photos and other evidence to be collected, and the homeowner to be told that evidence is needed. Two facts bear on this. The homeowner's bank decides a dispute, not Fixora. And the evidence matters most for Fixora and the contractor, who need it to contest one. What the homeowner is told, and what Fixora may send to a bank, go to counsel with OD-W6-13.

## Must be settled before real money

| Item | Owner |
| --- | --- |
| Whether staff may charge or refund their own company's jobs (recommended: no) | Owner |
| Who carries a lost dispute, and what then happens to the payment and payout | Owner, with counsel |
| What evidence Fixora may send, and the wording shown to homeowners about disputes | Owner, with counsel |

## Addition 2026-12-24: a dispute the contractor won (same session, a further question card)

Decided by a part-owner of Fixora. The text above is unchanged. Statement 3's "the final rule is not decided" still holds for real money.

| | |
| --- | --- |
| Question | "Payments (Wave 6), test money only. A homeowner disputes a charge with their bank, and the bank decides the contractor was right. May Fixora staff then release the contractor's payout?" |
| Answer | "Yes, staff may release (Recommended)" |
| What the option said | Staff release it only when the dispute is closed, every alert is closed, and a last check passes. If the homeowner wins, the payout stays blocked. The owners and a lawyer look at this again before real money |
| Other option | "No, keep it blocked": any disputed payout stays blocked for now, even when the contractor wins |

**What the answer covers.** Only the rule described there. When the homeowner wins, when the dispute ends any other way, and when a second or changed dispute is reported, the payout stays refused. The rule in full is the Commerce specification's amendment of 2026-12-24, "the payout after a dispute has ended".

## Addition 2026-12-24: two people for a disputed payout (same session, a further question card)

Decided by a part-owner of Fixora. This answers G-COM-005-4.

| | |
| --- | --- |
| Question | "Payments (Wave 6): a homeowner disputes a charge, and Fixora shows an alert that holds the contractor's payout. Today one staff member can close that alert and then release the payout alone. Should a second person have to release it?" |
| Answer | "Yes, need two people (Recommended)" |
| What the option said | Whoever closes the alert cannot release that payout |
| Other option | "No, one person is enough" |

**Consequences (engineering reading).** It applies from the start, also to test money, so both sides can be tested with two staff logins. A retry of a failed payout is a release, so the same person is refused it too. When several people each closed an alert about the dispute, each of them is refused.

## Addition 2026-12-24: a payout that got stuck because Stripe was down (same session, a further question card)

Decided by a part-owner of Fixora. Recorded later the same day; the engineering lead passed on the question and the answer.

| | |
| --- | --- |
| Question | "Staff press Pay to send a contractor $400, but Stripe is down for a minute. Today that payment gets stuck for good, and no button can fix it. May staff send it again?" |
| Answer | "Yes, once Stripe confirms (Recommended)" |
| What the chosen option said | Staff give a reason, Fixora saves who did it, and it is for test money only |

**What the answer covers.** Staff may send a stuck payout again once Stripe confirms that the first one never went out. Otherwise it stays blocked.

**Not decided.** Sending it again within 24 hours without Stripe's confirmation goes further than this answer. It is question A of the proposed amendment of 2026-12-24 to ADR-0019, and it is open.

**Consequences (engineering reading).** Nothing is built from this yet. Fixora looking the payout up and finding nothing is not a confirmation (ADR-0019 PC-5); Stripe has to say so.

## Addition 2026-12-24: sending a stuck payout again within 24 hours (same session, a further question card)

Decided by a part-owner of Fixora. The engineering lead passed on the question and the answer. This answers question A of the amendment of 2026-12-24 to ADR-0019.

| | |
| --- | --- |
| Question | "Staff press Pay to send a contractor $400, but Stripe is too busy or can't be reached, so Fixora doesn't know if it went out. May staff send the same $400 again within 24 hours, without waiting for Stripe to confirm? The risk: if the first one did go out and Stripe doesn't recognise the repeat, the contractor is paid twice. (Test money only for now.)" |
| Answer | "Yes, with a second person (Recommended)" |
| What the chosen option said | "A different staff member must press it. The contractor isn't stuck waiting, and two people have looked at it." |
| Other options | "Yes, same person may"; "No, wait for Stripe" (the earlier choice) |

**What it changes.** Only the addition above, "a payout that got stuck because Stripe was down", and only for this case: Stripe was too busy or could not be reached, inside 24 hours, with a second person. There Stripe's confirmation is no longer needed first. The text above is unchanged. **After 24 hours, sending again without Stripe's confirmation stays refused.**

**Consequences (engineering reading).**

- The rule in full is part A of the amendment of 2026-12-24 to ADR-0019. The person who released cannot press the repeat; the server and the database both refuse it.
- **An answer that got lost after Fixora sent the request is not covered.** The question names a Stripe that is too busy or cannot be reached. A timeout is a different case: it keeps its own rule (staff ask the provider, and a person confirms the answer), and Fixora does not send it again.
- The window ends one hour before the 24 hours do, so that a slow request cannot arrive too late. That margin is engineering's choice, not the owner's.
- **The wider case was not answered.** The question said that Fixora "doesn't know if it went out". The two causes it named, "too busy" and "can't be reached", are covered. A request whose answer was lost (a timeout) was not put to the owner as a case of its own, so it stays with a person.
- Test money only. It lifts nothing that blocks live keys. Nothing is built from it yet.

**Not decided.** Questions B, C, D and E are open.
