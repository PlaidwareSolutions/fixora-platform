import type { MarketplaceSupplyFacade } from '@fixora/domain-marketplace-supply';

/**
 * Whether the technician or contractor a staff eligibility block names exists (FIX-RISK-014
 * decision D-4; ADR-0011 S2, S4, S6, P1). Trust & Risk holds no organization data and calls no other
 * domain, so the composition root asks Marketplace Supply's public facade, built on the decision
 * pool, before the create command runs: a technician through `technicianAffiliation` (non-null), a
 * contractor through `contractorExists`. `false` is an unknown subject (the route answers
 * `ELIGIBILITY_BLOCK_SUBJECT_UNKNOWN`); a rejection is a failed read, passed through so the route
 * fails closed with `RISK_INPUT_SOURCE_UNAVAILABLE` and writes nothing. Only a boolean leaves here.
 */

export interface BlockSubject {
  readonly type: 'technician' | 'contractor';
  readonly id: string;
}

export type BlockSubjectReader = (subject: BlockSubject) => Promise<boolean>;

export function createBlockSubjectReader(
  supply: Pick<MarketplaceSupplyFacade, 'technicianAffiliation' | 'contractorExists'>,
): BlockSubjectReader {
  if (
    typeof supply.technicianAffiliation !== 'function' ||
    typeof supply.contractorExists !== 'function'
  ) {
    throw new TypeError('createBlockSubjectReader: the Marketplace Supply facade is required');
  }
  return async (subject) => {
    if (subject.type === 'technician') {
      return (await supply.technicianAffiliation(subject.id)) !== null;
    }
    // the route refuses any answer that is not a boolean as a failed read
    return supply.contractorExists(subject.id);
  };
}

/** The refusing reader of the route-table stubs: every read fails, so a create fails closed. */
export const REFUSING_BLOCK_SUBJECT: BlockSubjectReader = Object.freeze((): Promise<boolean> =>
  Promise.reject(new Error('the route-table stub reads no block subject')),
);
