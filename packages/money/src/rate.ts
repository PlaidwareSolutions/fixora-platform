import { MoneyError } from './errors.js';
import { type Money, money } from './money.js';

/**
 * Rates and rounding (ADR-0018 M-10, M-11). A rate is an integer number of basis points, one
 * hundredth of a percent, from 0 to 10,000 inclusive: 12.5 percent is 1250. This package holds no
 * rate value: the platform fee percentage is a policy value the founder sets (OD-W6-05, FD-12).
 * Rounding happens only where a rate or a division is applied, and every call names its mode;
 * there is no default.
 */
export interface Rate {
  readonly bps: bigint;
}

export const BASIS_POINTS_PER_WHOLE = 10_000n;

export function basisPoints(value: bigint | number): Rate {
  let bps: bigint;
  if (typeof value === 'bigint') bps = value;
  else if (typeof value === 'number' && Number.isSafeInteger(value)) bps = BigInt(value);
  else throw new MoneyError('MONEY_INVALID_RATE');
  if (bps < 0n || bps > BASIS_POINTS_PER_WHOLE) throw new MoneyError('MONEY_INVALID_RATE');
  return Object.freeze({ bps });
}

/**
 * The named modes of M-11. `down` rounds toward zero, `up` away from zero, `half-up` to the nearest
 * with ties away from zero, `half-even` to the nearest with ties to the even neighbour.
 */
export const ROUNDING_MODES = Object.freeze(['down', 'up', 'half-up', 'half-even'] as const);
export type RoundingMode = (typeof ROUNDING_MODES)[number];

export const isRoundingMode = (value: unknown): value is RoundingMode =>
  typeof value === 'string' && (ROUNDING_MODES as readonly string[]).includes(value);

const abs = (value: bigint): bigint => (value < 0n ? -value : value);

/**
 * `numerator / denominator` rounded to an integer by `mode`, exactly, in `bigint` (so a product such
 * as `amount × rate` cannot overflow). The denominator must be positive.
 */
export function divideRounded(numerator: bigint, denominator: bigint, mode: RoundingMode): bigint {
  if (!isRoundingMode(mode)) throw new MoneyError('MONEY_INVALID_ROUNDING_MODE');
  if (typeof numerator !== 'bigint' || typeof denominator !== 'bigint') {
    throw new MoneyError('MONEY_NOT_INTEGER');
  }
  if (denominator <= 0n) throw new MoneyError('MONEY_INVALID_DIVISOR');
  const quotient = numerator / denominator; // truncates toward zero
  const remainder = numerator % denominator; // has the sign of the numerator
  if (remainder === 0n) return quotient;
  const away = numerator < 0n ? quotient - 1n : quotient + 1n;
  switch (mode) {
    case 'down':
      return quotient;
    case 'up':
      return away;
    case 'half-up':
    case 'half-even': {
      const twice = abs(remainder) * 2n;
      if (twice > denominator) return away;
      if (twice < denominator) return quotient;
      if (mode === 'half-up') return away;
      return quotient % 2n === 0n ? quotient : away;
    }
  }
}

/** `amount × rate`, rounded to a whole minor unit by the named mode, in the amount's currency. */
export function applyRate(amount: Money, rate: Rate, mode: RoundingMode): Money {
  const bps = basisPoints(rate.bps).bps;
  return money(
    divideRounded(amount.amountMinor * bps, BASIS_POINTS_PER_WHOLE, mode),
    amount.currency,
  );
}
