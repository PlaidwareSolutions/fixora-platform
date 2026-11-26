import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { WORK_OUTCOMES, workChanges, workOutcomeOf, workStarted } from './work-status';

/**
 * The server's own list of work-order states, read as TEXT from the Service Execution vocabulary
 * (nothing is imported across the boundary): the copy table must place every one of them, and no
 * other word (FIX-HO-011 D-3, the drift pin).
 */
function serverStates(): string[] {
  const source = readFileSync(
    resolve(
      import.meta.dirname,
      '../../../../../domains/service-execution/src/domain/value-objects/vocabulary.ts',
    ),
    'utf8',
  );
  const block = /export const WORK_ORDER_STATES = Object\.freeze\(\[([\s\S]*?)\]/.exec(source);
  if (block?.[1] === undefined) throw new Error('WORK_ORDER_STATES not found');
  return [...block[1].matchAll(/'([A-Z_]+)'/g)].map((m) => m[1] ?? '');
}

describe('FIX-HO-011 D-3: the work status copy table', () => {
  it('places exactly the server vocabulary (a new server state fails here until placed on purpose)', () => {
    const states = serverStates();
    expect(states).toHaveLength(15);
    expect(Object.keys(WORK_OUTCOMES).sort()).toEqual([...states].sort());
  });

  it('maps each server state to its outcome', () => {
    expect(
      Object.fromEntries(serverStates().map((state) => [state, workOutcomeOf(state)])),
    ).toEqual({
      CREATED: 'reviewing',
      ACCEPTED: 'reviewing',
      TECH_REVIEW: 'reviewing',
      SCOPE_CONFIRMED: 'confirmed',
      SCHEDULED: 'confirmed',
      EN_ROUTE: 'confirmed',
      ARRIVED: 'confirmed',
      IN_PROGRESS: 'in_progress',
      SCOPE_CHANGE_PENDING: 'change_waiting',
      CUSTOMER_APPROVED: 'change_approved',
      CUSTOMER_REJECTED: 'change_declined',
      COMPLETED: 'completed',
      CUSTOMER_REVIEW: 'completed',
      CLOSED: 'closed',
      CANCELLED: 'cancelled',
    });
  });

  it('reads anything else as neutral: wrong case, inherited names, non-strings', () => {
    for (const odd of [
      'in_progress',
      'InProgress',
      '',
      'toString',
      '__proto__',
      'constructor',
      7,
      null,
      undefined,
      {},
    ])
      expect(workOutcomeOf(odd)).toBe('neutral');
  });

  it('OD-W5-10 A: work has started exactly from IN_PROGRESS on; an unknown state keeps the Wave 4 view', () => {
    const started = serverStates().filter((state) => workStarted(workOutcomeOf(state)));
    expect(started.sort()).toEqual(
      [
        'IN_PROGRESS',
        'SCOPE_CHANGE_PENDING',
        'CUSTOMER_APPROVED',
        'CUSTOMER_REJECTED',
        'COMPLETED',
        'CUSTOMER_REVIEW',
        'CLOSED',
        'CANCELLED',
      ].sort(),
    );
    expect(workStarted('neutral')).toBe(false);
  });

  it('keeps asking until the work order is closed or cancelled', () => {
    expect(workChanges('closed')).toBe(false);
    expect(workChanges('cancelled')).toBe(false);
    for (const o of [
      'reviewing',
      'confirmed',
      'in_progress',
      'change_waiting',
      'completed',
      'neutral',
    ] as const)
      expect(workChanges(o)).toBe(true);
  });
});
