import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { CASE_KINDS, ESCALATION_REASONS, SUBJECT_TYPES, caseKindEntry } from './catalogue.js';
import { isCode } from './checks.js';

/** FIX-OPS-002 plan D-3 (OD-W8-15 A): the closed catalogue of case kinds, queues and subject types. */
describe('FIX-OPS-002 D-3: the case-kind catalogue', () => {
  test('the kinds are those OD-W8-15 A lists whose producers are merged; payment since FIX-OPS-004 Part B', () => {
    expect(CASE_KINDS.map((e) => e.kind).sort()).toEqual([
      // FIX-GROW-006 (plan D-4; OD-W9-24 A): a campaign run that failed
      'CAMPAIGN',
      'COMPLAINT_CLAIM',
      'CREDENTIAL',
      'DISPATCH',
      'NOTIFICATION_FAILURE',
      'PAYMENT',
      'SAFETY',
      'SERVICE_RECOVERY',
    ]);
    // FIX-OPS-004 D-22: a payment case is about Commerce's payment or payout record
    expect(caseKindEntry('PAYMENT')?.subjectTypes).toEqual(['PAYMENT', 'PAYOUT']);
    // FIX-GROW-006 D-4: a campaign case is about Growth's run record, never a person
    expect(caseKindEntry('CAMPAIGN')?.subjectTypes).toEqual(['CAMPAIGN_RUN']);
    // G-OPS-004-9 D-1, D-2: an incident goes to the safety queue, as itself and not as its job
    expect(caseKindEntry('SAFETY')?.subjectTypes).toEqual([
      'DIAGNOSTIC_CASE',
      'WORK_ORDER',
      'INCIDENT',
    ]);
  });

  test('one queue per kind, the queue key equal to the kind; every code is a schema code', () => {
    for (const e of CASE_KINDS) {
      expect(e.queueKey).toBe(e.kind);
      expect(isCode(e.kind)).toBe(true);
      for (const t of e.subjectTypes) expect(isCode(t)).toBe(true);
    }
    expect(new Set(CASE_KINDS.map((e) => e.queueKey)).size).toBe(CASE_KINDS.length);
  });

  test('the queue migrations seed exactly the catalogue queue keys', () => {
    // 0101 (FIX-OPS-002) seeds the first six; operations-payment-queue (FIX-OPS-004 D-22) the payment one;
    // operations-campaign-queue (FIX-GROW-006 D-4) the campaign one
    const migrations = fileURLToPath(
      new URL('../../../../../platform/database/migrations/', import.meta.url),
    );
    const files = readdirSync(migrations).filter((f) =>
      /^\d{4}_operations-.*queues?\.sql$/.test(f),
    );
    expect(files).toHaveLength(3);
    const sql = files.map((f) => readFileSync(`${migrations}${f}`, 'utf8')).join('\n');
    const seeded = [...sql.matchAll(/^\s+\('([A-Z_]+)'\)/gm)].map((m) => m[1]).sort();
    expect(seeded).toEqual(CASE_KINDS.map((e) => e.queueKey).sort());
  });

  test('a subject type is a record kind, never a fact about a person', () => {
    expect(SUBJECT_TYPES).toEqual([
      // FIX-GROW-006 D-4: Growth's campaign run by reference (no recipient, no audience, no failure)
      'CAMPAIGN_RUN',
      'CLAIM',
      'COMPLAINT',
      // FIX-OPS-004 D-13: a credential that names no technician is the contractor's
      'CONTRACTOR',
      'DIAGNOSTIC_CASE',
      // G-OPS-004-9 D-2: Trust & Risk's incident by reference (no reason code, no severity)
      'INCIDENT',
      'NOTIFICATION',
      // FIX-OPS-004 D-22: Commerce's records by reference (FIX-OPS-001 D-2 names "a payment"); the
      // word is the record's kind, never a fact about it (no amount, no state, no failure)
      'PAYMENT',
      'PAYOUT',
      'SERVICE_REQUEST',
      'TECHNICIAN',
      'WORK_ORDER',
    ]);
    for (const t of SUBJECT_TYPES) {
      expect(t).not.toMatch(
        /SUSPEND|UNSAFE|HAZARD|FRAUD|RISK|BLOCK|REJECT|EXPIRE|FAIL|ADDRESS|EMAIL|PHONE|MONEY|AMOUNT|DECLINE|HELD/,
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
