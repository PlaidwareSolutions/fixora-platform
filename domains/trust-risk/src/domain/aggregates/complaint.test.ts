import { randomUUID } from 'node:crypto';

import { describe, expect, test } from 'vitest';

import {
  COMPLAINT_SUBJECT_KINDS,
  complaintAdvance,
  isComplaintCategoryCode,
  isSameComplaintRequest,
  newComplaint,
} from './complaint.js';

/*
 * FIX-RISK-008 decisions D-1 and D-2: the complaint factory and the step input. A subject kind is
 * one of three, a category code is an upper-case token (never free text), every actor is a person,
 * and every id is a lower-cased uuid; a fault is a `TypeError` naming the field, never the value.
 */

function input(change: Record<string, unknown> = {}) {
  return {
    workOrderId: randomUUID().toUpperCase(),
    serviceRequestId: randomUUID(),
    subjectKind: 'WORK_ORDER',
    categoryCode: 'TEST_CATEGORY_A',
    categoryPolicyVersionId: randomUUID(),
    openedBy: { type: 'user', id: randomUUID() },
    operationId: randomUUID(),
    ...change,
  };
}

describe('FIX-RISK-008 the complaint aggregate', () => {
  test('the subject kinds are the job, its technician and its contractor; no party id is held', () => {
    expect(COMPLAINT_SUBJECT_KINDS).toEqual(['WORK_ORDER', 'TECHNICIAN', 'CONTRACTOR']);
    const made = newComplaint(input());
    expect(Object.keys(made).sort()).toEqual([
      'categoryCode',
      'categoryPolicyVersionId',
      'openedBy',
      'operationId',
      'serviceRequestId',
      'subjectKind',
      'workOrderId',
    ]);
    expect(made.workOrderId).toBe(made.workOrderId.toLowerCase());
  });

  test('a category code is an upper-case token of at most 64 characters', () => {
    expect(isComplaintCategoryCode('TEST_CATEGORY_A')).toBe(true);
    expect(isComplaintCategoryCode('A'.repeat(64))).toBe(true);
    for (const bad of ['', 'lower', '1ABC', 'A B', 'A'.repeat(65), 7]) {
      expect(isComplaintCategoryCode(bad)).toBe(false);
    }
  });

  test.each([
    ['subjectKind', { subjectKind: 'HOMEOWNER' }],
    ['categoryCode', { categoryCode: 'a sentence about a person' }],
    ['openedBy', { openedBy: { type: 'system', id: randomUUID() } }],
    ['workOrderId', { workOrderId: 'not-a-uuid' }],
    ['operationId', { operationId: undefined }],
  ])('a fault in %s is a TypeError naming the field, not the value', (field, change) => {
    expect(() => newComplaint(input(change))).toThrow(new RegExp(field));
    expect(() => newComplaint(input(change))).not.toThrow(/sentence about/);
  });

  test('a retry is the same request; another field or opener is not', () => {
    const made = newComplaint(input());
    const stored = {
      ...made,
      id: randomUUID(),
      status: 'OPEN' as const,
      version: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    expect(isSameComplaintRequest(stored, made)).toBe(true);
    // the list version is derived, never compared
    expect(isSameComplaintRequest({ ...stored, categoryPolicyVersionId: randomUUID() }, made)).toBe(
      true,
    );
    expect(isSameComplaintRequest(stored, { ...made, subjectKind: 'CONTRACTOR' })).toBe(false);
    expect(isSameComplaintRequest(stored, { ...made, categoryCode: 'OTHER' })).toBe(false);
    expect(
      isSameComplaintRequest(stored, { ...made, openedBy: { type: 'user', id: randomUUID() } }),
    ).toBe(false);
  });

  test('a step input names one forward step, a positive version and a person', () => {
    const step = {
      complaintId: randomUUID(),
      from: 'OPEN',
      to: 'TRIAGED',
      expectedVersion: 1,
      actor: { type: 'user', id: randomUUID() },
      operationId: randomUUID(),
      at: new Date(),
    };
    expect(complaintAdvance(step)).toMatchObject({ from: 'OPEN', to: 'TRIAGED' });
    expect(() => complaintAdvance({ ...step, to: 'INVESTIGATING' })).toThrow(/one step/);
    expect(() => complaintAdvance({ ...step, from: 'TRIAGED', to: 'OPEN' })).toThrow(/one step/);
    expect(() => complaintAdvance({ ...step, expectedVersion: 0 })).toThrow(/expectedVersion/);
    expect(() =>
      complaintAdvance({ ...step, actor: { type: 'system', id: randomUUID() } }),
    ).toThrow(/actor/);
    expect(() => complaintAdvance({ ...step, at: new Date('x') })).toThrow(/at/);
  });
});
