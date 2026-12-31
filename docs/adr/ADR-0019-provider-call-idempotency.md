# ADR-0019: Payment-provider calls are written down before they are sent, and never repeated blind

**Status:** Accepted (2026-11-25, by the owner, in a question round the same day: "Accept, person confirms"; the lead recorded the acceptance and merged the proposing pull request #422 at the owner's instruction; drafted by engineering for OD-W6-24 of the Wave 6 planning package, inside FIX-COM-006 Part 1, and revised twice after its independent reviews)
**Date:** 2026-11-25
**Deciders:** Owner (acceptance, and the choices listed below); engineering drafted the options and recommends the decision below

Rules are cited as PC-1, PC-2 and so on, so they do not collide with the rule numbers of other decision records (ADR-0010, ADR-0011, ADR-0012, ADR-0018).

> **Decided 2026-11-25 (owner).** This record is accepted. **PC-5a is decided: option B, a person confirms** before a payment whose call's answer was lost moves on; OD-W6-25 stands unchanged. The order of work in item 1 below is accepted with the record (FIX-COM-006 Part 1 may merge). The three provider-choice criteria of item 3 (OD-W6-17 criteria 12 to 14) were not put to the owner in that round and remain proposed.
>
> **The question as it was put to the owner: what accepting this record accepts.**
>
> 1. **The order of work.** The requirement (FIX-COM-006) says this record is accepted before Part 1 is planned for build. Part 1 was built to this proposed text instead, because it could not be built correctly without it. Nothing from Part 1 merges until you have decided.
> 2. **PC-5a: may a call whose answer was lost be settled without a person?** Recommended and built: **B, a person confirms** before the payment moves on. Choosing A instead also changes OD-W6-25 ("nothing is corrected automatically"), which the lead adopted and you may overrule.
> 3. **Three new questions for choosing the provider (OD-W6-17 criteria 12, 13 and 14).** They are proposed with this record and wait for you, because the criteria list is yours: (12) the provider's webhooks and answers name the same reference and amount; (13) the provider can look an operation up by Fixora's id, or repeats that id in its webhooks; (14) the provider states how long it remembers Fixora's id, or lists its recent operations.
> 4. **One deviation from the requirement.** Its "Data Changes: None in Part 1" does not hold: Part 1 adds one database change, the two tables of this record (PC-2), because the record is the content of this decision.

## Words used in this record

- **Provider:** the payment company Fixora will use (not chosen yet; OD-W6-17).
- **Operation id:** a unique number Fixora gives to one intended effect, such as one charge.
- **Fingerprint:** a short code computed from the exact contents of a request, so a repeated request can be told apart from a different one under the same operation id.
- **Lease:** a time limit on a claim. While it runs, Fixora treats the call as still in progress; once it has passed, the call goes to reconciliation.
- **Webhook:** a message the provider sends to Fixora on its own when something happens.
- **Status read:** Fixora asking the provider what its own records say about one operation.
- **Reconciliation item:** a task for a person to look at a difference between Fixora's records and the provider's.
- **T1:** rule T1 of ADR-0011 (accepted): one database transaction of a business area writes only that area's own tables, plus the shared audit, event-outbox and duplicate-check tables.
- **Invariant 6:** a Commerce rule (Commerce specification section 6): no payment is ever marked charged or paid without the provider confirming it.
- **Constitution section 10.6:** the architecture rule that a timeout is never read as success and never answered by a blind repeat.

## Decision in one paragraph

When Fixora asks a payment provider to move money (hold a card, raise the hold, charge, refund, pay a contractor company), the network can fail after the provider has already acted. Fixora therefore writes down what it is about to ask, under its operation id, before it asks. It sends that id with the request, so the provider can recognise a repeat. It writes down the provider's answer, the amount and the provider's own time afterwards. When the answer is lost or unclear, it never asks again blindly. It first reads the provider's own record of that operation, or waits for the provider's webhook. Any news about the same payment is matched back to what Fixora asked for before Fixora acts on it. Fixora's rules then check the provider's amount against the amount written down, not against a figure the caller supplies again.

## Context

- Two Commerce rules need this. Invariant 2 says every operation that changes something outside Fixora must be safe to repeat. Section 17 says an unclear money outcome stops and goes to a person, and a timeout is never read as success. The existing duplicate checks of `@fixora/platform-idempotency` only cover work inside one database transaction. FIX-EVT-004 decision D4 noted that a call to an outside company needs a "claim, then complete, with a lease" protocol, and left it to the first requirement that makes one (outline G-3).
- `@fixora/platform-adapters` (FIX-PLAT-008) already defines four failure codes for a provider call. Two mean the provider did not act: `PROVIDER_UNAVAILABLE` and `PROVIDER_REJECTED`. Two mean it may have acted: `PROVIDER_OUTCOME_UNKNOWN` and `PROVIDER_INVALID_RESPONSE`, which are "never success and never retried blindly".
- FIX-COM-003 built the rules that accept provider facts. It left four items to this record:
  - facts built only by the payments package;
  - the amount asked stored with the call;
  - the provider's own time of a direct answer stored;
  - a fact delivered twice (the answer, then the webhook) treated as one.
- No provider is chosen (OD-W6-17). Several behaviours this record relies on are therefore written as questions for choosing the provider, each with what happens if the chosen provider does not offer it.

## Decision drivers

1. No second charge, refund or payout from any repeat, crash or timeout.
2. No database transaction held open while waiting for the provider.
3. An unclear outcome is visible, kept, and reaches a person. Nothing assumes success or failure from silence.
4. The record keeps only what reconciliation needs: identifiers, states, codes, amounts and times. It never keeps a card number, password, secret or message body.
5. The provider stays replaceable: nothing here depends on one company.

## Options considered

| Option | Why not chosen, or why chosen |
| --- | --- |
| A. Write the call down, send it with no transaction open, write the answer down; settle an unclear outcome from the provider's own record, never by sending again (chosen) | Meets every driver; costs two small tables and two short transactions per call |
| B. Call the provider inside the business transaction | Holds a database connection while waiting on the network; if saving fails after the provider acted, nothing is written down at all |
| C. On a timeout, send again with the same id | Safe only if the provider honours the id for every operation and for long enough; not confirmed (OD-W6-17), so it fails driver 1 until then |
| D. A queue of provider commands | Moves the same problem into a background worker, which still needs A's record; can be added on top of A later (PC-11) |

## Decision

- **PC-1 Operation id.** Every call that can change something at the provider carries a Fixora operation id. The calling business area chooses it once for each intended effect: one hold, one raise, one charge, one refund, one payout, one customer reference, one payee onboarding, one payment entry. The provider adapter sends it as the request's idempotency key where the provider offers one. An idempotency key is the provider's way of recognising a repeated request. Whether the provider honours it, for how long, and on which operations is OD-W6-17 criterion 4. Status reads carry no operation id.
  - **Note 2026-12-25 (engineering lead; G-COM-002-11 a): one request stays outside this rule.** Asking for another setup address for a company that already has its account carries no operation id and is not written to the provider-call record. It creates nothing that lasts, it moves no money, and each press asks anew. The record could never answer the address again (PC-8), so a repeat under the same id would give nothing. It is sent once and never again by itself. When its answer is lost, a person asks for another address. Creating the account itself stays under PC-1 to PC-5.
- **PC-2 The provider-call record.** Two tables, owned by `@fixora/platform-payments`, hold the record.
  - One row per operation id: the operation, the provider, the request's fingerprint, the state, the attempt number, the lease, the failure code, the provider's reference, the provider's own time of its answer, and how and when the row was settled.
  - For a call that moves money, a second table holds the **amount asked** and the **amount answered**, as whole cents with a currency (ADR-0018).
  - Nothing else is stored: no message body, card or bank data, tax number, secret, web address or token.
- **PC-3 Write it down before sending.** Before calling, the payments package claims the operation id, and saves the claim before the call is made. A new id becomes a row "in flight", attempt 1, with a lease and the asked amount. An existing id is answered without sending anything:
  - the same request already answered: the stored outcome is returned (PC-8);
  - another request under the same id (the fingerprint differs): refused as a mistake by the caller;
  - still in flight within its lease: "in progress";
  - unclear, or in flight past its lease: goes to reconciliation (PC-5).

  Only a call that failed with `PROVIDER_UNAVAILABLE` may be claimed again, as the next attempt under the same id. `PROVIDER_UNAVAILABLE` means strictly "not sent, or the provider says it did not process the request". Anything less certain is `PROVIDER_OUTCOME_UNKNOWN`.
- **PC-4 Send with nothing open; save the answer separately; the business area acts afterwards.**
  - The payments package runs three steps itself, in this order, through one function: claim, send, complete. No caller can send inside the claim's transaction, and the function refuses to run inside any caller's transaction.
  - The answer is checked. An answer that cannot be read is `PROVIDER_INVALID_RESPONSE`. Any other error is treated as `PROVIDER_OUTCOME_UNKNOWN`, because the request may have gone out.
  - The completion is saved in a transaction of the payments package's own, whatever the business area later decides. It updates the row only if its state and attempt are still the claimed ones, so a repeated or late completion changes nothing. It is tried a few times in a row before the package gives up and leaves the row to its lease.
  - It stores the provider's reference, the amount answered and the provider's own time. Fixora's own time of saving is kept separately; the two clocks are never compared.
  - **The business area's part (closing the gap between saving the answer and acting on it).** Before calling, the calling area (Commerce) saves, in its own transaction, the fact that it is about to ask, under the same operation id. After the answer is saved, it applies the result in its own later transaction. If it crashes in between, Commerce's sweep `ReconcilePayments` finds the answered call with no Commerce step behind it, and applies or reconciles it from the record (PC-8). This is an acceptance item of FIX-COM-002 and FIX-COM-004.
  - **T1 is unchanged.** No business transaction writes the call record.

  **Amended 2026-12-01 (engineering, FIX-COM-002 P3-7, after its HIGH review; for the owner's acceptance with that change): a last check before the send, inside the claim.**

  `callPaymentProvider` takes an optional `beforeSend(tx)`. It closes a race between two advances of one ask. One advance could send while the other closed the ask as not sent, and the sent call's answer was then dropped.

  1. **When it runs.** Only on DISPATCH: a new send, or the next attempt after `PROVIDER_UNAVAILABLE` (PC-3). It runs inside the claim's transaction, after the claim's row is written and before that transaction commits. It never runs for a replay, a mismatch, a call in progress or a call that needs reconciliation.
  2. **What it may do.** It may only read and lock the calling domain's own rows. It makes no writes and no provider calls. The package hands it a narrowed handle that runs a single plain `SELECT` statement only (a row lock included) and is sealed once the hook returns; a write statement, `SELECT ... INTO`, `WITH` or a second statement is refused before it reaches the database. The handle cannot see what a function called inside a `SELECT` does, so reading and locking only stays a rule for callers: Commerce's `intentStillOpen` is the only caller, and a new caller needs this ADR's review.
  3. **A throw withholds the send.** The claim rolls back, so nothing is recorded and nothing is sent, and the error reaches the caller. The claim and the check therefore commit together. A domain that closes its ask under the same row lock either sees the claim, and leaves the ask open for the call's answer, or makes the check throw.
  4. **Lock order.** The payments call row is locked first (the claim's insert, or the re-claim's lock), then the domain row. A domain transaction may lock its row and read the call record, which takes no lock. Any future path that locks a domain row and then writes or locks the call row must not do so in the same transaction, or two such transactions could deadlock.
  5. **Why T1 still holds.** The claim's transaction still writes only this package's tables. The domain's row is read and locked, never written. No business transaction writes the call record, and no transaction is held open across the provider call.
- **PC-5 An unclear outcome is settled from the provider's own record, never by sending again.** Nothing automatic ever sends an unclear call again, or a call in flight past its lease (the caller crashed, or the call outlived its deadline).
  - **What may settle it.** Either of two things settles the call record: a status read bound to that operation (by the provider reference the record already holds, or else by the operation id), or a verified webhook joined to that call (PC-7). Whether the payment then moves on by itself is PC-5a.
  - **When a read settles it.** Only if it finds the operation's own subject declined, or succeeded with exactly the asked amount. A read that finds nothing is not proof that nothing happened. A pending operation, another subject, another reference or another amount leaves the call unclear.
  - **Without criterion 13,** a call whose answer was lost before the provider named its reference can be settled by neither a read nor a webhook: the record holds only Fixora's id, and the provider cannot be asked by it. Every such call goes to a person.
  - **A pending answer** (the provider accepted the request but will tell the final result later) keeps its row "pending". The final result arrives as a webhook joined by the reference the row holds, or as an observed provider fact (which a person confirms), and is applied without a person, because the answer was not lost. A read does not change a pending row.

    **Amendment 2026-12-24 (G-COM-002-10; approved by a part-owner on 2026-12-24): a person may ask about a payout the provider never reported on.** For this one case it replaces "A read does not change a pending row". Every condition must hold:
    1. The call is a payout, and its row is "pending" and holds the provider's reference. Commerce has applied no paid or failed result for it, and it is the payout's latest attempt. Either (a) its release request is still open and has been handed to a person, or (b) the payout is `RELEASED` and no paid or failed report has been applied.
    2. A named staff member asks, with a reason, two factors and a recent sign-in. They are never the payer and never a member of the company being paid. No job asks. They may ask again until a result is confirmed; the latest answer replaces the earlier one.
    3. The read is bound to the recorded reference and sends nothing that could move money.
    4. It counts only when the provider shows that payout as paid, or as failed or canceled (both "failed" here), with exactly the recorded reference and the asked amount, on the payee's account at the provider that the payout was sent to. For Stripe the reference names that account; the company's bank account is not held or compared. Anything else changes nothing and the payout stays with a person: still pending, not found, a failed or unclear read, a missing or different amount, another reference or account.
    5. The payout moves only after a staff member who meets condition 2 confirms what the latest read found. The asker and the confirmer may be the same person. A confirmed "paid" records the payout as released, if it was not yet, and then paid; a confirmed "failed" records it as failed. Nobody types a result.
    6. A webhook is still the ordinary flow, before or after the read. One that agrees is applied without a person, or recognised as already applied. One that disagrees with a read not yet confirmed blocks the confirmation, and a person reconciles the two (PC-9). One that arrives after the confirmation follows the ordinary payout rules. The record keeps this read apart from the read of a lost answer, so later webhooks do not need a person because of it.

    **Correction 2026-12-24 to condition 1 (review of pull request #736).** The text above is kept as approved. Its words "its row is "pending"" were too narrow for case (b), and shut out by accident a case the approval names: the provider says the payout was created, and never says whether it was paid. When that first report arrives before the call's own answer is saved, the row is already settled. So in case (b) the row need not be "pending": it is enough that the payout is `RELEASED`, its call holds the provider's reference, and no paid or failed result was applied, however the call was settled (its own answer, the created report, or a confirmed read of a lost answer). Case (a) still needs a "pending" row. Conditions 2 to 6 are unchanged and apply in full. A paid report that agrees with a read still waits for a person in two cases: an earlier failure was reported and not applied, or the call's answer was lost and then settled by a read or by the created report (PC-5a, option B).

    **Extension 2026-12-24 (G-COM-005-9; approved by the engineering lead, test money only): a stuck payout.** A person may also ask about a payout whose last release request ended without moving it, when the provider named a payout for that request. The read covers every payout the call or a report named. It counts as paid only when exactly one is paid with the asked amount and every other one failed, and as failed only when every one failed. The confirmation is refused when a report or a payout was added since the read. For this case that replaces the last two sentences on reports in condition 6 (a report that disagrees is what the person settles) and, for a failed payout, the asked amount in condition 4. Conditions 2, 3 and 5 apply in full. Whoever confirmed "failed" does not also send the payout again. The call's row is not changed.
    **Extension 2026-12-29 (G-COM-005-19, G-COM-005-9; the recommended option taken under the part-owner's standing instruction, test money only, looked at again before live keys): no named payout explains the request.** Nobody named one, or the request was sent more often than several payouts are named for it. The read then covers the provider's complete list of the account's payouts since the request. A payout belongs to the request when it is named for it or carries the operation id. The rules for "paid" and "failed" above hold for all of those, and a second person confirms. An incomplete list, a named payout that is missing, an unfailed payout of the same amount without an operation id, a payout named for the request that carries another operation id, a list without any payout of the request, or one read within five minutes of the last attempt settles nothing. **Finding nothing is still no proof** that the request never arrived.

    Holds, charges and refunds are not covered: a read never changes their pending rows. (For a refund whose request was closed, a charge, and a hold of another amount than asked, see the second, third and fourth amendment below.)

    **Second amendment 2026-12-24 (G-COM-005-13; recorded under the engineering lead's delegated authority; the recommended options, taken under the part-owner's standing instruction of 2026-12-24, not a separate answer; test money only, looked at again before live keys): a person may ask about a refund whose request was closed.** The case: the provider declined a refund, or answered in a way that closed its request, and paid it after all. Without this rule nothing can record that refund as paid. Every condition must hold:

    1. Commerce closed the request without a result, a call for it is recorded, its own answer is no longer expected, and the refund is not recorded as paid. An answer that comes after all is compared (condition 6).
    2. A staff member asks. The read is bound to the reference the call's row holds; without one, to the operation id on the company's account and the captured payment, both recorded by Commerce.
    3. Only that refund counts, and as paid only with exactly the asked amount and currency. Anything else, a read that failed included, is "nothing", and it replaces an earlier finding for the confirmation. The reference must not belong to another refund of the payment: one refund at the provider is recorded for one refund here.
    4. The finding is kept in a record of its own. The call's row keeps the first answer.
    5. One staff member confirms, and names the read they saw. A newer read refuses it. So does a report received since that read began that the refund was not paid, and any report, or answer of the call itself, that it was paid under another reference or for another amount, also when the alert about it was closed (nothing decides yet which of the two is right: register G-COM-005-20). They are never the payer, never a member of the company being paid, and never somebody who closed an alert about conflicting answers on this refund.
    6. The refund is then recorded as paid, once. The request keeps the resolution it was closed with. Later news about it, the call's own late answer included, is compared with the recorded refund, never applied. News that agrees opens nothing; news that disagrees reaches a person.
    7. While the latest read that found anything says paid, and the refund is not recorded, nothing more of that payment is refunded and the refund is not sent again. This is checked when staff ask and again just before the send. A read that finds nothing does not lift it; a read that shows the refund as not paid does. An open alert tells a person to confirm, and it cannot be closed without that.

    A change at the provider that Fixora neither read nor was told about cannot be seen. A hold and a raise of a hold are still not covered; for a charge see the third amendment, and for one case of a hold the fourth.

    **Amendment 2026-12-29 of conditions 3 and 5 (G-COM-005-17, G-COM-005-20; recorded under the engineering lead's delegated authority; the recommended option, taken under the part-owner's standing instruction, not a separate answer; test money only, looked at again before live keys): two people may record a refund that the provider shows otherwise.** This is a weaker rule than the two conditions above, so it needs a second person. It covers a refund paid with another amount than asked, and one paid exactly as asked although a report, or an answer of the call itself, said something else. Every condition must hold:

    - The read shows one refund of this request as paid, with its own reference and amount, and the same step read the provider's list of all refunds of the charge to its end.
    - One staff member asked for that read, and another one confirms exactly it. The database holds that they are two. Everything condition 5 says about who may not confirm holds for the second person.
    - No report received since the read began says something else, and no newer read exists.
    - What is recorded is the amount the provider shows. Nobody types one. With every other refund it may not be more than was charged.

    A reference that is recorded for another refund is still never confirmed as paid here. Two people may then say that this request took nothing of its own (amendment of 2026-12-29 at the end of PC-5).

    **Amendment 2026-12-29 of conditions 1 and 5 (G-COM-005-37; recorded under the engineering lead's delegated authority; the recommended option, taken under the part-owner's standing instruction, not a separate answer; test money only, looked at again before live keys): two people may take back a refund that failed after it was recorded as paid.** The provider may answer a refund as paid and report later that it failed. The call's row and its answer are not changed, and a report alone still moves nothing. Every condition must hold:

    - The refund is recorded as paid, and a report since then, or the last read, says that it failed.
    - The read is bound to the provider's own reference of exactly that recorded refund, and shows it as failed. Its amount does not matter, because the reference names it.
    - One staff member asked for that read, and another one confirms exactly it. The database holds that they are two, and that a recorded refund changes in no other way. Everything condition 5 says about who may not confirm holds for the second person.
    - No report received since the read began says that it was paid, and no newer read exists.

    From then on the request counts as one that took nothing. Only what was said about that very refund is set aside: a report, an answer of the call or the provider's list that tells of another refund still counts, and the item about it stays open for a person. A later report that it was paid opens an item, stops every other refund of the payment, and is recorded only by a new read and its confirmation, by somebody other than the person who took the record back.

    **Third amendment 2026-12-24 (G-COM-005-12; recorded under the engineering lead's delegated authority; the recommended options, taken under the part-owner's standing instruction of 2026-12-24, not a separate answer; test money only, looked at again before live keys): a person may ask about a charge that reads declined or unknown.** The cases: a charge the provider declined and made after all; one sent more than once and then declined; one refused for another reason than the card; and one whose answer was lost. A charge leaves no object of its own at the chosen provider, so a read by its operation id finds nothing. The hold does answer, because one hold can be charged only once. The seven conditions of the second amendment hold, with these differences:

    1. The payment still waits for its charge, a call for the request is recorded, and no answer to any request to charge this payment is still expected. Only the last request that was sent is asked about: a later one is sent only after the one before it had answered that it took nothing. Its request may be closed, or still open with an unknown outcome.
    2. The read is bound to the provider's reference of the hold, as Commerce recorded it.
    3. It counts as charged only with exactly the held amount and currency.
    4. Reports about, own answers to, and alerts about every request to charge this payment count, in both directions: for what refuses the confirmation, and for who may not confirm.
    5. An open request is closed as applied by the confirmation. A closed one keeps its resolution.
    6. While the hold shows as charged and the charge is not recorded, the card is not asked again.
    7. A hold shown as cancelled is kept as "not charged" and records nothing. What follows then was decided on 2026-12-28 for test money (register G-COM-005-14): a person confirms that read, and the payment ends without a charge.
    8. (Added 2026-12-25, the recommended option taken under the part-owner's standing instruction.) When the requests that were sent asked for different platform fees, the confirmation is refused. The read shows that the hold was charged, not which request did it, so the fee that was taken is not known (register G-COM-005-21). (Note of 2026-12-29, the same standing instruction, test money only: the read now also keeps the platform fee that the provider's record names on that charge. When a request that was sent for the charged amount asked for exactly that fee, the charge is split by its rule. A named fee that no such request asked for refuses the confirmation, also when every request was sent at the same rate. When the record names no fee, the confirmation is refused as before, only if the requests were sent at different rates. Note of 2026-12-30, the same: where one person's confirmation is refused so, a second person can record the charge with no fee and no payout.)

    **Fourth amendment 2026-12-25 (G-COM-005-15; recorded under the engineering lead's delegated authority; the recommended option, taken under the part-owner's standing instruction of 2026-12-24, not a separate answer; test money only, looked at again before live keys): a person may ask whether a hold of another amount than asked is gone.** The case: Fixora asked for a hold of one amount and the provider made another. Fixora never uses such a hold, so the payment waited for good and the homeowner could not enter a card. The conditions of the second amendment hold, with these differences:

    1. The payment still waits for its hold. What Fixora knows about the request, by the call's answer and by reports, is exactly one hold, with a reference, of another amount or currency than asked. Every answer of the call that was kept counts, also one that the request is still pending: the hold it names may yet be made. An answer Fixora cannot read, for example "pending" without a reference, is not kept and counts as a lost answer. Two different holds, or one of the asked amount, are not this case. The request may be closed, or still open because its own answer was lost.
    2. The read is bound to the provider's reference of that hold.
    3. Only one finding counts: the hold was cancelled. A hold that is still there, one that was charged, and a read that failed are all "nothing", and nothing can be confirmed on them.
    4. A report of the hold received since the read began refuses the confirmation.
    5. The confirmation ends the payment as one without a hold. No money is recorded, and no declined card is announced. An open request is closed with a person, never as applied. The homeowner may then enter a card again, which is a new operation under a new id.
    6. Fixora does not cancel the hold itself. A person does that at the provider, or the hold lapses.
    7. (Added after the independent review, 2026-12-25; the same standing instruction.) A report that this hold was charged, received before or after the read, refuses the confirmation, and it refuses a new card for the job for as long as it is on record. The payment gets an open item, and the last one cannot be closed. No read clears it: a charge of another amount is "nothing" to a read. (Note of 2026-12-25, G-COM-005-27, the same standing instruction: a report of a dispute that names this hold refuses both as well. It opens no item on the payment.)
    8. (Added with 7.) A read that is newer than the confirmed one, comes back after the payment ended, and does not show the hold gone is no proof. It keeps a new card away, and a person gets an open item in the transaction that keeps that read.

    (Note of 2026-12-28, FIX-COM-005 box 4; the part-owner's standing instruction, test money only.) A hold that Fixora did record, of an ended payment or kept after its job ended, and that was reported as charged, may be asked about the same way, on the request of the hold and bound to its reference. The read then also keeps that the hold still stands, or that it was charged and with which amount. None of it is an answer to the request, whose own finding stays "nothing". It needs a second person to confirm it: `docs/04-domains/07-commerce.md`, amendment of 2026-12-28, points 4, 4a and 4b. The read of a charge or a release keeps a charge of another amount in the same way (`CHARGED` with the amount shown); its own finding stays "nothing", because it is not what was asked.

    (Note of 2026-12-29, G-COM-005-16; the same standing instruction, test money only.) Point 3 stands for one person. When the read shows that such a hold was charged, for whatever amount, two people may record that charge: `docs/04-domains/07-commerce.md`, amendment of 2026-12-29. The request itself is still never recorded as applied.

    (Note of 2026-12-29, G-COM-005-15; the same standing instruction, test money only.) Points 1 and 2 stand for one hold. When two were named, or one without its name, the customer's whole list of holds since the request is read instead, and two people may end the payment when every hold of the request is gone and was never charged. It counts only under the conditions of the amendment of that day about a request that never arrived: after the time in which Fixora may send it, and with nothing told since the read. That a hold was told of does not refuse it, because that is what the question is about. The references of the request's holds in that list are kept with the read. What the provider tells later of a hold of the request opens an item and stops a new card until a person closed it, also after one person's confirmation. A request whose number had carried another one is never ended this way. While a second hold is reported that names neither Fixora's request nor a hold that Fixora knows, one person can no longer end the payment: `docs/04-domains/07-commerce.md`, amendment "every hold of a request is gone".

    A second hold in the customer's own list that names no request of Fixora has no way out: the payment waits (register G-COM-005-15). Point 7 does not reach a new card that was already held when the report came: charging it is not refused (register G-COM-005-24, also before live keys).

  - **Every unsettled call reaches a person** through a reconciliation item (OD-W6-25 option A, lead-adopted: every mismatch reaches a person).
  - **Starting again.** A person may start a NEW operation under a new id only once the provider can no longer act on the old one: after the provider's stated memory of Fixora's id has passed, or once its list of recent operations shows the old one absent (criteria 4 and 14). If the provider offers neither, no new operation is started until the provider confirms in writing that the old one cannot act. The person follows the staff procedure of OD-W6-08 (a named engineer's audited script, test money only). Starting again is never offered while Commerce has already recorded a step for that operation id: then the call did happen as far as Fixora's books go, and only the reconciliation of that step applies. Nobody sets a payment state by hand (invariant 6).
  - **Operations that move no money** (creating a customer reference, onboarding a payee, creating a payment entry) cannot be settled by a read. An unclear one goes to a person, who starts a new operation when the condition above holds.
  - **Amendment 2026-12-29 (G-COM-002-16; recorded under the engineering lead's delegated authority; the recommended option, taken under the part-owner's standing instruction, not a separate answer; test money only, looked at again before live keys): two people may end a hold, a raise, a charge or a refund that never arrived.** "A read that finds nothing is not proof" stays true for a lookup by an id. The provider's own complete list, or the hold the request was about, can prove it. It counts only when the read began after Fixora may no longer send the request and its last answer could no longer come, and nothing ever said that it arrived. **Two things do not count as saying so:** an earlier read whose answer nobody could read, because the clear read answers it; and a list of refunds that did not agree with Fixora's records, once a newer list agrees with them, because the difference may have been another refund. A closed item about such a list does not count either. Everything else does, whoever closed its item: a report, an answer to any attempt, a saved answer that nobody compared yet, and a read that showed something. One person asks; another confirms exactly that read. **Two refunds that did arrive are ended the same way,** because the provider's whole list shows that they gave nothing back themselves: one that was sent more than once and then declined, and one that the provider shows only under the reference Fixora recorded for another refund (register G-COM-005-13, point 6). For them a decline, and news under that other reference, do not count as saying that money moved. The call's row is not changed, no fact is made, and later news still reaches a person. What counts as proof for Stripe: ADR-0021, amendment of 2026-12-29.
  - **Note of 2026-12-30 (G-COM-002-16, G-COM-002-33; same authority and limits): a call that was answered with "pending".** A staff member may ask about a refund or a raise that the provider answered with "pending" and never reported on, and about a raise whose answer was lost. A refund is read by the provider's reference in that answer; an ended one that is not found by its operation id, by the reference that an earlier read of it showed as pending. For a raise the provider keeps no object of its own, so the hold is read: when it names this raise's operation id (`raisedBy`, a new optional part of the status answer) and keeps exactly the asked amount, the raise was made. The amount alone proves nothing (G-HO-013-H5-2). The time of that fact is Fixora's time of the read, because the provider gives none. The old amount proves nothing while the raise is pending; a hold that is gone and was never charged ends it, by two people. Every such fact needs a person (PC-5a option B), and a later report about it is only compared.
  - **Note of 2026-12-30 (G-COM-005-44; same authority and limits): a hold, a charge or a release that was answered with "pending".** A staff member may ask about it too. All of them are read by the provider's reference of the hold, and the owning domain goes by what was asked for. For a request to hold, the kept read names the status in a value of its own (`hold_shown`): `MADE` when the hold stands with exactly the asked amount, `CANCELED`, or `UNFINISHED` when it was never completed. `MADE` is never the finding `SUCCEEDED`, which for a hold means that it was charged. `UNFINISHED` counts as no hold only because the adapter never hands out what completes one; an adapter for which that is not so must not answer it. Every such fact needs a person (PC-5a option B), and a later report about it is only compared.
  - **Note of 2026-12-30 (G-COM-005-46; same authority and limits): a lost hold that is cancelled.** A read of a hold by its operation id may name that hold as gone (`holdGone`) when the provider shows it as cancelled with nothing received. It stays `found: false`: it settles no call record and is no decline, because whether anything was ever held cannot be read from it. It counts only for the way out by two people.
  - **The same amendment also covers a charge that was sent more than once and whose last answer was a decline (G-COM-005-12 d, 2026-12-29, same authority and limits).** Its last answer says nothing about an earlier try that nobody answered. The hold does: still standing and not charged, read under the same conditions, it answers for every try, because one hold can be charged only once.
  - **It also covers a first hold whose number had already carried another request for a hold, when nothing names a hold of it (G-COM-005-29, 2026-12-29, same authority and limits).** Such a request was never sent, but the other one was, perhaps for another customer. So the customer's list must show nothing, and a search of all of this company's own account at the provider for the number must be answered and find nothing. It says nothing about other accounts. That search alone is no proof. When a hold is named, that hold is read by its reference, and two people settle it.
- **PC-5a (decided 2026-11-25 by the owner: option B). May a call whose answer was lost be settled without a person?** This choice covers every way such a call can be settled: a bound status read, and a joined verified webhook.
  - **(A)** Either settles the call record, and the payment moves on by itself. Choosing A changes OD-W6-25, which says nothing is corrected automatically.
  - **(B)** Either settles the call record, but Commerce applies the resulting payment step only after a named staff member confirms it. That person must be a person, never a system job, and never the homeowner who pays. The confirming person is Fixora staff, never the payer and never a member of the company being paid.
  - **Recommendation: B** for the alpha. It keeps a person in the loop while volumes are small. A may be chosen later, once the provider's behaviour is confirmed in writing.
  - **Built until you choose: B,** for both the read and the webhook. Commerce refuses such a fact unless the confirming staff member is passed to the operation.
  - **Not a correction.** A webhook for a call whose answer was NOT lost (the ordinary "pending, then final" flow, or a duplicate of an answer already saved) applies without a person. A verified webhook that arrives while the call is still in progress, names Fixora's operation id and matches the asked amount (or declines) is also the ordinary flow; the call record is settled from it, and if the provider's own answer then disagrees, that is a conflict a person reconciles.
  - **Replays.** PC-5a also covers a later replay of a call that was settled this way (PC-8).
- **PC-6 Lease.** A claim holds a lease of 120 seconds, measured on the database's clock only, at the time of each statement.
  - **Why 120 seconds.** It is an engineering value, not a business one. It leaves a margin over the longest time the provider adapter will wait for an answer, and that wait must also cover the moment between saving the claim and starting the call. It is well below the reconciliation cadence (OD-W6-25), so an abandoned call reaches a person soon.
  - **Safety never depends on it.** An expired lease never causes anything to be sent again; it only sends the call to reconciliation (Constitution section 10.6).
  - The adapter's wait is checked to be shorter than the lease when the provider's adapter is added (Part 2). Changing the value is a reviewed change to this record.
- **PC-7 Provider facts, and the match to what Fixora asked.** A provider fact is an unchangeable value that only the payments package creates, from three sources:
  - a completed or settled call record;
  - a verified webhook: the provider's adapter checks its signature, the API marks it as verified, and duplicates are dropped by the provider's event id; each verified webhook is read once;
  - a status read.

  It is made only with provider connections registered by the application's start-up code, so an object that merely looks like a provider can never produce one.

  **The match.** A fact about something Fixora itself asked for (an authorization, a raise, a charge, a refund, a payout) must be matched to the call record of that ask before it may be applied, whatever its source. The payments package matches it by the operation id when the provider repeats it in the webhook. Otherwise it matches by the provider reference the record holds, but never for a raise or a charge, because a provider may reuse one reference for several of them. A matched fact carries the asked amount and the asked operation id. Commerce checks both against its own record of what it asked under that id.

  **A fact that cannot be matched yet is held, not applied.** Example: a webhook that arrives before the call's answer is saved, which is common. When the call's completion has been saved, the held fact is matched again. If it agrees with the answer, it is the same fact and is answered as already applied. Only a held fact still unmatched after the call is settled, or disagreeing with it, becomes a reconciliation item. Commerce keeps the held fact with its record of the webhook. Doing the holding inside the payments package would mean writing it either in Commerce's transaction (against T1) or after it, with a gap Commerce's record already covers. So Part 1 builds the match again (`rejoinPaymentFact`) and FIX-COM-004 builds the holding and its sweep. Expected noise: one held fact per webhook that arrives before its call's answer is saved, matched within one sweep.

  **If the settlement is lost.** The settlement of a lost answer by a webhook is written just after the webhook's own transaction is saved. It can be lost if Fixora stops in that moment or the writing fails. Nothing is lost for good: Commerce has kept the webhook's fact, and its sweep runs the same settlement again from that recorded fact, which changes nothing if it was already done.

  **A charge or a raise without Fixora's id.** Such a webhook is held, and if the provider never repeats Fixora's operation id it can never be matched (a reference alone is not enough for these two). It always becomes a reconciliation item.

  **Facts the provider starts on its own** (a dispute and its outcome) have no ask, and say so. A refund or reversal made directly on the provider's own dashboard matches no Fixora ask, so it is never recorded automatically; it always reaches a person.

  **Amounts.** A confirmed fact without the provider's amount is not a confirmed fact. From a call it is `PROVIDER_INVALID_RESPONSE`, and so unclear; from a webhook it is an unclear fact. Commerce's rules accept only such values. They check the subject against the step, the record Commerce made against the fact's origin, and the provider's amount against both the amount the step records and the asked amount. A fact they have already applied is answered as already applied (FIX-COM-003 D-27), but only after the asked amount and operation id have been checked.

  A source scan holds that nothing outside the payments package creates a fact. A test-only builder serves rule tests and is kept out of every application by lint and the architecture checks.

  **Amended 2026-12-01 (owner, founder round 34): a stored webhook is the same source.** A fact may be rebuilt from Commerce's stored record of a webhook that was verified and recorded once. This counts as the same source as that webhook, not a fourth source. Only the payments package rebuilds it (`restoreRecordedWebhookFact`), and only under four conditions:

  1. **The receipt must exist.** It first checks the platform webhook receipt for `(provider, provider event id)`. With no receipt, nothing is rebuilt.
  2. **The match is never copied.** It runs the match against the call record again and recomputes whether a person must confirm. It never copies the stored match or the stored needs-a-person flag.
  3. **The origin stays the webhook.** The fact keeps origin `PROVIDER_EVENT` with the original event id, so Commerce's binding of a fact to its evidence is unchanged.
  4. **There is one caller.** It has exactly one production caller, the Commerce sweep, and a source-scan test holds that.

  A rebuilt fact is applied exactly like one that arrived live: through the same operations, under PC-5a option B and PC-9. Raised by the FIX-COM-004 Part 2 plan (P2-Q1); it is the precondition of FIX-COM-004 Part 3.
- **PC-8 Repeats are answered from the record.** Claiming an operation id whose row is answered (succeeded, declined, pending, or rejected) returns the recorded outcome; for a money call, the fact rebuilt from the row. A business area repeating its own step after a crash therefore applies the same fact, and its rules answer it as already applied. A row settled by a read or a webhook replays a fact that still needs a person's confirmation (PC-5a). Values the record does not keep (a payment page's address, a short-lived token) are not replayed; a caller that needs them starts a new operation.
- **PC-9 Webhooks and answers must agree (a requirement on the provider adapter).** The adapter of the chosen provider must report a webhook about an object Fixora created with the same provider reference and amount as the answer to Fixora's call. Then a fact delivered both ways is recognised as one. This is OD-W6-17 criterion 12, confirmed in writing when the provider is chosen. **Fallback:** if the call's answer arrives after a webhook already settled the record, the answer is compared with the record, and any difference in result, reference or amount is reported as a conflict that reaches a person. Nothing picks one of the two. The provider's own time of a webhook is the webhook's, kept by Commerce in its webhook record (`provider_events.occurred_at`).

  **Clarification 2026-12-24 (adopted by the lead; FIX-COM-002 Part 14).** An answer of "pending" is not a result. It does not differ in result from a settled record, so by itself it is no conflict. It is a conflict when it names another reference, or when both carry an amount and the amounts differ.

  **Clarification 2026-12-24 (adopted by the lead; G-COM-002-14).** When the call's own answer says the same as the webhook that settled the record early, the record says it was settled by its answer. "The same" is the comparison above: the same result, reference and amount. The result, the reference and the provider's time on the record do not change. The table (PC-2) allows a webhook's id only on a record a webhook settled, so that id is cleared from the record. Nothing is lost: Commerce keeps the webhook's id and time with its own copy (`provider_events`), which cannot be changed or deleted. An answer that differs, is pending or is unknown changes nothing here. The owning domain can now ask whether a call answered for itself, before it sends another request of the same kind.

  **Clarification 2026-12-24 (adopted by the lead; G-COM-002-13).** The fallback above says that a conflict reaches a person. Until now a stop or a database error after the answer was saved could lose it. So the provider's own answer to a money call is also kept in a table of its own, in the transaction that completes the call (PC-4), with the word whether it contradicts the record. The call record itself does not change: what settled it stands. The owning domain marks an answer as compared in the same transaction in which it deals with it, once. Its sweep compares every answer without a mark. This is the one write of this protocol made in the owning domain's transaction: the mark says what that transaction did, so the two must commit together. It asks the provider nothing, moves no money and changes no result.

  **Clarification 2026-12-25 (G-COM-002-28; recommended option taken under the part-owner's standing instruction).** The same now holds for the two calls that create a customer record or a company's account. They move no money, so only a second, different reference is kept: one that a late answer named, or one that a person confirmed while the call was answered with another. Every attempt counts, because each may have made a record of its own. While such a reference is kept, no confirmation or repeat by a person stores either one; the caller whose own answer settled the record may still store that answer. A person who confirms a record they saw after the call was answered makes Fixora read the provider's list again. A refusal names no reference, so for these two calls it is no conflict.
- **PC-10 How long the record is kept.** The call record is a financial record. It is kept, and nothing deletes it, until the retention periods of OD-W6-14 (counsel with an accountant) are decided. Its retention entries are registered as waiting on that decision.
- **PC-11 The payments queue.** Background work that calls the provider (a retry after `PROVIDER_UNAVAILABLE`, a reconciliation read, the `ReconcilePayments` sweep) runs on the separate `payments` queue, so a slow provider never delays other work. This work arrives with FIX-COM-002 and FIX-COM-004.
  - **Amendment 2026-12-30 (FIX-COM-005 box 4; recorded under the engineering lead's delegated authority; the recommended option, taken under the part-owner's standing instruction, not a separate answer; test money only, looked at again before live keys): the queue also reads each company's whole list of payouts, once a day.** It looks for a payout that the provider made and never reported. This read settles no call, changes no payout and mints no fact (PC-5 and PC-5a stay as they are). Its only effect is an alert for a person, and that a payout it found counts like a report that names a request only in the payout's own data. A list that was not read to its end proves nothing.
- **PC-12 Scope.** This record governs calls to the payment and payout provider only. A later decision record may adopt the same protocol for other outside services (messages, AI, maps). Until then this record says nothing about them.

## Amendment, 2026-12-24 (parts A and B accepted for test money; A built, B built in parts): repeating a call the provider did not act on, or whose outcome is unclear

**State.** **A: accepted 2026-12-24 by a part-owner for test money, option 1 (a second person); built (`docs/implementation/G-COM-005-9-repeat-plan.md`). B: accepted 2026-12-24 for test money, option 1; built for a homeowner's customer record and for a company's account, where it works with the scripted provider only, because the Stripe adapter still withholds the onboarding call (`docs/implementation/G-COM-002-9-plan.md`).** For a contractor company's account a part-owner answered B on a question card. For a homeowner's customer record, which that card did not name, the engineering lead took the same option under the part-owner's standing instruction. Until each part is built, PC-3 and PC-5 stand as written. Test money only: both parts are looked at again before real money, and nothing that blocks live keys is lifted. The matching text for Stripe is in ADR-0021 (SC-4, SC-7).

**The shared idea.** A call goes out under a Fixora operation id, and Stripe remembers that id for at least 24 hours. Within that time, Stripe documents that the same request under the same id does not make a second object or payout. After it, the same request may be treated as new. So a person may repeat a call only under the same id, only with the same content, and only inside a window that ends before those 24 hours do.

**The window (A and B).** It is counted from the **first** claim of the operation id, which is earlier than anything Stripe has seen. A repeat does not restart it. It is checked **inside the claim, by the database's clock**, not when staff press the button, so a delayed or replayed step cannot send late. It ends **one hour before** the 24 hours do; that margin is an engineering value and far exceeds the longest time one request can take. **Since 2026-12-28 the same window holds for a raise, a charge and a refund** that the provider did not take and a person sends again (register G-COM-005-25; test money).

### What Stripe documents

Read on 2026-12-24 in Stripe's public documentation (API v1, which the adapter uses).

| # | Stripe says | Where |
| --- | --- | --- |
| S1 | A repeat with the same key returns the saved status and body of the first request, including a `500` | [Idempotent requests](https://docs.stripe.com/api/idempotent_requests) |
| S2 | A key is removed once it is at least 24 hours old; after that the same key is a new request | Same page |
| S3 | The same key with other parameters is an error | Same page |
| S4 | A request that fails validation, or conflicts with one still running, is not saved, because nothing was executed | Same page |
| S5 | Rate limiting, invalid parameters and an invalid API key happen before execution and are not saved | [Advanced error handling](https://docs.stripe.com/error-low-level) |
| S6 | When a create request gets no response, repeating it with the same key and parameters within the first 24 hours does not create a second object. After that: stop and reconcile | Same page |
| S7 | After an incident Stripe may finish failed operations and send events for objects it creates then. The saved `500` does not change, and not every operation is resolved | Same page, "Server errors" |
| S8 | A `429` means too many requests, or a lock that could not be taken; Stripe does not process the lock case | [Rate limits](https://docs.stripe.com/rate-limits) |
| S9 | Customers and connected accounts can be listed by creation time. Neither list has a metadata filter | [List customers](https://docs.stripe.com/api/customers/list), [List accounts](https://docs.stripe.com/api/accounts/list) |
| S10 | Search can lag behind a write. The list calls do not have that delay | [Search](https://docs.stripe.com/search), "Data freshness" |
| S11 | Events can be listed for up to 30 days; a connected account's events must be asked for as that account | [List events](https://docs.stripe.com/api/events/list) |

**A list that shows nothing is still not proof** (PC-5 unchanged): the first request may still be running, or Stripe may create the object later (S7).

### A. A payout the provider did not take (adds to PC-3; register G-COM-005-9)

**Today.** Staff release a payout. Stripe answers "busy" (`429`), or the connection fails before the request is written. The release request is closed with a `PROVIDER_NOT_APPLIED` item, the payout stays `RELEASE_PENDING`, and no command moves it. PC-3 already lets the payments package claim such a call again under the same id; no rule says who may ask for it, or until when.

**What a part-owner has decided** (2026-12-24, `docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`): staff may send it again once Stripe confirms that the first payout never went out; otherwise it stays blocked. The rule below goes further.

**Decided later the same day** (same record, "sending a stuck payout again within 24 hours"): yes, inside 24 hours and with a second person, without waiting for Stripe's confirmation. That replaces the earlier answer for this case only; after the window the earlier answer still holds. An unclear outcome is not covered (condition 1).

**Rule.** Every condition must hold:

1. The call is a payout. Its latest recorded result is `PROVIDER_UNAVAILABLE`: the provider answered `429`, the connection failed before the request was written, or Fixora cancelled the call before sending it. No attempt of this call ever had an unclear outcome.
2. **No provider report of any kind is recorded for that operation id or that payout.** A report means Stripe may know the payout after all: the repeat is refused and a person looks. The conflict hold of pull request #762 does not cover this alone, because a report about a closed request is only kept and opens no conflict item. **What this condition cannot see:** a report that carries neither Fixora's id nor a Stripe reference that Fixora knows. Nothing links it to the payout, so there only the same id protects.
3. A named staff member asks, with a reason, two factors and a recent sign-in. They are never the payer and never a member of the company being paid. No job asks. **They are never the person who released the payout (decided 2026-12-24).** The server refuses it, and the database does too. (Added 2026-12-29, G-COM-005-23, the recommended option under the part-owner's standing instruction: nor may they have judged anything about the payout. If the person who released it did, the repeat must be asked for after that; a later judgement of the releaser stops the send.)
4. The repeat uses **the same operation id, amount and payee account**. Fixora rebuilds them from its record; nobody types them.
5. It is sent inside the window above.
6. Every release check runs again. An unanswered check means that nothing is sent. The repeat does not wait and go out later by itself: a person asks again.

**Which check runs where**

| When | Checks |
| --- | --- |
| Just before the claim, in Fixora's other areas | The whole release rule, with the open claims (pull request #749) and the risk hold read from Trust & Risk |
| Inside the claim, on the payments and Commerce records only | The window; conditions 1 and 2; the item still open; no open `PROVIDER_ANSWER_CONFLICT` item (pull request #762); the two-person rule for disputes (pull request #744), for **both** the person who released and the person who repeats |

Something that changes in Trust & Risk between the two is not seen. An ordinary release has the same small gap today.

**How the answer reaches the payout.** The closed release request is **not** reopened: the database lets its result be written only once. A repeat gets a record of its own, which names the same operation id, the person and the reason. It needs a migration.

- **The item.** The `PROVIDER_NOT_APPLIED` item stays open while the payout is stuck: pull request #778 refuses to close it and opens a new one where it was closed before. So the item is found by its request, never by the link stored on that request.
- **Stripe takes the payout:** the answer is applied through the repeat's record exactly like a release, and the item is closed under the person who repeated.
- **Not taken again:** the item stays open, and a person may repeat again inside the same window.
- **The repeat is refused, or declined without a payout** (`400`, `401`, `403`, `404`; also `400` `balance_insufficient`, which the adapter answers as declined with no payout reference): the answer is about this attempt only and says nothing about the first one, which Stripe may have received after all. **The payout stays `RELEASE_PENDING`; it never becomes `FAILED` from this answer.** The build must add that rule, because Commerce today moves a declined release to `FAILED`. The item stays open, this rule repeats nothing more, and question C does not apply. The payout stays blocked until Stripe confirms that no attempt went out.
  - **Note of 2026-12-25 (G-COM-005-19), an exception: decided by a part-owner on 2026-12-25 (option A), for test money only; looked at again before real money. Record: `docs/01-business/founder-decisions/owner-decision-2026-12-25-three-answers.md`.** When Stripe then reports that payout as failed, answered every attempt, and never reported a payout of the request as paid, staff may retry it under a new id. If that retry is refused or withheld, they may start the payout again (question C). A request that Stripe never answered is not covered: "start again" refuses it (G-COM-005-26). The exact conditions are in the register, G-COM-005-19. Without such a failure the text above stands.
- **Unclear:** PC-5 applies from then on. One `PROVIDER_OUTCOME_UNKNOWN` item takes over, the `PROVIDER_NOT_APPLIED` item is closed as replaced by it, and this rule never repeats the payout again.
- **A report that arrives while the repeat is open** goes to the repeat's record, not to the closed request, and follows the ordinary rules for an open release. A report kept before it blocks the repeat (condition 2) and stays with a person. The claim also locks the original release request, as a report does, so a report arriving at that moment is either seen by condition 2 or waits for the claim.
- **The process stops after the repeat is recorded and before the send:** nothing goes out later by itself. The sweep gives a person an item, and a person asks again inside the window.

After the window, or after an unclear or refused repeat, no repeat is possible and the payout stays blocked with its item open. What the part-owner already decided still applies then: staff may send it again once Stripe confirms that the first payout never went out. That is not built either.

**Order of work.** A is not built before #749 and #762 are both on `main` (they are, since 2026-12-24), and it is not merged before #787, which makes "not sent" and "refused" stricter in the adapter.

**What can go wrong, and what stops a second payout**

| What goes wrong | What stops it |
| --- | --- |
| Fixora misread the failure, and Stripe did get the first request | The same id inside the window: Stripe answers with the first payout (S1, S6). **This is the only guard until a report arrives** |
| Stripe has already reported on that payout | Condition 2, checked inside the claim |
| Two people repeat at once | One claim per operation id under its row lock (PC-3); the second is told "in progress" |
| The repeat goes out after Stripe forgot the id | The window, checked inside the claim |
| Amount or payee account changed in between | Condition 4 and the fingerprint (PC-3); Stripe also refuses other parameters (S3) |
| A claim, dispute or refund appears in between | Condition 6 and the table above |
| Someone uses "failed payout, try again", which takes a **new** id | It stays refused for a payout that is `RELEASE_PENDING`. After a declined repeat this is the only thing that keeps it refused, so that answer must not move the payout to `FAILED` |

**If both guards failed, the contractor would be paid twice.** That needs Fixora to misread the failure and Stripe not to honour the id.

**A limit of the adapter, to fix in the build.** It decides "not sent" from the error code alone. Two of those codes (`EHOSTUNREACH`, `ENETUNREACH`) can in rare cases come from a connection already in use. They may count only when the failing step was the connect itself; otherwise they are unclear. **Pull request #787 fixes this,** and it also accepts a refusal or a `429` only when the answer is Stripe's own (its request id and error type). SC-8's word "provably" is too strong for them until then.

**What A does not cover.** Each of these has its own rule (C, D and E, settled for test money on 2026-12-24) in `docs/execution/wave-6/founder-decisions-needed.md`, G-COM-005-9. None is built, so each stays blocked with a person until then:

- **The provider refused the request** (`400`, `401`, `403`, `404`). The cause must be fixed first, and the corrected request may differ, so the same id may not fit. C covers this only when the refused request had exactly one attempt; a refused repeat follows the ending above.
- **A payout Fixora withheld at the last check**, for example because a dispute report arrived. No request was made, which only a missing provider-call record proves; the question is whether the payout may go at all, not whether it is safe to repeat.
- **A payout never created**, because Stripe's fee could not be read, the numbers differed, or the payment was disputed early (G-COM-005-9, item 2).

### B. A customer record or a company's account whose answer was lost (changes PC-3 and PC-5; register G-COM-002-9 and G-COM-002-11)

**Today.** Fixora asks Stripe to create a homeowner's customer record on the contractor's account, or a contractor company's account, and the answer is lost. PC-5 says no read can settle it. A person gets an item, and the homeowner cannot enter a card for that company, or the company cannot be onboarded, until someone starts again by script.

**What was decided** (2026-12-24, `docs/01-business/founder-decisions/owner-decision-2026-12-24-payment-testing-rules.md`, the two last additions): yes, for a contractor company's account on a question card, and for a homeowner's customer record under the standing instruction. The card said that no money moves and that there is a small risk of two accounts.

**What B changes.** Today an unclear call is never sent again, and PC-3 lets only a call that was not taken be claimed again. B makes one exception to both, for two calls that move no money.

**Rule.** Only for `createCustomerReference` and `onboardPayee`, and only while the item is `PROVIDER_OUTCOME_UNKNOWN`. A conflict or a mismatch is not covered. The person who acts is named, gives a reason, has two factors and a recent sign-in, and is never the payer of that payment or a member of the company concerned.

1. **Look first.** Fixora lists the objects created since the first claim and looks for its own operation id on them (`metadata.fixora_operation_id`). If **exactly one** carries it, on the right account, a person confirms it and Fixora records that reference. Nobody types a reference. More than one, or one on another account, changes nothing. **Looking is allowed at any time, also after the window.**
2. **Repeat.** If none is found, a person may repeat the same call under the same id, inside the window. Stripe then returns the object the first request made, or makes the one object now (S1, S6). The original request is still open here, so its answer is applied and the item closed in the ordinary way. If the repeat is unclear too, a person may look or repeat again inside the same window.
3. **After the window** nothing is repeated. If looking still finds nothing, it stays blocked until Stripe confirms in writing that the first request did nothing and can no longer act. Then a person starts again under a new id. For these two calls this is stricter than PC-5 and SC-4, which also accept Stripe's 30-day event list; that list keeps its meaning for every other call.
4. **A recorded reference is never replaced** by this rule, and one that is recorded for another call is never confirmed (added in review, 2026-12-24): the mark on Stripe's record can be edited by whoever holds the account.
5. **A repeat that is "not taken" or refused leaves the call unclear** (added with the build, 2026-12-24). It says nothing about the first request. Recorded as "not taken", the ordinary path of PC-3 could send it again after the window.
6. **A first request that turns out "not taken"** (note of 2026-12-25; engineering's choice after review, test money only). The answer can say so after a person got the item. Nothing was made, so a new request under a new id is allowed, but only once the window is over. Inside it the item cannot be closed, and the way on is to repeat under the same id: if the answer "not taken" were ever wrong, Stripe would still return the first object. A request that Stripe refused is never sent again, so its item may be closed at once.
7. **A repeat sends nothing** when Commerce already holds a record or an account for that homeowner or company (same note). It could only make a second one.

**What can go wrong, and what stops a second object**

| What goes wrong | What stops it |
| --- | --- |
| The first request did create the object, and Fixora does not see it | Step 2 uses the same id, so Stripe returns that object (S1). **This is the main guard** |
| Stripe saved a `500` for the first request | The repeat returns the same `500` (S1): safe, but not solved. Stripe may still create the object later (S7), so looking again can find it; otherwise step 3 |
| The first request is still running | Stripe answers `409` (S4), which Fixora keeps as unclear |
| Fixora's onboarding settings changed in between | The fingerprint or Stripe refuses other parameters (S3) |
| The contractor, who can edit objects on their own account, writes Fixora's id on another customer | Two matches change nothing. A single false match needs a person's confirmation, and could only point to a record on that same contractor's account |
| Two people act at once | One row lock per request; the second sees it resolved |

**The payout checks and B.** No money moves here, so the two-person rule and the claims check do not apply to B itself. They run in full at the release of any later payout. The conflict hold has its equal: an open `PROVIDER_ANSWER_CONFLICT` item refuses both step 1 and step 2.

### Still to prove in the sandbox

None of this has been run against Stripe. Before the build is switched on in any environment:

1. A payout, a customer and an account, each sent twice under one key: one object, the same id back, and Stripe's header `Idempotent-Replayed: true` on the second answer.
2. The same for calls made on a connected account, and that a key is kept apart per account.
3. A repeat after a `429` is executed and does not carry that header. A `429` is hard to cause on purpose: the check sends a short burst of parallel requests in the sandbox, whose limits are lower. If no `429` comes, the check counts as **not proven**, and the rule rests on S5.
4. A new customer and a new account appear in their lists at once, with their metadata.
5. The same key with another amount or other settings is refused.
6. Whether a `400` `balance_insufficient` is saved under the key, or a repeat after it is executed again.

The 24 hours are not tested; the rule relies on Stripe's documentation for them (S2, S6).

### Boxes that wait for A or B

- **FIX-COM-002: none.** No acceptance box names a repeat. The box on `MISMATCH`, `IN_PROGRESS` and `RECONCILE` asks for a stable code and an item, which pull request #769 builds without this proposal. The stranded payout of A is still a known defect that the completing pull request must state.
- **FIX-COM-005: one.** "Each exception kind is resolved by the fallback through commands only" cannot be ticked. A payout's `PROVIDER_NOT_APPLIED` item stays open while the payout is stuck (#778), and the payout stays stuck until A is built; an unclear customer-record or onboarding item stays open until B is. The refused, withheld and never-created payouts need their own builds too (C, D and E of G-COM-005-9), so A and B alone do not complete that box.

### Questions for the owner

**A. A contractor's payout did not go through. Answered 2026-12-24: option 1.** The card used other words; they are in the decision record. The text below is the proposal as it was written. Staff press Pay to send a contractor $400. Stripe is too busy, or Fixora cannot reach it, so as far as Fixora can tell nothing was sent. When may staff send that $400 again?

1. **Within 24 hours, and a second staff member must press it (recommended).** Quick, and two people have looked. Fixora sends the same payment code, and Stripe says it pays each code only once.
2. **Within 24 hours, and the same staff member may do it.** Quicker, but one person can then send it twice alone.
3. **Only after Stripe confirms that the first one never went out.** This is what was already decided on 2026-12-24. Safest, but the contractor waits for Stripe's support.

**The risk of 1 and 2:** if Fixora is wrong that nothing was sent, **and** Stripe does not recognise the code, the contractor is paid twice. We have not tested this with Stripe yet; we would before switching it on. After 24 hours, or if the second try is unclear too, only option 3 is left.

**B. A contractor's or homeowner's setup got lost. Settled 2026-12-24: option 1.** The card used other words and named only a contractor's account; both are in the decision record. The text below is the proposal as it was written. Fixora asks Stripe to set up a new contractor, and the connection drops before Stripe answers. We don't know if the account was made. What may staff do?

1. **Let Fixora look for it, or ask again with the same code within 24 hours (recommended).** A staff member confirms what Fixora found. The same goes for a homeowner's record at Stripe. No money moves.
2. **Only wait for Stripe to confirm in writing.** Until then that contractor cannot be set up, or that homeowner cannot enter a card for that contractor.

**The risk of 1:** today Fixora never asks again when it is unsure, and this would be the one exception. It relies on Stripe recognising the code; if it did not, there could be two accounts. A staff member could also confirm the wrong record. Some cases still stay stuck until Stripe confirms.

## What this record does not decide

| Question | Where it is decided |
| --- | --- |
| The provider; whether it honours an idempotency key (criterion 4); whether its webhooks and answers agree (12); whether it can look an operation up by Fixora's id (13); whether it states key memory or lists recent operations (14) | OD-W6-17 and its provider decision record |
| Whether a call whose answer was lost settles without a person | PC-5a, the owner |
| How long the call record is kept | OD-W6-14 (counsel with an accountant) |
| What a person does with an unsettled call, and who may | OD-W6-08 and OD-W6-25 |
| Whether a charge may differ from the hold; refund and payout rules | OD-COM-001-01, OD-W6-06, OD-W6-07 |

## Consequences

- **FIX-COM-006 Part 1 builds** PC-1 to PC-8 and PC-10 in `@fixora/platform-payments`:
  - the provider connections with an operation id on every input that changes something;
  - one database change for the record;
  - the single claim-send-complete function, with its retries and conflict check;
  - settling by a bound read, and by a matched webhook after the webhook's own transaction has been saved;
  - matching facts again;
  - registered connections, provider facts, and reading verified webhooks once;
  - the scripted fake.

  Commerce's rules accept only matched facts tied to their own operation id, and refuse a fact that settled a lost answer without a named staff member. The webhook address exists but is switched on only with a provider, so Part 1 switches none on.
- **FIX-COM-006 Part 2 builds** what needs the chosen provider: the use of its idempotency key (PC-1), the check of the adapter's wait against the lease (PC-6), criteria 12 to 14 confirmed in the provider's decision record, the adapter, its webhook checker and the switching-on of the webhook address.
- **FIX-COM-002** saves its intent under the operation id before calling. It calls only through the single function, outside its own transactions, and applies the fact in its own later transaction. It passes the operation id it asked under, and a confirming staff member where PC-5a requires one. It opens a reconciliation item for every unclear, held-too-long or conflicting result.
- **FIX-COM-004** records webhook facts and their provider times, keeps held facts and matches them again, and runs `ReconcilePayments` on the payments queue.

## Verification

- Tests of `@fixora/platform-payments` (unit and against a real database):
  - each claim outcome, including two claims racing on two connections;
  - each answer and each of the four failure codes;
  - a repeated completion, its in-process retries, and a late answer that conflicts with a webhook that settled the call first;
  - an own answer kept with the completion and marked once (G-COM-002-13);
  - the lease lapsing into reconciliation;
  - settling by a bound read (nothing found, pending, another subject or amount, and a match);
  - the amendment of 2026-12-24 (built with G-COM-002-10): a person's read of a payout never reported on, before and after `payout.created`, and released with its call already settled (the correction to condition 1); a webhook before, during and after the read; an old read never confirmed over a newer webhook; and a paid report that arrives before the created one;
  - matching webhooks and reads, held facts matched again after the answer is saved, and a raise or charge never matched by a reference alone;
  - a matched webhook settling a lost answer only after its own transaction is saved;
  - stored amounts and provider times, and a replay returning the same fact;
  - the function refusing to run inside a caller's transaction;
  - the fake scripting every outcome of every method;
  - an object shaped like a provider producing nothing;
  - a verified webhook read only once.
- The API: eight webhook deliveries at once complete with only two database connections available.
- Commerce: an unmatched fact; a fact that settled a lost answer without an operator, with a job, or with the payer; another operation's ask; a record naming another origin; a raise offered as a first hold; and an asked-amount mismatch hidden behind an already-applied answer are each refused. The same charge, delivered as an answer and as a webhook, is applied once and then answered as already applied.
- Source scans and architecture rules:
  - nothing outside the payments package creates a fact;
  - only start-up code registers provider connections;
  - only Commerce application code or start-up code calls them;
  - the protocol steps are not exported;
  - the API's request handling is the one place that verifies webhooks;
  - no shipped Commerce module imports test-only code.
