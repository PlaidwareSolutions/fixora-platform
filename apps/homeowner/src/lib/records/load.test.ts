import type { ApiClient } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  C,
  M1,
  M2,
  P,
  maintenancePage,
  warrantyPage,
  wireMaintenance,
  wireWarranty,
} from './fixtures.test-support';
import { loadRecordList } from './load';

function fake(pages: unknown[]) {
  const calls: { operation: string; input: Record<string, unknown> }[] = [];
  const api = {
    call: (operation: string, input: Record<string, unknown>) => {
      calls.push({ operation, input });
      const data = pages[calls.length - 1];
      return Promise.resolve(
        data === undefined
          ? { ok: false, failure: { kind: 'network', correlationId: C } }
          : { ok: true, status: 200, data, replayed: false },
      );
    },
  } as unknown as Pick<ApiClient, 'call'>;
  return { api, calls };
}

describe('FIX-HO-016 D-6: the list reads', () => {
  it('reads the first page with no cursor and says whether there is more', async () => {
    const { api, calls } = fake([warrantyPage([wireWarranty()], M1)]);
    const answer = await loadRecordList(api, P, 'warranty', 1, C);
    expect(calls).toEqual([
      {
        operation: 'listWarranties',
        input: { params: { propertyId: P }, query: {}, correlationId: C },
      },
    ]);
    expect(answer).toMatchObject({ ok: true, data: { kind: 'list', more: true } });
  });

  it('reads up to `pages` pages, following next_after, every time', async () => {
    const { api, calls } = fake([
      maintenancePage([wireMaintenance()], M2),
      maintenancePage([wireMaintenance({ maintenance_record_id: M2 })], null),
    ]);
    const answer = await loadRecordList(api, P, 'maintenance', 3, C);
    expect(calls.map((c) => [c.operation, c.input.query])).toEqual([
      ['listMaintenanceRecords', {}],
      ['listMaintenanceRecords', { after: M2 }],
    ]);
    expect(answer).toMatchObject({ ok: true, data: { kind: 'list', more: false } });
    expect(
      answer !== 'pending' &&
        answer.ok &&
        answer.data.kind === 'list' &&
        answer.data.entries.length,
    ).toBe(2);
  });

  it('returns a failure as it is, and an unreadable page as unreadable', async () => {
    expect(await loadRecordList(fake([]).api, P, 'warranty', 1, C)).toEqual({
      ok: false,
      failure: { kind: 'network', correlationId: C },
    });
    expect(await loadRecordList(fake([{ property_id: P }]).api, P, 'warranty', 1, C)).toEqual({
      ok: true,
      data: { kind: 'unreadable' },
    });
  });
});
