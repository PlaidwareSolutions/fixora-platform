'use client';

import type { RecoverCustomerRecordResponse } from '@fixora/api-client';

import {
  type LostSubject,
  keepAnswer,
  lostName,
  nextSteps,
  readAnswer,
  recoveryWords,
} from '../../lib/payments/lost-records';
import type { PaymentResult, Recovery } from '../../lib/payments/payment-api';
import { type PaymentRefusal, isLostAnswer } from '../../lib/payments/refusals';
import { useDraft } from '../../lib/review/use-draft';
import { when } from '../review/labels';
import {
  MOVES_NO_MONEY,
  NEEDS_SIGN_IN,
  NO_RELEASE_AFTER,
  PaymentCommand,
  type PaymentContext,
  ReasonField,
  useExceptionReport,
  useReason,
} from './payment-forms';

/**
 * A customer record, or a company's account, whose answer from the provider was lost
 * (FIX-OPSW-008 plan section 4c): look for it, confirm the one that was found, or send the same request
 * again. An answer that is here already is confirmed without a time. One press is one request, and
 * nothing is sent again by itself. No provider reference is shown or typed: a found record is named by
 * the time the provider made it.
 */

type Answer = Pick<RecoverCustomerRecordResponse, 'result' | 'provider_created_at'>;

const PROVES_NOTHING = 'If none is found, that does not prove that none was made.';

export function LostRecord<T extends Answer>({
  context,
  subject,
  id,
  scope,
  opened,
  send,
  onRecorded,
}: {
  readonly context: PaymentContext;
  readonly subject: LostSubject;
  /** The item's identifier. */
  readonly id: string;
  /** Where what was typed and the last answer are kept, in the page's memory. */
  readonly scope: string;
  readonly opened: string;
  readonly send: (recovery: Recovery, reason: string) => Promise<PaymentResult<T>>;
  /** The record is stored; answers what the page must still say about it. */
  readonly onRecorded?: (data: T) => string;
}) {
  const [kept, keep] = useDraft(`${scope}:answer`);
  const look = useReason(`${scope}:look`);
  const confirm = useReason(`${scope}:confirm`);
  const answer = useReason(`${scope}:own-answer`);
  const repeat = useReason(`${scope}:repeat`);
  const settled = useExceptionReport();
  const last = readAnswer(kept);
  const next = nextSteps(last);
  const name = lostName(subject);
  const whose = subject === 'customer' ? 'this customer' : 'this company';
  const after = subject === 'company' ? ` ${NO_RELEASE_AFTER}` : '';
  const found = last?.createdAt ?? null;
  const madeAt = found === null ? '' : when(found);
  const said = last === undefined ? undefined : recoveryWords(subject, last.result, madeAt || null);

  const onOk = (data: T): string => {
    look.set('');
    confirm.set('');
    answer.set('');
    repeat.set('');
    const { result, provider_created_at: createdAt } = data;
    const { title, body } = recoveryWords(
      subject,
      result,
      createdAt === null ? null : when(createdAt),
    );
    if (result === 'RECORDED' || result === 'CONFLICT') {
      // the item is closed: nothing is left to do about it here
      keep('');
      if (result === 'RECORDED') settled();
      const more = result === 'RECORDED' ? onRecorded?.(data) : undefined;
      return [title, body, more ?? ''].join(' ').trim();
    }
    keep(keepAnswer({ result, createdAt }));
    return title;
  };
  const common = {
    context,
    onOk,
    onRefused: (refusal: PaymentRefusal) => {
      const lost = isLostAnswer(refusal);
      // what the page knew may no longer be so: only looking is offered until the server says more
      if (lost || refusal.effect === 'refetch') keep('');
      if (lost) context.onRefetch();
    },
  };

  return (
    <div data-lost={id}>
      <p>
        Fixora asked the provider to make {subject === 'customer' ? 'the' : 'an'} {name} for {whose}
        , and the answer was lost.{' '}
        {subject === 'customer'
          ? 'Until this is settled the customer cannot enter a card for this company.'
          : 'Until this is settled the company cannot be set up to be paid.'}{' '}
        The item was opened {when(opened)}.
      </p>
      {said === undefined ? null : (
        <div className="notice-box" data-testid="lost-answer" data-result={last?.result}>
          <p className="notice-title">{said.title}</p>
          <p>{said.body}</p>
        </div>
      )}
      <PaymentCommand
        {...common}
        id={`look-${id}`}
        reportAs="look_record"
        title={`Look for the ${name} at the provider`}
        statement={`This searches the provider’s records for the ${name} of this request. It is a question only: nothing is made, stored or sent again. ${PROVES_NOTHING} ${MOVES_NO_MONEY} ${NEEDS_SIGN_IN}`}
        valid={look.valid}
        send={() => send({ action: 'LOOK' }, look.toSend)}
      >
        <p>{PROVES_NOTHING}</p>
        <ReasonField id={`look-${id}`} reason={look} />
      </PaymentCommand>
      {next.includes('confirm') && found !== null ? (
        <PaymentCommand
          {...common}
          id={`confirm-${id}`}
          reportAs="confirm_record"
          title={`Confirm the ${name} made ${madeAt}`}
          statement={`This looks once more. If the provider still shows exactly one, made ${madeAt}, Fixora stores it for ${whose} and closes the item under your name. This cannot be undone: a stored ${name} is never replaced. ${MOVES_NO_MONEY}${after} ${NEEDS_SIGN_IN}`}
          valid={confirm.valid}
          send={() => send({ action: 'CONFIRM', createdAt: found }, confirm.toSend)}
        >
          <ReasonField id={`confirm-${id}`} reason={confirm} />
        </PaymentCommand>
      ) : null}
      {next.includes('repeat') ? (
        <PaymentCommand
          {...common}
          id={`repeat-${id}`}
          reportAs="repeat_record"
          title="Send the same request again"
          statement={`This sends the same request for ${whose} to the provider once more. The provider recognises it for about a day: it answers with the ${name} it already made, or makes it now. If its answer is already here, or Fixora already holds one for ${whose}, nothing is sent. When there is an answer, Fixora stores the ${name} and closes the item under your name; that cannot be undone. The server refuses this later than 23 hours after the first request.${
            subject === 'company'
              ? ' A setup address may come with the answer. It is shown once, on this page: have a direct way to the company ready, and stay on this page until the answer is here. If you leave the page, sign out, or another action asks you to sign in again before that, the address is lost and cannot be shown again.'
              : ''
          } ${MOVES_NO_MONEY}${after} ${NEEDS_SIGN_IN}`}
          valid={repeat.valid}
          send={() => send({ action: 'REPEAT' }, repeat.toSend)}
        >
          <ReasonField id={`repeat-${id}`} reason={repeat} />
        </PaymentCommand>
      ) : null}
      {next.includes('answer') ? (
        <PaymentCommand
          {...common}
          id={`answer-${id}`}
          reportAs="confirm_record"
          title="Confirm the provider’s answer"
          statement={`${
            last?.result === 'ANSWERED'
              ? `Fixora stores the ${name} that the provider answered with for ${whose}, and closes the item under your name. This cannot be undone: a stored ${name} is never replaced.${
                  subject === 'company' ? ' No setup address comes with it.' : ''
                }`
              : 'If the provider refused the request, this ends it, and you can close the item next. If the request can still be sent again, nothing changes.'
          } Nothing is sent to the provider. ${MOVES_NO_MONEY}${after} ${NEEDS_SIGN_IN}`}
          valid={answer.valid}
          send={() => send({ action: 'CONFIRM', createdAt: null }, answer.toSend)}
        >
          <ReasonField id={`answer-${id}`} reason={answer} />
        </PaymentCommand>
      ) : null}
    </div>
  );
}
