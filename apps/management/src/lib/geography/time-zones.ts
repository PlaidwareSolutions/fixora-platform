/**
 * The IANA zones the browser knows, for the market's time zone select (FIX-MGMT-002 D-4). The server
 * checks the zone against its own runtime list (`HOME_REQUEST_INVALID` otherwise); the current zone is
 * always offered, even when this browser does not list it, so a rename never changes the zone by
 * accident.
 */
export function timeZoneOptions(current: string): readonly string[] {
  let zones: readonly string[];
  try {
    zones = Intl.supportedValuesOf('timeZone');
  } catch {
    zones = [];
  }
  return zones.includes(current) ? zones : [current, ...zones];
}
