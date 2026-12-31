import type { Transaction } from '@fixora/platform-database';
import * as testing from '@fixora/platform-database/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { newId, useTestDatabase } from '../../infrastructure/repositories/commerce.test-support.js';
import { consumedFactRepository } from '../../infrastructure/repositories/consumed-fact-repository.js';
import { readOnce } from './read-once.js';

/** `readOnce` against the database: what it may leave unseen, and what it must see. */
describe('G-COM-005-56: a read that runs once in a judgement', () => {
  const { inTx } = useTestDatabase(testing, { beforeAll, afterAll });

  const place = (tx: Transaction) =>
    consumedFactRepository.placeClaimHold(tx, {
      claimId: newId(),
      workOrderId: newId(),
      serviceRequestId: newId(),
      eventId: newId(),
      at: new Date('2026-12-31T08:00:00.000Z'),
    });
  const held = async (tx: Transaction): Promise<number> =>
    (await tx.query('SELECT 1 FROM commerce.payout_claim_holds')).rows.length;

  test('news of somebody else is seen once the judgement took a lock, and by the next one', async () => {
    await inTx(async (tx) => {
      const reading = readOnce(tx);
      const before = await held(reading);
      await inTx(place);
      // committed in between: the answer stays the one of the first read
      expect(await held(reading)).toBe(before);
      await reading.query("SELECT pg_advisory_xact_lock(hashtextextended('read-once.test', 0))");
      expect(await held(reading)).toBe(before + 1);
      await inTx(place);
      expect(await held(readOnce(tx))).toBe(before + 2);
    });
  });

  test('its own write is seen at once', async () => {
    await inTx(async (tx) => {
      const reading = readOnce(tx);
      const before = await held(reading);
      await place(reading);
      expect(await held(reading)).toBe(before + 1);
    });
  });
});
