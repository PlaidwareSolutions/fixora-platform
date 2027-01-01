'use client';

import type { StaffPaymentResponse } from '@fixora/api-client';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { chargeNotMade } from '../../lib/payments/charge-again';
import {
  failedFoundRefundsOf,
  foundRefundsOf,
  listRequestApart,
} from '../../lib/payments/found-refund';
import { isDeclinedCharge, isNotTaken, notTakenOf } from '../../lib/payments/not-taken';
import { NotTakenActions } from './not-taken-actions';
import { missingPayoutItem } from '../../lib/payments/charge-check';
import {
  COMMAND_LABEL,
  HOLD_ENDED,
  HOLD_ENDED_NEXT,
  PAYMENT_STATE,
  PAYOUT_STATE,
  SHOW_MORE,
  disputeText,
  itemText,
  pendingInWords,
  requestInWords,
} from '../../lib/payments/labels';
import { isHoldKept } from '../../lib/payments/kept-hold';
import { customerRecordItem, isLostCustomerRecord } from '../../lib/payments/lost-records';
import { amountText, isNoAmount } from '../../lib/payments/money';
import {
  ACTION_KEY,
  callOffer,
  isUnsentRefund,
  canClose,
  kindOf,
  requestsOf,
  canCheckDisputes,
  moneyOffer,
  stateOf,
} from '../../lib/payments/offer';
import {
  type Asker,
  isUuid,
  paymentScope,
  recoverCustomerRecord,
} from '../../lib/payments/payment-api';
import { newHoldItem } from '../../lib/payments/new-hold';
import {
  isBeyondReading,
  isNumberUsed,
  readOffer,
  replacedReleaseOffers,
} from '../../lib/payments/read-offer';
import {
  feeAtProviderInWords,
  isRefundJudged,
  isWithBank,
  outsideOffer,
  refundInWords,
  refundItemText,
  refundOffer,
} from '../../lib/payments/refund-offer';
import { releaseKeys } from '../../lib/payments/release-keys';
import { paymentTimeline } from '../../lib/payments/timeline';
import { usePayment } from '../../lib/payments/use-payment-data';
import { useShell } from '../../lib/shell-context';
import { Bench } from '../blocks';
import { shortRef, when } from '../review/labels';
import { ChargeAgainForm } from './charge-again';
import { CheckChargeForm } from './charge-check';
import {
  CallForm,
  CaptureForm,
  CloseItemForm,
  RefundAgainForm,
  RefundForm,
} from './payment-actions';
import { CheckDisputesForm, DisputeCheckResult } from './dispute-check';
import { FoundRefundActions, TakeBackFoundRefundForm } from './found-refunds';
import { KeptHold, KeptHoldDecisions } from './kept-hold';
import { LostRecord } from './lost-record';
import { NeedsAnotherPerson, type PaymentContext } from './payment-forms';
import { RecordPage } from './payment-frame';
import { ReadActions } from './read-actions';
import { RefundActions, RefundListForm } from './refund-actions';
import { RefundOutsideActions } from './refund-outside';

/**
 * One payment's workbench (FIX-OPSW-008 D-1): what Commerce recorded, what the provider answered, the
 * open items and the commands the state allows. Everything shown is the server's read; no total is
 * computed, no provider reference, card detail or person's name is shown (D-12).
 */

const person = (id: string, userId: string | undefined): string =>
  id === userId ? 'you' : `staff member ${shortRef(id)}`;

/** The items of a payment and who closed each: shown, and no rule is worked out from it (D-9). */
/** The same short references as on the list; an older server does not say which items they are. */
const waitsAs = (ids: readonly string[] | undefined): string =>
  ids === undefined || ids.length === 0
    ? ''
    : `, as ${ids.length === 1 ? 'item' : 'items'} ${ids.map(shortRef).join(', ')}`;

export function ItemList({ payment }: { readonly payment: StaffPaymentResponse }) {
  const { userId } = useShell();
  if (payment.reconciliation_items.length === 0) return <p data-testid="items-none">None.</p>;
  return (
    <ul className="plain-rows">
      {payment.reconciliation_items.map((item) => (
        <li key={item.id} data-item={item.id} data-status={item.status}>
          {
            (
              customerRecordItem(item) ??
              refundItemText(payment, item) ??
              newHoldItem(payment, item) ??
              itemText(payment, item)
            ).label
          }{' '}
          (item {shortRef(item.id)}), opened {when(item.detected_at)}
          {isNoAmount(item.difference) ? '' : `, difference ${amountText(item.difference)}`}.{' '}
          {item.status === 'OPEN' ? (
            <strong>Open.</strong>
          ) : (
            <>
              Closed
              {item.resolved_by_user_id === null
                ? ''
                : ` by ${person(item.resolved_by_user_id, userId)}`}
              {item.resolved_at === null ? '' : `, ${when(item.resolved_at)}`}.
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

function Money({ payment }: { readonly payment: StaffPaymentResponse }) {
  const feeAtProvider = feeAtProviderInWords(payment, when);
  return (
    <section className="card" aria-labelledby="payment-title" data-section="payment">
      <h2 id="payment-title">The payment</h2>
      <dl>
        <dt>State</dt>
        <dd data-testid="payment-state">
          {payment.hold_ended === true ? HOLD_ENDED : PAYMENT_STATE[stateOf(payment)]}
        </dd>
        <dt>Last changed</dt>
        <dd>{when(payment.state_changed_at)}</dd>
        <dt>Work order</dt>
        <dd>
          <code>{shortRef(payment.work_order_id)}</code>
        </dd>
        <dt>Company to be paid</dt>
        <dd>
          <code>{shortRef(payment.payee_organization_id)}</code>
        </dd>
        <dt>Held on the card</dt>
        <dd data-testid="holds">
          {payment.authorizations.length === 0 ? (
            'Nothing'
          ) : (
            <ul>
              {payment.authorizations.map((hold) => (
                <li key={hold.id}>
                  {amountText(hold.amount)}, {when(hold.authorized_at)}
                </li>
              ))}
            </ul>
          )}
        </dd>
        <dt>Charged</dt>
        <dd data-testid="charged">
          {payment.capture === null
            ? 'Nothing'
            : `${amountText(payment.capture.amount)}, ${when(payment.capture.captured_at)}`}
        </dd>
        {payment.charge_difference === null ? null : (
          <>
            <dt>The customer authorized</dt>
            <dd data-testid="authorized">{amountText(payment.charge_difference.authorized)}</dd>
            <dt>Still to be given back</dt>
            <dd data-testid="owed-back">
              {isNoAmount(payment.charge_difference.owed_back)
                ? 'Nothing'
                : amountText(payment.charge_difference.owed_back)}
            </dd>
          </>
        )}
        {payment.dispute_return === null ? null : (
          <>
            <dt>Given back by the bank</dt>
            <dd data-testid="bank-return">
              {payment.dispute_left_aside !== null
                ? `Not known. The provider does not show a dispute that was reported. ${amountText(payment.dispute_left_aside)} stays aside for it. Only the rest of the charge can be refunded.`
                : payment.dispute_return.undecided
                  ? 'Not known yet. The customer disputed this charge, and the outcome is not clear. No refund can be sent until it is. If the provider already shows the outcome, check the disputes.'
                  : isNoAmount(payment.dispute_return.amount)
                    ? 'Nothing'
                    : amountText(payment.dispute_return.amount)}
            </dd>
          </>
        )}
        <dt>Refunds</dt>
        <dd data-testid="refunds">
          {payment.refunds.length === 0 ? (
            'None'
          ) : (
            <ul>
              {payment.refunds.map((refund) => (
                <li key={refund.id}>
                  {amountText(refund.amount)}: {refundInWords(refund, when, isWithBank(payment))}
                </li>
              ))}
            </ul>
          )}
        </dd>
        {feeAtProvider === undefined ? null : (
          <>
            <dt>Fixora’s fee at the provider</dt>
            <dd data-testid="provider-fee">{feeAtProvider}</dd>
          </>
        )}
        <dt>Disputes</dt>
        <dd data-testid="disputes">
          {payment.disputes.length === 0 ? (
            'None recorded'
          ) : (
            <ul>
              {payment.disputes.map((dispute) => (
                <li key={dispute.id}>
                  {amountText(dispute.amount)}: {disputeText(dispute.outcome)}
                </li>
              ))}
            </ul>
          )}
          {payment.dispute_check === null ? null : (
            <DisputeCheckResult
              check={payment.dispute_check}
              byBank={payment.dispute_return}
              recorded={payment.recorded_charge}
              aside={payment.dispute_left_aside}
            />
          )}
        </dd>
      </dl>
    </section>
  );
}

function Requests({ payment }: { readonly payment: StaffPaymentResponse }) {
  const requests = requestsOf(payment);
  return (
    <section className="card" aria-labelledby="requests-title" data-section="requests">
      <h2 id="requests-title">What the provider was asked</h2>
      {requests.length === 0 ? (
        <p>Nothing.</p>
      ) : (
        <ul className="plain-rows">
          {requests.map((intent) => (
            <li key={intent.operation_id} data-request={intent.operation_id}>
              To {COMMAND_LABEL[kindOf(intent)]} {amountText(intent.amount)},{' '}
              {when(intent.asked_at)}.{' '}
              {isNumberUsed(payment, intent)
                ? 'It was never sent: its number had already carried another request.'
                : requestInWords(intent.resolution, intent.provider_answer)}
              {pendingInWords(intent, when) === undefined ? null : (
                <span data-testid={`pending-${intent.operation_id}`}>
                  {' '}
                  {pendingInWords(intent, when)}
                </span>
              )}
              {!isNotTaken(intent)
                ? ''
                : isDeclinedCharge(intent)
                  ? ' Two staff members saw at the provider that the card was not charged.'
                  : ' Two staff members saw at the provider that nothing came of it.'}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** What a charge that is not the ordinary one means for the company's pay (G-COM-005-16). */
export function payWaitsText(payment: StaffPaymentResponse): string | undefined {
  if (payment.charge_difference === null) return undefined;
  if (payment.charge_difference.reason === 'APPROVED_PRICE') {
    return 'The company’s pay for this job waits for a decision of the commerce lead: two staff members recorded this charge, and no payout follows from it.';
  }
  const { dispute_undecided, other_payment_charged, owed_back } = payment.charge_difference;
  const givenBack = isNoAmount(owed_back) && !dispute_undecided;
  if (other_payment_charged) {
    return `No payout follows from this charge. The other payment of this job was charged as well: its own page shows what happens with the company’s pay for it. ${
      givenBack ? 'This charge was given back.' : 'All of this charge is owed back to the customer.'
    }`;
  }
  return givenBack
    ? 'No payout follows from this charge. It was given back, so the other payment of this job can be charged.'
    : 'No payout follows from this charge. The job has another payment, and that one is not charged before all of this charge was given back.';
}

function Payouts({ payment }: { readonly payment: StaffPaymentResponse }) {
  return (
    <section className="card" aria-labelledby="payouts-title" data-section="payouts">
      <h2 id="payouts-title">Payouts to the company</h2>
      {payWaitsText(payment) === undefined ? null : (
        <p data-testid="pay-waits">{payWaitsText(payment)}</p>
      )}
      {payment.payouts.length === 0 ? (
        <p data-testid="payouts-none">None yet.</p>
      ) : (
        <ul className="plain-rows">
          {payment.payouts.map((payout) => (
            <li key={payout.id}>
              <Link
                className="in-text"
                href={`/ops/payments/payouts/${encodeURIComponent(payout.id)}`}
              >
                Open payout {shortRef(payout.id)}
              </Link>
              : {amountText(payout.amount)}. {PAYOUT_STATE[payout.state]},{' '}
              {when(payout.state_changed_at)}.
            </li>
          ))}
        </ul>
      )}
      {payment.payouts_truncated ? <p>More payouts exist than are shown here.</p> : null}
    </section>
  );
}

export function PaymentBody({
  payment,
  context,
  notice,
  keys = releaseKeys,
}: {
  readonly payment: StaffPaymentResponse;
  readonly context: PaymentContext;
  readonly notice: ReactNode;
  readonly keys?: Asker['keys'];
}) {
  const { permissions = [], userId } = useShell();
  const holds = (action: keyof typeof ACTION_KEY): boolean =>
    permissions.includes(ACTION_KEY[action]);
  const asker: Asker | undefined = userId === undefined ? undefined : { person: userId, keys };
  // a refund that may be unanswered comes first, whatever the state: no new one beside it (D-15)
  const held = userId === undefined ? undefined : keys.readRefund(userId, payment.id);
  const moneyAction = held !== undefined ? 'refund' : moneyOffer(payment);
  // a charge that may have been made after all, or a hold of another amount than asked
  const toRead = readOffer(payment);
  const toFree = replacedReleaseOffers(payment);
  // a read that shows the charge as made, or its hold as gone, is confirmed first: no card is charged beside it
  const notMade = toRead?.confirm === undefined ? chargeNotMade(payment) : undefined;
  const unsettled = missingPayoutItem(payment) === undefined ? null : payment.capture;
  const calls = requestsOf(payment).flatMap((intent) => {
    const action = isUnsentRefund(intent)
      ? 'ask'
      : callOffer(intent.resolution, intent.provider_answer);
    return action === undefined ? [] : [{ intent, action }];
  });
  // a request that may never have arrived: two people can end it (G-COM-002-16)
  const unarrived = payment.intents.flatMap((intent) => {
    const notTaken = notTakenOf(intent);
    return notTaken === null ? [] : [{ intent, notTaken }];
  });
  const items = payment.reconciliation_items.filter((item) => canClose(payment, item));
  const disputed = canCheckDisputes(payment);
  const refunds = payment.refunds.flatMap((refund) => {
    const offer = refundOffer(payment, refund);
    if (offer.request === undefined) return [];
    // no refund is sent beside one that may be unanswered (D-15)
    return [{ refund, offer: held === undefined ? offer : { ...offer, again: false } }];
  });
  const found = foundRefundsOf(payment);
  const failedFound = failedFoundRefundsOf(payment);
  const listApart = listRequestApart(payment);
  // G-COM-005-40: the provider did not pay it, and staff may have given the money back another way
  const outside = payment.refunds.flatMap((refund) => {
    const offer = outsideOffer(payment, refund);
    if (offer === undefined || (held !== undefined && offer.waiting === undefined)) return [];
    return [{ refund, offer: held === undefined ? offer : { ...offer, owed: undefined } }];
  });
  const count = (of: readonly boolean[]): number => of.filter(Boolean).length;
  const refundSteps =
    count(refunds.flatMap(({ offer }) => [offer.again, offer.withdraw])) + outside.length;
  const refundReads = count(
    refunds.flatMap(({ offer }) => [
      offer.check,
      offer.list,
      offer.confirm !== undefined,
      offer.failed !== undefined,
      offer.notPaid !== undefined,
    ]),
  );
  const reads =
    refundReads +
    found.length +
    toFree.length +
    failedFound.length +
    count([toRead?.check === true, toRead?.confirm !== undefined, listApart !== undefined]);
  const lost = items.filter(isLostCustomerRecord);
  const kept = isHoldKept(payment);
  const offered =
    count([moneyAction !== undefined, notMade !== undefined, unsettled !== null, disputed, kept]) +
    calls.length +
    lost.length +
    items.length +
    refundSteps +
    reads;
  const shown =
    (moneyAction !== undefined && holds(moneyAction) ? 1 : 0) +
    (notMade !== undefined && holds('capture') ? 1 : 0) +
    (kept && holds('capture') ? 1 : 0) +
    (holds('ask')
      ? calls.length + lost.length + items.length + reads + count([unsettled !== null, disputed])
      : 0) +
    (holds('refundAgain') ? refundSteps : 0);
  return (
    <Bench facts={<Money payment={payment} />}>
      <section className="card" aria-labelledby="items-title" data-section="items">
        <h2 id="items-title">Items for a person</h2>
        {/* “None.” would contradict the report below */}
        {payment.reconciliation_items.length === 0 &&
        payment.unmatched_report_open === true ? null : (
          <ItemList payment={payment} />
        )}
        {payment.unmatched_report_open === true ? (
          <p data-testid="unmatched-report">
            The provider sent a report about this payment’s card hold or its charge, and Fixora
            could not match it by itself. It waits on the Payments page, under “Open items”, marked
            “Tied to no payment”{waitsAs(payment.unmatched_report_item_ids)}. The oldest items come
            first: if it is not among them, press “{SHOW_MORE}” there.{' '}
            <Link className="in-text" href="/ops/payments">
              Open the Payments page
            </Link>
          </p>
        ) : null}
      </section>
      <Requests payment={payment} />
      <KeptHoldDecisions payment={payment} />
      <Payouts payment={payment} />
      <section className="card deeds" aria-labelledby="actions-title" data-section="actions">
        <h2 id="actions-title">Actions</h2>
        {notice}
        {isBeyondReading(payment) ? (
          <p data-testid="beyond-reading">
            What the provider said about this payment does not fit together, and this page cannot
            settle it now. Tell the commerce lead.
          </p>
        ) : null}
        {payment.hold_ended === true ? <p data-testid="hold-ended">{HOLD_ENDED_NEXT}</p> : null}
        {offered === 0 && payment.hold_ended !== true && !isBeyondReading(payment) ? (
          <p data-testid="no-action">There is nothing to do on this payment now.</p>
        ) : null}
        {shown < offered ? (
          <p className="hint" data-testid="not-your-action">
            Some actions are not shown: your account cannot use them.
          </p>
        ) : null}
        {kept && holds('capture') ? <KeptHold context={context} payment={payment} /> : null}
        {holds('ask')
          ? calls.map(({ intent, action }) => (
              <CallForm
                key={`${intent.operation_id}:${action}:${String(payment.version)}`}
                context={context}
                payment={payment}
                intent={intent}
                action={action}
              />
            ))
          : null}
        {holds('ask')
          ? unarrived.map(({ intent, notTaken }) => (
              <NotTakenActions
                key={`not-taken:${intent.operation_id}:${String(payment.version)}`}
                context={context}
                payment={payment}
                intent={intent}
                notTaken={notTaken}
              />
            ))
          : null}
        {disputed && holds('ask') ? (
          <CheckDisputesForm
            key={`check-disputes:${String(payment.version)}`}
            context={context}
            payment={payment}
          />
        ) : null}
        {toRead !== undefined && holds('ask') ? (
          <ReadActions
            key={`read:${toRead.request.operation_id}:${String(payment.version)}`}
            context={context}
            payment={payment}
            offer={toRead}
          />
        ) : null}
        {holds('ask')
          ? toFree.map((offer) => (
              <ReadActions
                key={`freed:${offer.request.operation_id}:${String(payment.version)}`}
                context={context}
                payment={payment}
                offer={offer}
              />
            ))
          : null}
        {holds('ask')
          ? failedFound.map((failed) => (
              <TakeBackFoundRefundForm
                key={`failed-found:${failed.look.id}:${String(payment.version)}`}
                context={context}
                payment={payment}
                failed={failed}
              />
            ))
          : null}
        {holds('ask')
          ? found.map((one) => (
              <FoundRefundActions
                key={`found:${one.id}:${String(payment.version)}`}
                context={context}
                payment={payment}
                found={one}
              />
            ))
          : null}
        {listApart !== undefined && holds('ask') ? (
          <RefundListForm
            key={`list:${String(payment.version)}`}
            context={context}
            payment={payment}
            request={listApart}
          />
        ) : null}
        {isRefundJudged(payment) && holds('refund') ? (
          <NeedsAnotherPerson
            who="Whoever confirmed that an earlier refund of this payment paid nothing"
            act="send the next one"
            more="The colleague who asked the provider about it can do it."
          />
        ) : null}
        {refunds.map(({ refund, offer }) => (
          <RefundActions
            key={`${refund.id}:${String(payment.version)}`}
            context={context}
            payment={payment}
            refund={refund}
            offer={offer}
            mayRefund={holds('refundAgain')}
            mayReconcile={holds('ask')}
          />
        ))}
        {holds('refundAgain')
          ? outside.map(({ refund, offer }) => (
              <RefundOutsideActions
                key={`given-back:${refund.id}:${String(payment.version)}`}
                context={context}
                payment={payment}
                refund={refund}
                offer={offer}
              />
            ))
          : null}
        {unsettled !== null && holds('ask') ? (
          <CheckChargeForm
            key={`check-charge:${String(payment.version)}`}
            context={context}
            payment={payment}
            charged={unsettled}
          />
        ) : null}
        {holds('ask')
          ? lost.map((item) => (
              <LostRecord
                key={`lost:${item.id}`}
                context={context}
                subject="customer"
                id={item.id}
                scope={`${paymentScope(payment.id)}:lost:${item.id}`}
                opened={item.detected_at}
                send={(recovery, reason) =>
                  recoverCustomerRecord(
                    context.deps,
                    payment.id,
                    item.id,
                    item.version,
                    recovery,
                    reason,
                  )
                }
              />
            ))
          : null}
        {holds('close')
          ? items.map((item) => (
              <CloseItemForm
                key={`${item.id}:${String(item.version)}`}
                context={context}
                payment={payment}
                item={item}
              />
            ))
          : null}
        {moneyAction === 'capture' && holds('capture') ? (
          <CaptureForm key={payment.version} context={context} payment={payment} />
        ) : null}
        {notMade !== undefined && holds('capture') ? (
          <ChargeAgainForm
            key={`charge-again:${String(payment.version)}`}
            context={context}
            payment={payment}
            earlier={notMade}
          />
        ) : null}
        {held !== undefined && asker !== undefined && holds('refund') ? (
          <RefundAgainForm
            key={`again:${String(payment.version)}`}
            context={context}
            payment={payment}
            asker={asker}
            held={held}
          />
        ) : null}
        {held === undefined &&
        asker !== undefined &&
        moneyAction === 'refund' &&
        holds('refund') ? (
          <RefundForm key={payment.version} context={context} payment={payment} asker={asker} />
        ) : null}
      </section>
      <section className="card" aria-labelledby="timeline-title" data-section="timeline">
        <h2 id="timeline-title">What happened</h2>
        <ol className="timeline">
          {paymentTimeline(payment).map((entry) => (
            <li key={entry.id}>
              {when(entry.at)}: {entry.text}
            </li>
          ))}
        </ol>
      </section>
    </Bench>
  );
}

export function PaymentWorkbench({ paymentId }: { readonly paymentId: string }) {
  const read = usePayment(isUuid(paymentId) ? paymentId : undefined);
  return (
    <RecordPage
      heading={`Payment ${shortRef(paymentId)}`}
      chip={(payment) => PAYMENT_STATE[payment.state]}
      recordId={paymentId}
      noun="payment"
      read={read}
    >
      {(payment, context, notice) => (
        <PaymentBody payment={payment} context={context} notice={notice} />
      )}
    </RecordPage>
  );
}
