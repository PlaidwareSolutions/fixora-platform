/** C-10: Marketplace & Supply's trades, for the scope of a policy (ADR-0010 PE-2 as amended). */
export interface ServiceTradePort {
  /** The id of the trade with this code, a retired one included; `null` for a code Supply does not hold. */
  tradeId(tradeCode: string): Promise<string | null>;
}
