# ADR-0019: Provider calls are claimed before dispatch, completed from the answer, and never retried blind

**Status:** Proposed (drafted 2026-11-25 by engineering for OD-W6-24 of the Wave 6 planning package, inside FIX-COM-006 Part 1, which is built to it; only the owner accepts an ADR)
**Date:** 2026-11-25
**Deciders:** Owner (acceptance); engineering drafted the options and recommends the decision below

Rules are cited as PC-n so they do not collide with the M rules of ADR-0018, the R, S and T rules of ADR-0011 and ADR-0012 or the PE rules of ADR-0010.

## Decision in one paragraph

When Fixora asks a payment provider to move money (hold a card, raise the hold, charge, refund, pay a contractor company), the network can fail after the provider has already acted. Fixora therefore writes down what it is about to ask, under a Fixora operation id, before it asks; sends that id to the provider as the request's idempotency key; writes down the provider's answer, its amount and its own time, afterwards; and when the answer is lost or unclear it never asks again blindly: it reads the provider's own record of that operation first, and a person decides when that read does not settle it. Only an answer written down this way, a verified webhook or such a read can become a "provider fact" that moves a payment, and that fact carries the amount Fixora asked for, so the rules check the provider's amount against the recorded ask rather than against a value the caller supplies again.

## Context

- Commerce invariant 2 ("Every externally mutating operation is idempotent") and section 17 ("Financial ambiguity fails closed ... Never infer success from timeout") need a protocol for effects outside the database. `runIdempotent`, `consumeOnce` and `receiveOnce` (`@fixora/platform-idempotency`) cover effects inside one transaction only; FIX-EVT-004 decision D4 recorded that "an external side effect ... needs a claim-then-complete protocol with a lease for crashed consumers" and deferred it to the first requirement with such a consumer (outline G-3).
- `@fixora/platform-adapters` (FIX-PLAT-008) already gives the four provider failure codes and their outcome: `PROVIDER_UNAVAILABLE` and `PROVIDER_REJECTED` are `not-applied`; `PROVIDER_OUTCOME_UNKNOWN` and `PROVIDER_INVALID_RESPONSE` are `unknown`, "never success and never retried blindly".
- FIX-COM-003 (plan D-5, D-23, D-26, D-27) built the rules that accept provider facts and handed four items to this record and FIX-COM-006: facts built only by the port as a type the rules can recognise; the amount asked persisted with the call; the provider's own time of a synchronous answer stored durably; a fact delivered twice (the answer, then the webhook) reaching the rules as the same reference and amount.
- No provider is chosen (OD-W6-17). Whether the provider accepts a client-supplied idempotency key, for how long and on which operations is selection criterion 4, to confirm in writing. This record must therefore be safe whether or not the provider honours the key.

## Decision drivers

1. No second charge, refund or payout from any retry, crash or timeout.
2. No transaction held open across a network call (connections are a bounded pool; ADR-0011 P1's rule for cross-domain reads applies to vendors too).
3. An unknown outcome is visible, durable and reaches a person; nothing infers success or failure from silence.
4. The record holds only what reconciliation needs: identifiers, states, codes, amounts and times; never a card number, credential, secret or payload.
5. Replaceable provider: nothing here depends on one vendor's semantics.

## Options considered

| Option | Why not chosen, or why chosen |
| --- | --- |
| A. Claim, dispatch outside any transaction, complete; unknown resolved by a provider read before any retry (chosen) | Satisfies every driver; the cost is one table pair and two short transactions per call |
| B. Call the provider inside the domain's transaction | Holds a connection across the network; a commit failure after the provider acted leaves no record at all |
| C. Retry on timeout with the same idempotency key | Safe only if the provider honours keys for every operation and longer than Fixora retries; unconfirmed (OD-W6-17 criterion 4), so it fails driver 1 until confirmed |
| D. An outbox-style queue of provider commands | Moves the same problem into a worker; still needs A's record to know what happened; may be layered on A later by the `payments` queue (PC-11) |

## Decision

- **PC-1 Operation id.** Every call that may change state at the provider carries a Fixora operation id: a UUID the calling domain chooses once per intended effect (one hold, one raise, one capture, one refund, one payout, one customer reference, one payee onboarding, one payment entry) and keeps with its own record. It is a field of every mutating port input (`operationId`). An adapter passes it to the provider as the request's idempotency key where the provider offers one; whether it does, and for how long the provider honours it, is confirmed in writing with the chosen provider (OD-W6-17 criterion 4) and recorded in that provider's ADR. Reads (payment, payout and payee status) carry no operation id.
- **PC-2 The provider-call record.** A platform table pair owned by the capability's port package (`@fixora/platform-payments` for payments): one row per operation id with the operation, the provider label, a SHA-256 fingerprint of the request, the state, the attempt number, the lease, the failure code, the provider's reference and the provider's own time of the answer; and, for a call that moves money, the **amount asked** and the **amount answered** as ADR-0018 M-4 columns in a child table. No payload, card data, bank data, tax identifier, secret, URL or token is stored.
- **PC-3 Claim before dispatch.** Before calling, the caller claims the operation id in a transaction of its own that commits before the call: a new row `IN_FLIGHT`, attempt 1, with a lease (PC-6) and the asked amount. The claim reads an existing row first and answers without dispatching: the same request already answered is **recorded** (the stored outcome is returned, PC-8); another request under the same id is a **mismatch** (a caller defect; nothing is sent); an unexpired `IN_FLIGHT` row is **in progress**; a row `UNKNOWN`, or `IN_FLIGHT` past its lease, needs **reconciliation** (PC-5). Only a row `NOT_APPLIED` with the retryable code `PROVIDER_UNAVAILABLE` may be claimed again, as the next attempt under the same operation id and fingerprint.
- **PC-4 Dispatch outside any transaction, complete after.** The call is made with no database transaction open. Its answer is validated against the port contract (an answer that cannot be normalised is `PROVIDER_INVALID_RESPONSE`; an exception that is not one of the four provider failures is treated as `PROVIDER_OUTCOME_UNKNOWN`, because the call may have been sent). The completion runs in a transaction that may also carry the owning domain's effect, and moves the row by compare-and-set on its state and attempt: a definite answer to `SUCCEEDED`, `DECLINED` or `PENDING` (the provider acted; the final fact follows by webhook or read), `PROVIDER_UNAVAILABLE` or `PROVIDER_REJECTED` to `NOT_APPLIED` with the code, `PROVIDER_OUTCOME_UNKNOWN` or `PROVIDER_INVALID_RESPONSE` to `UNKNOWN`. It stores the provider's reference, the answered amount and **the provider's own time of the answer**; Fixora's time of completion is a separate column, and the two clocks are never compared (FIX-COM-003 D-26).
- **PC-5 Unknown is resolved by reading, never by retrying.** An `UNKNOWN` row, or an `IN_FLIGHT` row past its lease (the caller crashed or the call outlived its deadline), is never dispatched again by any automatic path. It is resolved only by reading the provider's state of that operation (by operation id or provider reference) through the port's status read: a read that finds the operation succeeded or declined resolves the row to that outcome; a read that finds nothing, or a pending operation, leaves the row `UNKNOWN`. Absence at the provider is not proof that nothing happened. Each unresolved row reaches a person through a reconciliation item (OD-W6-25 option A, lead-adopted: every mismatch reaches a person; nothing is corrected automatically). A person who concludes that the provider did not act starts a new operation under a new operation id; nobody force-sets a state (invariant 6).
- **PC-6 Lease.** A claim holds a lease of 120 seconds on the database clock. An adapter's own call deadline must be shorter than the lease (asserted when the provider's adapter is composed, FIX-COM-006 Part 2), so a live call is never treated as abandoned. The value is an engineering bound on the system's own timing, not a business value; it is a constant of the port package, changed by a reviewed change to this record.
- **PC-7 Provider facts.** A provider fact is an immutable value the port package alone creates, from exactly three sources: a completed or resolved provider-call record (PC-4, PC-5), a verified webhook normalised by the port package (FIX-API-005: verified by the adapter's `WebhookVerifier`, deduplicated by `receiveOnce` on the provider's event id), or a provider status read. A fact names its subject (authorization, capture, refund, dispute, payout release, payout paid), its outcome (confirmed, declined or unknown), the provider's reference and amount, the provider's own time, its origin and, when it came from a call record, the amount asked. A confirmed fact of any subject without the provider's amount is not a confirmed fact: from a call it is `PROVIDER_INVALID_RESPONSE` and so unknown; from a webhook it is an unknown fact. The owning domain's rules accept only such values (Commerce: `requireFact`), check the subject against the move, check the provider's amount against the amount the move records **and** against the recorded ask, and accept a fact they have already applied as already applied (FIX-COM-003 D-27). A source scan holds that nothing outside the port package's own modules creates a fact; a test-only builder on the package's `./testing` entry, which lint and the architecture suite keep out of every deployable, serves rule tests.
- **PC-8 Replays answer from the record.** A claim of an operation id whose row is `SUCCEEDED`, `DECLINED`, `PENDING` or `NOT_APPLIED` (`PROVIDER_REJECTED`) returns the recorded outcome and, for a money call, the fact rebuilt from the row, so a caller retrying its own command after a crash applies the same fact and the rules answer it as already applied. Values the record does not keep (a hosted page's address, a client token) are not replayed; a caller needing them starts a new operation.
- **PC-9 Webhooks and answers agree.** A webhook about an object Fixora created carries the same provider reference and amount as the answer to Fixora's call, so a fact delivered by both reaches the rules as the same fact (D-27). The provider's own time of a webhook is the webhook's, stored by the owning domain in its event record (Commerce: `provider_events.occurred_at`).
- **PC-10 Retention.** The provider-call record is a financial record: it is kept, and nothing deletes it, until the retention periods of OD-W6-14 (counsel with a CPA) are decided; its retention classes are registered deferred with that blocker.
- **PC-11 The `payments` queue.** A job that calls a payment provider (a retry of a `PROVIDER_UNAVAILABLE` call, a reconciliation read) runs on the `payments` queue of `@fixora/platform-queues`, isolated from the core, AI and notification queues, so a slow provider never delays other work. The jobs themselves arrive with FIX-COM-002 and FIX-COM-004.
- **PC-12 Other capabilities.** The protocol is the platform's for every external effect (a message sent, a vendor called). The first capability other than payments that needs it either reuses the payments statements through a shared module or adds its own record of the same shape, by a reviewed change citing this record.

## What this record does not decide

| Question | Where it is decided |
| --- | --- |
| The provider, and whether it honours a client-supplied idempotency key, for how long and on which operations | OD-W6-17 and its provider ADR |
| How long a provider-call record is kept | OD-W6-14 (counsel with a CPA) |
| What a person does with an unresolved operation, and who may | OD-W6-08 (decided: a named engineer's audited script, test money only) and OD-W6-25 |
| Whether a capture may differ from the held amount, refund and payout rules | OD-COM-001-01, OD-W6-06, OD-W6-07 |

## Consequences

- **FIX-COM-006 Part 1** builds PC-1 to PC-10 in `@fixora/platform-payments`: the ports with `operationId` on every mutating input, the record (one migration), the claim, dispatch, completion and resolution functions, the minted provider fact, the webhook normalisation, and the scripted fake on `./testing`; Commerce's rules accept only the minted fact.
- **FIX-COM-006 Part 2** asserts the adapter's deadline against PC-6 and records the provider's idempotency-key behaviour (PC-1) in the provider ADR.
- **FIX-COM-002** claims, dispatches and completes every provider call through PC-3 and PC-4, never holding its own transaction open across a call, applies the fact in the completing transaction, and opens a reconciliation item for every unknown or refused provider path (FIX-COM-003 hand-off).
- **FIX-COM-004** records webhook facts and their provider times, and composes the PC-11 jobs.

## Verification

- Unit and integration tests of `@fixora/platform-payments`: each claim outcome (new, recorded, mismatch, in progress, reconciliation, retry after `PROVIDER_UNAVAILABLE`); completion of each answer and each of the four failure codes; the compare-and-set refusing a stale completion; the lease expiring into reconciliation; resolution by a read that finds, declines, is pending or finds nothing; the asked and answered amounts and the provider's time stored; a replay returning the same fact; the fake scripting every outcome of every method.
- Commerce: a fact not created by the port is refused; the subject and the recorded ask are checked; the same capture delivered as an answer and as a webhook is applied once and then already applied.
- A source scan: no production module outside the port package creates a fact or names the test builder.
