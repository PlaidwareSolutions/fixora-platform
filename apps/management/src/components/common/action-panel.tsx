'use client';

import type { ReactNode } from 'react';

import type { Refusal } from '../../lib/commands/refusals';
import type { ActionState } from '../../lib/commands/use-action';
import { useShell } from '../../lib/shell-context';

/**
 * One authoritative action (FIX-MGMT-002 D-5; the Operations `ActionPanel`, FIX-OPSW-005 D5): its
 * fields, a button that moves to a confirmation step stating what the action will change, and
 * nothing sent until "Confirm". The fields are locked while the statement is shown, so what is
 * confirmed is what is sent. Switched off while the shell says actions are not allowed (offline, or
 * the access re-check could not be answered; specification section 11), while the screen's data is
 * stale or being read again.
 */
export function ActionPanel({
  id,
  title,
  statement,
  valid,
  blocked,
  action,
  onConfirm,
  children,
}: {
  readonly id: string;
  readonly title: string;
  /** What the action will change, in functional text. */
  readonly statement: ReactNode;
  /** The shape checks the contract already requires pass. */
  readonly valid: boolean;
  /** The screen's own reason to switch actions off: a stale list or a read in flight. */
  readonly blocked: 'stale' | 'reading' | undefined;
  readonly action: Pick<
    ActionState<Refusal<string>>,
    'confirming' | 'busy' | 'setConfirming' | 'clearRefusal'
  >;
  readonly onConfirm: () => void;
  readonly children?: ReactNode;
}) {
  const { actionsAllowed } = useShell();
  const disabled = !actionsAllowed || blocked !== undefined || action.busy;
  return (
    <section className="action" aria-labelledby={`${id}-title`} data-action={id}>
      <h4 id={`${id}-title`}>{title}</h4>
      <fieldset disabled={action.confirming || action.busy}>{children}</fieldset>
      {blocked === 'stale' ? (
        <p className="notice" role="status">
          The markets could not be read again, so this action is switched off until they can. What
          you typed is kept.
        </p>
      ) : null}
      {action.confirming ? (
        <div role="group" aria-label={`Confirm: ${title}`}>
          <div data-testid={`${id}-statement`}>{statement}</div>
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
    </section>
  );
}
