'use client';

import type { OutsideSettlement } from '@fixora/api-client';
import type { ReactNode } from 'react';

import { FINDING, findingInWords, isFinding } from '../../lib/payments/outside';
import { type OutsideStep, settleOutside } from '../../lib/payments/payment-api';
import { useDraft } from '../../lib/review/use-draft';
import { shortRef, when } from '../review/labels';
import {
  MOVES_NO_MONEY,
  NEEDS_SIGN_IN,
  NeedsAnotherPerson,
  PaymentCommand,
  type PaymentContext,
  ReasonField,
  useExceptionReport,
  useReason,
} from './payment-forms';

/**
 * How an alert that money may be in the wrong place ends when nothing in Fixora settles it (FIX-COM-005 box 4): in
 * the item's own place, one person states what was found and done at the provider, and another person confirms. The
 * page never works out who is who: the server refuses whoever may not take a step.
 */
export interface OutsideItem {
  readonly id: string;
  readonly version: number;
  readonly outside: OutsideSettlement;
}

interface Props {
  readonly context: PaymentContext;
  readonly item: OutsideItem;
  /** Where the typed words are kept: the payment's, or the item's own. */
  readonly scope: string;
  /** What the item is about, in words. */
  readonly label: string;
  /** What to do before the item is closed, and where to look at the provider. */
  readonly children?: ReactNode;
}

type Statement = NonNullable<OutsideSettlement['statement']>;

const CHANGES_NOTHING =
  'It changes no payment, no payout and nothing at the provider, and it lifts nothing that Fixora holds back.';
const TWO_NEEDED =
  'This item says that money may be in the wrong place, so one person cannot close it. If the page offers another step that settles it, use that one. Otherwise put it right at the provider first: one person then states here how it ended, and another person confirms.';

function StateForm({ context, item, scope, label, children }: Props) {
  const id = `state-${item.id}`;
  const reason = useReason(`${scope}:${id}`);
  const [typed, setTyped] = useDraft(`${scope}:${id}:finding`);
  const finding = isFinding(typed) ? typed : undefined;
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs="state_item_outside"
      title={`State how it ended: ${label}`}
      review={`Review and confirm: State how item ${shortRef(item.id)} ended`}
      statement={`${finding === undefined ? '' : `You state: ${FINDING[finding]}. `}The item stays open until another staff member confirms this. ${CHANGES_NOTHING} ${MOVES_NO_MONEY} ${NEEDS_SIGN_IN}`}
      valid={reason.valid && finding !== undefined}
      send={() =>
        settleOutside(
          context.deps,
          item,
          // the button is off until one is chosen
          { action: 'STATE', finding: finding ?? 'REPORT_WAS_WRONG' },
          reason.toSend,
        )
      }
      onOk={() => {
        reason.set('');
        setTyped('');
        return 'Your statement is kept. Another staff member must confirm it before the item is closed.';
      }}
    >
      <p>{TWO_NEEDED}</p>
      {children}
      <div className="field wide">
        <label htmlFor={`${id}-finding`}>What you found and settled at the provider</label>
        <select
          id={`${id}-finding`}
          value={finding ?? ''}
          aria-describedby={`${id}-finding-hint`}
          onChange={(event) => {
            setTyped(event.target.value);
          }}
        >
          <option value="">Choose what you found</option>
          {Object.entries(FINDING).map(([code, words]) => (
            <option key={code} value={code}>
              {words}
            </option>
          ))}
        </select>
        <p id={`${id}-finding-hint`} className="hint">
          If none of these is true, money is still missing or nobody knows where it is: leave the
          item open and tell the commerce lead.
        </p>
      </div>
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}

function StepForm({
  context,
  item,
  scope,
  label,
  statement,
  action,
  children,
}: Props & { readonly statement: Statement; readonly action: 'CONFIRM' | 'WITHDRAW' }) {
  const confirms = action === 'CONFIRM';
  const id = `${confirms ? 'confirm' : 'withdraw'}-${item.id}`;
  const reason = useReason(`${scope}:${id}:${statement.id}`);
  const settled = useExceptionReport();
  const words = findingInWords(statement.finding);
  const step: OutsideStep = { action, statement_id: statement.id };
  return (
    <PaymentCommand
      context={context}
      id={id}
      reportAs={confirms ? 'confirm_item_outside' : 'withdraw_item_outside'}
      title={
        confirms ? `Confirm and close the item: ${label}` : `Take the statement back: ${label}`
      }
      review={`Review and confirm: ${confirms ? 'Confirm and close' : 'Take back the statement on'} item ${shortRef(item.id)}`}
      statement={
        confirms
          ? `You confirm that you looked at the provider yourself and found: ${words ?? ''}. This closes the item under your name and cannot be undone. ${CHANGES_NOTHING} ${MOVES_NO_MONEY} ${NEEDS_SIGN_IN}`
          : `The item stays open, and somebody must state again how it ended. ${CHANGES_NOTHING} ${NEEDS_SIGN_IN}`
      }
      valid={reason.valid && (!confirms || words !== undefined)}
      send={() => settleOutside(context.deps, item, step, reason.toSend)}
      onOk={() => {
        reason.set('');
        if (!confirms) return 'The statement is taken back. The item is still open.';
        settled();
        return 'The item is closed.';
      }}
    >
      {children}
      {confirms ? (
        <NeedsAnotherPerson
          who="Whoever stated this, and whoever asked for the money it is about or recorded what became of it,"
          more="Both of you then count as having judged this doubt: where another person must act next, that is a third colleague."
        />
      ) : (
        <p className="hint">
          Item {shortRef(item.id)}. Only the person who stated it can take it back.
        </p>
      )}
      <ReasonField id={id} reason={reason} />
    </PaymentCommand>
  );
}

export function SettleOutside(props: Props) {
  const { item, children } = props;
  const { statement } = item.outside;
  if (statement === null) return <StateForm {...props} />;
  const said =
    findingInWords(statement.finding) ?? 'something this page cannot show yet: reload it';
  if (!statement.stands) {
    return (
      <StateForm {...props}>
        <p data-testid="statement-void">
          On {when(statement.stated_at)} a staff member stated: “{said}”. That no longer counts,
          because something about this changed since, or that person no longer works here. Look
          again, and state what you see now.
        </p>
        {children}
      </StateForm>
    );
  }
  return (
    <>
      {/* keyed by the statement: a confirmation belongs to the statement it was opened for */}
      <StepForm key={`confirm:${statement.id}`} {...props} statement={statement} action="CONFIRM">
        <p data-testid="statement-waits">
          On {when(statement.stated_at)} a staff member stated: “{said}”. Look at the provider
          yourself before you confirm it.
        </p>
        {children}
      </StepForm>
      <StepForm key={`withdraw:${statement.id}`} {...props} statement={statement} action="WITHDRAW">
        {null}
      </StepForm>
    </>
  );
}
