'use client';

import { ACTION_KEY } from '../../lib/payments/offer';
import { renewSetupAddress } from '../../lib/payments/payment-api';
import { usePaymentDeps } from '../../lib/payments/use-payment-data';
import type { ActionReportNames } from '../../lib/review/use-action';
import { useShell } from '../../lib/shell-context';
import {
  MOVES_NO_MONEY,
  NEEDS_SIGN_IN,
  PAYMENT_REPORTS,
  PaymentCommand,
  ReasonField,
  useReason,
} from './payment-forms';
import { SecondFactorNeeded, useAnswers } from './payment-frame';
import { useSetupAddresses } from './setup-address';

/**
 * "Make a new setup address" on a company's page (G-COM-002-11 a; test money only): the company has its
 * account at the payment provider, but the address where it finishes its setup was lost or ran out. One
 * press is one request, and nothing is sent again by itself. The address is shown and put away by
 * `setup-address.tsx`; this file never sees it.
 */
const REPORTS: ActionReportNames = Object.freeze({ ...PAYMENT_REPORTS, route: '/ops/credentials' });
const ID = 'new-setup-address';
/** The answer changes nothing the company's page shows: there is nothing to read again. */
const nothingToRead = (): void => undefined;

export function NewSetupAddress({ companyId }: { readonly companyId: string }) {
  const { permissions = [] } = useShell();
  const deps = usePaymentDeps();
  const reason = useReason(`company-${companyId}:new-setup-address`);
  const { blocked, done, notice, handlers } = useAnswers(nothingToRead);
  const { take, panels } = useSetupAddresses();
  if (deps === undefined || !permissions.includes(ACTION_KEY.onboard)) return null;
  return (
    <section
      className="card single"
      aria-labelledby="setup-address-title"
      data-section="setup-address"
    >
      <h2 id="setup-address-title">Payment setup at the provider</h2>
      {blocked === undefined ? (
        <>
          <p>
            Use this only if the company has its account at the payment provider and its setup
            address was lost or ran out. Test money only.
          </p>
          {done}
          {notice}
          {panels}
          <PaymentCommand
            context={{ ...handlers, deps }}
            id={ID}
            reportAs="new_setup_address"
            reports={REPORTS}
            title="Make a new setup address"
            statement={`This asks the payment provider for a new address where the company finishes its setup. It is shown once, on this page: have a direct way to the company ready, and stay on this page until the answer is here. If you leave the page or sign out before you copy it, it is lost, and you must ask for another one. An earlier address may still work until its own end. ${MOVES_NO_MONEY} ${NEEDS_SIGN_IN}`}
            valid={reason.valid}
            send={() => renewSetupAddress(deps, companyId, reason.toSend)}
            onOk={(answer) => {
              reason.set('');
              return take(answer);
            }}
          >
            <ReasonField id={ID} reason={reason} />
          </PaymentCommand>
        </>
      ) : (
        <SecondFactorNeeded reference={blocked.reference} />
      )}
    </section>
  );
}
