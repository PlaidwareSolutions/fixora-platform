/**
 * Twin fixtures for the mocked-API specs of FIX-HO-003 (D13): plain JSON in the shape of the
 * contract's responses. Inferred, template-derived and confirmed facts cannot be created by any
 * Wave 1 operation, so the specs serve them from a mocked API origin (residual HO3-F1).
 */
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const TWIN_IDS = { property: id(1), system: id(2), equipment: id(3) } as const;

export function twinFact(
  n: number,
  category: string,
  status: string,
  sourceType: string,
  extra: Record<string, unknown> = {},
) {
  return {
    fact_id: id(100 + n),
    subject: { type: 'equipment', system_id: null, equipment_id: TWIN_IDS.equipment },
    attribute: 'category',
    value: `value-${String(n)}`,
    status,
    category,
    provenance: {
      source_type: sourceType,
      asserted_status: 'REPORTED',
      observed_at: '2026-03-01T18:30:00.000Z',
      recorded_at: '2026-03-02T01:15:00.000Z',
      confidence: null,
      created_by: { type: 'user', id: id(9) },
      supersedes_fact_id: null,
    },
    dispute: null,
    ...extra,
  };
}

export function twinBody(facts: readonly unknown[]) {
  return {
    property: {
      property_id: TWIN_IDS.property,
      household_id: id(5),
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
        market_id: id(6),
        market_name: 'Test Market',
        time_zone: 'Pacific/Auckland',
        service_region_id: null,
        service_region_name: null,
        community_id: null,
        community_name: null,
      },
      status_changed_at: '2026-03-01T00:00:00.000Z',
      created_at: '2026-03-01T00:00:00.000Z',
      updated_at: '2026-03-01T00:00:00.000Z',
    },
    systems: [
      { system_id: TWIN_IDS.system, category_key: 'hvac', created_at: '2026-03-01T00:00:00.000Z' },
    ],
    equipment: [
      {
        equipment_id: TWIN_IDS.equipment,
        system_id: TWIN_IDS.system,
        category_key: 'hvac.furnace',
        identifiers: { model: 'M-100', serial: null },
        created_at: '2026-03-01T00:00:00.000Z',
      },
    ],
    facts,
  };
}

export const FOUR_CATEGORIES = [
  twinFact(1, 'USER_PROVIDED', 'REPORTED', 'USER_PROVIDED'),
  twinFact(2, 'INFERRED', 'INFERRED', 'AI_INFERRED', { value: 'inferred-value' }),
  twinFact(3, 'TEMPLATE_DERIVED', 'EXPECTED_TEMPLATE', 'BUILDER_TEMPLATE'),
  twinFact(4, 'CONFIRMED', 'TECHNICIAN_CONFIRMED', 'TECHNICIAN_CONFIRMED'),
];
