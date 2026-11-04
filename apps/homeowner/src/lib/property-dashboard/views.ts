import type { FactResponse, PropertyResponse } from '@fixora/api-client';

import { presentFact } from './provenance';

/** View models of the picker, the dashboard summary and the failure reports (FIX-HO-003 D2, D9). */

const STATUS_LABEL: Readonly<Record<PropertyResponse['status'], string>> = Object.freeze({
  DRAFT: 'Draft',
  ACTIVE: 'Active',
  ARCHIVED: 'Archived',
});

export function propertyStatusLabel(status: string): string {
  return Object.prototype.hasOwnProperty.call(STATUS_LABEL, status)
    ? STATUS_LABEL[status as PropertyResponse['status']]
    : 'Other status';
}

export function addressLine(address: PropertyResponse['address']): string {
  if (address === null) return 'Address not recorded';
  const street = [address.line1, address.line2].filter(
    (part): part is string => part !== null && part.length > 0,
  );
  return [...street, address.city, `${address.region_code} ${address.postal_code}`].join(', ');
}

export interface GeographyRow {
  readonly term: string;
  readonly value: string;
}

/** The names the server returned, each only when known; nothing is inferred from a postal code. */
export function geographyRows(geography: PropertyResponse['geography']): readonly GeographyRow[] {
  const rows: GeographyRow[] = [];
  if (geography.market_name !== null) rows.push({ term: 'Market', value: geography.market_name });
  if (geography.service_region_name !== null) {
    rows.push({ term: 'Service region', value: geography.service_region_name });
  }
  if (geography.community_name !== null) {
    rows.push({ term: 'Community', value: geography.community_name });
  }
  return rows;
}

export interface PickerItem {
  readonly propertyId: string;
  readonly address: string;
  readonly status: string;
}

export function pickerItems(properties: readonly PropertyResponse[]): readonly PickerItem[] {
  return properties.map((property) => ({
    propertyId: property.property_id,
    address: addressLine(property.address),
    status: propertyStatusLabel(property.status),
  }));
}

export type DashboardChoice =
  | { readonly kind: 'empty' }
  | { readonly kind: 'twin'; readonly propertyId: string }
  | { readonly kind: 'picker' };

/**
 * Which view `/property` shows. A `?property=` id is always asked of the server, whether or not the
 * list contains it; the answer is the authority (D2).
 */
export function chooseView(
  properties: readonly PropertyResponse[],
  selected: string | null,
): DashboardChoice {
  if (selected !== null && selected.length > 0) return { kind: 'twin', propertyId: selected };
  const [only, ...rest] = properties;
  if (only === undefined) return { kind: 'empty' };
  return rest.length === 0 ? { kind: 'twin', propertyId: only.property_id } : { kind: 'picker' };
}

export interface ProvenanceReport {
  readonly kind: 'error';
  readonly name: 'provenance_unknown';
  readonly route: string;
  readonly state: string;
  readonly correlationId: string;
}

/** One report per distinct drift token; never a value, an address or a fact text. */
export function provenanceReports(
  facts: readonly FactResponse[],
  route: string,
  correlationId: string,
): readonly ProvenanceReport[] {
  const tokens = new Set<string>();
  for (const fact of facts) {
    const { report } = presentFact(fact);
    if (report !== undefined) tokens.add(report);
  }
  return [...tokens].sort().map((state) => ({
    kind: 'error',
    name: 'provenance_unknown',
    route,
    state,
    correlationId,
  }));
}
