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

## Addition 2026-12-24: entering a card again when Stripe did not take the request (question card)

Decided by a part-owner of Fixora. The engineering lead passed on the question and the answer. This answers question I of G-COM-002-2.

| | |
| --- | --- |
| Question | "A homeowner enters a card for a $300 repair, but Stripe is down for a minute. As far as Fixora can tell, nothing was held on the card. Today that homeowner can never pay for this job. What should happen? The risk of letting them retry: if Fixora is wrong, two $300 holds could sit on the card until the bank drops one, about 7 days. Fixora would charge only one. (Test money only for now.)" |
| Answer | "Enter a card again right away (Recommended)" |
| What the chosen option said | "Only when Stripe clearly did not take the request. If Fixora is unsure, a staff member checks first, as today." |
| Not chosen | A staff member must allow it each time |

**Consequences (engineering reading).**

- "Clearly did not take the request" means one of three things: Stripe itself refused it or said it was too busy; the connection to Stripe was never made; or Fixora never sent it. Every other case stays with a staff member.
- **Two holds are possible.** If Fixora is wrong, the homeowner can have two holds on the card until the bank drops one. Fixora never charges the first one: a late report about it gives a staff member an item.
- The homeowner is not reported to Trust & Risk, because a provider that is down is not their doing.
- Test money only. It lifts nothing that blocks live keys.

**Limit on repeated tries (added later on 2026-12-24). This is not a separate answer of a part-owner.** The lead took the recommended option under a part-owner's standing instruction of the same day, and tells them so. A part-owner may change it.

- After two holds for one booking that Stripe did not take, a third card entry waits until a staff member has looked and closed the items. So the risk stays at the two holds that the question named, unless a staff member lets it go on.
- A card the bank declined, a request Stripe refused and a request Fixora never sent do not count: nothing is held for them.
- How many failed tries count as a sign of fraud (OD-RISK-011-01) is a different question and stays open.
