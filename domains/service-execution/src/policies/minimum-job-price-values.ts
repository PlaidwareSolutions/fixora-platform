/**
 * The values no version of `service.minimum-job-price` may hold although their kind is right
 * (FIX-MGMT-008): an amount of zero or less, or one past what a number holds exactly, and a currency
 * that is no code. The policy itself answers `VALUES_INVALID` to them, and every price it covers would
 * then be refused; named at validation, they never become a version in force. A value that waits for a
 * decision is not a number or a text here, so it is left to the rule for those.
 */
export function wrongMinimumJobPriceValues(
  values: Readonly<Record<string, unknown>>,
): readonly string[] {
  const { minimumAmountMinor: amount, currency } = values;
  const wrong: string[] = [];
  if (typeof amount === 'number' && (!Number.isSafeInteger(amount) || amount <= 0)) {
    wrong.push('minimumAmountMinor');
  }
  if (typeof currency === 'string' && !/^[A-Z]{3}$/.test(currency)) wrong.push('currency');
  return Object.freeze(wrong);
}
