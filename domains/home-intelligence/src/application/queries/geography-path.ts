import type { Database } from '@fixora/platform-database';

import { isUuid } from '../../domain/value-objects/identifiers.js';
import type { GeographyRepository } from '../../infrastructure/repositories/geography-repository.js';
import type { GeographyNodeView, GeographyPathView } from './dto.js';

/**
 * `GetGeographyPath` (FIX-HOME-006 decision D11; ADR-0010 PE-1, PE-3, PE-15; ADR-0011 S4, T2): for
 * a market or service region id, whether it exists and its full geography path. The Trust & Risk
 * authoring routes of FIX-RISK-005 read it in the API layer and pass the path to Trust & Risk as
 * command input; no domain binds a port to it. It reads on its own transaction and never takes a
 * caller's `Transaction`. A malformed id is "not found", never a throw, so a route can answer its
 * own code.
 */

const NOT_FOUND: GeographyNodeView = Object.freeze({ found: false });

export async function getGeographyPath(
  runtime: { readonly database: Database; readonly geography: GeographyRepository },
  id: string,
): Promise<GeographyNodeView> {
  if (!isUuid(id)) return NOT_FOUND;
  const node = await runtime.database.transaction((tx) => runtime.geography.geographyNode(tx, id));
  if (node === undefined) return NOT_FOUND;
  const path: GeographyPathView = Object.freeze({
    country: node.countryCode,
    state: node.jurisdictionCode,
    market: node.marketId,
    ...(node.serviceRegionId === null ? {} : { serviceRegion: node.serviceRegionId }),
  });
  return Object.freeze({ found: true, level: node.level, path });
}
