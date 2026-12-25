'use client';

import type { ReconciliationItemListResponse } from '@fixora/api-client';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { OPS_QUEUE_PERMISSION, holdsAny } from '../../lib/access';
import { useServices } from '../../lib/app-context';
import { itemKind } from '../../lib/payments/labels';
import { amountText, isNoAmount } from '../../lib/payments/money';
import { isUuid } from '../../lib/payments/payment-api';
import { useOpenItems, usePaymentCases } from '../../lib/payments/use-payment-data';
import { caseStateLabel } from '../../lib/queues/filters';
import { useShell } from '../../lib/shell-context';
import { QueueNotice } from '../queues/queue-notice';
import { shortRef, when } from '../review/labels';
import { NotForRealData } from '../review/not-for-real-data';
import { PaymentField } from './payment-forms';
import { SecondFactorNeeded } from './payment-frame';
import { PaymentNotice } from './payment-notice';

/**
 * The payment exceptions (FIX-OPSW-008 D-1): the open items Commerce holds for a person, the cases of
 * the payments queue, and a payment or payout by its identifier. It lists what the server lists, oldest
 * first; no priority or age is worked out.
 */

const paymentHref = (id: string): string => `/ops/payments/${encodeURIComponent(id)}`;
const payoutHref = (id: string): string => `/ops/payments/payouts/${encodeURIComponent(id)}`;

type OpenItem = ReconciliationItemListResponse['items'][number];

export function ItemTable({ data }: { readonly data: ReconciliationItemListResponse }) {
  if (data.items.length === 0) return <p data-testid="open-items-empty">No item is open.</p>;
  return (
    <>
      <table>
        <caption>Oldest first</caption>
        <thead>
          <tr>
            <th scope="col">What happened</th>
            <th scope="col">Opened</th>
            <th scope="col">Difference</th>
            <th scope="col">Where to handle it</th>
          </tr>
        </thead>
        <tbody>
          {data.items.map((item: OpenItem) => (
            <tr key={item.id} data-item={item.id}>
              <th scope="row">{itemKind(item.kind).label}</th>
              <td>{when(item.detected_at)}</td>
              <td>{isNoAmount(item.difference) ? 'None' : amountText(item.difference)}</td>
              <td>
                {item.payment_id === null ? null : (
                  <Link href={paymentHref(item.payment_id)}>
                    Open payment {shortRef(item.payment_id)}
                  </Link>
                )}{' '}
                {item.payout_id === null ? null : (
                  <Link href={payoutHref(item.payout_id)}>
                    Open payout {shortRef(item.payout_id)}
                  </Link>
                )}
                {item.payment_id === null && item.payout_id === null
                  ? 'Tied to no payment. It cannot be handled here yet: tell the commerce lead.'
                  : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {data.truncated ? (
        <p data-testid="open-items-truncated">
          More items are open than are shown; the oldest are listed first.
        </p>
      ) : null}
    </>
  );
}

function OpenById({ noun }: { readonly noun: 'payment' | 'payout' }) {
  const [value, setValue] = useState('');
  const id = value.trim().toLowerCase();
  const valid = isUuid(id);
  return (
    <form
      aria-label={`Open a ${noun} by identifier`}
      onSubmit={(event) => {
        event.preventDefault();
      }}
    >
      <PaymentField
        id={`open-${noun}-id`}
        label={noun === 'payment' ? 'Payment identifier' : 'Payout identifier'}
        value={value}
        error={
          value !== '' && !valid
            ? 'This is not a full identifier. Paste it exactly as a screen shows it.'
            : undefined
        }
        onChange={setValue}
      />
      {valid ? (
        <Link
          href={noun === 'payment' ? paymentHref(id) : payoutHref(id)}
          data-testid={`open-${noun}`}
        >
          Open {noun} {shortRef(id)}
        </Link>
      ) : null}
    </form>
  );
}

function Cases({ cases }: { readonly cases: ReturnType<typeof usePaymentCases> }) {
  const { state } = cases;
  return (
    <>
      {state.phase === 'loading' ? <p role="status">Reading the cases.</p> : null}
      {state.phase === 'failed' ? <QueueNotice refusal={state.refusal} /> : null}
      {state.phase === 'ready' && state.stale !== undefined ? (
        <QueueNotice refusal={state.stale} />
      ) : null}
      {state.phase === 'ready' && (state.data === null || state.data.cases.length === 0) ? (
        <p data-testid="payment-cases-empty">No case is open.</p>
      ) : null}
      {state.phase === 'ready' && state.data !== null && state.data.cases.length > 0 ? (
        <>
          <ul data-testid="payment-cases">
            {state.data.cases.map((c) => (
              <li key={c.id}>
                <Link href={`/ops/cases/${encodeURIComponent(c.id)}`}>
                  Open case {shortRef(c.id)}
                </Link>
                : {caseStateLabel(c.state)}, opened {when(c.opened_at)}.{' '}
                {c.subject_type === 'PAYMENT' ? (
                  <Link href={paymentHref(c.subject_id)}>
                    Open payment {shortRef(c.subject_id)}
                  </Link>
                ) : null}
                {c.subject_type === 'PAYOUT' ? (
                  <Link href={payoutHref(c.subject_id)}>Open payout {shortRef(c.subject_id)}</Link>
                ) : null}
              </li>
            ))}
          </ul>
          {state.data.has_more ? <p>More cases are open than are shown.</p> : null}
        </>
      ) : null}
    </>
  );
}

export function PaymentList() {
  const { permissions = [] } = useShell();
  const queues = holdsAny(permissions, OPS_QUEUE_PERMISSION);
  const items = useOpenItems();
  const cases = usePaymentCases(queues);
  const { reporter } = useServices();

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'queue_opened', route: '/ops/payments' });
  }, [reporter]);

  const refusals = [items.state, cases.state].map((state) =>
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined,
  );
  const secondFactor = refusals.find((refusal) => refusal?.effect === 'second_factor');
  if (secondFactor !== undefined) return <SecondFactorNeeded reference={secondFactor.reference} />;

  const { state } = items;
  return (
    <>
      <h1>Payments</h1>
      <NotForRealData />
      <p>
        Test money only. This page lists the payments and payouts that need a person. It moves no
        money.
      </p>
      <p>
        <button
          type="button"
          disabled={items.busy}
          onClick={() => {
            items.refresh();
            cases.refresh();
          }}
        >
          Refresh
        </button>
      </p>
      {items.offline ? (
        <p className="notice" role="status" data-testid="offline">
          You are offline. The lists are read again when you are back online.
        </p>
      ) : null}
      <section aria-labelledby="open-items-title" data-section="open-items">
        <h2 id="open-items-title">Open items</h2>
        {state.phase === 'loading' ? <p role="status">Reading the open items.</p> : null}
        {state.phase === 'failed' ? <PaymentNotice refusal={state.refusal} /> : null}
        {state.phase === 'ready' ? (
          <>
            {state.stale === undefined ? null : <PaymentNotice refusal={state.stale} />}
            <ItemTable data={state.data} />
          </>
        ) : null}
      </section>
      <section aria-labelledby="payment-cases-title" data-section="payment-cases">
        <h2 id="payment-cases-title">Cases about failed charges and payouts</h2>
        {queues ? (
          <Cases cases={cases} />
        ) : (
          <p data-testid="cases-not-yours">Your account cannot see the case queues.</p>
        )}
      </section>
      <section aria-labelledby="open-by-id-title" data-section="open-by-id">
        <h2 id="open-by-id-title">Open by identifier</h2>
        <OpenById noun="payment" />
        <OpenById noun="payout" />
      </section>
    </>
  );
}
