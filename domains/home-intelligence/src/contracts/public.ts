/**
 * @fixora/domain-home-intelligence - the cross-domain facade (`contracts/public.ts`, entry `.`).
 *
 * FIX-HOME-002 decision D1 (ADR-0011 T2; OD-ID-002-04): the Home Intelligence response DTOs, as
 * types only. FIX-HOME-006 decision D11 adds the first facade function: `getGeographyPath`, the
 * geography query of ADR-0010 PE-3 and PE-15, which the FIX-RISK-005 authoring routes read in the
 * API layer (ADR-0011 S4; hand-off H-3: composed over the decision pool, P1). The commands and the
 * other queries are reached through the composition-root entry `./application` only, because the
 * commands run in the request transaction. Nothing here accepts, returns or joins a caller's
 * `Transaction`, and nothing here exports a repository (AC-12, AC-14).
 */
import type { Database } from '@fixora/platform-database';
import { isRecord } from '@fixora/shared-types';

import type { GeographyNodeView, ServiceRegionOptionView } from '../application/queries/dto.js';
import { getGeographyPath } from '../application/queries/geography-path.js';
import { propertyExists } from '../application/queries/property-exists.js';
import { listServiceRegions } from '../application/queries/service-region-options.js';
import { geographyRepository } from '../infrastructure/repositories/geography-repository.js';

export type * from '../application/queries/dto.js';

export interface HomeIntelligenceFacade {
  /**
   * For a market or service region id: `{ found: true, level, path }` with the full geography path
   * (`country`, `state`, `market`, and `serviceRegion` for a region), or `{ found: false }`.
   */
  getGeographyPath(id: string): Promise<GeographyNodeView>;
  /**
   * Every service region with its current ZIP coverage (FIX-CON-007): the data a contractor's
   * service area is chosen from. Each call reads on its own transaction.
   */
  listServiceRegions(): Promise<readonly ServiceRegionOptionView[]>;
  /**
   * `PropertyExists`: whether a property has this id, in any status, for the place-hold route
   * (FIX-RISK-005, amendment of 2027-01-02). Nothing else of the home.
   */
  propertyExists(propertyId: string): Promise<boolean>;
}

export interface HomeIntelligenceFacadeOptions {
  /** The handle every facade query opens its own transaction on: the decision pool (P1). */
  readonly database: Database;
}

export function createHomeIntelligenceFacade(
  options: HomeIntelligenceFacadeOptions,
): HomeIntelligenceFacade {
  if (!isRecord(options)) {
    throw new TypeError('createHomeIntelligenceFacade: options must be an object');
  }
  const { database } = options;
  if (!isRecord(database) || typeof database.transaction !== 'function') {
    throw new TypeError('createHomeIntelligenceFacade: database must be a Database');
  }
  const runtime = Object.freeze({ database, geography: geographyRepository });
  return Object.freeze({
    getGeographyPath: (id: string) => getGeographyPath(runtime, id),
    listServiceRegions: () => listServiceRegions(runtime),
    propertyExists: (propertyId: string) => propertyExists(database, propertyId),
  });
}
