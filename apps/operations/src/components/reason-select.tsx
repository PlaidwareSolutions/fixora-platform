'use client';

import type { ReasonOption } from '../lib/reason-codes';

/**
 * A reason picked from the approved list (founder round 34 item 4). Only the list's codes can be
 * chosen; the empty first entry means nothing is chosen, and the action stays off until one is. The
 * code is shown with its label, because the code is what the server records and audits.
 */
export function ReasonSelect({
  id,
  value,
  options,
  onChange,
}: {
  readonly id: string;
  readonly value: string;
  readonly options: readonly ReasonOption[];
  readonly onChange: (value: string) => void;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>Reason</label>
      <select
        id={id}
        value={options.some((o) => o.code === value) ? value : ''}
        aria-describedby={`${id}-hint`}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        <option value="">Choose a reason</option>
        {options.map((o) => (
          <option key={o.code} value={o.code}>
            {`${o.label} (${o.code})`}
          </option>
        ))}
      </select>
      <p id={`${id}-hint`} className="hint">
        The reason is recorded and audited with the action. The list is the one the owner approved;
        the server refuses any other reason.
      </p>
    </div>
  );
}
