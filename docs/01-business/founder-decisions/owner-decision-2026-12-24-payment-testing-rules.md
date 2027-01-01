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

- Without a limit, every further try could have left one more hold on the card, not only a second one. The question to the part-owner named two.
- After two holds for one booking that Stripe did not take, a third card entry waits until a staff member has looked and closed the items. So the risk stays at the two holds that the question named, unless a staff member lets it go on.
- A card the bank declined, a request Stripe refused and a request Fixora never sent do not count: nothing is held for them.
- How many failed tries count as a sign of fraud (OD-RISK-011-01) is a different question and stays open.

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

**Not decided by this answer.** Questions B, C, D and E. The two additions below settle them for test money.

## Addition 2026-12-24, evening: a contractor's account whose answer was lost, and a payout Stripe refused (two further question cards)

Decided by a part-owner of Fixora. The engineering lead passed on the questions and the answers. **Test money only. Both are looked at again before real money.**

**Question B, a contractor's account**

| | |
| --- | --- |
| Question | "A contractor is setting up their bank account so Fixora can pay them. Fixora asks Stripe to create the account, but the connection drops, so we don't know if Stripe created it. May staff press a button that looks for the account at Stripe or, within 24 hours, sends the same request again?" |
| Answer | "Yes, staff may do it (Recommended)" |
| What the part-owner was told | There is a small risk of two accounts. No money moves |
| Example on the card, left out of the question above | A plumber taps "Set up payouts", the internet cuts out, and they are stuck |

**Question C, a payout Stripe refused**

| | |
| --- | --- |
| Question | "Stripe refuses a contractor's payout because something is wrong with their setup, so no money was sent. May staff then pay [the contractor] as a new payout?" The example said that the contractor fixes the details the next day |
| Answer | "Yes, once it's fixed (Recommended)" |
| What the part-owner was told | Only when Stripe clearly refused and nothing was sent. Every normal check runs again |

**What the answers cover.** B names a contractor's account only, not a homeowner's customer record (see the next addition). C covers a clear refusal only: an unclear answer is not a refusal, and it stays with a person. Nor is the refusal of a repeat: it says nothing about the first attempt, so "nothing was sent" is not clear.

**Consequences (engineering reading).** Part B of the amendment of 2026-12-24 to ADR-0019 is accepted for test money. It holds details that the card did not name: the window ends one hour early, and after it nothing is repeated until Stripe confirms in writing. The conditions for C are in the register, G-COM-005-9. Nothing is built by this, and nothing that blocks live keys is lifted.

## Addition 2026-12-24, evening: recommended options taken under a part-owner's standing instruction

**These are not separate answers of a part-owner.** On the card for question D the part-owner picked no option. They told the engineering lead to take the recommended option for the remaining questions and from then on, unless something really has to be asked. The lead then took the options below. A part-owner may change any of them. **Test money only. Each is looked at again before real money.**

| Question | Option taken | Shown to the part-owner before it was taken? |
| --- | --- | --- |
| **D.** Fixora withheld a payout because a dispute arrived, nothing was ever sent, and the contractor then wins | Staff may start it again with every check, the two-person dispute rule included | Yes, on a card; no option was picked |
| **D, for another reason.** Fixora withheld a payout for another reason, such as a new claim, nothing was ever sent, and that reason is then settled | The same rule as D | Not shown |
| **E.** A payout was never set up because Fixora could not read Stripe's fee | Fixora keeps checking by itself and sets it up once Stripe's numbers match. A person still releases it. A different amount stays with a person | No |
| **A homeowner's customer record** whose answer was lost | The same rule as B: staff look for it or, within 24 hours, repeat the request | Not shown. The card for B named only a contractor's account |
| **OD-COM-002-04.** May the person who closed a payout conflict retry that payout? | Option B: no, another staff member must | No |
| **The unmatched dispute** (G-COM-005-7): may a contractor be paid while a dispute that Fixora cannot match is open? | Option B: staff see a warning before they release any payout while such an item is open. It does not block | No |

**Added later the same day: C and D in one payout.** A payout can be refused by Stripe once and withheld by Fixora once, in either order. Rules C and D, read strictly, left it stuck for good. The lead took the recommended option under the same instruction: it may be started again when every request of it is closed and either provably never sent or settled as C says. It is not a separate answer, it was not shown to the part-owner before it was taken, and it is looked at again before live keys. The full rule is in the register, G-COM-005-9.

**Told afterwards.** On 2026-12-24, after choosing them, the lead told the part-owner in the same session, in plain words, that the recommended option had been taken for D, E, the unmatched dispute (a warning) and a payout on which Stripe contradicts itself (a second person), for test money only, and that they can change any of them. No separate answer was given. The homeowner's customer record and D for another reason were not in that message. The lead told the part-owner of those two in a later message the same evening, again with no separate answer given.

**Changed 2026-12-30, for test money: the unmatched dispute is now option C, not B.** While a dispute that Fixora cannot match is open, no payout is released or sent. Recommended option taken under the part-owner's standing instruction, not a separate answer, because the owner's word for closing FIX-COM-005 says that Fixora stops the next payment in such cases. Rules: `docs/implementation/G-COM-004-9-plan.md`, section 4. The row above and the paragraph below are the record of 2026-12-24.

**The unmatched dispute had no recommendation in the register.** The lead recommended B: with A a disputed job could be paid unnoticed, and with C one unknown report would stop every contractor.

**Where the rules are.** D and E: the register, G-COM-005-9. The homeowner's customer record: part B of the amendment to ADR-0019. OD-COM-002-04: its register entry. The unmatched dispute is recorded only here for now; its register entry (G-COM-005-7) changes on the branch that holds it (pull request #772).

**Consequences (engineering reading).** Nothing is built by this, and nothing that blocks live keys is lifted.

## Addition 2026-12-24: recording a refund that was paid after all (standing instruction, not a separate answer)

**The recommended options, taken under the part-owner's standing instruction of 2026-12-24, not a separate answer; test money only and looked at again before live keys.** Adopted by the engineering lead for G-COM-005-13.

1. When a refund's request was closed without a result and the payment company shows that it was paid, a staff member may record it as paid. Staff record only what the payment company shows.
2. One staff member may confirm. Whoever closed an alert about conflicting answers on that refund may not. The payer and members of the company being paid never may.
3. Fixora keeps who asked, what the payment company's record said, and who confirmed.

## Addition 2026-12-24: recording a charge that worked after all (standing instruction, not a separate answer)

**The recommended options, taken under the part-owner's standing instruction of 2026-12-24, not a separate answer; test money only and looked at again before live keys.** Adopted by the engineering lead for G-COM-005-12.

1. When Fixora has a charge as declined or unknown, and the payment company shows that the held money was charged, a staff member may record it as charged. Staff record only what the payment company shows, and only the exact amount held.
2. One staff member may confirm, with the same exceptions as for a refund. Alerts about every try to charge this payment count.
3. Fixora keeps who asked, what the payment company's record said, and who confirmed.
4. What happens when the hold turns out to be cancelled is not decided (register G-COM-005-14).

## Addition 2026-12-24, night: the lead's reading of "once Stripe confirms"

**This is the lead's reading, not the owner's words.** A payout whose answer was lost is not sent again without Stripe's confirmation. With that confirmation, after 24 hours, it may be.

The following are recommended options taken under the part-owner's standing instruction of 2026-12-24, not separate answers from them. Test money only, looked at again before live keys. Nothing is built by this.

- **What Stripe confirms:** that the payout never went out. A payout that was made and then failed is the ordinary retry.
- **What counts:** Stripe's written reply for that exact request, with the case number, the date, and that the request can no longer act.
- **Who:** two different people. One records the reply, another starts the payout again. Neither is the payer or a member of the company being paid.

## Addition 2026-12-25: a hold of another amount than asked (standing instruction, not a separate answer)

**The recommended option, taken under the part-owner's standing instruction of 2026-12-24, not a separate answer; test money only and looked at again before live keys.** Adopted by the engineering lead for G-COM-005-15.

1. When the payment company held another amount than Fixora asked for, the payment may end only after Fixora itself has read there that this hold is gone.
2. A named staff member then confirms that read, with a reason. A staff member's word alone is not enough. If the hold is still there, or the read shows nothing, it is refused.
3. The homeowner may then enter a card again.

## Addition 2026-12-29: who may send a payout again when its releaser also judged something (standing instruction, not a separate answer)

**The recommended option, taken under the part-owner's standing instruction, not a separate answer; test money only and looked at again before live keys.** Adopted by the engineering lead for G-COM-005-23.

1. A payout that the payment company was too busy to take may be sent again by a staff member who neither released it nor judged anything about it, such as a dispute, a refund or two answers that disagree.
2. That person must ask after the last judgement of whoever released it. If the releaser judges something after that, nothing is sent, and somebody has to ask again.
3. Whoever released it, and whoever judged anything about it, stays refused.
4. The same request goes out again, inside the same 23 hours and after the same checks.
