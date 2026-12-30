'use client';

import type { ReactNode } from 'react';

import type { ReasonOption } from '../lib/reason-codes';

/**
 * A reason picked from the approved list (founder round 34 item 4). Only the list's codes can be
 * chosen; the empty first entry means nothing is chosen, and the action stays off until one is. The
 * person reads the words; the code behind them is what the server records and audits.
 */
export function ReasonSelect({
  id,
  value,
  options,
  onChange,
  label = 'Reason',
  none = 'Choose a reason',
  hint = 'The reason is kept with the action and with your account.',
}: {
  readonly id: string;
  readonly value: string;
  readonly options: readonly ReasonOption[];
  readonly onChange: (value: string) => void;
  readonly label?: string;
  /** The entry of nothing chosen. */
  readonly none?: string;
  readonly hint?: ReactNode;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        value={options.some((o) => o.code === value) ? value : ''}
        aria-describedby={`${id}-hint`}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        <option value="">{none}</option>
        {options.map((o) => (
          <option key={o.code} value={o.code}>
            {o.label}
          </option>
        ))}
      </select>
      <p id={`${id}-hint`} className="hint">
        {hint}
      </p>
    </div>
  );
}
