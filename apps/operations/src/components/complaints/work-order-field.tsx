'use client';

import { isUuid } from '../../lib/claims/claim-api';
import { CheckedField, NOT_AN_IDENTIFIER, WHERE_A_WORK_ORDER_IS } from '../checked-field';

/**
 * The work order a list is read for (FIX-OPSW-009 Part 2 D-13): the server lists complaints and
 * incidents by work order only. The value lives in the in-memory draft store; nothing is read until it
 * is a work order identifier.
 */
export function WorkOrderField({
  id,
  label,
  value,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const trimmed = value.trim().toLowerCase();
  return (
    <form
      className="card search-card"
      aria-label={label}
      onSubmit={(event) => {
        event.preventDefault();
      }}
    >
      <CheckedField
        id={id}
        label={label}
        value={value}
        invalid={value !== '' && !isUuid(trimmed)}
        error={NOT_AN_IDENTIFIER}
        hint={WHERE_A_WORK_ORDER_IS}
        onChange={onChange}
      />
    </form>
  );
}

/** The work order identifier a field holds, or `undefined` while it is not one. */
export const workOrderOf = (value: string): string | undefined => {
  const trimmed = value.trim().toLowerCase();
  return isUuid(trimmed) ? trimmed : undefined;
};
