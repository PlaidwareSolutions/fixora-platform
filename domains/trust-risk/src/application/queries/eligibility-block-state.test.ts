import { describe, expect, test } from 'vitest';

import { observed } from '../commands/operations.test-support.js';
import { createEligibilityBlockStateReader, isBlockClear } from './eligibility-block-state.js';

/*
 * FIX-RISK-010 decisions D-9 and D-14 (Constitution section 12), without a database: the reader maps
 * every outcome to CLEAR, BLOCKED or UNKNOWN and never throws, and only the literal CLEAR passes the
 * gate. A rejected, hanging-then-failing, malformed or empty read is UNKNOWN, never CLEAR.
 */

const ID = '5e7d1c2b-3a4f-4b6c-9d8e-000000005121';
const SUBJECTS = [
  { type: 'technician', id: ID },
  { type: 'contractor', id: ID },
];

function readerOver(
  reasons: () => Promise<readonly string[]>,
  database: { transaction: <T>(work: (tx: never) => Promise<T>) => Promise<T> } = {
    transaction: (work) => work(undefined as never),
  },
) {
  const view = observed();
  const reader = createEligibilityBlockStateReader({
    database,
    logger: view.logger,
    blocks: { activeReasonCodes: () => reasons() },
  });
  return { reader, view };
}

describe('FIX-RISK-010 the block state reader', () => {
  test('only the literal CLEAR passes the gate (BLOCKED and UNKNOWN both refuse)', () => {
    expect(isBlockClear('CLEAR')).toBe(true);
    for (const value of ['BLOCKED', 'UNKNOWN', 'clear', '', undefined, null, true, 1, {}]) {
      expect(isBlockClear(value)).toBe(false);
    }
  });

  test('no active block is CLEAR with no reason codes', async () => {
    const { reader } = readerOver(() => Promise.resolve([]));
    expect(await reader.stateOf({ subjects: SUBJECTS })).toEqual({
      state: 'CLEAR',
      reasonCodes: [],
    });
  });

  test('an active block is BLOCKED and names its closed reason codes', async () => {
    const { reader } = readerOver(() =>
      Promise.resolve(['CREDENTIAL_EXPIRED', 'INSURANCE_EXPIRED']),
    );
    const result = await reader.stateOf({ subjects: SUBJECTS });
    expect(result).toEqual({
      state: 'BLOCKED',
      reasonCodes: ['CREDENTIAL_EXPIRED', 'INSURANCE_EXPIRED'],
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(isBlockClear(result.state)).toBe(false);
  });

  test('a failing read is UNKNOWN, never CLEAR, and is logged by code without the subject', async () => {
    const { reader, view } = readerOver(() => Promise.reject(new Error('connection lost ' + ID)));
    const result = await reader.stateOf({ subjects: SUBJECTS });
    expect(result).toEqual({ state: 'UNKNOWN', reasonCodes: [] });
    expect(isBlockClear(result.state)).toBe(false);
    const lines = JSON.stringify(view.sink.records);
    expect(lines).toContain('trust_risk.eligibility_block_state');
    expect(lines).not.toContain(ID);
  });

  test('a database that refuses the transaction is UNKNOWN', async () => {
    const { reader } = readerOver(() => Promise.resolve([]), {
      transaction: () => Promise.reject(new Error('pool closed')),
    });
    expect((await reader.stateOf({ subjects: SUBJECTS })).state).toBe('UNKNOWN');
  });

  test.each([
    ['no request', undefined],
    ['no subjects', { subjects: [] }],
    ['subjects that are not a list', { subjects: 'technician' }],
    ['five subjects', { subjects: Array.from({ length: 5 }, () => SUBJECTS[0]) }],
    ['an unknown subject type', { subjects: [{ type: 'household', id: ID }] }],
    ['a subject id that is not a uuid', { subjects: [{ type: 'technician', id: 'tech-1' }] }],
    ['a subject that is not an object', { subjects: ['technician'] }],
  ])('%s is UNKNOWN, and the read is not even attempted', async (_name, request) => {
    let attempted = false;
    const { reader } = readerOver(() => {
      attempted = true;
      return Promise.resolve([]);
    });
    expect(await reader.stateOf(request as never)).toEqual({ state: 'UNKNOWN', reasonCodes: [] });
    expect(attempted).toBe(false);
  });

  test('a reader without a database is a TypeError at construction', () => {
    const view = observed();
    expect(() => createEligibilityBlockStateReader({ logger: view.logger } as never)).toThrow(
      TypeError,
    );
    expect(() => createEligibilityBlockStateReader(null as never)).toThrow(TypeError);
  });

  test('the answer carries nothing a ranking could add to: no number, weight or rank', async () => {
    const { reader } = readerOver(() => Promise.resolve(['MANUAL_STAFF_BLOCK']));
    const result = await reader.stateOf({ subjects: SUBJECTS });
    expect(Object.keys(result).sort()).toEqual(['reasonCodes', 'state']);
    expect(typeof result.state).toBe('string');
    expect(result.reasonCodes.every((code) => typeof code === 'string')).toBe(true);
  });
});
