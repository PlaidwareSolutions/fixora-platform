import { describe, expect, test } from 'vitest';

import { observed } from '../commands/operations.test-support.js';
import { createOpenClaimStateReader } from './open-claim-state.js';

/** G-COM-004-3, without a database: the reader never throws and never answers `NONE` on doubt. */
const ID = '5e7d1c2b-3a4f-4b6c-9d8e-000000004003';

function readerOver(
  answer: () => Promise<unknown>,
  transaction: <T>(work: (tx: never) => Promise<T>) => Promise<T> = (work) =>
    work(undefined as never),
) {
  const view = observed();
  const reader = createOpenClaimStateReader({
    database: { transaction },
    logger: view.logger,
    claims: { hasOpenClaim: answer as () => Promise<boolean> },
  });
  return { reader, view };
}

describe('G-COM-004-3: the open claim state reader', () => {
  test('a found claim is OPEN, none is NONE', async () => {
    expect(await readerOver(() => Promise.resolve(true)).reader.stateOf(ID)).toBe('OPEN');
    expect(await readerOver(() => Promise.resolve(false)).reader.stateOf(ID)).toBe('NONE');
  });

  test('a failing read is UNKNOWN and is logged by code, without the work order', async () => {
    const { reader, view } = readerOver(() => Promise.reject(new Error('connection lost ' + ID)));
    expect(await reader.stateOf(ID)).toBe('UNKNOWN');
    const lines = JSON.stringify(view.sink.records);
    expect(lines).toContain('trust_risk.open_claim_state');
    expect(lines).not.toContain(ID);
  });

  test('a refused transaction and an answer that is not a boolean are UNKNOWN', async () => {
    const refused = readerOver(
      () => Promise.resolve(false),
      () => Promise.reject(new Error('pool closed')),
    );
    expect(await refused.reader.stateOf(ID)).toBe('UNKNOWN');
    expect(await readerOver(() => Promise.resolve(undefined)).reader.stateOf(ID)).toBe('UNKNOWN');
  });

  test('a reader without a database is a TypeError at construction', () => {
    const view = observed();
    expect(() => createOpenClaimStateReader({ logger: view.logger } as never)).toThrow(TypeError);
    expect(() => createOpenClaimStateReader(null as never)).toThrow(TypeError);
  });
});
