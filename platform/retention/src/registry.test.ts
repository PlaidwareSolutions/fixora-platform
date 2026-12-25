import { describe, expect, test } from 'vitest';

import * as entry from './index.js';
import type { RetentionOperation } from './operation.js';
import {
  RETENTION_CLASSES,
  type RetentionRegistry,
  activeRetentionClass,
  activeRetentionClasses,
} from './registry.js';
import {
  RETENTION_FINDING_CODES,
  RetentionRegistryError,
  formatRetentionFinding,
  validateRetentionBindings,
  validateRetentionBudget,
  validateRetentionRegistry,
} from './validate.js';

/** A registry document as a test writes it, unchecked by the types, as a bad one would arrive. */
const registryOf = (...entries: readonly unknown[]): RetentionRegistry =>
  entries as unknown as RetentionRegistry;

const ACTIVE = {
  id: 'test-class',
  owner: '@fixora/test',
  table: 'operations.test_rows',
  classification: 'INTERNAL',
  description: 'A test class.',
  status: 'active',
  window: { days: 30 },
  source: 'FD-14 statement 8',
  sourceText: 'kept 30 days',
  operation: 'TEST_RETENTION',
};
const DEFERRED = {
  id: 'test-deferred',
  owner: '@fixora/test',
  table: 'operations.test_markers',
  classification: 'INTERNAL',
  description: 'A deferred test class.',
  status: 'deferred',
  reason: 'No decided window.',
  blockedBy: 'a later decision',
};
const without = (record: Record<string, unknown>, key: string) =>
  Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));

const operation: RetentionOperation = {
  expire: () => Promise.resolve({ deleted: 0 }),
  oldestOverdue: () => Promise.resolve(null),
};
const realBindings = Object.fromEntries(
  activeRetentionClasses().map((active) => [active.id, operation]),
);

describe('the retention registry (FIX-DATA-007 D2)', () => {
  test('the real registry and the bindings of every active class are accepted; it is frozen', () => {
    expect(validateRetentionRegistry(RETENTION_CLASSES)).toEqual([]);
    expect(validateRetentionBindings(RETENTION_CLASSES, realBindings)).toEqual([]);
    expect(Object.isFrozen(RETENTION_CLASSES)).toBe(true);
    for (const retentionClass of RETENTION_CLASSES) {
      expect(Object.isFrozen(retentionClass)).toBe(true);
      if (retentionClass.status === 'active')
        expect(Object.isFrozen(retentionClass.window)).toBe(true);
    }
    expect(validateRetentionRegistry(registryOf(ACTIVE, DEFERRED))).toEqual([]);
  });

  test('AC-02: each rule refuses with its code and the class id, never a value', () => {
    const cases: [string, RetentionRegistry, unknown[]][] = [
      [
        'a duplicate id',
        registryOf(ACTIVE, { ...ACTIVE }),
        [{ code: 'RETENTION_CLASS_DUPLICATE', classId: 'test-class', index: 1 }],
      ],
      [
        'an id that is not kebab-case',
        registryOf({ ...ACTIVE, id: 'Test.Class secret' }),
        [{ code: 'RETENTION_CLASS_ID_INVALID', index: 0 }],
      ],
      [
        'an over-long id',
        registryOf({ ...ACTIVE, id: `a${'-b'.repeat(40)}` }),
        [{ code: 'RETENTION_CLASS_ID_INVALID', index: 0 }],
      ],
      [
        'an active class without source',
        registryOf(without(ACTIVE, 'source')),
        [{ code: 'RETENTION_SOURCE_MISSING', classId: 'test-class', index: 0 }],
      ],
      [
        'an active class with blank quoted words',
        registryOf({ ...ACTIVE, sourceText: '  ' }),
        [{ code: 'RETENTION_SOURCE_MISSING', classId: 'test-class', index: 0 }],
      ],
      [
        'an active class without operation',
        registryOf(without(ACTIVE, 'operation')),
        [{ code: 'RETENTION_OPERATION_MISSING', classId: 'test-class', index: 0 }],
      ],
      [
        'a zero window',
        registryOf({ ...ACTIVE, window: { days: 0 } }),
        [{ code: 'RETENTION_WINDOW_INVALID', classId: 'test-class', index: 0 }],
      ],
      [
        'a negative window',
        registryOf({ ...ACTIVE, window: { years: -1 } }),
        [{ code: 'RETENTION_WINDOW_INVALID', classId: 'test-class', index: 0 }],
      ],
      [
        'a fractional window',
        registryOf({ ...ACTIVE, window: { days: 1.5 } }),
        [{ code: 'RETENTION_WINDOW_INVALID', classId: 'test-class', index: 0 }],
      ],
      [
        'a window of two units or another unit',
        registryOf(
          { ...ACTIVE, window: { days: 1, years: 1 } },
          {
            ...ACTIVE,
            id: 'test-other',
            window: { months: 1 },
          },
        ),
        [
          { code: 'RETENTION_WINDOW_INVALID', classId: 'test-class', index: 0 },
          { code: 'RETENTION_WINDOW_INVALID', classId: 'test-other', index: 1 },
        ],
      ],
      [
        'an active class without a window',
        registryOf(without(ACTIVE, 'window')),
        [{ code: 'RETENTION_WINDOW_INVALID', classId: 'test-class', index: 0 }],
      ],
      [
        'a deferred class without reason',
        registryOf(without(DEFERRED, 'reason')),
        [{ code: 'RETENTION_DEFERRED_REASON_MISSING', classId: 'test-deferred', index: 0 }],
      ],
      [
        'a deferred class without its blocking decision',
        registryOf({ ...DEFERRED, blockedBy: '' }),
        [{ code: 'RETENTION_DEFERRED_REASON_MISSING', classId: 'test-deferred', index: 0 }],
      ],
      [
        'an unknown classification',
        registryOf({ ...ACTIVE, classification: 'SECRET' }),
        [{ code: 'RETENTION_CLASSIFICATION_INVALID', classId: 'test-class', index: 0 }],
      ],
      [
        'an unknown status',
        registryOf({ ...ACTIVE, status: 'paused' }),
        [{ code: 'RETENTION_STATUS_INVALID', classId: 'test-class', index: 0 }],
      ],
      [
        'a blank owner',
        registryOf({ ...ACTIVE, owner: '' }),
        [{ code: 'RETENTION_OWNER_MISSING', classId: 'test-class', index: 0 }],
      ],
      [
        'an entry that is not an object',
        registryOf(null),
        [
          { code: 'RETENTION_CLASS_ID_INVALID', index: 0 },
          { code: 'RETENTION_OWNER_MISSING', index: 0 },
          { code: 'RETENTION_CLASSIFICATION_INVALID', index: 0 },
          { code: 'RETENTION_STATUS_INVALID', index: 0 },
        ],
      ],
    ];
    const seen = new Set<string>();
    for (const [name, registry, expected] of cases) {
      const findings = validateRetentionRegistry(registry);
      expect(findings, name).toEqual(expected);
      expect(JSON.stringify(findings), name).not.toMatch(/secret|kept 30 days|SECRET|paused/);
      for (const found of findings) seen.add(found.code);
    }
    expect(() => validateRetentionRegistry('[]' as unknown as RetentionRegistry)).toThrow(
      TypeError,
    );
    // every registry code is reached; the two binding codes and the budget code are tested below
    expect([...seen].sort()).toEqual(
      RETENTION_FINDING_CODES.filter(
        (code) =>
          ![
            'RETENTION_OPERATION_UNBOUND',
            'RETENTION_BINDING_UNKNOWN',
            'RETENTION_BATCH_LIMIT_BELOW_CLASSES',
          ].includes(code),
      ).sort(),
    );
  });

  test('AC-02: an unbound active class and a binding for a deferred or unknown class are refused', () => {
    const registry = registryOf(ACTIVE, DEFERRED);
    expect(validateRetentionBindings(registry, {})).toEqual([
      { code: 'RETENTION_OPERATION_UNBOUND', classId: 'test-class', index: 0 },
    ]);
    expect(
      validateRetentionBindings(registry, {
        'test-class': {
          expire: () => Promise.resolve({ deleted: 0 }),
        } as unknown as RetentionOperation,
      }),
    ).toEqual([{ code: 'RETENTION_OPERATION_UNBOUND', classId: 'test-class', index: 0 }]);
    expect(
      validateRetentionBindings(registry, {
        'test-class': operation,
        'test-deferred': operation,
        'no-such-class': operation,
      }),
    ).toEqual([
      { code: 'RETENTION_BINDING_UNKNOWN', classId: 'no-such-class' },
      { code: 'RETENTION_BINDING_UNKNOWN', classId: 'test-deferred', index: 1 },
    ]);
    expect(validateRetentionBindings(registry, { 'test-class': operation })).toEqual([]);
    expect(() =>
      validateRetentionBindings(registry, null as unknown as Record<string, RetentionOperation>),
    ).toThrow(TypeError);
    // the real registry: a binding for a deferred marker class is refused, so it is never run
    expect(
      validateRetentionBindings(RETENTION_CLASSES, {
        ...realBindings,
        'other-webhook-receipt-marker': operation,
      }),
    ).toEqual([
      { code: 'RETENTION_BINDING_UNKNOWN', classId: 'other-webhook-receipt-marker', index: 7 },
    ]);
  });

  test('activeRetentionClass returns an active class and refuses a deferred or unknown id', () => {
    expect(activeRetentionClass('http-idempotency-key').window).toEqual({ days: 30 });
    expect(activeRetentionClass('consumer-dedupe-marker').window).toEqual({ days: 30 });
    expect(() => activeRetentionClass('other-webhook-receipt-marker')).toThrow(TypeError);
    expect(() => activeRetentionClass('no-such-class')).toThrow(TypeError);
    expect(activeRetentionClasses().map((active) => active.id)).toEqual([
      'http-idempotency-key',
      'delivered-outbox-event',
      'resolved-job-failure',
      'consumer-dedupe-marker',
      'supply-aggregate-operation',
      'fulfillment-aggregate-operation',
      'webhook-receipt-marker', // G-COM-006-2
      'identity-privacy-export',
      // FIX-SVC-004 D-12
      'service-aggregate-operation',
      // FIX-COM-004 Part 4
      'commerce-aggregate-operation',
      // FIX-ENG-004 D-13
      'engagement-aggregate-operation',
      // FIX-ECO-002 D-16
      'ecosystem-aggregate-operation',
      // FIX-GROW-004 D-14
      'growth-aggregate-operation',
    ]);
    expect(activeRetentionClasses(registryOf(DEFERRED))).toEqual([]);
  });

  test('AC-10: a per-run batch limit below the number of active classes is a finding with no value', () => {
    const registry = registryOf(ACTIVE, DEFERRED, { ...ACTIVE, id: 'test-active-two' });
    expect(validateRetentionBudget(registry, 2)).toEqual([]);
    expect(validateRetentionBudget(registry, 1)).toEqual([
      { code: 'RETENTION_BATCH_LIMIT_BELOW_CLASSES' },
    ]);
    expect(validateRetentionBudget(registry, 1.5)).toHaveLength(1);
  });

  test('findings format with the class id or position, never a value', () => {
    expect(
      formatRetentionFinding({ code: 'RETENTION_CLASS_DUPLICATE', classId: 'a-b', index: 2 }),
    ).toBe('RETENTION_CLASS_DUPLICATE [a-b]');
    expect(formatRetentionFinding({ code: 'RETENTION_CLASS_ID_INVALID', index: 0 })).toBe(
      'RETENTION_CLASS_ID_INVALID [#0]',
    );
    const error = new RetentionRegistryError([{ code: 'RETENTION_BATCH_LIMIT_BELOW_CLASSES' }]);
    expect(error.message).toBe(
      'retention registry invalid (1 finding)\n  RETENTION_BATCH_LIMIT_BELOW_CLASSES',
    );
    expect(error.name).toBe('RetentionRegistryError');
  });

  test('the entry point exposes the registry contract, the job, its configuration and metrics; the cutoff statement stays internal', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'DATA_CLASSIFICATIONS',
      'MAX_RETENTION_BATCH_SIZE',
      'MAX_RETENTION_CLASS_ID_LENGTH',
      'MAX_WINDOW_DAYS',
      'MAX_WINDOW_YEARS',
      'RETENTION_CLASSES',
      'RETENTION_CLASS_FAILURES',
      'RETENTION_CLASS_ID_PATTERN',
      'RETENTION_EXPIRE_ACTION',
      'RETENTION_EXPIRY_ACTOR_KEY',
      'RETENTION_EXPIRY_JOB_NAME',
      'RETENTION_FINDING_CODES',
      'RETENTION_INSTRUMENTS',
      'RETENTION_OVERDUE_OLDEST_AGE',
      'RETENTION_ROWS_EXPIRED',
      'RetentionRegistryError',
      'activeRetentionClass',
      'activeRetentionClasses',
      'createRetentionExpiryJob',
      'describeWindow',
      'formatRetentionFinding',
      'isRetentionClassId',
      'isRetentionWindow',
      'readRetentionCutoff',
      'retentionExpirySection',
      'retentionExpirySettingsFrom',
      'validateRetentionBindings',
      'validateRetentionBudget',
      'validateRetentionRegistry',
      'windowParams',
    ]);
    expect(entry.RETENTION_EXPIRY_ACTOR_KEY).toBe('retention-expiry');
  });
});
