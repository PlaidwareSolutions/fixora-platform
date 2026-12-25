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

/** The words of an answer to a command that asked the provider for something (202): never a success. */
export const ASKED =
  'Asked. The outcome is not known yet: this page shows it once the provider answers.';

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
  statement,
  valid = true,
  send,
  onOk,
  children,
}: {
  readonly context: PaymentContext;
  readonly id: string;
  /** The closed action name reported; never an id. */
  readonly reportAs: string;
  readonly title: string;
  readonly statement: string;
  readonly valid?: boolean;
  readonly send: () => Promise<PaymentResult<T>>;
  /** The message for the server's answer. */
  readonly onOk: (data: T) => string;
  readonly children?: ReactNode;
}) {
  const action = useAction<PaymentRefusal>(PAYMENT_REPORTS);
  const { session, notices } = useServices();
  return (
    <ActionPanel
      id={id}
      title={title}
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
            context.onNotice(refusal);
            if (refusal.effect === 'second_factor') context.onBlock(refusal);
            else if (refusal.effect === 'refetch') context.onRefetch();
            else if (refusal.effect === 'step_up') {
              // FIX-MGMT-001 D10: the gate shows the sign-in form in place
              notices.raise('recent_sign_in_required');
              session.markExpired();
            }
          },
        });
      }}
    >
      {children}
    </ActionPanel>
  );
}

/** A text field that says in text, tied to the field, why what is typed cannot be used. */
export function PaymentField({
  id,
  label,
  value,
  error,
  hint,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  /** Set only while the value cannot be used. */
  readonly error: string | undefined;
  readonly hint?: string;
  readonly onChange: (value: string) => void;
}) {
  const described = [
    ...(hint === undefined ? [] : [`${id}-hint`]),
    ...(error === undefined ? [] : [`${id}-error`]),
  ].join(' ');
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        value={value}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={error !== undefined}
        aria-describedby={described === '' ? undefined : described}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      {hint === undefined ? null : (
        <p id={`${id}-hint`} className="hint">
          {hint}
        </p>
      )}
      {error === undefined ? null : (
        <p id={`${id}-error`} className="field-error">
          {error}
        </p>
      )}
    </>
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
    <>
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
    </>
  );
}
