import type { ServiceZoneOptionsResponse, SupplyServiceZonesResponse } from '@fixora/api-client';

/**
 * The service-area logic of FIX-CON-007, pure so it is tested without a DOM. Everything selectable
 * comes from the server's answer (`getServiceZoneOptions`): the regions and their ZIP lists are
 * Home Intelligence data (FD-01 statement 6), the trades are Supply data. This file holds no ZIP
 * code, no region and no trade; `source-scan.test.ts` keeps it that way. A zone names a region, a
 * ZIP code or both, and optionally a trade (the contract's `SetServiceZonesRequest`).
 */

export type Zone = SupplyServiceZonesResponse['zones'][number];
export type RegionOption = ServiceZoneOptionsResponse['regions'][number];
export type TradeOption = ServiceZoneOptionsResponse['trades'][number];

/** The server's own limit on one set (`SetServiceZonesRequest.zones.maxItems`). */
export const MAX_ZONES = 200;

/** The register entry that holds the trade list, shown where the list is empty (founder's list). */
export const TRADE_LIST_REGISTER = 'OD-W2-03';

export function zoneKey(zone: Zone): string {
  return `${zone.trade_id ?? '*'}|${zone.service_region_id ?? '*'}|${zone.postal_code ?? '*'}`;
}

/**
 * Where a zone sits against the coverage the server reported:
 * - `covered`: its ZIP code is in a region's list (and in its own region's list when it names one),
 *   or it names a region that exists;
 * - `closed`: covered by a region that is not open yet;
 * - `outside`: no region lists the ZIP, or the region is unknown. The zone is kept and shown as such.
 */
export type Coverage = 'covered' | 'closed' | 'outside';

export function coverageOf(zone: Zone, regions: readonly RegionOption[]): Coverage {
  const named =
    zone.service_region_id === null
      ? undefined
      : regions.find((region) => region.id === zone.service_region_id);
  if (zone.service_region_id !== null && named === undefined) return 'outside';
  if (zone.postal_code === null) return named?.status === 'OPEN' ? 'covered' : 'closed';
  const holder = (named === undefined ? regions : [named]).find((region) =>
    region.postal_codes.includes(zone.postal_code ?? ''),
  );
  if (holder === undefined) return 'outside';
  return holder.status === 'OPEN' ? 'covered' : 'closed';
}

export interface Draft {
  readonly regionId: string;
  /** Empty means the whole region. */
  readonly postalCode: string;
  /** Empty means every trade. */
  readonly tradeId: string;
}

export type AddResult =
  | { readonly ok: true; readonly zones: readonly Zone[] }
  | { readonly ok: false; readonly problem: 'region' | 'zip' | 'trade' | 'duplicate' | 'limit' };

/**
 * Adds a zone chosen from the options. A ZIP must belong to the chosen region's list and a trade
 * must be one of the listed trades: a choice the data does not offer is refused here and by the
 * server (the client hides, the server refuses).
 */
export function addZone(
  zones: readonly Zone[],
  draft: Draft,
  options: ServiceZoneOptionsResponse,
): AddResult {
  const region = options.regions.find((candidate) => candidate.id === draft.regionId);
  if (region === undefined) return { ok: false, problem: 'region' };
  if (draft.postalCode !== '' && !region.postal_codes.includes(draft.postalCode)) {
    return { ok: false, problem: 'zip' };
  }
  if (draft.tradeId !== '' && !options.trades.some((trade) => trade.id === draft.tradeId)) {
    return { ok: false, problem: 'trade' };
  }
  const zone: Zone = {
    trade_id: draft.tradeId === '' ? null : draft.tradeId,
    service_region_id: region.id,
    postal_code: draft.postalCode === '' ? null : draft.postalCode,
  };
  if (zones.some((existing) => zoneKey(existing) === zoneKey(zone))) {
    return { ok: false, problem: 'duplicate' };
  }
  if (zones.length >= MAX_ZONES) return { ok: false, problem: 'limit' };
  return { ok: true, zones: [...zones, zone] };
}

export function removeZone(zones: readonly Zone[], key: string): readonly Zone[] {
  return zones.filter((zone) => zoneKey(zone) !== key);
}

/** Whether two sets are the same set (order does not matter), so Save is offered only for a change. */
export function sameZones(a: readonly Zone[], b: readonly Zone[]): boolean {
  if (a.length !== b.length) return false;
  const keys = new Set(a.map(zoneKey));
  return b.every((zone) => keys.has(zoneKey(zone)));
}

export const PROBLEM_COPY: Readonly<Record<Extract<AddResult, { ok: false }>['problem'], string>> =
  Object.freeze({
    region: 'Choose a region.',
    zip: 'Choose a ZIP code from the list for that region.',
    trade: 'Choose a trade from the list.',
    duplicate: 'That area is already in the list.',
    limit: 'The list is full. Remove an area before adding another.',
  });
