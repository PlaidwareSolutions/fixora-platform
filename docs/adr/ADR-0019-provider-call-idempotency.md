# ADR-0019: Payment-provider calls are written down before they are sent, and never repeated blind

**Status:** Proposed (drafted 2026-11-25 by engineering for OD-W6-24 of the Wave 6 planning package, inside FIX-COM-006 Part 1, and revised the same day after its independent review; only the owner accepts an ADR)
**Date:** 2026-11-25
**Deciders:** Owner (acceptance, and the choice in PC-5a); engineering drafted the options and recommends the decision below

Rules are cited as PC-n so they do not collide with the M rules of ADR-0018, the R, S and T rules of ADR-0011 and ADR-0012 or the PE rules of ADR-0010.

> **Question for the owner.** The requirement (FIX-COM-006) says this record is accepted before Part 1 is planned for build. Part 1 was built to this proposed text instead, because it could not be built correctly without it. Accepting this record also accepts that order. Nothing from Part 1 merges until you have decided. One choice inside the record is yours alone: PC-5a (whether a provider read may settle a payment by itself). Until you choose, the build takes option B: a person confirms.

## Decision in one paragraph

When Fixora asks a payment provider to move money (hold a card, raise the hold, charge, refund, pay a contractor company), the network can fail after the provider has already acted. Fixora therefore writes down what it is about to ask, under a Fixora operation id, before it asks. It sends that id with the request so the provider can recognise a repeat. It writes down the provider's answer, the amount and the provider's own time afterwards. When the answer is lost or unclear, it never asks again blindly. It first reads the provider's own record of that operation, and a person decides when that read does not settle it. Any later news about the same payment (a webhook, a status read) is matched back to what Fixora asked for before Fixora acts on it. Fixora's rules then check the provider's amount against the amount written down, not against a figure the caller supplies again.

## Context

- Commerce invariant 2 ("Every externally mutating operation is idempotent") and section 17 ("Financial ambiguity fails closed ... Never infer success from timeout") need a protocol for effects outside the database. `runIdempotent`, `consumeOnce` and `receiveOnce` (`@fixora/platform-idempotency`) cover effects inside one transaction only. FIX-EVT-004 decision D4 recorded that an external effect "needs a claim-then-complete protocol with a lease" and deferred it to the first requirement with such an effect (outline G-3).
- `@fixora/platform-adapters` (FIX-PLAT-008) already defines the four provider failure codes. `PROVIDER_UNAVAILABLE` and `PROVIDER_REJECTED` mean the provider did not act; `PROVIDER_OUTCOME_UNKNOWN` and `PROVIDER_INVALID_RESPONSE` mean it may have acted, "never success and never retried blindly".
- FIX-COM-003 (plan D-5, D-23, D-26, D-27) built the rules that accept provider facts and handed four items to this record: facts built only by the port, the amount asked persisted with the call, the provider's own time of a direct answer stored, and a fact delivered twice (the answer, then the webhook) treated as one.
- No provider is chosen (OD-W6-17). Several behaviours this record relies on are therefore written as selection criteria to confirm in writing with the provider, each with the fallback that applies if a provider does not offer it.

## Decision drivers

1. No second charge, refund or payout from any retry, crash or timeout.
2. No database transaction held open across a network call.
3. An unclear outcome is visible, kept, and reaches a person. Nothing assumes success or failure from silence.
4. The record holds only what reconciliation needs: identifiers, states, codes, amounts and times. It never holds a card number, credential, secret or message body.
5. The provider stays replaceable: nothing here depends on one vendor.

## Options considered

| Option | Why not chosen, or why chosen |
| --- | --- |
| A. Write the call down, send it with no transaction open, write the answer down; settle an unclear outcome by a provider read, never by a retry (chosen) | Meets every driver; costs two small tables and two short transactions per call |
| B. Call the provider inside the domain's transaction | Holds a database connection across the network; if the commit fails after the provider acted, no record exists at all |
| C. Retry on timeout with the same idempotency key | Safe only if the provider honours keys for every operation and for longer than Fixora retries; not confirmed (OD-W6-17), so it fails driver 1 until then |
| D. A queue of provider commands | Moves the same problem into a worker, which still needs A's record; can be added on top of A later (PC-11) |

## Decision

- **PC-1 Operation id.** Every call that can change something at the provider carries a Fixora operation id. It is a UUID that the calling domain chooses once for each intended effect: one hold, one raise, one charge, one refund, one payout, one customer reference, one payee onboarding, one payment entry. An adapter sends it as the request's idempotency key where the provider offers one. Whether the provider honours such a key, for how long, and on which operations, is OD-W6-17 criterion 4. Status reads carry no operation id.
- **PC-2 The provider-call record.** Two platform tables owned by `@fixora/platform-payments` hold the record.
  - One row per operation id: the operation, the provider label, a fingerprint of the request, the state, the attempt number, the lease, the failure code, the provider's reference and the provider's own time of its answer.
  - For a call that moves money, the **amount asked** and the **amount answered**, as ADR-0018 M-4 columns in a child table.
  - Nothing else is stored: no message body, card or bank data, tax identifier, secret, web address or token.
- **PC-3 Write it down before sending.** Before calling, the payments package claims the operation id in a transaction that commits before the call. A new id becomes a row `IN_FLIGHT`, attempt 1, with a lease (PC-6) and the asked amount. An existing id is answered without sending anything:
  - the same request already answered: **recorded**, and the stored outcome is returned (PC-8);
  - another request under the same id: **mismatch**, a caller defect;
  - a row still in flight within its lease: **in progress**;
  - a row `UNKNOWN`, or in flight past its lease: needs **reconciliation** (PC-5).

  Only a row that failed with `PROVIDER_UNAVAILABLE` may be claimed again, as the next attempt under the same id. `PROVIDER_UNAVAILABLE` means strictly "not sent, or the provider says it did not process the request"; anything less certain is `PROVIDER_OUTCOME_UNKNOWN`.
- **PC-4 Send with no transaction open; write the answer in a transaction of its own.** The payments package runs the three steps itself, in this order, through one function: claim, send, complete. No caller can send inside the claim's transaction.
  - The answer is checked against the port contract. An answer that cannot be read is `PROVIDER_INVALID_RESPONSE`. Any other error is treated as `PROVIDER_OUTCOME_UNKNOWN`, because the request may have gone out.
  - The completion commits in a transaction of the payments package's own, **never the domain's**, whatever the domain later decides. It updates the row only if its state and attempt are still the claimed ones, so a repeated or late completion is harmless.
  - It stores the provider's reference, the answered amount and the provider's own time. Fixora's own time of completion is a separate column, and the two clocks are never compared (FIX-COM-003 D-26).
  - The domain applies the resulting fact afterwards, in its own transaction. If that fails, the domain reads the same result back from the record (PC-8). **ADR-0011 is unchanged:** a domain transaction still writes only its own schema and the audit, outbox and idempotency tables of T1.
- **PC-5 An unclear outcome is settled by reading, never by sending again.** Nothing automatic ever sends an `UNKNOWN` row again, or a row in flight past its lease (the caller crashed, or the call outlived its deadline).
  - **What may settle it.** A status read bound to that operation: by the provider reference the record already holds, or else by the operation id. Looking an operation up by Fixora's id is OD-W6-17 criterion 13; without it, every lost answer that never returned a reference goes to a person. A verified webhook joined to the row (PC-7) may also settle it.
  - **When the read settles it.** Only if it finds the operation's own subject declined, or succeeded with exactly the asked amount. Absence at the provider is not proof that nothing happened. A pending operation, another subject, another reference or another amount leaves the row `UNKNOWN`.
  - **Every unsettled row reaches a person** through a reconciliation item (OD-W6-25 option A: every mismatch reaches a person; nothing is corrected automatically).
  - **Starting again.** A person may start a NEW operation under a new id only once the provider can no longer act on the old one. That is after the provider's stated idempotency-key retention has passed, or once its list of recent operations shows the old one absent (OD-W6-17 criteria 4 and 14). The person follows the staff procedure of OD-W6-08. Nobody force-sets a state (invariant 6).
  - **Operations that move no money** (creating a customer reference, onboarding a payee, creating a payment entry) cannot be settled by a read. An unclear one goes to a person, who starts a new operation when the condition above holds.
- **PC-5a Choice for the owner: may a provider read settle a payment by itself?** OD-W6-25 says nothing is corrected automatically. A read that settles a call is a kind of automatic correction, so the choice is yours.
  - **(A)** A read bound to the operation settles the call record, and the payment it describes moves automatically.
  - **(B)** The read settles the call record, but Commerce applies the resulting payment fact only after a named person confirms it on the reconciliation item.
  - **Recommendation:** B for the alpha, because it fails closed and keeps a person in the loop while volumes are small; A once the provider's read behaviour is confirmed in writing.
  - **Placeholder until you choose: B.** A fact that came from a read carries its origin, and Commerce refuses to apply it without the confirming person's id.
- **PC-6 Lease.** A claim holds a lease of 120 seconds, measured on the database clock only (the time of the statement, not of its transaction).
  - **Why 120 seconds.** It is an engineering value: a margin over the longest deadline an adapter will use, which must cover the gap between the claim's commit and the start of the call, and well below the reconciliation cadence (OD-W6-25), so an abandoned call reaches a person soon.
  - **Safety never depends on it.** An expired lease never causes anything to be sent again; it only sends the call to reconciliation (Constitution section 10.6).
  - The adapter's deadline is asserted below the lease when the provider's adapter is composed (Part 2). Changing the value is a reviewed change to this record.
- **PC-7 Provider facts, and the join to what Fixora asked.** A provider fact is an unchangeable value that only the payments package creates, from three sources:
  - a completed or settled call record (PC-4, PC-5);
  - a verified webhook: the provider's adapter checks it, the API pipeline marks it as verified, and it is deduplicated by the provider's event id (FIX-API-005);
  - a provider status read.

  It takes only provider ports registered by a deployable's composition root, so an object that merely looks like a provider can never produce one. A fact names its subject (authorization, raised authorization, charge, refund, dispute, payout release, payout paid), its outcome (confirmed, declined or unknown), the provider's reference and amount, the provider's own time, and its origin.

  **The join.** A fact about something Fixora itself asked for (an authorization, a raise, a charge, a refund, a payout) must be joined to the call record of that ask before it may be applied, whatever its source. The join happens inside the payments package: by the operation id when the provider echoes it, or else by the provider reference the record holds. The fact then carries the asked amount. A fact that cannot be joined is not applicable: it becomes a reconciliation item. A fact about something the provider started on its own (a dispute and its outcome) has no ask and says so.

  A confirmed fact without the provider's amount is not a confirmed fact: from a call it is `PROVIDER_INVALID_RESPONSE`, and so unknown; from a webhook it is an unknown fact. Commerce's rules accept only such values. They check the subject against the move, the Commerce source against the fact's origin, and the provider's amount against both the amount the move records and the asked amount. They accept a fact they have already applied as already applied (FIX-COM-003 D-27), but only after the asked amount has been checked. A source scan holds that nothing outside the payments package creates a fact. A test-only builder serves rule tests and is kept out of every deployable by lint and the architecture suite.
- **PC-8 Replays answer from the record.** Claiming an operation id whose row is `SUCCEEDED`, `DECLINED`, `PENDING` or `NOT_APPLIED` (rejected) returns the recorded outcome, and for a money call the fact rebuilt from the row. A domain retrying after a crash therefore applies the same fact, and its rules answer it as already applied. Values the record does not keep (a hosted page's address, a client token) are not replayed; a caller that needs them starts a new operation.
- **PC-9 Webhooks and answers must agree (a requirement on the adapter).** The adapter of the chosen provider must report a webhook about an object Fixora created with the same provider reference and amount as the answer to Fixora's call. Then a fact delivered both ways is recognised as one (D-27). This is OD-W6-17 criterion 12, confirmed in writing at selection. **Fallback:** a difference between the two is a mismatch that reaches a person; nothing picks one of them. The provider's own time of a webhook is the webhook's, stored by the owning domain in its event record (Commerce: `provider_events.occurred_at`).
- **PC-10 Retention.** The provider-call record is a financial record. It is kept, and nothing deletes it, until the retention periods of OD-W6-14 (counsel with a CPA) are decided. Its retention classes are registered as deferred with that blocker.
- **PC-11 The `payments` queue.** A job that calls a payment provider (a retry after `PROVIDER_UNAVAILABLE`, a reconciliation read) runs on the `payments` queue of `@fixora/platform-queues`, apart from the other queues, so a slow provider never delays other work. The jobs arrive with FIX-COM-002 and FIX-COM-004.
- **PC-12 Scope.** This record governs calls to the payment and payout provider only. A later ADR may adopt the same protocol for other capabilities (messages, AI, maps); until then this record says nothing about them.

## What this record does not decide

| Question | Where it is decided |
| --- | --- |
| The provider; whether it honours an idempotency key (criterion 4); whether its webhooks and answers agree (criterion 12); whether it can look an operation up by Fixora's id (criterion 13); whether it lists recent operations (criterion 14) | OD-W6-17 and its provider ADR |
| Whether a read may settle a payment by itself | PC-5a, the owner |
| How long the provider-call record is kept | OD-W6-14 (counsel with a CPA) |
| What a person does with an unsettled operation, and who may | OD-W6-08 (decided: a named engineer's audited script, test money only) and OD-W6-25 |
| Whether a capture may differ from the hold; refund and payout rules | OD-COM-001-01, OD-W6-06, OD-W6-07 |

## Consequences

- **FIX-COM-006 Part 1 builds** PC-1 to PC-5, PC-5a's placeholder, PC-6 (the lease and its clock), PC-7, PC-8 and PC-10 in `@fixora/platform-payments`: the ports with `operationId` on every input that changes something, one migration for the record, the single claim-send-complete function, the settlement by a bound read, the join of webhooks and reads, registered ports, provider facts, webhook reading, and the scripted fake on `./testing`. Commerce's rules accept only joined, bound facts and refuse a read-settled one without a person. The webhook route exists but is composed only with a provider, so Part 1 composes none.
- **FIX-COM-006 Part 2 builds** the parts that need the chosen provider: PC-1's actual use of its idempotency key, PC-6's assertion of the adapter deadline, PC-9 confirmed in the provider ADR (criteria 12 to 14), the adapter, its webhook verifier and the composition of the webhook route.
- **FIX-COM-002** calls the provider only through the claim-send-complete function, applies the returned fact in its own transaction, re-reads it from the record after a crash, and opens a reconciliation item for every unclear outcome, unjoined fact and read-settled fact.
- **FIX-COM-004** records webhook facts and their provider times, and composes the PC-11 jobs.

## Verification

- Unit and integration tests of `@fixora/platform-payments`:
  - each claim outcome, including two claims racing on two connections;
  - each answer and each of the four failure codes;
  - a repeated completion, and a completion whose row has moved;
  - the lease lapsing into reconciliation;
  - settlement by a bound read: absence, pending, another subject or amount, and a match;
  - the join of webhooks and reads, and a joined webhook settling an unclear row;
  - stored amounts and the provider's time, and a replay returning the same fact;
  - the fake scripting every outcome of every method;
  - an object shaped like a provider producing nothing.
- Commerce: an unjoined fact, an unconfirmed read-settled fact, a source naming another origin, a raised hold offered as a first hold, and an asked-amount mismatch hidden behind an already-applied answer are each refused. The same charge, delivered as an answer and as a webhook, is applied once and then answered as already applied.
- Source scans:
  - nothing outside the payments package creates a fact;
  - only a composition root registers providers;
  - only Commerce application code or a composition root calls them;
  - the protocol steps are not exported;
  - the API pipeline is the one caller of the webhook verification step.
