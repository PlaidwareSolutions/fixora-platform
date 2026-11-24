# ADR-0018: Money is an integer count of minor units with an ISO 4217 currency code

**Status:** Accepted (2026-11-24, by the owner, who merged the proposing pull request #396 the same day, merge commit `04f36b36`; drafted by engineering for OD-W6-23 of the Wave 6 planning package)
**Date:** 2026-11-24
**Deciders:** Owner (acceptance); engineering drafted the options and recommends the decision below

Rules are cited as M-n so they do not collide with the R, S and T rules of ADR-0011 and ADR-0012 or the PE rules of ADR-0010.

## Decision in one paragraph

Every amount of money Fixora stores, sends or receives is a whole number of the currency's smallest unit (for US dollars, cents) together with the three-letter currency code, for example `12550` with `USD` for $125.50. Fixora never uses a fractional or "floating-point" number for money, because such numbers cannot hold most cent values exactly and the errors add up silently. The pilot uses one currency, US dollars, but every amount still carries its code, so a second currency later is an addition, not a rewrite. When the technician types a price, it is read exactly; a price with more decimals than the currency has (such as $10.505) is refused, never rounded. Fixora's platform fee is computed from the approved price and a percentage held as a whole number of hundredths of a percent; the fee is rounded down to the cent, and the contractor company receives exactly the rest, so the two parts always add up to the price the homeowner approved, to the cent. This record does not choose the payment provider, the fee percentage, any tax rule or the ledger design.

## Context

- **Wave 6 is the first wave that moves money, and no source says how an amount is represented.** The Wave 6 outline records this as gap G-4: "No specification states how an amount is stored or carried (integer minor units or decimal, currency code, rounding of a percentage fee, sign of a refund or adjustment). The contracts, the schema and every client depend on it." OD-W6-23 asks for this record, drafted by engineering and accepted by the owner before FIX-COM-001's migration (`docs/execution/wave-6/outline.md` sections 4 and 10 and `founder-decisions-needed.md` OD-W6-23, on the unmerged branch `docs/wave-6-plan`).
- **The higher sources fix the obligations, not the representation.** The Constitution requires idempotent financial mutations (section 10 rule 1; section 15 rule 5), explicit payment, refund, dispute, payout and adjustment states (section 15 rule 6), reproducible policy decisions (section 12 rule 6), and forbids inventing the merchant of record, provider, take rate, refund policy or payout timing (section 15 rule 8; section 33). Day-4 section 24.1 asks for "immutable or ledger-like records" of payment request, authorization, capture, refund, platform fee, technician amount, payout, adjustment, dispute reference and reconciliation item. The Commerce specification (`docs/04-domains/07-commerce.md` sections 3, 6, 14) lists the entities and requires the fee to come from a versioned policy, never a constant. The Canonical Event Catalog section 18 says financial events carry "amount/currency where appropriate". The Data Architecture Specification has no money type. The Client Standard section 21 says clients must "not silently coerce important financial or scope values". None of these mandates a representation, so this record does not conflict with a higher authority; it fills a gap they leave.
- **Founder decisions of 2026-11-23 bound this record** (applied here, not extended): Wave 6 uses test money only and real money waits for Production in Wave 11; the contractor is the seller and Fixora takes a platform fee through the payment provider; the payee is the contractor company; the fee is a percentage of the job, the percentage itself not decided; the technician enters the price in the confirmed scope and the homeowner approves that exact price; the pilot is in Texas, United States (FD-01); no payment provider is chosen.
- **What exists on `main`.**
  - No customer amount anywhere. Service Execution, Fulfillment, Supply and Diagnosis each have schema tests that refuse a price, amount, currency or cents column (OD-W5-04, OD-W4-08, OD-W2-06), for example `domains/service-execution/src/infrastructure/repositories/schema.integration.test.ts:82-84`.
  - The `commerce` schema and `@fixora/domain-commerce` exist empty (FIX-DATA-001, FIX-REPO-004).
  - One money-like value: the AI provider cost, in whole **micro-US-dollars** as a JavaScript `number`, rounded up, from a committed price list (`apps/ai-worker/src/analysis/real-provider/prices.ts`; telemetry counter `diagnosis.ai_cost_micro_usd` in `apps/ai-worker/src/analysis/orchestrator.ts:63`), monitored against the $50 monthly AI ceiling (OD-W2-12).
  - A precedent for exact integers beyond a JavaScript `number`: Customer & Identity reads membership start times as integer microseconds through SQL `::bigint::text` and holds them as `bigint` (`domains/customer-identity/src/infrastructure/repositories/household-repository.ts:100-108`).
  - The API contract is snake_case JSON with `type: integer` fields and no `int64` format (`contracts/api/openapi.yaml`); event payload schemas are snake_case, strict and self-contained, with no `$ref` (`contracts/events/README.md`).
  - Policy parameters may be `number`, `integer`, `boolean`, `string` or `string-list` (`platform/policy/src/definition.ts:13-19`).
  - `@fixora/shared-types` is a browser-safe toolbox that states "No business types" (`packages/shared-types/package.json`); `@fixora/validation` is an unowned skeleton (`packages/validation/README.md`).

## Decision drivers

1. An amount that is stored, approved, charged and paid out must be exact: the homeowner approves one figure and is charged exactly that figure; the fee and the payee's share add up to it exactly.
2. One representation from the technician's keyboard to the database, the API, the events, the provider adapter and every client, so no layer converts by guesswork.
3. Nothing depends on a payment provider; the adapter translates.
4. No founder, legal or commercial value is invented (Constitution section 33): no fee percentage, no minimum, no cap, no tax rule.
5. Every rule can be checked by a unit, contract, integration or architecture test.
6. A second currency must not require changing data shapes.
7. No domain imports another domain (ADR-0011 S2): the shared code lives below the domains.

## Options considered

**Representation of an amount**

| Option | Description | Consequences |
| --- | --- | --- |
| **A. Integer minor units plus currency code (recommended)** | `12550` + `USD` | Exact; an amount that cannot be paid (a fraction of a cent) cannot be represented; the currency's exponent comes from one table; division and percentages need an explicit rounding rule, which is the point |
| B. Decimal string plus currency code | `"125.50"` + `USD` | Exact on the wire, but every consumer needs a decimal library to do arithmetic; it can carry `"125.505"` or `"125.5"`, so every boundary must re-validate scale; two spellings of one amount compare unequal as text |
| C. Floating-point number | `125.5` | Rejected: binary floating point cannot represent most cent values exactly (0.1 + 0.2 is not 0.3), errors accumulate silently across sums and percentages, and nothing marks the result as wrong |
| D. Decimal with extra precision (for example four places) | `125.5000` | Rejected: it admits sub-cent amounts that no customer can pay and no payee can receive, so every stored figure would need a later rounding step nobody owns |

**Database type**

| Option | Consequences |
| --- | --- |
| **`bigint` (recommended)** | Exact, fast, ordered; bounded by a CHECK to the JavaScript safe range so every stored value survives JSON |
| `integer` | Rejected: its maximum is 2,147,483,647 minor units, $21.47 million, low enough that aggregates (payout batches, monthly totals) could reach it |
| `numeric(p, s)` | Rejected for the reasons of option D, and because the scale belongs to the currency, not to the column |
| PostgreSQL `money` | Rejected: it carries no currency code and its text form depends on a database locale setting |

**Wire shape**

| Option | Consequences |
| --- | --- |
| **Nested object `{ "amount_minor": 12550, "currency": "USD" }` (recommended)** | The currency travels with every amount, so no reader can pair a figure with the wrong currency; one schema shape reused everywhere |
| Flat sibling fields (`total_minor`, `fee_minor`, one `currency`) | Shorter, but a payload with two amounts and one currency invites mixing, and a field without its currency is easy to copy elsewhere |
| JSON string for the integer (`"12550"`) | Survives any size, but every client parses it, and amounts above the safe-integer bound are not a real need (rule M-6) |

**Splitting the job price between platform fee and payee**

| Option | Consequences |
| --- | --- |
| **Fee rounded down, payee receives exactly the rest (recommended)** | One rounding, in one direction; the fee never exceeds the stated percentage of the price; Fixora forgoes at most one minor unit per job |
| Fee rounded half-to-even, payee the rest | Unbiased over many jobs, but the fee can exceed the stated percentage by half a cent on a given job |
| "Platform takes the remainder" (payee's share rounded down, fee the rest) | The fee can exceed the stated percentage by up to one minor unit; rejected because the contractor is the seller and the fee is the derived quantity |
| Largest-remainder across both parts | For two parts it rounds the fee to the nearest unit with ties decided by listing order, so the fee can still exceed the stated percentage; kept for splits of three or more parts (M-12), not for the fee |

**Where the shared code lives**

| Option | Consequences |
| --- | --- |
| **A new browser-safe package `@fixora/money` (recommended)** | One implementation for domains, platform, deployables and the five clients; depends on nothing internal at runtime; no domain imports another |
| `@fixora/shared-types` | Rejected: its charter is a business-free toolbox, and money carries rounding rules that are business decisions |
| `@fixora/validation` | Rejected: parsing fits, arithmetic and the currency table do not, and the package has no owner |
| A `platform/*` package | Rejected: platform packages serve the backend; clients need the parser and the formatter's exponent |
| Inside `@fixora/domain-commerce` | Rejected: Service Execution's price field and the clients would have to import Commerce |

## Decision

**Representation**

- **M-1 Canonical value.** A monetary amount is a pair: an integer count of the currency's minor units and an ISO 4217 alphabetic currency code. In TypeScript it is the immutable `Money` value of `@fixora/money` (M-14), holding the count as a `bigint` and the code as a branded string. A `bigint` cannot be mixed with a `number` in arithmetic, so the compiler itself refuses float arithmetic on an amount. No amount is ever held as a `number` outside the wire boundary of M-7.
- **M-2 Currency table.** `@fixora/money` holds the one table of supported currencies, each with its minor-unit exponent. The pilot's table has exactly one row: `USD`, exponent 2. Every constructor, parser and wire decoder refuses a code that is not in the table with the stable code `MONEY_CURRENCY_UNSUPPORTED`. The currency of an amount is the currency the approved price was entered in; for the pilot that is always `USD`.
- **M-3 Second currency.** Adding a currency is: one row in the table with its exponent and tests; one migration widening each `*_currency_supported` CHECK (M-5); nothing else. No data shape, field name or contract changes. Arithmetic across currencies is never implicit (M-9); a conversion between currencies, if ever needed, is a separate ADR with a recorded rate and source.

**Database**

- **M-4 Columns.** An amount column is `bigint NOT NULL`, named `<meaning>_minor` (for example `amount_minor`, `platform_fee_minor`), with a CHECK bounding it to the safe range of M-6. A row holding amounts carries one `currency text NOT NULL` column that applies to every amount in the row; a row never holds two currencies. No money column is `integer`, `numeric`, `real`, `double precision` or `money`.
- **M-5 Currency constraint.** Each `currency` column carries `CHECK (currency ~ '^[A-Z]{3}$')` and a separately named `CONSTRAINT <table>_currency_supported CHECK (currency IN ('USD'))`, the database mirror of M-2. Within the `commerce` schema, a child record that must share its parent's currency (a capture, refund or fee of a payment) references the parent by `(parent_id, currency)` through a composite foreign key onto a unique `(id, currency)` on the parent, so the database refuses a mixed-currency pair.
- **M-6 Bound and sign.** Every amount lies within ±9,007,199,254,740,991 minor units (JavaScript's `Number.MAX_SAFE_INTEGER`), which for US dollars is about $90 trillion. That bound is a property of the representation, not a business limit: any business cap (a maximum ticket, a refund ceiling) is a policy value a founder names, and none is set here. Amounts are **non-negative magnitudes** whose direction is given by the record's type: a capture, refund or payout amount is `> 0`, a fee may be `>= 0`. An amount is **signed** only where the record is itself a difference in either direction: a payout adjustment (positive increases what the payee receives, negative reduces it; `<> 0`) and a reconciliation difference (provider-reported minus Fixora-recorded). Each signed column's meaning of positive is stated in its migration comment. A refund is never stored as a negative capture.

**Wire: API and events**

- **M-7 Shape.** On the wire an amount is the object `{ "amount_minor": <integer>, "currency": "<code>" }`, under a field named for its meaning (`total`, `platform_fee`, `payee_amount`). `amount_minor` is a JSON integer: OpenAPI `type: integer` with `minimum` (0, 1 or -9007199254740991 as M-6 requires) and `maximum: 9007199254740991`; `currency` is `type: string` with `pattern: ^[A-Z]{3}$`, deliberately not an enum, so a second currency (M-3) is not a contract change; the server refuses an unsupported code with `MONEY_CURRENCY_UNSUPPORTED`. The object has `additionalProperties: false` and both keys required. The API defines it once as `components.schemas.Money` (and `SignedMoney` for M-6's signed fields). Event payload schemas are self-contained today, so each carries an identical inline definition, and a contract test (Verification) proves every money object in every contract equals the canonical one.
- **M-8 Boundaries convert once.** The repository mapper reads a `bigint` column as text in SQL (the household-repository precedent) and builds `Money` with `BigInt`; it never relies on a driver-wide type parser. The API serializer, the event writer and the generated client convert between the wire object and `Money` only through `@fixora/money`'s `toWire` and `fromWire`, which refuse a non-integer, a value outside M-6 or an unsupported currency. Events carry amounts as computed and stored; a consumer never recomputes a fee or a share from an event's other fields.

**Arithmetic**

- **M-9 Same currency only.** Addition, subtraction, comparison and summing accept only amounts of one currency and throw `MONEY_CURRENCY_MISMATCH` otherwise. An empty sum needs its currency stated.
- **M-10 Rates are exact integers.** A rate (the platform fee percentage, any later percentage) is an integer number of **basis points**, one hundredth of a percent, from 0 to 10,000 inclusive: 12.5 percent is `1250`. It is never a `number` with a fraction. A rate held in a policy is a parameter of kind `integer` whose name ends in `Bps` (ADR-0010 PE-15 validates the kind); the `number` kind is never used for a rate or an amount. An amount held in a policy (a minimum ticket, if the founder sets one) is an `integer` parameter of minor units whose name ends in `Minor`, beside a `string` parameter naming its currency, and evaluation refuses a mismatch. The rate **value** is a policy value decided under OD-W6-05; this record sets none.
- **M-11 Rounding happens only where a rate or a division is applied, and the mode is always named.** `@fixora/money` multiplies in `bigint` (so `amount × rate` cannot overflow) and offers the modes `down` (toward zero), `up`, `half-up` and `half-even`, with no default: every call names its mode. Adding, subtracting, summing entered line amounts and comparing never round.
- **M-12 Splits sum exactly.**
  - **Platform fee and payee share (the two-part split).** `platform_fee = round_down(price × fee_bps / 10,000)` and `payee_amount = price − platform_fee`, where `price` is the exact amount the homeowner approved. The payee's share is defined as the rest, so `platform_fee + payee_amount = price` by construction. Rounding down means the fee never exceeds the stated percentage of the price; the contractor company keeps any fraction of a minor unit, at most one minor unit per job. This proposes the answer to the "rounding remainder" part of OD-W6-05: if the owner accepts this record, the payee keeps it; if the owner wants otherwise, the record is amended before acceptance. Who bears the processor's fee stays open under OD-W6-05 and, when decided, is its own amount with its own rule.
  - **Any split into three or more parts, or an apportionment by weights** (for example a partial refund apportioned across fee and payee share, if OD-W6-06 makes refunds proportional): `allocate(total, weights)` by the largest-remainder method. Each part is first rounded down; the minor units left over go one each to the parts with the largest discarded remainders, ties broken by the order the caller lists the parts. The parts always sum exactly to the total.
  - A split is computed once, from a named policy version and an approved scope version, stored immutably and never recomputed for a past record (outline section 11, "Money correctness"; Constitution section 12 rule 6).
- **M-13 Tax.** No tax line is computed (outline G-12; OD-W6-10, OD-W6-11). If one ever is, its rounding mode and the level at which it rounds (per line or per total) are whatever rule counsel and a CPA name for the jurisdiction, applied through M-11's explicit modes; this record decides neither.

**Shared implementation**

- **M-14 `@fixora/money`.** A new package at `packages/money`: browser-safe (`@fixora/tsconfig/library.json`), no runtime dependency, no internal dependency except development tooling, consumed only through its public entry point. It exports the `Money` value, the currency table, the basis-point `Rate`, the rounding modes, same-currency arithmetic, the two-part fee split, `allocate`, the exact decimal parser and formatter-support functions (M-16, M-17), and `toWire`/`fromWire`. Commerce, Service Execution, the API and worker deployables and the five clients depend on it; no domain imports another to obtain money behaviour (ADR-0011 S2), and the package imports no domain (`ARCH_FOUNDATION_DOMAIN_IMPORT` already holds). It is the only module that converts between minor units and decimal text.
- **M-15 The architecture rule.** The architecture suite gains lexical rules, like the existing foreign-schema guard:
  - `ARCH_MONEY_NUMBER_FIELD`: in hand-written source under `apps/*/src`, `domains/*/src`, `platform/*/src` and `packages/*/src`, a property, parameter or variable whose name has `amount`, `price` or `fee` as a camelCase or snake_case word segment, or ends in `Minor` or `_minor`, must not be annotated `number`; it is `Money`, or the wire type at a boundary that M-8 converts.
  - `ARCH_MONEY_FLOAT_ARITHMETIC`: outside `packages/money/src`, no `parseFloat`, `Number.parseFloat`, `toFixed`, `Math.round`, `Math.floor`, `Math.ceil` or division applied to a value read from an `amount_minor` field or a `*_minor` column.
  - `ARCH_MONEY_COLUMN_TYPE`: in `platform/database/migrations`, a column named `*_minor` is `bigint` and its table has a `currency` column with both M-5 checks; no column of any money name is `numeric`, `real`, `double precision`, `integer` or `money`.
  - Generated code (`contracts/generated/`, `packages/api-client/src/generated/`) is exempt because the wire integer is a `number` by definition (M-7). A governed allowlist names each other exemption with this ADR as its source; its first entries are the AI cost fields of M-18.

**Display and input**

- **M-16 Display is a client concern.** A client formats a `Money` for display with the platform's locale formatting, using the currency code and the table's exponent as the fixed number of fraction digits ($125.50, never $125.5). `@fixora/money` provides the locale-neutral exact decimal text (`"125.50"`) and the exponent; it formats for no locale. No server response carries a preformatted amount string as the value of record; a display string, if ever sent, sits beside the `Money` object, never instead of it.
- **M-17 Input is parsed exactly and never rounded.** The technician's price text is turned into minor units by `@fixora/money`'s parser only: digits, at most one decimal point, at most as many fraction digits as the currency's exponent, no sign (an entered price is a magnitude), no exponent notation, no grouping separators. A client may remove its locale's grouping separators before calling the parser and must show the user what was understood; it never drops digits. Text with more precision than the currency has (`10.505` for USD) is refused with `MONEY_TOO_PRECISE` and a field error, never rounded (Client Standard section 21). The server re-validates the wire integer (M-8). Offline technician drafts hold the parsed `Money`'s wire object, so a replayed mutation carries the same integer.

**Existing values**

- **M-18 The AI cost fields stay as they are.** `costMicroUsd` and `diagnosis.ai_cost_micro_usd` measure Fixora's internal spend on a vendor, not customer money: they are never charged, paid, approved or shown to a customer, they need sub-cent precision (one diagnosis call costs a fraction of a cent), they round **up** so a cost is never understated, and they feed a telemetry counter that takes numbers. They are therefore not `Money`, keep their fixed unit in their name (`_micro_usd`, `MicroUsd`), and are listed on M-15's allowlist with this ADR as the source. Two reconciling rules apply: a micro-USD value is never added to, compared with or converted into a `Money` implicitly; if internal cost ever becomes part of a customer charge or a payee's share, it is converted through `@fixora/money` with a named rounding mode in the requirement that does so. The committed price list's `number` fields (USD per million tokens) are vendor price data for that estimate and are covered by the same allowlist entry.

## What this record does not decide

| Matter | Owner |
| --- | --- |
| The payment and payout provider, its amount format and how its payment entry is embedded | The provider ADR (OD-W6-17); the adapter of the payments port row W6-C3 translates `Money` to and from whatever the chosen provider accepts, which is confirmed in writing at selection, not assumed here |
| The fee percentage, fee shape, any minimum ticket, who bears the processor's fee | OD-W6-05 (FD-12), held as a versioned policy (ADR-0010); M-10 fixes only the unit |
| Refund and cancellation rules, including how a partial refund is apportioned | OD-W6-06; M-12 provides `allocate` if the rule is proportional |
| Sales tax, tax lines, payout tax reporting | OD-W6-10 and OD-W6-11 (counsel and a CPA); M-13 |
| Ledger design (single- or double-entry, account structure, posting rules) and reconciliation cadence | FIX-COM-001 (entities and columns under M-4 to M-6), FIX-COM-003 (state machines and invariants) and OD-W6-25; a ledger beyond the specification's records needs its own ADR |
| Provider-call idempotency and unknown outcomes | The ADR of OD-W6-24 |
| Where the approved price lives and whether it has line items | OD-W6-04 and, under its option A, the price-of-record row W6-C4 |
| The data classification and retention class of each money column and event | FIX-COM-001 and FIX-COM-004 at registration; retention under OD-W6-14 |
| The name of the payee's share | The specifications call it `TechnicianAmount` (Commerce section 3; Day-4 section 24.1); the founder made the contractor company the payee. Renaming is a specification amendment under OD-W6-01/OD-W6-02; this record calls it the payee share |

## Consequences

- **FIX-COM-001** creates `packages/money` (M-14) with its tests as minimum supporting work, adds it to `packages/README.md` and records the new package in the Repository & Workspace Specification's tree by dated note; its migration follows M-4 to M-6 for every amount of the payment, authorization, capture, fee, payee share, refund, dispute, payout, payout adjustment and reconciliation entities, with the composite currency keys of M-5; its schema test asserts the column types and checks; its repositories read amounts per M-8. It sets no fee, cap or tax value.
- **The Service Execution price row (W6-C4, if OD-W6-04 chooses option A)** stores the price on the immutable scope version as `bigint` `*_minor` columns with one `currency` column per M-4 and M-5 (line amounts, if any, each exact, and the total equal to their exact sum, with no rounding), parses the technician's text per M-17, exposes the approved price through its public query as the M-7 object, and depends on `@fixora/money`, never on Commerce. It amends its own schema and contract tests that refuse a price, amount or currency column (`domains/service-execution/src/infrastructure/repositories/schema.integration.test.ts:82-84`, `src/contracts/public.contract.test.ts:31-32`, `src/domain/aggregates/dto.test.ts:122`) in the same change, citing OD-W6-04 and this ADR. The homeowner approves that exact `Money`; Commerce charges exactly it and never re-parses text.
- **FIX-COM-002** computes the fee and payee share once per M-12 from the active fee policy version; with no active version it fails closed (OD-W6-05 placeholder). **FIX-COM-004** registers events whose amounts follow M-7, with examples, and consumers that read amounts rather than recompute them.
- **Clients** (homeowner, technician, contractor, operations, management) depend on `@fixora/money` for parsing and exponents and format with locale tools (M-16, M-17).
- **The Data Architecture Specification** gains a dated note referencing this ADR (outline section 9), made when this record is accepted.
- **The Fulfillment, Supply and Diagnosis guards** that refuse amount columns stay as they are; nothing there holds money.
- **Costs.** Every amount on the wire is an object rather than a bare number; every row with amounts has a currency column that is constant in the pilot; Fixora forgoes at most one minor unit of fee per job; clients convert between the wire integer and `bigint`.
- **No real money** is affected: Wave 6 runs in provider test mode only, and the representation is the same in test mode and in Production (Wave 11).

## Verification

- **Unit, `@fixora/money`:** construction refuses non-integers, out-of-range values (M-6) and unsupported currencies (M-2); arithmetic refuses mixed currencies (M-9); each rounding mode on a table of half, below-half and above-half cases, positive and negative (M-11); the fee split sums exactly and the fee never exceeds the rate for every price from 0 to 100,000 minor units at the rates 0, 1, 1250, 3333, 9999 and 10,000 basis points and at the extremes of M-6 (M-12); `allocate` sums exactly, is deterministic and gives each part at most one unit more than its rounded-down share; the parser accepts `125`, `125.5` and `125.50`, refuses `125.505`, `-1`, `1e3`, `1,250.00`, `.`, empty and non-ASCII digits (M-17); `fromWire(toWire(m))` equals `m` at the bounds (M-8).
- **Contract:** every money object in `contracts/api/openapi.yaml` and in every event payload schema equals the canonical `Money` or `SignedMoney` definition, and every example validates (M-7).
- **Integration (FIX-COM-001 and the W6-C4 row):** the database refuses a negative magnitude, a zero adjustment, a value beyond M-6, a lowercase or unsupported currency and a child row whose currency differs from its parent's (M-4 to M-6); a round trip of the largest representable amount through repository, API and event is exact (M-8).
- **Architecture:** `ARCH_MONEY_NUMBER_FIELD`, `ARCH_MONEY_FLOAT_ARITHMETIC` and `ARCH_MONEY_COLUMN_TYPE` (M-15), each with fixture tests proving it fires, and the allowlist entry for the AI cost fields (M-18). The existing `ARCH_FOUNDATION_DOMAIN_IMPORT` and ADR-0011 rules keep `@fixora/money` free of domains and keep Service Execution and Commerce from importing each other.
- **Review only:** that each signed column's migration comment states its meaning of positive (M-6), and that no server response replaces a `Money` with a display string (M-16).
