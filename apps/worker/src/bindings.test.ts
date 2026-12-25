import * as commerce from '@fixora/domain-commerce/application';
import * as identity from '@fixora/domain-customer-identity/application';
import * as ecosystem from '@fixora/domain-ecosystem/application';
import * as engagement from '@fixora/domain-engagement/application';
import * as growth from '@fixora/domain-growth/application';
import * as fulfillment from '@fixora/domain-marketplace-fulfillment/application';
import * as supply from '@fixora/domain-marketplace-supply/application';
import * as serviceExecution from '@fixora/domain-service-execution/application';
import * as idempotency from '@fixora/platform-idempotency';
import * as outbox from '@fixora/platform-outbox';
import { createRecordingTransaction } from '@fixora/platform-outbox/testing';
import {
  MAX_RETENTION_BATCH_SIZE,
  RETENTION_CLASSES,
  RETENTION_EXPIRY_ACTOR_KEY,
  type RetentionOperation,
  activeRetentionClasses,
  validateRetentionBindings,
  validateRetentionRegistry,
} from '@fixora/platform-retention';
import { systemActorId } from '@fixora/platform-events';
import { describe, expect, expectTypeOf, test } from 'vitest';

import { DEFAULT_WORKER_RETENTION, RETENTION_BINDINGS } from './bootstrap.js';
import { activeRetentionBindings } from './retention.js';

/** The owner packages whose exports the registry names, by the registry's `owner`. */
const OWNER_EXPORTS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  '@fixora/domain-commerce': commerce,
  '@fixora/domain-customer-identity': identity,
  '@fixora/domain-ecosystem': ecosystem,
  '@fixora/domain-engagement': engagement,
  '@fixora/domain-growth': growth,
  '@fixora/domain-marketplace-fulfillment': fulfillment,
  '@fixora/domain-marketplace-supply': supply,
  '@fixora/domain-service-execution': serviceExecution,
  '@fixora/platform-idempotency': idempotency,
  '@fixora/platform-outbox': outbox,
};

const actor = { type: 'system' as const, id: systemActorId(RETENTION_EXPIRY_ACTOR_KEY) };
const asOf = new Date('2026-11-02T12:00:00.000Z');
const cutoff = new Date('2026-10-03T12:00:00.000Z');

describe('fixora-worker retention bindings (FIX-DATA-007 AC-01, D2, D4)', () => {
  test('AC-01: each active class is bound to exactly the export its registry entry names in its owner package', () => {
    const active = activeRetentionClasses(RETENTION_CLASSES);
    expect(active.map((entry) => entry.id)).toEqual([
      'http-idempotency-key',
      'delivered-outbox-event',
      'resolved-job-failure',
      'consumer-dedupe-marker',
      'supply-aggregate-operation',
      'fulfillment-aggregate-operation',
      'webhook-receipt-marker', // G-COM-006-2
      'identity-privacy-export',
      'service-aggregate-operation', // FIX-SVC-004 D-12
      'commerce-aggregate-operation', // FIX-COM-004 Part 4
      'engagement-aggregate-operation', // FIX-ENG-004 D-13
      'ecosystem-aggregate-operation', // FIX-ECO-002 D-16
      'growth-aggregate-operation', // FIX-GROW-004 D-14
    ]);
    expect(Object.keys(RETENTION_BINDINGS).sort()).toEqual(active.map((entry) => entry.id).sort());
    for (const entry of active) {
      const owner = OWNER_EXPORTS[entry.owner];
      expect(owner, `owner package ${entry.owner}`).toBeDefined();
      expect(owner?.[entry.operation], `${entry.owner} exports ${entry.operation}`).toBeDefined();
      expect(RETENTION_BINDINGS[entry.id]).toBe(owner?.[entry.operation]);
    }
  });

  test('D2: the real registry and bindings give no finding; no deferred class is bound', () => {
    expect(validateRetentionRegistry(RETENTION_CLASSES)).toEqual([]);
    expect(validateRetentionBindings(RETENTION_CLASSES, RETENTION_BINDINGS)).toEqual([]);
    for (const entry of RETENTION_CLASSES.filter((c) => c.status === 'deferred')) {
      expect(Object.hasOwn(RETENTION_BINDINGS, entry.id)).toBe(false);
    }
    expect(DEFAULT_WORKER_RETENTION).toEqual({
      registry: RETENTION_CLASSES,
      bindings: RETENTION_BINDINGS,
    });
    expect(Object.isFrozen(RETENTION_BINDINGS)).toBe(true);
  });

  test('Ops Fallback: a binding for a class the registry marks deferred is left out; one for an unknown id is kept and reported', () => {
    const [first, ...rest] = RETENTION_CLASSES;
    if (first?.status !== 'active') throw new Error('the first class must be active');
    const deferredFirst = [
      {
        id: first.id,
        owner: first.owner,
        table: first.table,
        classification: first.classification,
        description: first.description,
        status: 'deferred' as const,
        reason: 'stopped by a reviewed registry change',
        blockedBy: 'a test',
      },
      ...rest,
    ];
    const operation = RETENTION_BINDINGS[first.id];
    if (operation === undefined) throw new Error('the first class must be bound');
    const unknown = { 'not-a-class': operation };
    const bound = activeRetentionBindings(deferredFirst, { ...RETENTION_BINDINGS, ...unknown });
    expect(Object.keys(bound).sort()).toEqual(
      [...Object.keys(RETENTION_BINDINGS).filter((id) => id !== first.id), 'not-a-class'].sort(),
    );
    expect(Object.isFrozen(bound)).toBe(true);
    expect(validateRetentionBindings(deferredFirst, bound)).toEqual([
      { code: 'RETENTION_BINDING_UNKNOWN', classId: 'not-a-class' },
    ]);
    expect(activeRetentionBindings(RETENTION_CLASSES, RETENTION_BINDINGS)).toEqual(
      RETENTION_BINDINGS,
    );
  });

  test("D4: the outbox's structural ExpiryOperation is the retention contract in both directions", () => {
    expectTypeOf<outbox.ExpiryOperation>().toExtend<RetentionOperation>();
    expectTypeOf<RetentionOperation>().toExtend<outbox.ExpiryOperation>();
    expectTypeOf<outbox.ExpiryInput>().toEqualTypeOf<Parameters<RetentionOperation['expire']>[1]>();
    expectTypeOf<outbox.ExpiryWindowInput>().toEqualTypeOf<
      Parameters<RetentionOperation['oldestOverdue']>[1]
    >();
  });

  test.each(Object.entries(RETENTION_BINDINGS))(
    'D4: %s accepts the batch limit of the retention contract and refuses one row more',
    async (_id, operation) => {
      const { tx, calls } = createRecordingTransaction();
      await expect(
        operation.expire(tx, { actor, asOf, cutoff, batchSize: MAX_RETENTION_BATCH_SIZE }),
      ).resolves.toEqual({ deleted: 0 });
      const before = calls.length;
      expect(before).toBeGreaterThan(0);
      await expect(
        operation.expire(tx, { actor, asOf, cutoff, batchSize: MAX_RETENTION_BATCH_SIZE + 1 }),
      ).rejects.toThrow(TypeError);
      expect(calls.length).toBe(before);
    },
  );
});
