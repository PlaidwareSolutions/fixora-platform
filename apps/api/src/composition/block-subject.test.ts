import { describe, expect, test } from 'vitest';

import { REFUSING_BLOCK_SUBJECT, createBlockSubjectReader } from './block-subject.js';

/**
 * FIX-RISK-014 D-4: the subject read of the staff block route. A technician exists when Supply
 * answers its affiliation, a contractor when Supply says so; a failed read rejects (the route fails
 * closed) and the stub of the route table always rejects.
 */
const ID = '3a3a3a3a-3a4b-4c5d-8e6f-7a8b9c0d1e2f';

function supply(affiliation: unknown, exists: unknown) {
  const calls: string[] = [];
  return {
    calls,
    facade: {
      technicianAffiliation: (id: string) => {
        calls.push(`technician ${id}`);
        return affiliation instanceof Error
          ? Promise.reject(affiliation)
          : Promise.resolve(affiliation);
      },
      contractorExists: (id: string) => {
        calls.push(`contractor ${id}`);
        return exists instanceof Error ? Promise.reject(exists) : Promise.resolve(exists);
      },
    } as never,
  };
}

describe('createBlockSubjectReader (FIX-RISK-014 D-4)', () => {
  test('a technician is known when Supply answers its affiliation, unknown when it answers null', async () => {
    const known = supply({ contractorId: ID, userId: null }, false);
    expect(await createBlockSubjectReader(known.facade)({ type: 'technician', id: ID })).toBe(true);
    expect(known.calls).toEqual([`technician ${ID}`]);
    const unknown = supply(null, true);
    expect(await createBlockSubjectReader(unknown.facade)({ type: 'technician', id: ID })).toBe(
      false,
    );
  });

  test("a contractor is Supply's answer, passed on as given (the route refuses a non-boolean)", async () => {
    for (const [answer, expected] of [
      [true, true],
      [false, false],
      ['yes', 'yes'],
    ] as const) {
      const fixture = supply(null, answer);
      expect(
        await createBlockSubjectReader(fixture.facade)({ type: 'contractor', id: ID }),
        String(answer),
      ).toBe(expected);
      expect(fixture.calls).toEqual([`contractor ${ID}`]);
    }
  });

  test('a failed read rejects, so the route fails closed', async () => {
    const down = supply(new Error('supply is down'), new Error('supply is down'));
    const read = createBlockSubjectReader(down.facade);
    await expect(read({ type: 'technician', id: ID })).rejects.toThrow('supply is down');
    await expect(read({ type: 'contractor', id: ID })).rejects.toThrow('supply is down');
    await expect(REFUSING_BLOCK_SUBJECT({ type: 'technician', id: ID })).rejects.toThrow();
  });

  test('the facade is required', () => {
    expect(() => createBlockSubjectReader({} as never)).toThrow(TypeError);
  });
});
