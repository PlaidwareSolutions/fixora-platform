import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { CASE_KINDS, ESCALATION_REASONS, SUBJECT_TYPES, caseKindEntry } from './catalogue.js';
import { isCode } from './checks.js';

/** FIX-OPS-002 plan D-3 (OD-W8-15 A): the closed catalogue of case kinds, queues and subject types. */
describe('FIX-OPS-002 D-3: the case-kind catalogue', () => {
  test('the kinds are those OD-W8-15 A lists whose producers are merged; payment waits', () => {
    expect(CASE_KINDS.map((e) => e.kind).sort()).toEqual([
      'COMPLAINT_CLAIM',
      'CREDENTIAL',
      'DISPATCH',
      'NOTIFICATION_FAILURE',
      'SAFETY',
      'SERVICE_RECOVERY',
    ]);
    expect(caseKindEntry('PAYMENT')).toBeUndefined();
  });

  test('one queue per kind, the queue key equal to the kind; every code is a schema code', () => {
    for (const e of CASE_KINDS) {
      expect(e.queueKey).toBe(e.kind);
      expect(isCode(e.kind)).toBe(true);
      for (const t of e.subjectTypes) expect(isCode(t)).toBe(true);
    }
    expect(new Set(CASE_KINDS.map((e) => e.queueKey)).size).toBe(CASE_KINDS.length);
  });

  test('the queue migration seeds exactly the catalogue queue keys', () => {
    const sql = readFileSync(
      fileURLToPath(
        new URL(
          '../../../../../platform/database/migrations/0101_operations-case-queues.sql',
          import.meta.url,
        ),
      ),
      'utf8',
    );
    const seeded = [...sql.matchAll(/^\s+\('([A-Z_]+)'\)/gm)].map((m) => m[1]).sort();
    expect(seeded).toEqual(CASE_KINDS.map((e) => e.queueKey).sort());
  });

  test('a subject type is a record kind, never a fact about a person', () => {
    expect(SUBJECT_TYPES).toEqual([
      'CLAIM',
      'COMPLAINT',
      // FIX-OPS-004 D-13: a credential that names no technician is the contractor's
      'CONTRACTOR',
      'DIAGNOSTIC_CASE',
      'NOTIFICATION',
      'SERVICE_REQUEST',
      'TECHNICIAN',
      'WORK_ORDER',
    ]);
    for (const t of SUBJECT_TYPES) {
      expect(t).not.toMatch(
        /SUSPEND|UNSAFE|HAZARD|FRAUD|RISK|BLOCK|REJECT|EXPIRE|FAIL|ADDRESS|EMAIL|PHONE|PAYMENT|MONEY/,
      );
    }
  });

  test('OD-OPS-002-01: the escalation reasons are the owner’s list (founder round 34 item 4, D-13)', () => {
    expect(ESCALATION_REASONS).toEqual([
      'SAFETY_CONCERN',
      'CUSTOMER_COMPLAINT',
      'PAYMENT_ISSUE',
      'TECHNICAL_FAULT',
      'POLICY_QUESTION',
      'DEADLINE_AT_RISK',
      'NEEDS_ADMINISTRATOR',
    ]);
    expect(Object.isFrozen(ESCALATION_REASONS)).toBe(true);
  });

  test('an unknown or non-string kind has no entry', () => {
    expect(caseKindEntry('dispatch')).toBeUndefined();
    expect(caseKindEntry(undefined)).toBeUndefined();
    expect(caseKindEntry('DISPATCH')?.subjectTypes).toEqual(['SERVICE_REQUEST']);
  });
});
