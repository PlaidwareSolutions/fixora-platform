'use client';

import { StateView } from '@fixora/staff-shell';
import Link from 'next/link';
import { type ReactNode, useEffect, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { type PaymentDeps, isUuid } from '../../lib/payments/payment-api';
import type { PaymentRefusal } from '../../lib/payments/refusals';
import { type PaymentRead, usePaymentDeps } from '../../lib/payments/use-payment-data';
import { ShellContext, useShell } from '../../lib/shell-context';
import { NotForRealData } from '../review/not-for-real-data';
import type { PaymentContext } from './payment-forms';
import { PaymentNotice } from './payment-notice';

/**
 * What the payment and the payout page share (FIX-OPSW-008 D-10): the read's states, the second factor,
 * the offline notice, Refresh, the last message and the last refusal. Every action is off while the
 * browser is offline, after a failed re-read and while a read is in flight.
 */

export function SecondFactorNeeded({ reference }: { readonly reference: string }) {
  const { retryAccess } = useShell();
  return (
    <>
      <StateView state="second_factor_required" reference={reference} />
      {retryAccess === undefined ? null : (
        <button type="button" onClick={retryAccess}>
          Enter the code
        </button>
      )}
    </>
  );
}

export function RecordPage<T>({
  heading,
  recordId,
  noun,
  read,
  children,
}: {
  readonly heading: string;
  readonly recordId: string;
  readonly noun: 'payment' | 'payout';
  readonly read: PaymentRead<T>;
  readonly children: (data: T, context: PaymentContext, notice: ReactNode) => ReactNode;
}) {
  const { state, refresh, busy, offline } = read;
  const deps: PaymentDeps | undefined = usePaymentDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const [blocked, setBlocked] = useState<PaymentRefusal | undefined>(undefined);
  const [notice, setNotice] = useState<PaymentRefusal | undefined>(undefined);
  const [done, setDone] = useState<string | undefined>(undefined);
  const valid = isUuid(recordId);

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'case_opened', route: '/ops/payments' });
  }, [reporter]);

  const readRefusal =
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined;
  const secondFactor =
    blocked ?? (readRefusal?.effect === 'second_factor' ? readRefusal : undefined);
  if (secondFactor !== undefined) return <SecondFactorNeeded reference={secondFactor.reference} />;

  const actionsOff = (state.phase === 'ready' && state.stale !== undefined) || offline;
  return (
    <>
      <h1>{heading}</h1>
      <NotForRealData />
      <p>
        <Link href="/ops/payments">Back to the payments</Link>
      </p>
      <p>
        <button
          type="button"
          disabled={busy && valid}
          onClick={() => {
            shell.retryAccess?.();
            refresh();
          }}
        >
          Refresh
        </button>
      </p>
      {offline ? (
        <p className="notice" role="status" data-testid="offline">
          You are offline. Actions are switched off; the {noun} is read again when you are back
          online. What you typed is kept.
        </p>
      ) : null}
      {done === undefined ? null : (
        <p role="status" data-testid="done">
          {done}
        </p>
      )}
      {valid ? null : (
        <p role="status" data-testid="not-found">
          That is not a {noun} identifier.
        </p>
      )}
      {valid && state.phase === 'loading' ? <p role="status">Reading the {noun}.</p> : null}
      {valid && state.phase === 'failed' ? <PaymentNotice refusal={state.refusal} /> : null}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <PaymentNotice refusal={state.stale} />
      ) : null}
      {valid && state.phase === 'ready' && deps !== undefined ? (
        <ShellContext.Provider value={{ ...shell, staleLists: actionsOff, readingAgain: busy }}>
          {children(
            state.data,
            {
              deps,
              onDone: (message) => {
                setDone(message);
                refresh();
              },
              onRefetch: refresh,
              onBlock: setBlocked,
              onNotice: (refusal) => {
                if (refusal !== undefined) setDone(undefined);
                setNotice(refusal);
              },
            },
            notice === undefined ? null : <PaymentNotice refusal={notice} />,
          )}
        </ShellContext.Provider>
      ) : null}
    </>
  );
}
