'use client';

import { type ReactNode, useEffect, useRef } from 'react';

import type { Refusal } from '../../lib/commands/refusals';
import type { ActionState } from '../../lib/commands/use-action';
import { type OnePanel, usePanelOpen } from '../../lib/use-open';
import { useShell } from '../../lib/shell-context';

/** The sign-in rule of a power action, said once for every screen (FIX-MGMT-014 D-1). */
export const POWER_TEXT =
  'This change needs a sign-in from the last 15 minutes: if yours is older, you are asked to sign in again first. What you typed is kept.';

/**
 * What every confirmation says under its statement (FIX-MGMT-014 D-1, D-4; specification section
 * 17): the reason recorded, or that the command records none; the sign-in rule when the server makes
 * the operation a power action; and that the action is a new entry in the audit history, never an
 * edit of an earlier one (OD-W8-22 A).
 */
export function ConfirmationFacts({
  id,
  reason,
  power,
}: {
  readonly id: string;
  readonly reason: string | null;
  readonly power: boolean;
}) {
  return (
    <div className="facts" data-testid={`${id}-facts`}>
      {reason === null ? (
        <p data-fact="no-reason">
          No reason is recorded: this change takes none. The audit history records it as a new
          entry, with your name, the time and what it changed; no earlier entry is edited.
        </p>
      ) : (
        <p data-fact="reason">
          The audit history records it as a new entry, with your name, the time and your reason:{' '}
          <q data-testid={`${id}-facts-reason`}>{reason}</q>. No earlier entry is edited.
        </p>
      )}
      {power ? <p data-fact="power">{POWER_TEXT}</p> : null}
    </div>
  );
}

/**
 * One authoritative action (FIX-MGMT-002 D-5; the Operations `ActionPanel`, FIX-OPSW-005 D5): its
 * fields, a button that moves to a confirmation step stating what the action will change, and
 * nothing sent until "Confirm". The fields are locked while the statement is shown, so what is
 * confirmed is what is sent. Switched off while the shell says actions are not allowed (offline, or
 * the access re-check could not be answered; specification section 11), while the screen's data is
 * stale or being read again. Under the statement, the same facts on every screen
 * (`ConfirmationFacts`, FIX-MGMT-014 D-1). The panel is one line, its title, until it is opened, so a
 * screen shows its records first and a person opens the one change they came for.
 */
export function ActionPanel({
  id,
  title,
  statement,
  reason,
  power,
  valid,
  blockedBy,
  blocked,
  level = 4,
  one,
  action,
  onConfirm,
  children,
}: {
  readonly id: string;
  readonly title: string;
  /** What the action will change, in functional text. */
  readonly statement: ReactNode;
  /** The reason the action records, or `null` when its command takes none. */
  readonly reason: string | null;
  /** The server makes the operation a staff power action (`POWER_OPERATIONS`). */
  readonly power: boolean;
  /** The shape checks the contract already requires pass. */
  readonly valid: boolean;
  /** Why the action cannot be done at all, whatever is typed; the panel's fields say it. */
  readonly blockedBy?: string | undefined;
  /** The screen's own reason to switch actions off: a stale list or a read in flight. */
  readonly blocked: 'stale' | 'reading' | undefined;
  /** The heading level of the panel's title, under its record's heading. */
  readonly level?: 2 | 3 | 4 | 5 | undefined;
  /** Given by a screen that keeps at most one panel open. */
  readonly one?: OnePanel | undefined;
  readonly action: Pick<
    ActionState<Refusal<string>>,
    'confirming' | 'busy' | 'setConfirming' | 'clearRefusal'
  >;
  readonly onConfirm: () => void;
  readonly children?: ReactNode;
}) {
  const { actionsAllowed } = useShell();
  const disabled = !actionsAllowed || blocked !== undefined || action.busy;
  // a line about the fields only when filling them in can help
  const incomplete = !valid && blockedBy === undefined;
  const Heading = level === 2 ? 'h2' : level === 3 ? 'h3' : level === 5 ? 'h5' : 'h4';
  const { open, onToggle } = usePanelOpen(id, one);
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
      <details open={open} onToggle={onToggle}>
        <summary>
          <Heading id={`${id}-title`}>{title}</Heading>
        </summary>
        <div className="action-body">
          <fieldset disabled={action.confirming || action.busy}>{children}</fieldset>
          {action.confirming ? (
            <div role="group" aria-label={`Confirm: ${title}`}>
              <div
                className="statement"
                data-testid={`${id}-statement`}
                ref={statementRef}
                tabIndex={-1}
              >
                {statement}
                <ConfirmationFacts id={id} reason={reason} power={power} />
              </div>
              <div className="actions">
                <button type="button" disabled={disabled} onClick={onConfirm}>
                  Confirm: {title}
                </button>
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
            </div>
          ) : (
            <div className="actions">
              <button
                ref={triggerRef}
                type="button"
                disabled={disabled || !valid || blockedBy !== undefined}
                aria-label={`Review and confirm: ${title}`}
                aria-describedby={incomplete ? `${id}-incomplete` : undefined}
                onClick={() => {
                  action.clearRefusal();
                  action.setConfirming(true);
                }}
              >
                Review and confirm
              </button>
              {incomplete ? (
                <p className="help" id={`${id}-incomplete`} data-testid={`${id}-incomplete`}>
                  To go on, fill in or change what is asked above.
                </p>
              ) : null}
            </div>
          )}
          {action.busy ? <p role="status">Sending.</p> : null}
        </div>
      </details>
    </section>
  );
}
