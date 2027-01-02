import type { ReactNode } from 'react';

import type { AddressErrors, AddressFields } from '../../lib/onboarding-property/address';

/**
 * The address form (FIX-HO-002 D2): presentational, props only. Nothing here is stored; the page
 * holds the fields in component memory. Autocomplete tokens help the browser, no location is read.
 */
const FIELDS: readonly {
  readonly name: keyof AddressFields;
  readonly label: string;
  readonly autoComplete: string;
  readonly optional?: boolean;
}[] = [
  { name: 'line1', label: 'Street address', autoComplete: 'address-line1' },
  { name: 'line2', label: 'Unit (optional)', autoComplete: 'address-line2', optional: true },
  { name: 'city', label: 'City', autoComplete: 'address-level2' },
  { name: 'region', label: 'State (two letters)', autoComplete: 'address-level1' },
  { name: 'postal', label: 'ZIP code', autoComplete: 'postal-code' },
];

/** What each field is called, for a sentence about it. */
export const ADDRESS_LABELS: Readonly<Record<keyof AddressFields, string>> = Object.freeze({
  line1: 'Street address',
  line2: 'Unit',
  city: 'City',
  region: 'State',
  postal: 'ZIP code',
});

/** The first field with an error takes the focus, in the order of the form. */
export function focusAddressError(errors: AddressErrors): void {
  const first = FIELDS.find(({ name }) => errors[name] !== undefined);
  if (first !== undefined) document.getElementById(`addr-${first.name}`)?.focus();
}

export function AddressFormView({
  heading = 'Add your home',
  lead = 'Tell us where your home is. We use the address to find out whether Fixora serves it.',
  submitLabel = 'Continue',
  busyLabel = 'Checking',
  fields,
  errors,
  notes = {},
  busy,
  households = [],
  householdId = '',
  onHousehold,
  onChange,
  onSubmit,
  children,
}: {
  readonly heading?: string;
  readonly lead?: string;
  readonly submitLabel?: string;
  readonly busyLabel?: string;
  readonly fields: AddressFields;
  readonly errors: AddressErrors;
  /** What is said beside one field, such as a value someone else saved there meanwhile. */
  readonly notes?: Partial<Record<keyof AddressFields, ReactNode>>;
  readonly busy: boolean;
  /** The households a new home can go to; a choice is shown when there are several. */
  readonly households?: readonly string[];
  readonly householdId?: string;
  readonly onHousehold?: (id: string) => void;
  readonly onChange: (name: keyof AddressFields, value: string) => void;
  readonly onSubmit: () => void;
  readonly children?: ReactNode;
}) {
  return (
    <form
      className="card form-page"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <h1 tabIndex={-1}>{heading}</h1>
      <p className="lead">{lead}</p>
      {households.length > 1 ? (
        <p>
          <label htmlFor="household">Household</label>
          <select
            id="household"
            value={householdId}
            onChange={(event) => {
              onHousehold?.(event.target.value);
            }}
          >
            {households.map((id, index) => (
              <option key={id} value={id}>
                {`Household ${String(index + 1)}`}
              </option>
            ))}
          </select>
        </p>
      ) : null}
      <div className="fields">
        {FIELDS.map((field) => {
          const error = errors[field.name];
          const note = notes[field.name];
          const describedBy = [
            ...(error === undefined ? [] : [`addr-${field.name}-error`]),
            ...(note === undefined ? [] : [`addr-${field.name}-note`]),
          ].join(' ');
          return (
            <p key={field.name} className={field.name === 'line1' ? 'wide' : undefined}>
              <label htmlFor={`addr-${field.name}`}>{field.label}</label>
              <input
                id={`addr-${field.name}`}
                name={field.name}
                type="text"
                autoComplete={field.autoComplete}
                value={fields[field.name]}
                aria-invalid={error === undefined ? undefined : true}
                aria-describedby={describedBy === '' ? undefined : describedBy}
                onChange={(event) => {
                  onChange(field.name, event.target.value);
                }}
              />
              {error === undefined ? null : (
                <span id={`addr-${field.name}-error`} role="alert" className="field-error">
                  {error}
                </span>
              )}
              {note}
            </p>
          );
        })}
      </div>
      {children}
      <button type="submit" disabled={busy}>
        {busy ? busyLabel : submitLabel}
      </button>
    </form>
  );
}
