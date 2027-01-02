'use client';

import type { PaymentCommandResponse, PayoutCommandResponse } from '@fixora/api-client';
import type { ReactNode } from 'react';

import { useServices } from '../../lib/app-context';
import {
  type PaymentDeps,
  type PaymentResult,
  REASON_MAX_LENGTH,
  isReason,
  reasonToSend,
} from '../../lib/payments/payment-api';
import type { PaymentRefusal } from '../../lib/payments/refusals';
import { type ActionReportNames, useAction } from '../../lib/review/use-action';
import { useDraft } from '../../lib/review/use-draft';
import { ActionPanel } from '../review/action-panel';

/**
 * The parts every payment command shares (FIX-OPSW-008 D-3, D-5, D-6): the statement of the amount and
 * the effect before Confirm, the reason, the fresh sign-in, and the words for an answer that is not yet
 * an outcome. Nothing typed, no amount and no identifier is reported.
 */

export const PAYMENT_REPORTS: ActionReportNames = Object.freeze({
  ok: 'payment_action_submitted',
  failed: 'payment_action',
  route: '/ops/payments',
});

export interface PaymentContext {
  readonly deps: PaymentDeps;
  /** A command answered: read again and show the message. */
  readonly onDone: (message: string) => void;
  readonly onRefetch: () => void;
  /** A refusal that replaces the screen (the second factor). */
  readonly onBlock: (refusal: PaymentRefusal) => void;
  /** The server's last refusal, shown once above the actions; `undefined` clears it. */
  readonly onNotice: (refusal: PaymentRefusal | undefined) => void;
}

export const NEEDS_SIGN_IN = 'It needs a sign-in from the last 15 minutes. Test money only.';
export const MOVES_NO_MONEY = 'This moves no money.';
/** OD-COM-002-06: no one person both sets up a company's account and sends money to it. */
export const NO_RELEASE_AFTER =
  'After this you can no longer send payouts to this company yourself: another staff member must. If you have already sent it a payout, you cannot do this: ask a colleague who has not.';
/** Of a question to the provider and of its confirmation: the server refuses them both to these people. */
export const NOT_FOR_PARTIES =
  'The person who pays and people of the company being paid cannot do this.';

/** The words of an answer to a command that asked the provider for something (202): never a success. */
export const ASKED =
  'Asked. The outcome is not known yet: this page shows it once the provider answers.';

/** Beside every request that waits for its answer: what signing out does to it. */
export const KEPT_UNTIL_SIGN_OUT =
  'Do not sign out before it is answered. Signing out drops this request, and nobody can ask it again. If you must stop, tell the commerce lead first.';

export const ANSWER_UNREADABLE =
  'The provider’s answer cannot be read, so it cannot be confirmed here.';

/** What a confirmation did, from the server's own closed result. */
export function confirmed(
  result: PaymentCommandResponse['result'] | PayoutCommandResponse['result'],
): string {
  switch (result) {
    case 'APPLIED':
      return 'The provider’s answer is confirmed and applied.';
    case 'ALREADY_APPLIED':
      return 'The provider’s answer had already been applied; nothing changed.';
    case 'RECONCILIATION':
      return 'Not applied: the answer does not fit the record. A person must look at the open item.';
    default:
      return ASKED;
  }
}

/** Reports that an exception was settled (section 15), only when the server says so. */
export function useExceptionReport(): () => void {
  const { reporter } = useServices();
  return () => {
    reporter.report({
      kind: 'funnel',
      name: 'payment_exception_resolved',
      route: '/ops/payments',
    });
  };
}

export function PaymentCommand<T>({
  context,
  id,
  reportAs,
  title,
  review,
  statement,
  valid = true,
  send,
  onOk,
  onRefused,
  reports = PAYMENT_REPORTS,
  children,
}: {
  readonly context: PaymentContext;
  readonly id: string;
  /** The closed action name reported; never an id. */
  readonly reportAs: string;
  readonly title: string;
  /** Shorter words for the first button, where the title is long. */
  readonly review?: string | undefined;
  readonly statement: string;
  readonly valid?: boolean;
  readonly send: () => Promise<PaymentResult<T>>;
  /** The message for the server's answer. */
  readonly onOk: (data: T) => string;
  /** Told of a refusal before the page acts on it. */
  readonly onRefused?: (refusal: PaymentRefusal) => void;
  /** Another page's route in the reports. */
  readonly reports?: ActionReportNames;
  readonly children?: ReactNode;
}) {
  const action = useAction<PaymentRefusal>(reports);
  const { session, notices } = useServices();
  return (
    <ActionPanel
      id={id}
      title={title}
      review={review}
      statement={statement}
      valid={valid}
      action={action}
      onConfirm={() => {
        context.onNotice(undefined);
        void action.run(reportAs, send, {
          onOk: (data) => {
            context.onDone(onOk(data));
          },
          onRefusal: (refusal) => {
            onRefused?.(refusal);
            context.onNotice(refusal);
            if (refusal.effect === 'second_factor') context.onBlock(refusal);
            else if (refusal.effect === 'refetch') context.onRefetch();
            else if (refusal.effect === 'step_up') {
              // FIX-MGMT-001 D10: the gate shows the sign-in form in place
              notices.raise('recent_sign_in_required');
              session.markExpired('recent_sign_in');
            }
          },
        });
      }}
    >
      {children}
    </ActionPanel>
  );
}

/**
 * Said to everybody, above the button of a step that needs a second person (FIX-OPSW-008 D-9). The page never works
 * out whether that is this person: the button is there for all, and the server refuses whoever may not press it.
 */
export function NeedsAnotherPerson({
  who,
  act = 'confirm it',
  more = '',
}: {
  readonly who: string;
  /** What that person cannot do. */
  readonly act?: string;
  readonly more?: string;
}) {
  return (
    <p className="hint" data-testid="needs-another-person">
      {who} cannot {act}: the server refuses that. If that was you, give another staff member the
      address of this page.{more === '' ? '' : ` ${more}`}
    </p>
  );
}

/** A typed reason in the in-memory draft store, and what is sent for it. */
export function useReason(scope: string): {
  readonly typed: string;
  readonly toSend: string;
  readonly valid: boolean;
  readonly set: (value: string) => void;
} {
  const [typed, set] = useDraft(`${scope}:reason-text`);
  return { typed, toSend: reasonToSend(typed), valid: isReason(typed), set };
}

export function ReasonField({
  id,
  reason,
}: {
  readonly id: string;
  readonly reason: ReturnType<typeof useReason>;
}) {
  const field = `${id}-reason`;
  const blank = reason.typed !== '' && !reason.valid;
  return (
    <div className="field wide">
      <label htmlFor={field}>Reason (required)</label>
      <textarea
        id={field}
        value={reason.typed}
        maxLength={REASON_MAX_LENGTH}
        rows={2}
        aria-invalid={blank}
        aria-describedby={blank ? `${field}-hint ${field}-error` : `${field}-hint`}
        onChange={(event) => {
          reason.set(event.target.value);
        }}
      />
      <p id={`${field}-hint`} className="hint">
        Up to {REASON_MAX_LENGTH} characters, kept in the audit record with your name. Never write a
        card number, a security code, a bank account or social security number, a password or a key.
      </p>
      {blank ? (
        <p id={`${field}-error`} className="field-error">
          The reason cannot be empty.
        </p>
      ) : null}
    </div>
  );
}
