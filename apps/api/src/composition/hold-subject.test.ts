import { describe, expect, test } from 'vitest';

import { REFUSING_HOLD_SUBJECT, createHoldSubjectReader } from './hold-subject.js';

const ID = '3a3a3a3a-3a4b-4c5d-8e6f-7a8b9c0d1e2f';

function reader(answer: () => Promise<boolean>) {
  const calls: string[] = [];
  const ask = (owner: string) => (id: string) => {
    calls.push(`${owner} ${id}`);
    return answer();
  };
  return {
    calls,
    read: createHoldSubjectReader({ userExists: ask('user') }, { propertyExists: ask('property') }),
  };
}

describe('createHoldSubjectReader (FIX-RISK-005)', () => {
  test('each kind is asked of its owning domain only, and the answer is passed on', async () => {
    for (const type of ['user', 'property'] as const) {
      for (const answer of [true, false]) {
        const { calls, read } = reader(() => Promise.resolve(answer));
        expect(await read({ type, id: ID })).toBe(answer);
        expect(calls).toEqual([`${type} ${ID}`]);
      }
    }
  });

  test('a failed read rejects, so the route fails closed; both facades are required', async () => {
    const { read } = reader(() => Promise.reject(new Error('down')));
    await expect(read({ type: 'user', id: ID })).rejects.toThrow('down');
    await expect(read({ type: 'property', id: ID })).rejects.toThrow('down');
    await expect(REFUSING_HOLD_SUBJECT({ type: 'user', id: ID })).rejects.toThrow();
    expect(() => createHoldSubjectReader({} as never, {} as never)).toThrow(TypeError);
  });
});
