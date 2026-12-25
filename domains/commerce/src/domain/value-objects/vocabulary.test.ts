import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import {
  DISPUTE_STATUSES,
  OPERATION_AGGREGATES,
  PAYMENT_STATES,
  PAYOUT_STATES,
  RECONCILIATION_ITEM_STATUSES,
  REFUND_STATUSES,
  isDisputeStatus,
  isOperationAggregate,
  isPaymentState,
  isPayoutState,
  isReconciliationItemStatus,
  isRefundStatus,
} from './vocabulary.js';

const repositoryRoot = new URL('../../../../../', import.meta.url);
const specification = readFileSync(
  fileURLToPath(new URL('docs/04-domains/07-commerce.md', repositoryRoot)),
  'utf8',
);

/** The upper-case names of one machine of specification section 5 (`Payment:` or `Payout:`). */
function section5States(machine: 'Payment' | 'Payout'): string[] {
  const section = specification.slice(
    specification.indexOf('# 5. State Machines'),
    specification.indexOf('# 6. Non-Negotiable Invariants'),
  );
  const block = section.slice(section.indexOf('```text') + 7, section.lastIndexOf('```'));
  const start = block.indexOf(`${machine}:`);
  const end = machine === 'Payment' ? block.indexOf('Payout:') : block.length;
  const text = block.slice(start + machine.length + 1, end);
  return [...new Set(text.split(/[^A-Z_]+/).filter((token) => /^[A-Z][A-Z_]+$/.test(token)))];
}

/** The published event names of specification section 9. */
const section9 = specification.slice(
  specification.indexOf('# 9. Published Canonical Events'),
  specification.indexOf('# 10. Consumed Events'),
);

describe('the closed vocabularies (FIX-COM-001 D-4, D-10, D-16)', () => {
  test('the payment states equal the Payment machine of specification section 5, no more and no fewer (outline A-1: the specification wins)', () => {
    const states = section5States('Payment');
    expect(states).toHaveLength(11);
    expect([...PAYMENT_STATES].sort()).toEqual(states.sort());
    for (const planOnly of ['PAYMENT_METHOD_READY', 'SETTLED']) {
      expect(PAYMENT_STATES as readonly string[]).not.toContain(planOnly);
    }
  });

  test('the payout states equal the Payout machine of specification section 5', () => {
    const states = section5States('Payout');
    expect(states).toHaveLength(7);
    expect([...PAYOUT_STATES].sort()).toEqual(states.sort());
    for (const planOnly of ['NOT_READY', 'PENDING', 'REVERSED']) {
      expect(PAYOUT_STATES as readonly string[]).not.toContain(planOnly);
    }
  });

  test('refund and dispute statuses are the suffixes of the section 9 events; `FAILED` alone has none (amendment 2026-12-24)', () => {
    const published = REFUND_STATUSES.filter((status) => status !== 'FAILED');
    for (const status of published) expect(section9).toContain(`\`REFUND_${status}\``);
    for (const status of DISPUTE_STATUSES) expect(section9).toContain(`\`DISPUTE_${status}\``);
    expect(section9.match(/`REFUND_[A-Z_]+`/g)).toHaveLength(published.length);
    expect(section9.match(/`DISPUTE_[A-Z_]+`/g)).toHaveLength(DISPUTE_STATUSES.length);
  });

  test('a reconciliation item is open until a person resolves it (OD-W6-25 option A)', () => {
    expect([...RECONCILIATION_ITEM_STATUSES]).toEqual(['OPEN', 'RESOLVED']);
  });

  test('the operation aggregates are the three versioned roots', () => {
    expect([...OPERATION_AGGREGATES]).toEqual(['Payment', 'Payout', 'ReconciliationItem']);
  });

  test('every list is unique and frozen, and its guard accepts exactly its members', () => {
    const lists = [
      [PAYMENT_STATES, isPaymentState],
      [PAYOUT_STATES, isPayoutState],
      [REFUND_STATUSES, isRefundStatus],
      [DISPUTE_STATUSES, isDisputeStatus],
      [RECONCILIATION_ITEM_STATUSES, isReconciliationItemStatus],
      [OPERATION_AGGREGATES, isOperationAggregate],
    ] as const;
    for (const [values, guard] of lists) {
      expect(new Set(values).size).toBe(values.length);
      expect(Object.isFrozen(values)).toBe(true);
      for (const value of values) expect(guard(value)).toBe(true);
      expect(guard('NOT_A_MEMBER')).toBe(false);
      expect(guard(undefined)).toBe(false);
    }
  });
});
