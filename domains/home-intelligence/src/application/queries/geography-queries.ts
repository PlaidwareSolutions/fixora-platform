import type { Database } from '@fixora/platform-database';
import { type Counter, type Gauge, defineCounter } from '@fixora/platform-observability';

import { readZipCode } from '../../domain/value-objects/geography.js';
import { isUuid } from '../../domain/value-objects/identifiers.js';
import type { GeographyRepository } from '../../infrastructure/repositories/geography-repository.js';
import { requestInvalid } from '../commands/command-support.js';
import {
  toCommunityResponse,
  toMarketResponse,
  toServiceRegionResponse,
} from '../commands/geography-commands.js';
import { declareHomePermission } from '../commands/permission.js';
import { toWaitlistEntryResponse } from '../commands/waitlist-commands.js';
import type {
  MarketListResponse,
  ServiceabilityResponse,
  WaitlistDemandResponse,
  WaitlistEntryListResponse,
} from './dto.js';

/**
 * The geography and waitlist queries (FIX-HOME-006 decisions D1, D4, D10 and D12): each reads on
 * its own transaction and returns a frozen DTO. Serviceability is ZIP-first (FD-01 statement 6):
 * a ZIP is serviceable when an `OPEN` region of an `ACTIVE` market covers it; otherwise it is out of
 * area and the waitlist is offered, and the market is named when a closed region of a known market
 * covers it. Coverage is read from PostgreSQL every time, never cached (requirement, Redis usage).
 * The demand query returns counts only, never a user id (invariant 7). Authorisation happened at
 * the route (ADR-0011 S5).
 */

export const SERVICEABILITY_CHECK = declareHomePermission({
  key: 'serviceability.check',
  description: 'Check whether Fixora serves a ZIP code (CheckServiceability).',
});

export const WAITLIST_READ = declareHomePermission({
  key: 'waitlist.read',
  description: "List one's own waitlist entries (ListMyWaitlistEntries).",
});

export const GEOGRAPHY_READ = declareHomePermission({
  key: 'geography.read',
  description:
    'Read the markets with their service regions, ZIP coverage and communities (ListMarkets).',
});

export const WAITLIST_READ_DEMAND = declareHomePermission({
  key: 'waitlist.read-demand',
  description:
    'Read out-of-area demand: waitlist counts by ZIP code and market, never a user (GetWaitlistDemand).',
});

/** Serviceability checks by result (D12): `serviceable` or `out_of_area`. */
export const HOME_SERVICEABILITY_COUNTER = defineCounter({
  name: 'home.serviceability_checks',
  unit: '1',
  description:
    'Serviceability checks by result (FIX-HOME-006 D12): serviceable or out_of_area; the ZIP code is never a label.',
  labels: ['result'],
});

export interface GeographyQueryRuntime {
  readonly database: Database;
  readonly geography: GeographyRepository;
  readonly checks: Counter;
  /** The `home.waitlist.size` gauge (D12, R2). */
  readonly waitlistSize: Gauge;
}

/**
 * Sets the `home.waitlist.size` gauge from the committed rows (D12; review finding R2): a read on its
 * own transaction, called by the API route's `afterCommit` hook once a join or leave has committed
 * (and by FIX-HOME-005's consumers after theirs), never from inside the request transaction, where
 * the count would include an uncommitted write and stay wrong on rollback. A failed read or a
 * failing gauge never fails the request that triggered it: both are swallowed here.
 */
export async function observeWaitlistSize(runtime: GeographyQueryRuntime): Promise<void> {
  try {
    const sizes = await runtime.database.transaction((tx) => runtime.geography.waitlistSizes(tx));
    runtime.waitlistSize.set(sizes.inMarket, { market_known: 'yes' });
    runtime.waitlistSize.set(sizes.noMarket, { market_known: 'no' });
  } catch {
    // telemetry never fails the operation it observes
  }
}

/** `CheckServiceability`: the ZIP (or ZIP+4) of the query, `HOME_REQUEST_INVALID` otherwise. */
export async function checkServiceability(
  runtime: GeographyQueryRuntime,
  postalCode: unknown,
): Promise<ServiceabilityResponse> {
  const zip = readZipCode(postalCode);
  if (zip === undefined) throw requestInvalid(['postal_code']);
  const match = await runtime.database.transaction((tx) => runtime.geography.findCoverage(tx, zip));
  const serviceable = match?.region.status === 'OPEN';
  const result = serviceable ? 'serviceable' : 'out_of_area';
  try {
    runtime.checks.add(1, { result });
  } catch {
    // telemetry never fails the query it observes
  }
  return Object.freeze({
    postal_code: zip,
    result,
    serviceable,
    waitlist_offered: !serviceable,
    market:
      match === undefined
        ? null
        : Object.freeze({
            market_id: match.market.id,
            display_name: match.market.displayName,
            time_zone: match.market.timeZone,
          }),
    service_region:
      match === undefined
        ? null
        : Object.freeze({
            service_region_id: match.region.id,
            display_name: match.region.displayName,
            status: match.region.status,
          }),
  });
}

/** `ListMyWaitlistEntries`: the acting user's entries only, oldest first. */
export async function listMyWaitlistEntries(
  runtime: GeographyQueryRuntime,
  userId: string,
): Promise<WaitlistEntryListResponse> {
  if (!isUuid(userId)) throw new TypeError('ListMyWaitlistEntries: userId must be a uuid');
  const entries = await runtime.database.transaction((tx) =>
    runtime.geography.listWaitlistEntries(tx, userId),
  );
  return Object.freeze({ entries: Object.freeze(entries.map(toWaitlistEntryResponse)) });
}

/** `ListMarkets`: every market with its regions (coverage included) and their communities. */
export async function listMarkets(runtime: GeographyQueryRuntime): Promise<MarketListResponse> {
  const trees = await runtime.database.transaction((tx) => runtime.geography.listMarkets(tx));
  return Object.freeze({
    markets: Object.freeze(
      trees.map((tree) =>
        Object.freeze({
          ...toMarketResponse(tree.market),
          service_regions: Object.freeze(
            tree.regions.map((entry) =>
              Object.freeze({
                ...toServiceRegionResponse(entry.region, entry.postalCodes),
                communities: Object.freeze(entry.communities.map(toCommunityResponse)),
              }),
            ),
          ),
        }),
      ),
    ),
  });
}

/** `GetWaitlistDemand`: counts by ZIP code and market, and by market; never a user id. */
export async function getWaitlistDemand(
  runtime: GeographyQueryRuntime,
): Promise<WaitlistDemandResponse> {
  const rows = await runtime.database.transaction((tx) => runtime.geography.waitlistDemand(tx));
  const byMarket = new Map<string | null, number>();
  for (const row of rows)
    byMarket.set(row.marketId, (byMarket.get(row.marketId) ?? 0) + row.entries);
  const markets = [...byMarket.entries()].sort(([a], [b]) =>
    a === b ? 0 : a === null ? -1 : b === null ? 1 : a < b ? -1 : 1,
  );
  return Object.freeze({
    by_postal_code: Object.freeze(
      rows.map((row) =>
        Object.freeze({
          postal_code: row.postalCode,
          market_id: row.marketId,
          entries: row.entries,
        }),
      ),
    ),
    by_market: Object.freeze(
      markets.map(([marketId, entries]) => Object.freeze({ market_id: marketId, entries })),
    ),
  });
}
