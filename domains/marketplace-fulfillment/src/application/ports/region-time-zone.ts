/**
 * The time zone of a service region (FIX-TECH-020 lead ruling, gap G-TECH-020-1; ADR-0011 S4): the
 * IANA zone of the market a region belongs to, owned by Home Intelligence (`home.markets.time_zone`).
 * The composition root implements it over Home Intelligence's own query; Fulfillment never reads that
 * table. Two uses: the technician's reads display it (FIX-TECH-020), and the booking rule reads it
 * (FIX-FUL-006: the homeowner's blocks are judged in the region's wall clock, `regionZoneOf`). A
 * region the source does not know is absent from the map; a rejection is "unknown" for every region
 * asked (the technician then sees UTC with the label; no booking is offered, and a booking is refused
 * `FULFILLMENT_PORT_UNAVAILABLE`), never a default zone.
 */
export interface RegionTimeZonePort {
  timeZonesOf(serviceRegionIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
}
