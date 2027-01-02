'use client';

import type { PayeeSetupResponse } from '@fixora/api-client';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { PAYMENT_STAFF_READ_PERMISSION } from '../../lib/access';
import { ACTION_KEY } from '../../lib/payments/offer';
import {
  type PaymentDeps,
  renewSetupAddress,
  startCompanySetup,
} from '../../lib/payments/payment-api';
import { useCompanySetup, usePaymentDeps } from '../../lib/payments/use-payment-data';
import type { ActionReportNames } from '../../lib/review/use-action';
import { ShellContext, useShell } from '../../lib/shell-context';
import {
  MOVES_NO_MONEY,
  NEEDS_SIGN_IN,
  NO_RELEASE_AFTER,
  PAYMENT_REPORTS,
  type PaymentContext,
  PaymentCommand,
  ReasonField,
  useReason,
} from './payment-forms';
import { useAnswers } from './payment-frame';
import { PaymentNotice } from './payment-notice';
import { useSetupAddresses } from './setup-address';
import { Loading } from '../blocks';

/**
 * A company's setup at the payment provider, on the company's page (FIX-OPSW-008; G-COM-002-7 and
 * G-COM-002-11 a; test money only): its start, and a new setup address once it has its account. What is
 * offered follows the server's own record, so nobody gets a button that cannot work here. One press is
 * one request, and nothing is sent again by itself. An address is shown and put away by
 * `setup-address.tsx`; this file never sees it.
 */
const REPORTS: ActionReportNames = Object.freeze({ ...PAYMENT_REPORTS, route: '/ops/credentials' });
const START = 'start-company-setup';
const NEW_ADDRESS = 'new-setup-address';
const HAS_ACCOUNT =
  'This company has its account at the payment provider. Fixora can pay it only after the provider says its setup is finished.';

interface FormProps {
  readonly companyId: string;
  readonly context: PaymentContext;
  readonly take: ReturnType<typeof useSetupAddresses>['take'];
}

/** The same request goes out again while an earlier one has no final answer: the server keeps its number. */
function StartSetup({ companyId, context, take, again }: FormProps & { readonly again: boolean }) {
  const reason = useReason(`company-${companyId}:${START}`);
  return (
    <>
      {again ? (
        <p>
          The setup of this company was started, but the payment provider gave no final answer yet.
          Starting again repeats the same request and makes no second account. Test money only.
        </p>
      ) : (
        <p>
          This company has no account at the payment provider yet, so Fixora cannot pay it. Start
          the setup here, then give the company the address where it enters its details. Test money
          only.
        </p>
      )}
      <PaymentCommand
        context={context}
        id={START}
        reportAs="start_company_setup"
        reports={REPORTS}
        title={again ? 'Start the payment setup again' : 'Start the payment setup'}
        statement={`This asks the payment provider to make an account for this company, and for the address where the company enters its details on the provider’s own pages. The address is shown once, on this page: have a direct way to the company ready, and stay on this page until the answer is here. If it is lost, a new one can be made here. Fixora can pay the company only after the provider says that its setup is finished. ${NO_RELEASE_AFTER} ${MOVES_NO_MONEY} ${NEEDS_SIGN_IN}`}
        valid={reason.valid}
        send={() => startCompanySetup(context.deps, companyId, reason.toSend)}
        onOk={(answer) => {
          reason.set('');
          return take(answer);
        }}
      >
        <ReasonField id={START} reason={reason} />
      </PaymentCommand>
    </>
  );
}

/** The company has its account, but the address where it finishes its setup was lost or ran out. */
function NewSetupAddress({
  companyId,
  context,
  take,
  known,
}: FormProps & { readonly known: boolean }) {
  const reason = useReason(`company-${companyId}:${NEW_ADDRESS}`);
  return (
    <>
      <p>
        {known
          ? `${HAS_ACCOUNT} Make a new address only if the earlier one was lost or ran out.`
          : 'Use this only if the company has its account at the payment provider and its setup address was lost or ran out.'}{' '}
        Test money only.
      </p>
      <PaymentCommand
        context={context}
        id={NEW_ADDRESS}
        reportAs="new_setup_address"
        reports={REPORTS}
        title="Make a new setup address"
        statement={`This asks the payment provider for a new address where the company finishes its setup. It is shown once, on this page: have a direct way to the company ready, and stay on this page until the answer is here. If you leave the page or sign out before you copy it, it is lost, and you must ask for another one. An earlier address may still work until its own end. ${NO_RELEASE_AFTER} ${MOVES_NO_MONEY} ${NEEDS_SIGN_IN}`}
        valid={reason.valid}
        send={() => renewSetupAddress(context.deps, companyId, reason.toSend)}
        onOk={(answer) => {
          reason.set('');
          return take(answer);
        }}
      >
        <ReasonField id={NEW_ADDRESS} reason={reason} />
      </PaymentCommand>
    </>
  );
}

function step(setup: PayeeSetupResponse, form: FormProps): ReactNode {
  switch (setup.state) {
    case 'NOT_STARTED':
    case 'STARTED':
      return <StartSetup key="start" {...form} again={setup.state === 'STARTED'} />;
    case 'HAS_ACCOUNT':
      return setup.addresses_available ? (
        <NewSetupAddress {...form} known />
      ) : (
        <p>
          {HAS_ACCOUNT} No setup address can be made here: this is switched off in this environment.
          You have missed nothing. It appears here once it is switched on.
        </p>
      );
    case 'NEEDS_PERSON':
      return (
        <p>
          An open item about this company’s account comes first. Settle it on the{' '}
          <Link className="in-text" href="/ops/payments">
            payments page
          </Link>
          , under “Company accounts that need a person”. No setup can be started and no address made
          before that.
        </p>
      );
    case 'NOT_AVAILABLE':
      return (
        <p>
          This company has no account at the payment provider yet, and none can be made here:
          setting up companies at the provider is switched off in this environment. You have missed
          nothing. The start appears here once it is switched on.
        </p>
      );
  }
}

function Setup({
  companyId,
  page,
  deps,
}: {
  readonly companyId: string;
  /** The page's own read: a new one reads the setup again. */
  readonly page: unknown;
  readonly deps: PaymentDeps;
}) {
  const shell = useShell();
  const reads = shell.permissions?.includes(PAYMENT_STAFF_READ_PERMISSION) === true;
  const { state, refresh, busy, offline } = useCompanySetup(reads ? companyId : undefined, page);
  const { codeNeeded, done, notice, handlers } = useAnswers(refresh);
  const { take, panels } = useSetupAddresses();
  const readRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const code = codeNeeded(readRefusal);
  if (code !== undefined) return code;
  const form: FormProps = { companyId, context: { ...handlers, deps }, take };
  const readFailed = readRefusal !== undefined;
  if (!reads) {
    // without the key to read how far the setup is, only the address is offered, as its own words say
    return (
      <>
        {done}
        {notice}
        {panels}
        <NewSetupAddress {...form} known={false} />
      </>
    );
  }
  return (
    <ShellContext.Provider
      value={{
        ...shell,
        staleLists: shell.staleLists === true || readFailed || offline,
        readFailed,
        readingAgain: shell.readingAgain === true || busy,
      }}
    >
      {done}
      {notice}
      {panels}
      {state.phase === 'loading' ? <Loading>Reading the payment setup.</Loading> : null}
      {readRefusal === undefined ? null : <PaymentNotice refusal={readRefusal} reads="unsaid" />}
      {state.phase === 'ready' ? step(state.data, form) : null}
    </ShellContext.Provider>
  );
}

export function CompanyPaymentSetup({
  companyId,
  page,
}: {
  readonly companyId: string;
  readonly page: unknown;
}) {
  const { permissions = [] } = useShell();
  const deps = usePaymentDeps();
  if (deps === undefined || !permissions.includes(ACTION_KEY.onboard)) return null;
  return (
    <section
      className="card single"
      aria-labelledby="setup-address-title"
      data-section="setup-address"
    >
      <h2 id="setup-address-title">Payment setup at the provider</h2>
      <Setup companyId={companyId} page={page} deps={deps} />
    </section>
  );
}
