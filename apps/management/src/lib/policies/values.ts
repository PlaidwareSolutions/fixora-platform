/**
 * The value form of a policy version (FIX-MGMT-004 D-4; OD-W8-21 A): one field per declared
 * parameter, of the kind its code definition declares (`listPolicies` `parameters`), never free JSON.
 * A field holds the text typed; `valueOf` turns it into the value sent, or names what is wrong in
 * plain words. The bounds are the domain's (`isConditionValue`): a finite number, a boolean, a string
 * of at most 1,000 characters, a list of at most 1,000 such strings, or a governed placeholder
 * `{ kind: 'unresolved', decision }` naming the decision the value waits for (`FD-09`). The server
 * checks every value again; validating against the definition is FIX-MGMT-005's `validate`.
 */

export const PARAMETER_KINDS = ['number', 'integer', 'boolean', 'string', 'string-list'] as const;
export type ParameterKind = (typeof PARAMETER_KINDS)[number];

export const isParameterKind = (value: unknown): value is ParameterKind =>
  PARAMETER_KINDS.some((kind) => kind === value);

export const MAX_STRING = 1000;
export const MAX_LIST = 1000;
/** A decision reference: upper-case tokens joined by hyphens (`platform/policy`). */
export const DECISION_REFERENCE = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+$/;
export const MAX_DECISION = 64;

export interface FieldText {
  /** `value`: typed; `unresolved`: a placeholder naming a decision. */
  readonly mode: 'value' | 'unresolved';
  readonly text: string;
  readonly decision: string;
}

export const EMPTY_FIELD: FieldText = Object.freeze({ mode: 'value', text: '', decision: '' });

export type ParameterValue =
  | number
  | boolean
  | string
  | readonly string[]
  | { readonly kind: 'unresolved'; readonly decision: string };

export type Parsed =
  | { readonly ok: true; readonly value: ParameterValue }
  | { readonly ok: false; readonly problem: string };

const bad = (problem: string): Parsed => ({ ok: false, problem });

/** The list items of a string-list field: one per line, blank lines left out, nothing trimmed. */
export const listItems = (text: string): string[] => text.split('\n').filter((line) => line !== '');

export function valueOf(kind: ParameterKind, field: FieldText): Parsed {
  if (field.mode === 'unresolved') {
    if (field.decision === '') return bad('Name the decision this value waits for.');
    if (field.decision.length > MAX_DECISION || !DECISION_REFERENCE.test(field.decision)) {
      return bad('A decision is capital letters and digits joined by hyphens, for example FD-09.');
    }
    return { ok: true, value: Object.freeze({ kind: 'unresolved', decision: field.decision }) };
  }
  const { text } = field;
  switch (kind) {
    case 'number':
    case 'integer': {
      if (text.trim() === '') return bad('Enter a number.');
      if (!/^-?\d+(\.\d+)?$/.test(text.trim()))
        return bad('Enter digits only, for example 24 or 2.5.');
      const value = Number(text.trim());
      if (!Number.isFinite(value)) return bad('Enter a number.');
      if (kind === 'integer' && !Number.isSafeInteger(value)) return bad('Enter a whole number.');
      return { ok: true, value };
    }
    case 'boolean':
      if (text === 'true') return { ok: true, value: true };
      if (text === 'false') return { ok: true, value: false };
      return bad('Choose yes or no.');
    case 'string':
      if (text === '') return bad('Enter a value.');
      if (text.length > MAX_STRING) return bad(`At most ${String(MAX_STRING)} characters.`);
      return { ok: true, value: text };
    case 'string-list': {
      const items = listItems(text);
      if (items.length > MAX_LIST) return bad(`At most ${String(MAX_LIST)} lines.`);
      if (items.some((item) => item.length > MAX_STRING)) {
        return bad(`Each line has at most ${String(MAX_STRING)} characters.`);
      }
      return { ok: true, value: Object.freeze(items) };
    }
  }
}

/** Every value, or `undefined` while any field is not yet a value. */
export function valuesOf(
  parameters: Readonly<Record<string, ParameterKind>>,
  fields: Readonly<Record<string, FieldText>>,
): Readonly<Record<string, ParameterValue>> | undefined {
  const values: Record<string, ParameterValue> = {};
  for (const [name, kind] of Object.entries(parameters)) {
    const parsed = valueOf(kind, fields[name] ?? EMPTY_FIELD);
    if (!parsed.ok) return undefined;
    values[name] = parsed.value;
  }
  return Object.freeze(values);
}

/** A value as the statement and the version detail show it. */
export function valueText(value: unknown): string {
  if (Array.isArray(value)) {
    return value.length === 0 ? 'an empty list' : value.map(String).join(', ');
  }
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value === 'number' || typeof value === 'string') return String(value);
  if (
    typeof value === 'object' &&
    value !== null &&
    (value as { kind?: unknown }).kind === 'unresolved'
  ) {
    return `not decided yet (waits for ${String((value as { decision?: unknown }).decision)})`;
  }
  return 'a value this screen cannot show';
}

export const KIND_TEXT: Readonly<Record<ParameterKind, string>> = Object.freeze({
  number: 'a number',
  integer: 'a whole number',
  boolean: 'yes or no',
  string: 'text',
  'string-list': 'a list of text, one item per line',
});
