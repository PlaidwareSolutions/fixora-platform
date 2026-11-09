/**
 * The committed price list of the real AI provider (FIX-DIAG-007 Part 2, plan P2-3; OD-W2-12).
 *
 * A price is data with a source, never a guess: each row names where it was read. An unpriced model
 * cannot be composed (`priceOf` throws), so no call is ever made that cannot be costed. Money is
 * computed in whole **micro-US-dollars** (1 USD = 1,000,000): a price per million tokens in USD is
 * exactly the price per token in micro-USD, so the arithmetic below needs no fraction until the
 * regional multiplier, which is applied last and rounded **up** (a cost is never understated).
 *
 * Re-check every row against the vendor's price page before relying on it for a spend decision; a
 * changed price is a change to this file, a test and the plan record, in one reviewed commit.
 */

export interface ModelPrice {
  readonly model: string;
  /** USD per one million input tokens. */
  readonly inputPerMillionTokens: number;
  /** USD per one million output tokens. */
  readonly outputPerMillionTokens: number;
  /**
   * The multiplier, in percent, of the regional setting the adapter sends (US-only inference,
   * `inference_geo: us`, is 110): applied to every token price.
   */
  readonly multiplierPercent: number;
  /** Where the row was read, and when. */
  readonly source: string;
}

/** The price list, keyed by model id. */
export const PRICES: Readonly<Record<string, ModelPrice>> = Object.freeze({
  'claude-sonnet-5-5': Object.freeze({
    model: 'claude-sonnet-5-5',
    inputPerMillionTokens: 2,
    outputPerMillionTokens: 10,
    multiplierPercent: 110,
    source:
      'docs/01-business/founder-decisions/ai-vendor-evidence-2026-11.md section 3.1 (Anthropic pricing as read 2026-11-07): Claude Sonnet 5.5 $2 input / $10 output per 1M tokens; US-only inference is 1.1x all token prices. Same figures as scripts/ai-bakeoff/prices.json.',
  }),
});

/** The price of a model, or a `TypeError`: a model without a sourced price is never composed. */
export function priceOf(model: string): ModelPrice {
  const price = Object.hasOwn(PRICES, model) ? PRICES[model] : undefined;
  if (price === undefined) {
    throw new TypeError(`no sourced price for model ${model}; add a row with its source first`);
  }
  return price;
}

export interface Usage {
  readonly inputUnits: number;
  readonly outputUnits: number;
}

/**
 * The cost of one call in whole micro-USD, rounded up. `inputUnits` and `outputUnits` are the
 * provider's reported tokens (non-negative safe integers).
 */
export function costMicroUsd(price: ModelPrice, usage: Usage): number {
  for (const units of [usage.inputUnits, usage.outputUnits]) {
    if (!Number.isSafeInteger(units) || units < 0) {
      throw new TypeError('costMicroUsd: usage units must be non-negative integers');
    }
  }
  const base =
    usage.inputUnits * price.inputPerMillionTokens +
    usage.outputUnits * price.outputPerMillionTokens;
  return Math.ceil((base * price.multiplierPercent) / 100);
}
