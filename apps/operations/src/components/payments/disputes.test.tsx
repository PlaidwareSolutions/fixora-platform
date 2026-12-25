import type { StaffPaymentResponse } from '@fixora/api-client';
import { expect, it } from 'vitest';

import { PERSON_ID, payment } from '../../lib/payments/fixtures';
import type { PaymentDeps } from '../../lib/payments/payment-api';
import { ShellContext } from '../../lib/shell-context';
import { CONFIGURED, render, scriptedProvider, testServices } from '../../lib/test-services';
import { ASKER_CANNOT_SEND } from './dispute-check';
import { PaymentBody } from './payment-workbench';

/** The check of the disputes on a payment's page (FIX-OPSW-008; G-COM-005-5). */
const noop = (): void => undefined;

function page(data: StaffPaymentResponse, permissions = ['payment.reconcile']): string {
  const { services } = testServices(scriptedProvider(), CONFIGURED);
  return render(
    services,
    <ShellContext.Provider value={{ userId: PERSON_ID, staleLists: undefined, permissions }}>
      <PaymentBody
        payment={data}
        context={{
          deps: { drafts: services.drafts } as unknown as PaymentDeps,
          onDone: noop,
          onRefetch: noop,
          onBlock: noop,
          onNotice: noop,
        }}
        notice={null}
      />
    </ShellContext.Provider>,
  );
}
const BUTTON = 'data-action="payment-check-disputes"';
const checked = (allows_payout: boolean) => ({
  finding: 'ALL_WON' as const,
  allows_payout,
  checked_at: '2026-12-22T10:00:00.000Z',
});

it('is offered with payment.reconcile only, and says so to others', () => {
  const disputed = payment({ state: 'DISPUTED' });
  expect(page(disputed)).toContain(BUTTON);
  const others = page(disputed, ['payment.refund', 'payout.release']);
  expect(others).not.toContain(BUTTON);
  expect(others).toContain('not-your-action');
  expect(others).not.toContain('no-action');
});

it('says that a payout it stops can often, not always, be started again by somebody else (G-COM-005-9, -23)', () => {
  expect(ASKER_CANNOT_SEND).toContain(
    'Another staff member can often start it again, but not always',
  );
  expect(ASKER_CANNOT_SEND).toContain('it may be that nobody can send it');
  expect(ASKER_CANNOT_SEND).not.toContain('for good');
});

it('shows what the latest check found with the disputes, also without the permission', () => {
  expect(page(payment({ state: 'DISPUTED' }))).not.toContain('data-testid="dispute-check"');
  const good = page(payment({ state: 'DISPUTED', dispute_check: checked(true) }), []);
  expect(good).toMatch(/data-testid="dispute-check">Checked at the provider [^<]*2026/);
  expect(good).toContain('another staff member can ask to send the payout');
  const taken = page(payment({ state: 'DISPUTED', dispute_check: checked(false) }), []);
  expect(taken).toContain('no longer counts');
  expect(taken).not.toContain('can ask to send');
});
