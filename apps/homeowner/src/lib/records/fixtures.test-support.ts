/** Wire fixtures of the FIX-HO-016 unit tests, shaped as the contract's record schemas. */
export const P = '11111111-1111-4111-8111-111111111111';
export const EQ = '22222222-2222-4222-8222-222222222222';
export const W1 = '33333333-3333-4333-8333-333333333331';
export const W2 = '33333333-3333-4333-8333-333333333332';
export const W3 = '33333333-3333-4333-8333-333333333333';
export const M1 = '44444444-4444-4444-8444-444444444441';
export const M2 = '44444444-4444-4444-8444-444444444442';
export const C = '55555555-5555-4555-8555-555555555555';
export const AT = '2026-11-20T15:00:00.000Z';

export function wireWarranty(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    warranty_id: W1,
    property_id: P,
    subject: { type: 'equipment', id: EQ },
    provider_name: 'Acme Home Plans',
    start_date: '2024-01-15',
    end_date: '2029-01-14',
    source_type: 'USER_PROVIDED',
    status: 'REPORTED',
    supersedes_warranty_id: null,
    superseded_by_warranty_id: null,
    recorded_at: AT,
    ...over,
  };
}

export function wireMaintenance(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    maintenance_record_id: M1,
    property_id: P,
    subject: { type: 'property', id: null },
    performed_on: '2026-10-01',
    description: 'Changed the filter.\nCleaned the drain line.',
    source_type: 'USER_PROVIDED',
    status: 'REPORTED',
    supersedes_maintenance_record_id: null,
    superseded_by_maintenance_record_id: null,
    recorded_at: AT,
    ...over,
  };
}

export const warrantyPage = (entries: unknown[], nextAfter: string | null = null) => ({
  property_id: P,
  warranties: entries,
  next_after: nextAfter,
});

export const maintenancePage = (entries: unknown[], nextAfter: string | null = null) => ({
  property_id: P,
  maintenance_records: entries,
  next_after: nextAfter,
});
