import type { StaffPaymentResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import { listRequestApart } from '../../lib/payments/found-refund';
import {
  OPERATION_ID,
  PERSON_ID,
  READ_ID,
  REFUND_ID,
  intent,
  payment,
  refund,
  usd,
} from '../../lib/payments/fixtures';
import type { PaymentDeps } from '../../lib/payments/payment-api';
import { ShellContext } from '../../lib/shell-context';
import { CONFIGURED, render, scriptedProvider, testServices } from '../../lib/test-services';
import type { PaymentContext } from './payment-forms';
import { PaymentBody } from './payment-workbench';

const noop = (): void => undefined;

function page(data: StaffPaymentResponse, permissions = ['payment.reconcile']): string {
  const { services } = testServices(scriptedProvider(), CONFIGURED);
  const context: PaymentContext = {
    deps: { drafts: services.drafts } as unknown as PaymentDeps,
    onDone: noop,
    onRefetch: noop,
    onBlock: noop,
    onNotice: noop,
  };
  return render(
    services,
    <ShellContext.Provider value={{ userId: PERSON_ID, staleLists: undefined, permissions }}>
      <PaymentBody payment={data} context={context} notice={null} />
    </ShellContext.Provider>,
  );
}

const withFound = (state: StaffPaymentResponse['state'], by = PERSON_ID): StaffPaymentResponse =>
  payment({
    state,
    found_refunds: [
      {
        id: READ_ID,
        operation_id: OPERATION_ID,
        amount: usd(5000),
        read_at: '2026-12-21T10:00:00.000Z',
        read_by_user_id: by,
      },
    ],
  });

describe('a refund that Fixora never asked for', () => {
  it('is offered for recording to everybody who may, also to whoever asked for the list', () => {
    for (const state of ['CAPTURED', 'PARTIALLY_REFUNDED'] as const) {
      const html = page(withFound(state));
      expect(html).toContain(`data-action="found-refund-${READ_ID}"`);
      // said to everybody; the server refuses that person (D-9)
      expect(html).toContain('Whoever asked the provider cannot confirm it');
      expect(html).toContain('$50.00');
    }
  });

  it('has no button without the permission, and the page says so', () => {
    const html = page(withFound('CAPTURED'), []);
    expect(html).not.toContain('found-refund-');
    expect(html).toContain('not-your-action');
  });

  it('is only told, with the next step, while a dispute is open or in any other state', () => {
    for (const state of ['DISPUTED', 'REFUNDED'] as const) {
      const html = page(withFound(state));
      expect(html).not.toContain(`data-action="found-refund-${READ_ID}"`);
      expect(html).toContain(`found-refund-waits-${READ_ID}`);
      expect(html).toContain('Tell the commerce lead');
    }
  });

  it('G-COM-005-42: one that failed after it was recorded can be taken back, in every state', () => {
    const recorded = refund({
      status: 'COMPLETED',
      completed_at: '2026-12-21T09:00:00.000Z',
      in_question: true,
    });
    const failed = (more: Partial<StaffPaymentResponse> = {}) =>
      payment({
        state: 'REFUNDED',
        refunds: [recorded],
        failed_found_refunds: [
          {
            id: READ_ID,
            operation_id: OPERATION_ID,
            refund_id: REFUND_ID,
            read_at: '2026-12-21T10:00:00.000Z',
            read_by_user_id: PERSON_ID,
            recorded_by_user_id: PERSON_ID,
          },
        ],
        ...more,
      });
    const html = page(failed());
    expect(html).toContain(`data-action="failed-found-refund-${READ_ID}"`);
    // D-9: said to everybody
    expect(html).toContain('Whoever asked the provider or recorded this refund cannot confirm it');
    expect(html).toContain('Take back the record of a refund that failed: $50.00');
    expect(page(failed(), [])).not.toContain('failed-found-refund-');
    // another one that was found waits for that, and says so, below it
    const both = page(failed({ found_refunds: withFound('CAPTURED').found_refunds ?? [] }));
    expect(both).toContain(`found-refund-later-${READ_ID}`);
    expect(both).not.toContain(`data-action="found-refund-${READ_ID}"`);
    expect(both.indexOf('failed-found-refund-')).toBeLessThan(both.indexOf('found-refund-later-'));
    // nothing is said without the refund itself
    expect(page(failed({ refunds: [] }))).not.toContain('failed-found-refund-');
  });

  it('is not offered while a record of money given back another way waits: that is settled first (G-COM-005-40)', () => {
    const record = (standing: 'WAITING' | 'WITHDRAWN') => ({
      ...withFound('CAPTURED'),
      refunds: [
        refund({
          outside_records: [
            {
              id: REFUND_ID,
              amount: usd(2000),
              given_back_on: '2026-12-20',
              reference: 'TEST-REF 17',
              standing,
              proposed_by_user_id: PERSON_ID,
              proposed_at: '2026-12-20T10:00:00.000Z',
              confirmed_by_user_id: null,
              confirmed_at: null,
              withdrawn_by_user_id: null,
              withdrawn_at: null,
            },
          ],
        }),
      ],
    });
    const waits = page(record('WAITING'));
    expect(waits).not.toContain(`data-action="found-refund-${READ_ID}"`);
    expect(waits).toContain('Settle that first');
    expect(page(record('WITHDRAWN'))).toContain(`data-action="found-refund-${READ_ID}"`);
  });

  it('offers the look at the list from the charge only when no refund on the page offers it', () => {
    const charge = intent({ command: 'CapturePayment' });
    const asked = { refund_list_operation_id: OPERATION_ID };
    const apart = payment({ intents: [charge], refunds: [], ...asked });
    expect(listRequestApart(apart)?.operation_id).toBe(OPERATION_ID);
    expect(page(apart)).toContain(`data-action="refund-list-${OPERATION_ID}"`);
    const own = intent({ command: 'RefundPayment', refund_id: REFUND_ID });
    expect(
      listRequestApart(payment({ intents: [own], refunds: [refund()], ...asked })),
    ).toBeUndefined();
    expect(listRequestApart(payment({ intents: [charge] }))).toBeUndefined();
  });
});
