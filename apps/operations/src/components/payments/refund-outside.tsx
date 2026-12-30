'use client';

import type { StaffPaymentResponse } from '@fixora/api-client';

import { amountText, formatAmount, isWithin, readTypedAmount } from '../../lib/payments/money';
import {
  confirmRefundOutside,
  paymentScope,
  proposeRefundOutside,
  reasonToSend,
  withdrawRefundOutside,
} from '../../lib/payments/payment-api';
import {
  NOT_COUNTED,
  type OutsideOffer,
  type OutsideRecord,
  type Refund,
  isDayGivenBack,
} from '../../lib/payments/refund-offer';
import { useDraft } from '../../lib/review/use-draft';
import { useNow } from '../../lib/use-now';
import { CheckedField } from '../checked-field';
import { shortRef, when } from '../review/labels';
import {
  MOVES_NO_MONEY,
  NEEDS_SIGN_IN,
  NOT_FOR_PARTIES,
  NeedsAnotherPerson,
  PaymentCommand,
  type PaymentContext,
  ReasonField,
  useReason,
} from './payment-forms';

/**
 * Money of a refund that the card provider did not pay out, given back another way (G-COM-005-40): one staff
 * member writes it down, another one confirms exactly that record. A wrong record is withdrawn. Fixora moves no money
 * by any of these steps, and sends no refund of the payment while a record waits.
 */

interface OutsideProps {
  readonly context: PaymentContext;
  readonly payment: StaffPaymentResponse;
  readonly refund: Refund;
}

/** The longest reference the server takes. */
const REFERENCE_MAX_LENGTH = 100;

/** Which ways are allowed, and who allows one, is an owner's rule that is still open. */
export const APPROVED_WAY = 'another way that the commerce lead approved (Placeholder)';

/** G-COM-005-47: of a refund that one made by hand covers. */
const BOTH_ONLY =
  'A refund made by hand at the card provider already counts for this money. Go on only if the customer got both: that refund, and this payment another way.';

function ProposeForm({
  context,
  payment,
  refund,
  owed,
  waiting,
  madeByHand,
}: OutsideProps & {
  readonly owed: Refund['amount'];
  readonly madeByHand: boolean;
  readonly waiting: OutsideRecord | undefined;
}) {
  const id = `refund-given-back-${refund.id}`;
  const scope = `${paymentScope(payment.id)}:${id}`;
  const [now] = useNow();
  const reason = useReason(scope);
  const [typed, setTyped] = useDraft(`${scope}:amount`);
  const [day, setDay] = useDraft(`${scope}:day`);
  const [reference, setReference] = useDraft(`${scope}:reference`);
  const amount = readTypedAmount(typed, payment.currency);
  const fits = amount !== undefined && isWithin(amount, owed);
  const isDay = isDayGivenBack(day, refund, now);
  const sentReference = reasonToSend(reference);
  const isReference = sentReference !== '' && sentReference.length <= REFERENCE_MAX_LENGTH;
  const shown = amount === undefined ? 'nothing' : formatAmount(amount);
  const left = amountText(owed);
  const until = madeByHand
    ? `${BOTH_ONLY} It counts once another staff member has confirmed it: until then no refund of this payment is sent.`
    : `It counts once another staff member has confirmed it: until then the customer still reads that Fixora owes ${left}, and no refund of this payment is sent.`;
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs="propose_refund_given_back"
      title={
        waiting === undefined
          ? `Write down that Fixora gave the money back another way: refund of ${amountText(refund.amount)}`
          : `Write it down again: refund of ${amountText(refund.amount)}`
      }
      statement={`Use this only when the card provider cannot give this money back to the card, and Fixora has already given it back ${APPROVED_WAY}. You are writing down that the customer got ${shown} on ${isDay ? day : 'no day yet'}. ${MOVES_NO_MONEY} ${until}${waiting === undefined ? '' : ' The record that waits now is replaced by this one.'} ${NOT_FOR_PARTIES} ${NEEDS_SIGN_IN}`}
      valid={fits && isDay && isReference && reason.valid}
      send={() =>
        amount === undefined
          ? Promise.resolve({
              ok: false as const,
              refusal: { id: 'invalid', effect: 'keep' as const, reference: '', settled: true },
            })
          : proposeRefundOutside(context.deps, payment.id, refund.id, payment.version, {
              amount,
              givenBackOn: day,
              reference: sentReference,
              reason: reason.toSend,
            })
      }
      onOk={() => {
        reason.set('');
        setTyped('');
        setDay('');
        setReference('');
        return 'Written down. It does not count yet: another staff member must confirm it on this page.';
      }}
    >
      <CheckedField
        id={`${id}-amount`}
        label={`Amount the customer got (${payment.currency})`}
        value={typed}
        invalid={typed !== '' && !fits}
        error={
          amount === undefined
            ? 'Write an amount above zero with digits and one point, for example 50.00. No comma and no currency sign.'
            : madeByHand
              ? `That is more than can be written down for this refund. Write ${left} or less.`
              : `That is more than the customer still has to get. Write ${left} or less.`
        }
        hint={
          madeByHand
            ? `At most ${left} for this refund.`
            : `At most ${left}: the customer still has to get that for this refund.`
        }
        onChange={setTyped}
      />
      <CheckedField
        id={`${id}-day`}
        label="Day the customer got it"
        type="date"
        value={day}
        invalid={day !== '' && !isDay}
        error="Choose a day that is not in the future and not before the refund was asked for."
        hint={`The refund was asked for ${when(refund.requested_at)}.`}
        onChange={setDay}
      />
      <CheckedField
        id={`${id}-reference`}
        label="Reference of that payment"
        value={reference}
        invalid={reference !== '' && !isReference}
        error={`Write 1 to ${String(REFERENCE_MAX_LENGTH)} characters.`}
        hint="What a colleague can find that payment by, for example its number in Fixora’s own books. Never a card number or a bank account number."
        onChange={setReference}
      />
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}

function ConfirmForm({
  context,
  payment,
  refund,
  record,
  madeByHand,
}: OutsideProps & { readonly record: OutsideRecord; readonly madeByHand: boolean }) {
  const id = `refund-given-back-confirm-${refund.id}`;
  const reason = useReason(`${paymentScope(payment.id)}:${id}:${record.id}`);
  const shown = amountText(record.amount);
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs="confirm_refund_given_back"
      title={`Confirm that the customer got ${shown} another way`}
      statement={`Confirm this only when you have found this payment yourself: ${shown} on ${record.given_back_on}, reference ${record.reference}. ${madeByHand ? `${BOTH_ONLY} ` : ''}The customer then reads that Fixora gave back ${shown} on that day, ${madeByHand ? 'the refund made by hand then counts for other money that Fixora owes on this payment, if there is any' : 'Fixora owes that much less'}, and that much less can still be refunded. It cannot be undone. ${MOVES_NO_MONEY} ${NOT_FOR_PARTIES} ${NEEDS_SIGN_IN}`}
      valid={reason.valid}
      send={() =>
        confirmRefundOutside(
          context.deps,
          payment.id,
          refund.id,
          record.id,
          payment.version,
          reason.toSend,
        )
      }
      onOk={() => {
        reason.set('');
        return `Recorded: the customer got ${shown} back another way.`;
      }}
    >
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}

/** By whoever wrote it down, or a colleague; also once the refund is not owed any more, so that it is settled. */
function WithdrawRecordForm({
  context,
  payment,
  refund,
  record,
  owed,
}: OutsideProps & { readonly record: OutsideRecord; readonly owed: boolean }) {
  const id = `refund-given-back-withdraw-${refund.id}`;
  const reason = useReason(`${paymentScope(payment.id)}:${id}:${record.id}`);
  const shown = amountText(record.amount);
  const when = owed
    ? 'Withdraw it only when it is wrong: if the customer did get this money, a colleague confirms it instead.'
    : 'First find out whether the customer got this money, and write in the reason what you found.';
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs="withdraw_refund_given_back"
      title={`Withdraw the record that ${shown} was given back another way`}
      statement={`This is about the record of ${shown} on ${record.given_back_on}, reference ${record.reference}. ${when} It then counts for nothing, it stays in Fixora’s records, and a refund of this payment can be asked for again. ${MOVES_NO_MONEY} ${NEEDS_SIGN_IN}`}
      valid={reason.valid}
      send={() =>
        withdrawRefundOutside(
          context.deps,
          payment.id,
          refund.id,
          record.id,
          payment.version,
          reason.toSend,
        )
      }
      onOk={() => {
        reason.set('');
        return 'The record is withdrawn. It counts for nothing, and no money moved.';
      }}
    >
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}

function RecordFacts({
  refund,
  record,
  owed,
}: {
  readonly refund: Refund;
  readonly record: OutsideRecord;
  readonly owed: boolean;
}) {
  return (
    <>
      <dl data-testid={`refund-given-back-waiting-${refund.id}`}>
        <dt>Given back another way, {owed ? 'not confirmed yet' : 'never confirmed'}</dt>
        <dd>
          {amountText(record.amount)}, on {record.given_back_on}
        </dd>
        <dt>Reference</dt>
        <dd>{record.reference}</dd>
        <dt>Written down by</dt>
        <dd>
          staff member {shortRef(record.proposed_by_user_id)}, {when(record.proposed_at)}
        </dd>
      </dl>
      {owed ? (
        <NeedsAnotherPerson who="Whoever wrote this record down" />
      ) : (
        <p data-testid={`refund-given-back-not-counted-${refund.id}`}>
          {NOT_COUNTED}. This refund is not owed now, so nobody can confirm the record. Withdraw it
          once you know: until then no refund of this payment can be sent.
        </p>
      )}
    </>
  );
}

export function RefundOutsideActions({
  offer: { waiting, owed, madeByHand: byHand },
  ...props
}: OutsideProps & { readonly offer: OutsideOffer }) {
  const isOwed = owed !== undefined;
  const madeByHand = byHand === true;
  return (
    <>
      {isOwed && madeByHand ? (
        <p data-testid={`refund-given-back-both-${props.refund.id}`}>
          About the refund of {amountText(props.refund.amount)}. {BOTH_ONLY}
        </p>
      ) : null}
      {waiting === undefined ? null : (
        <>
          <RecordFacts refund={props.refund} record={waiting} owed={isOwed} />
          {isOwed ? (
            <ConfirmForm key={waiting.id} {...props} record={waiting} madeByHand={madeByHand} />
          ) : null}
          <WithdrawRecordForm
            key={`withdraw:${waiting.id}`}
            {...props}
            record={waiting}
            owed={isOwed}
          />
        </>
      )}
      {owed === undefined ? null : (
        <ProposeForm {...props} owed={owed} waiting={waiting} madeByHand={madeByHand} />
      )}
    </>
  );
}
