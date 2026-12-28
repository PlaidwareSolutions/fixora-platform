import type { FactResponse, PropertyResponse, PropertyTwinResponse } from '@fixora/api-client';

import { currentSystemCategory } from '../onboarding-property/equipment';
import { categoryLabel } from './fact-detail';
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

/** The homes a new diagnosis can be about: the server refuses one for an archived home. */
export function openHomes(properties: readonly PropertyResponse[]): readonly PropertyResponse[] {
  return properties.filter((property) => property.status !== 'ARCHIVED');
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
}

/**
 * One report per distinct drift token; never a value, an address or a fact text. FIX-HO-020: no
 * correlation id (the call site passed the word `client`, which is not one; the read's own failures
 * carry theirs in `load_failed` and `api_failed`).
 */
export function provenanceReports(
  facts: readonly FactResponse[],
  route: string,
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
  }));
}

export interface FactGroup {
  readonly heading: string;
  readonly facts: readonly FactResponse[];
}

/** The twin's current facts grouped by what they are about, headings by the current category. */
export function groupFacts(twin: {
  readonly systems: PropertyTwinResponse['systems'];
  readonly equipment: readonly { readonly equipment_id: string; readonly category_key: string }[];
  readonly facts: readonly FactResponse[];
}): readonly FactGroup[] {
  const groups: FactGroup[] = [];
  const own = twin.facts.filter((fact) => fact.subject.type === 'property');
  if (own.length > 0) groups.push({ heading: 'The home', facts: own });
  for (const system of twin.systems) {
    const facts = twin.facts.filter(
      (fact) => fact.subject.system_id === system.system_id && fact.subject.type === 'system',
    );
    if (facts.length > 0)
      groups.push({
        heading: `System: ${categoryLabel(currentSystemCategory(twin, system.system_id))}`,
        facts,
      });
  }
  for (const item of twin.equipment) {
    const facts = twin.facts.filter((fact) => fact.subject.equipment_id === item.equipment_id);
    if (facts.length > 0)
      groups.push({ heading: `Equipment: ${categoryLabel(item.category_key)}`, facts });
  }
  return groups;
}
