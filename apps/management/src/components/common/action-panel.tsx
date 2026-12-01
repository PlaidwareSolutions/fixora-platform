'use client';

import { type ReactNode, useEffect, useRef } from 'react';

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
  level = 4,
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
  /** The heading level of the panel's title, under its record's heading. */
  readonly level?: 2 | 3 | 4 | undefined;
  readonly action: Pick<
    ActionState<Refusal<string>>,
    'confirming' | 'busy' | 'setConfirming' | 'clearRefusal'
  >;
  readonly onConfirm: () => void;
  readonly children?: ReactNode;
}) {
  const { actionsAllowed } = useShell();
  const disabled = !actionsAllowed || blocked !== undefined || action.busy;
  const Heading = level === 2 ? 'h2' : level === 3 ? 'h3' : 'h4';
  const statementRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  // keyboard and screen-reader users keep their place: the statement takes focus when it opens, and
  // "Review and confirm" takes it back when the person goes back
  useEffect(() => {
    if (action.confirming) statementRef.current?.focus();
    else if (wasConfirming.current && !action.busy) triggerRef.current?.focus();
    wasConfirming.current = action.confirming;
  }, [action.confirming, action.busy]);
  return (
    <section className="action" aria-labelledby={`${id}-title`} data-action={id}>
      <Heading id={`${id}-title`}>{title}</Heading>
      <fieldset disabled={action.confirming || action.busy}>{children}</fieldset>
      {action.confirming ? (
        <div role="group" aria-label={`Confirm: ${title}`}>
          <div data-testid={`${id}-statement`} ref={statementRef} tabIndex={-1}>
            {statement}
          </div>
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
          ref={triggerRef}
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
