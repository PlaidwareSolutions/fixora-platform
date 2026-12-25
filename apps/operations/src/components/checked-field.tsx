/** What a field that holds a record's identifier says when the text is not one. */
export const NOT_AN_IDENTIFIER =
  'This is not a full identifier. Paste it exactly as a screen shows it.';

/**
 * A labelled text field that says, in text and tied to the field, why what is typed cannot be used
 * (FIX-OPSW-015; WCAG 3.3.1): `aria-invalid` alone tells a screen reader that something is wrong and
 * nobody what.
 */
export function CheckedField({
  id,
  label,
  value,
  invalid,
  error,
  type = 'text',
  numeric = false,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly invalid: boolean;
  /** Shown only while the value is invalid. */
  readonly error: string;
  readonly type?: 'text' | 'datetime-local';
  /** A number pad on a touch screen. */
  readonly numeric?: boolean;
  readonly onChange: (value: string) => void;
}) {
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type={type}
        inputMode={numeric ? 'numeric' : undefined}
        value={value}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={invalid}
        aria-describedby={invalid ? `${id}-error` : undefined}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      {invalid ? (
        <p id={`${id}-error`} className="field-error">
          {error}
        </p>
      ) : null}
    </>
  );
}
