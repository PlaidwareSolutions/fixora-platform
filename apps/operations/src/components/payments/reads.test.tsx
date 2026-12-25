import type { StaffPaymentResponse } from '@fixora/api-client';
import { describe, expect, it } from 'vitest';

import {
  OPERATION_ID,
  PERSON_ID,
  READ_ID,
  intent,
  payment,
  usd,
} from '../../lib/payments/fixtures';
import type { PaymentIntent } from '../../lib/payments/offer';
import type { PaymentDeps } from '../../lib/payments/payment-api';
import { createReleaseKeys } from '../../lib/payments/release-keys';
import { ShellContext } from '../../lib/shell-context';
import { CONFIGURED, render, scriptedProvider, testServices } from '../../lib/test-services';
import type { PaymentContext } from './payment-forms';
import { PaymentBody } from './payment-workbench';

/**
 * The check and the confirmation of a charge and of a wrong hold on the payment's page (FIX-OPSW-008).
 * Which case offers which is the table of `read-offer.test.ts`; what is sent is proved in the browser
 * suite (`e2e/specs/provider-reads.spec.ts`).
 */
const noop = (): void => undefined;

function page(
  data: StaffPaymentResponse,
  permissions: readonly string[] = ['payment.reconcile'],
): string {
  const { services } = testServices(scriptedProvider(), CONFIGURED);
  const context: PaymentContext = {
    deps: { drafts: services.drafts } as unknown as PaymentDeps,
    onDone: noop,
    onRefetch: noop,
    onBlock: noop,
    onNotice: noop,
  };
  const keys = createReleaseKeys(() => ({
    getItem: () => null,
    setItem: noop,
    removeItem: noop,
  }));
  return render(
    services,
    <ShellContext.Provider value={{ userId: PERSON_ID, staleLists: undefined, permissions }}>
      <PaymentBody payment={data} context={context} notice={null} keys={keys} />
    </ShellContext.Provider>,
  );
}

const closed = (
  kind: 'charge' | 'hold',
  found: NonNullable<PaymentIntent['provider_read']>['found'] | null,
  overrides: Partial<PaymentIntent> = {},
): StaffPaymentResponse =>
  payment({
    state: kind === 'charge' ? 'CAPTURE_PENDING' : 'AUTHORIZATION_PENDING',
    intents: [
      intent({
        command: kind === 'charge' ? 'CapturePayment' : 'AuthorizePayment',
        resolution: 'RECONCILIATION',
        resolved_at: '2026-12-20T11:05:00.000Z',
        provider_answer:
          kind === 'charge'
            ? { status: 'DECLINED', amount: null, needs_confirmation: false }
            : { status: 'CONFIRMED', amount: usd(28000), needs_confirmation: false },
        provider_read:
          found === null ? null : { id: READ_ID, found, read_at: '2026-12-21T09:30:00.000Z' },
        ...overrides,
      }),
    ],
  });
const actions = (markup: string): string[] =>
  [...markup.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1] ?? '');
const textOf = (markup: string, testId: string): string =>
  new RegExp(`data-testid="${testId}"[^>]*>([^<]*)<`).exec(markup)?.[1] ?? 'not on the page';

describe('reading a charge and a hold at the provider', () => {
  it.each([
    ['charge', 'SUCCEEDED', 'DECLINED'],
    ['hold', 'DECLINED', 'SUCCEEDED'],
  ] as const)('a %s: checked first, confirmed only on a read that shows %s', (kind, yes, no) => {
    const check = `${kind}-check-${OPERATION_ID}`;
    const unread = page(closed(kind, null));
    expect(actions(unread)).toEqual([check]);
    expect(textOf(unread, `${kind}-read-${OPERATION_ID}`)).toContain('No staff member has asked');
    for (const found of [no, 'NOTHING'] as const) {
      expect(actions(page(closed(kind, found)))).toEqual([check]);
    }
    const shown = page(closed(kind, yes));
    expect(actions(shown)).toEqual([`${kind}-confirm-${OPERATION_ID}`, check]);
    expect(textOf(shown, `${kind}-found-${OPERATION_ID}`)).toMatch(/^Asked .*2026/);
  });

  it('a read that settles nothing says so, and is never written as done', () => {
    const line = (kind: 'charge' | 'hold', found: 'DECLINED' | 'NOTHING') =>
      textOf(page(closed(kind, found)), `${kind}-read-${OPERATION_ID}`);
    expect(line('charge', 'NOTHING')).toContain('That is no proof that the card was not charged');
    expect(line('charge', 'DECLINED')).toContain('nothing to confirm: tell the commerce lead');
    expect(line('hold', 'NOTHING')).toContain('did not show that the hold is gone');
  });

  it('without the permission there is no button, and the page says that some are missing', () => {
    const markup = page(closed('charge', 'SUCCEEDED'), []);
    expect(actions(markup)).toEqual([]);
    expect(markup).toContain('not-your-action');
    expect(page(closed('charge', 'SUCCEEDED'))).not.toContain('not-your-action');
  });

  it('an open request keeps its one question, shows what a read found, and can be confirmed', () => {
    const open: Partial<PaymentIntent> = {
      resolution: null,
      resolved_at: null,
      provider_answer: { status: 'UNKNOWN', amount: null, needs_confirmation: false },
    };
    const markup = page(closed('charge', 'SUCCEEDED', open));
    expect(actions(markup).sort()).toEqual([
      `ask-${OPERATION_ID}`,
      `charge-confirm-${OPERATION_ID}`,
    ]);
    expect(textOf(page(closed('charge', 'NOTHING', open)), 'provider-read')).toContain('no proof');
  });

  it('a charge whose amount cannot be read is shown, and says so instead of an amount', () => {
    const markup = page(
      closed('charge', 'SUCCEEDED', { amount: { amount_minor: 1.5, currency: 'USD' } }),
    );
    expect(textOf(markup, `charge-found-${OPERATION_ID}`)).not.toContain('$');
  });
});
