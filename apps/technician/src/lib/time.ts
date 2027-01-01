import { dayText } from '@fixora/shared-types';

import { clockIn, deviceZone, whenIn } from './zoned-time';

/**
 * The technician's own times: the zone of this device, always with its short name, "Sat, Jan 5, 9:00 AM
 * CST". Nobody has to count from UTC (dated notes of 2026-12-30 in the plans of FIX-TECH-004 and
 * FIX-TECH-020). The time of a visit at a home is shown in the zone the server states for its area, which
 * is `zoneOf`. A typed time becomes an instant only through `instantOfLocal` of `@fixora/shared-types`;
 * the server keeps instants.
 */
export function whenHere(iso: string): string {
  return whenIn(iso, deviceZone());
}

/** A calendar day sent as midnight UTC (an expiry), read back in UTC so it never slips a day. */
export function dayOf(iso: string): string {
  return Number.isNaN(Date.parse(iso)) ? 'Date unavailable' : dayText(iso, 'UTC');
}

/** "9:00 AM CST": when this page last asked the server, by this device's clock. */
export function clockHere(ms: number): string {
  return clockIn(new Date(ms).toISOString(), deviceZone());
}
