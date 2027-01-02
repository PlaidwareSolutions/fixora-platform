import type { PropertyAddressRequest, PropertyResponse } from '@fixora/api-client';

/**
 * The address form's data rules (FIX-HO-002 D2, D13): format and completeness only. Which ZIP is
 * served, in which market, is the server's answer; the client holds no ZIP, state or region list.
 * The one geography literal is the country, because the contract requires `country_code` and its
 * only ZIP check is five digits, so a US-only client is implied (plan D13).
 */
export const COUNTRY_CODE = 'US';
export const MAX_ADDRESS_TEXT = 200;

export interface AddressFields {
  readonly line1: string;
  readonly line2: string;
  readonly city: string;
  readonly region: string;
  readonly postal: string;
}

export const EMPTY_ADDRESS: AddressFields = Object.freeze({
  line1: '',
  line2: '',
  city: '',
  region: '',
  postal: '',
});

/** The form's fields of a saved address; empty where nothing is recorded. */
export function addressFields(address: PropertyResponse['address']): AddressFields {
  if (address === null) return EMPTY_ADDRESS;
  return {
    line1: address.line1,
    line2: address.line2 ?? '',
    city: address.city,
    region: address.region_code,
    postal: address.postal_code,
  };
}

/** Whether two values of a field are the same; only the state is sent in capitals whatever is typed. */
export const sameAddressPart = (a: string, b: string, field: keyof AddressFields): boolean =>
  field === 'region' ? a.trim().toUpperCase() === b.trim().toUpperCase() : a.trim() === b.trim();

export type AddressErrors = Partial<Record<keyof AddressFields, string>>;

const ZIP = /^(\d{5})(?:-(\d{4}))?$/;
const REGION = /^[A-Za-z]{2}$/;

export function validateAddress(fields: AddressFields): AddressErrors {
  const errors: { -readonly [K in keyof AddressFields]?: string } = {};
  const line1 = fields.line1.trim();
  if (line1 === '') errors.line1 = 'Enter the street address.';
  else if (line1.length > MAX_ADDRESS_TEXT) errors.line1 = 'That is too long.';
  if (fields.line2.trim().length > MAX_ADDRESS_TEXT) errors.line2 = 'That is too long.';
  const city = fields.city.trim();
  if (city === '') errors.city = 'Enter the city.';
  else if (city.length > MAX_ADDRESS_TEXT) errors.city = 'That is too long.';
  if (!REGION.test(fields.region.trim()))
    errors.region = 'Enter the state as two letters, for example TX.';
  if (!ZIP.test(fields.postal.trim())) errors.postal = 'Enter a five-digit ZIP code.';
  return errors;
}

export function isComplete(fields: AddressFields): boolean {
  return Object.keys(validateAddress(fields)).length === 0;
}

/** The five digits the serviceability check takes. */
export function zipForCheck(fields: AddressFields): string {
  return ZIP.exec(fields.postal.trim())?.[1] ?? '';
}

/** Exactly the contract's `PropertyAddressRequest` fields (AC-07: nothing else is sent). */
export function buildAddressPayload(fields: AddressFields): PropertyAddressRequest {
  const line2 = fields.line2.trim();
  return {
    line1: fields.line1.trim(),
    line2: line2 === '' ? null : line2,
    city: fields.city.trim(),
    region_code: fields.region.trim().toUpperCase(),
    postal_code: fields.postal.trim(),
    country_code: COUNTRY_CODE,
  };
}

/**
 * Identifies a submission's content so an unchanged payload after a timeout reuses its
 * `Idempotency-Key` and a changed one gets a new key (D6). In memory only; never reported.
 */
export function payloadKey(householdId: string, fields: AddressFields | null): string {
  return JSON.stringify([householdId, fields === null ? null : buildAddressPayload(fields)]);
}
