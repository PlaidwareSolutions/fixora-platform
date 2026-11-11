import { SYSTEM_ACTORS, systemActorId } from '@fixora/platform-events';
import { NOOP_TELEMETRY, createLogger, createMemorySink } from '@fixora/platform-observability';
import { describe, expect, test, vi } from 'vitest';

import {
  DELETION_REQUESTED_CONSUMER,
  DELETION_SWEEP_ACTOR_KEY,
  createDeletionRequestedConsumer,
  recordDeletionRequest,
  runDeletionSweep,
} from './deletion-protocol.js';

/**
 * FIX-DIAG-008 (ADR-0017 phase 2): the refusals that happen before any statement. The behaviour on
 * a real database is `apps/worker/src/deletion-protocol.integration.test.ts`.
 */
const logger = createLogger({
  identity: { service_name: 'fixora-worker', service_version: 'test', environment: 'development' },
  sink: createMemorySink(),
  level: 'debug',
});
const outbox = { append: vi.fn() };
const deps = { outbox, logger, telemetry: NOOP_TELEMETRY };
const tx = { query: vi.fn() } as never;
const sweepActor = { type: 'system', id: systemActorId(DELETION_SWEEP_ACTOR_KEY, SYSTEM_ACTORS) };

describe('the Trust & Risk deletion protocol refusals', () => {
  test('an actor other than the registered one is refused with a TypeError before any statement', async () => {
    for (const actor of [
      undefined,
      { type: 'user', id: '0b8f2c3e-5d1a-4f6b-9c7d-2e4a6b8c0d1e' },
      { type: 'system', id: systemActorId(DELETION_SWEEP_ACTOR_KEY, SYSTEM_ACTORS) }, // the sweep is not the consumer
    ]) {
      await expect(
        recordDeletionRequest(deps, tx, {
          actor,
          intentId: '6b1d3e5f-2a4b-4c6d-8e0f-000000008001',
          generation: 1,
          sourceDomain: 'diagnosis-ai',
          userId: '3a1b2c3d-4e5f-4a6b-8c9d-000000008002',
          requestedAt: new Date(),
        }),
      ).rejects.toThrow(TypeError);
    }
    await expect(
      runDeletionSweep(deps, tx, {
        actor: { type: 'system', id: systemActorId(DELETION_REQUESTED_CONSUMER, SYSTEM_ACTORS) },
        asOf: new Date(),
        batchSize: 1,
      }),
    ).rejects.toThrow(TypeError);
    expect((tx as unknown as { query: ReturnType<typeof vi.fn> }).query).not.toHaveBeenCalled();
    expect(outbox.append).not.toHaveBeenCalled();
  });

  test('the sweep refuses an invalid instant or batch before any statement', async () => {
    await expect(
      runDeletionSweep(deps, tx, { actor: sweepActor, asOf: new Date('nope'), batchSize: 1 }),
    ).rejects.toThrow(TypeError);
    await expect(
      runDeletionSweep(deps, tx, { actor: sweepActor, asOf: new Date(), batchSize: 0 }),
    ).rejects.toThrow(TypeError);
  });

  test('the consumer refuses a malformed payload and names the event it reads', async () => {
    const consumer = createDeletionRequestedConsumer(deps);
    expect(consumer.name).toBe('trust-risk.deletion-requested');
    expect(consumer.eventType).toBe('fixora.diagnosis_ai.diagnosis_media_deletion_requested');
    await expect(
      consumer.handle(tx, {
        payload: { intent_id: 'not-a-uuid' },
        metadata: { producer: 'x' },
      } as never),
    ).rejects.toThrow(TypeError);
  });
});
