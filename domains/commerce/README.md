# @fixora/domain-commerce

Commerce domain module. Owning PostgreSQL schema: `commerce`. Specification:
[docs/04-domains/07-commerce.md](../../docs/04-domains/07-commerce.md) and, with the same authority,
[docs/04-domains/07-commerce-amendments-1.md](../../docs/04-domains/07-commerce-amendments-1.md).

> Own Fixora's financial ledger/projection for customer payments, authorizations, captures, fees, refunds, disputes, payouts, reconciliation, memberships and entitlements.

## Status

**FIX-COM-001: the schema, aggregate and repository foundation** (implementation record
`docs/implementation/FIX-COM-001-plan.md`). Migration `0055_commerce-foundation.sql` creates the
twelve Wave 6 entities of specification section 3, the processing-fee record of the founder's
round-18 rule and the idempotency-key table; the repositories
inside this package are the only code that writes them. `Subscription`, `Membership` and
`Entitlement` are not created (W6-C7). The commands and queries came with FIX-COM-002, the
provider port with FIX-COM-006, the events with FIX-COM-004. Wave 6 moves test money only (OD-W6-09).

**FIX-COM-003: the state machines and invariants** (implementation record
`docs/implementation/FIX-COM-003-plan.md`). `src/domain/state-machines/` holds the `Payment` and
`Payout` transition tables, exactly the arrows of specification section 5 (8 and 6), and the pure
operations FIX-COM-002 calls: each returns the change to save under the version it read, one
transition record per move and the child record to write, or throws a stable refusal
(`COMMERCE_RULE_ERRORS`) having written nothing. Every move into a provider-backed state (`AUTHORIZED`,
`AUTH_FAILED`, `CAPTURED`, `PARTIALLY_REFUNDED`, `REFUNDED`, `DISPUTED`, `RELEASED`, `FAILED`, `PAID`)
needs a confirmed or declined provider fact; an unknown outcome moves nothing. The payer asks for the
hold and its rise; a person, never a job, charges, refunds and releases (OD-W6-03, OD-W6-06 and
OD-W6-07 placeholders). A payout is eligible only when every input of invariant 5 is known and
favourable under a release rule version, and none exists yet, so nothing is eligible (OD-W6-07). No
rule reads a work-order state (invariant 4). Since the review, `savePayment` and `savePayout` save
only a change an operation minted, and only onto a row still in the change's `from` state; a
money confirmation must carry the provider's amount, and every refusal on a provider path asks for
reconciliation. No migration. Since **FIX-COM-006** a provider fact is `{ evidence, source }`: the
evidence is a `PaymentProviderFact` only `@fixora/platform-payments` creates (from its provider-call
record of ADR-0019, Accepted, a verified webhook or a status read), about the move's own subject; a
hand-built object is `COMMERCE_PROVIDER_FACT_REQUIRED`, and a confirmation is checked against the
amount recorded as asked (`RECORDED_ASK_MISMATCH`). Rule tests mint evidence through
`@fixora/platform-payments/testing`.

**FIX-COM-002: the commands and queries** (implementation record
`docs/implementation/FIX-COM-002-plan.md`; Part 16 lists each acceptance criterion with its test).
`src/application/commands/` holds the payment, payout, dispute and reconciliation commands,
`src/application/queries/` the reads. A command that needs the provider records its request in its own
transaction; the call follows in an advance outside any transaction (ADR-0019), and the answer is
applied in a later one. An answer that is unclear, or contradicts what is recorded, opens an item for a
person. Test money only: the parts proven with the scripted provider alone, and what must be settled
before live keys, are in section P16-1 of that record.

**FIX-COM-004: events, consumers, provider reports and jobs** (implementation record
`docs/implementation/FIX-COM-004-plan.md`). The outbox writer (`application/commands/outbox-sink.ts`)
replaces the pending sink: every change hands its transition records and its non-move facts to it in
its own transaction, and it appends one of the fifteen registered events (`src/contracts/events.ts`:
payment, refund, dispute, payout and reconciliation) per fact. `composeCommerceApplication` requires the
outbox. Each provider answer applied without a person's confirmation is audited under a registered
system actor (`commerce.provider-answer`, `commerce.reconcile-payments`). The seven consumers of
section 10 (`application/commands/consumers.ts`) record claim holds and completion and sign-off facts
(migration `0082`) or, by decision, nothing. `provider-webhook.ts` applies a verified provider report
once, in the transaction of its receipt. `ReconcilePayments` (`sweep.ts`) hands every stranded intent to
a person, record-only; `provider-sweep.ts` joins kept reports and reads unclear calls. Commerce depends on no event, outbox, idempotency or
scheduler package: it declares their shapes, and `fixora-worker` and `fixora-api` pass the real ones.

Every amount is the `Money` value of `@fixora/money` (ADR-0018): a `bigint` count of minor units
with a currency code, read from the database as text (M-8). The payee is the contractor company
(FD-11): the specification's `TechnicianAmount` is `PayeeAmount` here, by the dated amendment of
2026-11-24; `manifest.yaml` transcribes the section 3 table as written (the workspace validator
holds it to the specification text) and notes the reading in a comment.

## The schema

| Table                                 | Aggregate                            | Shape                                                                                                                                                                                                                                                                                                                           | Class        |
| ------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `payments`                            | Payment (root, `version`)            | work order, payer, payee organization, provider key, provider reference written once, currency; the 9 states of section 5; no amount on the root                                                                                                                                                                                | CONFIDENTIAL |
| `payment_authorizations`              | Payment                              | append only, numbered per payment; each row the total held under an approved scope version (the hold rises by a new row, OD-W6-03)                                                                                                                                                                                              | CONFIDENTIAL |
| `payment_captures`                    | Payment                              | append only, positive amount                                                                                                                                                                                                                                                                                                    | CONFIDENTIAL |
| `platform_fees`                       | Payment                              | append only, one per capture; carries the scope version and its authorization, and the basis is held to the approved price that authorization holds (ADR-0018 M-12); the capture is held to that price too (interim rule, OD-COM-001-01); `rate_bps`, policy name and version; the fee is the basis times the rate rounded down | CONFIDENTIAL |
| `payee_amounts`                       | Payment                              | append only, one per fee; exactly the approved price less the fee; the payee held to the payment's contractor company                                                                                                                                                                                                           | CONFIDENTIAL |
| `processing_fees`                     | Payment                              | append only, one per capture; the card processing fee the provider charged, which the contractor absorbs (founder round 18); its amount is the provider's                                                                                                                                                                       | CONFIDENTIAL |
| `refunds`                             | Payment                              | the request fixed once written; `REQUESTED` to `COMPLETED` once; no reason column (audited)                                                                                                                                                                                                                                     | CONFIDENTIAL |
| `disputes`                            | Payment                              | provider-driven, one per provider dispute object (`(provider, provider_reference)`, the provider held to the payment's); `OPENED` to `RESOLVED` once; no outcome or evidence column (OD-W6-13)                                                                                                                                  | CONFIDENTIAL |
| `payouts`                             | Payout (root, `version`)             | one per payee share; the share, the processing fee of the same capture, the payment and the payee held to the recorded rows; the amount is exactly share less fee and positive; the 7 states of section 5; no window or schedule (OD-W6-07)                                                                                     | CONFIDENTIAL |
| `payout_adjustments`                  | Payout                               | append only, signed, never zero (positive increases what the payee receives)                                                                                                                                                                                                                                                    | CONFIDENTIAL |
| `reconciliation_items`                | ReconciliationItem (root, `version`) | an opaque kind, the payment, payout or provider event concerned, a signed difference; resolved once by a person (OD-W6-25)                                                                                                                                                                                                      | CONFIDENTIAL |
| `provider_events`                     | (standalone)                         | normalised fields only, no payload and no amount; once per `(provider, provider_event_id)` (invariant 3); append only                                                                                                                                                                                                           | CONFIDENTIAL |
| `customer_payment_profile_references` | (standalone)                         | the provider's customer identifier of a payer; no payment method (OD-W6-18 option A); append only                                                                                                                                                                                                                               | CONFIDENTIAL |
| `aggregate_operations`                | (idempotency key)                    | `(aggregate_type, aggregate_id, operation_id)`; the one table without a delete guard, expired after 30 days; not the provider-call record of OD-W6-24                                                                                                                                                                           | INTERNAL     |

Every amount is `bigint NOT NULL`, named `*_minor`, bounded to ±(2^53 − 1); every table holding an
amount has one `currency` with the format and supported checks, and every child references its
parent by `(id, currency)`, so the database refuses a mixed-currency pair. Every child write is
taken under its root's version (compared and bumped). Work order, scope version, user and
organization ids are bare references with no foreign key into another schema. No row of the thirteen
record tables is ever deleted, and no column holds a card, security code, bank account or tax
identifier, a fee rate default, a minimum, a cap, a window or free text. Every table has a
**deferred** retention class in `@fixora/platform-retention` (OD-W6-14); the idempotency-key class
is activated by FIX-COM-004.

## Boundary

- The public surface is the exports map only: `@fixora/domain-commerce` resolves to
  `src/contracts/public.ts` (the closed vocabularies; no DTO before FIX-COM-002) and
  `@fixora/domain-commerce/events` to `src/contracts/events.ts` (the fifteen event identities
  and payload types since FIX-COM-004). The
  `domain/`, `application/` and `infrastructure/` layers are internal and cannot be imported by
  another package; the contract test holds the runtime export list.
- Every repository method takes the caller's `Transaction` and opens none; a call outside one is a
  `TypeError`. Repositories log nothing, write no audit row and no event, evaluate no policy and
  decide no state move.
- `boundary.test.ts` scans all of `src/`: no SQL names another schema and the only imports are own
  modules, `node:crypto`, `@fixora/money` and the platform database, errors and shared-types
  packages.
- Compiled with `@fixora/tsconfig/node.json` (the Node crypto and the database client need it).

## Tests

- `pnpm test`: unit tests (vocabularies against specification sections 5 and 9, input checks, log
  context, errors, the public contract, the boundary scan, the transaction check of every
  repository method, the retention registration of every table; and the FIX-COM-003 rules: the
  tables against the parsed section 5 and the plan, every (state, operation) pair through the real
  operation, invariants 1 to 6, payout eligibility, the source scans).
- `pnpm test:integration` with `DATABASE_URL` naming the dedicated test database: the schema suite
  (exact columns, the ADR-0018 amount and currency rules, no card, bank or tax column, vocabularies
  equal their CHECKs, no cross-schema key, comments, no-delete triggers), the payment, payout and
  record repository suites, each guard broken once, and the FIX-COM-003 rules composed with the
  repositories (both machines end to end, a racing capture confirmation). Fails closed without the variable.
