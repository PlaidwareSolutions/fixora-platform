import type { ApiClient } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { C, P, WO1, WO2, historyPage, wireEntry, wireProperty } from './fixtures.test-support';
import { loadServiceHistory } from './load';

function fake(answers: unknown[]) {
  const calls: { operation: string; input: Record<string, unknown> }[] = [];
  const api = {
    call: (operation: string, input: Record<string, unknown>) => {
      calls.push({ operation, input });
      const data = answers[calls.length - 1];
      return Promise.resolve(
        data === undefined
          ? { ok: false, failure: { kind: 'network', correlationId: C } }
          : { ok: true, status: 200, data, replayed: false },
      );
    },
  } as unknown as Pick<ApiClient, 'call'>;
  return { api, calls };
}

describe('FIX-HO-015 D-11: the history read', () => {
  it('reads the property for its zone and the first page with no cursor, and says whether there is more', async () => {
    const { api, calls } = fake([wireProperty(), historyPage([wireEntry()], WO1)]);
    const answer = await loadServiceHistory(api, P, 1, C);
    expect(calls).toEqual([
      { operation: 'getProperty', input: { params: { propertyId: P }, correlationId: C } },
      {
        operation: 'listServiceHistory',
        input: { params: { propertyId: P }, query: {}, correlationId: C },
      },
    ]);
    expect(answer).toMatchObject({
      ok: true,
      data: { kind: 'list', zone: 'America/Chicago', more: true },
    });
  });

  it('reads up to `pages` pages, following next_after, every time', async () => {
    const { api, calls } = fake([
      wireProperty(),
      historyPage([wireEntry()], WO1),
      historyPage([wireEntry({ work_order_id: WO2 })], null),
    ]);
    const answer = await loadServiceHistory(api, P, 3, C);
    expect(calls.map((call) => call.input.query)).toEqual([undefined, {}, { after: WO1 }]);
    expect(answer).toMatchObject({ ok: true, data: { kind: 'list', more: false } });
    if (answer === 'pending' || !answer.ok || answer.data.kind !== 'list') throw new Error('x');
    expect(answer.data.entries.map((entry) => entry.workOrderId)).toEqual([WO1, WO2]);
  });

  it('passes a failure through unchanged (the screen shows the shared state: 404 hides the page)', async () => {
    const { api } = fake([wireProperty()]);
    expect(await loadServiceHistory(api, P, 1, C)).toEqual({
      ok: false,
      failure: { kind: 'network', correlationId: C },
    });
    // the home's own refusal is the answer, whatever the history said
    const { api: noProperty, calls } = fake([undefined, historyPage([wireEntry()], WO1)]);
    expect(await loadServiceHistory(noProperty, P, 3, C)).toMatchObject({ ok: false });
    expect(calls).toHaveLength(2);
  });

  it('when both reads are refused, the answer about the home is the one given', async () => {
    const refused = (code: string) => ({ ok: false, failure: { kind: 'api', code } });
    const api = {
      call: (operation: string) =>
        Promise.resolve(refused(operation === 'getProperty' ? 'OF_THE_HOME' : 'OF_THE_HISTORY')),
    } as unknown as Pick<ApiClient, 'call'>;
    expect(await loadServiceHistory(api, P, 1, C)).toEqual(refused('OF_THE_HOME'));
  });

  it('an unreadable page is said so, never partly shown', async () => {
    const { api } = fake([wireProperty(), historyPage([wireEntry({ trade_code: 7 })])]);
    expect(await loadServiceHistory(api, P, 1, C)).toEqual({
      ok: true,
      data: { kind: 'unreadable' },
    });
  });
});
