'use client';

import type { ReactNode } from 'react';

import type { ActionRefusal, ActionState } from '../../lib/review/use-action';
import { useShell } from '../../lib/shell-context';
import { useConfirmFocus } from '../../lib/use-confirm-focus';
import { Loading } from '../blocks';

/**
 * One reviewer action (FIX-OPSW-005 D5): the fields, a button that moves to a confirmation step which
 * states what the action will change, and the server's last refusal. The fields are locked while the
 * statement is shown, so what is confirmed is what is sent. Actions are disabled while the server
 * cannot be reached (Operations App Specification section 11). A refusal is shown by the workbench,
 * not here, because the refusal may remove this panel (the list is read again); a workbench that knows
 * that this panel is still there can hand it in as `answer`, to stand by the button that was pressed.
 */
export function ActionPanel({
  id,
  title,
  statement,
  valid,
  review = `Review and confirm: ${title}`,
  missing,
  action,
  onReview,
  onConfirm,
  answer,
  children,
}: {
  readonly id: string;
  readonly title: string;
  /** What the action will change, in functional text. */
  readonly statement: string;
  /** The shape checks the contract already requires pass. */
  readonly valid: boolean;
  /**
   * The words of the button that shows the statement. They name the action, so that no two buttons of
   * a page read the same: by default with the title, and a panel may give shorter words of its own.
   */
  readonly review?: string | undefined;
  /** What must still be filled in while the button is off, shown beside it. */
  readonly missing?: string | undefined;
  readonly action: Pick<
    ActionState<ActionRefusal>,
    'confirming' | 'busy' | 'refusal' | 'setConfirming' | 'clearRefusal'
  >;
  /** The statement is about to be shown: the moment to bring what it says up to date. */
  readonly onReview?: () => void;
  readonly onConfirm: () => void;
  /** What the server answered to this action, shown just before its button. */
  readonly answer?: ReactNode;
  readonly children?: ReactNode;
}) {
  const { degraded, staleLists, readingAgain } = useShell();
  // a wait that ends by itself; a list that could not be read is none, so nobody waits for the focus
  const waiting = readingAgain === true || action.busy;
  const disabled = degraded !== undefined || staleLists === true || waiting;
  const { step, trigger } = useConfirmFocus<HTMLDivElement>(action.confirming, waiting, {
    id,
    refused: action.refusal !== undefined,
  });
  return (
    <section className="action" aria-labelledby={`${id}-title`} data-action={id}>
      <h3 id={`${id}-title`}>{title}</h3>
      <fieldset className="fields" disabled={action.confirming || action.busy}>
        {children}
      </fieldset>
      {degraded !== undefined || staleLists === true ? (
        <p className="notice" role="status">
          {degraded !== undefined
            ? 'Fixora cannot be reached, so this action is switched off.'
            : 'The list could not be read again, so this action is switched off until it can.'}{' '}
          What you typed is kept.
        </p>
      ) : null}
      {answer}
      {action.confirming ? (
        <div
          ref={step}
          className="confirm-step"
          tabIndex={-1}
          role="group"
          aria-label={`Confirm: ${title}`}
          aria-describedby={`${id}-statement`}
        >
          <p id={`${id}-statement`} data-testid={`${id}-statement`}>
            {statement}
          </p>
          <div className="actions">
            <button type="button" disabled={disabled || !valid} onClick={onConfirm}>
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
        <>
          <button
            ref={trigger}
            type="button"
            disabled={disabled || !valid}
            aria-describedby={missing === undefined ? undefined : `${id}-missing`}
            onClick={() => {
              onReview?.();
              action.clearRefusal();
              action.setConfirming(true);
            }}
          >
            {review}
          </button>
          {missing === undefined ? null : (
            <p id={`${id}-missing`} className="hint" data-testid={`${id}-missing`}>
              {missing}
            </p>
          )}
        </>
      )}
      {action.busy ? <Loading>Sending.</Loading> : null}
    </section>
  );
}
