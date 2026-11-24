import { isAppError } from '@fixora/platform-errors';

/**
 * The property facts a booking reads from Home Intelligence (FIX-FUL-006 plan D-4; FIX-DIAG-010
 * hand-off H-5; ADR-0011 S4, P1): the area, the geography scope of the policy subject, whether the
 * property is archived and the IANA zone of its market (`geography.time_zone`, the wall clock of the
 * booking blocks). ONE reader for every composition (the bootstrap, the integration harness, the E2E
 * server), so the rule cannot drift between them (lesson 7). The compositions build it over Home
 * Intelligence's `getProperty` composed on the **decision pool**: the booking handler holds its
 * request connection, and this read never waits on that pool. Taken by shape: no domain is imported.
 */
export interface BookingAreaSources {
  getProperty(propertyId: string): Promise<{
    readonly status: string;
    readonly address: { readonly postal_code: string } | null;
    readonly geography: {
      readonly service_region_id: string | null;
      readonly market_id: string | null;
      readonly time_zone: string | null;
    };
  }>;
  getGeographyPath(
    id: string,
  ): Promise<{ readonly found: boolean; readonly path?: unknown } | undefined>;
}

export interface BookingArea {
  readonly serviceRegionId: string | null;
  readonly postalCode: string | null;
  readonly scope: unknown;
  readonly archived: boolean;
  /** The market's IANA zone, or `null` (no market): no booking offer, and the create refuses. */
  readonly timeZone: string | null;
}

/** `undefined` for an unknown property; every other failure propagates (S6: fails closed). */
export function createBookingAreaReader(
  sources: BookingAreaSources,
): (propertyId: string) => Promise<BookingArea | undefined> {
  return async (propertyId) => {
    let property;
    try {
      property = await sources.getProperty(propertyId);
    } catch (error) {
      if (isAppError(error) && error.code === 'HOME_PROPERTY_NOT_FOUND') return undefined;
      throw error;
    }
    const regionId = property.geography.service_region_id;
    const node = regionId ?? property.geography.market_id;
    const path = node === null ? undefined : await sources.getGeographyPath(node);
    return Object.freeze({
      serviceRegionId: regionId,
      postalCode: property.address?.postal_code ?? null,
      scope: { geography: path?.found === true ? path.path : {} },
      archived: property.status === 'ARCHIVED',
      timeZone: property.geography.time_zone,
    });
  };
}
