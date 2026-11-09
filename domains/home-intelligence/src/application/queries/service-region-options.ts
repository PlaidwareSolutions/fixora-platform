import type { Database } from '@fixora/platform-database';

import type { GeographyRepository } from '../../infrastructure/repositories/geography-repository.js';
import type { ServiceRegionOptionView } from './dto.js';

/**
 * `ListServiceRegions` (FIX-CON-007; ADR-0011 S4, T2): every service region that has ZIP
 * coverage, for the Supply routes that let a contractor choose a service area. Home Intelligence
 * keeps the coverage (FIX-HOME-006), so the pilot ZIP lists (FD-01 F-4) are read from there and
 * written nowhere else. It reads on its own transaction and never takes a caller's `Transaction`.
 */
export async function listServiceRegions(runtime: {
  readonly database: Database;
  readonly geography: GeographyRepository;
}): Promise<readonly ServiceRegionOptionView[]> {
  const markets = await runtime.database.transaction((tx) => runtime.geography.listMarkets(tx));
  const options: ServiceRegionOptionView[] = [];
  for (const market of markets) {
    for (const entry of market.regions) {
      // fail closed: a region with no ZIP coverage (the 0017 placeholder, or one not loaded yet) is
      // nothing to choose from and is never offered, whatever its name or state
      if (entry.postalCodes.length === 0) continue;
      options.push(
        Object.freeze({
          id: entry.region.id,
          display_name: entry.region.displayName,
          status: entry.region.status,
          postal_codes: Object.freeze([...entry.postalCodes]),
        }),
      );
    }
  }
  return Object.freeze(options);
}
