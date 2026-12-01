import { randomUUID } from 'node:crypto';

import { describe, expect, test } from 'vitest';

import {
  FRAUD_SIGNAL_KINDS,
  PAYMENT_FACT_EVENT_TYPES,
  PAYMENT_FACT_KINDS,
  type PaymentFact,
  type PaymentFactKind,
  SIGNAL_SOURCE_FACT_KIND,
  isFraudSignalKind,
  isPaymentFactKind,
  newPaymentFact,
  signalsFor,
} from './fraud-signal.js';

/*
 * FIX-RISK-011 decisions D-1 to D-3 (OD-W6-22 option A): the closed sets, the fact factory and the
 * pure derivation rule of RiskSignalEvaluation. The rule is order-independent: every permutation of
 * one work order's facts, applied one at a time, makes the same signals due.
 */

const ACTOR = Object.freeze({ type: 'system' as const, id: randomUUID() });

function fact(kind: PaymentFactKind, workOrderId: string, paymentId = randomUUID()): PaymentFact {
  return Object.freeze({
    kind,
    workOrderId,
    paymentId,
    sourceEventId: randomUUID(),
    occurredAt: new Date('2026-12-01T10:00:00.000Z'),
  });
}

/** The signals due after recording `facts` one at a time, as (kind, source event) keys. */
function derivedInOrder(facts: readonly PaymentFact[]): string[] {
  const recorded: PaymentFact[] = [];
  const keys = new Set<string>();
  for (const next of facts) {
    recorded.push(next);
    for (const candidate of signalsFor(next, recorded)) {
      keys.add(`${candidate.kind}:${candidate.source.sourceEventId}`);
    }
  }
  return [...keys].sort();
}

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
      item,
      ...rest,
    ]),
  );
}

describe('FIX-RISK-011 the fraud signal closed sets (D-2)', () => {
  test('three fact kinds, one per consumed Commerce event type', () => {
    expect(PAYMENT_FACT_KINDS).toEqual(['AUTHORIZATION_FAILED', 'CAPTURE_DECLINED', 'CAPTURED']);
    expect(PAYMENT_FACT_EVENT_TYPES).toEqual({
      AUTHORIZATION_FAILED: 'fixora.commerce.payment_authorization_failed',
      CAPTURE_DECLINED: 'fixora.commerce.payment_capture_failed',
      CAPTURED: 'fixora.commerce.payment_captured',
    });
  });

  test('three signal kinds, each derived from exactly one fact kind; no threshold or count kind', () => {
    expect(FRAUD_SIGNAL_KINDS).toEqual([
      'AUTHORIZATION_FAILED',
      'CAPTURE_DECLINED',
      'CAPTURED_AFTER_AUTHORIZATION_FAILURE',
    ]);
    expect(SIGNAL_SOURCE_FACT_KIND).toEqual({
      AUTHORIZATION_FAILED: 'AUTHORIZATION_FAILED',
      CAPTURE_DECLINED: 'CAPTURE_DECLINED',
      CAPTURED_AFTER_AUTHORIZATION_FAILURE: 'CAPTURED',
    });
    for (const kind of FRAUD_SIGNAL_KINDS) expect(kind).not.toMatch(/\d|REPEATED|MULTIPLE/);
    expect(isFraudSignalKind('REPEATED_AUTHORIZATION_FAILURES')).toBe(false);
    expect(isFraudSignalKind('CAPTURED')).toBe(false);
    expect(isPaymentFactKind('CAPTURED')).toBe(true);
    expect(isPaymentFactKind('AUTHORIZED')).toBe(false);
  });
});

describe('FIX-RISK-011 newPaymentFact (fail closed)', () => {
  const valid = {
    kind: 'CAPTURED',
    workOrderId: randomUUID().toUpperCase(),
    paymentId: randomUUID(),
    sourceEventId: randomUUID(),
    occurredAt: new Date(),
    recordedBy: ACTOR,
  };

  test('lower-cases every id and keeps the instant and the system actor', () => {
    const made = newPaymentFact(valid);
    expect(made.workOrderId).toBe(valid.workOrderId.toLowerCase());
    expect(made.recordedBy).toEqual(ACTOR);
    expect(Object.isFrozen(made)).toBe(true);
  });

  test.each([
    ['an unknown kind', { kind: 'AUTHORIZED' }],
    ['a work order that is not a uuid', { workOrderId: 'wo-1' }],
    ['a missing payment', { paymentId: undefined }],
    ['a source event that is not a uuid', { sourceEventId: 42 }],
    ['an invalid instant', { occurredAt: new Date('nope') }],
    ['a person as the recorder', { recordedBy: { type: 'user', id: randomUUID() } }],
  ])('refuses %s with a TypeError', (_name, change) => {
    expect(() => newPaymentFact({ ...valid, ...change })).toThrow(TypeError);
  });
});

describe('FIX-RISK-011 signalsFor: RiskSignalEvaluation’s rule (D-3)', () => {
  test('an authorization failure makes its own AUTHORIZATION_FAILED due', () => {
    const failure = fact('AUTHORIZATION_FAILED', randomUUID());
    expect(signalsFor(failure, [failure])).toEqual([
      { kind: 'AUTHORIZATION_FAILED', source: failure },
    ]);
  });

  test('a declined capture makes its own CAPTURE_DECLINED due, and nothing derived', () => {
    const order = randomUUID();
    const failure = fact('AUTHORIZATION_FAILED', order);
    const declined = fact('CAPTURE_DECLINED', order);
    expect(signalsFor(declined, [failure, declined])).toEqual([
      { kind: 'CAPTURE_DECLINED', source: declined },
    ]);
  });

  test('a capture with no recorded authorization failure on its work order makes nothing due', () => {
    const order = randomUUID();
    const capture = fact('CAPTURED', order);
    const elsewhere = fact('AUTHORIZATION_FAILED', randomUUID());
    expect(signalsFor(capture, [capture, elsewhere, fact('CAPTURE_DECLINED', order)])).toEqual([]);
  });

  test('a capture after a recorded failure on its work order is CAPTURED_AFTER_AUTHORIZATION_FAILURE', () => {
    const order = randomUUID();
    const failure = fact('AUTHORIZATION_FAILED', order);
    const capture = fact('CAPTURED', order);
    expect(signalsFor(capture, [failure, capture])).toEqual([
      { kind: 'CAPTURED_AFTER_AUTHORIZATION_FAILURE', source: capture },
    ]);
  });

  test('a failure recorded after a capture makes the derived signal of every recorded capture due', () => {
    const order = randomUUID();
    const first = fact('CAPTURED', order);
    const second = fact('CAPTURED', order);
    const failure = fact('AUTHORIZATION_FAILED', order);
    expect(signalsFor(failure, [first, second, failure])).toEqual([
      { kind: 'AUTHORIZATION_FAILED', source: failure },
      { kind: 'CAPTURED_AFTER_AUTHORIZATION_FAILURE', source: first },
      { kind: 'CAPTURED_AFTER_AUTHORIZATION_FAILURE', source: second },
    ]);
  });

  test('two failures and one capture derive one signal per capture, not per failure (no count)', () => {
    const order = randomUUID();
    const facts = [
      fact('AUTHORIZATION_FAILED', order),
      fact('AUTHORIZATION_FAILED', order),
      fact('CAPTURED', order),
    ];
    const derived = derivedInOrder(facts).filter((key) =>
      key.startsWith('CAPTURED_AFTER_AUTHORIZATION_FAILURE'),
    );
    expect(derived).toEqual([
      `CAPTURED_AFTER_AUTHORIZATION_FAILURE:${facts[2]?.sourceEventId ?? ''}`,
    ]);
  });

  test('order-independent: every arrival order of one work order’s facts makes the same signals due', () => {
    const order = randomUUID();
    const facts = [
      fact('AUTHORIZATION_FAILED', order),
      fact('AUTHORIZATION_FAILED', order),
      fact('CAPTURE_DECLINED', order),
      fact('CAPTURED', order),
    ];
    const all = permutations(facts).map(derivedInOrder);
    expect(all).toHaveLength(24);
    for (const derived of all) expect(derived).toEqual(all[0]);
    expect(all[0]).toHaveLength(4);
  });

  test('review MINOR-2: a failure that happened after the capture derives nothing, in either arrival order', () => {
    const order = randomUUID();
    const capture = fact('CAPTURED', order);
    const later = Object.freeze({
      ...fact('AUTHORIZATION_FAILED', order),
      occurredAt: new Date('2026-12-01T11:00:00.000Z'),
    });
    expect(signalsFor(capture, [later, capture])).toEqual([]);
    expect(signalsFor(later, [capture, later])).toEqual([
      expect.objectContaining({ kind: 'AUTHORIZATION_FAILED', source: later }),
    ]);
  });

  test('facts of other work orders never contribute', () => {
    const capture = fact('CAPTURED', randomUUID());
    const failures = [fact('AUTHORIZATION_FAILED', randomUUID())];
    expect(signalsFor(capture, [...failures, capture])).toEqual([]);
  });
});
