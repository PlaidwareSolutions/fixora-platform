import { TwiceNote, twiceText } from '@fixora/staff-shell';

/** What a field that holds a record's identifier says when the text is not one. */
export const NOT_AN_IDENTIFIER =
  'This is not a full reference. Paste it exactly as a screen shows it.';

/** For a field that asks for a work order: every page of a record of one shows its whole reference. */
export const WHERE_A_WORK_ORDER_IS =
  'The full reference. The page of its request, claim, complaint or incident shows it under “Details for support”.';

/** For a field whose link shows once a whole reference is typed: nobody has to look for a button. */
export const OPENS_BELOW =
  'The full reference, not the short one a list shows. When it is complete, a link to open it follows.';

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
  hint,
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
  /** What to write, or what was understood; always shown and tied to the field. */
  readonly hint?: string;
  readonly type?: 'text' | 'date' | 'datetime-local';
  /** A number pad on a touch screen. */
  readonly numeric?: boolean;
  readonly onChange: (value: string) => void;
}) {
  const twice = type === 'datetime-local' ? twiceText(value) : undefined;
  const described = [
    ...(hint === undefined ? [] : [`${id}-hint`]),
    ...(twice === undefined ? [] : [`${id}-twice`]),
    ...(invalid ? [`${id}-error`] : []),
  ];
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type={type}
        inputMode={numeric ? 'numeric' : undefined}
        value={value}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={invalid}
        aria-describedby={described.length === 0 ? undefined : described.join(' ')}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      {hint === undefined ? null : (
        <p id={`${id}-hint`} className="hint">
          {hint}
        </p>
      )}
      <TwiceNote value={type === 'datetime-local' ? value : ''} id={`${id}-twice`} />
      {invalid ? (
        <p id={`${id}-error`} className="field-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}
