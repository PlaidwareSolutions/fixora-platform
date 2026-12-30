'use client';

import { useId, useState } from 'react';

import { useShell } from '../../lib/shell-context';
import { useConfirmFocus } from '../../lib/use-confirm-focus';

/** A button that first states what it will change, then asks for confirmation (FIX-OPSW-005 D5). */
export function ConfirmButton({
  label,
  about,
  statement,
  busy,
  onConfirm,
}: {
  readonly label: string;
  /** Which record it is for: said after the label, as many rows have the same button. */
  readonly about: string;
  readonly statement: string;
  readonly busy: boolean;
  readonly onConfirm: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const statementId = useId();
  const { degraded, staleLists } = useShell();
  const disabled = degraded !== undefined || staleLists === true || busy;
  const { step, trigger } = useConfirmFocus<HTMLSpanElement>(asking, disabled);
  if (!asking) {
    return (
      <button
        ref={trigger}
        type="button"
        className="secondary"
        disabled={disabled}
        aria-label={`${label}: ${about}`}
        onClick={() => {
          setAsking(true);
        }}
      >
        {label}
      </button>
    );
  }
  return (
    <span
      ref={step}
      className="confirm-step"
      tabIndex={-1}
      role="group"
      aria-label={`Confirm: ${label}`}
      aria-describedby={statementId}
    >
      <span id={statementId}>{statement} </span>
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        Confirm
      </button>{' '}
      <button
        type="button"
        className="secondary"
        onClick={() => {
          setAsking(false);
        }}
      >
        Cancel
      </button>
    </span>
  );
}
