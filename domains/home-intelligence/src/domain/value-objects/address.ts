import { isPlainText } from './identifiers.js';

/**
 * The address value type (FIX-HOME-001 decision D3): the property's current address, replaced in
 * place, with the same format rules as the named checks of `home.property_addresses`. No country is
 * refused: launch geography is FD-01's and FIX-HOME-006's. CONFIDENTIAL: an address is never put in
 * an error message, a log line or `details`; a violation names the field only.
 */
export interface AddressValue {
  readonly line1: string;
  readonly line2: string | null;
  readonly city: string;
  /** The ISO 3166-2 subdivision suffix, for example `TX`. */
  readonly regionCode: string;
  readonly postalCode: string;
  /** ISO 3166-1 alpha-2, for example `US`. */
  readonly countryCode: string;
}

/** The longest address line or city stored. */
export const MAX_ADDRESS_TEXT_LENGTH = 200;

const REGION_CODE = /^[A-Z0-9]{1,3}$/;
const POSTAL_CODE = /^[A-Za-z0-9 -]{1,16}$/;
const COUNTRY_CODE = /^[A-Z]{2}$/;
const US_POSTAL_CODE = /^[0-9]{5}(-[0-9]{4})?$/;

/** The address field a value breaks, by name, or `undefined` when the value is a valid address. */
export function addressViolation(value: unknown): keyof AddressValue | 'address' | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return 'address';
  const v = value as Record<string, unknown>;
  if (!isPlainText(v.line1, MAX_ADDRESS_TEXT_LENGTH)) return 'line1';
  if (v.line2 !== null && v.line2 !== undefined && !isPlainText(v.line2, MAX_ADDRESS_TEXT_LENGTH)) {
    return 'line2';
  }
  if (!isPlainText(v.city, MAX_ADDRESS_TEXT_LENGTH)) return 'city';
  if (typeof v.regionCode !== 'string' || !REGION_CODE.test(v.regionCode)) return 'regionCode';
  if (typeof v.countryCode !== 'string' || !COUNTRY_CODE.test(v.countryCode)) return 'countryCode';
  if (typeof v.postalCode !== 'string' || !POSTAL_CODE.test(v.postalCode)) return 'postalCode';
  if (v.countryCode === 'US' && !US_POSTAL_CODE.test(v.postalCode)) return 'postalCode';
  return undefined;
}

/**
 * The address as stored (a missing `line2` is `null`), or a `TypeError` naming the field and the
 * rule, never the value.
 */
export function toAddressValue(value: unknown, operation: string): AddressValue {
  const field = addressViolation(value);
  if (field !== undefined) {
    throw new TypeError(
      `${operation}: ${field === 'address' ? 'address must be an object' : `address.${field} does not meet the D3 format`}`,
    );
  }
  const v = value as AddressValue;
  return Object.freeze({
    line1: v.line1,
    line2: v.line2 ?? null,
    city: v.city,
    regionCode: v.regionCode,
    postalCode: v.postalCode,
    countryCode: v.countryCode,
  });
}
