import type {
  EquipmentResponse,
  FactResponse,
  PropertyResponse,
  PropertyTwinResponse,
} from '@fixora/api-client';

/** Typed fixtures for the tests (FIX-HO-003 D13): one per category and status, schema-validated in the contract test. */

const ID = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const ids = { property: ID(1), system: ID(2), equipment: ID(3), user: ID(9) } as const;

export function fact(overrides: {
  readonly id?: number;
  readonly category?: FactResponse['category'];
  readonly status?: FactResponse['status'];
  readonly sourceType?: FactResponse['provenance']['source_type'];
  readonly attribute?: string;
  readonly value?: FactResponse['value'];
  readonly confidence?: number | null;
  readonly disputed?: boolean;
}): FactResponse {
  return {
    fact_id: ID(100 + (overrides.id ?? 0)),
    subject: { type: 'equipment', system_id: null, equipment_id: ids.equipment },
    attribute: overrides.attribute ?? 'category',
    value: overrides.value === undefined ? 'furnace' : overrides.value,
    status: overrides.status ?? 'REPORTED',
    category: overrides.category ?? 'USER_PROVIDED',
    provenance: {
      source_type: overrides.sourceType ?? 'USER_PROVIDED',
      asserted_status: 'REPORTED',
      observed_at: '2026-03-01T18:30:00.000Z',
      recorded_at: '2026-03-02T01:15:00.000Z',
      confidence: overrides.confidence === undefined ? null : overrides.confidence,
      created_by: { type: 'user', id: ids.user },
      supersedes_fact_id: null,
    },
    dispute:
      overrides.disputed === true
        ? {
            disputed_by: { type: 'user', id: ids.user },
            disputed_at: '2026-04-01T12:00:00.000Z',
            recorded_at: '2026-04-01T12:00:01.000Z',
            reason_code: null,
          }
        : null,
  };
}

export const CATEGORY_FACTS: readonly FactResponse[] = [
  fact({ id: 1, category: 'USER_PROVIDED', status: 'REPORTED' }),
  fact({
    id: 2,
    category: 'INFERRED',
    status: 'INFERRED',
    sourceType: 'AI_INFERRED',
    confidence: 0.72,
  }),
  fact({
    id: 3,
    category: 'TEMPLATE_DERIVED',
    status: 'EXPECTED_TEMPLATE',
    sourceType: 'BUILDER_TEMPLATE',
  }),
  fact({
    id: 4,
    category: 'CONFIRMED',
    status: 'TECHNICIAN_CONFIRMED',
    sourceType: 'TECHNICIAN_CONFIRMED',
  }),
];

export const property: PropertyResponse = {
  property_id: ids.property,
  household_id: ID(5),
  status: 'ACTIVE',
  version: 1,
  address: {
    line1: '1 Test Lane',
    line2: null,
    city: 'Testville',
    region_code: 'ZZ',
    postal_code: '00000',
    country_code: 'US',
  },
  geography: {
    market_id: ID(6),
    market_name: 'Test Market',
    time_zone: 'Pacific/Auckland',
    service_region_id: ID(7),
    service_region_name: 'Test Region',
    community_id: ID(8),
    community_name: 'Test Community',
  },
  status_changed_at: '2026-03-01T00:00:00.000Z',
  created_at: '2026-03-01T00:00:00.000Z',
  updated_at: '2026-03-01T00:00:00.000Z',
};

export const equipment: EquipmentResponse = {
  equipment_id: ids.equipment,
  system_id: ids.system,
  category_key: 'hvac.furnace',
  identifiers: { model: 'M-100', serial: null },
  created_at: '2026-03-01T00:00:00.000Z',
};

export const twin: PropertyTwinResponse = {
  property,
  systems: [
    { system_id: ids.system, category_key: 'hvac', created_at: '2026-03-01T00:00:00.000Z' },
  ],
  equipment: [equipment],
  facts: CATEGORY_FACTS,
};
