'use client';

import Link from 'next/link';
import { useEffect, useId, useRef } from 'react';

import { useServices } from '../../lib/app-context';
import { PAYMENT_OFF_TEXT } from '../../lib/payment/entry';
import { type PaymentAsk, loadPaymentAsk, loadPaymentReader } from '../../lib/payment/load';
import { ASK_COPY, NOT_THE_PAYER, paymentWordingShown } from '../../lib/payment/status';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { ROUTES } from '../../lib/routes';
import { type WorkOutcome, workChanges } from '../../lib/service-work/work-status';
import { Placeholder } from '../placeholder';
import { PaymentLink } from './payment-link';

/** The work as the server's list says it. `earlierIds`: a payment of an earlier work order can still be told. */
interface AskedWork {
  readonly id: string;
  readonly outcome: WorkOutcome;
  readonly earlierIds?: readonly string[];
}

/** The work has a confirmed scope and did not end: only then can the payment page wait for the person. */
const canBeAsked = (outcome: WorkOutcome): boolean =>
  outcome !== 'reviewing' && outcome !== 'neutral' && workChanges(outcome);

/**
 * What the payment page waits for, read for the pages of the work (FIX-HO-013, plan section 15); `none` also when it
 * is not known. `refused`: this reader does not pay, so no way to a page that refuses them, also after the work ended.
 * `undefined`: being read, or there is nothing about a payment yet. Read again when `tick` moves while a card can be
 * asked for, never again for a reader the server refused, and not at all where the payment wording is not shown
 * (OD-W6-12).
 */
export function usePaymentAsk(
  work: AskedWork | undefined,
  tick = 0,
): PaymentAsk | 'off' | 'none' | 'refused' | undefined {
  const { api, settings } = useServices();
  const isShown = paymentWordingShown(settings.appEnv);
  // no price is confirmed yet, and no earlier work can have been charged
  const isTooEarly = work?.outcome === 'reviewing' && !work.earlierIds?.length;
  const id = work !== undefined && isShown && !isTooEarly ? work.id : undefined;
  const mayAsk = work !== undefined && canBeAsked(work.outcome);
  const refused = useRef<string | undefined>(undefined);
  const { state, retry } = useRevalidatingLoad(
    async (correlationId, signal) => {
      if (id === undefined) return 'pending';
      if (refused.current === id) return { ok: true, data: 'refused' } as const;
      const load = mayAsk ? loadPaymentAsk : loadPaymentReader;
      const answer = await load(api, id, correlationId, signal);
      if (answer !== 'pending' && answer.ok && answer.data === 'refused') refused.current = id;
      return answer;
    },
    `payment-ask:${id ?? 'none'}`,
  );
  useEffect(() => {
    if (tick > 0 && id !== undefined && mayAsk) retry();
    // a poll tick only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);
  // the same work can be asked about from now on: what was read before says only who reads
  const before = useRef({ id, mayAsk });
  useEffect(() => {
    const isNew = before.current.id === id && !before.current.mayAsk && mayAsk;
    before.current = { id, mayAsk };
    if (isNew) retry();
  }, [id, mayAsk, retry]);
  if (isTooEarly) return undefined;
  if (id === undefined || state.phase === 'error') return 'none';
  if (state.phase !== 'success') return undefined;
  return mayAsk || state.data === 'refused' ? state.data : 'none';
}

/** The quiet way to the payment page; to a reader the server refuses there, who can pay instead. */
export function PaymentWay({
  requestId,
  ask,
}: {
  readonly requestId: string;
  readonly ask: ReturnType<typeof usePaymentAsk>;
}) {
  if (ask === 'none' || ask === 'off') return <PaymentLink requestId={requestId} />;
  if (ask !== 'refused') return null;
  return (
    <p data-testid="payment-not-yours">
      {NOT_THE_PAYER} <Placeholder status="not-for-release" testId="payment-not-yours-draft" />
    </p>
  );
}

/** Says what is asked for, and leads there; nothing when nothing is. A plain link, as `PaymentLink`: the payment page is a document load. */
export function PaymentAskCard({
  requestId,
  ask,
}: {
  readonly requestId: string;
  readonly ask: ReturnType<typeof usePaymentAsk>;
}) {
  const heading = useId();
  if (ask === undefined || ask === 'none' || ask === 'refused') return null;
  if (ask === 'off') {
    return (
      <section data-testid="payment-ask" data-ask="off" aria-labelledby={heading}>
        <h2 id={heading}>The payment for this work</h2>
        <p>
          {PAYMENT_OFF_TEXT}{' '}
          <Link className="in-text" href={ROUTES.support}>
            Fixora support can help
          </Link>{' '}
          <Placeholder status="not-for-release" testId="payment-ask-not-for-release" />
        </p>
      </section>
    );
  }
  const { title, text, link } = ASK_COPY[ask];
  return (
    <section data-testid="payment-ask" data-ask={ask} aria-labelledby={heading}>
      <h2 id={heading}>{title}</h2>
      <p>
        {text} <Placeholder status="not-for-release" testId="payment-ask-not-for-release" />
      </p>
      <p>
        <a
          href={ROUTES.servicePayment(requestId)}
          className="button"
          data-testid="service-payment-link"
        >
          {link}
        </a>
      </p>
    </section>
  );
}

/** Both in one, for the pages of a change: that lane reads and words no money (its source scan). */
export function NextMoneyStep({
  requestId,
  work,
}: {
  readonly requestId: string;
  readonly work: { readonly id: string; readonly outcome: WorkOutcome };
}) {
  const ask = usePaymentAsk(work);
  if (ask === 'refused') return <PaymentWay requestId={requestId} ask={ask} />;
  return <PaymentAskCard requestId={requestId} ask={ask} />;
}
