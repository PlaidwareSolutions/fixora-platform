import { randomUUID } from 'node:crypto';

import { describe, expect, test } from 'vitest';

import { INCIDENT_STATUSES, isIncidentReasonCode, newIncident } from './incident.js';

/*
 * FIX-RISK-007 decisions D-1 and D-4: the incident factory. Only `OPEN` exists, a reason code is an
 * upper-case token (never free text), the opener is a person, and every id is a lower-cased uuid; a
 * fault is a `TypeError` naming the field, never the value.
 */

function input(change: Record<string, unknown> = {}) {
  return {
    workOrderId: randomUUID().toUpperCase(),
    serviceRequestId: randomUUID(),
    reasonCode: 'TEST_REASON_A',
    reasonPolicyVersionId: randomUUID(),
    occurredAt: new Date('2026-11-27T14:30:00.000Z'),
    openedBy: { type: 'user', id: randomUUID() },
    operationId: randomUUID(),
    ...change,
  };
}

describe('FIX-RISK-007 the incident aggregate', () => {
  test('the only status is OPEN: no transition exists yet (OD-RISK-007-02)', () => {
    expect(INCIDENT_STATUSES).toEqual(['OPEN']);
  });

  test('a well-formed incident is normalised and frozen', () => {
    const raw = input();
    const made = newIncident(raw);
    expect(made.workOrderId).toBe(raw.workOrderId.toLowerCase());
    expect(made.openedBy).toEqual({ type: 'user', id: raw.openedBy.id });
    expect(Object.isFrozen(made)).toBe(true);
    expect(made.occurredAt).not.toBe(raw.occurredAt);
  });

  test('the reason code grammar admits upper-case tokens only', () => {
    expect(isIncidentReasonCode('A')).toBe(true);
    expect(isIncidentReasonCode('A_1')).toBe(true);
    expect(isIncidentReasonCode('A'.repeat(64))).toBe(true);
    for (const bad of ['', 'a', 'A B', '1A', 'A'.repeat(65), 'water on the floor', 7, null]) {
      expect(isIncidentReasonCode(bad), String(bad)).toBe(false);
    }
  });

  test.each([
    ['a system opener', { openedBy: { type: 'system', id: randomUUID() } }, /openedBy/],
    ['free text as a reason', { reasonCode: 'a sentence' }, /reasonCode/],
    ['a malformed work order id', { workOrderId: 'wo-1' }, /workOrderId/],
    ['a malformed service request id', { serviceRequestId: 7 }, /serviceRequestId/],
    ['an invalid instant', { occurredAt: new Date('x') }, /occurredAt/],
    ['a missing operation id', { operationId: undefined }, /operationId/],
  ])('%s is a TypeError naming the field', (_label, change, field) => {
    expect(() => newIncident(input(change))).toThrow(field);
    try {
      newIncident(input(change));
    } catch (error) {
      expect((error as Error).message).not.toContain('a sentence');
    }
  });
});
