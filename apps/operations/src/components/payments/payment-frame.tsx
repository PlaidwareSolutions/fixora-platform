'use client';

import { StateView } from '@fixora/staff-shell';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import { useServices } from '../../lib/app-context';
import { type PaymentDeps, isUuid } from '../../lib/payments/payment-api';
import type { PaymentRefusal } from '../../lib/payments/refusals';
import { type PaymentRead, usePaymentDeps } from '../../lib/payments/use-payment-data';
import { ShellContext, useShell } from '../../lib/shell-context';
import type { PaymentContext } from './payment-forms';
import { PaymentNotice } from './payment-notice';
import { Empty, Loading } from '../blocks';
import { PageHead, RefreshButton } from '../page-head';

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

/** The server's last answer, shown where the focus can go to, and what the actions tell the page. */
export function useAnswers(refresh: () => void): {
  readonly blocked: PaymentRefusal | undefined;
  readonly done: ReactNode;
  readonly notice: ReactNode;
  readonly handlers: Omit<PaymentContext, 'deps'>;
} {
  const [blocked, setBlocked] = useState<PaymentRefusal | undefined>(undefined);
  const [notice, setNotice] = useState<PaymentRefusal | undefined>(undefined);
  const [done, setDone] = useState<string | undefined>(undefined);
  /** Counts the server's answers, also two with the same words. */
  const [answers, setAnswers] = useState(0);
  const answer = useRef<HTMLDivElement>(null);

  // An answer can take the panel that was used away (a charge that was made, a request to ask again).
  // The focus then goes to the answer, unless it went back to a button or the person moved on.
  useEffect(() => {
    if (answers === 0) return;
    if (document.activeElement === null || document.activeElement === document.body) {
      answer.current?.focus();
    }
  }, [answers]);

  return {
    blocked,
    done:
      done === undefined ? null : (
        <div ref={answer} tabIndex={-1}>
          <p className="done" role="status" data-testid="done">
            {done}
          </p>
        </div>
      ),
    notice:
      notice === undefined ? null : (
        <div ref={answer} tabIndex={-1}>
          <PaymentNotice refusal={notice} />
        </div>
      ),
    handlers: {
      onDone: (message) => {
        setDone(message);
        setAnswers((count) => count + 1);
        refresh();
      },
      onRefetch: refresh,
      onBlock: setBlocked,
      onNotice: (refusal) => {
        setNotice(refusal);
        if (refusal === undefined) return;
        setDone(undefined);
        setAnswers((count) => count + 1);
      },
    },
  };
}

export function RecordPage<T>({
  heading,
  chip,
  recordId,
  noun,
  read,
  children,
}: {
  readonly heading: string;
  /** The record's state in the head, once it is read. */
  readonly chip: (data: T) => string;
  readonly recordId: string;
  readonly noun: 'payment' | 'payout';
  readonly read: PaymentRead<T>;
  readonly children: (data: T, context: PaymentContext, notice: ReactNode) => ReactNode;
}) {
  const { state, refresh, busy, offline } = read;
  const deps: PaymentDeps | undefined = usePaymentDeps();
  const shell = useShell();
  const { reporter } = useServices();
  const { blocked, done, notice, handlers } = useAnswers(refresh);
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
      <PageHead
        title={heading}
        back={{ href: '/ops/payments', label: 'Back to the payments' }}
        state={state.phase === 'ready' ? chip(state.data) : undefined}
      >
        <RefreshButton
          busy={busy && valid}
          onRefresh={() => {
            shell.retryAccess?.();
            refresh();
          }}
        />
      </PageHead>
      {offline ? (
        <p className="notice" role="status" data-testid="offline">
          You are offline. Actions are switched off; the {noun} is read again when you are back
          online. What you typed is kept.
        </p>
      ) : null}
      {done}
      {valid ? null : (
        <Empty icon="search" testId="not-found" announced>
          That is not a {noun} identifier.
        </Empty>
      )}
      {valid && state.phase === 'loading' ? <Loading>Reading the {noun}.</Loading> : null}
      {valid && state.phase === 'failed' ? <PaymentNotice refusal={state.refusal} /> : null}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <PaymentNotice refusal={state.stale} />
      ) : null}
      {valid && state.phase === 'ready' && deps !== undefined ? (
        <ShellContext.Provider value={{ ...shell, staleLists: actionsOff, readingAgain: busy }}>
          {children(state.data, { ...handlers, deps }, notice)}
        </ShellContext.Provider>
      ) : null}
    </>
  );
}
