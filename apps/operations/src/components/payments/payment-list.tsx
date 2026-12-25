'use client';

import type { ReconciliationItemListResponse } from '@fixora/api-client';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { OPS_QUEUE_PERMISSION, holdsAny } from '../../lib/access';
import { useServices } from '../../lib/app-context';
import { UNMATCHED_DISPUTE_CLOSE_EFFECT, beforeClosing, itemKind } from '../../lib/payments/labels';
import { amountText, isNoAmount } from '../../lib/payments/money';
import { ACTION_KEY, isUnmatched } from '../../lib/payments/offer';
import { closeUnmatchedItem, isUuid, unmatchedScope } from '../../lib/payments/payment-api';
import { useOpenItems, usePaymentCases, usePaymentDeps } from '../../lib/payments/use-payment-data';
import { caseStateLabel } from '../../lib/queues/filters';
import { ShellContext, useShell } from '../../lib/shell-context';
import { CheckedField, NOT_AN_IDENTIFIER } from '../checked-field';
import { QueueNotice } from '../queues/queue-notice';
import { shortRef, when } from '../review/labels';
import { NotForRealData } from '../review/not-for-real-data';
import {
  MOVES_NO_MONEY,
  NEEDS_SIGN_IN,
  PaymentCommand,
  type PaymentContext,
  ReasonField,
  useExceptionReport,
  useReason,
} from './payment-forms';
import { SecondFactorNeeded, useAnswers } from './payment-frame';
import { PaymentNotice } from './payment-notice';

/**
 * The payment exceptions (FIX-OPSW-008 D-1): the open items Commerce holds for a person, the cases of
 * the payments queue, and a payment or payout by its identifier. It lists what the server lists, oldest
 * first; no priority or age is worked out. The one command here closes a report that matches no payment
 * (G-COM-004-9): there is no payment page it could be closed on.
 */

const paymentHref = (id: string): string => `/ops/payments/${encodeURIComponent(id)}`;
const payoutHref = (id: string): string => `/ops/payments/payouts/${encodeURIComponent(id)}`;

type OpenItem = ReconciliationItemListResponse['items'][number];

const NO_PAYMENT = 'Tied to no payment.';

/** What to do with an item that names neither a payment nor a payout. */
function withoutPayment(item: OpenItem, mayClose: boolean): string {
  if (!isUnmatched(item))
    return `${NO_PAYMENT} It cannot be handled here yet: tell the commerce lead.`;
  return mayClose
    ? `${NO_PAYMENT} Close it below, under “Reports that match no payment”.`
    : `${NO_PAYMENT} Your account can see it, but not close it.`;
}

export function ItemTable({
  data,
  mayClose = false,
}: {
  readonly data: ReconciliationItemListResponse;
  readonly mayClose?: boolean;
}) {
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
              <th scope="row">{itemKind(item.kind, item.payout_id !== null).label}</th>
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
                  ? withoutPayment(item, mayClose)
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

export function CloseUnmatchedForm({
  context,
  item,
}: {
  readonly context: PaymentContext;
  readonly item: OpenItem;
}) {
  const id = `close-${item.id}`;
  const reason = useReason(unmatchedScope(item.id));
  const settled = useExceptionReport();
  const text = itemKind(item.kind);
  const before = beforeClosing(item);
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs="close_item"
      title={`Close the item: ${text.label}, opened ${when(item.detected_at)}`}
      statement={`${before} ${text.dispute ? `${UNMATCHED_DISPUTE_CLOSE_EFFECT} ` : ''}This closes the item under your name and cannot be undone. It changes no payment, no payout and nothing at the provider. ${MOVES_NO_MONEY} ${NEEDS_SIGN_IN}`}
      valid={reason.valid}
      send={() => closeUnmatchedItem(context.deps, item.id, item.version, reason.toSend)}
      onOk={() => {
        reason.set('');
        settled();
        return 'The item is closed.';
      }}
    >
      <p>
        {before} Write in the reason what you looked at and what you found.
        {isNoAmount(item.difference) ? '' : ` Amount: ${amountText(item.difference)}.`}
      </p>
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}

/** One item, folded away unless it was the only one when it came: a later item never folds it. */
function UnmatchedItem({
  item,
  only,
  context,
}: {
  readonly item: OpenItem;
  readonly only: boolean;
  readonly context: PaymentContext;
}) {
  const [open] = useState(only);
  return (
    <details open={open} data-unmatched={item.id}>
      <summary>
        {itemKind(item.kind).label}, opened {when(item.detected_at)}
      </summary>
      <CloseUnmatchedForm context={context} item={item} />
    </details>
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
      <CheckedField
        id={`open-${noun}-id`}
        label={noun === 'payment' ? 'Payment identifier' : 'Payout identifier'}
        value={value}
        invalid={value !== '' && !valid}
        error={NOT_AN_IDENTIFIER}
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
  const shell = useShell();
  const { permissions = [] } = shell;
  const queues = holdsAny(permissions, OPS_QUEUE_PERMISSION);
  const items = useOpenItems();
  const cases = usePaymentCases(queues);
  const deps = usePaymentDeps();
  const { blocked, done, notice, handlers } = useAnswers(items.refresh);
  const { reporter } = useServices();

  useEffect(() => {
    reporter.report({ kind: 'funnel', name: 'queue_opened', route: '/ops/payments' });
  }, [reporter]);

  const refusals = [items.state, cases.state].map((state) =>
    state.phase === 'failed' ? state.refusal : state.phase === 'ready' ? state.stale : undefined,
  );
  const secondFactor = blocked ?? refusals.find((refusal) => refusal?.effect === 'second_factor');
  if (secondFactor !== undefined) return <SecondFactorNeeded reference={secondFactor.reference} />;

  const { state } = items;
  const mayClose = permissions.includes(ACTION_KEY.close);
  const unmatched = state.phase === 'ready' && mayClose ? state.data.items.filter(isUnmatched) : [];
  const actionsOff = (state.phase === 'ready' && state.stale !== undefined) || items.offline;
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
            <ItemTable data={state.data} mayClose={mayClose} />
          </>
        ) : null}
      </section>
      {unmatched.length === 0 && done === null && notice === null ? null : (
        <section aria-labelledby="unmatched-title" data-section="actions">
          <h2 id="unmatched-title">Reports that match no payment</h2>
          {done}
          {notice}
          {unmatched.length > 0 ? (
            <p>
              The provider reported money that Fixora cannot tie to a payment. Look it up at the
              provider first.
            </p>
          ) : null}
          {deps === undefined ? null : (
            <ShellContext.Provider
              value={{ ...shell, staleLists: actionsOff, readingAgain: items.busy }}
            >
              {unmatched.map((item) => (
                <UnmatchedItem
                  key={item.id}
                  item={item}
                  only={unmatched.length === 1}
                  context={{ ...handlers, deps }}
                />
              ))}
            </ShellContext.Provider>
          )}
        </section>
      )}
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
