import { isSupportedCurrency } from '@fixora/money';

/**
 * The values no version of `service.minimum-job-price` may hold although their kind is right
 * (FIX-MGMT-008): an amount of zero or less, or one past what a number holds exactly, and a currency
 * Fixora has no prices in. Every price such a version covers would be refused, so it is refused when
 * it is validated, approved and activated. A value that waits for a decision is not a number or a
 * text here, so it is left to the rule for those.
 */
export function wrongMinimumJobPriceValues(
  values: Readonly<Record<string, unknown>>,
): readonly string[] {
  const { minimumAmountMinor: amount, currency } = values;
  const wrong: string[] = [];
  if (typeof amount === 'number' && (!Number.isSafeInteger(amount) || amount <= 0)) {
    wrong.push('minimumAmountMinor');
  }
  if (typeof currency === 'string' && !isSupportedCurrency(currency)) wrong.push('currency');
  return Object.freeze(wrong);
}
