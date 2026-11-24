import { MoneyError } from './errors.js';
import { type Money, isNegative, money, subtract } from './money.js';
import { type Rate, applyRate } from './rate.js';

/**
 * The splits of ADR-0018 M-12. Both always sum exactly to what they split.
 */

export interface FeeSplit {
  /** `round_down(price × fee_bps / 10,000)`: never above the stated percentage of the price. */
  readonly platformFee: Money;
  /** `price − platformFee`: the payee (the contractor company, FD-11) keeps any fraction. */
  readonly payeeAmount: Money;
}

/**
 * The two-part split of the price the homeowner approved between Fixora's platform fee and the
 * payee's share. The fee is rounded down to the minor unit and the payee receives exactly the rest,
 * so `platformFee + payeeAmount = price` by construction. The price is a non-negative magnitude.
 */
export function splitFee(price: Money, rate: Rate): FeeSplit {
  if (isNegative(price)) throw new MoneyError('MONEY_OUT_OF_RANGE');
  const platformFee = applyRate(price, rate, 'down');
  return Object.freeze({ platformFee, payeeAmount: subtract(price, platformFee) });
}

/**
 * Apportions `total` by `weights` with the largest-remainder method: each part is first rounded
 * toward zero; the minor units left over go one each to the parts with the largest discarded
 * remainders, ties broken by the order the caller lists the parts. The parts always sum exactly to
 * the total, the result is deterministic, and each part is at most one unit away from its exact
 * share. Weights are non-negative integers with a positive sum; a part of weight 0 gets nothing.
 */
export function allocate(total: Money, weights: readonly (bigint | number)[]): readonly Money[] {
  if (!Array.isArray(weights) || weights.length === 0) {
    throw new MoneyError('MONEY_INVALID_WEIGHTS');
  }
  const parts: bigint[] = weights.map((weight) => {
    if (typeof weight === 'bigint' && weight >= 0n) return weight;
    if (typeof weight === 'number' && Number.isSafeInteger(weight) && weight >= 0) {
      return BigInt(weight);
    }
    throw new MoneyError('MONEY_INVALID_WEIGHTS');
  });
  const weightSum = parts.reduce((left, right) => left + right, 0n);
  if (weightSum <= 0n) throw new MoneyError('MONEY_INVALID_WEIGHTS');

  const negative = total.amountMinor < 0n;
  const magnitude = negative ? -total.amountMinor : total.amountMinor;
  const shares = parts.map((weight) => (magnitude * weight) / weightSum);
  const remainders = parts.map((weight) => (magnitude * weight) % weightSum);
  let left = magnitude - shares.reduce((a, b) => a + b, 0n);
  const order = parts
    .map((_, index) => index)
    .sort((a, b) => {
      const ra = remainders[a] ?? 0n;
      const rb = remainders[b] ?? 0n;
      if (ra !== rb) return ra > rb ? -1 : 1;
      return a - b;
    });
  for (const index of order) {
    if (left === 0n) break;
    if ((remainders[index] ?? 0n) === 0n) break;
    shares[index] = (shares[index] ?? 0n) + 1n;
    left -= 1n;
  }
  return Object.freeze(shares.map((share) => money(negative ? -share : share, total.currency)));
}
