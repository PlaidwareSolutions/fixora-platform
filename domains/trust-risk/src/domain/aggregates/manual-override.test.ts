import { randomUUID } from 'node:crypto';

import { describe, expect, test } from 'vitest';

import { USER } from '../value-objects/fixtures.test-support.js';
import {
  MANUAL_OVERRIDE_KINDS,
  OVERRIDE_RELATED_POLICY,
  isManualOverrideKind,
  newManualOverride,
} from './manual-override.js';

/* FIX-RISK-012 D-1, D-2: the override factory checks everything before a statement. */

const base = (change: Record<string, unknown> = {}) => ({
  kind: 'ELIGIBILITY_BLOCK_CLEAR',
  subject: { type: 'technician', id: randomUUID() },
  contractorId: randomUUID(),
  blockId: randomUUID(),
  clearReasonCode: 'MANUAL_STAFF_CLEAR',
  reason: 'Reviewed with the carrier',
  before: { status: 'ACTIVE' },
  after: { status: 'CLEARED' },
  policyName: OVERRIDE_RELATED_POLICY,
  policyVersionLabel: null,
  actor: USER,
  permissionKey: 'risk.manual-override.create',
  signedInAt: new Date('2026-11-09T10:00:00.000Z'),
  operationId: randomUUID(),
  ...change,
});

describe('the Manual override factory', () => {
  test('the kinds are the closed pair', () => {
    expect(MANUAL_OVERRIDE_KINDS).toEqual(['ELIGIBILITY_BLOCK_CLEAR', 'TECHNICIAN_REINSTATEMENT']);
    expect(isManualOverrideKind('ELIGIBILITY_BLOCK_CLEAR')).toBe(true);
    expect(isManualOverrideKind('ANYTHING')).toBe(false);
    expect(OVERRIDE_RELATED_POLICY).toBe('trust-risk.technician-compliance');
  });

  test('a clear override is accepted and frozen', () => {
    const checked = newManualOverride(base());
    expect(Object.isFrozen(checked)).toBe(true);
    expect(checked.kind).toBe('ELIGIBILITY_BLOCK_CLEAR');
  });

  test('a reinstatement names no block and no clear reason, and concerns a technician', () => {
    const reinstatement = base({
      kind: 'TECHNICIAN_REINSTATEMENT',
      blockId: null,
      clearReasonCode: null,
    });
    expect(newManualOverride(reinstatement).blockId).toBeNull();
    expect(() => newManualOverride({ ...reinstatement, blockId: randomUUID() })).toThrow(TypeError);
    expect(() =>
      newManualOverride({ ...reinstatement, subject: { type: 'contractor', id: randomUUID() } }),
    ).toThrow(TypeError);
  });

  test('a clear override needs its block and a known clear reason', () => {
    expect(() => newManualOverride(base({ blockId: null }))).toThrow(TypeError);
    expect(() => newManualOverride(base({ clearReasonCode: null }))).toThrow(TypeError);
    expect(() => newManualOverride(base({ clearReasonCode: 'WHATEVER' }))).toThrow(TypeError);
  });

  test.each([
    ['kind', { kind: 'ANYTHING' }],
    ['actor type', { actor: { type: 'system', id: randomUUID() } }],
    ['reason', { reason: ' ' }],
    ['policy name', { policyName: '' }],
    ['policy label', { policyVersionLabel: 'one' }],
    ['permission key', { permissionKey: '' }],
    ['signed-in time', { signedInAt: 'now' }],
    ['before summary', { before: 'x' }],
    ['after summary', { after: [] }],
    ['operation id', { operationId: 'x' }],
    ['contractor id', { contractorId: 'x' }],
  ])('a bad %s is refused naming the field and never the value', (_name, change) => {
    let message = '';
    try {
      newManualOverride(base(change));
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/newManualOverride|transition|reason/i);
    expect(message).not.toContain('ANYTHING');
  });

  test('a label of the form v<n> is accepted', () => {
    expect(newManualOverride(base({ policyVersionLabel: 'v12' })).policyVersionLabel).toBe('v12');
  });
});
