# ADR-0023: Releasing a card hold when a job is cancelled

**Status:** Accepted 2026-12-24 for test money (`docs/01-business/founder-decisions/owner-decision-2026-12-24-cancelled-job-card-hold.md`); the payment provider operation (RH-4, RH-9, RH-10) is built by G-COM-004-1 step 2; Commerce's side is step 3 (amendment 2026-12-25 below)
**Date:** 2026-12-24
**Deciders:** Owner (the three questions below); engineering drafted the record

Rules are cited as RH-1, RH-2 and so on. "PC" rules are ADR-0019's and "SC" rules are ADR-0021's.

## Questions for the owner, answered 2026-12-24

**Answers:** 1, yes: the whole hold, with nothing charged. 2, by itself. 3, yes, for the message Commerce needs; whether it also ends the technician's assignment was not asked and stays open. The questions are kept as they were asked.

1. **When a job is cancelled before the card is charged, is the whole hold released, with nothing charged?** Recommended for test money: yes. Example: $300 is held on the homeowner's card, the job is cancelled, and the full $300 is freed. Whether a cancellation fee ever exists stays open under OD-W6-06. This record names no fee.
2. **May Fixora release it by itself, or must a staff member press a button?** Recommended: by itself. A release only frees the homeowner's money. If the payment company's answer is unclear, a person takes over.
3. **May Service Execution announce that a job was cancelled?** This is OD-SVC-004-01, still open. Commerce cannot know about a cancellation without it. Recommended: yes, a new event, `WORK_ORDER_CANCELLED`.

If the answer to question 2 is "staff press a button", RH-3 changes to a staff command with a reason and a recent sign-in. The rest stands.

## Context

- The card is held when the homeowner confirms the scope on site, and charged after the work (OD-W6-03).
- A work order can become `CANCELLED` in three ways: staff confirm the choice to stop after a rejected scope change, the job is taken over and a new work order replaces it, or staff close it after the assignment ended.
- Since FIX-COM-004 Part 1, Commerce refuses new payments, holds and charges for a cancelled work order. **Nothing releases a hold already placed.** The payment stays `AUTHORIZED` until the card's bank lets the hold lapse. ADR-0021 records 7 days for a card that is not present.
- Three things are missing: an event that says the work order was cancelled, a release operation on the payments port, and payment states for a released hold.

## Decision

- **RH-1. What is released.** The whole current hold, once, and only while the payment is `AUTHORIZED`. No amount is charged and no fee is taken.
- **RH-2. What is never released here.** A payment that was charged, or whose charge was asked for. Returning that money is a refund, by a staff member (OD-W6-06).
- **RH-3. What starts it.** Commerce's consumer of `WORK_ORDER_CANCELLED`. It records the wish to release in the same transaction as the consumed event. The provider is called afterwards, never inside that transaction (ADR-0019).
- **RH-4. How it is asked.** A new port operation, `releaseAuthorization`, under its own operation id. It is written down before it is sent and never repeated blind (PC-1 to PC-5).
- **RH-5. Two new payment states.** `AUTHORIZED -> VOID_PENDING -> VOIDED`. `VOIDED` is final. "Void" is used because "release" already means paying a contractor.
- **RH-6. An unclear answer** leaves the payment `VOID_PENDING` and opens an item for a person, who confirms what the provider shows (PC-5a option B). A refusal by the provider also goes to a person. The payment never returns to `AUTHORIZED` by itself.
- **RH-7. Order against a charge.** Both lock the payment row. If the charge was asked for first, no release is asked and a person is told. If the release was asked for first, the charge is refused.
- **RH-8. A hold that lands late.** An answer to a hold or a raise may arrive after the cancellation. Commerce keeps the cancellation, so when the hold is confirmed it asks for the release then. A raise in progress is settled first.
- **RH-9. A hold that ended at the bank.** If the provider says the hold is already cancelled or lapsed, that is the result RH-1 wants: the payment becomes `VOIDED`, with that reason.
- **RH-10. Stripe.** The adapter cancels the PaymentIntent on the connected account, with the idempotency key of SC-4. `payment_intent.canceled` is mapped as the matching report. SC-6 leaves it unmapped today (G-COM-006-1). **To verify in the sandbox run:** the state and the amount Stripe reports after the cancellation, and what it answers when the hold has already lapsed or been charged.

## Options considered

| Option | Result |
| --- | --- |
| A. Release by itself on the cancellation event (chosen) | The homeowner's money is freed quickly; needs the new event |
| B. A staff member releases each hold | One more daily task, and a forgotten one keeps a homeowner's money held |
| C. Let the hold lapse at the bank (today) | No work, but the money stays held for days after a cancelled job |
| D. Charge a cancellation fee from the hold | Not possible to propose: no fee or rule is decided (OD-W6-06, with counsel) |

## Consequences

- Test money only. Live keys stay refused (SC-10).
- A taken-over job gets a new work order. Its old hold is released and the new work order asks for its own hold, so for a short time the homeowner may see two holds.
- The homeowner should be told that the hold was released. The words are not decided here (OD-W6-12).
- `docs/implementation/G-COM-004-1-plan.md` lists the build and its size.

## Amendment 2026-12-25 (G-COM-004-1 step 3; test money only)

**Example.** Staff take a job away from a company before the work is done. Nobody cancelled the work order, but that company will not do the work. The $300 on the homeowner's card must not stay held for it.

- **RH-1 and RH-3, what starts a release.** Besides a cancelled work order: a job taken back from its company by staff, and a request the homeowner cancelled, each before the work was completed. A regular check finds them; there is no new event. **Recommended option taken under the part-owner's standing instruction of 2026-12-24, not a separate answer from the owner.** Looked at again before live keys.
- **RH-1, never after completed work.** When the work was completed before the job was taken back, the company may be owed money. The hold stays and a person decides. The same when Fixora cannot tell.
- **RH-2, a charge that took nothing.** A charge that was asked for but never sent, or that the provider did not take at its only attempt, leaves the hold on the card. It is freed too (`CAPTURE_PENDING -> VOID_PENDING`), unless a report says that the charge was made. A declined charge stays with staff.
- **RH-4, once.** One release for each payment, for all time; the database refuses a second one.
- **RH-6, a request that was not sent.** When the provider was not reached, the request stays open and a person has it sent again under the same operation id.
- **RH-6, the way back.** RH-6 said that the payment never returns to `AUTHORIZED` by itself. That stays true once anything was sent. When nothing was ever sent, and the work turns out to be completed or the card may have been charged, the ask is taken back: the payment returns to where it stood and a person is told. Otherwise finished work could never be charged. The proof is the call's own record, read under the lock that a send takes. **Recommended option taken under the part-owner's standing instruction** (review of #910).
- **RH-9, a refused release and a later report that the hold is gone** end in `VOIDED` too. A hold that is gone never comes back, so there is nothing for a person to choose.
- **No fee** is taken, assumed or recorded.
- **RH-3, the send.** The news of the cancellation records the ask; the regular check sends it, up to five minutes later.
- Build record: `docs/implementation/G-COM-004-1-step-3-plan.md`.

## Amendment 2026-12-28 (founder direction 3 of 2026-12-28; test money only)

**Example.** A technician replaced half of the pipes, and then the job was cancelled. The $300 on the card must not be given back by a program, because the work and the parts may be owed.

- **RH-1, only when no work was started.** Every release named above needs one more thing: Service Execution says `NOT_STARTED` for the work order. When work was started, or nobody can tell, nothing is freed by itself and a person gets the case. It narrows the owner record of 2026-12-24 (conflict C-8 in `docs/01-business/founder-decisions/founder-direction-2026-12-28-business-policies.md`). **Recommended option, confirmed by the part-owner on 2026-12-28, for test money only (`docs/01-business/founder-decisions/owner-decision-2026-12-28-card-hold-only-before-work.md`). Real money stays a separate decision.**
- **RH-6, the way back** also covers work that was started, or may have been, after the ask and before anything was sent.

## Second amendment 2026-12-28 (FIX-COM-005 box 4; test money only)

**Recommended option taken under the part-owner's standing instruction, 2026-12-28**, following founder directions 3 and 5 of that date. The rules are in `docs/04-domains/07-commerce.md`, amendment "the ways out for a payment that no command could move".

- **RH-1, who decides about started work.** Staff, once for each payment: the whole hold is freed (one person), or a part or all of it is charged for work done and materials used (two people, a record of the job, never more than the hold or the approved price). Rejected: a program that estimates an amount; a fee; charging twice.
- **RH-4, once.** The database now allows a second release only when the first was withdrawn and certainly did nothing.
- **RH-6, the way back** also covers a release that the provider itself answered with "not done" every time. A lost answer never counts as that.
- **RH-10, "it was charged".** A person records that charge after a read that shows exactly the held amount. Fixora did not ask for it, so no fee and no company share are recorded.
- **Real money.** The charge for unfinished work, and what the provider really answers in each case, block live keys.
- **RH-1, a job taken back only moments ago** counts as still running. A technician's "start" that began before may be saved after it. Fixora frees the hold only when ten minutes have passed since the assignment ended: the platform's longest lease of a running request (`MAX_LEASE_MS`), and the API's own request limit may be half of that at most. A cancelled work order needs no wait, because a start is refused under its lock.
- **RH-4, no time limit for sending a release again.** A release that did not reach the provider may be sent again at any time under its operation id, unlike a raise, a charge or a refund (G-COM-005-25). Asked twice it moves no money, and the provider answers that the hold is gone.
- **Not decided:** a fee, a part payment, and who frees or earns the rest of a hold once work was started.

## Amendment 2026-12-29: a new hold takes the place of the old one (G-HO-013-H5-1)

**Status: in force for test money only, with the independent approval of the pull request that adds it; looked at again before live keys.** Recommended option taken under the part-owner's standing instruction; not a separate answer.

**Example.** Dana's card holds $125.00. She approves extra work, and the new total is $185.50. The account cannot raise a hold (ADR-0021, amendment of the same date). Until now the job could then not be paid at all.

- **RH-11, the new hold first.** Fixora asks for a second hold for the full new total. Only when it is confirmed is the old one freed. So the work that was approved is covered at every moment. For a short time the bank may show both holds, and the homeowner reads that before they ask.
- **RH-12, the old hold is freed whole, once for each hold.** The order to free it is recorded in the same transaction as the new hold, and sent afterwards. The payment does not move: it stays `AUTHORIZED` on its new hold. RH-4 ("one release for each payment") goes on for the release of a job that ended.
- **RH-13, a release that fails or is unclear** reaches a person and blocks nothing else. The bank lets the old hold go after 7 days at the latest.
- **RH-14, only one of them is ever charged:** the newest. Nothing charges a hold that was replaced. When anything says that a replaced hold was charged, the new one is not charged and a person decides. **How it ends:** one staff member asks the provider about that hold, another confirms what it shows. Charged: the charge is recorded and every other hold is freed. Not charged: the report is set aside for that hold only. A new hold made for another amount than asked is never charged; once the provider shows it gone, the request ends and the earlier hold goes on. Settling one hold never closes an item that is only about another one, such as an earlier hold that could not be freed. And when one hold is recorded as charged while another is still said to be charged, a person keeps an open item about the other one.
- **RH-15, the job ends while both stand.** The old hold is freed in any case. The new one follows RH-1: freed, or kept for a person once work was started.
- **RH-16, one request that named several holds.** One of them that is gone says nothing about the others, so each is asked about at the provider by its own reference, one at a time, the one that something says was charged first. Two people settle each: gone, or charged and then recorded. A read counts only while it is newer than every report about any of these holds, and a hold whose charge was disputed is never confirmed as gone. The request ends once every hold is settled. It is the same for a first hold once something said that one of its holds was charged. It also serves an open request for a new hold that the provider answered with "pending"; a first hold answered so, of which no charge was said, is settled by the look at the homeowner's whole list (added 2026-12-30, G-COM-005-48). The same while a lost answer was found later and more than one hold is named (G-COM-005-51). Not served yet: a request for a new hold that was ended as "it never arrived" before several holds were reported for it (G-HO-013-H5-1). One more limit, kept by an open item and with nothing charged twice: an answer to a charge that names a hold Fixora does not know cannot be settled by two people. A disputed hold that a look shows as gone stays open, and the others are asked about in the meantime.
- **Rejected:** freeing the old hold first (nothing would be held in between, and the new one can be declined); a second payment for the job (two payments could be charged); holding only the difference (two charges for one job).
