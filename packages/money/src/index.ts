/**
 * @fixora/money - the money representation of ADR-0018 (M-14). Browser-safe, no runtime
 * dependency; the only module that converts between minor units and decimal text. It decides no
 * business value: no fee percentage, minimum, cap or tax rule lives here.
 */
export {
  CURRENCIES,
  CURRENCY_CODE_PATTERN,
  currencyCode,
  currencyExponent,
  isSupportedCurrency,
} from './currency.js';
export type { CurrencyCode, CurrencyDefinition } from './currency.js';
export { MONEY_ERROR_CODES, MoneyError, isMoneyError } from './errors.js';
export type { MoneyErrorCode } from './errors.js';
export {
  MAX_AMOUNT_MINOR,
  MIN_AMOUNT_MINOR,
  add,
  compare,
  equals,
  isMoney,
  isNegative,
  isPositive,
  isZero,
  money,
  negate,
  subtract,
  sum,
  zero,
} from './money.js';
export type { Money } from './money.js';
export {
  BASIS_POINTS_PER_WHOLE,
  ROUNDING_MODES,
  applyRate,
  basisPoints,
  divideRounded,
  isRoundingMode,
} from './rate.js';
export type { Rate, RoundingMode } from './rate.js';
export { allocate, splitFee } from './split.js';
export type { FeeSplit } from './split.js';
export { moneyFromMinorText, parseDecimal, toDecimalString } from './decimal.js';
export { fromWire, toWire } from './wire.js';
export type { MoneyWire, WireInteger } from './wire.js';
