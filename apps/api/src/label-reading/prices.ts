/**
 * The committed price list of label reading (FIX-DIAG-013 step 3; ADR-0018 M-18). A price is data with
 * a source: a model without a row cannot be composed, so no call is made that cannot be costed. Money is
 * whole micro-US-dollars: a price per million tokens in USD is exactly the price per token in micro-USD.
 * The diagnosis worker keeps its own list, because it is another deployable; `prices.test.ts` holds both
 * to the same source file.
 */
export interface LabelModelPrice {
  readonly model: string;
  readonly inputPerMillionTokens: number;
  readonly outputPerMillionTokens: number;
  /** US-only inference (`inference_geo: us`), in percent of every token price. */
  readonly multiplierPercent: number;
  readonly source: string;
}

const PRICES: Readonly<Record<string, LabelModelPrice>> = Object.freeze({
  'claude-sonnet-5-5': Object.freeze({
    model: 'claude-sonnet-5-5',
    inputPerMillionTokens: 2,
    outputPerMillionTokens: 10,
    multiplierPercent: 110,
    source:
      'docs/01-business/founder-decisions/ai-vendor-evidence-2026-11.md section 3.1 (read 2026-11-07); the same figures as scripts/ai-bakeoff/prices.json',
  }),
});

export function labelPriceOf(model: string): LabelModelPrice {
  const price = Object.hasOwn(PRICES, model) ? PRICES[model] : undefined;
  if (price === undefined) throw new TypeError(`no sourced price for model ${model}`);
  return price;
}

export interface LabelTokens {
  readonly inputUnits: number;
  readonly outputUnits: number;
}

/** The cost of one call in whole micro-US-dollars, rounded up: never understated. */
export function labelCostMicroUsd(price: LabelModelPrice, tokens: LabelTokens): number {
  const base =
    tokens.inputUnits * price.inputPerMillionTokens +
    tokens.outputUnits * price.outputPerMillionTokens;
  return Math.ceil((base * price.multiplierPercent) / 100);
}
