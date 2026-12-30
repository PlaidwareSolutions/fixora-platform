import { randomUUID } from 'node:crypto';

import type { Transaction } from '@fixora/platform-database';
import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import type { Outbox } from '@fixora/platform-outbox';
import { describe, expect, test } from 'vitest';

import type {
  WaitlistDeletionIntent,
  WaitlistDeletionRepository,
} from '../../infrastructure/repositories/waitlist-deletion-repository.js';
import {
  ACCOUNT_DELETED_CONSUMER,
  CONSENT_WITHDRAWN_CONSUMER,
  DELETION_REOPENED_CONSUMER,
  HARD_DELETE_ACTOR_KEY,
} from '../../domain/value-objects/waitlist-deletion.js';
import {
  recordAccountDeletionIntent,
  recordConsentWithdrawalIntent,
  reopenIntent,
  runWaitlistHardDeletePass,
} from './waitlist-deletion-operations.js';
import { waitlistDeletionRequestedEvent } from './waitlist-deletion-events.js';

const TX = {
  query: () => Promise.reject(new Error('no statement expected')),
} as unknown as Transaction;
const actor = (key: string) => ({ type: 'system' as const, id: systemActorId(key, SYSTEM_ACTORS) });
const intent: WaitlistDeletionIntent = Object.freeze({
  id: randomUUID(),
  userId: randomUUID(),
  reason: 'CONSENT_WITHDRAWN',
  generation: 1,
  state: 'REQUESTED',
  requestedAt: new Date('2027-01-01T00:00:00Z'),
  entriesCutoffAt: new Date('2027-01-01T00:00:00Z'),
  windowEndsAt: null,
  version: 1,
});
const NO_REPOSITORY = {
  recordIntent: () => Promise.reject(new Error('the repository must not be reached')),
} as unknown as WaitlistDeletionRepository;
const outbox = {
  append: () => Promise.reject(new Error('no event expected')),
} as unknown as Outbox;

describe('FIX-HOME-007 waitlist deletion operations (unit)', () => {
  test.each(['media_capture', 'voice_input'])(
    'a consent type other than the waitlist consent is skipped before any statement (AC-12): %s',
    async (consentType) => {
      const result = await recordConsentWithdrawalIntent(
        { outbox, repository: NO_REPOSITORY },
        TX,
        {
          actor: actor(CONSENT_WITHDRAWN_CONSUMER),
          userId: randomUUID(),
          consentType,
          requestedAt: new Date(),
          entriesCutoffAt: new Date(),
        },
      );
      expect(result).toBe('skipped');
    },
  );

  test('an actor other than the registered consumer is refused before any statement', async () => {
    await expect(
      recordAccountDeletionIntent({ outbox, repository: NO_REPOSITORY }, TX, {
        actor: actor(CONSENT_WITHDRAWN_CONSUMER), // registered, but not this operation's actor
        userId: randomUUID(),
        requestedAt: new Date(),
        entriesCutoffAt: new Date(),
      }),
    ).rejects.toThrow(TypeError);
    await expect(
      recordAccountDeletionIntent({ outbox, repository: NO_REPOSITORY }, TX, {
        actor: { type: 'user', id: randomUUID() },
        userId: randomUUID(),
        requestedAt: new Date(),
        entriesCutoffAt: new Date(),
      }),
    ).rejects.toThrow(TypeError);
    await expect(
      recordAccountDeletionIntent({ outbox, repository: NO_REPOSITORY }, TX, {
        actor: actor(ACCOUNT_DELETED_CONSUMER),
        userId: 'not-a-uuid',
        requestedAt: new Date(),
        entriesCutoffAt: new Date(),
      }),
    ).rejects.toThrow(TypeError);
  });

  test('the hard-delete pass accepts only its own actor and a positive batch size', async () => {
    const runtime = {
      outbox,
      repository: NO_REPOSITORY,
      database: { transaction: () => Promise.reject(new Error('no transaction expected')) },
    };
    await expect(
      runWaitlistHardDeletePass(runtime, {
        actor: actor(ACCOUNT_DELETED_CONSUMER),
        batchSize: 10,
      }),
    ).rejects.toThrow(TypeError);
    await expect(
      runWaitlistHardDeletePass(runtime, { actor: actor(HARD_DELETE_ACTOR_KEY), batchSize: 0 }),
    ).rejects.toThrow(TypeError);
  });

  test('the intent event carries identifiers and closed values only', () => {
    const event = waitlistDeletionRequestedEvent(actor(ACCOUNT_DELETED_CONSUMER), intent);
    expect(event.event_type).toBe('fixora.home_intelligence.home_waitlist_deletion_requested');
    expect(Object.keys(event.payload).sort()).toEqual([
      'generation',
      'intent_id',
      'reason',
      'requested_at',
      'user_id',
    ]);
    expect(() =>
      waitlistDeletionRequestedEvent(actor(ACCOUNT_DELETED_CONSUMER), { ...intent, userId: null }),
    ).toThrow(TypeError);
  });

  test('a re-open that overtakes its veto is a typed retryable refusal, not a plain error (M-minor 1)', async () => {
    const repository = {
      reopen: () => Promise.resolve(undefined),
      findIntent: () => Promise.resolve({ ...intent, state: 'REQUESTED' as const }),
    } as unknown as WaitlistDeletionRepository;
    const failure = await reopenIntent({ outbox, repository }, TX, {
      actor: actor(DELETION_REOPENED_CONSUMER),
      intentId: intent.id,
      generation: 1,
      requestedAt: new Date(),
    }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({
      code: 'HOME_WAITLIST_DELETION_OUT_OF_ORDER',
      retryable: true,
    });
  });
});
