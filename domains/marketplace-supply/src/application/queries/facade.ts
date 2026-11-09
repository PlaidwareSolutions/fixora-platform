import type { Database } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import { isUuid } from '../../domain/value-objects/checks.js';
import { contractorRepository } from '../../infrastructure/repositories/contractor-repository.js';
import { technicianRepository } from '../../infrastructure/repositories/technician-repository.js';

/**
 * The cross-domain facade of Marketplace Supply (`contracts/public.ts`; ADR-0011 T2, R1), added by
 * FIX-ID-007 for the one fact Customer & Identity's route needs: does this contractor company
 * exist? A contractor is the organization of ADR-0012 R8 (its R9 amendment of 2026-11-07,
 * OD-SUP-001-02). Each call reads on its own transaction of the handle it is given, and nothing here
 * accepts or returns a caller's transaction. A failed read rejects with the database's own error: it
 * is never read as "no such contractor" (ADR-0011 S6). FIX-SUP-002 replaces this single query with
 * `GetContractor` and the rest of the section 8 queries; the contractor has no status yet (FIX-SUP-001
 * D-2), so a closed contractor cannot be told apart and the existence of the row is the whole fact.
 */
export interface MarketplaceSupplyFacade {
  /** True when a contractor with this id exists; false for an id that is not a uuid. */
  contractorExists(contractorId: string): Promise<boolean>;
  /**
   * Whose technician this is (FIX-RISK-012 D-7): the contractor they belong to and their own user,
   * `null` while they are invited and have none; `null` as a whole for an unknown technician or an id
   * that is not a uuid. Ids only, no status and no personal data. A failed read rejects and is never
   * read as "no such technician" (ADR-0011 S6): Trust & Risk's override route fails closed on both.
   */
  /**
   * Whether this user is a technician of this contractor (FIX-RISK-012 SEC-1; the G-3 colleague test,
   * `isTechnicianOf`): technicians are Supply rows, not necessarily Identity members. False for an id
   * that is not a uuid; a failed read rejects and is never read as false (ADR-0011 S6).
   */
  isTechnicianOfContractor(contractorId: string, userId: string): Promise<boolean>;
  technicianAffiliation(technicianId: string): Promise<{
    readonly contractorId: string;
    readonly userId: string | null;
  } | null>;
}

export function createMarketplaceSupplyFacade(options: {
  readonly database: Database;
}): MarketplaceSupplyFacade {
  if (!isRecord(options) || !isRecord(options.database)) {
    throw new TypeError('createMarketplaceSupplyFacade: options.database must be a Database');
  }
  const { database } = options;
  if (typeof database.transaction !== 'function') {
    throw new TypeError('createMarketplaceSupplyFacade: options.database must be a Database');
  }
  return Object.freeze({
    async contractorExists(contractorId: string): Promise<boolean> {
      if (!isUuid(contractorId)) return false;
      const found = await database.transaction((tx) =>
        contractorRepository.loadContractor(tx, contractorId),
      );
      return found !== undefined;
    },
    async isTechnicianOfContractor(contractorId: string, userId: string): Promise<boolean> {
      if (!isUuid(contractorId) || !isUuid(userId)) return false;
      return database.transaction((tx) =>
        technicianRepository.isTechnicianOf(tx, contractorId, userId),
      );
    },
    async technicianAffiliation(technicianId: string) {
      if (!isUuid(technicianId)) return null;
      const found = await database.transaction((tx) =>
        technicianRepository.loadTechnician(tx, technicianId),
      );
      if (found === undefined) return null;
      return Object.freeze({
        contractorId: found.technician.contractorId,
        userId: found.technician.userId,
      });
    },
  });
}
