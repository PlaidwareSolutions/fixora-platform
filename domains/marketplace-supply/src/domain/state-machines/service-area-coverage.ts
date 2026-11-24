/**
 * Whether a technician's service zones cover one area for one trade (FIX-FUL-009 review M3): Supply's
 * own coverage rule, so the matching side reads Supply's answer instead of re-stating it. A zone counts
 * when it is for this trade or for every trade (`tradeId` null), and names the area's exact ZIP or the
 * area's service region. A ZIP match is a full answer; a region match names a Home Intelligence region
 * the caller still confirms with its owner (Supply reads no other domain, ADR-0011 P2). Pure.
 */
export type AreaCoverage = 'POSTAL_CODE' | 'SERVICE_REGION' | 'NONE';

export interface CoverageZone {
  readonly tradeId: string | null;
  readonly serviceRegionId: string | null;
  readonly postalCode: string | null;
}

export interface CoverageArea {
  readonly tradeId: string;
  readonly serviceRegionId: string | null;
  readonly postalCode: string | null;
}

export function coverageOfArea(zones: readonly CoverageZone[], area: CoverageArea): AreaCoverage {
  const forTrade = zones.filter((zone) => zone.tradeId === null || zone.tradeId === area.tradeId);
  if (
    area.postalCode !== null &&
    forTrade.some((zone) => zone.postalCode !== null && zone.postalCode === area.postalCode)
  ) {
    return 'POSTAL_CODE';
  }
  if (
    area.serviceRegionId !== null &&
    forTrade.some(
      (zone) => zone.serviceRegionId !== null && zone.serviceRegionId === area.serviceRegionId,
    )
  ) {
    return 'SERVICE_REGION';
  }
  return 'NONE';
}
