import { describe, expect, test } from 'vitest';

import {
  PAYER,
  PRICE_1,
  payment,
  payout,
} from '../../domain/state-machines/fixtures.test-support.js';
import { requestAuthorization } from '../../domain/state-machines/payment-operations.js';
import { placePayoutHold } from '../../domain/state-machines/payout-operations.js';
import { paymentRepository } from './payment-repository.js';
import { payoutRepository } from './payout-repository.js';

/**
 * FIX-COM-003 decision D-21 (review M3): a save takes only a change a state-machine operation
 * returned. A hand-made change, a copy of a minted one or an altered one is a `TypeError` before any
 * statement reaches the database (the fake transaction records every statement).
 */
function fakeTransaction() {
  const statements: string[] = [];
  return {
    statements,
    tx: {
      query: (sql: string) => {
        statements.push(sql);
        return Promise.resolve({ rows: [], rowCount: 0 });
      },
    } as never,
  };
}

describe('the repositories save only minted changes (D-21)', () => {
  test('a hand-made payment or payout change is refused before any statement', async () => {
    const { tx, statements } = fakeTransaction();
    const p = payment('CAPTURE_PENDING');
    await expect(
      paymentRepository.savePayment(tx, {
        id: p.id,
        version: 4,
        from: 'CAPTURE_PENDING',
        state: 'CAPTURED',
      }),
    ).rejects.toThrow(/change must be a change a state-machine operation returned/);
    const o = payout('RELEASED');
    await expect(
      payoutRepository.savePayout(tx, { id: o.id, version: 2, from: 'RELEASED', state: 'PAID' }),
    ).rejects.toThrow(/change must be a change a state-machine operation returned/);
    expect(statements).toEqual([]);
  });

  test('a copy of a minted change is refused, and a minted change cannot be altered', async () => {
    const { tx, statements } = fakeTransaction();
    const { change } = requestAuthorization(payment('CREATED'), {
      actor: PAYER,
      approvedPrice: PRICE_1,
    });
    await expect(paymentRepository.savePayment(tx, { ...change })).rejects.toThrow(TypeError);
    await expect(
      paymentRepository.savePayment(tx, { ...change, state: 'CAPTURED' }),
    ).rejects.toThrow(TypeError);
    expect(() => {
      (change as { state: string }).state = 'CAPTURED';
    }).toThrow(TypeError);
    expect(statements).toEqual([]);
  });

  test('a minted change reaches the database, with its from-state in the statement', async () => {
    const { tx, statements } = fakeTransaction();
    const { change } = placePayoutHold(payout('ELIGIBLE'));
    // the fake returns no row, so the save reports the payout missing after its statements
    await expect(payoutRepository.savePayout(tx, change)).rejects.toMatchObject({
      code: 'COMMERCE_PAYOUT_NOT_FOUND',
    });
    expect(statements[0]).toMatch(/AND state = \$5/);
  });
});
