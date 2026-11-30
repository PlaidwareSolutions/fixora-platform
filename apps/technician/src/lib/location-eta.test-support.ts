/**
 * FIX-TECH-018 test support: the check every progress body (unit) and every request body (the
 * browser spec mirrors it) is held to. Test-only, so the app's own source names no coordinate field.
 */
/** A key that names a position, a location reading or an arrival estimate. */
const LOCATION_KEY =
  /^(lat|lng|lon|long|latitude|longitude|coords?|coordinates?|position|location|geo|geolocation|accuracy|altitude|heading|speed|eta|eta_\w+|\w+_eta|estimated_arrival\w*|arrival_estimate\w*)$/i;

const MAX_DEPTH = 8;

/**
 * True when any key of `value`, at any depth of a plain object or array, names a position or an
 * estimate. Values are never read: an address is text, not a coordinate. Deeper than the bound
 * counts as carrying one (fail closed).
 */
export function carriesLocation(value: unknown, depth = 0): boolean {
  if (value === null || typeof value !== 'object') return false;
  if (depth > MAX_DEPTH) return true;
  if (Array.isArray(value)) return value.some((item) => carriesLocation(item, depth + 1));
  return Object.keys(value).some(
    (key) =>
      LOCATION_KEY.test(key) || carriesLocation((value as Record<string, unknown>)[key], depth + 1),
  );
}
