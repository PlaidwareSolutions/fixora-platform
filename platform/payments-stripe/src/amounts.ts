import { type Money, currencyExponent, isSupportedCurrency, money } from '@fixora/money';

/**
 * Money at the Stripe boundary (ADR-0018; ADR-0021 SC-1). Both sides count in minor units: Stripe's
 * `amount` is "the smallest currency unit", which for the currencies listed here is exactly the
 * ADR-0018 minor unit (two fraction digits for USD, so 12550 is $125.50 on both sides). Nothing is
 * scaled, rounded or converted. A currency Stripe treats differently from ISO 4217 (zero-decimal or
 * special cases) is not listed, so it is refused rather than silently mis-scaled.
 */
const STRIPE_MINOR_EXPONENT: ReadonlyMap<string, number> = new Map([['USD', 2]]);

/** True when `currency` is supported by Fixora and counted in the same minor unit by Stripe. */
export function isStripeCurrency(currency: string): boolean {
  if (!isSupportedCurrency(currency)) return false;
  const exponent = STRIPE_MINOR_EXPONENT.get(currency);
  return exponent !== undefined && exponent === currencyExponent(currency);
}

/** A positive amount to send (`amount`, `amount_to_capture`): a safe integer of minor units. */
export function toStripeAmount(
  amount: Money,
): { readonly value: number; readonly currency: string } | null {
  if (!isStripeCurrency(amount.currency)) return null;
  const minor = amount.amountMinor;
  if (minor < 1n || minor > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return { value: Number(minor), currency: amount.currency.toLowerCase() };
}

/** A fee to send (`application_fee_amount`): zero or more, never above `of`, the same currency. */
export function toStripeFee(fee: Money, of: Money): number | null {
  if (fee.currency !== of.currency || !isStripeCurrency(fee.currency)) return null;
  if (fee.amountMinor < 0n || fee.amountMinor > of.amountMinor) return null;
  return Number(fee.amountMinor);
}

/**
 * An amount Stripe answered: a non-negative safe integer and a currency it names. Anything else is
 * `null`, which the caller treats as an answer it cannot read (`PROVIDER_INVALID_RESPONSE`).
 */
export function fromStripeAmount(value: unknown, currency: unknown): Money | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return null;
  if (typeof currency !== 'string') return null;
  const code = currency.toUpperCase();
  if (!isStripeCurrency(code)) return null;
  return money(BigInt(value), code);
}
