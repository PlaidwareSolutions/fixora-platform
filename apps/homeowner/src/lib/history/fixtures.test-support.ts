/** Wire fixtures of the FIX-HO-015 unit tests, shaped as the contract's service-history schemas. */
export const P = '11111111-1111-4111-8111-111111111111';
export const WO1 = '22222222-2222-4222-8222-222222222221';
export const WO2 = '22222222-2222-4222-8222-222222222222';
export const R1 = '33333333-3333-4333-8333-333333333331';
export const F_OLD = '44444444-4444-4444-8444-444444444441';
export const F_NEW = '44444444-4444-4444-8444-444444444442';
export const PART = '55555555-5555-4555-8555-555555555551';
export const OUT = '66666666-6666-4666-8666-666666666661';
export const C = '77777777-7777-4777-8777-777777777777';
export const AT = '2026-11-20T15:00:00.000Z';

export function wireEntry(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    work_order_id: WO1,
    service_request_id: R1,
    completed_at: AT,
    source_type: 'TECHNICIAN_CONFIRMED',
    trade_code: 'PLUMBING',
    findings: [
      {
        finding_id: F_OLD,
        observed_at: AT,
        source_type: 'TECHNICIAN_CONFIRMED',
        status: 'SUPERSEDED',
        superseded_by_finding_id: F_NEW,
        description: null,
      },
      {
        finding_id: F_NEW,
        observed_at: AT,
        source_type: 'TECHNICIAN_CONFIRMED',
        status: 'CURRENT',
        superseded_by_finding_id: null,
        description: 'Corroded valve seat under the kitchen sink',
      },
    ],
    installed_parts: [
      {
        installed_part_id: PART,
        work_task_id: null,
        quantity: 2,
        installed_at: AT,
        source_type: 'TECHNICIAN_CONFIRMED',
        status: 'CURRENT',
        superseded_by_installed_part_id: null,
        description: 'Quarter-turn shut-off valve',
      },
    ],
    outcomes: [
      {
        service_outcome_id: OUT,
        outcome_code: 'RESOLVED',
        recorded_at: AT,
        status: 'CURRENT',
        superseded_by_outcome_id: null,
        summary: 'Leak stopped; valve replaced',
      },
    ],
    ...over,
  };
}

export function historyPage(
  entries: unknown[],
  nextAfter: string | null = null,
): Record<string, unknown> {
  return { property_id: P, entries, next_after: nextAfter };
}

export function wireProperty(): Record<string, unknown> {
  return { property_id: P, geography: { time_zone: 'America/Chicago' } };
}
