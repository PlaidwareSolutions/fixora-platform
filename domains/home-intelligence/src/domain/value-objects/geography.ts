import { isPlainText } from './identifiers.js';

/**
 * The geography values of FIX-HOME-006 (decisions D1, D3, D14): markets, service regions and
 * communities are data (FD-01; Revised Roadmap section 4.7), so nothing here names a place, a ZIP
 * code or a time zone. A time zone is valid when the runtime's IANA list holds it; a ZIP code is
 * five digits, and a ZIP+4 reads as its five-digit ZIP. The `0017` checks hold the same shapes.
 */

export const MARKET_STATUSES = Object.freeze(['ACTIVE', 'INACTIVE'] as const);
export type MarketStatus = (typeof MARKET_STATUSES)[number];

export const SERVICE_REGION_STATUSES = Object.freeze(['OPEN', 'CLOSED'] as const);
export type ServiceRegionStatus = (typeof SERVICE_REGION_STATUSES)[number];

/** The longest display name of a market, region or community (the `0017` checks). */
export const MAX_DISPLAY_NAME_LENGTH = 120;

const ZIP = /^[0-9]{5}$/;
const ZIP_OR_ZIP4 = /^([0-9]{5})(?:-[0-9]{4})?$/;

/** A five-digit ZIP code. */
export function isZipCode(value: unknown): value is string {
  return typeof value === 'string' && ZIP.test(value);
}

/**
 * The five-digit ZIP of a request value: a ZIP, or a ZIP+4 reduced to its ZIP; anything else is
 * `undefined` (the caller refuses it without echoing it).
 */
export function readZipCode(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  return ZIP_OR_ZIP4.exec(value)?.[1];
}

/**
 * The ZIP of an address, for the market resolution (D2): only a United States address has one; its
 * postal code is a ZIP or a ZIP+4 (`0008`).
 */
export function addressZipCode(
  address: { readonly countryCode: string; readonly postalCode: string } | null,
): string | undefined {
  if (address?.countryCode !== 'US') return undefined;
  return readZipCode(address.postalCode);
}

let ianaZones: ReadonlySet<string> | undefined;

/**
 * True when the runtime's IANA time-zone list holds `value` (D14; `Intl.supportedValuesOf`). The
 * list is the runtime's, never a copy kept here, so it follows the runtime's tz data.
 */
export function isIanaTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 64) return false;
  ianaZones ??= new Set(Intl.supportedValuesOf('timeZone'));
  return ianaZones.has(value);
}

/** A display name: 1 to 120 characters, not blank, well formed, no control character. */
export function isDisplayName(value: unknown): value is string {
  return isPlainText(value, MAX_DISPLAY_NAME_LENGTH);
}
