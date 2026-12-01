import type { ApiFailure } from '@fixora/api-client';

import {
  BASE_REFUSAL_COPY,
  type BaseRefusalId,
  type Mapped,
  type Refusal,
  type RefusalCopy,
  refusalWith,
} from '../commands/refusals';

/**
 * The Home Intelligence codes the geography routes answer (FIX-MGMT-002 D-6; the routes'
 * `x-fixora-error-codes` in the contract, held to this table by `refusals.test.ts`). Everything else
 * is the base mapping, which denies by default.
 */

export type GeographyRefusalId =
  | 'geography_not_found'
  | 'postal_code_covered'
  | 'region_state_changed'
  | 'request_invalid'
  | 'write_rejected';

export type GeographyRefusal = Refusal<GeographyRefusalId>;

export const GEOGRAPHY_CODES: Readonly<Record<string, Mapped<GeographyRefusalId>>> = Object.freeze({
  HOME_GEOGRAPHY_NOT_FOUND: { id: 'geography_not_found', effect: 'refetch' },
  HOME_POSTAL_CODE_COVERED: { id: 'postal_code_covered', effect: 'keep' },
  HOME_SERVICE_REGION_TRANSITION_INVALID: { id: 'region_state_changed', effect: 'refetch' },
  HOME_REQUEST_INVALID: { id: 'request_invalid', effect: 'keep' },
  HOME_WRITE_REJECTED: { id: 'write_rejected', effect: 'keep' },
});

export const geographyRefusalOf = (failure: ApiFailure): GeographyRefusal =>
  refusalWith(GEOGRAPHY_CODES, failure);

const OWN_COPY: Readonly<Record<GeographyRefusalId, RefusalCopy>> = Object.freeze({
  geography_not_found: {
    title: 'That market, region or community was not found',
    body: 'The markets were read again. Nothing was changed.',
  },
  postal_code_covered: {
    title: 'A ZIP code in the list belongs to another service region',
    body: 'A ZIP code can be covered by one region only. Remove it from this list, or from the other region first. What you typed is kept. Nothing was changed.',
  },
  region_state_changed: {
    title: 'The region is already in that state',
    body: 'The markets were read again. Check what you see before you act. Nothing was changed.',
  },
  request_invalid: {
    title: 'The server did not accept a field',
    body: 'Check the name, time zone or ZIP codes. What you typed is kept. Nothing was changed.',
  },
  write_rejected: {
    title: 'The change could not be saved',
    body: 'Nothing was changed. Read the page again and try once more; if it keeps happening, contact your administrator with the reference below.',
  },
});

export function geographyCopy(id: GeographyRefusalId | BaseRefusalId): RefusalCopy {
  return (
    (OWN_COPY as Readonly<Record<string, RefusalCopy>>)[id] ??
    BASE_REFUSAL_COPY[id as BaseRefusalId]
  );
}
