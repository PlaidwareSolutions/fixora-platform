import type { EventEnvelope } from '@fixora/event-types';
import type { Transaction } from '@fixora/platform-database';
import { describe, expect, test } from 'vitest';

import { CLAIM_OPENED_CONSUMER, createClaimOpenedConsumer } from './claim-opened-consumer.js';

/**
 * FIX-RISK-009 decision D-13 (W6-C6): Supply's CLAIM_OPENED consumer is declared for version 1 of the
 * Trust & Risk event and reads nothing: a transaction and an envelope whose every property throws on
 * access are left untouched, and the answer is `skipped`.
 */

function trap(label: string): object {
  return new Proxy(
    {},
    {
      get(_target, property) {
        if (property === 'then') return undefined;
        throw new Error(`${label}.${String(property)} was read`);
      },
    },
  );
}

describe('FIX-RISK-009 D-13: supply.claim-opened', () => {
  test('is declared for version 1 of fixora.trust_risk.claim_opened', () => {
    const consumer = createClaimOpenedConsumer();
    expect([consumer.name, consumer.eventType, consumer.versions]).toEqual([
      CLAIM_OPENED_CONSUMER,
      'fixora.trust_risk.claim_opened',
      [1],
    ]);
    expect(CLAIM_OPENED_CONSUMER).toBe('supply.claim-opened');
    expect(Object.isFrozen(consumer)).toBe(true);
  });

  test('reads no field of the transaction or the event and reports skipped', async () => {
    const consumer = createClaimOpenedConsumer();
    await expect(
      consumer.handle(trap('tx') as Transaction, trap('event') as EventEnvelope),
    ).resolves.toBe('skipped');
  });
});
