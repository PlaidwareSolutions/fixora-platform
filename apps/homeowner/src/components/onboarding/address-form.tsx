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

export function AddressFormView({
  fields,
  errors,
  busy,
  households,
  householdId,
  onHousehold,
  onChange,
  onSubmit,
  children,
}: {
  readonly fields: AddressFields;
  readonly errors: AddressErrors;
  readonly busy: boolean;
  readonly households: readonly string[];
  readonly householdId: string;
  readonly onHousehold: (id: string) => void;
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
      <h1 tabIndex={-1}>Add your home</h1>
      <p className="lead">
        Tell us where your home is. We use the address to find out whether Fixora serves it.
      </p>
      {households.length > 1 ? (
        <p>
          <label htmlFor="household">Household</label>
          <select
            id="household"
            value={householdId}
            onChange={(event) => {
              onHousehold(event.target.value);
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
                aria-describedby={error === undefined ? undefined : `addr-${field.name}-error`}
                onChange={(event) => {
                  onChange(field.name, event.target.value);
                }}
              />
              {error === undefined ? null : (
                <span id={`addr-${field.name}-error`} role="alert" className="field-error">
                  {error}
                </span>
              )}
            </p>
          );
        })}
      </div>
      {children}
      <button type="submit" disabled={busy}>
        {busy ? 'Checking' : 'Continue'}
      </button>
    </form>
  );
}
