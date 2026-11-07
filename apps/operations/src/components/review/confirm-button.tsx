'use client';

import { useState } from 'react';

import { useShell } from '../../lib/shell-context';

/** A button that first states what it will change, then asks for confirmation (FIX-OPSW-005 D5). */
export function ConfirmButton({
  label,
  statement,
  busy,
  onConfirm,
}: {
  readonly label: string;
  readonly statement: string;
  readonly busy: boolean;
  readonly onConfirm: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const { degraded, staleLists } = useShell();
  const disabled = degraded !== undefined || staleLists === true || busy;
  if (!asking) {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          setAsking(true);
        }}
      >
        {label}
      </button>
    );
  }
  return (
    <span role="group" aria-label={`Confirm: ${label}`}>
      <span>{statement} </span>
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
