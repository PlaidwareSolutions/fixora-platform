import type { AuditEventInput } from '@fixora/platform-audit';
import type { Database, Transaction } from '@fixora/platform-database';
import { AppError } from '@fixora/platform-errors';
import { expect, test } from 'vitest';

import {
  COMMERCE_RECONCILIATION_NOT_APPLICABLE,
  COMMERCE_PAYEE_NOT_READY,
} from '../../domain/errors/commerce-application-errors.js';
import { COMMERCE_PRECONDITION_NOT_MET } from '../../domain/errors/commerce-rule-errors.js';
import { precondition } from '../../domain/state-machines/common.js';
import { recordRefusedSecondPerson } from './refused-second-person.js';

const USER = '00000000-0000-4000-8000-000000000001';
const PAYMENT = '00000000-0000-4000-8000-000000000002';

async function rowsAfter(failure: unknown): Promise<readonly AuditEventInput[]> {
  const rows: AuditEventInput[] = [];
  await recordRefusedSecondPerson(
    {
      database: {
        transaction: <T>(work: (tx: Transaction) => Promise<T>) => work({} as Transaction),
      } as Database,
      audit: (_tx, input) => {
        rows.push(input);
        return Promise.resolve({ auditId: 'audit-1' });
      },
    },
    {
      actor: { type: 'user', userId: USER },
      request: 'refundPayment',
      on: { type: 'payment', id: PAYMENT },
      names: { refund_id: USER },
      failure,
    },
  );
  return rows;
}

test('G-COM-005-10: each two-person rule leaves one row, which says who tried what and which rule', async () => {
  const refusals = [
    ['SECOND_PERSON_NEEDED', precondition('SECOND_PERSON_NEEDED')],
    ['PAYEE_SET_UP_BY_YOU', precondition('PAYEE_SET_UP_BY_YOU')],
    ['PAYOUT_SENT_BY_YOU', precondition('PAYOUT_SENT_BY_YOU')],
    [
      'SECOND_PERSON_NEEDED',
      new AppError(COMMERCE_RECONCILIATION_NOT_APPLICABLE, {
        details: { reason: 'SECOND_PERSON_NEEDED' },
      }),
    ],
  ] as const;
  for (const [rule, failure] of refusals) {
    expect(await rowsAfter(failure)).toEqual([
      {
        actor: { type: 'user', id: USER },
        action: 'payment.second-person.refused',
        resource: { type: 'payment', id: PAYMENT },
        after: { request: 'refundPayment', rule, refund_id: USER },
      },
    ]);
  }
});

test('G-COM-005-10: any other failure leaves none', async () => {
  const others = [
    precondition('REFUND_UNKNOWN'),
    new AppError(COMMERCE_PRECONDITION_NOT_MET),
    // the word in another place, or under another refusal, is not that rule
    new AppError(COMMERCE_PRECONDITION_NOT_MET, { details: { reason: 'SECOND_PERSON_NEEDED' } }),
    new AppError(COMMERCE_PAYEE_NOT_READY, {
      details: { precondition: 'SECOND_PERSON_NEEDED' },
    }),
    new Error('SECOND_PERSON_NEEDED'),
    undefined,
  ];
  for (const failure of others) expect(await rowsAfter(failure)).toEqual([]);
});
