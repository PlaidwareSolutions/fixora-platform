import type { WireInteger } from '@fixora/money';

/**
 * The demo price list of OD-W9-19 (FIX-MGMT-008): one lowest job price for each pilot trade, in cents.
 * Examples chosen by engineering, NOT approved amounts, and marked so in every version. No migration,
 * seed or script enters them (ADR-0010 PE-21): staff do, on `/manage/pricing`; the suite does here.
 */
export const DEMO_PRICE_LIST = Object.freeze([
  Object.freeze({ tradeCode: 'PLUMBING', minimumAmountMinor: 9_500 }),
  Object.freeze({ tradeCode: 'ELECTRICAL', minimumAmountMinor: 11_000 }),
  Object.freeze({ tradeCode: 'HVAC', minimumAmountMinor: 12_000 }),
] as const);

export const demoPriceValues = (minimumAmountMinor: WireInteger) => ({
  minimumAmountMinor,
  currency: 'USD',
  placeholder: true,
});
