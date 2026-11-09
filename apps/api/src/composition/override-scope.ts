import type { CustomerIdentityFacade } from '@fixora/domain-customer-identity';
import {
  type MarketplaceSupplyFacade,
  createMarketplaceSupplyFacade,
} from '@fixora/domain-marketplace-supply';
import type { Database } from '@fixora/platform-database';
import type { Logger } from '@fixora/platform-observability';

/**
 * Who acts for whom, for the manual override (FIX-RISK-012 decision D-7; invariant 4; ADR-0011 S2,
 * S4, P1). The route cannot ask Trust & Risk, which holds no organization data, so the composition
 * root reads three facts from their owners on the decision pool and hands them to the command as
 * input: the subject of the block (Trust & Risk's own read), the contractor concerned and the
 * technician's own user (Marketplace Supply's facade), and the organizations the caller belongs to,
 * whatever their role (Customer & Identity's facade, as FIX-SUP-002's decider scope does).
 *
 * **Every failure is `null`**: an unknown block, a technician with no contractor, a failed read of
 * any of the three. The command turns `null` into `OVERRIDE_SCOPE_UNKNOWN`, which refuses; nothing
 * here can make an override pass. The reader logs the closed reason and never an id.
 */

/** The scope a command takes (see `OverrideScope` in Trust & Risk's rules). */
export interface OverrideScopeInput {
  readonly subject: { readonly type: 'technician' | 'contractor'; readonly id: string };
  readonly contractorId: string;
  readonly actorContractorIds: readonly string[];
  readonly subjectUserId: string | null;
  /** The G-3 colleague test over Supply's technician rows (SEC-1), not Identity membership. */
  readonly actorIsTechnicianOfContractor: boolean;
}

export type OverrideScopeReader = (request: {
  readonly actorId: string;
  readonly blockId: string;
}) => Promise<OverrideScopeInput | null>;

export interface OverrideScopeDependencies {
  /** Trust & Risk's read of a block's subject, on the decision pool; rejects for an unknown block. */
  readonly blockSubject: (blockId: string) => Promise<{
    readonly subject: { readonly type: 'technician' | 'contractor'; readonly id: string };
  }>;
  readonly memberships: Pick<CustomerIdentityFacade, 'getOrganizationMemberships'>;
  readonly supply: Pick<
    MarketplaceSupplyFacade,
    'technicianAffiliation' | 'isTechnicianOfContractor'
  >;
  readonly logger: Logger;
}

type Reason = 'block' | 'memberships' | 'technician' | 'unknown-technician' | 'colleague';

export function createOverrideScopeReader(deps: OverrideScopeDependencies): OverrideScopeReader {
  const fail = (reason: Reason): null => {
    try {
      deps.logger.warn('trust_risk.override_scope', { result: 'unknown', reason });
    } catch {
      // the log never changes an outcome
    }
    return null;
  };
  return async ({ actorId, blockId }) => {
    let subject: Awaited<ReturnType<OverrideScopeDependencies['blockSubject']>>['subject'];
    try {
      subject = (await deps.blockSubject(blockId)).subject;
    } catch {
      return fail('block');
    }
    let actorContractorIds: readonly string[];
    try {
      actorContractorIds = (await deps.memberships.getOrganizationMemberships(actorId))
        .organizationIds;
    } catch {
      return fail('memberships');
    }
    const colleague = async (contractorId: string): Promise<boolean | null> => {
      try {
        return await deps.supply.isTechnicianOfContractor(contractorId, actorId);
      } catch {
        return null;
      }
    };
    if (subject.type === 'contractor') {
      const isColleague = await colleague(subject.id);
      if (isColleague === null) return fail('colleague');
      return Object.freeze({
        subject,
        contractorId: subject.id,
        actorContractorIds,
        subjectUserId: null,
        actorIsTechnicianOfContractor: isColleague,
      });
    }
    let affiliation: Awaited<ReturnType<MarketplaceSupplyFacade['technicianAffiliation']>>;
    try {
      affiliation = await deps.supply.technicianAffiliation(subject.id);
    } catch {
      return fail('technician');
    }
    if (affiliation === null) return fail('unknown-technician');
    const isColleague = await colleague(affiliation.contractorId);
    if (isColleague === null) return fail('colleague');
    return Object.freeze({
      subject,
      contractorId: affiliation.contractorId,
      actorContractorIds,
      subjectUserId: affiliation.userId,
      actorIsTechnicianOfContractor: isColleague,
    });
  };
}

/**
 * The production composition: Marketplace Supply's facade over the decision pool beside the other
 * two reads, as `composeOrganizationConfirmation` does for the organization (ADR-0011 P1).
 */
export function composeOverrideScope(deps: {
  readonly decisionDatabase: Database;
  readonly blockSubject: OverrideScopeDependencies['blockSubject'];
  readonly memberships: OverrideScopeDependencies['memberships'];
  readonly logger: Logger;
}): OverrideScopeReader {
  return createOverrideScopeReader({
    blockSubject: deps.blockSubject,
    memberships: deps.memberships,
    supply: createMarketplaceSupplyFacade({ database: deps.decisionDatabase }),
    logger: deps.logger,
  });
}

/** The refusing reader: it answers `null` for everyone (the route-table stand-in). */
export const REFUSING_OVERRIDE_SCOPE: OverrideScopeReader = Object.freeze((): Promise<null> =>
  Promise.resolve(null),
);
