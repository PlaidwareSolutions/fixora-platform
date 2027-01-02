import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { RECONCILIATION_KINDS } from './advance.js';
import { UNDECIDED_PAY_KINDS } from './undecided-pay-item.js';

/**
 * FIX-COM-004 re-review N-2: the closed list of reconciliation kinds in code is exactly the `kind`
 * enum of the published `RECONCILIATION_EXCEPTION_CREATED` payload (version 2), so a kind added in code
 * without the contract (or removed from the contract) fails here, not at the outbox in production.
 */
const NAME = '../../../../../contracts/events/commerce/reconciliation_exception_created';
const read = (path: string): unknown =>
  JSON.parse(readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8'));
const kindsOf = (version: 1 | 2): readonly string[] =>
  (
    read(`${NAME}.v${String(version)}.schema.json`) as {
      readonly properties: { readonly kind: { readonly enum: readonly string[] } };
    }
  ).properties.kind.enum;

describe('re-review N-2: RECONCILIATION_KINDS and the event contract', () => {
  test('the code list equals the kind enum of reconciliation_exception_created.v2', () => {
    expect([...kindsOf(2)].sort()).toEqual([...RECONCILIATION_KINDS].sort());
  });
});

/** G-COM-004-9: the kinds of a provider report that matches no payment, in version 2 only. */
const UNMATCHED = [
  'UNMATCHED_AUTHORIZATION',
  'UNMATCHED_CAPTURE',
  'UNMATCHED_DISPUTE',
  'UNMATCHED_PAYOUT',
  'UNMATCHED_REFUND',
];

describe('G-COM-004-9: reconciliation_exception_created.v2', () => {
  test('its kinds are those of version 1, the five unmatched ones, the one about a company (G-COM-002-7), the one about unreadable events (G-COM-006-3), the one about the charge of an ended job (G-COM-002-27) the six about pay that waits for a rule (FIX-COM-005 box 4) and the two about the end of a card hold (G-COM-006-1)', () => {
    expect([...kindsOf(2)].sort()).toEqual(
      [
        ...kindsOf(1),
        ...UNMATCHED,
        'PAYEE_NOT_READY',
        'UNREADABLE_PROVIDER_EVENT',
        ...UNDECIDED_PAY_KINDS,
        'CHARGED_JOB_ENDED',
        'HOLD_ENDS_SOON',
        'HOLD_LAPSED',
      ].sort(),
    );
  });
});
