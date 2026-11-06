'use client';

import type { ReactNode } from 'react';

import type { ActionState } from '../../lib/review/use-action';
import { useShell } from '../../lib/shell-context';
import { ReviewNotice } from './review-notice';

/**
 * One reviewer action (FIX-OPSW-005 D5): the fields, a button that moves to a confirmation step which
 * states what the action will change, and the server's last refusal. The fields are locked while the
 * statement is shown, so what is confirmed is what is sent. Actions are disabled while the server
 * cannot be reached (Operations App Specification section 11).
 */
export function ActionPanel({
  id,
  title,
  statement,
  valid,
  action,
  onConfirm,
  children,
}: {
  readonly id: string;
  readonly title: string;
  /** What the action will change, in functional text. */
  readonly statement: string;
  /** The shape checks the contract already requires pass. */
  readonly valid: boolean;
  readonly action: ActionState;
  readonly onConfirm: () => void;
  readonly children?: ReactNode;
}) {
  const { degraded } = useShell();
  const disabled = degraded !== undefined || action.busy;
  return (
    <section className="action" aria-labelledby={`${id}-title`} data-action={id}>
      <h3 id={`${id}-title`}>{title}</h3>
      <fieldset disabled={action.confirming || action.busy}>{children}</fieldset>
      {degraded !== undefined ? (
        <p className="notice" role="status">
          The server cannot be reached, so this action is switched off. What you typed is kept.
        </p>
      ) : null}
      {action.confirming ? (
        <div role="group" aria-label={`Confirm: ${title}`}>
          <p data-testid={`${id}-statement`}>{statement}</p>
          <button type="button" disabled={disabled} onClick={onConfirm}>
            Confirm: {title}
          </button>{' '}
          <button
            type="button"
            className="secondary"
            disabled={action.busy}
            onClick={() => {
              action.setConfirming(false);
            }}
          >
            Go back
          </button>
        </div>
      ) : (
        <button
          type="button"
          disabled={disabled || !valid}
          onClick={() => {
            action.clearRefusal();
            action.setConfirming(true);
          }}
        >
          Review and confirm
        </button>
      )}
      {action.busy ? <p role="status">Sending.</p> : null}
      {action.refusal === undefined ? null : <ReviewNotice refusal={action.refusal} />}
    </section>
  );
}
