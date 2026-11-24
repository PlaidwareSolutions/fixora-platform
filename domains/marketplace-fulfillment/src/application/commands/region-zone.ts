import { isTimeZone } from '../../domain/state-machines/booking-blocks.js';
import type { FulfillmentRuntime } from './runtime.js';

/**
 * FIX-FUL-006 plan D-4: the IANA zone of a service region, the wall clock of the booking blocks,
 * through the declared `RegionTimeZonePort` (FIX-TECH-020; Home Intelligence's market zone, never a
 * Fulfillment table read). One answer for the booking offer and the create command, so both judge a
 * block in the same zone. `NONE`: the request has no region, the port is absent, or the region (or
 * a zone `Intl` knows) is not found; `UNAVAILABLE`: the source failed (S6). Never a default zone.
 */
export type RegionZone =
  | { readonly kind: 'ZONE'; readonly zone: string }
  | { readonly kind: 'NONE' }
  | { readonly kind: 'UNAVAILABLE' };

export async function regionZoneOf(
  runtime: Pick<FulfillmentRuntime, 'regionTimeZones'>,
  serviceRegionId: string | null,
): Promise<RegionZone> {
  const port = runtime.regionTimeZones;
  if (serviceRegionId === null || port === undefined) return { kind: 'NONE' };
  let zones;
  try {
    zones = await port.timeZonesOf([serviceRegionId]);
  } catch {
    return { kind: 'UNAVAILABLE' };
  }
  const zone = zones.get(serviceRegionId);
  return isTimeZone(zone) ? { kind: 'ZONE', zone } : { kind: 'NONE' };
}
