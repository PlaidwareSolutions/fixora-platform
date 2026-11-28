import type { ApiClient } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { C, choicesAnswer } from './fixtures.test-support';
import { loadChoices } from './load';

function fake(answer: unknown, ok = true) {
  const calls: { operation: string; input: Record<string, unknown> }[] = [];
  const api = {
    call: (operation: string, input: Record<string, unknown>) => {
      calls.push({ operation, input });
      return Promise.resolve(
        ok
          ? { ok: true, status: 200, data: answer, replayed: false, correlationId: C }
          : { ok: false, failure: { kind: 'network', correlationId: C } },
      );
    },
  } as unknown as Pick<ApiClient, 'call'>;
  return { api, calls };
}

describe('FIX-HO-017 Part 2 D-19, D-22: the one read', () => {
  it('is one getCommunicationPreferences with the correlation and the signal, parsed', async () => {
    const { api, calls } = fake(choicesAnswer());
    const signal = new AbortController().signal;
    const answer = await loadChoices(api, C, signal);
    expect(calls).toEqual([
      { operation: 'getCommunicationPreferences', input: { correlationId: C, signal } },
    ]);
    expect(answer).toMatchObject({ ok: true, data: { kind: 'choices' } });
  });

  it('a failure is returned as it is', async () => {
    const { api } = fake(undefined, false);
    expect(await loadChoices(api, C)).toEqual({
      ok: false,
      failure: { kind: 'network', correlationId: C },
    });
  });
});
