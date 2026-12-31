'use client';

import { useEffect, useId, useRef } from 'react';

import { useServices } from '../../lib/app-context';
import { type PaymentAsk, loadPaymentAsk } from '../../lib/payment/load';
import { ASK_COPY, paymentWordingShown } from '../../lib/payment/status';
import { useRevalidatingLoad } from '../../lib/property-dashboard/use-revalidating-load';
import { ROUTES } from '../../lib/routes';
import { type WorkOutcome, workChanges } from '../../lib/service-work/work-status';
import { Placeholder } from '../placeholder';

/** The work has a confirmed scope and did not end: only then can the payment page wait for the person. */
const canBeAsked = (outcome: WorkOutcome | undefined): boolean =>
  outcome !== undefined && outcome !== 'reviewing' && outcome !== 'neutral' && workChanges(outcome);

/**
 * What the payment page waits for, read for the pages of the work (FIX-HO-013, plan section 15); `none` also when it
 * is not known. `refused`: this reader does not pay, so no way to a page that refuses them. `undefined`: being read.
 * Read again when `tick` moves, never again for a reader the server refused, and not at all where the
 * payment wording is not shown (OD-W6-12).
 */
export function usePaymentAsk(
  work: { readonly id: string; readonly outcome: WorkOutcome } | undefined,
  tick = 0,
): PaymentAsk | 'none' | 'refused' | undefined {
  const { api, settings } = useServices();
  const id =
    work !== undefined && canBeAsked(work.outcome) && paymentWordingShown(settings.appEnv)
      ? work.id
      : undefined;
  const refused = useRef<string | undefined>(undefined);
  const { state, retry } = useRevalidatingLoad(
    async (correlationId, signal) => {
      if (id === undefined) return 'pending';
      if (refused.current === id) return { ok: true, data: 'refused' } as const;
      const answer = await loadPaymentAsk(api, id, correlationId, signal);
      if (answer !== 'pending' && answer.ok && answer.data === 'refused') refused.current = id;
      return answer;
    },
    `payment-ask:${id ?? 'none'}`,
  );
  useEffect(() => {
    if (tick > 0 && id !== undefined) retry();
    // a poll tick only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);
  if (id === undefined || state.phase === 'error') return 'none';
  return state.phase === 'success' ? state.data : undefined;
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
  return <PaymentAskCard requestId={requestId} ask={usePaymentAsk(work)} />;
}
