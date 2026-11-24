# @fixora/money

The money representation of [ADR-0018](../../docs/adr/ADR-0018-money-representation.md) (rule
M-14), created by FIX-COM-001. Browser-safe (`@fixora/tsconfig/library.json`), no runtime
dependency, consumed only through its entry point. It is the only module that converts between
minor units and decimal text, and it decides no business value: no fee percentage, minimum, cap or
tax rule lives here.

| Export                                                                                                     | Rule       | Purpose                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `Money`, `money(amountMinor: bigint, currency)`, `isMoney`, `zero`, `MAX_AMOUNT_MINOR`, `MIN_AMOUNT_MINOR` | M-1, M-6   | a frozen `{ amountMinor: bigint, currency }`; refuses a non-integer, a value outside ±(2^53 − 1) and an unsupported currency |
| `CURRENCIES`, `isSupportedCurrency`, `currencyCode`, `currencyExponent`, `CURRENCY_CODE_PATTERN`           | M-2, M-3   | the one currency table: `USD`, exponent 2                                                                                    |
| `add`, `subtract`, `negate`, `sum`, `compare`, `equals`, `isZero`, `isPositive`, `isNegative`              | M-9        | same-currency arithmetic, exact, never rounding                                                                              |
| `basisPoints`, `Rate`, `BASIS_POINTS_PER_WHOLE`                                                            | M-10       | an integer rate from 0 to 10,000 basis points                                                                                |
| `ROUNDING_MODES`, `divideRounded`, `applyRate`                                                             | M-11       | `down`, `up`, `half-up`, `half-even`; every call names its mode                                                              |
| `splitFee(price, rate)`                                                                                    | M-12       | the platform fee rounded down and the payee's share as exactly the rest                                                      |
| `allocate(total, weights)`                                                                                 | M-12       | largest-remainder apportionment; the parts always sum to the total                                                           |
| `parseDecimal(text, currency)`, `toDecimalString(money)`                                                   | M-16, M-17 | exact input (`125.505` is `MONEY_TOO_PRECISE`, never rounded) and locale-neutral text (`"125.50"`)                           |
| `moneyFromMinorText(text, currency)`                                                                       | M-8        | the repository read of `amount_minor::text`                                                                                  |
| `toWire`, `fromWire`, `MoneyWire`, `WireInteger`                                                           | M-7, M-8   | `{ "amount_minor": <integer>, "currency": "<code>" }`, strict                                                                |
| `MoneyError`, `MONEY_ERROR_CODES`, `isMoneyError`                                                          |            | a stable `code` per refusal; messages never hold the value                                                                   |

Display is a client concern (M-16): a client formats with its locale tools, using the currency code
and `currencyExponent` as the fixed number of fraction digits. A server maps a `MoneyError` code to
its own error taxonomy; this package depends on nothing internal, so it cannot.

Adding a currency (M-3) is one row in `CURRENCIES` with its tests and one migration widening each
`*_currency_supported` CHECK. Arithmetic across currencies is never implicit.

`@fixora/eslint-config`, `@fixora/tsconfig` and `@fixora/test-utils` are development dependencies
only. The property-style tests use a seeded generator (`src/support.test-support.ts`), so every
run and every failure is reproducible.

## Construction, identity and serialisation (FIX-COM-001 review)

- **`bigint` only.** `money()` takes a `bigint` count; a `number`, even a safe integer, is
  `MONEY_NOT_INTEGER`. A wire integer becomes `Money` through `fromWire`, a database text through
  `moneyFromMinorText` (M-8): each boundary converts once.
- **Identity.** `isMoney` checks a registered symbol (`Symbol.for('fixora.money')`), so two copies
  of the package bundled into one process recognise each other's values. It is a marker, not a
  security boundary: every constructor still validates.
- **JSON.** A `Money` carries a non-enumerable `toJSON` that writes the wire shape
  `{ "amount_minor": <integer>, "currency": "<code>" }`, so `JSON.stringify` never throws on the
  `bigint` and a structured logger handed a `Money` does not crash a request. Log context should
  still carry an amount, when it must carry one at all, as that wire shape (`toWire`), never as
  decimal text or a `number`; Commerce's log context carries no amount (its plan D-20).
- **Wire integers.** `WireInteger` names the JSON integer of M-7, so a wire field is never a bare
  `number` annotation (`ARCH_MONEY_NUMBER_FIELD`).
- **Errors.** `divideRounded` refuses a zero or negative divisor with `MONEY_INVALID_DIVISOR`.
