import { describe, expect, test } from 'vitest';

import { CASE_STATUSES, REVIEW_STATUSES } from '../value-objects/vocabulary.js';
import {
  CASE_OPERATIONS,
  CASE_TRANSITIONS,
  REVIEW_TRANSITIONS,
  TERMINAL_CASE_STATUSES,
  isLegalCaseTransition,
  legalOperations,
} from './transitions.js';

describe('the transition tables (plan section 2)', () => {
  test('every row uses a known status and operation, and no row repeats', () => {
    const keys = CASE_TRANSITIONS.map((t) => `${t.from}|${t.operation}|${t.to}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const t of CASE_TRANSITIONS) {
      expect(CASE_STATUSES).toContain(t.from);
      expect(CASE_STATUSES).toContain(t.to);
      expect(CASE_OPERATIONS).toContain(t.operation);
    }
    for (const operation of CASE_OPERATIONS) {
      expect(
        CASE_TRANSITIONS.some((t) => t.operation === operation),
        operation,
      ).toBe(true);
    }
  });

  test('terminal states are terminal: no row leaves CLOSED or CANCELLED', () => {
    for (const status of TERMINAL_CASE_STATUSES) {
      expect(CASE_TRANSITIONS.filter((t) => t.from === status)).toEqual([]);
      expect(legalOperations(status)).toEqual([]);
    }
  });

  test('every non-terminal state can be cancelled', () => {
    for (const status of CASE_STATUSES) {
      if ((TERMINAL_CASE_STATUSES as readonly string[]).includes(status)) continue;
      expect(isLegalCaseTransition(status, 'cancelCase', 'CANCELLED'), status).toBe(true);
    }
  });

  test('SERVICE_REQUESTED, DIY_RESOLVED and ESCALATED are unreachable in Wave 2 (D-7)', () => {
    for (const name of ['SERVICE_REQUESTED', 'DIY_RESOLVED', 'ESCALATED']) {
      expect(CASE_STATUSES as readonly string[]).not.toContain(name);
      expect(
        CASE_TRANSITIONS.some((t) => (t.from as string) === name || (t.to as string) === name),
      ).toBe(false);
    }
  });

  test('every state except DRAFT is reachable from DRAFT', () => {
    const reached = new Set<string>(['DRAFT']);
    let size = 0;
    while (size !== reached.size) {
      size = reached.size;
      for (const t of CASE_TRANSITIONS) if (reached.has(t.from)) reached.add(t.to);
    }
    expect([...reached].sort()).toEqual([...CASE_STATUSES].sort());
  });

  test('the review table runs REQUESTED, IN_PROGRESS, COMPLETED and COMPLETED is terminal', () => {
    expect(REVIEW_TRANSITIONS.map((t) => `${t.operation}:${t.from}>${t.to}`)).toEqual([
      'startHumanReview:REQUESTED>IN_PROGRESS',
      'takeOverHumanReview:IN_PROGRESS>IN_PROGRESS',
      'completeHumanReview:IN_PROGRESS>COMPLETED',
      'closeWithSafetyGuidance:IN_PROGRESS>COMPLETED',
      'concludeHeldCaseWithResult:IN_PROGRESS>COMPLETED',
    ]);
    for (const t of REVIEW_TRANSITIONS) {
      expect(REVIEW_STATUSES).toContain(t.from);
      expect(REVIEW_STATUSES).toContain(t.to);
    }
    expect(REVIEW_TRANSITIONS.some((t) => t.from === 'COMPLETED')).toBe(false);
  });
});
